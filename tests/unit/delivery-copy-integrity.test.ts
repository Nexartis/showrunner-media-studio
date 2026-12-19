// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import type { Stats } from 'node:fs';
import { mkdtemp, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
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

// Test both on-disk formats with a real copy, independent of the live source file.
describe('reusing a delivery package across unrelated edits', () => {
	async function fixture(out: string) {
		const path = join(out, 'source.bin');
		const bytes = Buffer.from('fixture-001');
		await writeFile(path, bytes);
		const { dev, ino, mtimeMs } = await stat(path);
		const req = {
			out, compId: 'comp-01', revision: 2, correctionsRevision: 1,
			plan: { title: 'Fixture', segments: [], fps: 24, targetFrames: 0, digest: 'test' },
			catalog: { items: [] }, corrections: {},
			master: {
				path, dev, ino, mtimeMs, bytes: bytes.length,
				sha256: createHash('sha256').update(bytes).digest('hex')
			}
		};
		const current = await prepareDeliveryPackage(req);
		const collection = join(out, 'delivery-versions', req.compId);
		const dir = join(collection, current.version);
		const cues = JSON.parse(await readFile(join(dir, 'cues.json'), 'utf8'));
		return { dir, collection, cues, current, bytes, next: { ...req, revision: 3 } };
	}

	it.each(['unchanged', 'filename', 'version'])('checks current package metadata (%s)', async (change) => {
		const out = await mkdtemp(join(tmpdir(), 'delivery-current-'));
		try {
			const { dir, cues, current, next } = await fixture(out);
			if (change === 'unchanged') {
				expect(await prepareDeliveryPackage(next)).toEqual(current);
				return;
			}
			if (change === 'filename') cues.master.filename = 'different.mp4';
			if (change === 'version') cues.version = 'b'.repeat(64);
			await writeFile(join(dir, 'cues.json'), JSON.stringify(cues, null, 2) + '\n');
			await expect(prepareDeliveryPackage(next)).rejects.toMatchObject({ code: 'delivery_package_conflict' });
		} finally {
			await rm(out, { recursive: true, force: true });
		}
	});

	it.each(['unchanged', 'changed bytes', 'filename', 'version', 'directory', 'revision'])(
		'uses only a verified legacy package (%s)',
		async (change) => {
			const out = await mkdtemp(join(tmpdir(), 'delivery-legacy-'));
			try {
				const { dir, collection, cues, current, bytes, next } = await fixture(out);
				const { schema, compId, title, correctionsRevision, planDigest, fps, targetFrames,
					advisories, entries, timecodedProgramme } = cues;
				const { sha256, bytes: size } = cues.master;
				const proof = {
					schema, compId, title, editorRevision: 1, correctionsRevision, planDigest, fps,
					targetFrames, advisories, master: { sha256, bytes: size }, entries, timecodedProgramme
				};
				const version = createHash('sha256').update(JSON.stringify(proof)).digest('hex');
				const filename = change === 'filename' ? 'wrong.mp4' :
					`dj-sets-${compId}-${version.slice(0, 12)}-broadcast.mp4`;
				const record = { ...proof, version, master: { ...proof.master, filename } };
				if (change === 'revision') record.editorRevision++;
				if (change === 'version') record.version = 'f'.repeat(64);
				await writeFile(join(dir, 'cues.json'), JSON.stringify(record, null, 2) + '\n');
				await rename(current.masterPath, join(dir, filename));
				if (change === 'changed bytes') await writeFile(join(dir, filename), 'fixture-002');
				const legacyDir = join(collection, change === 'directory' ? 'backup' : version);
				await rename(dir, legacyDir);
				const result = await prepareDeliveryPackage(next);
				expect(await readFile(result.masterPath)).toEqual(bytes);
				expect(result.version).toBe(change === 'unchanged' ? version : current.version);
			} finally {
				await rm(out, { recursive: true, force: true });
			}
		}
	);
});
