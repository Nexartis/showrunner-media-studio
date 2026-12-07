// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import type {
	AdmittedGenerationSpec,
	AdmittedImageGenerationReference,
	GenerationSpec,
	ImageGenerationReference,
	ProviderSubmissionOutcome
} from '../../src/lib/server/generation/types';
import { signAssetCapability } from '../assets/capability';
import {
	GenerationWorkerError,
	toSafeProviderObservation,
	workflowInstanceId,
	type GenerationWorkflowParams,
	type ProviderPollResult,
	type SafeProviderObservation
} from './contracts';
import {
	D1GenerationLedger,
	GENERATION_COST_UNPRICED,
	GENERATION_COST_UNRECORDED,
	type GenerationJobRecord,
	type GenerationLedgerPort
} from './ledger';
import {
	assertProviderAdmission,
	createGenerationProvider,
	type GenerationProviderEnv,
	type GenerationProviderPort
} from './provider';
import {
	createMediaQualityGate,
	unavailableMediaQualityDecision,
	type MediaQualityGateEnv,
	type MediaQualityGatePort
} from './media-quality';

const POLL_INTERVAL_MS = 30_000;
const MAX_POLLS = 240;

export interface GenerationRuntimeEnv extends GenerationProviderEnv, MediaQualityGateEnv {
	STUDIO_DB: D1Database;
	STUDIO_MEDIA: R2Bucket;
	ASSET_BROKER_BASE_URL?: string;
	ASSET_BROKER_SECRET?: string;
	MEDIA_ASSET_CAPABILITY_TTL_SECONDS?: string;
}

export interface WorkflowStepPort {
	do<T extends Rpc.Serializable<T>>(name: string, callback: () => Promise<T>): Promise<T>;
	sleep(name: string, durationMs: number): Promise<void>;
}

export interface GenerationWorkflowDependencies {
	env: GenerationRuntimeEnv;
	ledger: GenerationLedgerPort;
	step: WorkflowStepPort;
	providerFactory: () => GenerationProviderPort;
	qualityGateFactory?: () => MediaQualityGatePort;
	now?: () => Date;
}

export interface GenerationWorkflowResult {
	jobId: string;
	state: GenerationJobRecord['state'];
	providerJobId?: string;
}

function result(record: GenerationJobRecord): GenerationWorkflowResult {
	return {
		jobId: record.jobId,
		state: record.state,
		...(record.providerJobId ? { providerJobId: record.providerJobId } : {})
	};
}

function classifyWorkflowError(error: unknown): GenerationWorkerError {
	return error instanceof GenerationWorkerError
		? error
		: new GenerationWorkerError('provider_poll_failed', 'Provider polling failed', true);
}

interface ReferenceAssetExecutionRow {
	asset_id: string;
	tenant_ref: string;
	project_id: string;
	sha256: string;
	byte_length: number;
	media_type: 'image/png' | 'image/jpeg';
	width: number;
	height: number;
	object_key: string;
}

function admittedReferences(spec: AdmittedGenerationSpec): AdmittedImageGenerationReference[] {
	if (spec.kind === 'reference-to-video') return spec.references;
	if (spec.kind === 'keyframe-to-video') {
		return [spec.openingFrame, ...(spec.closingFrame ? [spec.closingFrame] : [])];
	}
	return [];
}

function assertReferenceDeliveryAdmission(
	env: GenerationRuntimeEnv,
	spec: AdmittedGenerationSpec
): void {
	if (admittedReferences(spec).length === 0) return;
	let brokerUrl: URL;
	try {
		brokerUrl = new URL(env.ASSET_BROKER_BASE_URL ?? '');
	} catch {
		throw new GenerationWorkerError(
			'reference_delivery_misconfigured',
			'Reference delivery broker URL is missing or invalid',
			false
		);
	}
	if (
		env.PROVIDER_MODE === 'live' &&
		(brokerUrl.protocol !== 'https:' || (env.ASSET_BROKER_SECRET?.trim().length ?? 0) < 32)
	) {
		throw new GenerationWorkerError(
			'reference_delivery_misconfigured',
			'Live reference delivery requires HTTPS and a capability signing secret',
			false
		);
	}
}

async function materializeImageReference(input: {
	reference: AdmittedImageGenerationReference;
	jobId: string;
	env: GenerationRuntimeEnv;
	now: Date;
}): Promise<ImageGenerationReference> {
	const row = await input.env.STUDIO_DB.prepare(
		`SELECT a.asset_id, a.tenant_ref, a.project_id, a.sha256, a.byte_length,
		 a.media_type, a.width, a.height, a.object_key
		 FROM reference_assets a JOIN generation_jobs g ON g.tenant_ref = a.tenant_ref
		 WHERE g.job_id = ? AND a.project_id = ? AND a.asset_id = ? AND a.sha256 = ? LIMIT 1`
	)
		.bind(input.jobId, input.reference.projectId, input.reference.assetId, input.reference.sha256)
		.first<ReferenceAssetExecutionRow>();
	if (
		!row ||
		row.asset_id !== input.reference.assetId ||
		row.project_id !== input.reference.projectId ||
		row.sha256 !== input.reference.sha256 ||
		(row.media_type !== 'image/png' && row.media_type !== 'image/jpeg') ||
		!Number.isSafeInteger(row.byte_length) ||
		row.byte_length <= 0 ||
		!Number.isSafeInteger(row.width) ||
		!Number.isSafeInteger(row.height) ||
		!row.object_key
	) {
		throw new GenerationWorkerError(
			'reference_asset_unavailable',
			'Reference asset custody changed or is unavailable at execution time',
			false
		);
	}
	const configuredTtl = Number(input.env.MEDIA_ASSET_CAPABILITY_TTL_SECONDS ?? 900);
	const ttlSeconds = Number.isFinite(configuredTtl)
		? Math.min(Math.max(Math.floor(configuredTtl), 300), 3600)
		: 900;
	const secret = input.env.ASSET_BROKER_SECRET?.trim();
	if (!secret) {
		throw new GenerationWorkerError(
			'reference_delivery_misconfigured',
			'Reference capability signing secret is unavailable',
			false
		);
	}
	const token = await signAssetCapability(
		{
			v: 2,
			tenantRef: row.tenant_ref,
			projectId: row.project_id,
			assetId: row.asset_id,
			objectKey: row.object_key,
			sha256: row.sha256,
			expiresAt: Math.floor(input.now.getTime() / 1000) + ttlSeconds
		},
		secret
	);
	return {
		kind: 'image',
		custodyId: `${row.project_id}:${row.asset_id}:${row.sha256}`,
		deliveryUrl: new URL(
			`/asset/${encodeURIComponent(token)}`,
			input.env.ASSET_BROKER_BASE_URL
		).toString(),
		format: row.media_type === 'image/png' ? 'png' : 'jpeg',
		width: row.width,
		height: row.height,
		byteLength: row.byte_length
	};
}

export async function materializeGenerationSpec(input: {
	jobId: string;
	spec: AdmittedGenerationSpec;
	env: GenerationRuntimeEnv;
	now?: Date;
}): Promise<GenerationSpec> {
	if (input.spec.kind === 'text-to-video') return input.spec;
	const now = input.now ?? new Date();
	if (input.spec.kind === 'keyframe-to-video') {
		return {
			kind: 'keyframe-to-video',
			...(input.spec.prompt === undefined ? {} : { prompt: input.spec.prompt }),
			output: input.spec.output,
			openingFrame: await materializeImageReference({
				jobId: input.jobId,
				reference: input.spec.openingFrame,
				env: input.env,
				now
			}),
			...(input.spec.closingFrame
				? {
						closingFrame: await materializeImageReference({
							jobId: input.jobId,
							reference: input.spec.closingFrame,
							env: input.env,
							now
						})
					}
				: {})
		};
	}
	return {
		...input.spec,
		references: await Promise.all(
			input.spec.references.map((reference) =>
				materializeImageReference({ jobId: input.jobId, reference, env: input.env, now })
			)
		)
	};
}

function actualMicrousd(
	env: GenerationRuntimeEnv,
	usage: { completionTokens: number } | undefined
): number {
	if (env.PROVIDER_MODE === 'fixture') return 0;
	const rate = Number(env.SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS);
	if (!(rate > 0) || !usage || !Number.isSafeInteger(usage.completionTokens)) {
		throw new GenerationWorkerError(
			'approved_spend_invalid',
			'Provider terminal usage could not be priced truthfully',
			false
		);
	}
	return Math.ceil(usage.completionTokens * rate);
}

/**
 * Terminal budget settlement, shared by every terminal path (success, failure,
 * cancellation and submission unknowns).
 *
 * - priceable usage → reconcile the reservation against the last known usage;
 * - usage present but unpriceable → record the known tokens on the job, release
 *   capacity, and emit a `generation_cost_unpriced` finding;
 * - no usage at all → release capacity and emit `missingUsageClass`
 *   (`generation_cost_unrecorded` for unknown spend, `generation_cost_unpriced`
 *   for a terminal success whose usage never arrived).
 *
 * Settlement never throws away the obligation: an unpriceable or unknown charge
 * is receipted as a classified finding instead of being dropped, and the
 * reservation can never be left `reserved` after the job itself moved terminal.
 * Exported so the money contract is directly testable.
 */
export async function settleTerminalBudget(input: {
	env: GenerationRuntimeEnv;
	ledger: GenerationLedgerPort;
	step: WorkflowStepPort;
	jobId: string;
	observation?: SafeProviderObservation;
	reason: string;
	missingUsageClass: typeof GENERATION_COST_UNRECORDED | typeof GENERATION_COST_UNPRICED;
	stepName: string;
}): Promise<void> {
	const usage = input.observation?.usage;
	const outcome = input.observation?.status ?? input.reason;
	await input.step.do(input.stepName, async () => {
		if (usage && Number.isSafeInteger(usage.completionTokens)) {
			let pricedMicrousd: number;
			try {
				// Only pricing failures are handled here. A D1 failure must
				// propagate so the durable step retries instead of being
				// misclassified as unpriceable spend.
				pricedMicrousd = actualMicrousd(input.env, usage);
			} catch {
				await input.ledger.releaseBudget(input.jobId, input.reason, {
					class: GENERATION_COST_UNPRICED,
					detail: `Provider usage of ${usage.completionTokens} completion / ${usage.totalTokens ?? 'unknown'} total tokens could not be priced under the configured usage rate`,
					completionTokens: usage.completionTokens,
					...(usage.totalTokens === undefined ? {} : { totalTokens: usage.totalTokens })
				});
				return { released: true, finding: GENERATION_COST_UNPRICED };
			}
			await input.ledger.reconcileBudget({
				jobId: input.jobId,
				actualMicrousd: pricedMicrousd,
				completionTokens: usage.completionTokens,
				totalTokens: usage.totalTokens,
				outcome
			});
			return { reconciled: true };
		}
		await input.ledger.releaseBudget(input.jobId, input.reason, {
			class: input.missingUsageClass,
			detail:
				input.missingUsageClass === GENERATION_COST_UNPRICED
					? 'Provider terminal success carried no priceable token usage; spend is unpriced and recorded as a classified finding'
					: 'Provider spend is unknown: the terminal outcome carried no usable token usage; recorded as a classified finding rather than assumed zero'
		});
		return { released: true, finding: input.missingUsageClass };
	});
}

async function processCancellation(input: {
	job: GenerationJobRecord;
	providerJobId: string;
	providerFactory: () => GenerationProviderPort;
	ledger: GenerationLedgerPort;
	step: WorkflowStepPort;
	stepSuffix: string;
	env: GenerationRuntimeEnv;
}): Promise<{ job: GenerationJobRecord; terminal: boolean }> {
	const attempt = await input.step.do(`cancel-provider-${input.stepSuffix}`, () =>
		input.providerFactory().requestCancellation(input.providerJobId)
	);
	if (attempt.outcome === 'cancellation_unknown') {
		const job = await input.step.do(`record-cancellation-unknown-${input.stepSuffix}`, () =>
			input.ledger.markCancellationUnknown(input.job.jobId, attempt.message)
		);
		// The cancel request may have reached the provider, so the previous
		// snapshot is the last known usage. Settle it — a terminal state with a
		// live reservation held forever is the defect this closes.
		await settleTerminalBudget({
			env: input.env,
			ledger: input.ledger,
			step: input.step,
			jobId: input.job.jobId,
			observation: toSafeProviderObservation(attempt.previousSnapshot),
			reason: 'provider_cancellation_unknown',
			missingUsageClass: GENERATION_COST_UNRECORDED,
			stepName: `settle-cancellation-unknown-budget-${input.stepSuffix}`
		});
		return { job, terminal: true };
	}
	if (attempt.outcome === 'rejected') {
		const job = await input.step.do(`record-cancellation-failure-${input.stepSuffix}`, () =>
			input.ledger.markFailed(
				input.job.jobId,
				'provider_cancellation_rejected',
				attempt.error.message
			)
		);
		await settleTerminalBudget({
			env: input.env,
			ledger: input.ledger,
			step: input.step,
			jobId: input.job.jobId,
			reason: 'provider_cancellation_rejected',
			missingUsageClass: GENERATION_COST_UNRECORDED,
			stepName: `settle-cancellation-rejected-budget-${input.stepSuffix}`
		});
		return { job, terminal: true };
	}
	const observed = await input.step.do(`record-cancellation-state-${input.stepSuffix}`, () =>
		input.ledger.recordProviderObservation(
			input.job.jobId,
			toSafeProviderObservation(attempt.snapshot)
		)
	);
	if (['cancelled', 'failed', 'expired'].includes(observed.state)) {
		await settleTerminalBudget({
			env: input.env,
			ledger: input.ledger,
			step: input.step,
			jobId: input.job.jobId,
			observation: toSafeProviderObservation(attempt.snapshot),
			reason: `provider_${observed.state}`,
			missingUsageClass: GENERATION_COST_UNRECORDED,
			stepName: `reconcile-cancellation-budget-${input.stepSuffix}`
		});
	}
	return {
		job: observed,
		terminal: ['cancelled', 'failed', 'expired'].includes(observed.state)
	};
}

async function decideMediaQuality(input: {
	params: GenerationWorkflowParams;
	job: GenerationJobRecord;
	env: GenerationRuntimeEnv;
	ledger: GenerationLedgerPort;
	step: WorkflowStepPort;
	qualityGateFactory: () => MediaQualityGatePort;
}): Promise<GenerationJobRecord> {
	const source = input.job.rawCustody;
	if (!source) {
		throw new GenerationWorkerError(
			'media_quality_evidence_invalid',
			'Quality inspection requires pinned immutable raw custody',
			false
		);
	}
	const gateInput = {
		jobId: input.params.jobId,
		revisionSnapshotSha256: input.params.revisionSnapshotSha256,
		spec: input.params.spec,
		source,
		bucket: input.env.STUDIO_MEDIA
	};
	const decision = await input.step.do('inspect-or-finish-media', async () => {
		try {
			return await input.qualityGateFactory().inspectOrFinish(gateInput);
		} catch {
			return unavailableMediaQualityDecision(gateInput, 'media_quality_gate_unhandled_failure');
		}
	});
	return input.step.do('record-media-quality-decision', () =>
		input.ledger.recordQualityDecision(input.params.jobId, decision)
	);
}

export async function runGenerationWorkflow(
	params: GenerationWorkflowParams,
	dependencies: GenerationWorkflowDependencies
): Promise<GenerationWorkflowResult> {
	const { env, ledger, step, providerFactory } = dependencies;
	const qualityGateFactory =
		dependencies.qualityGateFactory ?? (() => createMediaQualityGate(dependencies.env));
	const instanceId = workflowInstanceId(params.jobId);

	let job = await step.do('ensure-generation-ledger', () => ledger.ensureJob(params, instanceId));
	if (
		job.state === 'ready_for_review' ||
		job.state === 'approved' ||
		job.state === 'rejected' ||
		job.state === 'quarantined' ||
		job.state === 'failed' ||
		job.state === 'cancelled'
	) {
		return result(job);
	}
	// A previous attempt can move the job terminal before its reservation is
	// settled (the cancellation-unknown and submission-unknown paths transition
	// state only). Settlement is idempotent — a released or reconciled
	// reservation is a no-op — so replay repairs the reservation instead of
	// leaving it `reserved` forever.
	if (job.state === 'cancellation_unknown' || job.state === 'submission_unknown') {
		await settleTerminalBudget({
			env,
			ledger,
			step,
			jobId: params.jobId,
			reason: `provider_${job.state}`,
			missingUsageClass: GENERATION_COST_UNRECORDED,
			stepName: `settle-${job.state}-replay`
		});
		return result(job);
	}
	if (job.state === 'ingesting' && job.rawCustody) {
		job = await decideMediaQuality({
			params,
			job,
			env,
			ledger,
			step,
			qualityGateFactory
		});
		return result(job);
	}
	try {
		await step.do('validate-provider-admission', async () => {
			assertProviderAdmission(env, params.approvedMaxUsd);
			assertReferenceDeliveryAdmission(env, params.spec);
			providerFactory();
			return { admitted: true };
		});
	} catch (error) {
		const classified = classifyWorkflowError(error);
		job = await step.do('record-provider-admission-failure', () =>
			ledger.markFailed(params.jobId, classified.errorClass, classified.message)
		);
		await step.do('release-provider-admission-budget', async () => {
			await ledger.releaseBudget(params.jobId, classified.errorClass);
			return { released: true };
		});
		return result(job);
	}

	if (!job.providerJobId) {
		const claim = await step.do('claim-paid-submission', async () => {
			const claimed = await ledger.claimPaidSubmission(params.jobId);
			return { claimed, job: await ledger.getJob(params.jobId) };
		});
		job = claim.job;
		if (job.state === 'cancelled') {
			await step.do('release-cancelled-before-submit-budget', async () => {
				await ledger.releaseBudget(params.jobId, 'cancelled_before_provider_submit');
				return { released: true };
			});
			return result(job);
		}
		if (!claim.claimed && job.providerCallAttempts > 0) {
			const unknown: ProviderSubmissionOutcome = {
				outcome: 'submission_unknown',
				evidence: {
					reason: 'network_failure',
					message: 'A paid provider call may have started without a durable provider job ID'
				}
			};
			job = await step.do('record-submission-unknown', () =>
				ledger.recordSubmissionOutcome(params.jobId, unknown)
			);
			// A paid call may have started and no provider job id exists, so the
			// spend is unknown. Release capacity and receipt the classified
			// finding; late-arriving provider spend still reconciles onto the
			// released reservation.
			await settleTerminalBudget({
				env,
				ledger,
				step,
				jobId: params.jobId,
				reason: 'provider_submission_unknown',
				missingUsageClass: GENERATION_COST_UNRECORDED,
				stepName: 'settle-submission-unknown-budget'
			});
			return result(job);
		}

		let submission: ProviderSubmissionOutcome;
		try {
			submission = await step.do('submit-provider-once', async () => {
				const callAllowed = await ledger.beginProviderCall(params.jobId);
				if (!callAllowed) {
					return {
						outcome: 'submission_unknown',
						evidence: {
							reason: 'network_failure',
							message: 'Provider call gate was already consumed'
						}
					} satisfies ProviderSubmissionOutcome;
				}
				const providerSpec = await materializeGenerationSpec({
					jobId: params.jobId,
					spec: params.spec,
					env,
					now: dependencies.now?.()
				});
				return providerFactory().submit(providerSpec, params.submissionContext);
			});
		} catch (error) {
			if (!(error instanceof GenerationWorkerError)) throw error;
			job = await step.do('record-reference-materialization-failure', () =>
				ledger.markFailed(params.jobId, error.errorClass, error.message)
			);
			await step.do('release-reference-materialization-budget', async () => {
				await ledger.releaseBudget(params.jobId, error.errorClass);
				return { released: true };
			});
			return result(job);
		}
		job = await step.do('record-provider-submission', () =>
			ledger.recordSubmissionOutcome(params.jobId, submission)
		);
		if (submission.outcome === 'rejected') {
			await step.do('release-rejected-submission-budget', async () => {
				await ledger.releaseBudget(params.jobId, 'provider_submission_rejected');
				return { released: true };
			});
			return result(job);
		}
		if (submission.outcome === 'submission_unknown') {
			await settleTerminalBudget({
				env,
				ledger,
				step,
				jobId: params.jobId,
				reason: 'provider_submission_unknown',
				missingUsageClass: GENERATION_COST_UNRECORDED,
				stepName: 'settle-submission-unknown-budget'
			});
			return result(job);
		}
		if (submission.outcome !== 'accepted') return result(job);
	}

	const providerJobId = job.providerJobId;
	if (!providerJobId) {
		throw new GenerationWorkerError(
			'provider_submission_unknown',
			'Provider submission did not produce a durable provider job ID',
			false
		);
	}
	if (job.state === 'cancel_requested') {
		const cancellation = await processCancellation({
			job,
			providerJobId,
			providerFactory,
			ledger,
			step,
			stepSuffix: 'initial',
			env
		});
		job = cancellation.job;
		if (cancellation.terminal) return result(job);
	}

	let lastObservation: SafeProviderObservation | undefined;
	for (let pollNumber = 0; pollNumber < MAX_POLLS; pollNumber += 1) {
		job = await step.do(`read-cancellation-state-${pollNumber}`, () => ledger.getJob(params.jobId));
		if (job.state === 'cancel_requested') {
			const cancellation = await processCancellation({
				job,
				providerJobId,
				providerFactory,
				ledger,
				step,
				stepSuffix: String(pollNumber),
				env
			});
			job = cancellation.job;
			if (cancellation.terminal) return result(job);
		}
		let poll: ProviderPollResult;
		try {
			poll = await step.do(`poll-provider-${pollNumber}`, () =>
				providerFactory().inspectAndCustody({
					providerJobId,
					jobId: params.jobId,
					pollNumber,
					bucket: env.STUDIO_MEDIA
				})
			);
		} catch (error) {
			const classified = classifyWorkflowError(error);
			job = await step.do(`record-provider-failure-${pollNumber}`, () =>
				ledger.markFailed(params.jobId, classified.errorClass, classified.message)
			);
			await settleTerminalBudget({
				env,
				ledger,
				step,
				jobId: params.jobId,
				reason: classified.errorClass,
				missingUsageClass: GENERATION_COST_UNRECORDED,
				stepName: `settle-provider-failure-budget-${pollNumber}`
			});
			return result(job);
		}
		lastObservation = poll.observation;

		if (poll.observation.status === 'succeeded' && !poll.custody) {
			const missingOutput = new GenerationWorkerError(
				'provider_output_missing',
				'Successful provider job did not produce a custody marker',
				false
			);
			job = await step.do('record-missing-provider-output', () =>
				ledger.markFailed(params.jobId, missingOutput.errorClass, missingOutput.message)
			);
			await settleTerminalBudget({
				env,
				ledger,
				step,
				jobId: params.jobId,
				observation: poll.observation,
				reason: missingOutput.errorClass,
				missingUsageClass: GENERATION_COST_UNRECORDED,
				stepName: 'settle-missing-provider-output-budget'
			});
			return result(job);
		}
		job = await step.do(`record-provider-state-${pollNumber}`, () =>
			ledger.recordProviderObservation(params.jobId, poll.observation)
		);
		if (poll.observation.status === 'succeeded' && poll.custody) {
			const custody = poll.custody;
			await step.do('mark-output-ingesting', () => ledger.markIngesting(params.jobId));
			// A succeeded terminal that cannot be priced (no usage, or no usage
			// rate) still owns the obligation: record the finding, release the
			// capacity, and continue the ingest instead of throwing out of the
			// step and stranding the job `ingesting` with a live reservation.
			await settleTerminalBudget({
				env,
				ledger,
				step,
				jobId: params.jobId,
				observation: poll.observation,
				reason: 'provider_succeeded',
				missingUsageClass: GENERATION_COST_UNPRICED,
				stepName: 'reconcile-success-budget'
			});
			job = await step.do('record-raw-r2-custody', () =>
				ledger.recordRawCustody(params.jobId, custody)
			);
			job = await decideMediaQuality({
				params,
				job,
				env,
				ledger,
				step,
				qualityGateFactory
			});
			return result(job);
		}
		if (poll.observation.status !== 'queued' && poll.observation.status !== 'running') {
			await settleTerminalBudget({
				env,
				ledger,
				step,
				jobId: params.jobId,
				observation: poll.observation,
				reason: `provider_${poll.observation.status}`,
				missingUsageClass: GENERATION_COST_UNRECORDED,
				stepName: `reconcile-terminal-budget-${pollNumber}`
			});
			return result(job);
		}
		await step.sleep(`provider-poll-wait-${pollNumber}`, POLL_INTERVAL_MS);
	}

	const pollLimit = new GenerationWorkerError(
		'provider_poll_limit_exceeded',
		'Provider polling exceeded the durable workflow limit',
		false
	);
	job = await step.do('record-provider-poll-limit', () =>
		ledger.markFailed(params.jobId, pollLimit.errorClass, pollLimit.message)
	);
	await settleTerminalBudget({
		env,
		ledger,
		step,
		jobId: params.jobId,
		observation: lastObservation,
		reason: pollLimit.errorClass,
		missingUsageClass: GENERATION_COST_UNRECORDED,
		stepName: 'settle-provider-poll-limit-budget'
	});
	return result(job);
}

export class GenerationWorkflow extends WorkflowEntrypoint<
	GenerationRuntimeEnv,
	GenerationWorkflowParams
> {
	async run(event: Readonly<WorkflowEvent<GenerationWorkflowParams>>, workflowStep: WorkflowStep) {
		const step: WorkflowStepPort = {
			do: (name, callback) => workflowStep.do(name, callback),
			sleep: (name, durationMs) => workflowStep.sleep(name, durationMs)
		};
		return runGenerationWorkflow(event.payload, {
			env: this.env,
			ledger: new D1GenerationLedger(this.env.STUDIO_DB),
			step,
			providerFactory: () => createGenerationProvider(this.env),
			qualityGateFactory: () => createMediaQualityGate(this.env)
		});
	}
}
