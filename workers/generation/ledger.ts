// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import {
	canTransitionGenerationState,
	type GenerationState
} from '../../src/lib/server/generation/state';
import type { ProviderSubmissionOutcome } from '../../src/lib/server/generation/types';
import {
	GenerationWorkerError,
	type CustodyMarker,
	type GenerationFailureClass,
	type GenerationWorkflowParams,
	type SafeProviderObservation
} from './contracts';
import type { MediaQualityDecision } from './media-quality';

const SHA256_HEX = /^[a-f0-9]{64}$/u;

export interface GenerationJobRecord {
	jobId: string;
	idempotencyKey: string;
	workflowInstanceId: string;
	state: GenerationState;
	revision: number;
	paidSubmitCount: number;
	providerCallAttempts: number;
	providerJobId?: string;
	providerStatus?: string;
	failureClass?: string;
	rawCustody?: CustodyMarker;
}

export interface GenerationLedgerPort {
	ensureJob(
		params: GenerationWorkflowParams,
		workflowInstanceId: string
	): Promise<GenerationJobRecord>;
	recordQueueDelivery(input: {
		messageId: string;
		jobId?: string;
		workflowInstanceId?: string;
		attempts: number;
		disposition: 'dispatching' | 'created' | 'duplicate' | 'retry' | 'invalid';
		failureClass?: GenerationFailureClass;
	}): Promise<void>;
	claimPaidSubmission(jobId: string): Promise<boolean>;
	beginProviderCall(jobId: string): Promise<boolean>;
	recordSubmissionOutcome(
		jobId: string,
		outcome: ProviderSubmissionOutcome
	): Promise<GenerationJobRecord>;
	getJob(jobId: string): Promise<GenerationJobRecord>;
	recordProviderObservation(
		jobId: string,
		observation: SafeProviderObservation
	): Promise<GenerationJobRecord>;
	reconcileBudget(input: {
		jobId: string;
		actualMicrousd: number;
		completionTokens?: number;
		totalTokens?: number;
		outcome: string;
	}): Promise<void>;
	releaseBudget(
		jobId: string,
		reason: string,
		finding?: GenerationBudgetSettlementFinding
	): Promise<void>;
	markIngesting(jobId: string): Promise<GenerationJobRecord>;
	markCancellationUnknown(jobId: string, message: string): Promise<GenerationJobRecord>;
	recordRawCustody(jobId: string, marker: CustodyMarker): Promise<GenerationJobRecord>;
	recordQualityDecision(
		jobId: string,
		decision: MediaQualityDecision
	): Promise<GenerationJobRecord>;
	markFailed(
		jobId: string,
		failureClass: GenerationFailureClass,
		message: string
	): Promise<GenerationJobRecord>;
}

interface GenerationJobRow {
	job_id: string;
	idempotency_key: string;
	workflow_instance_id: string;
	state: string;
	revision: number;
	paid_submit_count: number;
	provider_call_attempts: number;
	provider_job_id: string | null;
	provider_status: string | null;
	failure_class: string | null;
	raw_r2_key: string | null;
	raw_marker_key: string | null;
	raw_sha256: string | null;
	raw_byte_length: number | null;
	raw_content_type: CustodyMarker['contentType'] | null;
	raw_r2_version: string | null;
	raw_r2_etag: string | null;
	raw_stored_at: string | null;
}

const KNOWN_STATES = new Set<GenerationState>([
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

function toJobRecord(row: GenerationJobRow): GenerationJobRecord {
	if (!KNOWN_STATES.has(row.state as GenerationState)) {
		throw new GenerationWorkerError(
			'd1_unavailable',
			`D1 returned unknown generation state ${row.state}`,
			false
		);
	}
	return {
		jobId: row.job_id,
		idempotencyKey: row.idempotency_key,
		workflowInstanceId: row.workflow_instance_id,
		state: row.state as GenerationState,
		revision: row.revision,
		paidSubmitCount: row.paid_submit_count,
		providerCallAttempts: row.provider_call_attempts,
		...(row.provider_job_id ? { providerJobId: row.provider_job_id } : {}),
		...(row.provider_status ? { providerStatus: row.provider_status } : {}),
		...(row.failure_class ? { failureClass: row.failure_class } : {}),
		...(row.raw_r2_key &&
		row.raw_marker_key &&
		row.raw_sha256 &&
		row.raw_byte_length !== null &&
		row.raw_content_type &&
		row.raw_r2_version &&
		row.raw_r2_etag &&
		row.raw_stored_at
			? {
					rawCustody: {
						schema: 'media-studio-output-custody/v1' as const,
						jobId: row.job_id,
						providerJobId: row.provider_job_id ?? 'unknown-provider-job',
						objectKey: row.raw_r2_key,
						markerKey: row.raw_marker_key,
						sha256: row.raw_sha256,
						byteLength: row.raw_byte_length,
						contentType: row.raw_content_type,
						r2Version: row.raw_r2_version,
						r2Etag: row.raw_r2_etag,
						storedAt: row.raw_stored_at
					}
				}
			: {})
	};
}

function nowIso(): string {
	return new Date().toISOString();
}

/**
 * Legacy approval refusal class. Overages are no longer refused (incurred
 * provider spend is always recorded), but the class stays in the union so a
 * caller that pre-dates the overage invariant still classifies cleanly.
 */
export const GENERATION_COST_EXCEEDS_APPROVAL = 'generation_cost_exceeds_approval' as const;

/**
 * Classified finding emitted on a reconciliation receipt when the provider
 * actually charged more than the admission reserved. This is a loud, receipted
 * exception — never a silent clamp and never a dropped cost.
 */
export const GENERATION_COST_OVERAGE = 'generation_cost_overage' as const;

/**
 * Classified finding emitted when provider spend arrives after the reservation
 * is no longer live (released, or the row is missing entirely). Incurred spend
 * is always recorded; the finding makes the missing reservation loud instead of
 * dropping the cost with a silent return.
 */
export const GENERATION_COST_UNRECORDED = 'generation_cost_unrecorded' as const;

/**
 * Classified finding emitted when a terminal observation carried provider usage
 * that could not be priced — the terminal usage was absent, or the immutable
 * usage rate is unconfigured. The known token usage is retained on the job and
 * the reservation is released, so unpriceable spend is loud instead of held
 * capacity or a discarded obligation.
 */
export const GENERATION_COST_UNPRICED = 'generation_cost_unpriced' as const;

export interface GenerationReconciliationFinding {
	class: typeof GENERATION_COST_OVERAGE | typeof GENERATION_COST_UNRECORDED;
	overageMicrousd: number;
	detail: string;
}

/**
 * A classified finding carried by a terminal release. Recording it is what makes
 * an unsettled spend legible: the release returns capacity and this receipt says
 * why the amount could not be reconciled.
 */
export interface GenerationBudgetSettlementFinding {
	class: typeof GENERATION_COST_UNRECORDED | typeof GENERATION_COST_UNPRICED;
	detail: string;
	completionTokens?: number;
	totalTokens?: number;
}

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function sameCustody(left: CustodyMarker, right: CustodyMarker): boolean {
	return (
		left.jobId === right.jobId &&
		left.providerJobId === right.providerJobId &&
		left.objectKey === right.objectKey &&
		left.markerKey === right.markerKey &&
		left.sha256 === right.sha256 &&
		left.byteLength === right.byteLength &&
		left.contentType === right.contentType &&
		left.r2Version === right.r2Version &&
		left.r2Etag === right.r2Etag
	);
}

export class D1GenerationLedger implements GenerationLedgerPort {
	constructor(private readonly db: D1Database) {}

	async #row(jobId: string): Promise<GenerationJobRow> {
		const row = await this.db
			.prepare(
				`SELECT job_id, idempotency_key, workflow_instance_id, state, revision,
					        paid_submit_count, provider_call_attempts, provider_job_id,
					        provider_status, failure_class, raw_r2_key, raw_marker_key,
					        raw_sha256, raw_byte_length, raw_content_type, raw_r2_version,
					        raw_r2_etag, raw_stored_at
				 FROM generation_jobs WHERE job_id = ? LIMIT 1`
			)
			.bind(jobId)
			.first<GenerationJobRow>();
		if (!row) {
			throw new GenerationWorkerError('d1_unavailable', `Generation job ${jobId} is missing`, true);
		}
		return row;
	}

	async getJob(jobId: string): Promise<GenerationJobRecord> {
		return toJobRecord(await this.#row(jobId));
	}

	async ensureJob(
		params: GenerationWorkflowParams,
		workflowInstanceId: string
	): Promise<GenerationJobRecord> {
		const timestamp = nowIso();
		await this.db.batch([
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_jobs (
					   job_id, idempotency_key, workflow_instance_id, revision_snapshot_sha256,
					   state, revision, approved_max_usd, created_at, updated_at
					 ) VALUES (?, ?, ?, ?, 'admitted', 0, ?, ?, ?)`
				)
				.bind(
					params.jobId,
					params.idempotencyKey,
					workflowInstanceId,
					params.revisionSnapshotSha256,
					params.approvedMaxUsd,
					timestamp,
					timestamp
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_state_events
					   (job_id, revision, state, reason, occurred_at)
					 SELECT job_id, 0, 'admitted', 'workflow_admitted', ?
					 FROM generation_jobs WHERE job_id = ?`
				)
				.bind(timestamp, params.jobId)
		]);
		const row = await this.#row(params.jobId);
		if (
			row.idempotency_key !== params.idempotencyKey ||
			row.workflow_instance_id !== workflowInstanceId
		) {
			throw new GenerationWorkerError(
				'queue_message_invalid',
				'Generation idempotency key or Workflow instance conflicts with the existing job',
				false
			);
		}
		return toJobRecord(row);
	}

	async recordQueueDelivery(input: {
		messageId: string;
		jobId?: string;
		workflowInstanceId?: string;
		attempts: number;
		disposition: 'dispatching' | 'created' | 'duplicate' | 'retry' | 'invalid';
		failureClass?: GenerationFailureClass;
	}): Promise<void> {
		await this.db
			.prepare(
				`INSERT INTO generation_queue_deliveries
				   (message_id, job_id, workflow_instance_id, attempts, disposition, failure_class, recorded_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?)
				 ON CONFLICT(message_id) DO UPDATE SET
				   attempts = excluded.attempts,
				   disposition = excluded.disposition,
				   failure_class = excluded.failure_class,
				   recorded_at = excluded.recorded_at`
			)
			.bind(
				input.messageId,
				input.jobId ?? null,
				input.workflowInstanceId ?? null,
				input.attempts,
				input.disposition,
				input.failureClass ?? null,
				nowIso()
			)
			.run();
	}

	async claimPaidSubmission(jobId: string): Promise<boolean> {
		const timestamp = nowIso();
		const results = await this.db.batch([
			this.db
				.prepare(
					`UPDATE generation_jobs
					 SET paid_submit_count = 1, state = 'submission_started',
					     revision = revision + 1, updated_at = ?
					 WHERE job_id = ? AND state = 'admitted' AND paid_submit_count = 0`
				)
				.bind(timestamp, jobId),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_state_events
					   (job_id, revision, state, reason, occurred_at)
					 SELECT job_id, revision, state, 'paid_submit_claimed', ?
					 FROM generation_jobs
					 WHERE job_id = ? AND state = 'submission_started' AND paid_submit_count = 1`
				)
				.bind(timestamp, jobId)
		]);
		return (results[0]?.meta.changes ?? 0) === 1;
	}

	async beginProviderCall(jobId: string): Promise<boolean> {
		const result = await this.db
			.prepare(
				`UPDATE generation_jobs
				 SET provider_call_attempts = 1, updated_at = ?
				 WHERE job_id = ? AND state = 'submission_started'
				   AND paid_submit_count = 1 AND provider_call_attempts = 0`
			)
			.bind(nowIso(), jobId)
			.run();
		return (result.meta.changes ?? 0) === 1;
	}

	async recordSubmissionOutcome(
		jobId: string,
		outcome: ProviderSubmissionOutcome
	): Promise<GenerationJobRecord> {
		const current = await this.#row(jobId);
		if (outcome.outcome === 'accepted' && current.provider_job_id === outcome.providerJobId) {
			return toJobRecord(current);
		}
		if (
			(outcome.outcome === 'submission_unknown' && current.state === 'submission_unknown') ||
			(outcome.outcome === 'rejected' && current.state === 'failed')
		) {
			return toJobRecord(current);
		}

		const timestamp = nowIso();
		const target: GenerationState =
			outcome.outcome === 'accepted'
				? 'submitted'
				: outcome.outcome === 'submission_unknown'
					? 'submission_unknown'
					: 'failed';
		const failureClass =
			outcome.outcome === 'submission_unknown'
				? 'provider_submission_unknown'
				: outcome.outcome === 'rejected'
					? 'provider_submission_rejected'
					: null;
		const failureMessage =
			outcome.outcome === 'submission_unknown'
				? outcome.evidence.message
				: outcome.outcome === 'rejected'
					? outcome.error.message
					: null;
		const providerJobId = outcome.outcome === 'accepted' ? outcome.providerJobId : null;
		await this.#transitionBatch({
			jobId,
			from: current.state,
			to: target,
			expectedRevision: current.revision,
			reason: failureClass ?? 'provider_submission_accepted',
			extraSql:
				', provider_job_id = ?, provider_status = ?, failure_class = ?, failure_message = ?',
			extraBindings: [providerJobId, outcome.outcome, failureClass, failureMessage],
			timestamp
		});
		return this.getJob(jobId);
	}

	async recordProviderObservation(
		jobId: string,
		observation: SafeProviderObservation
	): Promise<GenerationJobRecord> {
		const target: GenerationState =
			observation.status === 'queued'
				? 'queued'
				: observation.status === 'running'
					? 'running'
					: observation.status === 'succeeded'
						? 'succeeded_pending_ingest'
						: observation.status === 'cancelled'
							? 'cancelled'
							: observation.status === 'expired'
								? 'expired'
								: 'failed';
		const current = await this.#row(jobId);
		if (current.state === 'cancel_requested' && target === 'queued') {
			await this.db
				.prepare(
					`UPDATE generation_jobs SET provider_status = ?, provider_completion_tokens = ?,
					 provider_total_tokens = ?, updated_at = ? WHERE job_id = ?`
				)
				.bind(
					observation.status,
					observation.usage?.completionTokens ?? null,
					observation.usage?.totalTokens ?? null,
					nowIso(),
					jobId
				)
				.run();
			return this.getJob(jobId);
		}
		if (current.state === target) {
			await this.db
				.prepare(
					`UPDATE generation_jobs SET provider_status = ?, provider_completion_tokens = ?,
					 provider_total_tokens = ?, updated_at = ? WHERE job_id = ?`
				)
				.bind(
					observation.status,
					observation.usage?.completionTokens ?? null,
					observation.usage?.totalTokens ?? null,
					nowIso(),
					jobId
				)
				.run();
			return this.getJob(jobId);
		}
		await this.#transitionBatch({
			jobId,
			from: current.state,
			to: target,
			expectedRevision: current.revision,
			reason: `provider_${observation.status}`,
			extraSql:
				', provider_status = ?, provider_completion_tokens = ?, provider_total_tokens = ?, failure_class = ?, failure_message = ?',
			extraBindings: [
				observation.status,
				observation.usage?.completionTokens ?? null,
				observation.usage?.totalTokens ?? null,
				observation.status === 'failed' ? 'provider_terminal_failed' : null,
				observation.error?.message ?? null
			],
			timestamp: nowIso()
		});
		return this.getJob(jobId);
	}

	async reconcileBudget(input: {
		jobId: string;
		actualMicrousd: number;
		completionTokens?: number;
		totalTokens?: number;
		outcome: string;
	}): Promise<void> {
		if (!Number.isSafeInteger(input.actualMicrousd) || input.actualMicrousd < 0) {
			throw new GenerationWorkerError(
				'd1_unavailable',
				'Provider cost is not valid microusd',
				false
			);
		}
		const reservation = await this.db
			.prepare(
				`SELECT reserved_microusd, state, actual_microusd FROM generation_budget_reservations
				 WHERE job_id = ? LIMIT 1`
			)
			.bind(input.jobId)
			.first<{
				reserved_microusd: number;
				state: string;
				actual_microusd: number | null;
			}>();
		if (!reservation || reservation.state !== 'reserved') {
			// No live reservation to consume, but provider spend still happened.
			// Record it against the released reservation (or the job when the row
			// is missing) and emit the classified finding — never a silent return
			// that loses an incurred cost.
			await this.#recordUnrecordedCost(input, reservation ?? null);
			return;
		}
		// Incurred provider spend is ALWAYS recorded. An overage is an
		// exception, never a refusal: refusing it here would drop a real cost
		// the provider already charged. The overage is accounted separately so
		// admission can see the day is exhausted, and the receipt carries the
		// classified finding.
		const overageMicrousd = Math.max(0, input.actualMicrousd - reservation.reserved_microusd);
		const findings: GenerationReconciliationFinding[] =
			overageMicrousd > 0
				? [
						{
							class: GENERATION_COST_OVERAGE,
							overageMicrousd,
							detail: `Provider cost ${input.actualMicrousd} microusd exceeded the approved reservation of ${reservation.reserved_microusd} microusd`
						}
					]
				: [];
		const timestamp = nowIso();
		const receiptId = `generation-reconciliation:${input.jobId}`;
		const documentJson = JSON.stringify({
			schema: 'media-studio-generation-reconciliation-receipt/v1',
			receiptId,
			jobId: input.jobId,
			reservedMicrousd: reservation.reserved_microusd,
			actualMicrousd: input.actualMicrousd,
			overageMicrousd,
			findings,
			completionTokens: input.completionTokens ?? null,
			totalTokens: input.totalTokens ?? null,
			outcome: input.outcome,
			reconciledAt: timestamp
		});
		const documentSha256 = await sha256Hex(documentJson);
		// Every statement is gated on the same reconciliation marker so a
		// concurrent release/reconcile can never leave a half-applied
		// reconciliation behind: reserved -> actual moves atomically or not at
		// all. The marker is NOT the bare job id — admission already stored
		// that, so it would let the follow-up statements run even when the
		// daily UPDATE matched 0 rows.
		const reconciliationMarker = `${input.jobId}#reconcile`;
		const results = await this.db.batch([
			this.db
				.prepare(
					`UPDATE generation_daily_budgets
					 SET reserved_microusd = reserved_microusd - ?,
					     actual_microusd = actual_microusd + ?,
					     overage_microusd = overage_microusd + ?,
					     last_reservation_job_id = ?, updated_at = ?
					 WHERE (tenant_ref, budget_day) = (
					   SELECT tenant_ref, budget_day FROM generation_budget_reservations
					   WHERE job_id = ? AND state = 'reserved'
					 ) AND reserved_microusd >= ?`
				)
				.bind(
					reservation.reserved_microusd,
					input.actualMicrousd,
					overageMicrousd,
					reconciliationMarker,
					timestamp,
					input.jobId,
					reservation.reserved_microusd
				),
			this.db
				.prepare(
					`UPDATE generation_budget_reservations
					 SET state = 'reconciled', actual_microusd = ?, overage_microusd = ?,
					     reconciled_at = ?
					 WHERE job_id = ? AND state = 'reserved' AND EXISTS (
					   SELECT 1 FROM generation_daily_budgets b
					   WHERE b.tenant_ref = generation_budget_reservations.tenant_ref
					     AND b.budget_day = generation_budget_reservations.budget_day
					     AND b.last_reservation_job_id = ?
					 )`
				)
				.bind(input.actualMicrousd, overageMicrousd, timestamp, input.jobId, reconciliationMarker),
			this.db
				.prepare(
					`UPDATE generation_jobs SET actual_cost_microusd = ?,
					 provider_completion_tokens = ?, provider_total_tokens = ?, updated_at = ?
					 WHERE job_id = ? AND EXISTS (
					   SELECT 1 FROM generation_budget_reservations r
					   WHERE r.job_id = ? AND r.state = 'reconciled'
					     AND r.actual_microusd = ? AND r.overage_microusd = ?
					 )`
				)
				.bind(
					input.actualMicrousd,
					input.completionTokens ?? null,
					input.totalTokens ?? null,
					timestamp,
					input.jobId,
					input.jobId,
					input.actualMicrousd,
					overageMicrousd
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_receipts
					 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
					 SELECT ?, ?, 'reconciliation', ?, ?, ?
					 WHERE EXISTS (
					   SELECT 1 FROM generation_budget_reservations
					   WHERE job_id = ? AND state = 'reconciled'
					     AND actual_microusd = ? AND overage_microusd = ?
					 )`
				)
				.bind(
					receiptId,
					input.jobId,
					documentSha256,
					documentJson,
					timestamp,
					input.jobId,
					input.actualMicrousd,
					overageMicrousd
				)
		]);
		if ((results[0]?.meta.changes ?? 0) !== 1) {
			const current = await this.db
				.prepare(
					`SELECT state, reserved_microusd, actual_microusd
					 FROM generation_budget_reservations WHERE job_id = ? LIMIT 1`
				)
				.bind(input.jobId)
				.first<{
					state: string;
					reserved_microusd: number;
					actual_microusd: number | null;
				}>();
			// Already reconciled/released is an idempotent replay. Still
			// reserved means the daily row no longer matches the reservation
			// (a data-integrity conflict), which is retryable worker state —
			// never a reason to discard the incurred cost.
			if (current?.state === 'reserved') {
				throw new GenerationWorkerError(
					'd1_unavailable',
					`Generation reservation ${input.jobId} could not be reconciled atomically`,
					true
				);
			}
			// A concurrent release moved the reservation out of 'reserved'
			// before this reconcile applied. Record the incurred spend on the
			// released row instead of dropping it.
			await this.#recordUnrecordedCost(input, current ?? null);
		}
	}

	/**
	 * Record incurred provider spend when no live reservation remains.
	 *
	 * A released reservation already returned its reserved amount to the
	 * tenant/day budget, so this path adds actual spend (and any overage above
	 * the released approval) without decrementing reserved capacity again. The
	 * `actual_microusd IS NULL` guard is the idempotency marker: concurrent or
	 * replayed reconciles record the spend exactly once. A completely missing
	 * reservation still emits the classified finding and pins actual cost on the
	 * job so the cost survives for reporting.
	 */
	async #recordUnrecordedCost(
		input: {
			jobId: string;
			actualMicrousd: number;
			completionTokens?: number;
			totalTokens?: number;
			outcome: string;
		},
		reservation: { reserved_microusd: number; state: string; actual_microusd: number | null } | null
	): Promise<void> {
		if (reservation && reservation.actual_microusd !== null) return;
		if (reservation && input.actualMicrousd <= 0) return;
		const reservedMicrousd = reservation?.reserved_microusd ?? null;
		const overageMicrousd =
			reservedMicrousd === null ? 0 : Math.max(0, input.actualMicrousd - reservedMicrousd);
		const timestamp = nowIso();
		const findings: GenerationReconciliationFinding[] = [
			{
				class: GENERATION_COST_UNRECORDED,
				overageMicrousd: 0,
				detail: reservation
					? `Provider cost ${input.actualMicrousd} microusd arrived after the reservation was ${reservation.state}; spend was recorded without a live reservation`
					: `Provider cost ${input.actualMicrousd} microusd has no budget reservation to reconcile against`
			}
		];
		if (overageMicrousd > 0) {
			findings.push({
				class: GENERATION_COST_OVERAGE,
				overageMicrousd,
				detail: `Provider cost ${input.actualMicrousd} microusd exceeded the released reservation of ${reservedMicrousd} microusd`
			});
		}
		const receiptId = `generation-reconciliation:${input.jobId}`;
		const documentJson = JSON.stringify({
			schema: 'media-studio-generation-reconciliation-receipt/v1',
			receiptId,
			jobId: input.jobId,
			reservedMicrousd,
			actualMicrousd: input.actualMicrousd,
			overageMicrousd,
			findings,
			completionTokens: input.completionTokens ?? null,
			totalTokens: input.totalTokens ?? null,
			outcome: input.outcome,
			reconciledAt: timestamp
		});
		const documentSha256 = await sha256Hex(documentJson);
		const marker = `${input.jobId}#unrecorded`;
		const statements: D1PreparedStatement[] = [];
		if (reservation) {
			statements.push(
				this.db
					.prepare(
						`UPDATE generation_daily_budgets
						 SET actual_microusd = actual_microusd + ?,
						     overage_microusd = overage_microusd + ?,
						     last_reservation_job_id = ?, updated_at = ?
						 WHERE (tenant_ref, budget_day) = (
						   SELECT tenant_ref, budget_day FROM generation_budget_reservations
						   WHERE job_id = ? AND state <> 'reserved' AND actual_microusd IS NULL
						 )`
					)
					.bind(input.actualMicrousd, overageMicrousd, marker, timestamp, input.jobId),
				this.db
					.prepare(
						`UPDATE generation_budget_reservations
						 SET actual_microusd = ?, overage_microusd = ?, reconciled_at = ?
						 WHERE job_id = ? AND state <> 'reserved' AND actual_microusd IS NULL
						   AND EXISTS (
						     SELECT 1 FROM generation_daily_budgets b
						     WHERE b.tenant_ref = generation_budget_reservations.tenant_ref
						       AND b.budget_day = generation_budget_reservations.budget_day
						       AND b.last_reservation_job_id = ?
						   )`
					)
					.bind(input.actualMicrousd, overageMicrousd, timestamp, input.jobId, marker),
				this.db
					.prepare(
						`UPDATE generation_jobs SET actual_cost_microusd = ?,
						 provider_completion_tokens = ?, provider_total_tokens = ?, updated_at = ?
						 WHERE job_id = ? AND EXISTS (
						   SELECT 1 FROM generation_budget_reservations r
						   WHERE r.job_id = ? AND r.state <> 'reserved'
						     AND r.actual_microusd = ? AND r.overage_microusd = ?
						 )`
					)
					.bind(
						input.actualMicrousd,
						input.completionTokens ?? null,
						input.totalTokens ?? null,
						timestamp,
						input.jobId,
						input.jobId,
						input.actualMicrousd,
						overageMicrousd
					),
				this.db
					.prepare(
						`INSERT OR IGNORE INTO generation_receipts
						 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
						 SELECT ?, ?, 'reconciliation', ?, ?, ?
						 WHERE EXISTS (
						   SELECT 1 FROM generation_budget_reservations
						   WHERE job_id = ? AND state <> 'reserved' AND actual_microusd = ?
						     AND overage_microusd = ?
						 )`
					)
					.bind(
						receiptId,
						input.jobId,
						documentSha256,
						documentJson,
						timestamp,
						input.jobId,
						input.actualMicrousd,
						overageMicrousd
					)
			);
		} else {
			statements.push(
				this.db
					.prepare(
						`UPDATE generation_jobs SET actual_cost_microusd = ?,
						 provider_completion_tokens = ?, provider_total_tokens = ?, updated_at = ?
						 WHERE job_id = ? AND actual_cost_microusd IS NULL`
					)
					.bind(
						input.actualMicrousd,
						input.completionTokens ?? null,
						input.totalTokens ?? null,
						timestamp,
						input.jobId
					),
				this.db
					.prepare(
						`INSERT OR IGNORE INTO generation_receipts
						 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
						 SELECT ?, job_id, 'reconciliation', ?, ?, ? FROM generation_jobs
						 WHERE job_id = ? AND actual_cost_microusd = ?`
					)
					.bind(
						receiptId,
						documentSha256,
						documentJson,
						timestamp,
						input.jobId,
						input.actualMicrousd
					)
			);
		}
		const results = await this.db.batch(statements);
		if (reservation && (results[1]?.meta.changes ?? 0) !== 1) {
			const current = await this.db
				.prepare(
					'SELECT actual_microusd FROM generation_budget_reservations WHERE job_id = ? LIMIT 1'
				)
				.bind(input.jobId)
				.first<{ actual_microusd: number | null }>();
			if (current?.actual_microusd === null) {
				throw new GenerationWorkerError(
					'd1_unavailable',
					`Generation released reservation ${input.jobId} could not be reconciled atomically`,
					true
				);
			}
		}
	}

	/**
	 * Release live reserved capacity. When a classified `finding` is supplied it
	 * rides a `cost_settlement` receipt written in the SAME atomic batch as the
	 * release, and any known token usage is pinned on the job, so an unpriceable
	 * or unknown spend is loud rather than silently dropped. A replay hits the
	 * `!reservation` early return and records nothing twice.
	 */
	async releaseBudget(
		jobId: string,
		reason: string,
		finding?: GenerationBudgetSettlementFinding
	): Promise<void> {
		const reservation = await this.db
			.prepare(
				`SELECT reserved_microusd FROM generation_budget_reservations
				 WHERE job_id = ? AND state = 'reserved' LIMIT 1`
			)
			.bind(jobId)
			.first<{ reserved_microusd: number }>();
		if (!reservation) return;
		const timestamp = nowIso();
		// Every statement is gated on this exact release marker, mirroring the
		// reconcile marker. A concurrent reconcile that wins the race must leave
		// the reservation `reconciled` with its actual spend intact — the
		// follow-up release statements must not partially apply on top of it.
		const releaseMarker = `${jobId}#release`;
		const statements: D1PreparedStatement[] = [
			this.db
				.prepare(
					`UPDATE generation_daily_budgets SET reserved_microusd = reserved_microusd - ?,
					 last_reservation_job_id = ?, updated_at = ? WHERE (tenant_ref, budget_day) = (
					 SELECT tenant_ref, budget_day FROM generation_budget_reservations
					 WHERE job_id = ? AND state = 'reserved'
					 ) AND reserved_microusd >= ?`
				)
				.bind(
					reservation.reserved_microusd,
					releaseMarker,
					timestamp,
					jobId,
					reservation.reserved_microusd
				),
			this.db
				.prepare(
					`UPDATE generation_budget_reservations SET state = 'released', release_reason = ?,
					 reconciled_at = ? WHERE job_id = ? AND state = 'reserved' AND EXISTS (
					   SELECT 1 FROM generation_daily_budgets b
					   WHERE b.tenant_ref = generation_budget_reservations.tenant_ref
					     AND b.budget_day = generation_budget_reservations.budget_day
					     AND b.last_reservation_job_id = ?
					 )`
				)
				.bind(reason, timestamp, jobId, releaseMarker),
			this.db
				.prepare(
					`UPDATE generation_jobs SET reserved_microusd = 0,
					 provider_completion_tokens = COALESCE(?, provider_completion_tokens),
					 provider_total_tokens = COALESCE(?, provider_total_tokens), updated_at = ?
					 WHERE job_id = ? AND EXISTS (
					   SELECT 1 FROM generation_budget_reservations r
					   WHERE r.job_id = ? AND r.state = 'released' AND EXISTS (
					     SELECT 1 FROM generation_daily_budgets b
					     WHERE b.tenant_ref = r.tenant_ref AND b.budget_day = r.budget_day
					       AND b.last_reservation_job_id = ?
					   )
					 )`
				)
				.bind(
					finding?.completionTokens ?? null,
					finding?.totalTokens ?? null,
					timestamp,
					jobId,
					jobId,
					releaseMarker
				)
		];
		if (finding) {
			const receiptId = `generation-cost-settlement:${jobId}`;
			const documentJson = JSON.stringify({
				schema: 'media-studio-generation-cost-settlement-receipt/v1',
				receiptId,
				jobId,
				reason,
				state: 'released',
				findings: [finding],
				completionTokens: finding.completionTokens ?? null,
				totalTokens: finding.totalTokens ?? null,
				settledAt: timestamp
			});
			statements.push(
				this.db
					.prepare(
						`INSERT OR IGNORE INTO generation_receipts
						 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
						 SELECT ?, ?, 'cost_settlement', ?, ?, ?
						 WHERE EXISTS (
						   SELECT 1 FROM generation_budget_reservations r
						   WHERE r.job_id = ? AND r.state = 'released' AND r.release_reason = ?
						     AND EXISTS (
						       SELECT 1 FROM generation_daily_budgets b
						       WHERE b.tenant_ref = r.tenant_ref AND b.budget_day = r.budget_day
						         AND b.last_reservation_job_id = ?
						     )
						 )`
					)
					.bind(
						receiptId,
						jobId,
						await sha256Hex(documentJson),
						documentJson,
						timestamp,
						jobId,
						reason,
						releaseMarker
					)
			);
		}
		const results = await this.db.batch(statements);
		if ((results[0]?.meta.changes ?? 0) !== 1) {
			const current = await this.db
				.prepare('SELECT state FROM generation_budget_reservations WHERE job_id = ? LIMIT 1')
				.bind(jobId)
				.first<{ state: string }>();
			if (current?.state === 'reserved') {
				throw new GenerationWorkerError(
					'd1_unavailable',
					`Generation reservation ${jobId} could not be released atomically`,
					true
				);
			}
		}
	}

	async markIngesting(jobId: string): Promise<GenerationJobRecord> {
		return this.#transition(jobId, 'ingesting', 'custody_started');
	}

	async markCancellationUnknown(jobId: string, message: string): Promise<GenerationJobRecord> {
		const current = await this.#row(jobId);
		if (current.state === 'cancellation_unknown') return toJobRecord(current);
		await this.#transitionBatch({
			jobId,
			from: current.state,
			to: 'cancellation_unknown',
			expectedRevision: current.revision,
			reason: 'provider_cancellation_unknown',
			extraSql: ', failure_class = ?, failure_message = ?',
			extraBindings: ['provider_cancellation_unknown', message],
			timestamp: nowIso()
		});
		return this.getJob(jobId);
	}

	async recordRawCustody(jobId: string, marker: CustodyMarker): Promise<GenerationJobRecord> {
		const current = await this.#row(jobId);
		const existing = toJobRecord(current).rawCustody;
		if (existing) {
			if (!sameCustody(existing, marker)) {
				throw new GenerationWorkerError(
					'd1_unavailable',
					'Immutable raw custody conflicts with the existing generation artifact',
					false
				);
			}
			return toJobRecord(current);
		}
		if (current.state !== 'ingesting' || current.provider_job_id !== marker.providerJobId) {
			throw new GenerationWorkerError(
				'd1_unavailable',
				'Raw custody can only be pinned for the exact ingesting provider job',
				false
			);
		}
		const update = await this.db
			.prepare(
				`UPDATE generation_jobs SET
				 raw_r2_key = ?, raw_marker_key = ?, raw_sha256 = ?, raw_byte_length = ?,
				 raw_content_type = ?, raw_r2_version = ?, raw_r2_etag = ?, raw_stored_at = ?,
				 updated_at = ?
				 WHERE job_id = ? AND state = 'ingesting' AND revision = ? AND raw_sha256 IS NULL`
			)
			.bind(
				marker.objectKey,
				marker.markerKey,
				marker.sha256,
				marker.byteLength,
				marker.contentType,
				marker.r2Version,
				marker.r2Etag,
				marker.storedAt,
				marker.storedAt,
				jobId,
				current.revision
			)
			.run();
		if ((update.meta.changes ?? 0) !== 1) {
			throw new GenerationWorkerError(
				'd1_unavailable',
				`Concurrent raw custody write rejected for ${jobId}`,
				true
			);
		}
		return this.getJob(jobId);
	}

	async recordQualityDecision(
		jobId: string,
		decision: MediaQualityDecision
	): Promise<GenerationJobRecord> {
		const current = await this.#row(jobId);
		const record = toJobRecord(current);
		if (!record.rawCustody || !sameCustody(record.rawCustody, decision.source)) {
			throw new GenerationWorkerError(
				'media_quality_evidence_invalid',
				'Quality evidence does not match immutable raw custody',
				false
			);
		}
		if (
			!SHA256_HEX.test(decision.qualityReportSha256) ||
			!SHA256_HEX.test(decision.provenanceSha256) ||
			(decision.status === 'passed' && !decision.delivery)
		) {
			throw new GenerationWorkerError(
				'media_quality_evidence_invalid',
				'Quality evidence is incomplete or malformed',
				false
			);
		}
		if (decision.delivery && decision.delivery.jobId !== jobId) {
			throw new GenerationWorkerError(
				'media_quality_evidence_invalid',
				'Finished delivery custody belongs to another generation job',
				false
			);
		}

		const existing = await this.db
			.prepare(
				`SELECT source_artifact_sha256, delivery_artifact_sha256, status,
				 quality_report_sha256, provenance_sha256
				 FROM generation_media_quality_evidence WHERE job_id = ? LIMIT 1`
			)
			.bind(jobId)
			.first<{
				source_artifact_sha256: string;
				delivery_artifact_sha256: string | null;
				status: MediaQualityDecision['status'];
				quality_report_sha256: string;
				provenance_sha256: string;
			}>();
		if (existing) {
			if (
				existing.source_artifact_sha256 !== decision.source.sha256 ||
				existing.delivery_artifact_sha256 !== (decision.delivery?.sha256 ?? null) ||
				existing.status !== decision.status ||
				existing.quality_report_sha256 !== decision.qualityReportSha256 ||
				existing.provenance_sha256 !== decision.provenanceSha256
			) {
				throw new GenerationWorkerError(
					'media_quality_evidence_invalid',
					'Immutable media quality evidence conflicts with the existing decision',
					false
				);
			}
			const expectedState = decision.status === 'passed' ? 'ready_for_review' : 'quarantined';
			if (current.state === expectedState) return record;
			if (current.state !== 'ingesting') {
				throw new GenerationWorkerError(
					'media_quality_evidence_invalid',
					'Persisted media quality evidence conflicts with the generation state',
					false
				);
			}
		}
		if (current.state !== 'ingesting') {
			throw new GenerationWorkerError(
				'media_quality_evidence_invalid',
				'Quality evidence can only decide an ingesting generation',
				false
			);
		}

		const delivery = decision.status === 'passed' ? decision.delivery : undefined;
		const target: GenerationState = delivery ? 'ready_for_review' : 'quarantined';
		const failureClass = delivery
			? null
			: (decision.failureClass ??
				(decision.status === 'unavailable'
					? 'media_quality_service_unavailable'
					: 'media_quality_failed'));
		const nextRevision = current.revision + 1;
		const timestamp = decision.recordedAt;
		const reviewEvidence = await this.db
			.prepare(
				`SELECT artifact_sha256, quality_status, quality_report_sha256, provenance_sha256
				 FROM generation_quality_evidence WHERE job_id = ? LIMIT 1`
			)
			.bind(jobId)
			.first<{
				artifact_sha256: string;
				quality_status: 'passed' | 'failed';
				quality_report_sha256: string;
				provenance_sha256: string;
			}>();
		const reviewStatus = delivery ? 'passed' : 'failed';
		const reviewDigest = delivery?.sha256 ?? decision.source.sha256;
		if (
			reviewEvidence &&
			(reviewEvidence.artifact_sha256 !== reviewDigest ||
				reviewEvidence.quality_status !== reviewStatus ||
				reviewEvidence.quality_report_sha256 !== decision.qualityReportSha256 ||
				reviewEvidence.provenance_sha256 !== decision.provenanceSha256)
		) {
			throw new GenerationWorkerError(
				'media_quality_evidence_invalid',
				'Cloud review evidence conflicts with the media quality decision',
				false
			);
		}

		const results = await this.db.batch([
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_media_quality_evidence
					 (job_id, source_artifact_sha256, delivery_artifact_sha256, status,
					  quality_report_sha256, provenance_sha256, inspector_id, inspector_version,
					  reason_code, evidence_json, recorded_at)
					 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
				)
				.bind(
					jobId,
					decision.source.sha256,
					delivery?.sha256 ?? null,
					decision.status,
					decision.qualityReportSha256,
					decision.provenanceSha256,
					decision.inspectorId,
					decision.inspectorVersion,
					decision.reasonCode,
					decision.evidenceJson,
					timestamp
				),
			this.db
				.prepare(
					`UPDATE generation_jobs SET state = ?, revision = ?, updated_at = ?,
					 media_quality_status = ?, media_quality_report_sha256 = ?,
					 media_quality_provenance_sha256 = ?, media_quality_inspector_id = ?,
					 media_quality_inspector_version = ?, media_quality_recorded_at = ?,
					 output_r2_key = ?, output_marker_key = ?, output_sha256 = ?,
					 output_byte_length = ?, output_content_type = ?, output_r2_version = ?,
					 output_r2_etag = ?, failure_class = ?, failure_message = ?
					 WHERE job_id = ? AND state = 'ingesting' AND revision = ?`
				)
				.bind(
					target,
					nextRevision,
					timestamp,
					decision.status,
					decision.qualityReportSha256,
					decision.provenanceSha256,
					decision.inspectorId,
					decision.inspectorVersion,
					timestamp,
					delivery?.objectKey ?? null,
					delivery?.markerKey ?? null,
					delivery?.sha256 ?? null,
					delivery?.byteLength ?? null,
					delivery?.contentType ?? null,
					delivery?.r2Version ?? null,
					delivery?.r2Etag ?? null,
					failureClass,
					delivery ? null : decision.reasonCode,
					jobId,
					current.revision
				),
			this.db
				.prepare(
					`INSERT INTO generation_state_events
					 (job_id, revision, state, reason, occurred_at)
					 SELECT job_id, revision, state, ?, ? FROM generation_jobs
					 WHERE job_id = ? AND revision = ? AND state = ?`
				)
				.bind(decision.reasonCode, timestamp, jobId, nextRevision, target),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_quality_evidence
					 (job_id, tenant_ref, artifact_sha256, quality_status,
					  quality_report_sha256, provenance_sha256, recorded_at)
					 SELECT job_id, tenant_ref, ?, ?, ?, ?, ? FROM generation_jobs
					 WHERE job_id = ? AND tenant_ref IS NOT NULL`
				)
				.bind(
					reviewDigest,
					reviewStatus,
					decision.qualityReportSha256,
					decision.provenanceSha256,
					timestamp,
					jobId
				)
		]);
		if ((results[1]?.meta.changes ?? 0) !== 1) {
			throw new GenerationWorkerError(
				'd1_unavailable',
				`Concurrent media quality transition rejected for ${jobId}`,
				true
			);
		}
		return this.getJob(jobId);
	}

	async markFailed(
		jobId: string,
		failureClass: GenerationFailureClass,
		message: string
	): Promise<GenerationJobRecord> {
		const current = await this.#row(jobId);
		if (current.state === 'failed') return toJobRecord(current);
		await this.#transitionBatch({
			jobId,
			from: current.state,
			to: 'failed',
			expectedRevision: current.revision,
			reason: failureClass,
			extraSql: ', failure_class = ?, failure_message = ?',
			extraBindings: [failureClass, message],
			timestamp: nowIso()
		});
		return this.getJob(jobId);
	}

	async #transition(
		jobId: string,
		to: GenerationState,
		reason: string
	): Promise<GenerationJobRecord> {
		const current = await this.#row(jobId);
		if (current.state === to) return toJobRecord(current);
		await this.#transitionBatch({
			jobId,
			from: current.state,
			to,
			expectedRevision: current.revision,
			reason,
			extraSql: '',
			extraBindings: [],
			timestamp: nowIso()
		});
		return this.getJob(jobId);
	}

	async #transitionBatch(input: {
		jobId: string;
		from: string;
		to: GenerationState;
		expectedRevision: number;
		reason: string;
		extraSql: string;
		extraBindings: unknown[];
		timestamp: string;
	}): Promise<void> {
		if (!KNOWN_STATES.has(input.from as GenerationState)) {
			throw new GenerationWorkerError('d1_unavailable', 'D1 generation state is invalid', false);
		}
		if (!canTransitionGenerationState(input.from as GenerationState, input.to)) {
			throw new GenerationWorkerError(
				'd1_unavailable',
				`Illegal durable transition ${input.from} -> ${input.to}`,
				false
			);
		}
		const nextRevision = input.expectedRevision + 1;
		const update = this.db
			.prepare(
				`UPDATE generation_jobs
				 SET state = ?, revision = ?, updated_at = ?${input.extraSql}
				 WHERE job_id = ? AND state = ? AND revision = ?`
			)
			.bind(
				input.to,
				nextRevision,
				input.timestamp,
				...input.extraBindings,
				input.jobId,
				input.from,
				input.expectedRevision
			);
		const event = this.db
			.prepare(
				`INSERT OR IGNORE INTO generation_state_events
				   (job_id, revision, state, reason, occurred_at)
				 SELECT job_id, revision, state, ?, ? FROM generation_jobs
				 WHERE job_id = ? AND revision = ? AND state = ?`
			)
			.bind(input.reason, input.timestamp, input.jobId, nextRevision, input.to);
		const results = await this.db.batch([update, event]);
		if ((results[0]?.meta.changes ?? 0) !== 1) {
			throw new GenerationWorkerError(
				'd1_unavailable',
				`Concurrent durable transition rejected for ${input.jobId}`,
				true
			);
		}
	}
}
