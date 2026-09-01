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
		expect(evidence?.rights_snapshot_json).toContain('media-studio-rights-snapshot/v1');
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
});
