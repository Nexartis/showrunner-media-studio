// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import type { CustodyMarker } from '../../workers/generation/contracts';
import {
	BindingMediaQualityGate,
	MEDIA_QUALITY_RESPONSE_SCHEMA,
	type MediaQualityInspection,
	type MediaQualityServicePort
} from '../../workers/generation/media-quality';

const REVISION_SHA256 = 'a'.repeat(64);

const SPEC = {
	kind: 'text-to-video',
	prompt: 'Eight second channel ident',
	output: {
		raster: 'hd-720',
		aspectRatio: '16:9',
		duration: 8,
		container: 'mp4',
		generateAudio: true,
		watermark: false,
		returnLastFrame: false
	}
} as const;

const VALID_INSPECTION: MediaQualityInspection = {
	container: 'mp4',
	contentType: 'video/mp4',
	videoCodec: 'h264',
	pixelFormat: 'yuv420p',
	audioCodec: 'aac',
	width: 1280,
	height: 720,
	durationSeconds: 8,
	framesPerSecond: 24,
	decodedFrameCount: 192,
	audioStreamCount: 1,
	containerIntegrity: 'verified',
	decodeIntegrity: 'verified',
	corruptionDetected: false,
	truncationDetected: false
};

async function sha256Hex(bytes: Uint8Array): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function persistCustody(input: {
	jobId: string;
	contentType?: CustodyMarker['contentType'];
}): Promise<CustodyMarker> {
	const contentType = input.contentType ?? 'video/mp4';
	const bytes = new TextEncoder().encode(`immutable-media:${input.jobId}:${contentType}`);
	const objectKey = `quality-tests/${input.jobId}/delivery`;
	const markerKey = `quality-tests/${input.jobId}/delivery.custody.json`;
	const stored = await env.STUDIO_MEDIA.put(objectKey, bytes, {
		httpMetadata: { contentType },
		customMetadata: { jobId: input.jobId }
	});
	const marker: CustodyMarker = {
		schema: 'media-studio-output-custody/v1',
		jobId: input.jobId,
		providerJobId: `provider-${input.jobId}`,
		objectKey,
		markerKey,
		sha256: await sha256Hex(bytes),
		byteLength: bytes.byteLength,
		contentType,
		r2Version: stored.version,
		r2Etag: stored.etag,
		storedAt: '2026-08-31T23:00:00.000Z'
	};
	await env.STUDIO_MEDIA.put(markerKey, JSON.stringify(marker), {
		httpMetadata: { contentType: 'application/json' }
	});
	return marker;
}

function serviceResponse(input: {
	jobId: string;
	marker: CustodyMarker;
	inspection?: MediaQualityInspection;
	status?: 'passed' | 'failed' | 'unavailable';
	tamperReport?: boolean;
}): MediaQualityServicePort {
	return {
		async fetch() {
			const recordedAt = '2026-08-31T23:01:00.000Z';
			const inspector = { id: 'worker-test-inspector', version: '1.0.0' };
			const qualityReportJson = JSON.stringify({
				schema: 'media-studio-technical-quality-report/v1',
				requestId: `${input.jobId}:${REVISION_SHA256}:${input.marker.sha256}`,
				expectedDeliveryProfile: {},
				inspector,
				recordedAt
			});
			const qualityReportSha256 = await sha256Hex(new TextEncoder().encode(qualityReportJson));
			const provenanceJson = JSON.stringify({
				schema: 'media-studio-technical-quality-provenance/v1',
				source: input.marker,
				qualityReportSha256,
				inspector,
				recordedAt
			});
			return Response.json({
				schema: MEDIA_QUALITY_RESPONSE_SCHEMA,
				requestId: `${input.jobId}:${REVISION_SHA256}:${input.marker.sha256}`,
				status: input.status ?? 'passed',
				sourceArtifactSha256: input.marker.sha256,
				deliveryArtifact: input.marker,
				inspection: input.inspection ?? VALID_INSPECTION,
				qualityReportSha256,
				provenanceSha256: await sha256Hex(new TextEncoder().encode(provenanceJson)),
				qualityReportJson: input.tamperReport ? `${qualityReportJson} ` : qualityReportJson,
				provenanceJson,
				inspector,
				recordedAt,
				reasonCode: input.status === 'failed' ? 'decode_failed' : 'media_quality_passed'
			});
		}
	};
}

function failureEnvelopeResponse(input: {
	jobId: string;
	marker: CustodyMarker;
	httpStatus: number;
	body?: string;
}): MediaQualityServicePort {
	return {
		async fetch() {
			if (input.body !== undefined) {
				return new Response(input.body, { status: input.httpStatus });
			}
			const recordedAt = '2026-08-31T23:02:00.000Z';
			const inspector = { id: 'worker-test-inspector', version: '1.0.0' };
			const qualityReportJson = JSON.stringify({
				schema: 'media-studio-technical-quality-report/v1',
				requestId: `${input.jobId}:${REVISION_SHA256}:${input.marker.sha256}`,
				status: 'failed',
				reasonCode: 'corruption_detected',
				inspector,
				recordedAt
			});
			const provenanceJson = JSON.stringify({
				schema: 'media-studio-technical-quality-provenance/v1',
				source: input.marker,
				qualityReportSha256: await sha256Hex(new TextEncoder().encode(qualityReportJson)),
				inspector,
				recordedAt
			});
			return Response.json(
				{
					schema: MEDIA_QUALITY_RESPONSE_SCHEMA,
					requestId: `${input.jobId}:${REVISION_SHA256}:${input.marker.sha256}`,
					status: 'failed',
					sourceArtifactSha256: input.marker.sha256,
					qualityReportSha256: await sha256Hex(new TextEncoder().encode(qualityReportJson)),
					provenanceSha256: await sha256Hex(new TextEncoder().encode(provenanceJson)),
					qualityReportJson,
					provenanceJson,
					inspector,
					recordedAt,
					reasonCode: 'corruption_detected'
				},
				{ status: input.httpStatus }
			);
		}
	};
}

async function inspect(input: {
	jobId: string;
	marker: CustodyMarker;
	inspection?: MediaQualityInspection;
	service?: MediaQualityServicePort;
}) {
	const gate = new BindingMediaQualityGate(
		input.service ??
			serviceResponse({
				jobId: input.jobId,
				marker: input.marker,
				...(input.inspection ? { inspection: input.inspection } : {})
			})
	);
	return gate.inspectOrFinish({
		jobId: input.jobId,
		revisionSnapshotSha256: REVISION_SHA256,
		spec: SPEC,
		source: input.marker,
		bucket: env.STUDIO_MEDIA
	});
}

describe('Worker media quality and finishing gate', () => {
	it('accepts only exact, fully decoded, immutable delivery custody', async () => {
		const jobId = `valid-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });

		await expect(inspect({ jobId, marker })).resolves.toMatchObject({
			status: 'passed',
			delivery: { sha256: marker.sha256 },
			reasonCode: 'media_quality_passed'
		});
	});

	it('fails closed when R2 bytes do not match the custody SHA-256 digest', async () => {
		const jobId = `digest-mismatch-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const replacement = new Uint8Array(marker.byteLength).fill(7);
		const stored = await env.STUDIO_MEDIA.put(marker.objectKey, replacement, {
			httpMetadata: { contentType: marker.contentType },
			customMetadata: { jobId }
		});
		const forgedMarker = {
			...marker,
			r2Version: stored.version,
			r2Etag: stored.etag
		};
		await env.STUDIO_MEDIA.put(forgedMarker.markerKey, JSON.stringify(forgedMarker), {
			httpMetadata: { contentType: 'application/json' }
		});

		await expect(inspect({ jobId, marker: forgedMarker })).resolves.toMatchObject({
			status: 'failed',
			failureClass: 'media_finishing_custody_invalid',
			reasonCode: 'raw_custody_invalid'
		});
	});

	it.each([
		['corrupt', { ...VALID_INSPECTION, corruptionDetected: true }, 'corruption_detected'],
		['truncated', { ...VALID_INSPECTION, truncationDetected: true }, 'truncation_detected'],
		['wrong profile', { ...VALID_INSPECTION, videoCodec: 'h265' }, 'wrong_video_codec']
	] as const)('rejects %s media evidence', async (_label, inspection, expectedIssue) => {
		const jobId = `invalid-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const decision = await inspect({ jobId, marker, inspection });

		expect(decision).toMatchObject({ status: 'failed', failureClass: 'media_quality_failed' });
		expect(decision.reasonCode).toContain(expectedIssue);
		expect(decision.delivery).toBeUndefined();
	});

	it('rejects the wrong delivery MIME even when the service claims passed QC', async () => {
		const jobId = `wrong-mime-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId, contentType: 'video/quicktime' });
		const decision = await inspect({
			jobId,
			marker,
			inspection: { ...VALID_INSPECTION, contentType: 'video/quicktime' }
		});

		expect(decision).toMatchObject({ status: 'failed', failureClass: 'media_quality_failed' });
		expect(decision.reasonCode).toContain('wrong_mime');
	});

	it('fails closed when the explicit quality service is unavailable', async () => {
		const jobId = `unavailable-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const decision = await inspect({
			jobId,
			marker,
			service: {
				async fetch() {
					throw new Error('service unavailable');
				}
			}
		});

		expect(decision).toMatchObject({
			status: 'unavailable',
			failureClass: 'media_quality_service_unavailable'
		});
		expect(decision.delivery).toBeUndefined();
	});

	it('rejects a quality service response whose retained report bytes do not match its digest', async () => {
		const jobId = `forged-report-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const decision = await inspect({
			jobId,
			marker,
			service: serviceResponse({ jobId, marker, tamperReport: true })
		});

		expect(decision).toMatchObject({
			status: 'failed',
			failureClass: 'media_quality_evidence_invalid',
			reasonCode: 'media_quality_evidence_mismatch'
		});
	});

	it('maps a 422 failure envelope to a content rejection instead of a service outage', async () => {
		const jobId = `rejected-422-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const decision = await inspect({
			jobId,
			marker,
			service: failureEnvelopeResponse({ jobId, marker, httpStatus: 422 })
		});

		expect(decision).toMatchObject({
			status: 'failed',
			failureClass: 'media_quality_failed',
			reasonCode: 'corruption_detected'
		});
		expect(decision.delivery).toBeUndefined();
	});

	it('keeps a 503 response classified as unavailable', async () => {
		const jobId = `unavailable-503-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const decision = await inspect({
			jobId,
			marker,
			service: failureEnvelopeResponse({ jobId, marker, httpStatus: 503 })
		});

		expect(decision).toMatchObject({
			status: 'unavailable',
			failureClass: 'media_quality_service_unavailable'
		});
	});

	it('fails closed when a 422 body is not a verifiable failure envelope', async () => {
		const jobId = `opaque-422-${crypto.randomUUID()}`;
		const marker = await persistCustody({ jobId });
		const decision = await inspect({
			jobId,
			marker,
			service: failureEnvelopeResponse({
				jobId,
				marker,
				httpStatus: 422,
				body: 'unstructured rejection'
			})
		});

		expect(decision).toMatchObject({
			status: 'failed',
			failureClass: 'media_quality_evidence_invalid',
			reasonCode: 'media_quality_failure_envelope_invalid'
		});
	});
});
