// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import type { ProviderSubmissionOutcome } from '../../src/lib/server/generation/types';
import {
	GenerationWorkerError,
	toSafeProviderObservation,
	workflowInstanceId,
	type GenerationWorkflowParams,
	type ProviderPollResult,
	type SafeProviderObservation
} from './contracts';
import { D1GenerationLedger, type GenerationJobRecord, type GenerationLedgerPort } from './ledger';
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

async function reconcileTerminal(input: {
	env: GenerationRuntimeEnv;
	ledger: GenerationLedgerPort;
	step: WorkflowStepPort;
	jobId: string;
	observation: SafeProviderObservation;
	stepName: string;
}): Promise<void> {
	const usage = input.observation.usage;
	await input.step.do(input.stepName, async () => {
		await input.ledger.reconcileBudget({
			jobId: input.jobId,
			actualMicrousd: actualMicrousd(input.env, usage),
			completionTokens: usage?.completionTokens,
			totalTokens: usage?.totalTokens,
			outcome: input.observation.status
		});
		return { reconciled: true };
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
		return {
			job: await input.step.do(`record-cancellation-unknown-${input.stepSuffix}`, () =>
				input.ledger.markCancellationUnknown(input.job.jobId, attempt.message)
			),
			terminal: true
		};
	}
	if (attempt.outcome === 'rejected') {
		return {
			job: await input.step.do(`record-cancellation-failure-${input.stepSuffix}`, () =>
				input.ledger.markFailed(
					input.job.jobId,
					'provider_cancellation_rejected',
					attempt.error.message
				)
			),
			terminal: true
		};
	}
	const observed = await input.step.do(`record-cancellation-state-${input.stepSuffix}`, () =>
		input.ledger.recordProviderObservation(
			input.job.jobId,
			toSafeProviderObservation(attempt.snapshot)
		)
	);
	if (['cancelled', 'failed', 'expired'].includes(observed.state)) {
		await reconcileTerminal({
			env: input.env,
			ledger: input.ledger,
			step: input.step,
			jobId: input.job.jobId,
			observation: toSafeProviderObservation(attempt.snapshot),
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
		job.state === 'submission_unknown' ||
		job.state === 'cancelled' ||
		job.state === 'cancellation_unknown'
	) {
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
			return result(job);
		}

		const submission = await step.do('submit-provider-once', async () => {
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
			return providerFactory().submit(params.spec, params.submissionContext);
		});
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
			return result(job);
		}

		if (poll.observation.status === 'succeeded' && !poll.custody) {
			const missingOutput = new GenerationWorkerError(
				'provider_output_missing',
				'Successful provider job did not produce a custody marker',
				false
			);
			job = await step.do('record-missing-provider-output', () =>
				ledger.markFailed(params.jobId, missingOutput.errorClass, missingOutput.message)
			);
			return result(job);
		}
		job = await step.do(`record-provider-state-${pollNumber}`, () =>
			ledger.recordProviderObservation(params.jobId, poll.observation)
		);
		if (poll.observation.status === 'succeeded' && poll.custody) {
			const custody = poll.custody;
			await step.do('mark-output-ingesting', () => ledger.markIngesting(params.jobId));
			await reconcileTerminal({
				env,
				ledger,
				step,
				jobId: params.jobId,
				observation: poll.observation,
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
			await reconcileTerminal({
				env,
				ledger,
				step,
				jobId: params.jobId,
				observation: poll.observation,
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
