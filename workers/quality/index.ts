import { Container, getContainer } from '@cloudflare/containers';

import {
	MEDIA_QUALITY_REQUEST_SCHEMA,
	MEDIA_QUALITY_RESPONSE_SCHEMA,
	type MediaDeliveryProfile,
	type MediaQualityInspection
} from '../generation/media-quality';
import type { CustodyMarker } from '../generation/contracts';

const SHA256 = /^[a-f0-9]{64}$/u;
const JOB_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u;
const MAX_REQUEST_BYTES = 64 * 1024;
// Intentional Cloudflare Container ephemeral-disk and 9-minute full-decode inspection
// cap for short-form generated video clips (not desktop Studio / DJ-set intake).
// Keep synchronized with workers/quality/inspector.py and the pinned container image
// digest in wrangler.quality.jsonc.
const MAX_MEDIA_BYTES = 100 * 1024 * 1024;
const INSPECTOR_TIMEOUT_MS = 10 * 60 * 1000;

interface QualityEnv {
	STUDIO_MEDIA: R2Bucket;
	QUALITY_INSPECTOR: DurableObjectNamespace<QualityInspectorContainer>;
}

export type QualityInspectorResolver = (
	env: QualityEnv,
	source: CustodyMarker
) => { fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> };

const resolveQualityInspector: QualityInspectorResolver = (env, source) =>
	getContainer(env.QUALITY_INSPECTOR, source.sha256.slice(0, 2));

interface QualityRequest {
	schema: typeof MEDIA_QUALITY_REQUEST_SCHEMA;
	requestId: string;
	jobId: string;
	revisionSnapshotSha256: string;
	source: CustodyMarker;
	expectedDeliveryProfile: MediaDeliveryProfile;
	operation: 'inspect-or-finish';
}

interface ContainerInspection {
	computedSha256: string;
	byteLength: number;
	inspection: MediaQualityInspection;
	inspector: { id: string; version: string };
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseSource(value: unknown): CustodyMarker | undefined {
	if (
		!isRecord(value) ||
		value.schema !== 'media-studio-output-custody/v1' ||
		typeof value.jobId !== 'string' ||
		!JOB_ID.test(value.jobId) ||
		typeof value.providerJobId !== 'string' ||
		!value.providerJobId ||
		typeof value.objectKey !== 'string' ||
		!value.objectKey ||
		typeof value.markerKey !== 'string' ||
		!value.markerKey ||
		typeof value.sha256 !== 'string' ||
		!SHA256.test(value.sha256) ||
		typeof value.byteLength !== 'number' ||
		!Number.isSafeInteger(value.byteLength) ||
		value.byteLength <= 0 ||
		value.byteLength > MAX_MEDIA_BYTES ||
		(value.contentType !== 'video/mp4' && value.contentType !== 'video/quicktime') ||
		typeof value.r2Version !== 'string' ||
		!value.r2Version ||
		typeof value.r2Etag !== 'string' ||
		!value.r2Etag ||
		typeof value.storedAt !== 'string' ||
		!value.storedAt
	) {
		return undefined;
	}
	return value as unknown as CustodyMarker;
}

function parseProfile(value: unknown): MediaDeliveryProfile | undefined {
	if (
		!isRecord(value) ||
		value.container !== 'mp4' ||
		value.contentType !== 'video/mp4' ||
		value.videoCodec !== 'h264' ||
		value.pixelFormat !== 'yuv420p' ||
		(value.audioCodec !== 'aac' && value.audioCodec !== 'none') ||
		value.framesPerSecond !== 24 ||
		typeof value.maxDurationDriftSeconds !== 'number' ||
		!Number.isFinite(value.maxDurationDriftSeconds) ||
		value.maxDurationDriftSeconds <= 0 ||
		value.requireCompleteFile !== true ||
		value.requireFullDecode !== true ||
		(value.width !== undefined &&
			(typeof value.width !== 'number' ||
				!Number.isSafeInteger(value.width) ||
				value.width <= 0)) ||
		(value.height !== undefined &&
			(typeof value.height !== 'number' ||
				!Number.isSafeInteger(value.height) ||
				value.height <= 0)) ||
		(value.durationSeconds !== undefined &&
			(typeof value.durationSeconds !== 'number' ||
				!Number.isFinite(value.durationSeconds) ||
				value.durationSeconds <= 0))
	) {
		return undefined;
	}
	return value as unknown as MediaDeliveryProfile;
}

function parseRequest(value: unknown): QualityRequest | undefined {
	if (
		!isRecord(value) ||
		value.schema !== MEDIA_QUALITY_REQUEST_SCHEMA ||
		value.operation !== 'inspect-or-finish' ||
		typeof value.requestId !== 'string' ||
		!value.requestId ||
		typeof value.jobId !== 'string' ||
		!JOB_ID.test(value.jobId) ||
		typeof value.revisionSnapshotSha256 !== 'string' ||
		!SHA256.test(value.revisionSnapshotSha256)
	) {
		return undefined;
	}
	const source = parseSource(value.source);
	const expectedDeliveryProfile = parseProfile(value.expectedDeliveryProfile);
	if (!source || !expectedDeliveryProfile || source.jobId !== value.jobId) return undefined;
	const expectedRequestId = `${value.jobId}:${value.revisionSnapshotSha256}:${source.sha256}`;
	if (value.requestId !== expectedRequestId) return undefined;
	return {
		schema: MEDIA_QUALITY_REQUEST_SCHEMA,
		requestId: value.requestId,
		jobId: value.jobId,
		revisionSnapshotSha256: value.revisionSnapshotSha256,
		source,
		expectedDeliveryProfile,
		operation: 'inspect-or-finish'
	};
}

function parseInspection(value: unknown): ContainerInspection | undefined {
	if (
		!isRecord(value) ||
		typeof value.computedSha256 !== 'string' ||
		!SHA256.test(value.computedSha256) ||
		typeof value.byteLength !== 'number' ||
		!Number.isSafeInteger(value.byteLength) ||
		!isRecord(value.inspection) ||
		!isRecord(value.inspector) ||
		typeof value.inspector.id !== 'string' ||
		!value.inspector.id ||
		typeof value.inspector.version !== 'string' ||
		!value.inspector.version
	) {
		return undefined;
	}
	const inspection = value.inspection;
	for (const key of [
		'container',
		'contentType',
		'videoCodec',
		'pixelFormat',
		'audioCodec'
	] as const) {
		if (typeof inspection[key] !== 'string') return undefined;
	}
	for (const key of [
		'width',
		'height',
		'durationSeconds',
		'framesPerSecond',
		'decodedFrameCount',
		'audioStreamCount'
	] as const) {
		if (typeof inspection[key] !== 'number' || !Number.isFinite(inspection[key])) return undefined;
	}
	if (
		(inspection.containerIntegrity !== 'verified' && inspection.containerIntegrity !== 'failed') ||
		(inspection.decodeIntegrity !== 'verified' && inspection.decodeIntegrity !== 'failed') ||
		typeof inspection.corruptionDetected !== 'boolean' ||
		typeof inspection.truncationDetected !== 'boolean'
	) {
		return undefined;
	}
	return value as unknown as ContainerInspection;
}

function qualityIssues(
	inspection: MediaQualityInspection,
	profile: MediaDeliveryProfile,
	source: CustodyMarker
): string[] {
	const issues: string[] = [];
	if (
		source.contentType !== profile.contentType ||
		inspection.contentType !== profile.contentType
	) {
		issues.push('wrong_mime');
	}
	if (inspection.container !== profile.container) issues.push('wrong_container');
	if (inspection.videoCodec !== profile.videoCodec) issues.push('wrong_video_codec');
	if (inspection.pixelFormat !== profile.pixelFormat) issues.push('wrong_pixel_format');
	if (inspection.audioCodec !== profile.audioCodec) issues.push('wrong_audio_codec');
	if (profile.audioCodec === 'aac' && inspection.audioStreamCount < 1) issues.push('audio_missing');
	if (profile.audioCodec === 'none' && inspection.audioStreamCount !== 0)
		issues.push('unexpected_audio');
	if (profile.width !== undefined && inspection.width !== profile.width) issues.push('wrong_width');
	if (profile.height !== undefined && inspection.height !== profile.height)
		issues.push('wrong_height');
	if (Math.abs(inspection.framesPerSecond - profile.framesPerSecond) > 0.01) {
		issues.push('wrong_frame_rate');
	}
	if (
		profile.durationSeconds !== undefined &&
		Math.abs(inspection.durationSeconds - profile.durationSeconds) > profile.maxDurationDriftSeconds
	) {
		issues.push('wrong_duration');
	}
	const expectedFrames = inspection.durationSeconds * inspection.framesPerSecond;
	if (Math.abs(inspection.decodedFrameCount - expectedFrames) > 1) {
		issues.push('frame_count_mismatch');
	}
	if (inspection.containerIntegrity !== 'verified') issues.push('container_integrity_failed');
	if (inspection.decodeIntegrity !== 'verified') issues.push('decode_integrity_failed');
	if (inspection.corruptionDetected) issues.push('corruption_detected');
	if (inspection.truncationDetected) issues.push('truncation_detected');
	return issues;
}

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function responseBody(input: {
	request: QualityRequest;
	status: 'passed' | 'failed' | 'unavailable';
	reasonCode: string;
	recordedAt: string;
	inspection?: MediaQualityInspection;
	inspector?: { id: string; version: string };
}) {
	const inspector = input.inspector ?? {
		id: 'media-studio-container-quality-gate',
		version: 'unavailable'
	};
	const report = {
		schema: 'media-studio-technical-quality-report/v1',
		requestId: input.request.requestId,
		sourceArtifactSha256: input.request.source.sha256,
		status: input.status,
		reasonCode: input.reasonCode,
		expectedDeliveryProfile: input.request.expectedDeliveryProfile,
		...(input.inspection ? { inspection: input.inspection } : {}),
		inspector,
		recordedAt: input.recordedAt
	};
	const reportJson = JSON.stringify(report);
	const qualityReportSha256 = await sha256Hex(reportJson);
	const provenanceJson = JSON.stringify({
		schema: 'media-studio-technical-quality-provenance/v1',
		source: input.request.source,
		qualityReportSha256,
		inspector,
		recordedAt: input.recordedAt
	});
	const provenanceSha256 = await sha256Hex(provenanceJson);
	return {
		schema: MEDIA_QUALITY_RESPONSE_SCHEMA,
		requestId: input.request.requestId,
		status: input.status,
		sourceArtifactSha256: input.request.source.sha256,
		...(input.status === 'passed' ? { deliveryArtifact: input.request.source } : {}),
		...(input.inspection ? { inspection: input.inspection } : {}),
		qualityReportSha256,
		provenanceSha256,
		qualityReportJson: reportJson,
		provenanceJson,
		inspector,
		recordedAt: input.recordedAt,
		reasonCode: input.reasonCode
	};
}

async function decisionResponse(
	request: QualityRequest,
	status: 'failed' | 'unavailable',
	reasonCode: string,
	inspection?: MediaQualityInspection,
	inspector?: { id: string; version: string }
): Promise<Response> {
	const body = await responseBody({
		request,
		status,
		reasonCode,
		recordedAt: new Date().toISOString(),
		...(inspection ? { inspection } : {}),
		...(inspector ? { inspector } : {})
	});
	return Response.json(body, { status: status === 'unavailable' ? 503 : 422 });
}

export async function handleQualityRequest(
	request: Request,
	env: QualityEnv,
	resolveInspector: QualityInspectorResolver = resolveQualityInspector
): Promise<Response> {
	const url = new URL(request.url);
	if (request.method !== 'POST' || url.pathname !== '/v1/inspect-or-finish') {
		return new Response('Not found', { status: 404 });
	}
	const declaredLength = Number(request.headers.get('content-length'));
	if (Number.isFinite(declaredLength) && declaredLength > MAX_REQUEST_BYTES) {
		return new Response('Request too large', { status: 413 });
	}
	let requestText: string;
	try {
		requestText = await request.text();
	} catch {
		return new Response('Invalid request', { status: 400 });
	}
	if (requestText.length > MAX_REQUEST_BYTES)
		return new Response('Request too large', { status: 413 });
	let parsed: QualityRequest | undefined;
	try {
		parsed = parseRequest(JSON.parse(requestText) as unknown);
	} catch {
		parsed = undefined;
	}
	if (!parsed) return new Response('Invalid request', { status: 400 });

	let sourceObject: R2ObjectBody | null;
	try {
		sourceObject = await env.STUDIO_MEDIA.get(parsed.source.objectKey);
	} catch {
		return decisionResponse(parsed, 'unavailable', 'quality_source_read_unavailable');
	}
	if (
		!sourceObject ||
		!sourceObject.body ||
		sourceObject.size !== parsed.source.byteLength ||
		sourceObject.version !== parsed.source.r2Version ||
		sourceObject.etag !== parsed.source.r2Etag ||
		sourceObject.httpMetadata?.contentType !== parsed.source.contentType
	) {
		return decisionResponse(parsed, 'failed', 'quality_source_custody_mismatch');
	}

	let containerResponse: Response;
	try {
		const inspector = resolveInspector(env, parsed.source);
		containerResponse = await inspector.fetch('http://quality-inspector.internal/inspect', {
			method: 'POST',
			headers: {
				'content-type': 'application/octet-stream',
				'content-length': String(sourceObject.size)
			},
			body: sourceObject.body,
			signal: AbortSignal.timeout(INSPECTOR_TIMEOUT_MS)
		});
	} catch {
		return decisionResponse(parsed, 'unavailable', 'quality_inspector_unavailable');
	}
	if (!containerResponse.ok) {
		// Inspector overload/outage is an availability problem, not a verdict
		// about the media. Only 4xx responses (and evidence mismatch below) are
		// content failures.
		if (containerResponse.status === 429 || containerResponse.status >= 500) {
			return decisionResponse(parsed, 'unavailable', 'media_quality_service_unavailable');
		}
		return decisionResponse(parsed, 'failed', `quality_inspector_http_${containerResponse.status}`);
	}
	let inspected: ContainerInspection | undefined;
	try {
		const body = await containerResponse.json<unknown>();
		inspected = parseInspection(body);
	} catch {
		inspected = undefined;
	}
	if (
		!inspected ||
		inspected.computedSha256 !== parsed.source.sha256 ||
		inspected.byteLength !== parsed.source.byteLength
	) {
		return decisionResponse(parsed, 'failed', 'quality_inspector_evidence_invalid');
	}
	const issues = qualityIssues(inspected.inspection, parsed.expectedDeliveryProfile, parsed.source);
	if (issues.length > 0) {
		return decisionResponse(
			parsed,
			'failed',
			`media_profile_rejected:${issues.join(',')}`,
			inspected.inspection,
			inspected.inspector
		);
	}
	return Response.json(
		await responseBody({
			request: parsed,
			status: 'passed',
			reasonCode: 'media_quality_passed',
			recordedAt: new Date().toISOString(),
			inspection: inspected.inspection,
			inspector: inspected.inspector
		})
	);
}

export class QualityInspectorContainer extends Container {
	defaultPort = 8080;
	sleepAfter = '5m';
}

export default {
	fetch: handleQualityRequest
} satisfies ExportedHandler<QualityEnv>;
