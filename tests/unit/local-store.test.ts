// SPDX-License-Identifier: MIT
import 'fake-indexeddb/auto';

import { afterEach, describe, expect, it } from 'vitest';

import { DraftConflictError, StudioLocalStore, createFixtureDraft, draftIsReady } from '$lib/local';

const stores: StudioLocalStore[] = [];

function createStore(suffix: string): StudioLocalStore {
	let sequence = 0;
	const store = new StudioLocalStore(`media-studio-test-${suffix}-${Date.now()}`, {
		now: () => new Date(`2026-08-31T12:00:0${sequence++}.000Z`),
		createId: () => `entry-${sequence}`
	});
	stores.push(store);
	return store;
}

afterEach(async () => {
	await Promise.all(stores.splice(0).map((store) => store.delete()));
});

describe('StudioLocalStore drafts', () => {
	it('persists revisioned drafts and refuses stale overwrites', async () => {
		const store = createStore('draft');
		const fixture = createFixtureDraft();

		const first = await store.saveDraft(fixture, 0);
		const second = await store.saveDraft({ ...first, prompt: `${first.prompt} More contrast.` }, 1);

		expect(first.revision).toBe(1);
		expect(second.revision).toBe(2);
		expect((await store.loadDraft(fixture.id))?.prompt).toContain('More contrast.');
		await expect(store.saveDraft({ ...second, brief: 'stale change' }, 1)).rejects.toEqual(
			expect.objectContaining({
				name: 'DraftConflictError',
				expectedRevision: 1,
				actualRevision: 2
			} satisfies Partial<DraftConflictError>)
		);
	});

	it('requires useful creative direction and complete reference rights', () => {
		const fixture = createFixtureDraft();
		const pending = {
			...fixture,
			references: fixture.references.map((reference, index) =>
				index === 0
					? {
							...reference,
							rights: { ...reference.rights, providerDisclosureAllowed: false }
						}
					: reference
			)
		};

		expect(draftIsReady(fixture)).toBe(true);
		expect(draftIsReady(pending)).toBe(false);
	});
});

describe('StudioLocalStore outbox', () => {
	it('deduplicates effects and acknowledges the claimed record', async () => {
		const store = createStore('outbox');
		const input = {
			idempotencyKey: 'generation:channel-bumper-001:r1',
			projectId: 'channel-bumper-001',
			kind: 'generation.submit' as const,
			payload: { resolution: '1080p', durationSeconds: 8 }
		};

		const first = await store.enqueue(input);
		const duplicate = await store.enqueue(input);
		const claimed = await store.claimNext(input.projectId);
		const acknowledged = await store.acknowledge(claimed!.id, 'fixture-job-001');

		expect(duplicate.id).toBe(first.id);
		expect(claimed).toEqual(expect.objectContaining({ state: 'in_flight', attempts: 1 }));
		expect(acknowledged).toEqual(
			expect.objectContaining({
				state: 'acknowledged',
				providerJobId: 'fixture-job-001'
			})
		);
		expect(await store.listOutbox(input.projectId)).toHaveLength(1);
	});
});
