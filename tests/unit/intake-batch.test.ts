// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { POST as postBatch } from '../../src/routes/api/local/intake/batch/+server.ts';
import {
	admitIntakeBatch,
	deterministicIntakeJobId,
	fixtureSourceSubmissionDigest,
	parseIntakeLineage,
	parseIntakeProvenance
} from '../../src/lib/intake/batch.ts';
import type { FixtureSubmission, IntakeProvenance } from '../../src/lib/intake/contracts.ts';
import { createDefaultFinishingProfile } from '../../src/lib/finishing/index.ts';

interface TestJob {
	id: string;
	specDigest: string;
	intake: IntakeProvenance;
}

const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function provenance(idempotencyKey: string): IntakeProvenance {
	return {
		sourceSystem: 'showrunner',
		externalId: `external-${idempotencyKey}`,
		idempotencyKey,
		sourceUpdatedAt: '2026-09-08T07:00:00.000Z'
	};
}

describe('batch intake', () => {
	it('creates each deterministic job once and reports duplicates on replay', async () => {
		const persisted = new Map<string, TestJob>();
		const items = Array.from({ length: 25 }, (_, index) => ({
			provenance: provenance(`item-${index}`),
			specDigest: `sha256-${index}`
		}));
		const admit = (batchId: string) =>
			admitIntakeBatch({
				batchId,
				items,
				lookup: (id) => persisted.get(id),
				create: ({ jobId, provenance: intake, index }) => {
					const job = { id: jobId, specDigest: items[index]!.specDigest, intake };
					persisted.set(job.id, job);
					return job;
				},
				clock: () => new Date('2026-09-08T07:01:00.000Z')
			});

		const first = await admit('batch-25');
		const replay = await admit('batch-25-replay');

		expect(first.receipt).toMatchObject({
			requestedCount: 25,
			createdCount: 25,
			duplicateCount: 0
		});
		expect(first.jobs).toHaveLength(25);
		expect(replay.receipt).toMatchObject({
			requestedCount: 25,
			createdCount: 0,
			duplicateCount: 25
		});
		expect(replay.jobs).toHaveLength(25);
		expect(persisted).toHaveLength(25);
	});

	it('deduplicates repeated keys inside one batch without losing receipt accounting', async () => {
		const source = provenance('same-item');
		let creates = 0;
		const result = await admitIntakeBatch({
			batchId: 'same-batch',
			items: [
				{ provenance: source, specDigest: 'same-spec' },
				{ provenance: source, specDigest: 'same-spec' }
			],
			lookup: () => undefined,
			create: ({ jobId, provenance: intake }) => {
				creates += 1;
				return { id: jobId, specDigest: 'same-spec', intake };
			}
		});

		expect(creates).toBe(1);
		expect(result.jobs).toHaveLength(1);
		expect(result.receipt).toMatchObject({ requestedCount: 2, createdCount: 1, duplicateCount: 1 });
		expect(result.receipt.duplicateJobIds).toEqual([await deterministicIntakeJobId(source)]);
	});

	it('refuses an idempotency key that identifies different immutable work before creating anything', async () => {
		let creates = 0;
		await expect(
			admitIntakeBatch({
				batchId: 'conflict-batch',
				items: [
					{ provenance: provenance('conflict'), specDigest: 'spec-a' },
					{ provenance: provenance('conflict'), specDigest: 'spec-b' }
				],
				lookup: () => undefined,
				create: ({ jobId, provenance: intake }) => {
					creates += 1;
					return { id: jobId, specDigest: 'spec-a', intake };
				}
			})
		).rejects.toThrow('intake_idempotency_conflict');
		expect(creates).toBe(0);
	});

	it('normalizes provenance and validates revision lineage', () => {
		expect(
			parseIntakeProvenance({
				sourceSystem: 'upload',
				externalId: 'asset-1',
				idempotencyKey: 'asset-1-v1',
				sourceUpdatedAt: '2026-09-08T07:00:00Z',
				title: '  Launch bumper  '
			})
		).toMatchObject({ sourceSystem: 'upload', title: 'Launch bumper' });
		expect(parseIntakeLineage({ version: 2, reprocessOfJobId: 'fixture-parent' })).toEqual({
			version: 2,
			reprocessOfJobId: 'fixture-parent'
		});
		expect(() => parseIntakeLineage({ version: 0 })).toThrow('intake_lineage_invalid');
	});

	it('binds source bytes without making the immutable digest machine-path dependent', async () => {
		const evidence = {
			sourceSha256: 'a'.repeat(64),
			sourceByteLength: 42,
			sourceMediaType: 'video/mp4' as const,
			sourceFileName: 'source.mp4'
		};
		const first = await fixtureSourceSubmissionDigest(fixtureSubmission('digest-source'), {
			...evidence,
			privateLocator: '/machine-a/private/source.mp4'
		} as typeof evidence);
		const second = await fixtureSourceSubmissionDigest(fixtureSubmission('digest-source'), {
			...evidence,
			privateLocator: '/machine-b/private/source.mp4'
		} as typeof evidence);
		expect(first).toBe(second);
	});
});

function fixtureSubmission(projectId: string): FixtureSubmission {
	return {
		mode: 'fixture',
		projectId,
		briefRevision: 1,
		prompt: `A rights-cleared channel ident for ${projectId} resolves into the approved bumper.`,
		output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 15 },
		finishing: createDefaultFinishingProfile(),
		referencesRightsComplete: true,
		spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
	};
}

function allowDecision() {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-batch-test',
		grantId: 'grant-batch-test',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-batch', version: '1', digest: 'batch-policy' },
		reasonCodes: ['explicit_fixture_batch_approval'],
		obligations: ['openWorld', 'egress'].map((riskClass) => ({
			type: 'nexartis.action',
			actions: ['media-studio.generate'],
			riskClass
		})),
		effectiveChain: ['grant-batch-test']
	};
}

describe('local batch intake route', () => {
	it('binds one authority decision to a replay-safe batch and persists provenance', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const resolverCalls: Array<Record<string, unknown>> = [];
		const payload = {
			batchId: 'showrunner-batch-7',
			items: ['alpha', 'beta'].map((id) => ({
				submission: fixtureSubmission(id),
				provenance: provenance(id)
			}))
		};
		const event = () => {
			const url = new URL('http://127.0.0.1:5176/api/local/intake/batch');
			return {
				url,
				request: new Request(url, {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify(payload)
				}),
				platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
				locals: {
					user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['showrunner'] },
					tenantRef: 'local-musicvideoshow',
					platformServices: {
						localControlPlane: store,
						authority: {
							async resolveDecision(input: Record<string, unknown>) {
								resolverCalls.push(input);
								return allowDecision();
							}
						}
					}
				}
			} as never;
		};

		const created = await postBatch(event());
		const createdBody = (await created.json()) as {
			data: { receipt: { createdCount: number; duplicateCount: number }; jobs: TestJob[] };
		};
		const replay = await postBatch(event());
		const replayBody = (await replay.json()) as {
			data: { receipt: { createdCount: number; duplicateCount: number }; jobs: TestJob[] };
		};

		expect(created.status).toBe(201);
		expect(createdBody.data.receipt).toMatchObject({ createdCount: 2, duplicateCount: 0 });
		expect(replay.status).toBe(200);
		expect(replayBody.data.receipt).toMatchObject({ createdCount: 0, duplicateCount: 2 });
		expect(store.listFixtureGenerationJobs()).toHaveLength(2);
		expect(createdBody.data.jobs[0]?.intake).toMatchObject({
			sourceSystem: 'showrunner',
			batchId: 'showrunner-batch-7'
		});
		expect(resolverCalls).toHaveLength(2);
		expect(resolverCalls[0]).toEqual(
			expect.objectContaining({
				action: 'media-studio.generate',
				resource: {
					kind: 'generation-spec-sha256',
					digest: expect.stringMatching(/^[a-f0-9]{64}$/)
				}
			})
		);
	});
});
