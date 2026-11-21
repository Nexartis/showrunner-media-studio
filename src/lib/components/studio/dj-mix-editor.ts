// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { AssetProvenanceRef } from '../../dj-mix/provenance';
import type { DjMixDraft, DjMixVisualRegion } from '../../dj-mix/contracts';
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

export function visualCoverage(regions: DjMixVisualRegion[], duration: number): number {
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
