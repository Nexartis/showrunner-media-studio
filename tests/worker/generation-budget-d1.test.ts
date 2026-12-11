// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';

import {
	CloudGenerationError,
	D1CloudGenerationAdmissionStore,
	cloudGenerationSpecDigest,
	createCloudGenerationAdmissionService,
	parseCloudGenerationSubmission
} from '../../src/lib/server/generation/cloud-admission';
import { D1GenerationLedger } from '../../workers/generation/ledger';
import {
	GENERATION_QUEUE_SCHEMA,
	GENERATION_WORKFLOW_SCHEMA,
	type GenerationWorkflowParams
} from '../../workers/generation/contracts';
import type { GenerationProviderPort } from '../../workers/generation/provider';
import { runGenerationWorkflow, type WorkflowStepPort } from '../../workers/generation/workflow';

const migrations = Reflect.get(env, 'TEST_MIGRATIONS') as Array<{
	name: string;
	queries: string[];
}>;

beforeAll(async () => {
	for (const migration of migrations) {
		await env.STUDIO_DB.batch(migration.queries.map((query) => env.STUDIO_DB.prepare(query)));
	}
});

function body(projectId: string) {
	return {
		mode: 'live',
		projectId,
		briefRevision: 1,
		revisionSnapshotSha256: 'a'.repeat(64),
		spec: {
			kind: 'text-to-video',
			prompt: `A channel bumper resolves for ${projectId}`,
			output: {
				raster: 'full-hd-1080',
				aspectRatio: '16:9',
				duration: 8,
				container: 'mp4',
				generateAudio: true,
				watermark: false,
				returnLastFrame: false
			}
		},
		referencesRightsComplete: true,
		spendApproval: { approved: true, amountUsd: 0.75, currency: 'USD' }
	} as const;
}

function service(tenantRef: string, queued: string[]) {
	return createCloudGenerationAdmissionService({
		store: new D1CloudGenerationAdmissionStore(env.STUDIO_DB),
		queue: {
			async send(message) {
				queued.push(message.jobId);
			}
		},
		dailyCeilingUsd: 1,
		pricingPolicy: {
			schema: 'media-studio-pricing-policy/v1',
			id: 'worker-d1-test',
			version: 'v1',
			currency: 'USD',
			providerUsageUnit: 'completion-token',
			microusdPerMillionCompletionTokens: 1_000_000
		},
		now: () => new Date('2026-08-31T20:30:00.000Z')
	});
}

async function admission(projectId: string, tenantRef: string) {
	const submission = parseCloudGenerationSubmission(body(projectId));
	return {
		submission,
		specDigest: await cloudGenerationSpecDigest(submission),
		actorId: 'worker-d1-actor',
		authorityDecisionId: 'worker-d1-authority',
		tenantRef
	};
}

class ImmediateStep implements WorkflowStepPort {
	readonly names: string[] = [];

	async do<T extends Rpc.Serializable<T>>(name: string, callback: () => Promise<T>): Promise<T> {
		this.names.push(name);
		return callback();
	}

	async sleep(name: string): Promise<void> {
		this.names.push(name);
	}
}

async function workflowParamsFor(jobId: string): Promise<GenerationWorkflowParams> {
	const row = await env.STUDIO_DB.prepare(
		`SELECT idempotency_key, revision_snapshot_sha256, approved_max_usd
		 FROM generation_jobs WHERE job_id = ? LIMIT 1`
	)
		.bind(jobId)
		.first<{
			idempotency_key: string;
			revision_snapshot_sha256: string;
			approved_max_usd: number;
		}>();
	if (!row) throw new Error(`admitted job ${jobId} is missing`);
	return {
		schema: GENERATION_QUEUE_SCHEMA,
		workflowSchema: GENERATION_WORKFLOW_SCHEMA,
		queueMessageId: `queue-${jobId}`,
		jobId,
		idempotencyKey: row.idempotency_key,
		revisionSnapshotSha256: row.revision_snapshot_sha256,
		approvedMaxUsd: row.approved_max_usd,
		spec: {
			kind: 'text-to-video',
			prompt: 'Settle an unknown provider cancellation',
			output: {
				raster: 'hd-720',
				aspectRatio: '16:9',
				duration: 8,
				container: 'mp4',
				generateAudio: true,
				watermark: false,
				returnLastFrame: false
			}
		},
		submissionContext: { safetyIdentifier: 'worker-d1-actor' }
	};
}

function settlementDependencies(ledger: D1GenerationLedger, provider: GenerationProviderPort) {
	return {
		env: {
			PROVIDER_MODE: 'fixture',
			MAX_DAILY_SPEND_USD: '5',
			SEEDANCE_API_BASE_URL: 'https://provider.example',
			SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS: '0',
			STUDIO_DB: env.STUDIO_DB,
			STUDIO_MEDIA: env.STUDIO_MEDIA
		},
		ledger,
		step: new ImmediateStep(),
		providerFactory: () => provider
	};
}

describe('real D1 generation budget admission', () => {
	it('atomically rejects aggregate tenant/day overspend under concurrent admissions', async () => {
		const tenant = `budget-concurrency-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admissions = await Promise.all([
			admission('concurrency-a', tenant),
			admission('concurrency-b', tenant)
		]);
		const outcomes = await Promise.allSettled(
			admissions.map((candidate) => service(tenant, queued).admit(candidate))
		);
		expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
		const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
		expect(rejected).toMatchObject({
			reason: expect.objectContaining({ code: 'generation_budget_exceeded' })
		});
		expect((rejected as PromiseRejectedResult).reason).toBeInstanceOf(CloudGenerationError);
		expect(queued).toHaveLength(1);

		const budget = await env.STUDIO_DB.prepare(
			`SELECT ceiling_microusd, reserved_microusd, actual_microusd
			 FROM generation_daily_budgets WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ ceiling_microusd: number; reserved_microusd: number; actual_microusd: number }>();
		expect(budget).toEqual({
			ceiling_microusd: 1_000_000,
			reserved_microusd: 750_000,
			actual_microusd: 0
		});
	});

	it('deduplicates across service restarts and stores immutable evidence and receipts', async () => {
		const tenant = `budget-restart-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const candidate = await admission('restart', tenant);
		const first = await service(tenant, queued).admit(candidate);
		const duplicate = await service(tenant, queued).admit(candidate);

		expect(first.duplicate).toBe(false);
		expect(duplicate.duplicate).toBe(true);
		expect(queued).toHaveLength(1);
		const evidence = await env.STUDIO_DB.prepare(
			`SELECT immutable_spec_json, rights_snapshot_json, effective_pricing_json,
			 quote_evidence_json, admission_receipt_id FROM generation_jobs WHERE job_id = ?`
		)
			.bind(first.job.id)
			.first<Record<string, string>>();
		expect(evidence?.immutable_spec_json).toContain('A channel bumper resolves for restart');
		expect(evidence?.rights_snapshot_json).toContain('media-studio-rights-snapshot/v2');
		expect(evidence?.effective_pricing_json).toContain('worker-d1-test');
		expect(evidence?.quote_evidence_json).toContain(candidate.specDigest);
		expect(evidence?.admission_receipt_id).toBe(first.job.admissionReceiptId);
		const receipt = await env.STUDIO_DB.prepare(
			`SELECT document_sha256 FROM generation_receipts
			 WHERE job_id = ? AND operation = 'admission'`
		)
			.bind(first.job.id)
			.first<{ document_sha256: string }>();
		expect(receipt?.document_sha256).toMatch(/^[a-f0-9]{64}$/u);
	});

	it('reconciles provider usage once and releases the aggregate reservation', async () => {
		const tenant = `budget-reconcile-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(await admission('reconcile', tenant));
		const ledger = new D1GenerationLedger(env.STUDIO_DB);
		await Promise.all([
			ledger.reconcileBudget({
				jobId: admitted.job.id,
				actualMicrousd: 200_000,
				completionTokens: 200_000,
				totalTokens: 200_000,
				outcome: 'succeeded'
			}),
			ledger.reconcileBudget({
				jobId: admitted.job.id,
				actualMicrousd: 200_000,
				completionTokens: 200_000,
				totalTokens: 200_000,
				outcome: 'succeeded'
			})
		]);
		const budget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, actual_microusd FROM generation_daily_budgets
			 WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ reserved_microusd: number; actual_microusd: number }>();
		expect(budget).toEqual({ reserved_microusd: 0, actual_microusd: 200_000 });
		const reservation = await env.STUDIO_DB.prepare(
			`SELECT state, actual_microusd FROM generation_budget_reservations WHERE job_id = ?`
		)
			.bind(admitted.job.id)
			.first<{ state: string; actual_microusd: number }>();
		expect(reservation).toEqual({ state: 'reconciled', actual_microusd: 200_000 });
	});

	it('records an overage, reflects it in the budget, and refuses the next admission', async () => {
		const tenant = `budget-overage-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(await admission('overage', tenant));
		const ledger = new D1GenerationLedger(env.STUDIO_DB);

		await ledger.reconcileBudget({
			jobId: admitted.job.id,
			actualMicrousd: 900_000,
			completionTokens: 900_000,
			totalTokens: 900_000,
			outcome: 'succeeded'
		});

		const budget = await env.STUDIO_DB.prepare(
			`SELECT ceiling_microusd, reserved_microusd, actual_microusd, overage_microusd
			 FROM generation_daily_budgets WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{
				ceiling_microusd: number;
				reserved_microusd: number;
				actual_microusd: number;
				overage_microusd: number;
			}>();
		expect(budget).toEqual({
			ceiling_microusd: 1_000_000,
			reserved_microusd: 0,
			actual_microusd: 900_000,
			overage_microusd: 150_000
		});

		const reservation = await env.STUDIO_DB.prepare(
			`SELECT state, actual_microusd, overage_microusd
			 FROM generation_budget_reservations WHERE job_id = ?`
		)
			.bind(admitted.job.id)
			.first<{ state: string; actual_microusd: number; overage_microusd: number }>();
		expect(reservation).toEqual({
			state: 'reconciled',
			actual_microusd: 900_000,
			overage_microusd: 150_000
		});

		const job = await env.STUDIO_DB.prepare(
			'SELECT actual_cost_microusd FROM generation_jobs WHERE job_id = ?'
		)
			.bind(admitted.job.id)
			.first<{ actual_cost_microusd: number }>();
		expect(job?.actual_cost_microusd).toBe(900_000);

		const receipt = await env.STUDIO_DB.prepare(
			`SELECT document_json FROM generation_receipts
			 WHERE job_id = ? AND operation = 'reconciliation'`
		)
			.bind(admitted.job.id)
			.first<{ document_json: string }>();
		const document = JSON.parse(receipt?.document_json ?? '{}') as {
			actualMicrousd?: number;
			overageMicrousd?: number;
			findings?: Array<{ class: string; overageMicrousd: number; detail: string }>;
		};
		expect(document).toMatchObject({ actualMicrousd: 900_000, overageMicrousd: 150_000 });
		expect(document.findings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ class: 'generation_cost_overage', overageMicrousd: 150_000 })
			])
		);

		// Incurred spend already exhausted the ceiling, so the next admission
		// refuses even though the overage was recorded rather than rejected.
		await expect(
			service(tenant, queued).admit(await admission('after-overage', tenant))
		).rejects.toMatchObject({ code: 'generation_budget_exceeded' });
		expect(queued).toHaveLength(1);
	});

	it('records incurred spend even when the daily ceiling was lowered after admission', async () => {
		const tenant = `budget-ceiling-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(await admission('ceiling', tenant));
		// Simulate a ceiling change after admission: the reservation is still
		// 750_000 but the tenant/day may not carry 200_000 of actual spend.
		await env.STUDIO_DB.prepare(
			'UPDATE generation_daily_budgets SET ceiling_microusd = 100_000 WHERE tenant_ref = ?'
		)
			.bind(tenant)
			.run();
		const ledger = new D1GenerationLedger(env.STUDIO_DB);

		await ledger.reconcileBudget({
			jobId: admitted.job.id,
			actualMicrousd: 200_000,
			completionTokens: 200_000,
			totalTokens: 200_000,
			outcome: 'succeeded'
		});

		const budget = await env.STUDIO_DB.prepare(
			`SELECT ceiling_microusd, reserved_microusd, actual_microusd, overage_microusd
			 FROM generation_daily_budgets WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{
				ceiling_microusd: number;
				reserved_microusd: number;
				actual_microusd: number;
				overage_microusd: number;
			}>();
		expect(budget).toEqual({
			ceiling_microusd: 100_000,
			reserved_microusd: 0,
			actual_microusd: 200_000,
			overage_microusd: 0
		});
		const reservation = await env.STUDIO_DB.prepare(
			'SELECT state FROM generation_budget_reservations WHERE job_id = ?'
		)
			.bind(admitted.job.id)
			.first<{ state: string }>();
		expect(reservation?.state).toBe('reconciled');
	});

	it('leaves reserved/actual consistent when a release races a reconcile', async () => {
		const tenant = `budget-release-race-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(await admission('release-race', tenant));
		const ledger = new D1GenerationLedger(env.STUDIO_DB);

		const outcomes = await Promise.allSettled([
			ledger.releaseBudget(admitted.job.id, 'concurrent_release'),
			ledger.reconcileBudget({
				jobId: admitted.job.id,
				actualMicrousd: 200_000,
				completionTokens: 200_000,
				totalTokens: 200_000,
				outcome: 'succeeded'
			})
		]);
		expect(outcomes.every((outcome) => outcome.status === 'fulfilled')).toBe(true);

		const budget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, actual_microusd, overage_microusd
			 FROM generation_daily_budgets WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{
				reserved_microusd: number;
				actual_microusd: number;
				overage_microusd: number;
			}>();
		const reservation = await env.STUDIO_DB.prepare(
			'SELECT state, actual_microusd FROM generation_budget_reservations WHERE job_id = ?'
		)
			.bind(admitted.job.id)
			.first<{ state: string; actual_microusd: number | null }>();
		const job = await env.STUDIO_DB.prepare(
			'SELECT reserved_microusd, actual_cost_microusd FROM generation_jobs WHERE job_id = ?'
		)
			.bind(admitted.job.id)
			.first<{ reserved_microusd: number; actual_cost_microusd: number | null }>();

		expect(budget?.reserved_microusd).toBe(0);
		expect(job?.reserved_microusd).toBe(0);
		if (reservation?.state === 'reconciled') {
			expect(reservation.actual_microusd).toBe(200_000);
			expect(budget).toEqual({
				reserved_microusd: 0,
				actual_microusd: 200_000,
				overage_microusd: 0
			});
			expect(job?.actual_cost_microusd).toBe(200_000);
		} else {
			// A release that wins the race still records the incurred spend on
			// the released reservation instead of silently dropping it.
			expect(reservation?.state).toBe('released');
			expect(reservation?.actual_microusd).toBe(200_000);
			expect(budget).toEqual({
				reserved_microusd: 0,
				actual_microusd: 200_000,
				overage_microusd: 0
			});
			expect(job?.actual_cost_microusd).toBe(200_000);
		}
	});

	it('records spend and a classified finding when reconciling after a release', async () => {
		const tenant = `budget-released-reconcile-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(
			await admission('released-reconcile', tenant)
		);
		const ledger = new D1GenerationLedger(env.STUDIO_DB);

		await ledger.releaseBudget(admitted.job.id, 'provider_failed_before_usage');
		await ledger.reconcileBudget({
			jobId: admitted.job.id,
			actualMicrousd: 200_000,
			completionTokens: 200_000,
			totalTokens: 200_000,
			outcome: 'failed'
		});

		const budget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, actual_microusd FROM generation_daily_budgets
			 WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ reserved_microusd: number; actual_microusd: number }>();
		expect(budget).toEqual({ reserved_microusd: 0, actual_microusd: 200_000 });

		const reservation = await env.STUDIO_DB.prepare(
			'SELECT state, actual_microusd, overage_microusd FROM generation_budget_reservations WHERE job_id = ?'
		)
			.bind(admitted.job.id)
			.first<{ state: string; actual_microusd: number; overage_microusd: number }>();
		expect(reservation).toEqual({
			state: 'released',
			actual_microusd: 200_000,
			overage_microusd: 0
		});

		const job = await env.STUDIO_DB.prepare(
			'SELECT actual_cost_microusd FROM generation_jobs WHERE job_id = ?'
		)
			.bind(admitted.job.id)
			.first<{ actual_cost_microusd: number }>();
		expect(job?.actual_cost_microusd).toBe(200_000);

		const receipt = await env.STUDIO_DB.prepare(
			`SELECT document_json FROM generation_receipts
			 WHERE job_id = ? AND operation = 'reconciliation'`
		)
			.bind(admitted.job.id)
			.first<{ document_json: string }>();
		const document = JSON.parse(receipt?.document_json ?? '{}') as {
			actualMicrousd?: number;
			findings?: Array<{ class: string; detail: string }>;
		};
		expect(document.actualMicrousd).toBe(200_000);
		expect(document.findings).toEqual(
			expect.arrayContaining([expect.objectContaining({ class: 'generation_cost_unrecorded' })])
		);

		// A replay must not double-count the spend on the released row.
		await ledger.reconcileBudget({
			jobId: admitted.job.id,
			actualMicrousd: 200_000,
			completionTokens: 200_000,
			totalTokens: 200_000,
			outcome: 'failed'
		});
		const replayBudget = await env.STUDIO_DB.prepare(
			`SELECT actual_microusd FROM generation_daily_budgets WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ actual_microusd: number }>();
		expect(replayBudget?.actual_microusd).toBe(200_000);
	});

	it('records a cost-settlement receipt with known usage and release idempotently', async () => {
		const tenant = `budget-unpriced-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(await admission('unpriced', tenant));
		const ledger = new D1GenerationLedger(env.STUDIO_DB);
		const finding = {
			class: 'generation_cost_unpriced' as const,
			detail: 'Provider usage could not be priced under the configured usage rate',
			completionTokens: 7,
			totalTokens: 11
		};

		await ledger.releaseBudget(admitted.job.id, 'provider_failed', finding);

		const reservation = await env.STUDIO_DB.prepare(
			`SELECT state, release_reason, actual_microusd FROM generation_budget_reservations
			 WHERE job_id = ?`
		)
			.bind(admitted.job.id)
			.first<{ state: string; release_reason: string; actual_microusd: number | null }>();
		expect(reservation).toEqual({
			state: 'released',
			release_reason: 'provider_failed',
			actual_microusd: null
		});
		const budget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, actual_microusd FROM generation_daily_budgets
			 WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ reserved_microusd: number; actual_microusd: number }>();
		expect(budget).toEqual({ reserved_microusd: 0, actual_microusd: 0 });
		const job = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, provider_completion_tokens, provider_total_tokens
			 FROM generation_jobs WHERE job_id = ?`
		)
			.bind(admitted.job.id)
			.first<{
				reserved_microusd: number;
				provider_completion_tokens: number | null;
				provider_total_tokens: number | null;
			}>();
		expect(job).toEqual({
			reserved_microusd: 0,
			provider_completion_tokens: 7,
			provider_total_tokens: 11
		});
		const settlement = await env.STUDIO_DB.prepare(
			`SELECT document_json FROM generation_receipts
			 WHERE job_id = ? AND operation = 'cost_settlement'`
		)
			.bind(admitted.job.id)
			.first<{ document_json: string }>();
		const document = JSON.parse(settlement?.document_json ?? '{}') as {
			state?: string;
			findings?: Array<{ class: string }>;
			completionTokens?: number | null;
			totalTokens?: number | null;
		};
		expect(document.state).toBe('released');
		expect(document.findings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unpriced' })
		]);
		expect(document).toMatchObject({ completionTokens: 7, totalTokens: 11 });

		// Replay must not double-count or write a second settlement receipt.
		await ledger.releaseBudget(admitted.job.id, 'provider_failed', finding);
		const receipts = await env.STUDIO_DB.prepare(
			`SELECT COUNT(*) AS count FROM generation_receipts
			 WHERE job_id = ? AND operation = 'cost_settlement'`
		)
			.bind(admitted.job.id)
			.first<{ count: number }>();
		expect(receipts?.count).toBe(1);
		const replayBudget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, actual_microusd FROM generation_daily_budgets
			 WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ reserved_microusd: number; actual_microusd: number }>();
		expect(replayBudget).toEqual({ reserved_microusd: 0, actual_microusd: 0 });
	});

	it('settles an unknown cancellation in the real ledger and stays idempotent on replay', async () => {
		const tenant = `budget-cancel-unknown-${crypto.randomUUID()}`;
		const queued: string[] = [];
		const admitted = await service(tenant, queued).admit(await admission('cancel-unknown', tenant));
		await env.STUDIO_DB.prepare(
			`UPDATE generation_jobs
			 SET state = 'cancel_requested', paid_submit_count = 1, provider_call_attempts = 1,
			     provider_job_id = 'provider-1', revision = revision + 1
			 WHERE job_id = ?`
		)
			.bind(admitted.job.id)
			.run();
		const ledger = new D1GenerationLedger(env.STUDIO_DB);
		const params = await workflowParamsFor(admitted.job.id);
		const provider: GenerationProviderPort = {
			mode: 'fixture',
			async submit() {
				throw new Error('must not submit');
			},
			async requestCancellation(providerJobId) {
				return {
					outcome: 'cancellation_unknown',
					message: 'Provider cancellation could not be confirmed',
					previousSnapshot: {
						providerJobId,
						model: 'fixture-video-v1',
						status: 'running',
						createdAt: 1,
						updatedAt: 2
					}
				};
			},
			async inspectAndCustody() {
				throw new Error('must not poll');
			}
		};

		const first = await runGenerationWorkflow(params, settlementDependencies(ledger, provider));
		expect(first.state).toBe('cancellation_unknown');

		const reservation = await env.STUDIO_DB.prepare(
			`SELECT state, release_reason FROM generation_budget_reservations WHERE job_id = ?`
		)
			.bind(admitted.job.id)
			.first<{ state: string; release_reason: string }>();
		expect(reservation).toEqual({
			state: 'released',
			release_reason: 'provider_cancellation_unknown'
		});
		const budget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd FROM generation_daily_budgets WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ reserved_microusd: number }>();
		expect(budget?.reserved_microusd).toBe(0);
		const settlement = await env.STUDIO_DB.prepare(
			`SELECT document_json FROM generation_receipts
			 WHERE job_id = ? AND operation = 'cost_settlement'`
		)
			.bind(admitted.job.id)
			.first<{ document_json: string }>();
		const document = JSON.parse(settlement?.document_json ?? '{}') as {
			findings?: Array<{ class: string }>;
		};
		expect(document.findings).toEqual([
			expect.objectContaining({ class: 'generation_cost_unrecorded' })
		]);

		// The replay re-enters the terminal state and re-runs settlement: it must
		// be a no-op, not a second release or a second receipt.
		const replayStep = new ImmediateStep();
		const replay = await runGenerationWorkflow(params, {
			...settlementDependencies(ledger, provider),
			step: replayStep
		});
		expect(replay.state).toBe('cancellation_unknown');
		expect(replayStep.names).toContain('settle-cancellation_unknown-replay');
		const receipts = await env.STUDIO_DB.prepare(
			`SELECT COUNT(*) AS count FROM generation_receipts
			 WHERE job_id = ? AND operation = 'cost_settlement'`
		)
			.bind(admitted.job.id)
			.first<{ count: number }>();
		expect(receipts?.count).toBe(1);
		const replayBudget = await env.STUDIO_DB.prepare(
			`SELECT reserved_microusd, actual_microusd FROM generation_daily_budgets
			 WHERE tenant_ref = ?`
		)
			.bind(tenant)
			.first<{ reserved_microusd: number; actual_microusd: number }>();
		expect(replayBudget).toEqual({ reserved_microusd: 0, actual_microusd: 0 });
	});
});
