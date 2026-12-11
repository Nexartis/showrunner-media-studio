// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { POST } from '../../src/routes/api/generations/+server';

const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) store.close();
});

function submission(extra: Record<string, unknown> = {}) {
	return {
		mode: 'fixture',
		projectId: 'channel-bumper-auth-test',
		briefRevision: 1,
		prompt: 'A rights-cleared violet channel signal resolves into the approved ident.',
		output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 30 },
		referencesRightsComplete: true,
		spendApproval: { approved: true, amountUsd: 0, currency: 'USD' },
		...extra
	};
}

function event(body: unknown, locals: Record<string, unknown>) {
	const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
	stores.push(store);
	const url = new URL('http://127.0.0.1:5176/api/generations');
	const platformServices =
		typeof locals.platformServices === 'object' && locals.platformServices
			? locals.platformServices
			: {};
	return {
		url,
		request: new Request(url, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		}),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			...locals,
			tenantRef: 'local-musicvideoshow',
			platformServices: { ...platformServices, localControlPlane: store }
		}
	} as never;
}

function allowDecision(action: string, risks: readonly string[]) {
	return {
		schemaVersion: 'authority-decision/1',
		decisionId: 'decision-local-test',
		grantId: 'grant-local-test',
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
		effectiveChain: ['grant-local-test']
	};
}

describe('local fixture generation API authority boundary', () => {
	it('rejects anonymous mutation before creating a fixture job', async () => {
		const response = await POST(event(submission(), { user: null, platformServices: {} }));
		const body = (await response.json()) as { error_class: string };

		expect(response.status).toBe(401);
		expect(body.error_class).toBe('local_operator_required');
	});

	it('ignores a forged request-body decision and fails closed without a server resolver', async () => {
		const response = await POST(
			event(
				submission({ authorityDecision: allowDecision('media-studio.generate', ['openWorld']) }),
				{
					user: {
						isAuthenticated: true,
						id: 'local-sidecar-operator',
						roles: ['owner']
					},
					platformServices: {}
				}
			)
		);
		const body = (await response.json()) as { error_class: string };

		expect(response.status).toBe(503);
		expect(body.error_class).toBe('authority_resolver_unavailable');
	});

	it('binds server-resolved authority to the exact canonical generation spec digest', async () => {
		const resolverCalls: Array<Record<string, unknown>> = [];
		const response = await POST(
			event(submission(), {
				user: {
					isAuthenticated: true,
					id: 'local-sidecar-operator',
					roles: ['showrunner']
				},
				platformServices: {
					authority: {
						async resolveDecision(input: Record<string, unknown>) {
							resolverCalls.push(input);
							return allowDecision('media-studio.generate', ['openWorld', 'egress']);
						}
					}
				}
			})
		);
		const body = (await response.json()) as {
			data: {
				job: {
					status: string;
					credentialState: string;
					estimatedCostUsd: number;
					submittedBy: string;
					specDigest: string;
				};
			};
		};
		const job = body.data.job;

		expect(response.status).toBe(201);
		expect(job).toEqual(
			expect.objectContaining({
				status: 'queued',
				credentialState: 'not_configured',
				estimatedCostUsd: 0,
				submittedBy: 'local-sidecar-operator'
			})
		);
		expect(job.specDigest).toMatch(/^[a-f0-9]{64}$/);
		expect(resolverCalls).toEqual([
			expect.objectContaining({
				action: 'media-studio.generate',
				resource: { kind: 'generation-spec-sha256', digest: job.specDigest }
			})
		]);
	});
});
