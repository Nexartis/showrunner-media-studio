// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import { createHash } from 'node:crypto';
import type { AdmittedGenerationSpec, GenerationSpec } from '../../src/lib/server/generation/types';
import type { CustodyMarker, GenerationFailureClass } from './contracts';

export const MEDIA_QUALITY_REQUEST_SCHEMA = 'media-studio-media-quality-request/v1' as const;
export const MEDIA_QUALITY_RESPONSE_SCHEMA = 'media-studio-media-quality-response/v1' as const;

const SHA256 = /^[a-f0-9]{64}$/u;
const MAX_RESPONSE_BYTES = 256 * 1024;
const MAX_MARKER_BYTES = 64 * 1024;
const REQUIRED_FRAME_RATE = 24;

export interface MediaDeliveryProfile {
	container: 'mp4';
	contentType: 'video/mp4';
	videoCodec: 'h264';
	pixelFormat: 'yuv420p';
	audioCodec: 'aac' | 'none';
	width?: number;
	height?: number;
	durationSeconds?: number;
	framesPerSecond: 24;
	maxDurationDriftSeconds: number;
	requireCompleteFile: true;
	requireFullDecode: true;
}

export interface MediaQualityInspection {
	container: string;
	contentType: string;
	videoCodec: string;
	pixelFormat: string;
	audioCodec: string;
	width: number;
	height: number;
	durationSeconds: number;
	framesPerSecond: number;
	decodedFrameCount: number;
	audioStreamCount: number;
	containerIntegrity: 'verified' | 'failed';
	decodeIntegrity: 'verified' | 'failed';
	corruptionDetected: boolean;
	truncationDetected: boolean;
}

export interface MediaQualityDecision {
	status: 'passed' | 'failed' | 'unavailable';
	source: CustodyMarker;
	delivery?: CustodyMarker;
	inspection?: MediaQualityInspection;
	qualityReportSha256: string;
	provenanceSha256: string;
	inspectorId: string;
	inspectorVersion: string;
	recordedAt: string;
	reasonCode: string;
	evidenceJson: string;
	failureClass?: Extract<
		GenerationFailureClass,
		| 'media_quality_service_unavailable'
		| 'media_quality_evidence_invalid'
		| 'media_quality_failed'
		| 'media_finishing_custody_invalid'
	>;
}

export interface MediaQualityGateInput {
	jobId: string;
	revisionSnapshotSha256: string;
	spec: AdmittedGenerationSpec;
	source: CustodyMarker;
	bucket: R2Bucket;
}

export interface MediaQualityGatePort {
	inspectOrFinish(input: MediaQualityGateInput): Promise<MediaQualityDecision>;
}

export interface MediaQualityServicePort {
	fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface MediaQualityGateEnv {
	MEDIA_QUALITY_GATE?: MediaQualityServicePort;
}

interface MediaQualityServiceResponse {
	schema: typeof MEDIA_QUALITY_RESPONSE_SCHEMA;
	requestId: string;
	status: 'passed' | 'failed' | 'unavailable';
	sourceArtifactSha256: string;
	deliveryArtifact?: CustodyMarker;
	inspection?: MediaQualityInspection;
	qualityReportSha256: string;
	provenanceSha256: string;
	qualityReportJson: string;
	provenanceJson: string;
	inspector: { id: string; version: string };
	recordedAt: string;
	reasonCode?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function dimensionsFor(
	spec: GenerationSpec | AdmittedGenerationSpec
): { width: number; height: number } | undefined {
	if (spec.output.aspectRatio === 'source') return undefined;
	const height =
		spec.output.raster === 'sd-480' ? 480 : spec.output.raster === 'hd-720' ? 720 : 1080;
	const [numerator, denominator] = spec.output.aspectRatio.split(':').map(Number);
	if (!numerator || !denominator) return undefined;
	const approximateWidth = Math.round((height * numerator) / denominator);
	const width = approximateWidth % 2 === 0 ? approximateWidth : approximateWidth + 1;
	return { width, height };
}

export function mediaDeliveryProfile(
	spec: GenerationSpec | AdmittedGenerationSpec
): MediaDeliveryProfile {
	const dimensions = dimensionsFor(spec);
	return {
		container: 'mp4',
		contentType: 'video/mp4',
		videoCodec: 'h264',
		pixelFormat: 'yuv420p',
		audioCodec: spec.output.generateAudio ? 'aac' : 'none',
		...(dimensions ?? {}),
		...(typeof spec.output.duration === 'number' ? { durationSeconds: spec.output.duration } : {}),
		framesPerSecond: REQUIRED_FRAME_RATE,
		maxDurationDriftSeconds: 1 / REQUIRED_FRAME_RATE,
		requireCompleteFile: true,
		requireFullDecode: true
	};
}

function requestId(input: MediaQualityGateInput): string {
	return `${input.jobId}:${input.revisionSnapshotSha256}:${input.source.sha256}`;
}

function parseCustodyMarker(value: unknown): CustodyMarker | undefined {
	if (
		!isRecord(value) ||
		value.schema !== 'media-studio-output-custody/v1' ||
		typeof value.jobId !== 'string' ||
		typeof value.providerJobId !== 'string' ||
		typeof value.objectKey !== 'string' ||
		typeof value.markerKey !== 'string' ||
		typeof value.sha256 !== 'string' ||
		!SHA256.test(value.sha256) ||
		typeof value.byteLength !== 'number' ||
		!Number.isSafeInteger(value.byteLength) ||
		value.byteLength <= 0 ||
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

function parseInspection(value: unknown): MediaQualityInspection | undefined {
	if (!isRecord(value)) return undefined;
	const stringFields = [
		'container',
		'contentType',
		'videoCodec',
		'pixelFormat',
		'audioCodec'
	] as const;
	const numberFields = [
		'width',
		'height',
		'durationSeconds',
		'framesPerSecond',
		'decodedFrameCount',
		'audioStreamCount'
	] as const;
	if (stringFields.some((field) => typeof value[field] !== 'string')) return undefined;
	if (
		numberFields.some(
			(field) => typeof value[field] !== 'number' || !Number.isFinite(value[field] as number)
		)
	) {
		return undefined;
	}
	if (
		(value.containerIntegrity !== 'verified' && value.containerIntegrity !== 'failed') ||
		(value.decodeIntegrity !== 'verified' && value.decodeIntegrity !== 'failed') ||
		typeof value.corruptionDetected !== 'boolean' ||
		typeof value.truncationDetected !== 'boolean'
	) {
		return undefined;
	}
	return value as unknown as MediaQualityInspection;
}

function parseServiceResponse(value: unknown): MediaQualityServiceResponse | undefined {
	if (
		!isRecord(value) ||
		value.schema !== MEDIA_QUALITY_RESPONSE_SCHEMA ||
		typeof value.requestId !== 'string' ||
		(value.status !== 'passed' && value.status !== 'failed' && value.status !== 'unavailable') ||
		typeof value.sourceArtifactSha256 !== 'string' ||
		!SHA256.test(value.sourceArtifactSha256) ||
		typeof value.qualityReportSha256 !== 'string' ||
		!SHA256.test(value.qualityReportSha256) ||
		typeof value.provenanceSha256 !== 'string' ||
		!SHA256.test(value.provenanceSha256) ||
		typeof value.qualityReportJson !== 'string' ||
		!value.qualityReportJson ||
		typeof value.provenanceJson !== 'string' ||
		!value.provenanceJson ||
		!isRecord(value.inspector) ||
		typeof value.inspector.id !== 'string' ||
		!value.inspector.id.trim() ||
		typeof value.inspector.version !== 'string' ||
		!value.inspector.version.trim() ||
		typeof value.recordedAt !== 'string' ||
		!value.recordedAt
	) {
		return undefined;
	}
	const deliveryArtifact =
		value.deliveryArtifact === undefined ? undefined : parseCustodyMarker(value.deliveryArtifact);
	const inspection = value.inspection === undefined ? undefined : parseInspection(value.inspection);
	if (value.deliveryArtifact !== undefined && !deliveryArtifact) return undefined;
	if (value.inspection !== undefined && !inspection) return undefined;
	return {
		schema: MEDIA_QUALITY_RESPONSE_SCHEMA,
		requestId: value.requestId,
		status: value.status,
		sourceArtifactSha256: value.sourceArtifactSha256,
		...(deliveryArtifact ? { deliveryArtifact } : {}),
		...(inspection ? { inspection } : {}),
		qualityReportSha256: value.qualityReportSha256,
		provenanceSha256: value.provenanceSha256,
		qualityReportJson: value.qualityReportJson,
		provenanceJson: value.provenanceJson,
		inspector: { id: value.inspector.id, version: value.inspector.version },
		recordedAt: value.recordedAt,
		...(typeof value.reasonCode === 'string' ? { reasonCode: value.reasonCode } : {})
	};
}

async function localDecision(input: {
	status: 'failed' | 'unavailable';
	source: CustodyMarker;
	reasonCode: string;
	failureClass: MediaQualityDecision['failureClass'];
}): Promise<MediaQualityDecision> {
	const recordedAt = new Date().toISOString();
	const evidence = {
		schema: 'media-studio-media-quality-local-decision/v1',
		status: input.status,
		sourceArtifactSha256: input.source.sha256,
		reasonCode: input.reasonCode,
		inspectorId: 'media-studio-worker-quality-gate',
		inspectorVersion: '1.0.0',
		recordedAt
	};
	const qualityReportJson = JSON.stringify(evidence);
	const provenanceJson = JSON.stringify({ source: input.source, decision: evidence });
	const qualityReportSha256 = await sha256Hex(qualityReportJson);
	const provenanceSha256 = await sha256Hex(provenanceJson);
	const evidenceJson = JSON.stringify({
		qualityReportJson,
		provenanceJson,
		qualityReportSha256,
		provenanceSha256
	});
	return {
		status: input.status,
		source: input.source,
		qualityReportSha256,
		provenanceSha256,
		inspectorId: evidence.inspectorId,
		inspectorVersion: evidence.inspectorVersion,
		recordedAt,
		reasonCode: input.reasonCode,
		evidenceJson,
		...(input.failureClass ? { failureClass: input.failureClass } : {})
	};
}

export function mediaInspectionIssues(
	inspection: MediaQualityInspection,
	profile: MediaDeliveryProfile,
	delivery: CustodyMarker
): string[] {
	const issues: string[] = [];
	if (
		delivery.contentType !== profile.contentType ||
		inspection.contentType !== profile.contentType
	) {
		issues.push('wrong_mime');
	}
	if (inspection.container !== profile.container) issues.push('wrong_container');
	if (inspection.videoCodec !== profile.videoCodec) issues.push('wrong_video_codec');
	if (inspection.pixelFormat !== profile.pixelFormat) issues.push('wrong_pixel_format');
	if (inspection.audioCodec !== profile.audioCodec) issues.push('wrong_audio_codec');
	if (profile.audioCodec === 'aac' && inspection.audioStreamCount < 1) issues.push('audio_missing');
	if (profile.audioCodec === 'none' && inspection.audioStreamCount !== 0) {
		issues.push('unexpected_audio');
	}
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
	if (Math.abs(inspection.decodedFrameCount - expectedFrames) > 1)
		issues.push('frame_count_mismatch');
	if (inspection.containerIntegrity !== 'verified') issues.push('container_integrity_failed');
	if (inspection.decodeIntegrity !== 'verified') issues.push('decode_integrity_failed');
	if (inspection.corruptionDetected) issues.push('corruption_detected');
	if (inspection.truncationDetected) issues.push('truncation_detected');
	return issues;
}

async function verifyCustody(bucket: R2Bucket, marker: CustodyMarker): Promise<boolean> {
	const [object, markerObject] = await Promise.all([
		bucket.get(marker.objectKey),
		bucket.get(marker.markerKey)
	]);
	if (
		!object ||
		!object.body ||
		!markerObject ||
		markerObject.size > MAX_MARKER_BYTES ||
		object.size !== marker.byteLength ||
		object.version !== marker.r2Version ||
		object.etag !== marker.r2Etag ||
		object.httpMetadata?.contentType !== marker.contentType
	) {
		return false;
	}
	let byteLength = 0;
	const digest = createHash('sha256');
	const reader = object.body.getReader();
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			byteLength += chunk.value.byteLength;
			if (byteLength > marker.byteLength) return false;
			digest.update(chunk.value);
		}
	} catch {
		return false;
	} finally {
		reader.releaseLock();
	}
	if (byteLength !== marker.byteLength || digest.digest('hex') !== marker.sha256) return false;
	const markerText = await markerObject.text();
	if (markerText.length > MAX_MARKER_BYTES) return false;
	let persisted: CustodyMarker | undefined;
	try {
		persisted = parseCustodyMarker(JSON.parse(markerText) as unknown);
	} catch {
		return false;
	}
	return Boolean(
		persisted &&
		persisted.jobId === marker.jobId &&
		persisted.providerJobId === marker.providerJobId &&
		persisted.objectKey === marker.objectKey &&
		persisted.markerKey === marker.markerKey &&
		persisted.sha256 === marker.sha256 &&
		persisted.byteLength === marker.byteLength &&
		persisted.contentType === marker.contentType &&
		persisted.r2Version === marker.r2Version &&
		persisted.r2Etag === marker.r2Etag
	);
}

export class UnavailableMediaQualityGate implements MediaQualityGatePort {
	async inspectOrFinish(input: MediaQualityGateInput): Promise<MediaQualityDecision> {
		return localDecision({
			status: 'unavailable',
			source: input.source,
			reasonCode: 'explicit_media_quality_service_required',
			failureClass: 'media_quality_service_unavailable'
		});
	}
}

export class BindingMediaQualityGate implements MediaQualityGatePort {
	constructor(private readonly service: MediaQualityServicePort) {}

	async inspectOrFinish(input: MediaQualityGateInput): Promise<MediaQualityDecision> {
		if (!(await verifyCustody(input.bucket, input.source))) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: 'raw_custody_invalid',
				failureClass: 'media_finishing_custody_invalid'
			});
		}
		const expectedProfile = mediaDeliveryProfile(input.spec);
		const expectedRequestId = requestId(input);
		let response: Response;
		try {
			response = await this.service.fetch('https://media-quality.internal/v1/inspect-or-finish', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					schema: MEDIA_QUALITY_REQUEST_SCHEMA,
					requestId: expectedRequestId,
					jobId: input.jobId,
					revisionSnapshotSha256: input.revisionSnapshotSha256,
					source: input.source,
					expectedDeliveryProfile: expectedProfile,
					operation: 'inspect-or-finish'
				})
			});
		} catch {
			return localDecision({
				status: 'unavailable',
				source: input.source,
				reasonCode: 'media_quality_service_fetch_failed',
				failureClass: 'media_quality_service_unavailable'
			});
		}
		if (response.status === 422) {
			// The quality Worker answers a content rejection with a 422 carrying
			// the full failure envelope. Mapping every !ok to `unavailable`
			// would persist a rejected asset as a service outage, so the
			// envelope is verified and mapped to a content failure. An
			// unverifiable 422 envelope is a protocol defect, not an outage.
			const declaredFailureBytes = Number(response.headers.get('content-length'));
			let failureEnvelope: MediaQualityServiceResponse | undefined;
			if (!(Number.isFinite(declaredFailureBytes) && declaredFailureBytes > MAX_RESPONSE_BYTES)) {
				let failureText: string | undefined;
				try {
					failureText = await response.text();
				} catch {
					failureText = undefined;
				}
				if (failureText !== undefined && failureText.length <= MAX_RESPONSE_BYTES) {
					try {
						failureEnvelope = parseServiceResponse(JSON.parse(failureText) as unknown);
					} catch {
						failureEnvelope = undefined;
					}
				}
			}
			if (
				!failureEnvelope ||
				failureEnvelope.status !== 'failed' ||
				failureEnvelope.requestId !== expectedRequestId ||
				failureEnvelope.sourceArtifactSha256 !== input.source.sha256 ||
				(await sha256Hex(failureEnvelope.qualityReportJson)) !==
					failureEnvelope.qualityReportSha256 ||
				(await sha256Hex(failureEnvelope.provenanceJson)) !== failureEnvelope.provenanceSha256
			) {
				return localDecision({
					status: 'failed',
					source: input.source,
					reasonCode: 'media_quality_failure_envelope_invalid',
					failureClass: 'media_quality_evidence_invalid'
				});
			}
			return {
				status: 'failed',
				source: input.source,
				...(failureEnvelope.inspection ? { inspection: failureEnvelope.inspection } : {}),
				qualityReportSha256: failureEnvelope.qualityReportSha256,
				provenanceSha256: failureEnvelope.provenanceSha256,
				inspectorId: failureEnvelope.inspector.id,
				inspectorVersion: failureEnvelope.inspector.version,
				recordedAt: failureEnvelope.recordedAt,
				reasonCode: failureEnvelope.reasonCode ?? 'media_quality_failed',
				evidenceJson: JSON.stringify(failureEnvelope),
				failureClass: 'media_quality_failed'
			};
		}
		if (!response.ok) {
			return localDecision({
				status: 'unavailable',
				source: input.source,
				reasonCode: `media_quality_service_http_${response.status}`,
				failureClass: 'media_quality_service_unavailable'
			});
		}
		const declaredLength = Number(response.headers.get('content-length'));
		if (Number.isFinite(declaredLength) && declaredLength > MAX_RESPONSE_BYTES) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: 'media_quality_response_too_large',
				failureClass: 'media_quality_evidence_invalid'
			});
		}
		const text = await response.text();
		if (text.length > MAX_RESPONSE_BYTES) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: 'media_quality_response_too_large',
				failureClass: 'media_quality_evidence_invalid'
			});
		}
		let parsed: MediaQualityServiceResponse | undefined;
		try {
			parsed = parseServiceResponse(JSON.parse(text) as unknown);
		} catch {
			parsed = undefined;
		}
		if (
			!parsed ||
			parsed.requestId !== expectedRequestId ||
			parsed.sourceArtifactSha256 !== input.source.sha256 ||
			(await sha256Hex(parsed.qualityReportJson)) !== parsed.qualityReportSha256 ||
			(await sha256Hex(parsed.provenanceJson)) !== parsed.provenanceSha256
		) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: 'media_quality_evidence_mismatch',
				failureClass: 'media_quality_evidence_invalid'
			});
		}
		if (parsed.status !== 'passed') {
			const evidenceJson = JSON.stringify(parsed);
			return {
				status: parsed.status,
				source: input.source,
				...(parsed.inspection ? { inspection: parsed.inspection } : {}),
				qualityReportSha256: parsed.qualityReportSha256,
				provenanceSha256: parsed.provenanceSha256,
				inspectorId: parsed.inspector.id,
				inspectorVersion: parsed.inspector.version,
				recordedAt: parsed.recordedAt,
				reasonCode:
					parsed.reasonCode ??
					(parsed.status === 'unavailable'
						? 'media_quality_service_unavailable'
						: 'media_quality_failed'),
				evidenceJson,
				failureClass:
					parsed.status === 'unavailable'
						? 'media_quality_service_unavailable'
						: 'media_quality_failed'
			};
		}
		if (!parsed.deliveryArtifact || !parsed.inspection) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: 'passed_evidence_missing_delivery_or_inspection',
				failureClass: 'media_quality_evidence_invalid'
			});
		}
		const delivery = parsed.deliveryArtifact;
		if (delivery.jobId !== input.jobId || !(await verifyCustody(input.bucket, delivery))) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: 'finished_delivery_custody_invalid',
				failureClass: 'media_finishing_custody_invalid'
			});
		}
		const issues = mediaInspectionIssues(parsed.inspection, expectedProfile, delivery);
		if (issues.length > 0) {
			return localDecision({
				status: 'failed',
				source: input.source,
				reasonCode: `media_profile_rejected:${issues.join(',')}`,
				failureClass: 'media_quality_failed'
			});
		}
		return {
			status: 'passed',
			source: input.source,
			delivery,
			inspection: parsed.inspection,
			qualityReportSha256: parsed.qualityReportSha256,
			provenanceSha256: parsed.provenanceSha256,
			inspectorId: parsed.inspector.id,
			inspectorVersion: parsed.inspector.version,
			recordedAt: parsed.recordedAt,
			reasonCode: parsed.reasonCode ?? 'media_quality_passed',
			evidenceJson: JSON.stringify(parsed)
		};
	}
}

export function createMediaQualityGate(env: MediaQualityGateEnv): MediaQualityGatePort {
	return env.MEDIA_QUALITY_GATE
		? new BindingMediaQualityGate(env.MEDIA_QUALITY_GATE)
		: new UnavailableMediaQualityGate();
}

export async function unavailableMediaQualityDecision(
	input: MediaQualityGateInput,
	reasonCode: string
): Promise<MediaQualityDecision> {
	return localDecision({
		status: 'unavailable',
		source: input.source,
		reasonCode,
		failureClass: 'media_quality_service_unavailable'
	});
}
