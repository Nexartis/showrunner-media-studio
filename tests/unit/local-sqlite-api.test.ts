import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { GET as getDraft, PUT as putDraft } from '../../src/routes/api/local/drafts/+server';
import { GET as getOutbox, POST as postOutbox } from '../../src/routes/api/local/outbox/+server';
import { PATCH as patchOutbox } from '../../src/routes/api/local/outbox/[id]/+server';
import { POST as claimOutbox } from '../../src/routes/api/local/outbox/claim/+server';
import { POST as postRecovery } from '../../src/routes/api/local/recovery/+server';

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function harness(
	options: {
		authenticated?: boolean;
		runtime?: 'local' | 'cloudflare';
		path?: string;
	} = {}
) {
	const root = options.path ? undefined : mkdtempSync(join(tmpdir(), 'media-studio-local-api-'));
	if (root) roots.push(root);
	const path = options.path ?? join(root!, 'control-plane.db');
	const store = createLocalSqliteControlPlaneStore({ path });
	const runtime = options.runtime ?? 'local';
	const origin =
		runtime === 'local' ? 'http://127.0.0.1:5176' : 'https://studio-dev.musicvideoshow.ai';
	function event(path: string, init?: RequestInit) {
		const url = new URL(path, origin);
		const outboxId = url.pathname.match(/^\/api\/local\/outbox\/([^/]+)$/)?.[1];
		return {
			url,
			params: outboxId ? { id: decodeURIComponent(outboxId) } : {},
			request: new Request(url, init),
			platform: { env: { MEDIA_STUDIO_RUNTIME: runtime } },
			locals: {
				user:
					options.authenticated === false
						? null
						: {
								isAuthenticated: true,
								id: 'local-sidecar-operator',
								email: 'local-operator@localhost.invalid',
								roles: ['owner']
							},
				tenantRef: 'trusted-local-tenant',
				platformServices: { localControlPlane: store }
			}
		} as never;
	}
	return { store, event, path };
}

describe('local SQLite API', () => {
	it('saves immutable drafts under trusted tenant context and loads the latest revision', async () => {
		const { store, event } = harness();
		const first = await putDraft(
			event('/api/local/drafts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: 'bumper-one',
					name: 'Channel bumper',
					schema: 'media-studio-generation-spec/v1',
					spec: { prompt: 'Aurora ident' },
					tenantRef: 'attacker-selected-tenant'
				})
			})
		);
		expect(first.status).toBe(201);
		expect(store.getProject('bumper-one')?.tenantRef).toBe('trusted-local-tenant');

		await putDraft(
			event('/api/local/drafts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: 'bumper-one',
					name: 'Channel bumper',
					schema: 'media-studio-generation-spec/v1',
					spec: { prompt: 'Aurora ident, revised' }
				})
			})
		);
		const loaded = await getDraft(event('/api/local/drafts?projectId=bumper-one'));
		const body = (await loaded.json()) as { spec: { revision: number; spec: { prompt: string } } };
		expect(body.spec).toMatchObject({ revision: 2, spec: { prompt: 'Aurora ident, revised' } });
		store.close();
	});

	it('provides an idempotent local outbox while refusing paid submission dispatch', async () => {
		const { store, event } = harness();
		const request = {
			kind: 'asset.index',
			aggregateType: 'project',
			aggregateId: 'bumper-one',
			idempotencyKey: 'asset-index:bumper-one:1',
			payload: { sha256: 'a'.repeat(64) }
		};
		const created = await postOutbox(
			event('/api/local/outbox', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(request)
			})
		);
		expect(created.status).toBe(201);
		await postOutbox(
			event('/api/local/outbox', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify(request)
			})
		);
		const listed = await getOutbox(event('/api/local/outbox'));
		expect(((await listed.json()) as { entries: unknown[] }).entries).toHaveLength(1);

		const refused = await postOutbox(
			event('/api/local/outbox', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ ...request, kind: 'provider.submit', idempotencyKey: 'submit:1' })
			})
		);
		expect(refused.status).toBe(409);
		expect((await refused.json()) as object).toMatchObject({
			error_class: 'local_outbox_operation_refused'
		});
		store.close();
	});

	it('exposes explicit recovery without reissuing an unconfirmed paid request', async () => {
		const { store, event } = harness();
		const project = store.createProject({
			id: 'project-1',
			tenantRef: 'trusted-local-tenant',
			name: 'Bumper'
		});
		const spec = store.appendImmutableSpec({
			projectId: project.id,
			schema: 'spec/v1',
			spec: { prompt: 'Ident' }
		});
		store.createJob({ id: 'job-1', projectId: project.id, specId: spec.id });
		store.transitionJob({ jobId: 'job-1', expectedRevision: 0, to: 'validating' });
		store.transitionJob({ jobId: 'job-1', expectedRevision: 1, to: 'admitted' });
		store.beginPaidSubmission({
			jobId: 'job-1',
			expectedRevision: 2,
			idempotencyKey: 'submit:job-1',
			requestDigest: 'a'.repeat(64)
		});
		const response = await postRecovery(event('/api/local/recovery', { method: 'POST' }));
		expect((await response.json()) as object).toMatchObject({
			recoveredJobIds: ['job-1'],
			policy: 'never_reissue_unconfirmed_paid_submission'
		});
		expect(store.getJob('job-1')?.state).toBe('submission_unknown');
		expect(store.listPendingOutbox()).toEqual([]);
		store.close();
	});

	it('returns classified refusals outside local runtime and without the local operator', async () => {
		const remote = harness({ runtime: 'cloudflare' });
		const unavailable = await getDraft(remote.event('/api/local/drafts?projectId=bumper-one'));
		expect(unavailable.status).toBe(503);
		expect((await unavailable.json()) as object).toMatchObject({
			error_class: 'local_sqlite_unavailable'
		});
		remote.store.close();

		const anonymous = harness({ authenticated: false });
		const unauthorized = await getDraft(anonymous.event('/api/local/drafts?projectId=bumper-one'));
		expect(unauthorized.status).toBe(401);
		expect((await unauthorized.json()) as object).toMatchObject({
			error_class: 'local_operator_required'
		});
		anonymous.store.close();
	});

	it('persists claim and acknowledgement evidence across sidecar restarts', async () => {
		const first = harness();
		const created = await postOutbox(
			first.event('/api/local/outbox', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					kind: 'fixture.generation.request',
					aggregateType: 'studio-project',
					aggregateId: 'bumper-restart',
					idempotencyKey: 'fixture-submit:bumper-restart:1',
					payload: { prompt: 'Durable local fixture' }
				})
			})
		);
		const createdBody = (await created.json()) as { entry: { id: string } };
		const claimed = await claimOutbox(
			first.event('/api/local/outbox/claim', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ aggregateId: 'bumper-restart' })
			})
		);
		expect((await claimed.json()) as object).toMatchObject({
			entry: { id: createdBody.entry.id, status: 'in_flight', attempts: 1 }
		});
		first.store.close();

		const restarted = harness({ path: first.path });
		const recovery = await postRecovery(
			restarted.event('/api/local/recovery', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ aggregateId: 'bumper-restart' })
			})
		);
		expect((await recovery.json()) as object).toMatchObject({
			summary: { pending: 0, submissionUnknown: 1, acknowledged: 0, failed: 0 }
		});
		const restored = await getOutbox(
			restarted.event('/api/local/outbox?aggregateId=bumper-restart')
		);
		expect((await restored.json()) as object).toMatchObject({
			entries: [
				{
					id: createdBody.entry.id,
					status: 'submission_unknown',
					failureReason: 'restart_recovery_unconfirmed_generation_submission'
				}
			]
		});
		const acknowledged = await patchOutbox(
			restarted.event(`/api/local/outbox/${createdBody.entry.id}`, {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					action: 'acknowledge',
					providerJobId: 'fixture-provider-restored'
				})
			})
		);
		expect((await acknowledged.json()) as object).toMatchObject({
			entry: { status: 'acknowledged', providerJobId: 'fixture-provider-restored' }
		});
		restarted.store.close();

		const confirmed = harness({ path: first.path });
		const afterSecondRestart = await getOutbox(
			confirmed.event('/api/local/outbox?aggregateId=bumper-restart')
		);
		expect((await afterSecondRestart.json()) as object).toMatchObject({
			entries: [{ status: 'acknowledged', providerJobId: 'fixture-provider-restored' }]
		});
		confirmed.store.close();
	});
});
