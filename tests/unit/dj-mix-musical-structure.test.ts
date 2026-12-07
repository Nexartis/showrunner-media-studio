// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, it, expect } from 'vitest';
import {
	musicalTimingSchema,
	musicalTimeAtBeat,
	musicalGridPoints,
	snapMusicalTime,
	type MusicalTimingMap
} from '../../src/lib/dj-mix/musical-timing.ts';
import { transitionTiming } from '../../src/lib/dj-mix/transition-timing.ts';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
const sha = 'a'.repeat(64);
function map(): MusicalTimingMap {
	return {
		sourceSha256: sha,
		segments: [
			{
				id: 'variable',
				beatsPerBar: 4,
				phraseBars: 8,
				review: 'confirmed',
				anchors: [
					{ timeSeconds: 2, beatPosition: 0 },
					{ timeSeconds: 18, beatPosition: 32 },
					{ timeSeconds: 34, beatPosition: 72 }
				]
			}
		],
		markers: [
			{
				id: 'break',
				kind: 'section',
				label: 'Reviewed break',
				timeSeconds: 20.017,
				review: 'confirmed'
			},
			{
				id: 'candidate',
				kind: 'downbeat',
				label: 'Unreviewed',
				timeSeconds: 21,
				review: 'candidate'
			}
		]
	};
}
function draft() {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Recorded mix',
		artist: 'DJ',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'master',
					filePath: '/recording.wav',
					sha256: sha,
					byteLength: 100,
					durationSeconds: 40,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'unmapped',
				index: 1,
				startSeconds: 0,
				endSeconds: 40,
				title: 'Unmapped',
				artist: 'DJ'
			}
		],
		branding: {},
		output: {}
	});
}
describe('reviewed musical timing', () => {
	it('interpolates variable local tempo and never extrapolates', () => {
		const s = map().segments[0];
		expect(musicalTimeAtBeat(s, 16)).toBe(10);
		expect(musicalTimeAtBeat(s, 52)).toBe(26);
		expect(musicalTimeAtBeat(s, -1)).toBeNull();
		expect(musicalTimeAtBeat(s, 73)).toBeNull();
		expect(snapMusicalTime(map(), 1, 'beat')).toBeNull();
	});
	it('builds bounded bar/phrase grids without duplicate anchor points', () => {
		const x = map();
		expect(
			musicalGridPoints(x, {
				fromSeconds: 2,
				toSeconds: 34,
				mode: 'phrase'
			}).map((p) => p.timeSeconds)
		).toEqual([2, 18, 30.8]);
		const g = musicalGridPoints(x, {
			fromSeconds: 17,
			toSeconds: 19,
			mode: 'bar'
		});
		expect(g.map((p) => p.timeSeconds)).toEqual([18, 19.6].filter((t) => t <= 19));
		expect(g.filter((p) => p.beatPosition === 32)).toHaveLength(1);
	});
	it('excludes candidate segments and markers from snapping', () => {
		const x = map();
		x.segments[0].review = 'candidate';
		expect(musicalGridPoints(x, { fromSeconds: 0, toSeconds: 40, mode: 'beat' })).toEqual([]);
		expect(snapMusicalTime(x, 10, 'beat')).toBeNull();
		expect(snapMusicalTime(x, 20, 'cue')?.markerId).toBe('break');
	});
	it('retains exact musical target and discloses nearest frame error', () => {
		const point = snapMusicalTime(map(), 20, 'cue', 30)!;
		expect(point.timeSeconds).toBe(20.017);
		expect(point.targetFrame).toBe(601);
		expect(point.frameTimeSeconds).toBeCloseTo(20.033333333);
		expect(Math.abs(point.errorSeconds)).toBeLessThanOrEqual(1 / 60);
	});
	it('does not bridge unmapped gaps or candidate intervals', () => {
		const x = map();
		x.segments = [
			{
				...x.segments[0],
				anchors: [
					{ timeSeconds: 2, beatPosition: 0 },
					{ timeSeconds: 10, beatPosition: 16 }
				]
			},
			{
				...x.segments[0],
				id: 'later',
				anchors: [
					{ timeSeconds: 20, beatPosition: 0 },
					{ timeSeconds: 28, beatPosition: 16 }
				]
			}
		];
		expect(snapMusicalTime(x, 15, 'beat')).toBeNull();
	});
	it.each(['time', 'beat', 'empty', 'overlap', 'infinite', 'huge'] as const)(
		'refuses invalid %s anchors safely',
		(kind) => {
			const x = map();
			if (kind === 'empty') x.segments[0].anchors = [];
			if (kind === 'time') x.segments[0].anchors[1].timeSeconds = 2;
			if (kind === 'beat') x.segments[0].anchors[1].beatPosition = 0;
			if (kind === 'huge') x.segments[0].anchors[1].beatPosition = 1e308;
			if (kind === 'infinite') x.segments[0].anchors[1].timeSeconds = Infinity;
			if (kind === 'overlap') x.segments.push({ ...x.segments[0], id: 'overlapping' });
			expect(musicalTimingSchema.safeParse(x).success).toBe(false);
		}
	);
	it('binds map to the real single master and bounds all annotations', () => {
		const d = draft();
		d.musicalTiming = map();
		expect(djMixDraftSchema.safeParse(d).success).toBe(true);
		d.musicalTiming.sourceSha256 = 'b'.repeat(64);
		expect(djMixDraftSchema.safeParse(d).success).toBe(false);
		d.musicalTiming = map();
		d.musicalTiming.markers[0].timeSeconds = 41;
		expect(djMixDraftSchema.safeParse(d).success).toBe(false);
		d.musicalTiming = map();
		d.musicalTiming.segments[0].anchors.at(-1)!.timeSeconds = 41;
		expect(djMixDraftSchema.safeParse(d).success).toBe(false);
	});
	it('preserves absent optional timing/alignment on legacy drafts', () => {
		const d = draft();
		expect(d).not.toHaveProperty('musicalTiming');
		expect(transitionTiming(10, 0.8)).toEqual(transitionTiming(10, 0.8, 'start'));
	});
	it('distinguishes transition start, temporal midpoint and end', () => {
		expect(transitionTiming(10, 2, 'start')).toMatchObject({
			startSeconds: 10,
			midpointSeconds: 11,
			endSeconds: 12,
			incomingPre: 0,
			outgoingPost: 2
		});
		expect(transitionTiming(10, 2, 'midpoint')).toMatchObject({
			startSeconds: 9,
			midpointSeconds: 10,
			endSeconds: 11,
			incomingPre: 1,
			outgoingPost: 1
		});
		expect(transitionTiming(10, 2, 'end')).toMatchObject({
			startSeconds: 8,
			midpointSeconds: 9,
			endSeconds: 10,
			incomingPre: 2,
			outgoingPost: 0
		});
	});
	it('refuses overlapping aligned transition windows', () => {
		const d = draft();
		d.visual = {
			regions: [
				{
					id: 'a',
					startSeconds: 0,
					endSeconds: 10,
					kind: 'color',
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none',
					transitionToNext: {
						type: 'fade',
						durationSeconds: 5,
						align: 'start'
					}
				},
				{
					id: 'b',
					startSeconds: 10,
					endSeconds: 16,
					kind: 'color',
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none',
					transitionToNext: { type: 'fade', durationSeconds: 5, align: 'end' }
				},
				{
					id: 'c',
					startSeconds: 16,
					endSeconds: 40,
					kind: 'color',
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none'
				}
			]
		};
		expect(djMixDraftSchema.safeParse(d).success).toBe(false);
	});
});

it('does not use inactive none transitions for overlap validation', () => {
	const d = draft();
	d.visual = {
		regions: [
			{
				id: 'a',
				startSeconds: 0,
				endSeconds: 10,
				kind: 'color',
				inSeconds: 0,
				fit: 'cover',
				loop: true,
				card: 'none',
				transitionToNext: { type: 'none', durationSeconds: 5 }
			},
			{
				id: 'b',
				startSeconds: 10,
				endSeconds: 16,
				kind: 'color',
				inSeconds: 0,
				fit: 'cover',
				loop: true,
				card: 'none',
				transitionToNext: { type: 'fade', durationSeconds: 5, align: 'end' }
			},
			{
				id: 'c',
				startSeconds: 16,
				endSeconds: 40,
				kind: 'color',
				inSeconds: 0,
				fit: 'cover',
				loop: true,
				card: 'none'
			}
		]
	};
	expect(djMixDraftSchema.safeParse(d).success).toBe(true);
});
