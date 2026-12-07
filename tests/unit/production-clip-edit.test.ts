// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	editProductionClip,
	productionClipRecordingRange
} from '../../src/lib/components/studio/production-clip-edit';
const clip = {
	startSeconds: 10,
	endSeconds: 20,
	inSeconds: 2,
	sourceDurationSeconds: 20,
	fadeInSeconds: 2,
	fadeOutSeconds: 3
};
const clock = { fps: 30, clockDurationSeconds: 60 };
describe('production clip timing edits', () => {
	it('moves within the clock while preserving source and duration', () => {
		const next = editProductionClip(clip, 'move', -50, clock);
		expect(next).toMatchObject({
			startSeconds: 0,
			endSeconds: 10,
			inSeconds: 2
		});
		expect(clip.startSeconds).toBe(10);
		expect(editProductionClip(clip, 'move', 100, clock)).toMatchObject({
			startSeconds: 50,
			endSeconds: 60
		});
	});
	it('trims the start without changing the retained source timing', () => {
		const next = editProductionClip(clip, 'trim-start', 4, clock);
		expect(next).toMatchObject({
			startSeconds: 14,
			endSeconds: 20,
			inSeconds: 6
		});
		expect(editProductionClip(clip, 'trim-start', -10, clock)).toMatchObject({
			startSeconds: 8,
			inSeconds: 0
		});
	});
	it('limits the end to source handles and fades to the retained duration', () => {
		expect(editProductionClip(clip, 'trim-end', 100, clock).endSeconds).toBe(28);
		const tiny = editProductionClip(clip, 'trim-end', -100, clock);
		expect(tiny.endSeconds - tiny.startSeconds).toBeCloseTo(1 / 30);
		expect(tiny.fadeInSeconds + tiny.fadeOutSeconds).toBeCloseTo(1 / 30);
		expect(tiny.fadeInSeconds / tiny.fadeOutSeconds).toBeCloseTo(2 / 3);
	});
	it('lets stills and looping video fill the clock and preserves still in-points', () => {
		expect(
			editProductionClip(
				{ ...clip, kind: 'image' as const, inSeconds: 0 },
				'trim-start',
				-10,
				clock
			).inSeconds
		).toBe(0);
		expect(
			editProductionClip({ ...clip, kind: 'video' as const, loop: true }, 'trim-end', 100, clock)
				.endSeconds
		).toBe(60);
	});
	it('projects program clips onto the recording without changing custody', () => {
		expect(productionClipRecordingRange({ ...clip, clock: 'program' }, 15)).toEqual({
			startSeconds: -5,
			endSeconds: 5
		});
		expect(productionClipRecordingRange({ ...clip, clock: 'recording' }, 15)).toEqual({
			startSeconds: 10,
			endSeconds: 20
		});
	});
	it('refuses timing edits that would silently misalign animated motion', () => {
		expect(() =>
			editProductionClip({ ...clip, keyframes: [{ timeSeconds: 2 }] }, 'trim-start', 1, clock)
		).toThrow('keyframes');
		expect(() => editProductionClip(clip, 'move', NaN, clock)).toThrow('finite');
	});
});
