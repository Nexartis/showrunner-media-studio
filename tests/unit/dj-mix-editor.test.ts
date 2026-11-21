// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	assignMedia,
	mediaOffsetAt,
	moveCut,
	moveVisual,
	removeVisual,
	splitVisual,
	visualCoverage,
	previewVisualLayers
} from '../../src/lib/components/studio/dj-mix-editor';
import type { DjMixVisualRegion } from '../../src/lib/dj-mix/contracts';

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
