// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { prepareDeliveryPackage } from '../../scripts/dj-sets-delivery-package.mjs';

// Force the copy fallback and simulate a filesystem with coarse or cached timestamps.
// All bytes, digest checks, writes and renames use an isolated real directory.
const probe = vi.hoisted(() => ({
	observe: undefined as ((path: string, info: Stats) => Promise<void>) | undefined
}));
vi.mock('node:fs/promises', async (load) => {
	const fs = await load<typeof import('node:fs/promises')>();
	return {
		...fs,
		link: async () => {
			throw Object.assign(new Error('Copy required'), { code: 'EXDEV' });
		},
		stat: async (path: string) => {
			const info = await fs.stat(path);
			await probe.observe?.(path, info);
			return info;
		}
	};
});

describe('delivery copies on shared storage', () => {
	it.each([
		{ target: 'stage', change: 'ctime drift', accept: true },
		{ target: 'stage', change: 'mtime drift', accept: true },
		{ target: 'source', change: 'ctime drift', accept: true },
		{ target: 'stage', change: 'changed bytes', accept: false },
		{ target: 'source', change: 'changed bytes', accept: false },
		{ target: 'stage', change: 'unstable recheck', accept: false }
	])('$target with $change', async ({ target, change, accept }) => {
		const out = await mkdtemp(join(tmpdir(), 'studio-delivery-'));
		try {
			const path = join(out, 'source.bin');
			const bytes = Buffer.from('fixture-001');
			await writeFile(path, bytes);
			const initial = await stat(path);
			let reads = 0;
			let mtimeMs = 0;
			let ctimeMs = 0;
			probe.observe = async (file, info) => {
				if (
					target === 'source' ? file !== path : !file.includes('.stage-') || !file.endsWith('.mp4')
				)
					return;
				if (++reads === 1) {
					mtimeMs = info.mtimeMs;
					ctimeMs = info.ctimeMs;
					return;
				}
				if (change === 'changed bytes' && reads === 2) await writeFile(file, 'fixture-002');
				info.mtimeMs = mtimeMs + (change === 'mtime drift' ? 1 : 0);
				info.ctimeMs = ctimeMs + (change === 'unstable recheck' ? reads : 1);
			};

			const delivery = prepareDeliveryPackage({
				out,
				compId: 'test',
				revision: 1,
				correctionsRevision: 0,
				plan: { title: 'Fixture', segments: [], fps: 24, targetFrames: 0, digest: 'test' },
				catalog: { items: [] },
				corrections: {},
				master: {
					path,
					dev: initial.dev,
					ino: initial.ino,
					mtimeMs: initial.mtimeMs,
					bytes: bytes.length,
					sha256: createHash('sha256').update(bytes).digest('hex')
				}
			});
			if (accept) {
				const { masterPath } = await delivery;
				expect(await readFile(masterPath)).toEqual(bytes);
				expect(reads).toBe(3);
			} else {
				await expect(delivery).rejects.toMatchObject({ code: 'delivery_master_changed' });
				expect(await readdir(join(out, 'delivery-versions', 'test'))).toEqual([]);
			}
		} finally {
			probe.observe = undefined;
			await rm(out, { recursive: true, force: true });
		}
	});
});
