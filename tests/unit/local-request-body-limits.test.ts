// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from 'vitest';

import { createDefaultFinishingProfile } from '$lib/finishing';
import {
	MAX_LOCAL_IMPORT_BYTES,
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	assertDeclaredContentLength,
	readBoundedBytes
} from '$lib/server/local-request-guard';
import { createLocalSqliteControlPlaneStore } from '$lib/server/local-sqlite/node';
import { MAX_REFERENCE_IMAGE_BYTES } from '$lib/server/reference-image';
import { POST as importProject } from '../../src/routes/api/local/projects/import/+server';
import { POST as postChat } from '../../src/routes/api/agent/chat/+server';
import { POST as uploadReference } from '../../src/routes/api/projects/[projectId]/references/+server';
import { POST as postOutbox } from '../../src/routes/api/local/outbox/+server';
import { PATCH as patchOutbox } from '../../src/routes/api/local/outbox/[id]/+server';
import { POST as claimOutbox } from '../../src/routes/api/local/outbox/claim/+server';
import { POST as postRecovery } from '../../src/routes/api/local/recovery/+server';
import { POST as postRevisions } from '../../src/routes/api/local/generations/[id]/revisions/+server';
import { POST as postBatch } from '../../src/routes/api/local/intake/batch/+server';
import { POST as postSource } from '../../src/routes/api/local/intake/source/+server';
import { POST as postProjects } from '../../src/routes/api/projects/+server';

const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];

afterEach(() => {
	for (const store of stores.splice(0)) if (store.database.open) store.close();
});

function readerFrom(chunks: Uint8Array[]) {
	let index = 0;
	return {
		async read() {
			const value = chunks[index++];
			return value ? { done: false, value } : { done: true, value: undefined };
		},
		async cancel() {
			index = chunks.length;
		},
		releaseLock() {}
	};
}

describe('bounded local request bodies', () => {
	it('refuses a declared length over the import cap without reading', async () => {
		const request = {
			headers: new Headers({ 'content-length': String(MAX_LOCAL_IMPORT_BYTES + 1) }),
			body: null
		} as unknown as Request;
		expect(() => assertDeclaredContentLength(request, MAX_LOCAL_IMPORT_BYTES)).toThrowError(
			RequestBodyError
		);
		await expect(readBoundedBytes(request, MAX_LOCAL_IMPORT_BYTES)).rejects.toMatchObject({
			errorClass: 'request_body_too_large',
			status: 413
		});
	});

	it('refuses a chunked body that crosses the cap while streaming', async () => {
		const chunk = new Uint8Array(8);
		const request = {
			headers: new Headers(),
			body: { getReader: () => readerFrom([chunk, chunk, chunk]) }
		} as unknown as Request;
		await expect(readBoundedBytes(request, 16)).rejects.toMatchObject({
			errorClass: 'request_body_too_large',
			status: 413
		});
	});

	it('returns a classified 413 when the project import body is oversized', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const event = {
			url: new URL('http://127.0.0.1:5176/api/local/projects/import'),
			request: {
				headers: new Headers({ 'content-length': String(MAX_LOCAL_IMPORT_BYTES + 1) }),
				body: null
			},
			params: {},
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: { localControlPlane: store }
			}
		} as never;
		const response = await importProject(event);
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large'
		});
	});

	it('returns a classified 413 when the agent chat body is oversized', async () => {
		const request = {
			headers: new Headers({ 'content-length': String(MAX_LOCAL_JSON_BYTES + 1) }),
			body: null
		};
		const event = {
			url: new URL('http://127.0.0.1:5176/api/agent/chat'),
			request,
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: { localControlPlane: {} }
			}
		} as never;
		const response = await postChat(event);
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large',
			error_class: 'request_body_too_large'
		});
	});
});

function referenceEvent(request: unknown) {
	return {
		url: new URL('http://127.0.0.1:5176/api/projects/proj-1/references'),
		params: { projectId: 'proj-1' },
		request,
		platform: { env: {} },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: {}
		}
	} as never;
}

describe('reference upload body limits', () => {
	it('refuses an oversized declared multipart body before parsing it', async () => {
		let parsed = false;
		const request = {
			headers: new Headers({
				'content-length': String(MAX_REFERENCE_IMAGE_BYTES + 100_001)
			}),
			async formData() {
				parsed = true;
				return new FormData();
			}
		};
		const response = await uploadReference(referenceEvent(request));
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_size_invalid'
		});
		expect(parsed).toBe(false);
	});

	it('refuses a chunked upload with no declared length', async () => {
		const request = {
			headers: new Headers(),
			async formData() {
				return new FormData();
			}
		};
		const response = await uploadReference(referenceEvent(request));
		expect(response.status).toBe(411);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_length_required'
		});
	});

	it('checks file.size before materializing the file bytes', async () => {
		const oversized = new File([new Uint8Array(MAX_REFERENCE_IMAGE_BYTES + 1)], 'big.png', {
			type: 'image/png'
		});
		const form = new FormData();
		form.append('file', oversized);
		const request = {
			headers: new Headers({
				'content-length': String(MAX_REFERENCE_IMAGE_BYTES + 90_000)
			}),
			async formData() {
				return form;
			}
		};
		const response = await uploadReference(referenceEvent(request));
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'reference_image_size_invalid'
		});
	});
});

function declaredTooLargeRequest(cap: number): Request {
	return {
		headers: new Headers({ 'content-length': String(cap + 1) }),
		body: null
	} as unknown as Request;
}

function chunkedTooLargeRequest(cap: number): Request {
	const chunk = new Uint8Array(Math.floor(cap / 2) + 1);
	return {
		headers: new Headers(),
		body: { getReader: () => readerFrom([chunk, chunk]) }
	} as unknown as Request;
}

function localRouteEvent(
	path: string,
	request: Request,
	store: ReturnType<typeof createLocalSqliteControlPlaneStore>,
	params: Record<string, string> = {},
	platformServices?: Record<string, unknown>
) {
	return {
		url: new URL(path, 'http://127.0.0.1:5176'),
		params,
		request,
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: platformServices ?? { localControlPlane: store }
		}
	} as never;
}

function jsonRequest(path: string, payload: unknown): Request {
	return new Request(`http://127.0.0.1:5176${path}`, {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(payload)
	});
}

describe('outbox body limits', () => {
	it('refuses oversized declared and chunked bodies before parsing', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const declared = await postOutbox(
			localRouteEvent(
				'/api/local/outbox',
				declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large'
		});
		const chunked = await postOutbox(
			localRouteEvent(
				'/api/local/outbox',
				chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large'
		});
	});

	it('accepts a normal outbox envelope', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const response = await postOutbox(
			localRouteEvent(
				'/api/local/outbox',
				jsonRequest('/api/local/outbox', {
					kind: 'generation',
					aggregateType: 'project',
					aggregateId: 'agg-normal',
					idempotencyKey: 'idem-normal',
					payload: { hello: 'world' }
				}),
				store
			)
		);
		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({ ok: true });
	});
});

describe('outbox transition and claim body limits', () => {
	it('refuses oversized declared and chunked transition bodies', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const entry = store.enqueueOutbox({
			kind: 'generation',
			aggregateType: 'project',
			aggregateId: 'agg-transition',
			idempotencyKey: 'idem-transition',
			payload: {}
		});
		const path = `/api/local/outbox/${entry.id}`;
		const declared = await patchOutbox(
			localRouteEvent(path, declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES), store, {
				id: entry.id
			})
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({ error: 'request_body_too_large' });
		const chunked = await patchOutbox(
			localRouteEvent(path, chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES), store, {
				id: entry.id
			})
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({ error: 'request_body_too_large' });
	});

	it('accepts a normal outbox transition', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const entry = store.enqueueOutbox({
			kind: 'generation',
			aggregateType: 'project',
			aggregateId: 'agg-ack',
			idempotencyKey: 'idem-ack',
			payload: {}
		});
		const response = await patchOutbox(
			localRouteEvent(
				`/api/local/outbox/${entry.id}`,
				jsonRequest(`/api/local/outbox/${entry.id}`, {
					action: 'fail',
					reason: 'normal body'
				}),
				store,
				{ id: entry.id }
			)
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ ok: true });
	});

	it('refuses oversized declared and chunked claim bodies', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const declared = await claimOutbox(
			localRouteEvent(
				'/api/local/outbox/claim',
				declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({ error: 'request_body_too_large' });
		const chunked = await claimOutbox(
			localRouteEvent(
				'/api/local/outbox/claim',
				chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({ error: 'request_body_too_large' });
	});

	it('accepts a normal claim body', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const response = await claimOutbox(
			localRouteEvent(
				'/api/local/outbox/claim',
				jsonRequest('/api/local/outbox/claim', { aggregateId: 'agg-claim' }),
				store
			)
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({ ok: true, entry: null });
	});
});

describe('recovery body limits', () => {
	it('refuses oversized declared and chunked bodies before parsing', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const declared = await postRecovery(
			localRouteEvent(
				'/api/local/recovery',
				declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({ error: 'request_body_too_large' });
		const chunked = await postRecovery(
			localRouteEvent(
				'/api/local/recovery',
				chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({ error: 'request_body_too_large' });
	});

	it('still recovers with an empty or normal aggregate body', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const empty = await postRecovery(
			localRouteEvent('/api/local/recovery', new Request('http://127.0.0.1:5176/api/local/recovery', { method: 'POST' }), store)
		);
		expect(empty.status).toBe(200);
		expect(await empty.json()).toMatchObject({ ok: true });
		const normal = await postRecovery(
			localRouteEvent(
				'/api/local/recovery',
				jsonRequest('/api/local/recovery', { aggregateId: 'agg-recover' }),
				store
			)
		);
		expect(normal.status).toBe(200);
		expect(await normal.json()).toMatchObject({ ok: true });
	});
});

describe('generation revision body limits', () => {
	function seedParent(store: ReturnType<typeof createLocalSqliteControlPlaneStore>) {
		store.createFixtureGenerationJob({
			id: 'parent-job',
			projectId: 'project-1',
			briefRevision: 1,
			prompt: 'A rights-cleared candidate for revision limits.',
			resolution: '1080p',
			aspectRatio: '16:9',
			durationSeconds: 8,
			specDigest: 'a'.repeat(64),
			submittedBy: 'local-sidecar-operator',
			authorityDecisionId: 'local:allow'
		});
	}

	it('refuses oversized declared and chunked bodies before parsing', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		seedParent(store);
		const path = '/api/local/generations/parent-job/revisions';
		const declared = await postRevisions(
			localRouteEvent(path, declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES), store, {
				id: 'parent-job'
			})
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({ error: 'request_body_too_large' });
		const chunked = await postRevisions(
			localRouteEvent(path, chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES), store, {
				id: 'parent-job'
			})
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({ error: 'request_body_too_large' });
	});

	it('parses a normal body past the cap check', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		seedParent(store);
		const path = '/api/local/generations/parent-job/revisions';
		const response = await postRevisions(
			localRouteEvent(path, jsonRequest(path, {}), store, { id: 'parent-job' })
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: 'fixture_revision_request_invalid' });
	});
});

describe('intake batch body limits', () => {
	function allowDecision() {
		return {
			schemaVersion: 'authority-decision/1',
			decisionId: 'decision-body-limit',
			grantId: 'grant-body-limit',
			active: true,
			outcome: 'allow',
			evaluatedAt: new Date().toISOString(),
			policy: { id: 'local-body-limit', version: '1', digest: 'body-limit-policy' },
			reasonCodes: ['explicit_fixture_batch_approval'],
			obligations: ['openWorld', 'egress'].map((riskClass) => ({
				type: 'nexartis.action',
				actions: ['media-studio.generate'],
				riskClass
			})),
			effectiveChain: ['grant-body-limit']
		};
	}

	function batchPayload() {
		return {
			batchId: 'batch-body-limit',
			items: [
				{
					submission: {
						mode: 'fixture',
						projectId: 'project-body-limit',
						briefRevision: 1,
						prompt: 'A rights-cleared channel ident for the body limit route.',
						output: { resolution: '1080p', aspectRatio: '16:9', durationSeconds: 15 },
						finishing: createDefaultFinishingProfile(),
						referencesRightsComplete: true,
						spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
					},
					provenance: {
						sourceSystem: 'showrunner',
						externalId: 'external-body-limit',
						idempotencyKey: 'idem-body-limit',
						sourceUpdatedAt: '2026-09-08T07:00:00.000Z'
					}
				}
			]
		};
	}

	function batchEvent(
		request: Request,
		store: ReturnType<typeof createLocalSqliteControlPlaneStore>
	) {
		return localRouteEvent('/api/local/intake/batch', request, store, {}, {
			localControlPlane: store,
			authority: { async resolveDecision() { return allowDecision(); } }
		});
	}

	it('refuses oversized declared and chunked bodies before parsing', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const declared = await postBatch(
			batchEvent(declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES), store)
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({ error: 'request_body_too_large' });
		const chunked = await postBatch(
			batchEvent(chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES), store)
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({ error: 'request_body_too_large' });
	});

	it('still admits a normal batch body', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const response = await postBatch(
			batchEvent(jsonRequest('/api/local/intake/batch', batchPayload()), store)
		);
		expect(response.status).toBe(201);
		expect(await response.json()).toMatchObject({ ok: true });
	});
});

describe('intake source body limits', () => {
	it('refuses oversized declared and chunked bodies before parsing', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const declared = await postSource(
			localRouteEvent(
				'/api/local/intake/source',
				declaredTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({ error: 'request_body_too_large' });
		const chunked = await postSource(
			localRouteEvent(
				'/api/local/intake/source',
				chunkedTooLargeRequest(MAX_LOCAL_JSON_BYTES),
				store
			)
		);
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({ error: 'request_body_too_large' });
	});

	it('parses a normal body past the cap check', async () => {
		const store = createLocalSqliteControlPlaneStore({ path: ':memory:' });
		stores.push(store);
		const response = await postSource(
			localRouteEvent(
				'/api/local/intake/source',
				jsonRequest('/api/local/intake/source', {}),
				store
			)
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ error: 'source_media_request_invalid' });
	});
});

describe('project create body limits', () => {
	function projectEvent(request: Request) {
		return {
			url: new URL('http://127.0.0.1:5176/api/projects'),
			params: {},
			request,
			platform: { env: {} },
			locals: {
				user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
				tenantRef: 'local-musicvideoshow',
				platformServices: {}
			}
		} as never;
	}

	it('refuses oversized declared and chunked bodies before parsing', async () => {
		const declared = await postProjects(projectEvent(declaredTooLargeRequest(16_384)));
		expect(declared.status).toBe(413);
		expect(await declared.json()).toMatchObject({
			ok: false,
			error: 'studio_project_invalid'
		});
		const chunked = await postProjects(projectEvent(chunkedTooLargeRequest(16_384)));
		expect(chunked.status).toBe(413);
		expect(await chunked.json()).toMatchObject({
			ok: false,
			error: 'studio_project_invalid'
		});
	});

	it('still creates a local project from a normal body', async () => {
		const response = await postProjects(
			projectEvent(jsonRequest('/api/projects', { projectId: 'project-normal' }))
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			ok: true,
			projectId: 'project-normal',
			localOnly: true
		});
	});
});
