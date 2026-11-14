import type {
	AdmittedGenerationSpec,
	ProviderJobSnapshot,
	ProviderSubmissionOutcome,
	SubmissionContext
} from '../../src/lib/server/generation/types';
import { isBumperDurationSeconds } from '../../src/lib/media/contracts';

export const GENERATION_QUEUE_SCHEMA = 'media-studio-generation-queue/v1' as const;
export const GENERATION_WORKFLOW_SCHEMA = 'media-studio-generation-workflow/v1' as const;

export interface GenerationQueueMessage {
	schema: typeof GENERATION_QUEUE_SCHEMA;
	jobId: string;
	idempotencyKey: string;
	revisionSnapshotSha256: string;
	approvedMaxUsd: number;
	spec: AdmittedGenerationSpec;
	submissionContext: SubmissionContext;
}

export interface GenerationWorkflowParams extends GenerationQueueMessage {
	workflowSchema: typeof GENERATION_WORKFLOW_SCHEMA;
	queueMessageId: string;
}

export type GenerationFailureClass =
	| 'queue_message_invalid'
	| 'd1_unavailable'
	| 'workflow_dispatch_failed'
	| 'live_provider_secret_missing'
	| 'reference_delivery_misconfigured'
	| 'reference_asset_unavailable'
	| 'live_spend_ceiling_zero'
	| 'approved_spend_invalid'
	| 'generation_cost_exceeds_approval'
	| 'provider_call_already_started'
	| 'provider_submission_unknown'
	| 'provider_submission_rejected'
	| 'provider_poll_failed'
	| 'provider_cancellation_unknown'
	| 'provider_cancellation_rejected'
	| 'provider_terminal_failed'
	| 'provider_output_missing'
	| 'provider_output_disallowed'
	| 'provider_dns_resolution_failed'
	| 'provider_output_too_large'
	| 'custody_write_failed'
	| 'media_quality_service_unavailable'
	| 'media_quality_evidence_invalid'
	| 'media_quality_failed'
	| 'media_finishing_custody_invalid'
	| 'provider_poll_limit_exceeded';

export class GenerationWorkerError extends Error {
	constructor(
		readonly errorClass: GenerationFailureClass,
		message: string,
		readonly retryable: boolean
	) {
		super(message);
		this.name = 'GenerationWorkerError';
	}
}

export interface SafeProviderObservation {
	providerJobId: string;
	model: string;
	status: ProviderJobSnapshot['status'];
	createdAt: number;
	updatedAt: number;
	error?: { code: string; message: string };
	usage?: ProviderJobSnapshot['usage'];
	media?: ProviderJobSnapshot['media'];
	executionExpiresAfterSeconds?: number;
}

export interface CustodyMarker {
	schema: 'media-studio-output-custody/v1';
	jobId: string;
	providerJobId: string;
	objectKey: string;
	markerKey: string;
	sha256: string;
	byteLength: number;
	contentType: 'video/mp4' | 'video/quicktime';
	r2Version: string;
	r2Etag: string;
	storedAt: string;
	originEvidence?: ProviderOriginEvidence;
}

/**
 * Safe HTTP origin metadata observed during live provider retrieval.
 * This evidence is unsigned and must never be presented as a C2PA claim.
 */
export interface ProviderOriginEvidence {
	schema: 'media-studio-provider-origin-evidence/v1';
	evidenceKind: 'unsigned-http-origin-signals';
	signedC2paClaim: false;
	providerModel: string;
	outputHost: string;
	observedAt: string;
	responseHeaders: {
		etag?: string;
		contentDigest?: string;
		digest?: string;
		lastModified?: string;
	};
}

export interface ProviderPollResult {
	observation: SafeProviderObservation;
	custody?: CustodyMarker;
}

export type { ProviderJobSnapshot, ProviderSubmissionOutcome };

const JOB_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u;
const ASSET_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/u;
const PROJECT_ID = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/u;
const SHA256 = /^[a-f0-9]{64}$/u;
const OUTPUT_RASTERS = new Set(['sd-480', 'hd-720', 'full-hd-1080']);
const OUTPUT_RATIOS = new Set(['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'source']);

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const allowed = new Set(keys);
	return Object.keys(value).every((key) => allowed.has(key));
}

function isAdmittedImageReference(value: unknown): boolean {
	return (
		isRecord(value) &&
		hasOnlyKeys(value, ['kind', 'assetId', 'projectId', 'sha256']) &&
		value.kind === 'image' &&
		typeof value.assetId === 'string' &&
		ASSET_ID.test(value.assetId) &&
		typeof value.projectId === 'string' &&
		PROJECT_ID.test(value.projectId) &&
		typeof value.sha256 === 'string' &&
		SHA256.test(value.sha256)
	);
}

function isGenerationSpec(value: unknown): value is AdmittedGenerationSpec {
	if (!isRecord(value) || !isRecord(value.output)) return false;
	const output = value.output;
	if (
		!hasOnlyKeys(output, [
			'raster',
			'aspectRatio',
			'duration',
			'container',
			'generateAudio',
			'watermark',
			'returnLastFrame'
		]) ||
		typeof output.raster !== 'string' ||
		!OUTPUT_RASTERS.has(output.raster) ||
		typeof output.aspectRatio !== 'string' ||
		!OUTPUT_RATIOS.has(output.aspectRatio) ||
		(typeof output.duration !== 'number' &&
			output.duration !== 'automatic' &&
			output.duration !== 'match-source') ||
		(typeof output.duration === 'number' && !isBumperDurationSeconds(output.duration)) ||
		(output.container !== 'mp4' && output.container !== 'mov') ||
		typeof output.generateAudio !== 'boolean' ||
		typeof output.watermark !== 'boolean' ||
		typeof output.returnLastFrame !== 'boolean'
	) {
		return false;
	}
	if (value.kind === 'text-to-video') {
		return (
			hasOnlyKeys(value, ['kind', 'prompt', 'output']) &&
			typeof value.prompt === 'string' &&
			value.prompt.trim().length >= 20
		);
	}
	if (value.kind === 'keyframe-to-video') {
		return (
			hasOnlyKeys(value, ['kind', 'prompt', 'openingFrame', 'closingFrame', 'output']) &&
			(value.prompt === undefined || typeof value.prompt === 'string') &&
			isAdmittedImageReference(value.openingFrame) &&
			(value.closingFrame === undefined || isAdmittedImageReference(value.closingFrame))
		);
	}
	return (
		value.kind === 'reference-to-video' &&
		hasOnlyKeys(value, ['kind', 'intent', 'prompt', 'references', 'output']) &&
		['create', 'edit', 'extend'].includes(String(value.intent)) &&
		(value.prompt === undefined || typeof value.prompt === 'string') &&
		Array.isArray(value.references) &&
		value.references.length >= 1 &&
		value.references.length <= 12 &&
		value.references.every(isAdmittedImageReference)
	);
}

function isSubmissionContext(value: unknown): value is SubmissionContext {
	return isRecord(value) && typeof value.safetyIdentifier === 'string';
}

export function parseGenerationQueueMessage(value: unknown): GenerationQueueMessage {
	if (!isRecord(value) || value.schema !== GENERATION_QUEUE_SCHEMA) {
		throw new GenerationWorkerError(
			'queue_message_invalid',
			'Generation queue message schema is invalid',
			false
		);
	}
	if (
		typeof value.jobId !== 'string' ||
		!JOB_ID.test(value.jobId) ||
		typeof value.idempotencyKey !== 'string' ||
		value.idempotencyKey.length < 8 ||
		typeof value.revisionSnapshotSha256 !== 'string' ||
		!SHA256.test(value.revisionSnapshotSha256) ||
		typeof value.approvedMaxUsd !== 'number' ||
		!Number.isFinite(value.approvedMaxUsd) ||
		value.approvedMaxUsd <= 0 ||
		!isGenerationSpec(value.spec) ||
		!isSubmissionContext(value.submissionContext)
	) {
		throw new GenerationWorkerError(
			'queue_message_invalid',
			'Generation queue message fields are invalid',
			false
		);
	}
	return {
		schema: GENERATION_QUEUE_SCHEMA,
		jobId: value.jobId,
		idempotencyKey: value.idempotencyKey,
		revisionSnapshotSha256: value.revisionSnapshotSha256,
		approvedMaxUsd: value.approvedMaxUsd,
		spec: value.spec,
		submissionContext: value.submissionContext
	};
}

export function toSafeProviderObservation(snapshot: ProviderJobSnapshot): SafeProviderObservation {
	return {
		providerJobId: snapshot.providerJobId,
		model: snapshot.model,
		status: snapshot.status,
		createdAt: snapshot.createdAt,
		updatedAt: snapshot.updatedAt,
		...(snapshot.error ? { error: snapshot.error } : {}),
		...(snapshot.usage ? { usage: snapshot.usage } : {}),
		...(snapshot.media ? { media: snapshot.media } : {}),
		...(snapshot.executionExpiresAfterSeconds === undefined
			? {}
			: { executionExpiresAfterSeconds: snapshot.executionExpiresAfterSeconds })
	};
}

export function workflowInstanceId(jobId: string): string {
	if (!JOB_ID.test(jobId)) {
		throw new GenerationWorkerError('queue_message_invalid', 'Generation job ID is invalid', false);
	}
	return `generation-${jobId}`;
}
