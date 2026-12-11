// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import {
	MEDIA_QUALITY_REQUEST_SCHEMA,
	MEDIA_QUALITY_RESPONSE_SCHEMA
} from '../../workers/generation/media-quality';
import type { CustodyMarker } from '../../workers/generation/contracts';
import { handleQualityRequest } from '../../workers/quality/index';

const bytes = new TextEncoder().encode('quality-handler-exact-r2-bytes');

function sha256(value: Uint8Array | string): string {
	return createHash('sha256').update(value).digest('hex');
}

describe('quality service Worker', () => {
	it('binds exact R2 custody to retained and independently hashable report bodies', async () => {
		const jobId = `handler-${crypto.randomUUID()}`;
		const objectKey = `quality-handler/${jobId}/raw`;
		const markerKey = `${objectKey}.custody.json`;
		const stored = await env.STUDIO_MEDIA.put(objectKey, bytes, {
			httpMetadata: { contentType: 'video/mp4' }
		});
		const marker: CustodyMarker = {
			schema: 'media-studio-output-custody/v1',
			jobId,
			providerJobId: `provider-${jobId}`,
			objectKey,
			markerKey,
			sha256: sha256(bytes),
			byteLength: bytes.byteLength,
			contentType: 'video/mp4',
			r2Version: stored.version,
			r2Etag: stored.etag,
			storedAt: '2026-09-01T08:00:00.000Z'
		};
		const revisionSnapshotSha256 = 'a'.repeat(64);
		const request = new Request('https://quality.test/v1/inspect-or-finish', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				schema: MEDIA_QUALITY_REQUEST_SCHEMA,
				requestId: `${jobId}:${revisionSnapshotSha256}:${marker.sha256}`,
				jobId,
				revisionSnapshotSha256,
				source: marker,
				expectedDeliveryProfile: {
					container: 'mp4',
					contentType: 'video/mp4',
					videoCodec: 'h264',
					pixelFormat: 'yuv420p',
					audioCodec: 'aac',
					width: 1280,
					height: 720,
					durationSeconds: 8,
					framesPerSecond: 24,
					maxDurationDriftSeconds: 1 / 24,
					requireCompleteFile: true,
					requireFullDecode: true
				},
				operation: 'inspect-or-finish'
			})
		});

		const response = await handleQualityRequest(
			request,
			{ STUDIO_MEDIA: env.STUDIO_MEDIA, QUALITY_INSPECTOR: {} as DurableObjectNamespace },
			() => ({
				async fetch(_input, init) {
					const inspectedBytes = new Uint8Array(await new Response(init?.body).arrayBuffer());
					return Response.json({
						computedSha256: sha256(inspectedBytes),
						byteLength: inspectedBytes.byteLength,
						inspection: {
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
						},
						inspector: { id: 'test-container', version: '1.0.0' }
					});
				}
			})
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as Record<string, unknown>;
		expect(body).toMatchObject({
			schema: MEDIA_QUALITY_RESPONSE_SCHEMA,
			status: 'passed',
			sourceArtifactSha256: marker.sha256
		});
		expect(sha256(String(body.qualityReportJson))).toBe(body.qualityReportSha256);
		expect(sha256(String(body.provenanceJson))).toBe(body.provenanceSha256);
		expect(JSON.parse(String(body.qualityReportJson))).toMatchObject({
			expectedDeliveryProfile: { durationSeconds: 8, width: 1280, height: 720 }
		});
	});
});

async function qualityRequest(): Promise<{
	request: Request;
	env: { STUDIO_MEDIA: R2Bucket; QUALITY_INSPECTOR: DurableObjectNamespace };
}> {
	const jobId = `handler-${crypto.randomUUID()}`;
	const objectKey = `quality-handler/${jobId}/raw`;
	const markerKey = `${objectKey}.custody.json`;
	const stored = await env.STUDIO_MEDIA.put(objectKey, bytes, {
		httpMetadata: { contentType: 'video/mp4' }
	});
	const marker: CustodyMarker = {
		schema: 'media-studio-output-custody/v1',
		jobId,
		providerJobId: `provider-${jobId}`,
		objectKey,
		markerKey,
		sha256: sha256(bytes),
		byteLength: bytes.byteLength,
		contentType: 'video/mp4',
		r2Version: stored.version,
		r2Etag: stored.etag,
		storedAt: '2026-09-01T08:00:00.000Z'
	};
	const revisionSnapshotSha256 = 'a'.repeat(64);
	const request = new Request('https://quality.test/v1/inspect-or-finish', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({
			schema: MEDIA_QUALITY_REQUEST_SCHEMA,
			requestId: `${jobId}:${revisionSnapshotSha256}:${marker.sha256}`,
			jobId,
			revisionSnapshotSha256,
			source: marker,
			expectedDeliveryProfile: {
				container: 'mp4',
				contentType: 'video/mp4',
				videoCodec: 'h264',
				pixelFormat: 'yuv420p',
				audioCodec: 'aac',
				width: 1280,
				height: 720,
				durationSeconds: 8,
				framesPerSecond: 24,
				maxDurationDriftSeconds: 1 / 24,
				requireCompleteFile: true,
				requireFullDecode: true
			},
			operation: 'inspect-or-finish'
		})
	});
	return {
		request,
		env: {
			STUDIO_MEDIA: env.STUDIO_MEDIA,
			QUALITY_INSPECTOR: {} as DurableObjectNamespace
		}
	};
}

describe('quality service inspector availability classification', () => {
	it.each([
		[429, 'unavailable', 503],
		[500, 'unavailable', 503],
		[503, 'unavailable', 503]
	] as const)('maps inspector HTTP %i to %s', async (status, expected, httpStatus) => {
		const { request, env: qualityEnv } = await qualityRequest();
		const response = await handleQualityRequest(request, qualityEnv, () => ({
			async fetch() {
				return new Response('inspector unavailable', { status });
			}
		}));
		expect(response.status).toBe(httpStatus);
		const body = (await response.json()) as { status: string; reasonCode: string };
		expect(body).toMatchObject({
			status: expected,
			reasonCode: 'media_quality_service_unavailable'
		});
	});

	it('keeps inspector 4xx as a content failure', async () => {
		const { request, env: qualityEnv } = await qualityRequest();
		const response = await handleQualityRequest(request, qualityEnv, () => ({
			async fetch() {
				return new Response('bad media', { status: 422 });
			}
		}));
		expect(response.status).toBe(422);
		const body = (await response.json()) as { status: string; reasonCode: string };
		expect(body).toMatchObject({
			status: 'failed',
			reasonCode: 'quality_inspector_http_422'
		});
	});
});
