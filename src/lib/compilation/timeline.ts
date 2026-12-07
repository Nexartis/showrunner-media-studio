// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

interface TimelineClip {
	id: string;
	durationSeconds: number;
	transitionToNext?: { durationSeconds: number };
}

/** Source extents and programme cuts share one transition-aware clock. */
export function compilationTimeline<T extends TimelineClip>(clips: readonly T[]) {
	let cursor = 0;
	const segments = clips.map((clip, index) => {
		const start = cursor;
		const end = start + clip.durationSeconds;
		const overlap = index < clips.length - 1 ? (clip.transitionToNext?.durationSeconds ?? 0) : 0;
		cursor = end - overlap;
		return { clip, index, start, end, overlap, cut: cursor };
	});
	return { segments, totalDuration: Math.max(0, cursor) };
}
