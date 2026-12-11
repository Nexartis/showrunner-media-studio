// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { StudioProjectAccessError } from '$lib/server/studio-project-access';
import { POST } from '../../src/routes/api/generations/+server';
import { GET } from '../../src/routes/api/generations/[id]/+server';

const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) if (store.database.open) store.close();
});

function allowDecision(action: string, risks: readonly string[]) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-generation-route-test',
		grantId: 'grant-generation-route-test',
		active: true,
		outcome: 'allow',
		evaluatedAt: new Date().toISOString(),
		policy: { id: 'local-fixture', version: '1', digest: 'fixture-policy' },
		reasonCodes: ['explicit_fixture_approval'],
		obligations: risks.map((riskClass) => ({
			type: 'nexartis.action',
			actions: [action],
			riskClass
		})),
		effectiveChain: ['grant-generation-route-test']
	};
}

function submission(extra: Record<string, unknown> = {}) {
	return {
		mode: 'fixture',
		projectId: 'fixture-idempotent-project',
		briefRevision: 1,
		prompt: 'A rights-cleared amber channel signal resolves into the approved ident.',
		output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 8 },
		referencesRightsComplete: true,
		spendApproval: { approved: true, amountUsd: 0, currency: 'USD' },
		...extra
	};
}

function localEvent(store: ReturnType<typeof createLocalSqliteControlPlaneStore>, body: unknown) {
	const url = new URL('http://127.0.0.1:5176/api/generations');
	return {
		url,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: {
				localControlPlane: store,
				authority: {
					async resolveDecision(input: { action: string; riskClasses: readonly string[] }) {
						return allowDecision(input.action, input.riskClasses);
					}
				}
			}
		}
	} as never;
}

describe('fixture generation idempotency', () => {
	it('returns the existing job for a retried submission spec instead of creating a duplicate', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);

		const first = await POST(localEvent(store, submission()));
		const firstBody = (await first.json()) as {
			data: { job: { id: string }; duplicate: boolean };
		};
		expect(first.status).toBe(201);
		expect(firstBody.data.duplicate).toBe(false);

		const replay = await POST(localEvent(store, submission()));
		const replayBody = (await replay.json()) as {
			data: { job: { id: string }; duplicate: boolean };
		};
		expect(replay.status).toBe(200);
		expect(replayBody.data.job.id).toBe(firstBody.data.job.id);
		expect(replayBody.data.duplicate).toBe(true);
		expect(store.listFixtureGenerationJobs()).toHaveLength(1);

		const other = await POST(
			localEvent(store, submission({ prompt: 'A different rights-cleared violet ident resolves.' }))
		);
		expect(other.status).toBe(201);
		expect(store.listFixtureGenerationJobs()).toHaveLength(2);
	});
});

describe('cloud generation read classification', () => {
	it('maps a forbidden or missing project to its classified status instead of a 500', async () => {
		const jobRow = {
			job_id: 'job-1',
			tenant_ref: 'tenant-1',
			project_id: 'project-private',
			brief_revision: 1,
			state: 'admitted',
			revision: 0,
			generation_spec_sha256: 'a'.repeat(64),
			revision_snapshot_sha256: 'b'.repeat(64),
			submitted_by: 'actor-1',
			authority_decision_id: 'decision-1',
			approved_max_usd: 1,
			reserved_microusd: null,
			actual_cost_microusd: null,
			admission_receipt_id: null,
			provider_job_id: null,
			provider_status: null,
			failure_class: null,
			queue_dispatch_state: 'pending',
			queue_dispatch_claimed_at: null,
			output_r2_key: null,
			output_marker_key: null,
			output_sha256: null,
			output_byte_length: null,
			output_content_type: null,
			created_at: '2026-09-08T10:00:00.000Z',
			updated_at: '2026-09-08T10:00:00.000Z'
		};
		const db = {
			prepare() {
				return {
					bind() {
						return { first: async () => jobRow };
					}
				};
			}
		};
		const url = new URL('https://studio.test/api/generations/job-1');
		const event = {
			url,
			params: { id: 'job-1' },
			request: new Request(url),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare', STUDIO_DB: db } },
			locals: {
				user: { isAuthenticated: true, id: 'actor-1', roles: ['owner'] },
				tenantRef: 'tenant-1',
				platformServices: {
					studioProjectAccess: {
						async authorize() {
							throw new StudioProjectAccessError(
								'studio_project_not_found',
								404,
								'Project not found'
							);
						}
					}
				}
			}
		} as never;

		const response = await GET(event);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'studio_project_not_found',
			error_class: 'studio_project_not_found'
		});
	});
});
