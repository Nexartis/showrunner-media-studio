// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
	CURATION_ROOTS_ENV,
	CurationInventoryError,
	parseFfprobeOutput,
	resolveCurationRoots,
	scanCurationInventory,
	type CurationHasher,
	type CurationProbe
} from '../../src/lib/curation/inventory.ts';

let root: string;

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'curation-inventory-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function touch(relativePath: string): string {
	const fullPath = join(root, relativePath);
	mkdirSync(dirname(fullPath), { recursive: true });
	writeFileSync(fullPath, `fixture ${relativePath}`);
	return fullPath;
}

function probeFor(
	overrides: Record<string, Partial<Awaited<ReturnType<CurationProbe>>>>
): CurationProbe {
	return async (filePath) => {
		const name = basename(filePath);
		const override = overrides[name];
		if (override === undefined) {
			return { durationSeconds: 10, width: 640, height: 360, fps: 24 };
		}
		return { durationSeconds: 10, width: 640, height: 360, fps: 24, ...override };
	};
}

const hashByName: CurationHasher = async (filePath) =>
	createHash('sha256').update(basename(filePath)).digest('hex');

describe('curation inventory', () => {
	it('scans media files, ignores non-media, and falls back on missing tags', async () => {
		touch('alpha.mp4');
		touch('beta.mov');
		touch('notes.txt');
		touch('nested/gamma.webm');

		const result = await scanCurationInventory({
			roots: [root],
			probe: probeFor({
				'alpha.mp4': {
					title: 'Alpha Title',
					artist: 'Artist A',
					label: 'Label A',
					genre: 'House',
					durationSeconds: 65.4,
					width: 1920,
					height: 1080,
					fps: 29.97,
					tags: ['sunset', 'Sunset']
				},
				'nested/gamma.webm': { title: 'Gamma', artist: 'Artist G' }
			}),
			hash: hashByName
		});

		expect(result.warnings).toEqual([]);
		expect(result.items).toHaveLength(3);
		expect(result.items.map((item) => item.path)).toEqual([
			join(root, 'alpha.mp4'),
			join(root, 'beta.mov'),
			join(root, 'nested/gamma.webm')
		]);

		const alpha = result.items[0]!;
		expect(alpha).toMatchObject({
			title: 'Alpha Title',
			artist: 'Artist A',
			label: 'Label A',
			genre: 'House',
			width: 1920,
			height: 1080,
			safety: 'unknown',
			tags: ['sunset']
		});
		expect(alpha.durationSeconds).toBeCloseTo(65.4);
		expect(alpha.fps).toBeCloseTo(29.97);
		expect(alpha.id).toMatch(/^cur-[a-f0-9]{32}$/u);
		expect(alpha.sha256).toMatch(/^[a-f0-9]{64}$/u);
		expect(Number.isNaN(Date.parse(alpha.createdAt))).toBe(false);

		const beta = result.items[1]!;
		expect(beta.title).toBe('beta');
		expect(beta.artist).toBe('Unknown');
	});

	it('collects warnings and keeps scanning when a probe or hash fails', async () => {
		touch('good.mp4');
		const probeBad = touch('probe-bad.mp4');
		const hashBad = touch('hash-bad.mp4');

		const result = await scanCurationInventory({
			roots: [root],
			probe: async (filePath) => {
				if (basename(filePath) === 'probe-bad.mp4') throw new Error('ffprobe exploded');
				return { durationSeconds: 12, width: 1280, height: 720, fps: 30 };
			},
			hash: async (filePath) => {
				if (basename(filePath) === 'hash-bad.mp4') throw new Error('hash exploded');
				return createHash('sha256').update(filePath).digest('hex');
			}
		});

		expect(result.items.map((item) => basename(item.path))).toEqual([
			'good.mp4',
			'hash-bad.mp4'
		]);
		expect(result.warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path: probeBad, code: 'curation_probe_failed' }),
				expect.objectContaining({ path: hashBad, code: 'curation_hash_failed' })
			])
		);
		expect(result.items[1]?.sha256).toBeUndefined();
	});

	it('turns unreadable roots into warnings instead of throwing', async () => {
		touch('only.mp4');
		const missing = join(root, 'does-not-exist');
		const result = await scanCurationInventory({
			roots: [root, missing],
			probe: probeFor({})
		});

		expect(result.items.map((item) => basename(item.path))).toEqual(['only.mp4']);
		expect(result.warnings).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ path: missing, code: 'curation_root_unreadable' })
			])
		);
	});

	it('resolves configured roots from the environment JSON array', () => {
		expect(
			resolveCurationRoots({ [CURATION_ROOTS_ENV]: JSON.stringify([root]) })
		).toEqual([root]);
		expect(resolveCurationRoots({ [CURATION_ROOTS_ENV]: '[]' })).toEqual([]);
		expect(resolveCurationRoots({ [CURATION_ROOTS_ENV]: [root] })).toEqual([root]);
		expect(() =>
			resolveCurationRoots({ [CURATION_ROOTS_ENV]: 'not json' })
		).toThrowError(CurationInventoryError);
		expect(() =>
			resolveCurationRoots({ [CURATION_ROOTS_ENV]: JSON.stringify(['relative/path']) })
		).toThrowError(/absolute paths/u);
		expect(() =>
			resolveCurationRoots({ [CURATION_ROOTS_ENV]: JSON.stringify({ root }) })
		).toThrowError(CurationInventoryError);
	});

	it('parses ffprobe output without spawning a process', () => {
		const probe = parseFfprobeOutput({
			streams: [
				{ codec_type: 'audio' },
				{
					codec_type: 'video',
					avg_frame_rate: '30000/1001',
					width: 1920,
					height: 1080,
					tags: { artist: 'Stream Artist' }
				}
			],
			format: {
				duration: '61.5',
				tags: { title: 'Probe Title', genre: 'House', label: 'Probe Label' }
			}
		});

		expect(probe).toMatchObject({
			title: 'Probe Title',
			artist: 'Stream Artist',
			genre: 'House',
			label: 'Probe Label',
			width: 1920,
			height: 1080
		});
		expect(probe.durationSeconds).toBeCloseTo(61.5);
		expect(probe.fps).toBeCloseTo(29.97, 1);
		expect(() => parseFfprobeOutput({ streams: [{ codec_type: 'audio' }] })).toThrowError(
			/curation_probe_no_video_stream/u
		);
	});
});
