// SPDX-License-Identifier: MIT
import 'fake-indexeddb/auto';

import { readFileSync } from 'node:fs';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { hasDurableOutboxClaim, StudioLocalStore } from '$lib/local';

const stores: StudioLocalStore[] = [];

function createStore(suffix: string): StudioLocalStore {
	let sequence = 0;
	const store = new StudioLocalStore(`media-studio-test-${suffix}-${Date.now()}`, {
		now: () => new Date(`2026-09-06T12:00:0${sequence++}.000Z`),
		createId: () => `entry-${suffix}-${sequence}`
	});
	stores.push(store);
	return store;
}

afterEach(async () => {
	await Promise.all(stores.splice(0).map((store) => store.delete()));
});

const REVIEW_INPUT = {
	idempotencyKey: 'review:job-canary-001:approve',
	projectId: 'project-1',
	kind: 'candidate.approve',
	payload: { jobId: 'job-canary-001', outputSha256: 'a'.repeat(64) }
} as const;

async function runSuccessfulReview(store: StudioLocalStore): Promise<void> {
	const enqueued = await store.enqueue(REVIEW_INPUT);
	const claimed = await store.claimNext(REVIEW_INPUT.projectId);
	expect(hasDurableOutboxClaim(enqueued, claimed)).toBe(true);
	await store.acknowledge(enqueued.id, 'job-canary-001');
}

describe('FF-9 T2 — claimNext result is consumed behind the durable-claim guard', () => {
	it('refuses a duplicate review submission at the guard and never marks the succeeded entry failed', async () => {
		const store = createStore('guard');
		await runSuccessfulReview(store);

		const duplicate = await store.enqueue(REVIEW_INPUT);
		const duplicateClaim = await store.claimNext(REVIEW_INPUT.projectId);

		expect(duplicate.state).toBe('acknowledged');
		expect(duplicateClaim).toBeUndefined();
		expect(hasDurableOutboxClaim(duplicate, duplicateClaim)).toBe(false);

		const effectFetch = vi.fn();
		if (hasDurableOutboxClaim(duplicate, duplicateClaim)) {
			await effectFetch('/api/approvals');
			await store.acknowledge(duplicate.id);
		} else {
			await store.recoverInterrupted(REVIEW_INPUT.projectId);
		}

		expect(effectFetch).not.toHaveBeenCalled();
		const entries = await store.listOutbox(REVIEW_INPUT.projectId);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.state).toBe('acknowledged');
		expect(entries[0]?.failureReason).toBeUndefined();
	});

	it('proves the guard is load-bearing: an unconsumed claim lets a failed duplicate fetch mark the succeeded entry failed', async () => {
		const store = createStore('discard');
		await runSuccessfulReview(store);

		const duplicate = await store.enqueue(REVIEW_INPUT);
		await store.claimNext(REVIEW_INPUT.projectId);

		const duplicateFetch = vi.fn(async (...requestArgs: [string]) => {
			void requestArgs;
			return new Response(null, { status: 409 });
		});
		const response = await duplicateFetch('/api/approvals');
		if (!response.ok) {
			await store.markFailed(duplicate.id, 'duplicate submission refused');
		}

		const entries = await store.listOutbox(REVIEW_INPUT.projectId);
		expect(entries).toHaveLength(1);
		expect(entries[0]?.state).toBe('failed');
		expect(entries[0]?.failureReason).toBe('duplicate submission refused');
	});

	it('detects a FIFO misclaim: an older pending entry claimed instead of the enqueued one fails the guard', async () => {
		const store = createStore('misclaim');
		const older = await store.enqueue({
			idempotencyKey: 'generation:fixture:project-1:r1:0',
			projectId: REVIEW_INPUT.projectId,
			kind: 'generation.submit',
			payload: { revision: 1, mode: 'fixture' }
		});

		const enqueued = await store.enqueue(REVIEW_INPUT);
		const claimed = await store.claimNext(REVIEW_INPUT.projectId);

		expect(claimed?.id).toBe(older.id);
		expect(hasDurableOutboxClaim(enqueued, claimed)).toBe(false);
	});
});

describe('FF-9 T2 — StudioWorkspace source contract', () => {
	const source = readFileSync('src/lib/components/studio/StudioWorkspace.svelte', 'utf8');

	it('captures every store.claimNext result and gates it on hasDurableOutboxClaim', () => {
		const callSites = source.match(/await store\.claimNext\(/gu) ?? [];
		const captured = source.match(/const claimed = await store\.claimNext\(/gu) ?? [];
		const guarded = source.match(/hasDurableOutboxClaim\(outbox, claimed\)/gu) ?? [];

		expect(callSites.length).toBe(3);
		expect(captured.length).toBe(callSites.length);
		expect(guarded.length).toBe(callSites.length);
		expect(source).not.toMatch(/^[ \t]*await store\.claimNext\(/mu);
	});

	it.each(['submitGeneration', 'decideCandidate', 'handoffToRic'])(
		'%s guards on the durable claim before any effect fetch and recovers instead of failing',
		(name) => {
			const body = functionBody(source, name);
			const guardIndex = body.indexOf('if (!hasDurableOutboxClaim(outbox, claimed))');
			const fetchIndex = body.indexOf('await fetch(');

			expect(guardIndex).toBeGreaterThan(-1);
			expect(fetchIndex).toBeGreaterThan(-1);
			expect(guardIndex).toBeLessThan(fetchIndex);

			const guardBlock = body.slice(guardIndex, fetchIndex);
			expect(guardBlock).toContain('store.recoverInterrupted(');
			expect(guardBlock).toContain('return;');
			expect(guardBlock).not.toContain('markFailed');
		}
	);
});

function functionBody(sourceText: string, name: string): string {
	const start = sourceText.indexOf(`async function ${name}(`);
	if (start < 0) throw new Error(`Missing function ${name}`);
	const open = sourceText.indexOf('{', start);
	let depth = 0;
	for (let index = open; index < sourceText.length; index += 1) {
		if (sourceText[index] === '{') depth += 1;
		else if (sourceText[index] === '}') {
			depth -= 1;
			if (depth === 0) return sourceText.slice(open, index + 1);
		}
	}
	throw new Error(`Unbalanced body for ${name}`);
}
