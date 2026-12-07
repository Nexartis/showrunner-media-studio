// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	assignMedia,
	mediaOffsetAt,
	moveCut,
	transitionOnConfirmedCue,
	moveVisual,
	removeVisual,
	splitVisual,
	visualCoverage,
	scheduledPictureCoverage,
	previewVisualLayers,
	timelineLayout,
	timelineZoomScroll,
	timelineTicks,
	timelineFollowScroll,
	djMixPanelHeight,
	waveformOverviewPoints
} from '../../src/lib/components/studio/dj-mix-editor';
import { djMixDraftSchema, type DjMixVisualRegion } from '../../src/lib/dj-mix/contracts';

const region = (id: string, startSeconds: number, endSeconds: number): DjMixVisualRegion => ({
	id,
	kind: 'video',
	filePath: '/assets/clip.mp4',
	sha256: 'a'.repeat(64),
	byteLength: 100,
	sourceDurationSeconds: 8,
	inSeconds: 2,
	startSeconds,
	endSeconds,
	fit: 'cover',
	loop: true,
	card: 'none'
});

describe('DJ editor timeline viewport', () => {
	it('fits the entire 62-minute recording at every viewport size', () => {
		for (const width of [320, 1024, 2560]) {
			const fit = timelineLayout(3752.530431, width, 1);
			expect(fit.width).toBe(width);
			expect(fit.pixelsPerSecond * 3752.530431).toBeCloseTo(width);
			expect(timelineZoomScroll(3752.530431, width, 12, 1, width * 8, 3000)).toBe(0);
		}
	});
	it('keeps a visible playhead anchored while zooming and clamps scroll bounds', () => {
		expect(timelineZoomScroll(100, 1000, 1, 2, 0, 25)).toBe(250);
		expect(timelineZoomScroll(100, 1000, 2, 4, 1000, 0)).toBe(2500);
		expect(timelineLayout(100, 0, Infinity)).toMatchObject({ width: 1, zoom: 1 });
	});
	it('keeps time labels sparse and includes the exact recording endpoint', () => {
		const ticks = timelineTicks(3752.530431, 1000);
		expect(ticks[0]).toBe(0);
		expect(ticks.at(-1)).toBe(3752.530431);
		expect(ticks.length).toBeLessThan(14);
		expect(timelineTicks(0, 1000)).toEqual([0]);
	});
	it('includes transient extrema and the final waveform bin rather than stride dropping', () => {
		const bins: [number, number][] = Array.from({ length: 10 }, () => [0, 0]);
		bins[3] = [-0.9, 0.8];
		bins[9] = [-0.7, 1];
		const points = waveformOverviewPoints(bins, 2);
		expect(points).toContain('0.00,6');
		expect(points).toContain('0.00,40');
		expect(points).toContain('1000.00,2');
		expect(waveformOverviewPoints([])).toBe('');
	});
});

describe('DJ editor timing and region commands', () => {
	it('wraps a looping source on the master clock and clamps a nonlooping source', () => {
		expect(mediaOffsetAt(region('a', 20, 60), 37)).toBe(3);
		expect(mediaOffsetAt({ ...region('a', 20, 60), loop: false }, 37)).toBeCloseTo(7.999);
	});
	it('splits without losing coverage and continues the source at the correct loop position', () => {
		const split = splitVisual([region('a', 0, 40)], 'a', 17, 'b');
		expect(split.map((item) => [item.startSeconds, item.endSeconds])).toEqual([
			[0, 17],
			[17, 40]
		]);
		expect(split[1].inSeconds).toBe(3);
		expect(visualCoverage(split, 40)).toBe(1);
		expect(() => splitVisual(split, 'a', 0, 'c')).toThrow('inside');
	});
	it('moves a shared cut while preserving total duration and rejects destructive cuts', () => {
		const original = [region('a', 0, 20), region('b', 20, 40)];
		const moved = moveCut(original, 'b', 'start', 12);
		expect(moved.map((item) => [item.startSeconds, item.endSeconds])).toEqual([
			[0, 12],
			[12, 40]
		]);
		expect(original[0].endSeconds).toBe(20);
		expect(() => moveCut(original, 'b', 'start', 41)).toThrow();
	});
	it('reorders durations and removes a region without creating a black gap', () => {
		const moved = moveVisual([region('a', 0, 10), region('b', 10, 40)], 'b', -1);
		expect(moved.map((item) => [item.id, item.startSeconds, item.endSeconds])).toEqual([
			['b', 0, 30],
			['a', 30, 40]
		]);
		expect(visualCoverage(removeVisual(moved, 'b'), 40)).toBe(1);
		expect(removeVisual([region('a', 0, 40)], 'a')[0]).toMatchObject({
			kind: 'color',
			startSeconds: 0,
			endSeconds: 40
		});
	});
	it('measures coverage as a union so overlaps cannot conceal a gap', () => {
		expect(visualCoverage([region('a', 0, 15), region('b', 5, 15)], 20)).toBe(0.75);
	});
	it('requires measured video duration and assigns admitted custody fields', () => {
		const asset = {
			id: 'asset',
			kind: 'video' as const,
			label: 'clip',
			filePath: '/new.mp4',
			sha256: 'b'.repeat(64),
			byteLength: 200
		};
		expect(() => assignMedia(region('a', 0, 40), asset)).toThrow('measured');
		expect(assignMedia(region('a', 0, 40), { ...asset, sourceDurationSeconds: 6 })).toMatchObject({
			filePath: '/new.mp4',
			inSeconds: 0,
			sourceDurationSeconds: 6,
			sha256: 'b'.repeat(64)
		});
	});
});

describe('aligned fade preview source clocks', () => {
	it.each(['start', 'midpoint', 'end'] as const)(
		'blends at the same %s-aligned window as export',
		(align) => {
			const start = align === 'start' ? 10 : align === 'midpoint' ? 9 : 8;
			const a = {
				...region('a', 0, 10),
				transitionToNext: { type: 'fade' as const, durationSeconds: 2, align }
			};
			const b = region('b', 10, 20);
			const layers = previewVisualLayers([a, b], start + 1, 30);
			expect(layers.map((l) => l.region.id)).toEqual(['a', 'b']);
			expect(layers[1].opacity).toBeCloseTo(0.5);
			expect(layers[1].timeOrigin).toBe(start);
			const after = previewVisualLayers([a, b], 12, 30)[0];
			expect(after.region.id).toBe('b');
			expect(after.timeOrigin).toBe(start);
			expect(mediaOffsetAt({ ...b, startSeconds: after.timeOrigin }, 12)).toBeCloseTo(
				(2 + 12 - start) % 8
			);
		}
	);
	it('preserves one output frame at a shared cut for the selected frame rate', () => {
		const clips = [region('a', 0, 10), region('b', 10, 20)];
		expect(moveCut(clips, 'b', 'start', 1 / 24, 24)[0].endSeconds).toBeCloseTo(1 / 24);
		expect(() => moveCut(clips, 'b', 'start', 1 / 60, 24)).toThrow('frame');
		expect(splitVisual([region('a', 0, 1)], 'a', 1 / 30, 'b', 30)[0].endSeconds).toBeCloseTo(
			1 / 30
		);
	});
});

describe('reviewed cue transitions', () => {
	it('quantizes one shared cut and preserves the selected style and unrelated regions', () => {
		const original = [
			{ ...region('a', 0, 10), transitionToNext: { type: 'fade' as const, durationSeconds: 1 } },
			region('b', 10, 20),
			region('c', 20, 30)
		];
		const placed = transitionOnConfirmedCue(
			original,
			'a',
			{ timeSeconds: 10.51, review: 'confirmed' },
			'end',
			30
		);
		expect(placed[0].endSeconds).toBeCloseTo(10.5);
		expect(placed[1].startSeconds).toBeCloseTo(10.5);
		expect(placed[0].transitionToNext).toEqual({ type: 'fade', durationSeconds: 1, align: 'end' });
		expect(placed[2]).toEqual(original[2]);
		expect(original[0].endSeconds).toBe(10);
		const layers = previewVisualLayers(placed, 10, 30);
		expect(layers.map((layer) => layer.region.id)).toEqual(['a', 'b']);
		expect(layers[1].opacity).toBeCloseTo(0.5);
	});
	it('refuses candidate cues, unsupported endpoints and absent transitions', () => {
		const original = [
			{ ...region('a', 0, 10), transitionToNext: { type: 'fade' as const, durationSeconds: 1 } },
			region('b', 10, 20)
		];
		expect(() =>
			transitionOnConfirmedCue(original, 'a', { timeSeconds: 9, review: 'candidate' }, 'midpoint')
		).toThrow('Review');
		expect(() =>
			transitionOnConfirmedCue(original, 'a', { timeSeconds: 20, review: 'confirmed' }, 'start')
		).toThrow('frame');
		expect(() =>
			transitionOnConfirmedCue(original, 'b', { timeSeconds: 19, review: 'confirmed' }, 'start')
		).toThrow('style');
		expect(() =>
			transitionOnConfirmedCue(
				original,
				'a',
				{ timeSeconds: Infinity, review: 'confirmed' },
				'start'
			)
		).toThrow('valid');
		expect(original[0].endSeconds).toBe(10);
	});
});

describe('shared waveform follow and local layout boundaries', () => {
	it('pages only outside the safe viewport and clamps at recording ends', () => {
		expect(timelineFollowScroll(100, 1000, 10, 2000, 25)).toBe(2000);
		expect(timelineFollowScroll(100, 1000, 10, 2000, 35)).toBe(3350);
		expect(timelineFollowScroll(100, 1000, 10, 9000, 100)).toBe(9000);
		expect(timelineFollowScroll(100, 1000, 1, 0, 90)).toBe(0);
		expect(timelineFollowScroll(100, 1000, 10, 2000, -5)).toBe(2000);
	});
	it('allows a two-second linked window on an hour recording without fabricating detail', () => {
		expect(timelineLayout(3752.530431, 1000, 3752.530431 / 2).zoom).toBeCloseTo(1876.2652155);
	});
	it('bounds corrupt and oversize local panel preferences', () => {
		expect(djMixPanelHeight(NaN, 400)).toBe(150);
		expect(djMixPanelHeight(10000, 400)).toBe(400);
		expect(djMixPanelHeight(0, 100, 190)).toBe(190);
	});
});

describe('scheduled picture time, independent of visual reactivity and base-region layout', () => {
	function fixture() {
		return djMixDraftSchema.parse({
			schemaVersion: 1,
			state: 'draft',
			title: 'Schedule fixture',
			artist: 'QA',
			audio: {
				normalize: false,
				sources: [
					{
						id: 'original',
						filePath: '/fixture.wav',
						sha256: 'a'.repeat(64),
						byteLength: 100,
						durationSeconds: 60,
						sampleRate: 44100,
						channels: 2,
						bitDepth: 16,
						codec: 'pcm_s16le',
						startOffsetSeconds: 0
					}
				]
			},
			tracks: [
				{ id: 'one', index: 1, startSeconds: 0, endSeconds: 60, title: 'Song', artist: 'QA' }
			],
			branding: {},
			output: {},
			visual: { regions: [{ id: 'color', startSeconds: 0, endSeconds: 60, kind: 'color' }] },
			production: { sourceSha256: 'a'.repeat(64) }
		});
	}
	function clip(id: string, start = 0, end = 60) {
		return {
			id,
			clock: 'recording' as const,
			startSeconds: start,
			endSeconds: end,
			kind: 'image' as const,
			filePath: '/picture.png',
			sha256: 'b'.repeat(64),
			byteLength: 100,
			inSeconds: 0,
			fit: 'cover' as const,
			loop: false,
			x: 0.5,
			y: 0.5,
			width: 1,
			height: 1,
			opacity: 1,
			fadeInSeconds: 0,
			fadeOutSeconds: 0,
			keyframes: []
		};
	}
	it('counts production pictures above a full-length color base without editing the draft', () => {
		const draft = fixture();
		draft.production!.videoLayers.push({
			id: 'pictures',
			name: 'Pictures',
			enabled: true,
			clips: [clip('main')]
		});
		const before = JSON.stringify(draft);
		expect(scheduledPictureCoverage(draft).recording).toMatchObject({
			scheduledSeconds: 60,
			ratio: 1,
			backgroundOnlySeconds: 0
		});
		expect(JSON.stringify(draft)).toBe(before);
	});
	it('excludes disabled and zero-opacity clips while counting a small logo only as scheduled presence', () => {
		const draft = fixture();
		draft.production!.videoLayers.push(
			{ id: 'disabled', name: 'Disabled', enabled: false, clips: [clip('off')] },
			{
				id: 'visible',
				name: 'Visible',
				enabled: true,
				clips: [
					{ ...clip('invisible'), opacity: 0 },
					{ ...clip('logo', 20, 40), width: 0.2, height: 0.2 }
				]
			}
		);
		expect(scheduledPictureCoverage(draft)).toMatchObject({
			recording: { scheduledSeconds: 20, backgroundOnlySeconds: 40 },
			enabledProductionClipCount: 1
		});
	});
	it('unions overlapping fades without double counting scheduled time', () => {
		const draft = fixture();
		draft.production!.videoLayers.push({
			id: 'fades',
			name: 'Fades',
			enabled: true,
			clips: [
				{ ...clip('a', 0, 20), fadeOutSeconds: 10 },
				{ ...clip('b', 10, 30), fadeInSeconds: 10 }
			]
		});
		expect(scheduledPictureCoverage(draft).recording.scheduledSeconds).toBe(30);
	});
	it('maps pre/post roll separately from the unchanged recording clock', () => {
		const draft = fixture();
		draft.production!.program = { prerollSeconds: 10, postrollSeconds: 5 };
		draft.production!.videoLayers.push({
			id: 'program',
			name: 'Program',
			enabled: true,
			clips: [
				{ ...clip('opening', 0, 10), clock: 'program' },
				clip('recording'),
				{ ...clip('closing', 70, 75), clock: 'program' }
			]
		});
		expect(scheduledPictureCoverage(draft)).toMatchObject({
			recording: { scheduledSeconds: 60, ratio: 1 },
			program: { scheduledSeconds: 75, durationSeconds: 75, ratio: 1 }
		});
	});
	it('clips program pictures crossing recording zero and handles an empty project', () => {
		const draft = fixture();
		draft.production!.program.prerollSeconds = 10;
		draft.production!.videoLayers.push({
			id: 'cross',
			name: 'Cross',
			enabled: true,
			clips: [{ ...clip('crossing', 8, 14), clock: 'program' }]
		});
		expect(scheduledPictureCoverage(draft)).toMatchObject({
			recording: { scheduledSeconds: 4 },
			program: { scheduledSeconds: 6 }
		});
		expect(scheduledPictureCoverage(null).recording.ratio).toBe(0);
	});
});
