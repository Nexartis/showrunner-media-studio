// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	createCurationSequenceStore,
	resolveCurationStoreRoot,
	type CurationSequenceFileSystem
} from '../../src/lib/curation/sequence-store.ts';

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'curation-sequences-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function fixedClock() {
	let tick = 0;
	return () => new Date(Date.UTC(2026, 1, 1, 0, 0, tick++));
}

describe('curation sequence store', () => {
	it('round-trips a sequence and advances the revision', async () => {
		const store = createCurationSequenceStore({ root, now: fixedClock() });
		const first = await store.saveSequence(
			{ id: 'mix-one', name: 'Mix One', items: ['cur-a', 'cur-b'] },
			0
		);
		expect(first).toMatchObject({ schemaVersion: 1, id: 'mix-one', revision: 1 });
		expect(first.updatedAt).toBe('2026-02-01T00:00:00.000Z');

		const loaded = await store.loadSequence('mix-one');
		expect(loaded).toEqual(first);

		const second = await store.saveSequence(
			{ id: 'mix-one', name: 'Mix One (reordered)', items: ['cur-b', 'cur-a', 'cur-c'] },
			1
		);
		expect(second.revision).toBe(2);
		expect(second.items).toEqual(['cur-b', 'cur-a', 'cur-c']);
		expect((await store.loadSequence('mix-one'))?.name).toBe('Mix One (reordered)');
	});

	it('refuses a stale expected revision and preserves the stored bytes', async () => {
		const store = createCurationSequenceStore({ root, now: fixedClock() });
		await store.saveSequence({ id: 'mix-two', name: 'Mix Two', items: ['a'] }, 0);

		await expect(
			store.saveSequence({ id: 'mix-two', name: 'Stale', items: ['b'] }, 0)
		).rejects.toMatchObject({
			code: 'curation_sequence_revision_conflict',
			status: 409
		});

		const current = await store.loadSequence('mix-two');
		expect(current).toMatchObject({ revision: 1, name: 'Mix Two', items: ['a'] });
	});

	it('refuses a revision fence ahead of the current document', async () => {
		const store = createCurationSequenceStore({ root, now: fixedClock() });
		await expect(
			store.saveSequence({ id: 'mix-three', name: 'Mix Three', items: [] }, 4)
		).rejects.toMatchObject({ code: 'curation_sequence_revision_conflict' });
	});

	it('lists sequences newest first and is stable on a shared timestamp', async () => {
		const store = createCurationSequenceStore({
			root,
			now: () => new Date('2026-02-01T00:00:00.000Z')
		});
		await store.saveSequence({ id: 'mix-b', name: 'B', items: [] }, 0);
		await store.saveSequence({ id: 'mix-a', name: 'A', items: [] }, 0);
		const listed = await store.listSequences();
		expect(listed.map((sequence) => sequence.id)).toEqual(['mix-a', 'mix-b']);
	});

	it('refuses path-traversal and malformed ids', async () => {
		const store = createCurationSequenceStore({ root, now: fixedClock() });
		await expect(
			store.saveSequence({ id: '../escape', name: 'Escape', items: [] }, 0)
		).rejects.toMatchObject({ code: 'curation_sequence_id_invalid' });
		await expect(store.loadSequence('../escape')).rejects.toMatchObject({
			code: 'curation_sequence_id_invalid'
		});
	});

	it('surfaces a corrupt document instead of silently skipping it', async () => {
		const store = createCurationSequenceStore({ root, now: fixedClock() });
		mkdirSync(store.directory, { recursive: true });
		writeFileSync(join(store.directory, 'broken.json'), '{ not json');
		await expect(store.listSequences()).rejects.toMatchObject({
			code: 'curation_sequence_corrupt'
		});
	});

	it('runs against an injected filesystem seam', async () => {
		const files = new Map<string, string>();
		const memoryFs: CurationSequenceFileSystem = {
			async readFile(path) {
				const value = files.get(path);
				if (value === undefined) {
					const error = new Error('ENOENT') as NodeJS.ErrnoException;
					error.code = 'ENOENT';
					throw error;
				}
				return value;
			},
			async writeFile(path, data) {
				files.set(path, data);
			},
			async rename(from, to) {
				const value = files.get(from);
				if (value !== undefined) {
					files.delete(from);
					files.set(to, value);
				}
			},
			async mkdir() {
				// The memory map is flat; directories are implicit.
			},
			async readdir(path) {
				const prefix = path.endsWith('/') ? path : `${path}/`;
				const names = new Set<string>();
				for (const key of files.keys()) {
					if (!key.startsWith(prefix)) continue;
					const rest = key.slice(prefix.length);
					if (!rest.includes('/')) names.add(rest);
				}
				return [...names];
			}
		};
		const store = createCurationSequenceStore({
			root: '/virtual-curation',
			fs: memoryFs,
			now: fixedClock()
		});
		const saved = await store.saveSequence(
			{ id: 'memory-mix', name: 'Memory Mix', items: ['one'] },
			0
		);
		expect(saved.revision).toBe(1);
		expect(files.has(join(store.directory, 'memory-mix.json'))).toBe(true);
		expect((await store.loadSequence('memory-mix'))?.items).toEqual(['one']);
		expect((await store.listSequences()).map((sequence) => sequence.id)).toEqual(['memory-mix']);
	});

	it('resolves the store root from runtime configuration', () => {
		expect(resolveCurationStoreRoot({ MEDIA_STUDIO_CURATION_STORE_ROOT: root })).toBe(root);
		expect(() =>
			resolveCurationStoreRoot({ MEDIA_STUDIO_CURATION_STORE_ROOT: 'relative/path' })
		).toThrowError(/absolute path/u);
	});
});
