// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { AssetProvenanceRef } from '../../dj-mix/provenance';
import { djMixDuration, type DjMixDraft, type DjMixVisualRegion } from '../../dj-mix/contracts';
import { productionDuration } from '../../dj-mix/production';
import { transitionTiming } from '../../dj-mix/transition-timing';

export interface DjMixMediaAsset {
	id: string;
	label: string;
	kind: 'image' | 'video';
	filePath: string;
	sha256: string;
	byteLength: number;
	width?: number;
	height?: number;
	sourceDurationSeconds?: number;
	provenanceRefs?: AssetProvenanceRef[];
}

export function mediaStreamUrl(path: string): string {
	return `/api/compilation/stream?path=${encodeURIComponent(path)}`;
}

export function mediaOffsetAt(region: DjMixVisualRegion, time: number, duration?: number): number {
	const sourceDuration = duration ?? region.sourceDurationSeconds ?? 0;
	const elapsed = Math.max(0, time - region.startSeconds);
	const offset = region.inSeconds + elapsed;
	if (sourceDuration <= 0) return offset;
	if (region.loop) return offset % sourceDuration;
	return Math.min(offset, Math.max(0, sourceDuration - 0.001));
}

export function visualCoverage(
	regions: readonly Pick<DjMixVisualRegion, 'startSeconds' | 'endSeconds'>[],
	duration: number
): number {
	let end = 0;
	let covered = 0;
	for (const region of [...regions].sort((a, b) => a.startSeconds - b.startSeconds)) {
		const start = Math.max(end, Math.max(0, region.startSeconds));
		const next = Math.min(duration, region.endSeconds);
		covered += Math.max(0, next - start);
		end = Math.max(end, next);
	}
	return duration > 0 ? Math.min(1, covered / duration) : 0;
}

export function defaultRegions(draft: DjMixDraft): DjMixVisualRegion[] {
	if (draft.visual?.regions?.length) return draft.visual.regions;
	const last = draft.audio.sources.at(-1);
	const duration = last ? last.startOffsetSeconds + last.durationSeconds : 0;
	return duration > 0
		? [
				{
					id: 'visual-master',
					startSeconds: 0,
					endSeconds: duration,
					kind: 'color',
					inSeconds: 0,
					fit: 'cover',
					loop: true,
					card: 'none'
				}
			]
		: [];
}

/** Keep cuts tiled and transitions within the adjacent clip durations. */
export function normalizeCuts(regions: DjMixVisualRegion[]): DjMixVisualRegion[] {
	return regions.map((region, i) => {
		const copy = { ...region };
		const next = regions[i + 1];
		if (!next) delete copy.transitionToNext;
		else if (copy.transitionToNext) {
			copy.transitionToNext = {
				...copy.transitionToNext,
				durationSeconds: Math.max(
					0,
					Math.min(
						5,
						copy.transitionToNext.durationSeconds,
						copy.endSeconds - copy.startSeconds,
						next.endSeconds - next.startSeconds
					)
				)
			};
		}
		return copy;
	});
}

export function assignMedia(region: DjMixVisualRegion, asset: DjMixMediaAsset): DjMixVisualRegion {
	if (asset.kind === 'video' && !(asset.sourceDurationSeconds && asset.sourceDurationSeconds > 0)) {
		throw new Error(
			'Video duration has not been measured. Import the source again before assigning it.'
		);
	}
	return {
		...region,
		kind: asset.kind,
		filePath: asset.filePath,
		sha256: asset.sha256,
		byteLength: asset.byteLength,
		provenanceRefs: asset.provenanceRefs,
		sourceDurationSeconds: asset.sourceDurationSeconds ?? region.endSeconds - region.startSeconds,
		inSeconds: 0
	};
}

export function splitVisual(
	regions: DjMixVisualRegion[],
	id: string,
	at: number,
	newId: string,
	fps = 30
): DjMixVisualRegion[] {
	const i = regions.findIndex((region) => region.id === id);
	const region = regions[i];
	if (
		!region ||
		at < region.startSeconds + 1 / fps - 1e-8 ||
		at > region.endSeconds - 1 / fps + 1e-8
	) {
		throw new Error('Place the playhead inside the selected region to split it.');
	}
	const first = { ...region, endSeconds: at };
	delete first.transitionToNext;
	const second = {
		...region,
		id: newId,
		startSeconds: at,
		inSeconds: region.kind === 'video' ? mediaOffsetAt(region, at) : 0
	};
	return normalizeCuts([...regions.slice(0, i), first, second, ...regions.slice(i + 1)]);
}

export function moveVisual(
	regions: DjMixVisualRegion[],
	id: string,
	delta: -1 | 1
): DjMixVisualRegion[] {
	const result = regions.map((region) => ({ ...region }));
	const i = result.findIndex((region) => region.id === id);
	const j = i + delta;
	if (i < 0 || j < 0 || j >= result.length) return result;
	const lengths = new Map(
		result.map((region) => [region.id, region.endSeconds - region.startSeconds])
	);
	[result[i], result[j]] = [result[j], result[i]];
	let cursor = 0;
	for (const region of result) {
		region.startSeconds = cursor;
		cursor += lengths.get(region.id) ?? 0;
		region.endSeconds = cursor;
	}
	return normalizeCuts(result);
}

export function removeVisual(regions: DjMixVisualRegion[], id: string): DjMixVisualRegion[] {
	const result = regions.map((region) => ({ ...region }));
	const i = result.findIndex((region) => region.id === id);
	if (i < 0) return result;
	if (result.length === 1) {
		const region = result[0];
		return [
			{
				id: region.id,
				startSeconds: region.startSeconds,
				endSeconds: region.endSeconds,
				kind: 'color',
				inSeconds: 0,
				fit: 'cover',
				loop: true,
				card: region.card
			}
		];
	}
	if (i > 0) result[i - 1].endSeconds = result[i].endSeconds;
	else result[1].startSeconds = 0;
	result.splice(i, 1);
	return normalizeCuts(result);
}

export function moveCut(
	regions: DjMixVisualRegion[],
	id: string,
	edge: 'start' | 'end',
	value: number,
	fps = 30
): DjMixVisualRegion[] {
	const result = regions.map((region) => ({ ...region }));
	const i = result.findIndex((region) => region.id === id);
	const region = result[i];
	if (!region || !Number.isFinite(value)) throw new Error('Enter a valid cut time.');
	if (edge === 'start') {
		const previous = result[i - 1];
		if (!previous) throw new Error('The first region starts at zero.');
		if (
			value < previous.startSeconds + 1 / fps - 1e-8 ||
			value > region.endSeconds - 1 / fps + 1e-8
		)
			throw new Error('The cut must leave both adjacent regions at least one frame long.');
		previous.endSeconds = value;
		region.startSeconds = value;
	} else {
		const next = result[i + 1];
		if (!next) throw new Error('The final region ends with the master recording.');
		if (value < region.startSeconds + 1 / fps - 1e-8 || value > next.endSeconds - 1 / fps + 1e-8)
			throw new Error('The cut must leave both adjacent regions at least one frame long.');
		region.endSeconds = value;
		next.startSeconds = value;
	}
	return normalizeCuts(result);
}

/** Place the selected transition on one reviewed recording cue using the shared cut clock. */
export function transitionOnConfirmedCue(
	regions: DjMixVisualRegion[],
	id: string,
	cue: { timeSeconds: number; review: 'candidate' | 'confirmed' },
	align: 'start' | 'midpoint' | 'end',
	fps = 30
): DjMixVisualRegion[] {
	if (cue.review !== 'confirmed')
		throw new Error('Review this cue against the recording before using it for a transition.');
	if (!Number.isFinite(cue.timeSeconds) || !Number.isFinite(fps) || fps <= 0)
		throw new Error('Enter a valid cue time and output frame rate.');
	const selected = regions.find((region) => region.id === id);
	if (!selected?.transitionToNext || selected.transitionToNext.type === 'none')
		throw new Error('Choose a transition style before placing it on a cue.');
	const frameTime = Math.round(cue.timeSeconds * fps) / fps;
	const moved = moveCut(regions, id, 'end', frameTime, fps);
	return moved.map((region) =>
		region.id === id
			? { ...region, transitionToNext: { ...region.transitionToNext!, align } }
			: region
	);
}

export interface PreviewVisualLayer {
	region: DjMixVisualRegion;
	timeOrigin: number;
	opacity: number;
}
/** Same aligned overlap and source origin as export. Non-fade transitions preview as cuts. */
export function previewVisualLayers(
	regions: DjMixVisualRegion[],
	time: number,
	fps = 30
): PreviewVisualLayer[] {
	const origin = (i: number) => {
		const previous = regions[i - 1]?.transitionToNext;
		return (
			regions[i].startSeconds -
			(previous && previous.type !== 'none'
				? transitionTiming(
						regions[i].startSeconds,
						previous.durationSeconds,
						previous.align ?? 'start',
						fps
					).incomingPre
				: 0)
		);
	};
	for (let i = 0; i < regions.length - 1; i++) {
		const tr = regions[i].transitionToNext;
		if (!tr || tr.type !== 'fade' || tr.durationSeconds <= 0) continue;
		const timing = transitionTiming(
			regions[i].endSeconds,
			tr.durationSeconds,
			tr.align ?? 'start',
			fps
		);
		if (time >= timing.startSeconds && time < timing.endSeconds) {
			const progress = Math.max(0, Math.min(1, (time - timing.startSeconds) / tr.durationSeconds));
			return [
				{ region: regions[i], timeOrigin: origin(i), opacity: 1 },
				{
					region: regions[i + 1],
					timeOrigin: origin(i + 1),
					opacity: progress
				}
			];
		}
	}
	const i = regions.findIndex(
		(r, i) =>
			time >= r.startSeconds &&
			(time < r.endSeconds || (i === regions.length - 1 && time === r.endSeconds))
	);
	return i < 0 ? [] : [{ region: regions[i], timeOrigin: origin(i), opacity: 1 }];
}

/** A fitted timeline is exactly the viewport width, including hour-long recordings. */
export function timelineLayout(duration: number, viewportWidth: number, zoom = 1) {
	const safeDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
	const viewport = Number.isFinite(viewportWidth) ? Math.max(1, viewportWidth) : 1;
	const safeZoom = Number.isFinite(zoom) ? Math.max(1, Math.min(2048, zoom)) : 1;
	const width = viewport * safeZoom;
	return {
		width,
		viewport,
		zoom: safeZoom,
		pixelsPerSecond: safeDuration > 0 ? width / safeDuration : 0
	};
}

/** Keep the visible playhead anchored while zooming; otherwise anchor viewport center. */
export function timelineZoomScroll(
	duration: number,
	viewport: number,
	oldZoom: number,
	nextZoom: number,
	scrollLeft: number,
	playhead: number
) {
	const previous = timelineLayout(duration, viewport, oldZoom);
	const next = timelineLayout(duration, viewport, nextZoom);
	if (duration <= 0 || next.zoom === 1) return 0;
	const left = Math.max(0, Math.min(previous.width - previous.viewport, scrollLeft));
	const playheadX = Math.max(0, Math.min(duration, playhead)) * previous.pixelsPerSecond;
	const anchor =
		playheadX >= left && playheadX <= left + previous.viewport
			? playheadX
			: left + previous.viewport / 2;
	const screenX = anchor - left;
	return Math.max(
		0,
		Math.min(next.width - next.viewport, (anchor / previous.width) * next.width - screenX)
	);
}

/** Adaptive ticks leave enough room for timecodes and always show the recording end. */
export function timelineTicks(duration: number, width: number): number[] {
	if (!(duration > 0) || !Number.isFinite(duration)) return [0];
	const wanted = duration / Math.max(1, Math.floor(width / 100));
	const intervals = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200];
	const step = intervals.find((value) => value >= wanted) ?? Math.ceil(wanted / 3600) * 3600;
	const ticks: number[] = [0];
	for (let value = step; value < duration && ticks.length < 500; value += step) {
		if (((duration - value) / duration) * width >= 82) ticks.push(value);
	}
	ticks.push(duration);
	return ticks;
}

/** Bucket extrema preserve short transients and the final sample in the overview. */
export function waveformOverviewPoints(values: [number, number][], points = 900): string {
	if (!values.length) return '';
	const count = Math.min(values.length, Math.max(2, Math.floor(points)));
	const output: string[] = [];
	for (let index = 0; index < count; index++) {
		const from = Math.floor((index * values.length) / count);
		const until = Math.floor(((index + 1) * values.length) / count);
		let min = 0,
			max = 0;
		for (let bin = from; bin < until; bin++) {
			if (Number.isFinite(values[bin][0])) min = Math.min(min, values[bin][0]);
			if (Number.isFinite(values[bin][1])) max = Math.max(max, values[bin][1]);
		}
		const x = ((index / Math.max(1, count - 1)) * 1000).toFixed(2);
		output.push(`${x},${22 - max * 20} ${x},${22 - min * 20}`);
	}
	return output.join(' ');
}

/** Page only when the playing cursor reaches the edge; this never changes playback time. */
export function timelineFollowScroll(
	duration: number,
	viewport: number,
	zoom: number,
	scrollLeft: number,
	playhead: number
): number {
	const layout = timelineLayout(duration, viewport, zoom);
	const left = Math.max(0, Math.min(layout.width - layout.viewport, scrollLeft));
	if (layout.zoom === 1 || !Number.isFinite(playhead) || playhead < 0 || playhead > duration)
		return left;
	const x = playhead * layout.pixelsPerSecond;
	if (x >= left + layout.viewport * 0.08 && x <= left + layout.viewport * 0.92) return left;
	return Math.max(0, Math.min(layout.width - layout.viewport, x - layout.viewport * 0.15));
}
/** Local layout preferences are bounded and never become project edits. */
export function djMixPanelHeight(value: number, available: number, minimum = 150): number {
	return Math.max(
		minimum,
		Math.min(Math.max(minimum, available), Number.isFinite(value) ? value : minimum)
	);
}

/** Temporal picture presence, not opaque/full-aperture coverage or approval.
 * Alpha assets, logos, partial frames and fades still need a rendered proof.
 */
export function scheduledPictureCoverage(draft: DjMixDraft | null) {
	const recordingDuration = draft ? djMixDuration(draft) : 0;
	const pre = draft?.production?.program.prerollSeconds ?? 0;
	const duration = productionDuration(draft?.production, recordingDuration);
	type Interval = { startSeconds: number; endSeconds: number; clock: 'recording' | 'program' };
	const legacy: Interval[] = (draft?.visual?.regions ?? [])
		.filter((r) => r.kind !== 'color' && r.filePath && r.sha256)
		.map((r) => ({ ...r, clock: 'recording' }));
	const clips = (draft?.production?.videoLayers ?? [])
		.filter((layer) => layer.enabled)
		.flatMap((layer) => layer.clips)
		.filter((clip) => clip.opacity > 0 && clip.filePath && clip.sha256);
	const intervals: Interval[] = [...legacy, ...clips];
	function summarize(clock: 'recording' | 'program', limit: number) {
		const ranges = intervals
			.map((item) => {
				const offset = item.clock === clock ? 0 : item.clock === 'recording' ? pre : -pre;
				return {
					start: Math.max(0, item.startSeconds + offset),
					end: Math.min(limit, item.endSeconds + offset)
				};
			})
			.filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
			.sort((a, b) => a.start - b.start);
		const scheduledSeconds =
			visualCoverage(
				ranges.map((range) => ({ startSeconds: range.start, endSeconds: range.end })),
				limit
			) * limit;
		return {
			durationSeconds: limit,
			scheduledSeconds,
			ratio: limit > 0 ? scheduledSeconds / limit : 0,
			backgroundOnlySeconds: Math.max(0, limit - scheduledSeconds)
		};
	}
	return {
		recording: summarize('recording', recordingDuration),
		program: summarize('program', duration),
		enabledProductionClipCount: clips.length
	};
}
