// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
	mkdirSync,
	readdirSync,
	existsSync,
	statSync,
	symlinkSync
} from 'node:fs';
import { spawn } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
const fault = vi.hoisted(() => ({ failAt: 0, writes: 0 }));
vi.mock('node:fs', async () => {
	const actual = await vi.importActual<typeof import('node:fs')>('node:fs');
	return {
		...actual,
		writeFileSync: (...args: Parameters<typeof actual.writeFileSync>) => {
			if (fault.failAt && ++fault.writes === fault.failAt)
				throw Error('injected_delivery_write_failure');
			return actual.writeFileSync(...args);
		}
	};
});

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import {
	compileDjMixDeliverables,
	DjMixDeliverableError,
	formatDjMixTimestamp,
	writeDjMixDeliverableSidecars
} from '../../src/lib/dj-mix/deliverables.ts';

describe('immutable atomic delivery publication', () => {
	it('replays identical bytes without rewriting and refuses a different fee bundle at the same delivery', () => {
		const dir = join(root, 'immutable'),
			a = compileDjMixDeliverables(draft(), { showrunnerFeePercent: 10 }),
			b = compileDjMixDeliverables(draft(), { showrunnerFeePercent: 20 });
		const paths = writeDjMixDeliverableSidecars(a, dir),
			before = Object.fromEntries(
				Object.entries(paths).map(([name, path]) => [
					name,
					{ bytes: readFileSync(path, 'utf8'), mtime: statSync(path).mtimeMs }
				])
			);
		expect(writeDjMixDeliverableSidecars(a, dir)).toEqual(paths);
		expect(() => writeDjMixDeliverableSidecars(b, dir)).toThrow(DjMixDeliverableError);
		for (const [name, path] of Object.entries(paths)) {
			expect(readFileSync(path, 'utf8')).toBe(before[name].bytes);
			expect(statSync(path).mtimeMs).toBe(before[name].mtime);
		}
		const manifest = JSON.parse(
			readFileSync(join(dir, 'deliverables', 'delivery-manifest.json'), 'utf8')
		);
		expect(manifest.schema).toBe('aimvs-dj-mix-delivery-manifest/v2');
		expect(Object.keys(manifest.files).sort()).toEqual(Object.keys(paths).sort());
	});
	it('does not expose a partial package when a file write fails and preserves the rendered video', () => {
		const dir = join(root, 'fault');
		mkdirSync(dir);
		writeFileSync(join(dir, 'output.mp4'), 'existing video');
		fault.failAt = 2;
		fault.writes = 0;
		try {
			expect(() => writeDjMixDeliverableSidecars(compileDjMixDeliverables(draft()), dir)).toThrow(
				'injected_delivery_write_failure'
			);
		} finally {
			fault.failAt = 0;
		}
		expect(readdirSync(dir)).toEqual(['output.mp4']);
		expect(readFileSync(join(dir, 'output.mp4'), 'utf8')).toBe('existing video');
		expect(
			Object.keys(writeDjMixDeliverableSidecars(compileDjMixDeliverables(draft()), dir))
		).toHaveLength(6);
	});
	it('replays a complete legacy set without moving or touching it, and refuses partial legacy sets', () => {
		const bundle = compileDjMixDeliverables(draft()),
			dir = join(root, 'legacy');
		mkdirSync(dir);
		const content: Record<string, string> = {
			'split-sheet.json': JSON.stringify(bundle.splitSheet, null, 2) + '\n',
			'branding.json': JSON.stringify(bundle.branding, null, 2) + '\n',
			'tracklist.json': JSON.stringify(bundle.tracklist, null, 2) + '\n',
			'youtube-description.txt': bundle.youtubeDescription
		};
		for (const [name, body] of Object.entries(content)) writeFileSync(join(dir, name), body);
		const mtime = statSync(join(dir, 'split-sheet.json')).mtimeMs;
		const paths = writeDjMixDeliverableSidecars(bundle, dir);
		expect(paths['split-sheet.json']).toBe(join(dir, 'split-sheet.json'));
		expect(statSync(paths['split-sheet.json']).mtimeMs).toBe(mtime);
		expect(existsSync(join(dir, 'deliverables'))).toBe(false);
		const partial = join(root, 'partial');
		mkdirSync(partial);
		writeFileSync(join(partial, 'branding.json'), content['branding.json']);
		expect(() => writeDjMixDeliverableSidecars(bundle, partial)).toThrow(DjMixDeliverableError);
		expect(readdirSync(partial)).toEqual(['branding.json']);
	});
	it('refuses missing, tampered or symlinked published files without repairing them', () => {
		const bundle = compileDjMixDeliverables(draft()),
			dir = join(root, 'tampered'),
			paths = writeDjMixDeliverableSidecars(bundle, dir);
		writeFileSync(paths['tracklist.json'], 'changed');
		expect(() => writeDjMixDeliverableSidecars(bundle, dir)).toThrow(DjMixDeliverableError);
		expect(readFileSync(paths['tracklist.json'], 'utf8')).toBe('changed');
		const second = join(root, 'symlink'),
			bound = writeDjMixDeliverableSidecars(bundle, second),
			outside = join(root, 'outside.json');
		writeFileSync(outside, readFileSync(bound['branding.json']));
		rmSync(bound['branding.json']);
		symlinkSync(outside, bound['branding.json']);
		expect(() => writeDjMixDeliverableSidecars(bundle, second)).toThrow(DjMixDeliverableError);
	});
	it('allows exactly one competing cross-process publisher and keeps every committed file from that bundle', async () => {
		const dir = join(root, 'concurrent'),
			a = compileDjMixDeliverables(draft(), { showrunnerFeePercent: 10 }),
			b = compileDjMixDeliverables(draft(), { showrunnerFeePercent: 20 });
		const script =
			'import {writeDjMixDeliverableSidecars} from ' +
			JSON.stringify(pathToFileURL(join(process.cwd(), 'src/lib/dj-mix/deliverables.ts')).href) +
			";try{writeDjMixDeliverableSidecars(JSON.parse(process.argv[1]),process.argv[2]);console.log('published');}catch(e){console.log(e.code);process.exitCode=2;}";
		const run = (bundle: typeof a) =>
			new Promise<{ code: number | null; output: string }>((accept, reject) => {
				const child = spawn(
					process.execPath,
					['--import', 'tsx', '--input-type=module', '--eval', script, JSON.stringify(bundle), dir],
					{ cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
				);
				let text = '';
				child.stdout.on('data', (chunk) => (text += chunk));
				child.stderr.on('data', (chunk) => (text += chunk));
				child.once('error', reject);
				child.once('close', (code) => accept({ code, output: text }));
			});
		const outcomes = await Promise.all([run(a), run(b)]);
		expect(outcomes.map((r) => r.code).sort()).toEqual([0, 2]);
		expect(outcomes.find((r) => r.code === 2)?.output).toContain(
			'dj_mix_delivery_idempotency_conflict'
		);
		const winner = JSON.parse(
			readFileSync(join(dir, 'deliverables', 'split-sheet.json'), 'utf8')
		).showrunnerFeePercent;
		expect([10, 20]).toContain(winner);
		expect(readFileSync(join(dir, 'deliverables', 'youtube-description.txt'), 'utf8')).toContain(
			winner + '%'
		);
		expect(readdirSync(dir)).toEqual(['deliverables']);
	}, 15_000);
});

const root = mkdtempSync(join(tmpdir(), 'aimvs-dj-deliverables-'));

afterAll(() => rmSync(root, { recursive: true, force: true }));

function draft() {
	const now = '2026-11-20T22:00:00-08:00';
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Friday Night Set',
		artist: 'DJ Squircle',
		genre: 'House',
		description: 'Proof',
		recordedAt: now,
		audio: {
			joinMode: 'concat',
			crossfadeSeconds: 0,
			sources: [
				{
					id: 'source-1',
					filePath: '/tmp/source-1.wav',
					sha256: 'a'.repeat(64),
					byteLength: 1000,
					durationSeconds: 600,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			],
			loudnessTargetLufs: -14,
			targetStandard: 'streaming'
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 300,
				title: 'First Light',
				artist: 'Aster',
				label: 'Night Label',
				links: [],
				splits: [{ creatorName: 'Aster', role: 'artist', sharePercent: 100 }]
			},
			{
				id: 'track-2',
				index: 2,
				startSeconds: 300,
				endSeconds: 600,
				title: 'Second Wind',
				artist: 'Borealis',
				label: '',
				links: [],
				splits: [
					{ creatorName: 'Aster', role: 'producer', sharePercent: 50 },
					{ creatorName: 'Borealis', role: 'artist', sharePercent: 50 }
				]
			}
		],
		branding: {
			labelName: 'AIMVS Recordings',
			catalogNumber: 'AIMVS-DJ-001',
			stationName: 'The AI Music Video Show',
			stationTagline: 'Human DJs Meet AI VJs',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81',
			lowerThirdStyle: 'panel',
			creditsLine: 'Mixed by DJ Squircle',
			watermark: true,
			explicit: false
		},
		output: {
			preset: 'landscape',
			width: 1280,
			height: 720,
			fps: 30,
			encoder: 'mac-hardware-h264',
			videoBitrate: '4M',
			chapters: true,
			variants: ['full']
		},
		note: ''
	});
}

describe('DJ mix deliverables', () => {
	it('formats timestamps for short and long mixes', () => {
		expect(formatDjMixTimestamp(0)).toBe('00:00');
		expect(formatDjMixTimestamp(65)).toBe('01:05');
		expect(formatDjMixTimestamp(3665)).toBe('1:01:05');
	});

	it('compiles a split sheet, branding and YouTube chapter description', () => {
		const bundle = compileDjMixDeliverables(draft(), { showrunnerFeePercent: 10 });
		expect(bundle.schema).toBe('aimvs-dj-mix-deliverables/v1');
		expect(bundle.splitSheet.totalPercent).toBeCloseTo(100, 2);
		expect(bundle.splitSheet.entries.some((entry) => entry.creatorName === 'Showrunner')).toBe(
			true
		);
		expect(bundle.tracklist.schema).toBe('aimvs-dj-mix-tracklist/v1');
		expect(bundle.tracklist.tracks).toHaveLength(2);
		expect(bundle.youtubeDescription).toContain('00:00 Aster — First Light [Night Label]');
		expect(bundle.youtubeDescription).toContain('05:00 Borealis — Second Wind');
		expect(bundle.youtubeDescription).toContain('AIMVS Recordings · AIMVS-DJ-001');
		expect(bundle.youtubeDescription).toContain('Mixed by DJ Squircle');
		expect(bundle.branding.fileStem).toContain('aimvs-dj-001');
	});

	it('writes the sidecars next to the rendered master', () => {
		const bundle = compileDjMixDeliverables(draft());
		const files = writeDjMixDeliverableSidecars(bundle, root);
		expect(Object.keys(files).sort()).toEqual([
			'branding.json',
			'split-sheet-registry.json',
			'split-sheet.csv',
			'split-sheet.json',
			'tracklist.json',
			'youtube-description.txt'
		]);
		const split = JSON.parse(readFileSync(files['split-sheet.json'], 'utf8')) as {
			schema: string;
			entries: unknown[];
		};
		expect(split.schema).toBe('aimvs-dj-mix-split-sheet/v1');
		expect(split.entries.length).toBeGreaterThan(0);
	});
	it('allows a creative export with unresolved royalties without inventing allocations', () => {
		const source = draft();
		source.tracks[0].splits = [];
		const bundle = compileDjMixDeliverables(source);
		expect(bundle.splitSheet.status).toBe('unresolved');
		expect(bundle.splitSheet.balanced).toBe(false);
		expect(bundle.splitSheet.entries).toEqual([]);
		expect(bundle.splitSheet.totalPercent).toBe(0);
		expect(bundle.splitSheet.warnings[0]).toContain('Creative export only');
	});
});
