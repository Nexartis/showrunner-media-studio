// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { compilationTimeline } from '../../src/lib/compilation/timeline';

describe('compilation programme clock', () => {
	it('uses the same overlap-aware starts for navigation and visible clip blocks', () => {
		const clips = [
			{ id: 'a', durationSeconds: 10, transitionToNext: { durationSeconds: 2 } },
			{ id: 'b', durationSeconds: 6, transitionToNext: { durationSeconds: 1 } },
			{ id: 'c', durationSeconds: 8 }
		];
		const { segments, totalDuration } = compilationTimeline(clips);
		expect(totalDuration).toBe(21);
		expect(segments.map(({ start, end, cut }) => [start, end, cut])).toEqual([
			[0, 10, 8],
			[8, 14, 13],
			[13, 21, 21]
		]);
		expect(segments.reduce((sum, item) => sum + item.cut - item.start, 0)).toBe(totalDuration);
		expect(segments[1].clip).toBe(clips[1]);
	});

	it('handles empty and hard-cut sequences and ignores a final outgoing transition', () => {
		expect(compilationTimeline([])).toEqual({ segments: [], totalDuration: 0 });
		const result = compilationTimeline([
			{ id: 'a', durationSeconds: 3 },
			{ id: 'b', durationSeconds: 5, transitionToNext: { durationSeconds: 2 } }
		]);
		expect(result.totalDuration).toBe(8);
		expect(result.segments.map(({ start, cut, overlap }) => [start, cut, overlap])).toEqual([
			[0, 3, 0],
			[3, 8, 0]
		]);
	});
});
