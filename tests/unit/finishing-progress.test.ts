// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { createFinishingProgressTracker } from '$lib/server/quality/progress';

describe('finishing progress tracker', () => {
	it('derives bounded percent and ETA from ffmpeg progress lines', () => {
		let now = 1_000;
		const tracker = createFinishingProgressTracker({ durationUs: 10_000_000, now: () => now });
		expect(tracker.ingest('frame=1')).toBeNull();
		expect(tracker.ingest('out_time_us=1000000')).toEqual({
			percent: 0.1,
			etaSeconds: null,
			done: false
		});
		now = 3_000;
		const sample = tracker.ingest('out_time_us=5000000');
		expect(sample?.percent).toBe(0.5);
		expect(sample?.etaSeconds).toBe(2.5);
		expect(tracker.lastActivityMs()).toBe(3_000);
		expect(tracker.ingest('progress=end')).toEqual({ percent: 1, etaSeconds: 0, done: true });
	});

	it('refuses invalid duration and ignores malformed samples', () => {
		expect(() => createFinishingProgressTracker({ durationUs: 0 })).toThrow(
			/finishing_progress_duration_invalid/
		);
		const tracker = createFinishingProgressTracker({ durationUs: 1_000_000 });
		expect(tracker.ingest('out_time_us=nope')).toBeNull();
		expect(tracker.ingest('out_time_us=-1')).toBeNull();
	});
});
