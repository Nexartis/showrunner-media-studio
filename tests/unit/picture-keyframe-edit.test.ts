// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { productionVideoClipSchema } from '$lib/dj-mix/production';
import {
	formatPictureReviewTime,
	pictureKeyframeOffset,
	pictureKeyframeRecordingStart,
	setPictureKeyframe
} from '$lib/components/studio/picture-keyframe-edit';

const picture = productionVideoClipSchema.parse({
	id: 'plate',
	kind: 'image',
	clock: 'program',
	startSeconds: 12,
	endSeconds: 15.03,
	filePath: 'owned.png',
	sha256: 'a'.repeat(64),
	byteLength: 24,
	keyframes: [
		{ timeSeconds: 0, x: 0.1, y: 0.2 },
		{ timeSeconds: 2, x: 0.7, y: 0.4 }
	]
});

describe('picture keyframe editing', () => {
	it('projects program and recording clocks and snaps using the output frame grid', () => {
		expect(pictureKeyframeRecordingStart(picture, 5)).toBe(7);
		expect(pictureKeyframeOffset(picture, 8.008, 5, 30)).toBeCloseTo(1, 7);
		expect(pictureKeyframeOffset(picture, 10.03, 5, 30)).toBeCloseTo(3.03, 7);
		expect(formatPictureReviewTime(119.9996)).toBe('02:00.000');
	});
	it('seeds a new point from the same interpolation used by production preview', () => {
		const result = setPictureKeyframe(picture, null, 1);
		expect(result.index).toBe(1);
		expect(result.clip.keyframes[result.index].x).toBeCloseTo(0.4);
		expect(result.clip.keyframes[result.index].y).toBeCloseTo(0.3);
		expect(picture.keyframes).toHaveLength(2);
	});
	it('moves a point past its neighbor while retaining clip custody and coordinates', () => {
		const result = setPictureKeyframe(picture, 0, 3);
		expect(result.index).toBe(1);
		expect(result.clip.keyframes.map((item) => item.timeSeconds)).toEqual([2, 3]);
		expect(result.clip.keyframes[result.index]).toEqual({
			timeSeconds: 3,
			x: 0.1,
			y: 0.2
		});
		expect(result.clip.sha256).toBe(picture.sha256);
		expect(result.clip.startSeconds).toBe(picture.startSeconds);
	});
	it('rejects unbounded times, repeated offsets, and coordinates outside the frame controls', () => {
		expect(() => pictureKeyframeOffset(picture, 6.99, 5, 30)).toThrow(/inside/);
		expect(() => setPictureKeyframe(picture, null, 2)).toThrow(/already/);
		expect(() => setPictureKeyframe(picture, 0, 0, { x: NaN, y: 0.5 })).toThrow(/Position/);
	});
});
