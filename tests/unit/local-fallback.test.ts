// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import {
	HostSqliteStudioStore,
	LocalPersistenceUnavailableError,
	ResilientStudioStore,
	createFixtureDraft,
	hasDurableOutboxClaim,
	type StudioStorePort
} from '$lib/local';

function unavailableBrowser(): StudioStorePort {
	return {
		open: async () => {
			throw new Error('indexeddb_blocked');
		},
		close: () => undefined
	} as unknown as StudioStorePort;
}

function hostHarness() {
	let draft = createFixtureDraft();
	let revision = 0;
	type HostEntry = {
		id: string;
		kind: string;
		aggregateId: string;
		idempotencyKey: string;
		payload: unknown;
		status: 'pending' | 'in_flight' | 'submission_unknown' | 'acknowledged' | 'failed';
		attempts: number;
		createdAt: string;
		updatedAt: string;
		effectStartedAt?: string;
		acknowledgedAt?: string;
		providerJobId?: string;
		failureReason?: string;
	};
	const outbox = new Map<string, HostEntry>();
	const keyIndex = new Map<string, string>();
	const requests: Array<{ path: string; method: string; body?: Record<string, unknown> }> = [];
	const fetcher = vi.fn(async (input: RequestInfo | URL, init: RequestInit = {}) => {
		const path = String(input);
		const method = init.method ?? 'GET';
		const body =
			typeof init.body === 'string'
				? (JSON.parse(init.body) as Record<string, unknown>)
				: undefined;
		requests.push({ path, method, ...(body ? { body } : {}) });

		if (path.startsWith('/api/local/drafts') && method === 'PUT') {
			revision += 1;
			draft = body!.spec as typeof draft;
			return Response.json(
				{
					ok: true,
					project: {
						id: draft.id,
						name: draft.projectName,
						createdAt: '2026-08-31T12:00:00.000Z',
						updatedAt: '2026-08-31T12:00:01.000Z'
					},
					spec: {
						revision,
						spec: draft,
						createdAt: '2026-08-31T12:00:01.000Z'
					}
				},
				{ status: 201 }
			);
		}
		if (path.startsWith('/api/local/drafts')) {
			return Response.json({
				ok: true,
				project: {
					id: draft.id,
					name: draft.projectName,
					createdAt: '2026-08-31T12:00:00.000Z',
					updatedAt: '2026-08-31T12:00:01.000Z'
				},
				spec: { revision, spec: draft, createdAt: '2026-08-31T12:00:01.000Z' }
			});
		}
		if (path === '/api/local/recovery') {
			for (const entry of outbox.values()) {
				if (entry.status !== 'in_flight') continue;
				entry.status = 'submission_unknown';
				entry.failureReason = 'host_restart_interrupted_effect';
				entry.updatedAt = '2026-08-31T12:00:04.000Z';
			}
			const scoped = [...outbox.values()].filter(
				(entry) => !body?.aggregateId || entry.aggregateId === body.aggregateId
			);
			return Response.json({
				ok: true,
				recoveredJobIds: ['job-recovered-1'],
				recoveredOutboxEntryIds: scoped
					.filter((entry) => entry.status === 'submission_unknown')
					.map((entry) => entry.id),
				summary: {
					pending: scoped.filter((entry) => entry.status === 'pending').length,
					submissionUnknown: scoped.filter((entry) => entry.status === 'submission_unknown').length,
					acknowledged: scoped.filter((entry) => entry.status === 'acknowledged').length,
					failed: scoped.filter((entry) => entry.status === 'failed').length
				},
				policy: 'never_reissue_unconfirmed_paid_submission'
			});
		}
		if (path === '/api/local/outbox' && method === 'POST') {
			const indexKey = `${body!.aggregateId as string}:${body!.idempotencyKey as string}`;
			const existingId = keyIndex.get(indexKey);
			if (existingId) return Response.json({ ok: true, entry: outbox.get(existingId) });
			const entry: HostEntry = {
				id: `host-entry-${outbox.size + 1}`,
				kind: body!.kind as string,
				aggregateId: body!.aggregateId as string,
				idempotencyKey: body!.idempotencyKey as string,
				payload: body!.payload,
				status: 'pending',
				attempts: 0,
				createdAt: '2026-08-31T12:00:02.000Z',
				updatedAt: '2026-08-31T12:00:02.000Z'
			};
			outbox.set(entry.id, entry);
			keyIndex.set(indexKey, entry.id);
			return Response.json({ ok: true, entry }, { status: 201 });
		}
		if (path === '/api/local/outbox/claim' && method === 'POST') {
			const entry = [...outbox.values()].find(
				(candidate) => candidate.aggregateId === body!.aggregateId && candidate.status === 'pending'
			);
			if (entry) {
				entry.status = 'in_flight';
				entry.attempts += 1;
				entry.effectStartedAt = '2026-08-31T12:00:03.000Z';
				entry.updatedAt = entry.effectStartedAt;
			}
			return Response.json({ ok: true, entry: entry ?? null });
		}
		if (path.startsWith('/api/local/outbox/') && method === 'PATCH') {
			const id = path.slice('/api/local/outbox/'.length);
			const entry = outbox.get(id);
			if (!entry) return Response.json({ ok: false, error_class: 'not_found' }, { status: 404 });
			if (body!.action === 'acknowledge') {
				entry.status = 'acknowledged';
				entry.acknowledgedAt = '2026-08-31T12:00:04.000Z';
				entry.providerJobId = body!.providerJobId as string | undefined;
			} else if (body!.action === 'submission_unknown') {
				entry.status = 'submission_unknown';
				entry.failureReason = body!.reason as string;
			} else {
				entry.status = 'failed';
				entry.failureReason = body!.reason as string;
			}
			entry.updatedAt = '2026-08-31T12:00:04.000Z';
			return Response.json({ ok: true, entry });
		}
		if (path.startsWith('/api/local/outbox')) {
			const aggregateId = new URL(path, 'http://local').searchParams.get('aggregateId');
			const entries = [...outbox.values()].filter(
				(entry) => !aggregateId || entry.aggregateId === aggregateId
			);
			return Response.json({ ok: true, entries });
		}
		return Response.json({ ok: false, error_class: 'not_found' }, { status: 404 });
	});
	return { fetcher, requests, outbox };
}

describe('ResilientStudioStore', () => {
	it('uses the authenticated host SQLite APIs when browser storage is unavailable', async () => {
		const host = hostHarness();
		const store = new ResilientStudioStore({
			browserFactory: () => {
				throw new Error('indexeddb_constructor_blocked');
			},
			hostFactory: () => new HostSqliteStudioStore(host.fetcher)
		});
		await store.open();
		const fixture = createFixtureDraft();
		const saved = await store.saveDraft(fixture, 0);
		const loaded = await store.loadDraft(fixture.id);
		await store.enqueue({
			idempotencyKey: 'fixture-submit:r1',
			projectId: fixture.id,
			kind: 'generation.submit',
			payload: { fixture: true }
		});
		await store.claimNext(fixture.id);
		const recovery = await store.recoverInterrupted(fixture.id);

		expect(store.mode).toBe('host-sqlite');
		expect(store.label).toBe('Host SQLite');
		expect(saved.revision).toBe(1);
		expect(loaded?.prompt).toBe(fixture.prompt);
		expect(recovery.submissionUnknown).toBe(1);
		expect(
			host.requests.find(
				(request) => request.path === '/api/local/outbox' && request.method === 'POST'
			)?.body?.kind
		).toBe('fixture.generation.request');
		expect(host.requests.some((request) => request.body?.kind === 'provider.submit')).toBe(false);
	});

	it('restores an acknowledged host outbox after restart without a duplicate submission', async () => {
		const host = hostHarness();
		const fixture = createFixtureDraft();
		const input = {
			idempotencyKey: 'generation:channel-bumper-001:r1:standard',
			projectId: fixture.id,
			kind: 'generation.submit' as const,
			payload: { fixture: true, revision: 1 }
		};
		let generationSubmissions = 0;

		const first = new HostSqliteStudioStore(host.fetcher);
		await first.open();
		const initial = await first.enqueue(input);
		const initialClaim = await first.claimNext(fixture.id);
		if (hasDurableOutboxClaim(initial, initialClaim)) generationSubmissions += 1;
		await first.acknowledge(initial.id, 'fixture-job-1');
		first.close();

		const restarted = new HostSqliteStudioStore(host.fetcher);
		await restarted.open();
		const restored = await restarted.enqueue(input);
		const duplicateClaim = await restarted.claimNext(fixture.id);
		if (hasDurableOutboxClaim(restored, duplicateClaim)) generationSubmissions += 1;

		expect(restored).toMatchObject({
			id: initial.id,
			state: 'acknowledged',
			providerJobId: 'fixture-job-1'
		});
		expect(duplicateClaim).toBeUndefined();
		expect(generationSubmissions).toBe(1);
		expect(host.outbox).toHaveLength(1);
	});

	it('fails closed when browser storage and host SQLite are both unavailable', async () => {
		const store = new ResilientStudioStore({
			browserFactory: unavailableBrowser,
			hostFactory: () =>
				new HostSqliteStudioStore(async () => {
					throw new Error('host_unreachable');
				})
		});

		await expect(store.open()).rejects.toBeInstanceOf(LocalPersistenceUnavailableError);
		expect(store.mode).toBe('unavailable');
		expect(() => store.loadDraft('channel-bumper-001')).toThrow(/not opened/);
	});

	it('prefers the browser vault and does not touch the host when IndexedDB opens', async () => {
		const fixture = createFixtureDraft();
		const browser = {
			open: vi.fn(async () => undefined),
			close: vi.fn(),
			loadDraft: vi.fn(async () => fixture)
		} as unknown as StudioStorePort;
		const hostFactory = vi.fn(() => new HostSqliteStudioStore());
		const store = new ResilientStudioStore({ browserFactory: () => browser, hostFactory });

		await store.open();
		expect(await store.loadDraft(fixture.id)).toBe(fixture);
		expect(store.mode).toBe('browser-indexeddb');
		expect(hostFactory).not.toHaveBeenCalled();
	});

	it('opens host SQLite even when failed browser-store cleanup also throws', async () => {
		const host = hostHarness();
		const store = new ResilientStudioStore({
			browserFactory: () =>
				({
					open: async () => {
						throw new Error('indexeddb_open_blocked');
					},
					close: () => {
						throw new Error('indexeddb_close_blocked');
					}
				}) as unknown as StudioStorePort,
			hostFactory: () => new HostSqliteStudioStore(host.fetcher)
		});

		await store.open();
		expect(store.mode).toBe('host-sqlite');
		expect(host.requests[0]).toMatchObject({ path: '/api/local/outbox?limit=1', method: 'GET' });
	});

	it('can fail over to host SQLite when a browser journal operation fails after open', async () => {
		const host = hostHarness();
		const browser = {
			open: vi.fn(async () => undefined),
			close: vi.fn(),
			recoverInterrupted: vi.fn(async () => {
				throw new Error('indexeddb_transaction_failed');
			})
		} as unknown as StudioStorePort;
		const store = new ResilientStudioStore({
			browserFactory: () => browser,
			hostFactory: () => new HostSqliteStudioStore(host.fetcher)
		});

		await store.open();
		await expect(store.recoverInterrupted()).rejects.toThrow('indexeddb_transaction_failed');
		await store.openHostFallback(new Error('indexeddb_transaction_failed'));

		expect(store.mode).toBe('host-sqlite');
		expect(browser.close).toHaveBeenCalledOnce();
		expect(await store.recoverInterrupted()).toEqual({
			pending: 0,
			submissionUnknown: 0,
			acknowledged: 0,
			failed: 0
		});
	});
});
