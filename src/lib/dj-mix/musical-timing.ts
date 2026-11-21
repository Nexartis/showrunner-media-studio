// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

export const musicalTimingMarkerKinds = [
	'downbeat',
	'phrase',
	'section',
	'track-in',
	'track-out',
	'blend-start',
	'blend-end'
] as const;
const review = z.enum(['candidate', 'confirmed']);
const anchor = z.object({
	timeSeconds: z.number().min(0),
	beatPosition: z.number().min(0).max(10_000_000)
});
export const musicalTimingSchema = z
	.object({
		sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
		segments: z
			.array(
				z.object({
					id: z.string().min(1).max(80),
					beatsPerBar: z.number().int().min(1).max(16),
					phraseBars: z.union([z.literal(8), z.literal(16), z.literal(32)]),
					anchors: z.array(anchor).min(2).max(2048),
					review
				})
			)
			.max(256),
		markers: z
			.array(
				z.object({
					id: z.string().min(1).max(80),
					timeSeconds: z.number().min(0),
					kind: z.enum(musicalTimingMarkerKinds),
					label: z.string().max(300),
					review
				})
			)
			.max(4096)
	})
	.superRefine((map, ctx) => {
		const ids = new Set<string>();
		map.segments.forEach((segment, i) => {
			if (ids.has(segment.id))
				ctx.addIssue({
					code: 'custom',
					path: ['segments', i, 'id'],
					message: 'Duplicate musical segment id'
				});
			ids.add(segment.id);
			if (segment.anchors.length < 2) return;
			segment.anchors.forEach((point, j) => {
				const previous = segment.anchors[j - 1];
				if (
					previous &&
					(point.timeSeconds <= previous.timeSeconds || point.beatPosition <= previous.beatPosition)
				)
					ctx.addIssue({
						code: 'custom',
						path: ['segments', i, 'anchors', j],
						message: 'Anchors must increase in both time and beat position'
					});
			});
			const previous = map.segments[i - 1];
			if (
				previous?.anchors.length &&
				segment.anchors[0].timeSeconds < previous.anchors.at(-1)!.timeSeconds
			)
				ctx.addIssue({
					code: 'custom',
					path: ['segments', i],
					message: 'Musical segments must be time ordered and must not overlap'
				});
		});
		const markerIds = new Set<string>();
		map.markers.forEach((marker, i) => {
			if (markerIds.has(marker.id) || ids.has(marker.id))
				ctx.addIssue({
					code: 'custom',
					path: ['markers', i, 'id'],
					message: 'Duplicate musical annotation id'
				});
			markerIds.add(marker.id);
			if (i && marker.timeSeconds < map.markers[i - 1].timeSeconds)
				ctx.addIssue({
					code: 'custom',
					path: ['markers', i, 'timeSeconds'],
					message: 'Musical markers must be time ordered'
				});
		});
	});
export type MusicalTimingMap = z.infer<typeof musicalTimingSchema>;
export type MusicalTimingSegment = MusicalTimingMap['segments'][number];
export type MusicalTimingMarker = MusicalTimingMap['markers'][number];
export type MusicalGridMode = 'beat' | 'bar' | 'phrase';
export interface MusicalGridPoint {
	timeSeconds: number;
	beatPosition: number;
	segmentId: string;
	kind: MusicalGridMode;
}
export interface MusicalSnapTarget {
	timeSeconds: number;
	targetFrame: number;
	frameTimeSeconds: number;
	errorSeconds: number;
	kind: MusicalGridMode | 'cue';
	segmentId?: string;
	markerId?: string;
	beatPosition?: number;
}
/** Beat position zero is bar one, beat one. Map annotations never warp the audio. */
export function musicalTimeAtBeat(segment: MusicalTimingSegment, beat: number): number | null {
	if (segment.review !== 'confirmed' || !Number.isFinite(beat)) return null;
	for (let i = 1; i < segment.anchors.length; i++) {
		const a = segment.anchors[i - 1],
			b = segment.anchors[i];
		if (beat >= a.beatPosition && beat <= b.beatPosition)
			return (
				a.timeSeconds +
				((beat - a.beatPosition) * (b.timeSeconds - a.timeSeconds)) /
					(b.beatPosition - a.beatPosition)
			);
	}
	return null;
}
function stepFor(segment: MusicalTimingSegment, mode: MusicalGridMode) {
	return mode === 'beat' ? 1 : segment.beatsPerBar * (mode === 'phrase' ? segment.phraseBars : 1);
}
export function musicalGridPoints(
	map: MusicalTimingMap | undefined,
	options: {
		fromSeconds: number;
		toSeconds: number;
		mode: MusicalGridMode;
		limit?: number;
	}
): MusicalGridPoint[] {
	if (
		!map ||
		!Number.isFinite(options.fromSeconds) ||
		!Number.isFinite(options.toSeconds) ||
		options.toSeconds < options.fromSeconds
	)
		return [];
	const result: MusicalGridPoint[] = [];
	const limit = Math.max(0, Math.min(10000, Math.floor(options.limit ?? 2000)));
	for (const segment of map.segments) {
		if (segment.review !== 'confirmed') continue;
		const step = stepFor(segment, options.mode);
		for (let i = 1; i < segment.anchors.length; i++) {
			const a = segment.anchors[i - 1],
				b = segment.anchors[i];
			const lo = Math.max(a.timeSeconds, options.fromSeconds),
				hi = Math.min(b.timeSeconds, options.toSeconds);
			if (lo > hi) continue;
			const beatLo =
				a.beatPosition +
				((lo - a.timeSeconds) * (b.beatPosition - a.beatPosition)) /
					(b.timeSeconds - a.timeSeconds);
			for (
				let beat = Math.ceil((beatLo - 1e-9) / step) * step;
				beat <= b.beatPosition + 1e-9;
				beat += step
			) {
				const time = musicalTimeAtBeat(segment, beat);
				if (time === null || time > hi + 1e-9) break;
				if (result.some((p) => p.segmentId === segment.id && p.beatPosition === beat)) continue;
				if (result.length >= limit) return result;
				result.push({
					timeSeconds: time,
					beatPosition: beat,
					segmentId: segment.id,
					kind: options.mode
				});
			}
		}
	}
	return result;
}
/** Nearest reviewed cue, or nearest grid point only inside the current confirmed segment. */
export function snapMusicalTime(
	map: MusicalTimingMap | undefined,
	timeSeconds: number,
	mode: MusicalGridMode | 'cue',
	fps = 30
): MusicalSnapTarget | null {
	if (!map || !Number.isFinite(timeSeconds) || !Number.isFinite(fps) || fps <= 0) return null;
	const points: Array<{
		timeSeconds: number;
		kind: MusicalGridMode | 'cue';
		segmentId?: string;
		markerId?: string;
		beatPosition?: number;
	}> = [];
	if (mode === 'cue') {
		for (const marker of map.markers)
			if (marker.review === 'confirmed')
				points.push({
					timeSeconds: marker.timeSeconds,
					kind: 'cue',
					markerId: marker.id
				});
	} else {
		for (const segment of map.segments) {
			if (
				segment.review !== 'confirmed' ||
				timeSeconds < segment.anchors[0].timeSeconds ||
				timeSeconds > segment.anchors.at(-1)!.timeSeconds
			)
				continue;
			const step = stepFor(segment, mode);
			for (let i = 1; i < segment.anchors.length; i++) {
				const a = segment.anchors[i - 1],
					b = segment.anchors[i];
				if (timeSeconds < a.timeSeconds || timeSeconds > b.timeSeconds) continue;
				const beat =
					a.beatPosition +
					((timeSeconds - a.timeSeconds) * (b.beatPosition - a.beatPosition)) /
						(b.timeSeconds - a.timeSeconds);
				for (const snapped of new Set([
					Math.floor(beat / step) * step,
					Math.ceil(beat / step) * step
				])) {
					const time = musicalTimeAtBeat(segment, snapped);
					if (time !== null)
						points.push({
							timeSeconds: time,
							beatPosition: snapped,
							segmentId: segment.id,
							kind: mode
						});
				}
			}
		}
	}
	const point = points.sort(
		(a, b) =>
			Math.abs(a.timeSeconds - timeSeconds) - Math.abs(b.timeSeconds - timeSeconds) ||
			a.timeSeconds - b.timeSeconds
	)[0];
	if (!point) return null;
	const targetFrame = Math.round(point.timeSeconds * fps),
		frameTimeSeconds = targetFrame / fps;
	return {
		...point,
		targetFrame,
		frameTimeSeconds,
		errorSeconds: frameTimeSeconds - point.timeSeconds
	};
}
