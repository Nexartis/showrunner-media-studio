// SPDX-License-Identifier: MIT
import type { GenerationState } from './state';
import type { AdmittedGenerationSpec, AdmittedImageGenerationReference } from './types';
import {
	resolveStudioProjectAccess,
	type StudioProjectAccessResolver
} from '../studio-project-access';
import { createGenerationAdmissionTrustEvent } from '../../platform/trust-events';
import {
	GENERATION_QUEUE_SCHEMA,
	parseGenerationQueueMessage,
	type GenerationQueueMessage
} from '../../../../workers/generation/contracts';

const SHA256 = /^[a-f0-9]{64}$/u;
const DISPATCH_LEASE_MS = 30_000;

export interface CloudGenerationSubmission {
	mode: 'live';
	projectId: string;
	briefRevision: number;
	revisionSnapshotSha256: string;
	spec: AdmittedGenerationSpec;
	referenceRights: ReferenceRightsAttestation[];
	referencesRightsComplete: true;
	spendApproval: {
		approved: true;
		amountUsd: number;
		currency: 'USD';
	};
}

export interface ReferenceRightsAttestation {
	assetId: string;
	projectId: string;
	sha256: string;
	ownership: 'owned' | 'licensed';
	territory: 'worldwide';
	expiresAt?: string;
	trademarkCleared: true;
	likenessCleared: true;
	voiceCleared: true;
	providerDisclosureAllowed: true;
}

export interface CloudGenerationJobProjection {
	id: string;
	tenantRef: string;
	projectId: string;
	briefRevision: number;
	status: GenerationState;
	revision: number;
	specDigest: string;
	revisionSnapshotSha256: string;
	submittedBy: string;
	authorityDecisionId: string;
	approvedMaxUsd: number;
	reservedUsd?: number;
	actualCostUsd?: number;
	admissionReceiptId?: string;
	providerJobId?: string;
	providerStatus?: string;
	failureClass?: string;
	queueDispatchState: 'pending' | 'enqueued' | 'failed';
	output?: {
		objectKey: string;
		markerKey: string;
		sha256: string;
		byteLength: number;
		contentType: string;
	};
	createdAt: string;
	updatedAt: string;
}

export type CloudAdmissionStoreResult =
	| { disposition: 'dispatch'; job: CloudGenerationJobProjection }
	| { disposition: 'duplicate'; job: CloudGenerationJobProjection };

export interface CloudGenerationAdmissionStore {
	claimAdmission(input: {
		job: CloudGenerationJobProjection;
		idempotencyKey: string;
		budgetDay: string;
		dailyCeilingMicrousd: number;
		reservedMicrousd: number;
		evidence: CloudAdmissionEvidence;
		now: string;
		staleBefore: string;
	}): Promise<CloudAdmissionStoreResult>;
	markEnqueued(jobId: string, at: string): Promise<CloudGenerationJobProjection>;
	markDispatchFailed(jobId: string, at: string): Promise<void>;
	getJob(jobId: string, tenantRef?: string): Promise<CloudGenerationJobProjection | undefined>;
	listJobs(tenantRef?: string): Promise<CloudGenerationJobProjection[]>;
}

export interface CloudAdmissionEvidence {
	immutableSpecJson: string;
	rightsSnapshotJson: string;
	effectivePricingJson: string;
	quoteEvidenceJson: string;
	receipt: {
		id: string;
		documentSha256: string;
		documentJson: string;
	};
}

export interface CloudPricingPolicy {
	schema: 'media-studio-pricing-policy/v1';
	id: string;
	version: string;
	currency: 'USD';
	providerUsageUnit: 'completion-token';
	microusdPerMillionCompletionTokens: number;
}

export interface CloudGenerationQueue {
	send(message: GenerationQueueMessage): Promise<void>;
}

export interface CloudGenerationAdmissionService {
	admit(input: {
		submission: CloudGenerationSubmission;
		specDigest: string;
		actorId: string;
		authorityDecisionId: string;
		tenantRef: string;
	}): Promise<{ job: CloudGenerationJobProjection; duplicate: boolean }>;
}

export interface CloudRecoveryCandidate {
	outcome: 'accepted' | 'not_found';
	providerJobId?: string;
	evidenceToken: string;
}

export type VerifiedProviderObservation =
	| {
			outcome: 'accepted';
			providerJobId: string;
			evidenceDigest: string;
			observedAt: string;
	  }
	| { outcome: 'not_found'; evidenceDigest: string; observedAt: string };

export interface CloudGenerationRecoveryObserver {
	observe(input: {
		job: CloudGenerationJobProjection;
		candidate: CloudRecoveryCandidate;
	}): Promise<VerifiedProviderObservation>;
}

export interface CloudGenerationLifecycleService {
	getJob(jobId: string, tenantRef: string): Promise<CloudGenerationJobProjection | undefined>;
	requestCancellation(input: {
		jobId: string;
		tenantRef: string;
		actorId: string;
		authorityDecisionId: string;
		now?: Date;
	}): Promise<{ job: CloudGenerationJobProjection; duplicate: boolean }>;
	reconcileSubmissionUnknown(input: {
		jobId: string;
		tenantRef: string;
		actorId: string;
		authorityDecisionId: string;
		observation: VerifiedProviderObservation;
	}): Promise<{ job: CloudGenerationJobProjection; duplicate: boolean }>;
}

export class CloudGenerationError extends Error {
	constructor(
		readonly code:
			| 'live_generation_request_invalid'
			| 'live_generation_forbidden'
			| 'live_generation_misconfigured'
			| 'live_generation_conflict'
			| 'generation_queue_unavailable'
			| 'generation_not_cancellable'
			| 'generation_recovery_unavailable'
			| 'generation_observer_unavailable'
			| 'generation_budget_exceeded'
			| 'generation_pricing_misconfigured',
		readonly status: 400 | 403 | 404 | 409 | 503,
		message: string
	) {
		super(message);
		this.name = 'CloudGenerationError';
	}
}

interface GenerationJobRow {
	job_id: string;
	tenant_ref: string | null;
	project_id: string | null;
	brief_revision: number | null;
	state: string;
	revision: number;
	generation_spec_sha256: string | null;
	revision_snapshot_sha256: string;
	submitted_by: string | null;
	authority_decision_id: string | null;
	approved_max_usd: number;
	reserved_microusd: number | null;
	actual_cost_microusd: number | null;
	admission_receipt_id: string | null;
	provider_job_id: string | null;
	provider_status: string | null;
	failure_class: string | null;
	queue_dispatch_state: string | null;
	queue_dispatch_claimed_at: string | null;
	output_r2_key: string | null;
	output_marker_key: string | null;
	output_sha256: string | null;
	output_byte_length: number | null;
	output_content_type: string | null;
	created_at: string;
	updated_at: string;
}

const GENERATION_STATES = new Set<GenerationState>([
	'draft',
	'validating',
	'admitted',
	'refused',
	'submission_started',
	'submitted',
	'submission_unknown',
	'queued',
	'running',
	'succeeded_pending_ingest',
	'ingesting',
	'ready_for_review',
	'approved',
	'rejected',
	'cancel_requested',
	'cancelled',
	'cancellation_unknown',
	'failed',
	'expired',
	'ingest_failed',
	'quarantined'
]);

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const allowed = new Set(keys);
	return Object.keys(value).every((key) => allowed.has(key));
}

function parseReferenceRights(value: unknown): ReferenceRightsAttestation {
	if (
		!isRecord(value) ||
		!hasOnlyKeys(value, [
			'assetId',
			'projectId',
			'sha256',
			'ownership',
			'territory',
			'expiresAt',
			'trademarkCleared',
			'likenessCleared',
			'voiceCleared',
			'providerDisclosureAllowed'
		]) ||
		typeof value.assetId !== 'string' ||
		!value.assetId ||
		typeof value.projectId !== 'string' ||
		!value.projectId ||
		typeof value.sha256 !== 'string' ||
		!SHA256.test(value.sha256) ||
		(value.ownership !== 'owned' && value.ownership !== 'licensed') ||
		value.territory !== 'worldwide' ||
		(value.expiresAt !== undefined &&
			(typeof value.expiresAt !== 'string' || !Number.isFinite(Date.parse(value.expiresAt)))) ||
		value.trademarkCleared !== true ||
		value.likenessCleared !== true ||
		value.voiceCleared !== true ||
		value.providerDisclosureAllowed !== true
	) {
		throw new CloudGenerationError(
			'live_generation_request_invalid',
			400,
			'Reference rights must be complete, explicit, and bound to an immutable asset digest'
		);
	}
	return value as unknown as ReferenceRightsAttestation;
}

function admittedImageReferences(spec: AdmittedGenerationSpec): AdmittedImageGenerationReference[] {
	if (spec.kind === 'reference-to-video') return spec.references;
	if (spec.kind === 'keyframe-to-video') {
		return [spec.openingFrame, ...(spec.closingFrame ? [spec.closingFrame] : [])];
	}
	return [];
}

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (!isRecord(value)) return value;
	return Object.fromEntries(
		Object.keys(value)
			.sort()
			.map((key) => [key, canonicalize(value[key])])
	);
}

async function sha256Hex(value: string): Promise<string> {
	const bytes = new TextEncoder().encode(value);
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function parseCloudGenerationSubmission(value: unknown): CloudGenerationSubmission {
	if (
		!isRecord(value) ||
		!isRecord(value.spendApproval) ||
		value.mode !== 'live' ||
		typeof value.projectId !== 'string' ||
		!value.projectId.trim() ||
		typeof value.briefRevision !== 'number' ||
		!Number.isSafeInteger(value.briefRevision) ||
		value.briefRevision < 1 ||
		typeof value.revisionSnapshotSha256 !== 'string' ||
		!SHA256.test(value.revisionSnapshotSha256) ||
		value.referencesRightsComplete !== true ||
		value.spendApproval.approved !== true ||
		typeof value.spendApproval.amountUsd !== 'number' ||
		!Number.isFinite(value.spendApproval.amountUsd) ||
		value.spendApproval.amountUsd <= 0 ||
		value.spendApproval.currency !== 'USD'
	) {
		throw new CloudGenerationError(
			'live_generation_request_invalid',
			400,
			'Live generation requires a revision snapshot and explicit positive USD spend approval'
		);
	}
	const validated = parseGenerationQueueMessage({
		schema: GENERATION_QUEUE_SCHEMA,
		jobId: 'validation-probe',
		idempotencyKey: 'validation-probe',
		revisionSnapshotSha256: value.revisionSnapshotSha256,
		approvedMaxUsd: value.spendApproval.amountUsd,
		spec: value.spec,
		submissionContext: { safetyIdentifier: 'server-assigned' }
	});
	const references = admittedImageReferences(validated.spec);
	const referenceRights = Array.isArray(value.referenceRights)
		? value.referenceRights.map(parseReferenceRights)
		: [];
	if (referenceRights.length !== references.length) {
		throw new CloudGenerationError(
			'live_generation_request_invalid',
			400,
			'Every selected reference requires one complete immutable rights attestation'
		);
	}
	return {
		mode: 'live',
		projectId: value.projectId.trim(),
		briefRevision: value.briefRevision,
		revisionSnapshotSha256: value.revisionSnapshotSha256,
		spec: validated.spec,
		referenceRights,
		referencesRightsComplete: true,
		spendApproval: {
			approved: true,
			amountUsd: value.spendApproval.amountUsd,
			currency: 'USD'
		}
	};
}

interface ReferenceAssetAdmissionRow {
	asset_id: string;
	sha256: string;
	byte_length: number;
	media_type: string;
	width: number;
	height: number;
	object_key: string;
}

export async function resolveCloudGenerationReferences(input: {
	submission: CloudGenerationSubmission;
	db?: NonNullable<App.Env['STUDIO_DB']>;
	projectAccessResolver?: StudioProjectAccessResolver;
	tenantRef: string;
	actorId: string;
	now?: Date;
}): Promise<CloudGenerationSubmission> {
	const references = admittedImageReferences(input.submission.spec);
	if (references.length === 0) return input.submission;
	if (!input.db) {
		throw new CloudGenerationError(
			'live_generation_misconfigured',
			503,
			'Live reference admission requires D1 asset custody'
		);
	}
	const rights = new Map(
		input.submission.referenceRights.map((attestation) => [
			`${attestation.projectId}\n${attestation.assetId}\n${attestation.sha256}`,
			attestation
		])
	);
	if (rights.size !== references.length) {
		throw new CloudGenerationError(
			'live_generation_request_invalid',
			400,
			'Reference rights contain duplicate or unrelated asset identities'
		);
	}
	const now = input.now ?? new Date();
	for (const reference of references) {
		const identity = `${reference.projectId}\n${reference.assetId}\n${reference.sha256}`;
		const attestation = rights.get(identity);
		if (
			!attestation ||
			(attestation.expiresAt && Date.parse(attestation.expiresAt) <= now.getTime())
		) {
			throw new CloudGenerationError(
				'live_generation_request_invalid',
				400,
				'Reference rights are missing, expired, or do not match immutable custody'
			);
		}
		await resolveStudioProjectAccess({
			resolver: input.projectAccessResolver,
			db: input.db,
			tenantRef: input.tenantRef,
			projectId: reference.projectId,
			actorId: input.actorId
		});
		const row = await input.db
			.prepare(
				`SELECT asset_id, sha256, byte_length, media_type, width, height, object_key
				 FROM reference_assets
				 WHERE tenant_ref = ? AND project_id = ? AND asset_id = ? LIMIT 1`
			)
			.bind(input.tenantRef, reference.projectId, reference.assetId)
			.first<ReferenceAssetAdmissionRow>();
		if (!row) {
			throw new CloudGenerationError(
				'live_generation_request_invalid',
				400,
				'Selected reference is not a project asset'
			);
		}
		if (
			row.sha256 !== reference.sha256 ||
			row.asset_id !== reference.assetId ||
			!Number.isSafeInteger(row.byte_length) ||
			row.byte_length <= 0 ||
			(row.media_type !== 'image/png' && row.media_type !== 'image/jpeg') ||
			!Number.isSafeInteger(row.width) ||
			!Number.isSafeInteger(row.height) ||
			!row.object_key
		) {
			throw new CloudGenerationError(
				'live_generation_request_invalid',
				400,
				'Selected reference does not match immutable project custody'
			);
		}
	}
	return input.submission;
}

export async function cloudGenerationSpecDigest(
	submission: CloudGenerationSubmission
): Promise<string> {
	return sha256Hex(
		JSON.stringify(
			canonicalize({
				projectId: submission.projectId,
				briefRevision: submission.briefRevision,
				revisionSnapshotSha256: submission.revisionSnapshotSha256,
				spec: submission.spec,
				referenceRights: submission.referenceRights,
				referencesRightsComplete: submission.referencesRightsComplete,
				spendApproval: submission.spendApproval
			})
		)
	);
}

async function admissionIdentity(input: {
	tenantRef: string;
	submission: CloudGenerationSubmission;
	specDigest: string;
}): Promise<{ idempotencyKey: string; jobId: string }> {
	const idempotencyKey = await sha256Hex(
		[
			'media-studio-generation/v1',
			input.tenantRef,
			input.submission.projectId,
			String(input.submission.briefRevision),
			input.submission.revisionSnapshotSha256,
			input.specDigest
		].join('\n')
	);
	return { idempotencyKey, jobId: `gen-${idempotencyKey.slice(0, 48)}` };
}

function projection(row: GenerationJobRow): CloudGenerationJobProjection {
	if (
		!GENERATION_STATES.has(row.state as GenerationState) ||
		!row.tenant_ref ||
		!row.project_id ||
		row.brief_revision === null ||
		!row.generation_spec_sha256 ||
		!row.submitted_by ||
		!row.authority_decision_id ||
		!['pending', 'enqueued', 'failed'].includes(row.queue_dispatch_state ?? '')
	) {
		throw new CloudGenerationError(
			'live_generation_conflict',
			409,
			'Generation admission row is incomplete or incompatible'
		);
	}
	const hasOutput =
		row.output_r2_key &&
		row.output_marker_key &&
		row.output_sha256 &&
		row.output_byte_length !== null &&
		row.output_content_type;
	return {
		id: row.job_id,
		tenantRef: row.tenant_ref,
		projectId: row.project_id,
		briefRevision: row.brief_revision,
		status: row.state as GenerationState,
		revision: row.revision,
		specDigest: row.generation_spec_sha256,
		revisionSnapshotSha256: row.revision_snapshot_sha256,
		submittedBy: row.submitted_by,
		authorityDecisionId: row.authority_decision_id,
		approvedMaxUsd: row.approved_max_usd,
		...(row.reserved_microusd === null ? {} : { reservedUsd: row.reserved_microusd / 1_000_000 }),
		...(row.actual_cost_microusd === null
			? {}
			: { actualCostUsd: row.actual_cost_microusd / 1_000_000 }),
		...(row.admission_receipt_id ? { admissionReceiptId: row.admission_receipt_id } : {}),
		...(row.provider_job_id ? { providerJobId: row.provider_job_id } : {}),
		...(row.provider_status ? { providerStatus: row.provider_status } : {}),
		...(row.failure_class ? { failureClass: row.failure_class } : {}),
		queueDispatchState: row.queue_dispatch_state as 'pending' | 'enqueued' | 'failed',
		...(hasOutput
			? {
					output: {
						objectKey: row.output_r2_key as string,
						markerKey: row.output_marker_key as string,
						sha256: row.output_sha256 as string,
						byteLength: row.output_byte_length as number,
						contentType: row.output_content_type as string
					}
				}
			: {}),
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

const JOB_SELECT = `SELECT job_id, tenant_ref, project_id, brief_revision, state, revision,
 generation_spec_sha256, revision_snapshot_sha256, submitted_by, authority_decision_id,
 approved_max_usd, reserved_microusd, actual_cost_microusd, admission_receipt_id,
 provider_job_id, provider_status, failure_class, queue_dispatch_state,
 queue_dispatch_claimed_at,
 output_r2_key, output_marker_key, output_sha256, output_byte_length, output_content_type,
 created_at, updated_at FROM generation_jobs`;

type StudioD1Database = NonNullable<App.Env['STUDIO_DB']>;

export class D1CloudGenerationAdmissionStore
	implements CloudGenerationAdmissionStore, CloudGenerationLifecycleService
{
	constructor(private readonly db: StudioD1Database) {}

	async #releaseReservation(jobId: string, reason: string, at: string): Promise<void> {
		const reservation = await this.db
			.prepare(
				`SELECT reserved_microusd FROM generation_budget_reservations
				 WHERE job_id = ? AND state = 'reserved' LIMIT 1`
			)
			.bind(jobId)
			.first<{ reserved_microusd: number }>();
		if (!reservation) return;
		// Claim the reservation first and require exactly one changed row. A
		// concurrent reconcile moves the row out of 'reserved', so a second
		// release cannot decrement the daily budget for someone else's job.
		const claim = await this.db
			.prepare(
				`UPDATE generation_budget_reservations SET state = 'released', release_reason = ?,
				 reconciled_at = ? WHERE job_id = ? AND state = 'reserved'`
			)
			.bind(reason, at, jobId)
			.run();
		if ((claim.meta?.changes ?? 0) !== 1) return;
		await this.db.batch([
			this.db
				.prepare(
					`UPDATE generation_daily_budgets SET reserved_microusd = reserved_microusd - ?,
					 updated_at = ? WHERE (tenant_ref, budget_day) = (
					 SELECT tenant_ref, budget_day FROM generation_budget_reservations
					 WHERE job_id = ? AND state = 'released' AND release_reason = ? AND reconciled_at = ?
					 ) AND reserved_microusd >= ?`
				)
				.bind(reservation.reserved_microusd, at, jobId, reason, at, reservation.reserved_microusd),
			this.db
				.prepare(
					`UPDATE generation_jobs SET reserved_microusd = 0 WHERE job_id = ?
					 AND EXISTS (
					 SELECT 1 FROM generation_budget_reservations
					 WHERE job_id = ? AND state = 'released' AND release_reason = ? AND reconciled_at = ?
					 )`
				)
				.bind(jobId, jobId, reason, at)
		]);
	}

	async claimAdmission(input: {
		job: CloudGenerationJobProjection;
		idempotencyKey: string;
		budgetDay: string;
		dailyCeilingMicrousd: number;
		reservedMicrousd: number;
		evidence: CloudAdmissionEvidence;
		now: string;
		staleBefore: string;
	}): Promise<CloudAdmissionStoreResult> {
		if (
			!Number.isSafeInteger(input.dailyCeilingMicrousd) ||
			input.dailyCeilingMicrousd <= 0 ||
			!Number.isSafeInteger(input.reservedMicrousd) ||
			input.reservedMicrousd <= 0
		) {
			throw new CloudGenerationError(
				'generation_pricing_misconfigured',
				503,
				'Generation pricing and daily budget must be positive integer microusd values'
			);
		}

		const results = await this.db.batch([
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_daily_budgets
					 (tenant_ref, budget_day, ceiling_microusd, created_at, updated_at)
					 VALUES (?, ?, ?, ?, ?)`
				)
				.bind(
					input.job.tenantRef,
					input.budgetDay,
					input.dailyCeilingMicrousd,
					input.now,
					input.now
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_budget_reservations
					 (job_id, tenant_ref, budget_day, reserved_microusd, state, created_at)
					 VALUES (?, ?, ?, ?, 'pending', ?)`
				)
				.bind(
					input.job.id,
					input.job.tenantRef,
					input.budgetDay,
					input.reservedMicrousd,
					input.now
				),
			this.db
				.prepare(
					`UPDATE generation_daily_budgets
					 SET reserved_microusd = reserved_microusd + ?,
					     last_reservation_job_id = ?, updated_at = ?
					 WHERE tenant_ref = ? AND budget_day = ? AND ceiling_microusd = ?
					 AND reserved_microusd + actual_microusd + ? <= ceiling_microusd
					 AND EXISTS (
					   SELECT 1 FROM generation_budget_reservations r
					   WHERE r.job_id = ? AND r.tenant_ref = generation_daily_budgets.tenant_ref
					   AND r.budget_day = generation_daily_budgets.budget_day
					   AND r.reserved_microusd = ? AND r.state = 'pending'
					 )`
				)
				.bind(
					input.reservedMicrousd,
					input.job.id,
					input.now,
					input.job.tenantRef,
					input.budgetDay,
					input.dailyCeilingMicrousd,
					input.reservedMicrousd,
					input.job.id,
					input.reservedMicrousd
				),
			this.db
				.prepare(
					`UPDATE generation_budget_reservations SET state = 'reserved'
					 WHERE job_id = ? AND state = 'pending' AND EXISTS (
					   SELECT 1 FROM generation_daily_budgets b
					   WHERE b.tenant_ref = generation_budget_reservations.tenant_ref
					   AND b.budget_day = generation_budget_reservations.budget_day
					   AND b.last_reservation_job_id = ?
					 )`
				)
				.bind(input.job.id, input.job.id),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_jobs (
					 job_id, idempotency_key, workflow_instance_id, tenant_ref, project_id, brief_revision,
					 generation_spec_sha256, revision_snapshot_sha256, state, revision,
					 approved_max_usd, reserved_microusd, immutable_spec_json, rights_snapshot_json,
					 effective_pricing_json, quote_evidence_json, admission_receipt_id,
					 submitted_by, authority_decision_id, queue_dispatch_state,
					 queue_dispatch_claimed_at, created_at, updated_at
					) SELECT ?, ?, ?, ?, ?, ?, ?, ?, 'admitted', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?,
					 'pending', ?, ?, ?
					 WHERE EXISTS (SELECT 1 FROM generation_budget_reservations
					 WHERE job_id = ? AND state = 'reserved')`
				)
				.bind(
					input.job.id,
					input.idempotencyKey,
					`generation-${input.job.id}`,
					input.job.tenantRef,
					input.job.projectId,
					input.job.briefRevision,
					input.job.specDigest,
					input.job.revisionSnapshotSha256,
					input.job.approvedMaxUsd,
					input.reservedMicrousd,
					input.evidence.immutableSpecJson,
					input.evidence.rightsSnapshotJson,
					input.evidence.effectivePricingJson,
					input.evidence.quoteEvidenceJson,
					input.evidence.receipt.id,
					input.job.submittedBy,
					input.job.authorityDecisionId,
					input.now,
					input.now,
					input.now,
					input.job.id
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_state_events
					 (job_id, revision, state, reason, occurred_at)
					 SELECT job_id, 0, 'admitted', 'budget_reserved', ?
					 FROM generation_jobs WHERE job_id = ?`
				)
				.bind(input.now, input.job.id),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_receipts
					 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
					 SELECT ?, job_id, 'admission', ?, ?, ? FROM generation_jobs WHERE job_id = ?`
				)
				.bind(
					input.evidence.receipt.id,
					input.evidence.receipt.documentSha256,
					input.evidence.receipt.documentJson,
					input.now,
					input.job.id
				)
		]);

		const existing = await this.db
			.prepare(`${JOB_SELECT} WHERE idempotency_key = ? LIMIT 1`)
			.bind(input.idempotencyKey)
			.first<GenerationJobRow>();
		if (!existing) {
			await this.db
				.prepare(
					"DELETE FROM generation_budget_reservations WHERE job_id = ? AND state = 'pending'"
				)
				.bind(input.job.id)
				.run();
			const budget = await this.db
				.prepare(
					`SELECT ceiling_microusd FROM generation_daily_budgets
					 WHERE tenant_ref = ? AND budget_day = ? LIMIT 1`
				)
				.bind(input.job.tenantRef, input.budgetDay)
				.first<{ ceiling_microusd: number }>();
			if (budget && budget.ceiling_microusd !== input.dailyCeilingMicrousd) {
				throw new CloudGenerationError(
					'generation_pricing_misconfigured',
					503,
					'The tenant daily budget policy changed after the budget day was opened'
				);
			}
			throw new CloudGenerationError(
				'generation_budget_exceeded',
				409,
				'The tenant daily generation budget has insufficient unreserved capacity'
			);
		}
		const current = projection(existing);
		if ((results[4]?.meta.changes ?? 0) === 1) {
			return { disposition: 'dispatch', job: current };
		}
		if (
			current.id !== input.job.id ||
			current.specDigest !== input.job.specDigest ||
			current.revisionSnapshotSha256 !== input.job.revisionSnapshotSha256
		) {
			throw new CloudGenerationError(
				'live_generation_conflict',
				409,
				'Generation idempotency identity conflicts with existing content'
			);
		}
		if (
			current.queueDispatchState !== 'failed' &&
			!(
				current.queueDispatchState === 'pending' &&
				existing.queue_dispatch_claimed_at !== null &&
				existing.queue_dispatch_claimed_at < input.staleBefore
			)
		) {
			return { disposition: 'duplicate', job: current };
		}
		const reclaimed = await this.db
			.prepare(
				`UPDATE generation_jobs SET queue_dispatch_state = 'pending',
				 queue_dispatch_claimed_at = ?
				 WHERE job_id = ? AND (queue_dispatch_state = 'failed' OR
				 (queue_dispatch_state = 'pending' AND queue_dispatch_claimed_at < ?))`
			)
			.bind(input.now, current.id, input.staleBefore)
			.run();
		return (reclaimed.meta.changes ?? 0) === 1
			? { disposition: 'dispatch', job: { ...current, queueDispatchState: 'pending' } }
			: { disposition: 'duplicate', job: current };
	}

	async markEnqueued(jobId: string, at: string): Promise<CloudGenerationJobProjection> {
		await this.db
			.prepare(
				`UPDATE generation_jobs SET queue_dispatch_state = 'enqueued',
				 queue_enqueued_at = ? WHERE job_id = ?`
			)
			.bind(at, jobId)
			.run();
		const job = await this.getJob(jobId);
		if (!job) {
			throw new CloudGenerationError('live_generation_conflict', 409, 'Generation job vanished');
		}
		return job;
	}

	async markDispatchFailed(jobId: string, at: string): Promise<void> {
		await this.db
			.prepare(
				`UPDATE generation_jobs SET queue_dispatch_state = 'failed', updated_at = ?
				 WHERE job_id = ? AND queue_dispatch_state = 'pending'`
			)
			.bind(at, jobId)
			.run();
	}

	async getJob(
		jobId: string,
		tenantRef?: string
	): Promise<CloudGenerationJobProjection | undefined> {
		const row = await this.db
			.prepare(
				tenantRef
					? `${JOB_SELECT} WHERE job_id = ? AND tenant_ref = ? LIMIT 1`
					: `${JOB_SELECT} WHERE job_id = ? LIMIT 1`
			)
			.bind(...(tenantRef ? [jobId, tenantRef] : [jobId]))
			.first<GenerationJobRow>();
		return row ? projection(row) : undefined;
	}

	async listJobs(tenantRef?: string): Promise<CloudGenerationJobProjection[]> {
		const rows = await this.db
			.prepare(
				tenantRef
					? `${JOB_SELECT} WHERE tenant_ref = ? ORDER BY created_at DESC LIMIT 100`
					: `${JOB_SELECT} WHERE project_id IS NOT NULL ORDER BY created_at DESC LIMIT 100`
			)
			.bind(...(tenantRef ? [tenantRef] : []))
			.all<GenerationJobRow>();
		return rows.results.map(projection);
	}

	async requestCancellation(input: {
		jobId: string;
		tenantRef: string;
		actorId: string;
		authorityDecisionId: string;
		now?: Date;
	}): Promise<{ job: CloudGenerationJobProjection; duplicate: boolean }> {
		const current = await this.getJob(input.jobId, input.tenantRef);
		if (!current) {
			throw new CloudGenerationError('live_generation_conflict', 409, 'Generation job is missing');
		}
		if (current.status === 'cancelled' || current.status === 'cancel_requested') {
			return { job: current, duplicate: true };
		}
		const target: GenerationState =
			current.status === 'admitted'
				? 'cancelled'
				: current.status === 'submitted' || current.status === 'queued'
					? 'cancel_requested'
					: current.status;
		if (target === current.status) {
			throw new CloudGenerationError(
				'generation_not_cancellable',
				409,
				`Generation in ${current.status} cannot be cancelled safely`
			);
		}
		const timestamp = (input.now ?? new Date()).toISOString();
		const nextRevision = current.revision + 1;
		const results = await this.db.batch([
			this.db
				.prepare(
					`UPDATE generation_jobs SET state = ?, revision = ?, updated_at = ?,
					 cancellation_requested_at = ?, cancellation_requested_by = ?,
					 cancellation_authority_decision_id = ?
					 WHERE job_id = ? AND tenant_ref = ? AND state = ? AND revision = ?`
				)
				.bind(
					target,
					nextRevision,
					timestamp,
					timestamp,
					input.actorId,
					input.authorityDecisionId,
					input.jobId,
					input.tenantRef,
					current.status,
					current.revision
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_state_events
					 (job_id, revision, state, reason, occurred_at)
					 SELECT job_id, revision, state, ?, ? FROM generation_jobs
					 WHERE job_id = ? AND tenant_ref = ? AND revision = ? AND state = ?`
				)
				.bind(
					target === 'cancelled' ? 'cancelled_before_submission' : 'operator_cancel_requested',
					timestamp,
					input.jobId,
					input.tenantRef,
					nextRevision,
					target
				)
		]);
		if ((results[0]?.meta.changes ?? 0) !== 1) {
			throw new CloudGenerationError(
				'live_generation_conflict',
				409,
				'Concurrent generation cancellation changed the job'
			);
		}
		if (target === 'cancelled') {
			await this.#releaseReservation(input.jobId, 'cancelled_before_submission', timestamp);
		}
		const job = await this.getJob(input.jobId, input.tenantRef);
		if (!job) throw new CloudGenerationError('live_generation_conflict', 409, 'Job vanished');
		return { job, duplicate: false };
	}

	async reconcileSubmissionUnknown(input: {
		jobId: string;
		tenantRef: string;
		actorId: string;
		authorityDecisionId: string;
		observation: VerifiedProviderObservation;
	}): Promise<{ job: CloudGenerationJobProjection; duplicate: boolean }> {
		const current = await this.getJob(input.jobId, input.tenantRef);
		if (!current) {
			throw new CloudGenerationError('live_generation_conflict', 409, 'Generation job is missing');
		}
		if (
			current.status !== 'submission_unknown' &&
			!(current.status === 'submitted' && input.observation.outcome === 'accepted')
		) {
			throw new CloudGenerationError(
				'generation_recovery_unavailable',
				409,
				'Only submission_unknown jobs may be reconciled'
			);
		}
		const row = await this.db
			.prepare(
				`SELECT recovery_evidence_digest, provider_job_id FROM generation_jobs
				 WHERE job_id = ? AND tenant_ref = ? LIMIT 1`
			)
			.bind(input.jobId, input.tenantRef)
			.first<{ recovery_evidence_digest: string | null; provider_job_id: string | null }>();
		if (
			row?.recovery_evidence_digest === input.observation.evidenceDigest &&
			(input.observation.outcome === 'not_found' ||
				row.provider_job_id === input.observation.providerJobId)
		) {
			return { job: current, duplicate: true };
		}
		if (row?.recovery_evidence_digest) {
			throw new CloudGenerationError(
				'live_generation_conflict',
				409,
				'Generation already has different recovery evidence'
			);
		}

		if (input.observation.outcome === 'not_found') {
			const recorded = await this.db
				.prepare(
					`UPDATE generation_jobs SET recovery_outcome = 'not_found',
					 recovery_evidence_digest = ?, recovery_observed_at = ?,
					 recovery_reconciled_by = ?, recovery_authority_decision_id = ?
					 WHERE job_id = ? AND tenant_ref = ? AND state = 'submission_unknown'
					 AND recovery_evidence_digest IS NULL`
				)
				.bind(
					input.observation.evidenceDigest,
					input.observation.observedAt,
					input.actorId,
					input.authorityDecisionId,
					input.jobId,
					input.tenantRef
				)
				.run();
			if ((recorded.meta.changes ?? 0) !== 1) {
				const latest = await this.db
					.prepare(
						`SELECT recovery_evidence_digest FROM generation_jobs
						 WHERE job_id = ? AND tenant_ref = ? LIMIT 1`
					)
					.bind(input.jobId, input.tenantRef)
					.first<{ recovery_evidence_digest: string | null }>();
				if (latest?.recovery_evidence_digest === input.observation.evidenceDigest) {
					const job = await this.getJob(input.jobId, input.tenantRef);
					if (!job) {
						throw new CloudGenerationError('live_generation_conflict', 409, 'Job vanished');
					}
					return { job, duplicate: true };
				}
				throw new CloudGenerationError(
					'live_generation_conflict',
					409,
					'Concurrent recovery changed the generation job'
				);
			}
			await this.#releaseReservation(
				input.jobId,
				'provider_submission_not_found',
				input.observation.observedAt
			);
		} else {
			const nextRevision = current.revision + 1;
			const results = await this.db.batch([
				this.db
					.prepare(
						`UPDATE generation_jobs SET state = 'submitted', revision = ?, updated_at = ?,
						 provider_job_id = ?, provider_status = 'accepted', recovery_outcome = 'accepted',
						 recovery_evidence_digest = ?, recovery_observed_at = ?, recovery_reconciled_by = ?,
						 recovery_authority_decision_id = ?
						 WHERE job_id = ? AND tenant_ref = ? AND state = 'submission_unknown'
						 AND revision = ? AND recovery_evidence_digest IS NULL`
					)
					.bind(
						nextRevision,
						input.observation.observedAt,
						input.observation.providerJobId,
						input.observation.evidenceDigest,
						input.observation.observedAt,
						input.actorId,
						input.authorityDecisionId,
						input.jobId,
						input.tenantRef,
						current.revision
					),
				this.db
					.prepare(
						`INSERT OR IGNORE INTO generation_state_events
						 (job_id, revision, state, reason, occurred_at)
						 SELECT job_id, revision, state, 'provider_submission_observed', ?
						 FROM generation_jobs WHERE job_id = ? AND tenant_ref = ?
						 AND revision = ? AND state = 'submitted'`
					)
					.bind(input.observation.observedAt, input.jobId, input.tenantRef, nextRevision)
			]);
			if ((results[0]?.meta.changes ?? 0) !== 1) {
				throw new CloudGenerationError(
					'live_generation_conflict',
					409,
					'Concurrent recovery changed the generation job'
				);
			}
		}
		const job = await this.getJob(input.jobId, input.tenantRef);
		if (!job) throw new CloudGenerationError('live_generation_conflict', 409, 'Job vanished');
		return { job, duplicate: false };
	}
}

export function createCloudGenerationAdmissionService(input: {
	store: CloudGenerationAdmissionStore;
	queue: CloudGenerationQueue;
	dailyCeilingUsd: number;
	pricingPolicy: CloudPricingPolicy;
	now?: () => Date;
}): CloudGenerationAdmissionService {
	return {
		async admit(admission) {
			if (
				!Number.isFinite(input.dailyCeilingUsd) ||
				input.dailyCeilingUsd <= 0 ||
				!Number.isSafeInteger(input.pricingPolicy.microusdPerMillionCompletionTokens) ||
				input.pricingPolicy.microusdPerMillionCompletionTokens <= 0
			) {
				throw new CloudGenerationError(
					'generation_pricing_misconfigured',
					503,
					'Live generation requires a positive daily ceiling and valid immutable pricing policy'
				);
			}
			const identity = await admissionIdentity(admission);
			const now = (input.now ?? (() => new Date()))();
			const timestamp = now.toISOString();
			const reservedMicrousd = Math.ceil(admission.submission.spendApproval.amountUsd * 1_000_000);
			const dailyCeilingMicrousd = Math.floor(input.dailyCeilingUsd * 1_000_000);
			const immutableSpecJson = JSON.stringify(canonicalize(admission.submission.spec));
			const rightsSnapshotJson = JSON.stringify(
				canonicalize({
					schema: 'media-studio-rights-snapshot/v2',
					attestedBy: admission.actorId,
					attestedAt: timestamp,
					referencesRightsComplete: true,
					revisionSnapshotSha256: admission.submission.revisionSnapshotSha256,
					references: admission.submission.referenceRights
				})
			);
			const effectivePricingJson = JSON.stringify(canonicalize(input.pricingPolicy));
			const quoteEvidenceJson = JSON.stringify(
				canonicalize({
					schema: 'media-studio-generation-quote/v1',
					specDigest: admission.specDigest,
					approvedMaxMicrousd: reservedMicrousd,
					currency: 'USD',
					pricingPolicyId: input.pricingPolicy.id,
					pricingPolicyVersion: input.pricingPolicy.version
				})
			);
			const budgetDay = timestamp.slice(0, 10);
			const receiptId = `generation-admission:${identity.jobId}`;
			const trustEvent = createGenerationAdmissionTrustEvent({
				receiptId,
				jobId: identity.jobId,
				tenantRef: admission.tenantRef,
				actorId: admission.actorId,
				specDigest: admission.specDigest,
				revisionSnapshotSha256: admission.submission.revisionSnapshotSha256,
				pricingPolicyId: input.pricingPolicy.id,
				pricingPolicyVersion: input.pricingPolicy.version,
				occurredAt: timestamp
			});
			const receiptDocumentJson = JSON.stringify(
				canonicalize({
					schema: 'media-studio-generation-admission-receipt/v1',
					receiptId,
					jobId: identity.jobId,
					tenantRef: admission.tenantRef,
					specDigest: admission.specDigest,
					revisionSnapshotSha256: admission.submission.revisionSnapshotSha256,
					reservedMicrousd,
					budgetDay,
					authorityDecisionId: admission.authorityDecisionId,
					trustEvent,
					admittedAt: timestamp
				})
			);
			const claimed = await input.store.claimAdmission({
				job: {
					id: identity.jobId,
					tenantRef: admission.tenantRef,
					projectId: admission.submission.projectId,
					briefRevision: admission.submission.briefRevision,
					status: 'admitted',
					revision: 0,
					specDigest: admission.specDigest,
					revisionSnapshotSha256: admission.submission.revisionSnapshotSha256,
					submittedBy: admission.actorId,
					authorityDecisionId: admission.authorityDecisionId,
					approvedMaxUsd: admission.submission.spendApproval.amountUsd,
					reservedUsd: reservedMicrousd / 1_000_000,
					admissionReceiptId: receiptId,
					queueDispatchState: 'pending',
					createdAt: timestamp,
					updatedAt: timestamp
				},
				idempotencyKey: identity.idempotencyKey,
				budgetDay,
				dailyCeilingMicrousd,
				reservedMicrousd,
				evidence: {
					immutableSpecJson,
					rightsSnapshotJson,
					effectivePricingJson,
					quoteEvidenceJson,
					receipt: {
						id: receiptId,
						documentSha256: await sha256Hex(receiptDocumentJson),
						documentJson: receiptDocumentJson
					}
				},
				now: timestamp,
				staleBefore: new Date(now.getTime() - DISPATCH_LEASE_MS).toISOString()
			});
			if (claimed.disposition === 'duplicate') {
				return { job: claimed.job, duplicate: true };
			}
			const message: GenerationQueueMessage = {
				schema: GENERATION_QUEUE_SCHEMA,
				jobId: identity.jobId,
				idempotencyKey: identity.idempotencyKey,
				revisionSnapshotSha256: admission.submission.revisionSnapshotSha256,
				approvedMaxUsd: admission.submission.spendApproval.amountUsd,
				spec: admission.submission.spec,
				submissionContext: { safetyIdentifier: admission.actorId }
			};
			try {
				await input.queue.send(message);
				return { job: await input.store.markEnqueued(identity.jobId, timestamp), duplicate: false };
			} catch {
				await input.store.markDispatchFailed(identity.jobId, timestamp);
				throw new CloudGenerationError(
					'generation_queue_unavailable',
					503,
					'Generation queue admission failed before provider execution'
				);
			}
		}
	};
}
