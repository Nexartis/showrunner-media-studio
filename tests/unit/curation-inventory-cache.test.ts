// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	scanCurationInventory,
	type CurationInventoryCache,
	type CurationInventoryCacheEntry
} from '../../src/lib/curation/inventory.ts';

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'curation-cache-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe('curation inventory cache', () => {
	it('reuses probe+hash on unchanged files and re-probes when mtime changes', async () => {
		const file = join(root, 'clip.mp4');
		writeFileSync(file, 'x'.repeat(256));

		let probeCalls = 0;
		let hashCalls = 0;
		const probe = async () => {
			probeCalls += 1;
			return { durationSeconds: 60, width: 1920, height: 1080, fps: 30, title: 'Clip' };
		};
		const hash = async () => {
			hashCalls += 1;
			return 'a'.repeat(64);
		};
		let stored: Record<string, CurationInventoryCacheEntry> = {};
		const cache: CurationInventoryCache = {
			load: async () => stored,
			save: async (entries) => {
				stored = entries;
			}
		};

		const first = await scanCurationInventory({ roots: [root], probe, hash, cache });
		expect(first.items).toHaveLength(1);
		expect(first.items[0].sha256).toBe('a'.repeat(64));
		expect(probeCalls).toBe(1);
		expect(hashCalls).toBe(1);
		expect(Object.keys(stored)).toHaveLength(1);

		const second = await scanCurationInventory({ roots: [root], probe, hash, cache });
		expect(second.items).toHaveLength(1);
		expect(second.items[0].sha256).toBe('a'.repeat(64));
		expect(probeCalls).toBe(1);
		expect(hashCalls).toBe(1);

		const future = new Date(Date.now() + 5000);
		utimesSync(file, future, future);
		const third = await scanCurationInventory({ roots: [root], probe, hash, cache });
		expect(third.items).toHaveLength(1);
		expect(probeCalls).toBe(2);
		expect(hashCalls).toBe(2);
	});

	it('prunes entries for files that disappeared', async () => {
		const file = join(root, 'gone.mp4');
		writeFileSync(file, 'y'.repeat(128));
		const probe = async () => ({ durationSeconds: 30, width: 1280, height: 720, fps: 30 });
		const hash = async () => 'b'.repeat(64);
		let stored: Record<string, CurationInventoryCacheEntry> = {};
		const cache: CurationInventoryCache = {
			load: async () => stored,
			save: async (entries) => {
				stored = entries;
			}
		};

		await scanCurationInventory({ roots: [root], probe, hash, cache });
		expect(Object.keys(stored)).toHaveLength(1);

		rmSync(file);
		await scanCurationInventory({ roots: [root], probe, hash, cache });
		expect(Object.keys(stored)).toHaveLength(0);
	});
});
