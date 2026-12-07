// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { djMixDuration, type DjMixDraft, type DjMixVisualRegion } from './contracts.ts';
import { snapMusicalTime } from './musical-timing.ts';
import {
	isOpaqueFullFrameProductionClip,
	productionDuration,
	productionProgramSeconds,
	type DjMixProduction,
	type ProductionVideoClip
} from './production.ts';
import { transitionTiming } from './transition-timing.ts';

type Picture = {
	id: string;
	layerId: string | null;
	kind: DjMixVisualRegion['kind'];
	sha256: string | null;
	provenanceRefs: NonNullable<ProductionVideoClip['provenanceRefs']>;
	startFrame: number;
	endFrame: number;
	sourceInSeconds: number;
	sourceDurationSeconds: number | null;
	loop: boolean;
	fadeInFrames: number;
	fadeOutFrames: number;
	order: number;
	transitionToNext?: DjMixVisualRegion['transitionToNext'];
};
type Annotation = DjMixProduction['annotations'][number];

function placementIdentity(picture: Picture | undefined) {
	return picture
		? [
				picture.layerId,
				picture.id,
				picture.kind,
				picture.sha256,
				picture.startFrame,
				picture.endFrame,
				picture.sourceInSeconds,
				picture.sourceDurationSeconds,
				picture.loop,
				picture.fadeInFrames,
				picture.fadeOutFrames,
				picture.transitionToNext?.type,
				picture.transitionToNext?.align,
				picture.transitionToNext?.durationSeconds
			]
		: null;
}

type JoinTreatment = {
	type: 'cut' | 'layer-blend' | 'edge-fade' | 'base-transition' | 'uncovered';
	startFrame: number;
	endFrame: number;
	style?: NonNullable<DjMixVisualRegion['transitionToNext']>['type'];
};

function scheduledTreatment(
	from: Picture | undefined,
	to: Picture | undefined,
	frame: number,
	fps: number
): JoinTreatment {
	if (!from || !to) return { type: 'uncovered', startFrame: frame, endFrame: frame };
	const transition = from.transitionToNext;
	if (
		from.layerId === null &&
		to.layerId === null &&
		from.endFrame === frame &&
		to.startFrame === frame &&
		transition &&
		transition.type !== 'none'
	) {
		const timing = transitionTiming(frame / fps, transition.durationSeconds, transition.align, fps);
		if (timing.endFrame > timing.startFrame)
			return {
				type: 'base-transition',
				style: transition.type,
				startFrame: timing.startFrame,
				endFrame: timing.endFrame
			};
	}
	const fade =
		to.startFrame === frame && to.fadeInFrames > 0
			? { startFrame: frame, endFrame: Math.min(to.endFrame, frame + to.fadeInFrames) }
			: from.endFrame === frame && from.fadeOutFrames > 0
				? { startFrame: Math.max(from.startFrame, frame - from.fadeOutFrames), endFrame: frame }
				: null;
	if (!fade) return { type: 'cut', startFrame: frame, endFrame: frame };
	const sharedStart = Math.max(from.startFrame, to.startFrame, fade.startFrame);
	const sharedEnd = Math.min(from.endFrame, to.endFrame, fade.endFrame);
	return sharedStart < sharedEnd
		? { type: 'layer-blend', startFrame: sharedStart, endFrame: sharedEnd }
		: { type: 'edge-fade', ...fade };
}

function publicPicture(picture: Picture | undefined) {
	if (!picture) return null;
	return {
		id: picture.id,
		layerId: picture.layerId,
		kind: picture.kind,
		sha256: picture.sha256,
		provenanceRefs: picture.provenanceRefs,
		startFrame: picture.startFrame,
		endFrame: picture.endFrame,
		sourceInSeconds: picture.sourceInSeconds,
		sourceDurationSeconds: picture.sourceDurationSeconds,
		loop: picture.loop,
		fadeInFrames: picture.fadeInFrames,
		fadeOutFrames: picture.fadeOutFrames
	};
}

/** Frame-quantized planned picture joins, distinct from any inspection of encoded pixels. */
export function compileDjMixTransitionReview(
	draft: DjMixDraft,
	options: { offset?: number; limit?: number } = {}
) {
	const offset = options.offset ?? 0;
	const limit = options.limit ?? 64;
	if (
		!Number.isSafeInteger(offset) ||
		offset < 0 ||
		!Number.isSafeInteger(limit) ||
		limit < 1 ||
		limit > 256
	)
		throw new Error('transition_review_page_invalid');

	const fps = draft.output.fps;
	const recordingDuration = djMixDuration(draft);
	const programDuration = productionDuration(draft.production, recordingDuration);
	const programFrames = Math.round(programDuration * fps);
	const recordingZero = draft.production?.program.prerollSeconds ?? 0;
	const pictures: Picture[] = [];
	function add(
		clip: DjMixVisualRegion | ProductionVideoClip,
		startSeconds: number,
		endSeconds: number,
		layerId: string | null
	) {
		const startFrame = Math.max(0, Math.round(startSeconds * fps));
		const endFrame = Math.min(programFrames, Math.round(endSeconds * fps));
		if (endFrame <= startFrame) return;
		pictures.push({
			id: clip.id,
			layerId,
			kind: clip.kind,
			sha256: clip.sha256 ?? null,
			provenanceRefs: clip.provenanceRefs ?? [],
			startFrame,
			endFrame,
			order: pictures.length,
			sourceInSeconds: clip.inSeconds,
			sourceDurationSeconds: clip.sourceDurationSeconds ?? null,
			loop: clip.loop,
			fadeInFrames: 'fadeInSeconds' in clip ? Math.round(clip.fadeInSeconds * fps) : 0,
			fadeOutFrames: 'fadeOutSeconds' in clip ? Math.round(clip.fadeOutSeconds * fps) : 0,
			transitionToNext: 'transitionToNext' in clip ? clip.transitionToNext : undefined
		});
	}
	for (const region of draft.visual?.regions ?? []) {
		add(region, region.startSeconds + recordingZero, region.endSeconds + recordingZero, null);
	}
	let excludedLayerClips = 0;
	if (draft.production) {
		for (const layer of draft.production.videoLayers) {
			if (!layer.enabled) continue;
			for (const clip of layer.clips) {
				if (!isOpaqueFullFrameProductionClip(clip)) {
					excludedLayerClips++;
					continue;
				}
				add(
					clip,
					productionProgramSeconds(draft.production, clip.startSeconds, clip.clock),
					productionProgramSeconds(draft.production, clip.endSeconds, clip.clock),
					layer.id
				);
			}
		}
	}
	const boundaries = new Map<number, { start: Picture[]; end: Picture[] }>();
	for (const picture of pictures) {
		for (const [frame, side] of [
			[picture.startFrame, 'start'],
			[picture.endFrame, 'end']
		] as const) {
			const group = boundaries.get(frame) ?? { start: [], end: [] };
			group[side].push(picture);
			boundaries.set(frame, group);
		}
	}
	const intentions = new Map<string, Annotation>();
	for (const note of draft.production?.annotations ?? []) {
		if (note.transitionIntent) intentions.set(note.transitionIntent.binding, note);
	}
	const active = new Map<number, Picture>();
	const entries = [];
	let from: Picture | undefined;
	for (const [frame, changes] of [...boundaries].sort(([a], [b]) => a - b)) {
		for (const picture of changes.end) active.delete(picture.order);
		for (const picture of changes.start) active.set(picture.order, picture);
		const to = [...active.values()].reduce<Picture | undefined>(
			(highest, candidate) => (!highest || candidate.order > highest.order ? candidate : highest),
			undefined
		);
		if (frame > 0 && frame < programFrames && from !== to) {
			const programSeconds = frame / fps;
			const sourceTime = programSeconds - recordingZero;
			const recordingSeconds =
				sourceTime >= 0 && sourceTime < recordingDuration ? sourceTime : null;
			const binding = JSON.stringify([fps, frame, placementIdentity(from), placementIdentity(to)]);
			const saved = intentions.get(binding);
			const decision =
				saved && Math.abs(saved.startSeconds - programSeconds) < 1e-6
					? {
							id: saved.id,
							treatment: saved.transitionIntent!.treatment,
							review: saved.review,
							reason: saved.text
						}
					: null;
			const confirmedRhythm =
				recordingSeconds === null
					? null
					: {
							beat: snapMusicalTime(draft.musicalTiming, recordingSeconds, 'beat', fps),
							bar: snapMusicalTime(draft.musicalTiming, recordingSeconds, 'bar', fps),
							phrase: snapMusicalTime(draft.musicalTiming, recordingSeconds, 'phrase', fps)
						};
			const chapter =
				recordingSeconds === null
					? undefined
					: draft.tracks.find(
							(track) =>
								recordingSeconds >= track.startSeconds && recordingSeconds < track.endSeconds
						);
			const treatment = scheduledTreatment(from, to, frame, fps);
			const abruptnessDocumented =
				treatment.type === 'cut' &&
				decision?.review === 'confirmed' &&
				(decision.treatment === 'cut' || decision.treatment === 'match-cut');
			const overlapRequested =
				decision?.treatment === 'dissolve' || decision?.treatment === 'diffusion-bridge';
			const treatmentMismatch =
				overlapRequested &&
				(treatment.type === 'cut' ||
					treatment.type === 'edge-fade' ||
					treatment.type === 'uncovered');
			entries.push({
				binding,
				programFrame: frame,
				programSeconds,
				recordingSeconds,
				chapter: chapter ? { id: chapter.id, title: chapter.title } : null,
				from: publicPicture(from),
				to: publicPicture(to),
				scheduled: treatment,
				confirmedRhythm,
				decision,
				reviewNeeded:
					treatment.type === 'uncovered' ||
					decision?.review !== 'confirmed' ||
					treatmentMismatch ||
					(treatment.type === 'cut' && !abruptnessDocumented),
				abruptnessDocumented,
				treatmentMismatch
			});
			if (decision) intentions.delete(binding);
		}
		from = to;
	}
	return {
		schema: 'aimvs-dj-mix-transition-review/v1' as const,
		fps,
		programFrames,
		recordingZeroProgramSeconds: recordingZero,
		excludedLayerClips,
		encodedPictureVerified: false as const,
		totalJoins: entries.length,
		reviewNeeded: entries.filter((entry) => entry.reviewNeeded).length,
		undocumentedCuts: entries.filter(
			(entry) => entry.scheduled.type === 'cut' && !entry.abruptnessDocumented
		).length,
		staleIntentIds: [...intentions.values()].map((note) => note.id),
		offset,
		limit,
		nextOffset: offset + limit < entries.length ? offset + limit : null,
		items: entries.slice(offset, offset + limit)
	};
}

export type DjMixTransitionReview = ReturnType<typeof compileDjMixTransitionReview>;
export type DjMixTransitionItem = DjMixTransitionReview['items'][number];
