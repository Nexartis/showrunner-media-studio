// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import {
	compileDjMixDeliverables,
	formatDjMixTimestamp,
	writeDjMixDeliverableSidecars
} from '../../src/lib/dj-mix/deliverables.ts';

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
