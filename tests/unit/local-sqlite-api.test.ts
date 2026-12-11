// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	HostSqliteStudioStore,
	StudioDraftRevisionConflictError,
	createFixtureDraft
} from '$lib/local';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { createLinkedStudioProject } from '$lib/server/studio-project-access';
import { GET as getDraft, PUT as putDraft } from '../../src/routes/api/local/drafts/+server';
import {
	GET as getCompilation,
	PUT as putCompilation
} from '../../src/routes/api/local/compilations/+server';
import { GET as getGenerationReviews } from '../../src/routes/api/local/generations/[id]/reviews/+server';
import { GET as getReviews } from '../../src/routes/api/local/reviews/+server';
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
		const generationReviewId = url.pathname.match(
			/^\/api\/local\/generations\/([^/]+)\/reviews$/
		)?.[1];
		return {
			url,
			params: outboxId
				? { id: decodeURIComponent(outboxId) }
				: generationReviewId
					? { id: decodeURIComponent(generationReviewId) }
					: {},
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

	it('refuses a compilation schema through the generic draft endpoint even when no draft exists', async () => {
		const { store, event } = harness();
		const refused = await putDraft(
			event('/api/local/drafts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: 'compilation-via-generic',
					name: 'Sneaky compilation',
					schema: 'aimvs-compilation-draft/v1',
					spec: {
						schemaVersion: 1,
						state: 'draft',
						title: 'Sneaky',
						clips: [],
						audioTracks: [],
						encoder: 'software-h264',
						loudnessNormalize: false,
						brandingPolicy: 'preserve-source',
						note: ''
					}
				})
			})
		);
		expect(refused.status).toBe(409);
		expect(await refused.json()).toMatchObject({
			ok: false,
			error: 'compilation_draft_revision_required',
			error_class: 'compilation_draft_revision_required'
		});
		expect(store.getProject('compilation-via-generic')).toBeUndefined();
		expect(store.getLatestSpec('compilation-via-generic')).toBeUndefined();
		store.close();
	});

	it('refuses compilation schema aliases through the generic draft endpoint', async () => {
		const { store, event } = harness();
		for (const [projectId, schema] of [
			['compilation-via-alias-case', 'AIMVS-compilation-draft/v1'],
			['compilation-via-alias-zero-width', 'aimvs-compilation-draft/v1\u200b']
		] as const) {
			const refused = await putDraft(
				event('/api/local/drafts', {
					method: 'PUT',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						projectId,
						name: 'Sneaky compilation alias',
						schema,
						spec: { state: 'draft' }
					})
				})
			);
			expect(refused.status).toBe(409);
			expect(await refused.json()).toMatchObject({
				ok: false,
				error: 'compilation_draft_revision_required',
				error_class: 'compilation_draft_revision_required'
			});
			expect(store.getProject(projectId)).toBeUndefined();
			expect(store.getLatestSpec(projectId)).toBeUndefined();
		}
		store.close();
	});

	it('enforces the expected draft revision before writing and forwards replay intent', async () => {
		const fixture = createFixtureDraft();
		const current = {
			project: {
				id: fixture.id,
				name: fixture.projectName,
				createdAt: '2026-08-31T12:00:00.000Z',
				updatedAt: '2026-08-31T12:00:01.000Z'
			},
			spec: { revision: 3, spec: fixture, createdAt: '2026-08-31T12:00:01.000Z' }
		};
		const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
		const fetcher = async (input: RequestInfo | URL, init: RequestInit = {}) => {
			const path = String(input);
			const method = init.method ?? 'GET';
			const body =
				typeof init.body === 'string'
					? (JSON.parse(init.body) as Record<string, unknown>)
					: undefined;
			requests.push({ path, method, ...(body ? { body } : {}) });
			return Response.json({ ok: true, ...current }, { status: method === 'PUT' ? 201 : 200 });
		};

		const store = new HostSqliteStudioStore(fetcher);
		await expect(store.saveDraft(fixture, 2)).rejects.toBeInstanceOf(
			StudioDraftRevisionConflictError
		);
		expect(requests.filter((request) => request.method === 'PUT')).toHaveLength(0);

		const saved = await store.saveDraft(fixture, 3);
		expect(saved.revision).toBe(3);
		expect(requests.find((request) => request.method === 'PUT')?.body).toMatchObject({
			expectedRevision: 3,
			replayIfUnchanged: true
		});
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
					aggregateType: 'project',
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

describe('local draft revision conflict', () => {
	it('returns a classified 409 instead of a 500 when the expected revision is stale', async () => {
		const { store, event } = harness();
		const created = await putDraft(
			event('/api/local/drafts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: 'bumper-conflict',
					name: 'Bumper',
					schema: 'spec/v1',
					spec: { prompt: 'first' }
				})
			})
		);
		expect(created.status).toBe(201);

		const stale = await putDraft(
			event('/api/local/drafts', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					projectId: 'bumper-conflict',
					name: 'Bumper',
					schema: 'spec/v1',
					spec: { prompt: 'second' },
					expectedRevision: 99
				})
			})
		);
		expect(stale.status).toBe(409);
		expect(await stale.json()).toMatchObject({
			ok: false,
			error: 'studio_draft_revision_conflict',
			error_class: 'studio_draft_revision_conflict'
		});
		store.close();
	});
});

describe('local compilations route classification', () => {
	it('refuses an unsafe project id with 400 on GET and PUT', async () => {
		const { store, event } = harness();
		const get = await getCompilation(
			event('/api/local/compilations?projectId=Bad%2F..%2Fid')
		);
		expect(get.status).toBe(400);
		expect(await get.json()).toMatchObject({
			ok: false,
			error: 'compilation_draft_request_invalid',
			error_class: 'compilation_draft_request_invalid'
		});

		const put = await putCompilation(
			event('/api/local/compilations', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ projectId: '../bad', expectedRevision: 0, draft: {} })
			})
		);
		expect(put.status).toBe(400);
		store.close();
	});

	it('maps only a real CompilationDraftError to its status', async () => {
		const { store, event } = harness();
		const missing = await getCompilation(
			event('/api/local/compilations?projectId=missing-one')
		);
		expect(missing.status).toBe(404);
		expect(await missing.json()).toMatchObject({
			ok: false,
			error: 'compilation_draft_not_found',
			error_class: 'compilation_draft_not_found'
		});
		store.close();
	});

	it('returns a 500 compilation_draft_failed for a genuine internal failure', async () => {
		const store = {
			getProject() {
				throw new Error('control plane disk failure');
			}
		};
		const event = {
			url: new URL('http://127.0.0.1:5176/api/local/compilations?projectId=project-one'),
			request: new Request('http://127.0.0.1:5176/api/local/compilations?projectId=project-one'),
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'trusted-local-tenant',
				platformServices: { localControlPlane: store }
			}
		} as never;
		const response = await getCompilation(event);
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'compilation_draft_failed',
			error_class: 'compilation_draft_failed'
		});
	});
});

describe('studio project link conflict classifier', () => {
	function fakeDb(batchError: Error) {
		return {
			prepare: () => ({ bind: () => ({ first: async () => ({ role: 'owner' }) }) }),
			batch: async () => {
				throw batchError;
			}
		} as never;
	}

	const base = {
		tenantRef: 'tenant-one',
		sourceProjectId: 'clip-source',
		episodeId: 'episode-one',
		clipNumber: 1,
		actorId: 'owner-1'
	};

	it('maps the studio_project_links UNIQUE violation to a 409', async () => {
		const unique = new Error(
			'D1_ERROR: UNIQUE constraint failed: studio_project_links.tenant_ref, studio_project_links.episode_id, studio_project_links.clip_number: SQLITE_CONSTRAINT'
		);
		await expect(
			createLinkedStudioProject({ ...base, db: fakeDb(unique) })
		).rejects.toMatchObject({
			errorClass: 'studio_project_link_conflict',
			status: 409
		});
	});

	it('does not turn a NOT NULL or CHECK constraint failure into a 409', async () => {
		const notNull = new Error(
			'D1_ERROR: NOT NULL constraint failed: studio_project_links.project_id: SQLITE_CONSTRAINT'
		);
		await expect(createLinkedStudioProject({ ...base, db: fakeDb(notNull) })).rejects.toBe(
			notNull
		);

		const check = new Error(
			'D1_ERROR: CHECK constraint failed: studio_project_links: SQLITE_CONSTRAINT'
		);
		await expect(createLinkedStudioProject({ ...base, db: fakeDb(check) })).rejects.toBe(check);
	});
});

describe('local review scoping', () => {
	function job(
		store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
		id: string,
		projectId: string
	) {
		store.createFixtureGenerationJob({
			id,
			projectId,
			briefRevision: 1,
			prompt: 'A rights-cleared candidate for review scoping.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			specDigest: 'a'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'local:allow'
		});
	}

	it('lists the workspace queue and narrows to a requested project', async () => {
		const { store, event } = harness();
		store.createProject({ id: 'project-a', tenantRef: 'trusted-local-tenant', name: 'A' });
		store.createProject({ id: 'project-b', tenantRef: 'trusted-local-tenant', name: 'B' });
		job(store, 'job-a', 'project-a');
		job(store, 'job-b', 'project-b');

		// The operator review queue is workspace-wide; the local store is this
		// cubicle's own database and the route is behind the local control plane.
		const queue = await getReviews(event('/api/local/reviews'));
		expect(queue.status).toBe(200);
		const queueBody = (await queue.json()) as {
			data: { items: Array<{ job: { id: string } }> };
		};
		expect(queueBody.data.items.map((item) => item.job.id).sort()).toEqual(['job-a', 'job-b']);

		const scoped = await getReviews(event('/api/local/reviews?projectId=project-a'));
		expect(scoped.status).toBe(200);
		const body = (await scoped.json()) as { data: { items: Array<{ job: { id: string } }> } };
		expect(body.data.items.map((item) => item.job.id)).toEqual(['job-a']);

		const unknown = await getReviews(event('/api/local/reviews?projectId=project-missing'));
		expect(unknown.status).toBe(404);
		expect(await unknown.json()).toMatchObject({
			ok: false,
			error: 'review_project_not_found'
		});
		store.close();
	});

	it('scopes the unfiltered review queue to the caller tenant', async () => {
		const { store, event } = harness();
		store.createProject({ id: 'own-project', tenantRef: 'trusted-local-tenant', name: 'Own' });
		store.createProject({ id: 'other-project', tenantRef: 'other-tenant', name: 'Other' });
		job(store, 'own-job', 'own-project');
		job(store, 'other-job', 'other-project');

		const queue = await getReviews(event('/api/local/reviews'));
		expect(queue.status).toBe(200);
		const body = (await queue.json()) as { data: { items: Array<{ job: { id: string } }> } };
		expect(body.data.items.map((item) => item.job.id)).toEqual(['own-job']);
		store.close();
	});

	it('refuses a generation review listing whose project belongs to another tenant', async () => {
		const { store, event } = harness();
		store.createProject({ id: 'foreign-project', tenantRef: 'other-tenant', name: 'Foreign' });
		job(store, 'foreign-job', 'foreign-project');

		const response = await getGenerationReviews(
			event('/api/local/generations/foreign-job/reviews')
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'generation_not_found'
		});
		store.close();
	});
});
