// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { djMixDuration, type DjMixDraft } from './contracts.ts';
import { productionDuration, productionProgramSeconds } from './production.ts';

type Range = { startFrame: number; endFrameExclusive: number };
type SourceSpan = Range & {
	id: string;
	layerId: string | null;
	sha256: string | null;
	sourceStartSeconds: number;
	sourceEndSeconds: number;
};

function mergeRanges(ranges: Range[]): Range[] {
	const result: Range[] = [];
	for (const range of [...ranges].sort((a, b) => a.startFrame - b.startFrame)) {
		const prior = result.at(-1);
		if (prior && range.startFrame <= prior.endFrameExclusive)
			prior.endFrameExclusive = Math.max(prior.endFrameExclusive, range.endFrameExclusive);
		else result.push({ ...range });
	}
	return result;
}

function gaps(ranges: Range[], startFrame: number, endFrameExclusive: number): Range[] {
	const result: Range[] = [];
	let cursor = startFrame;
	for (const range of ranges) {
		if (range.endFrameExclusive <= cursor || range.startFrame >= endFrameExclusive) continue;
		if (range.startFrame > cursor)
			result.push({ startFrame: cursor, endFrameExclusive: range.startFrame });
		cursor = Math.max(cursor, Math.min(endFrameExclusive, range.endFrameExclusive));
	}
	if (cursor < endFrameExclusive) result.push({ startFrame: cursor, endFrameExclusive });
	return result;
}

/** Structural native-video coverage. Pixel motion, occlusion and story approval need picture review. */
export function compileDjMixMotionCoverage(draft: DjMixDraft) {
	const fps = draft.output.fps;
	const recordingSeconds = djMixDuration(draft);
	const programmeFrames = Math.round(productionDuration(draft.production, recordingSeconds) * fps);
	const pre = draft.production?.program.prerollSeconds ?? 0;
	const spans: SourceSpan[] = [];
	const risks: Array<{ id: string; layerId: string | null; reason: string }> = [];
	const sourceUses = new Map<string, string[]>();
	function video(
		clip: {
			id: string;
			sha256?: string;
			startSeconds: number;
			endSeconds: number;
			sourceDurationSeconds?: number;
			inSeconds: number;
			loop: boolean;
		},
		startSeconds: number,
		layerId: string | null,
		fullFrame: boolean
	) {
		if (clip.sha256) {
			const uses = sourceUses.get(clip.sha256) ?? [];
			uses.push(clip.id);
			sourceUses.set(clip.sha256, uses);
		}
		if (clip.loop) risks.push({ id: clip.id, layerId, reason: 'repeated_source_playback' });
		if (clip.sourceDurationSeconds === undefined) {
			risks.push({ id: clip.id, layerId, reason: 'native_duration_unknown' });
			return;
		}
		const startFrame = Math.max(0, Math.round(startSeconds * fps));
		const requestedEnd = Math.min(
			programmeFrames,
			Math.round((startSeconds + clip.endSeconds - clip.startSeconds) * fps)
		);
		const availableFrames = Math.max(
			0,
			Math.floor((clip.sourceDurationSeconds - clip.inSeconds) * fps + 1e-6)
		);
		const endFrameExclusive = Math.min(requestedEnd, startFrame + availableFrames);
		if (endFrameExclusive < requestedEnd)
			risks.push({ id: clip.id, layerId, reason: 'range_exceeds_first_source_pass' });
		if (!fullFrame) {
			risks.push({ id: clip.id, layerId, reason: 'partial_or_translucent_video_layer' });
			return;
		}
		if (endFrameExclusive > startFrame) {
			spans.push({
				id: clip.id,
				layerId,
				sha256: clip.sha256 ?? null,
				startFrame,
				endFrameExclusive,
				sourceStartSeconds: clip.inSeconds,
				sourceEndSeconds: clip.inSeconds + (endFrameExclusive - startFrame) / fps
			});
		}
	}
	for (const region of draft.visual?.regions ?? []) {
		if (region.kind === 'video') video(region, region.startSeconds + pre, null, true);
	}
	const production = draft.production;
	for (const layer of production?.videoLayers ?? []) {
		if (!layer.enabled) continue;
		for (const clip of layer.clips) {
			if (clip.kind !== 'video') continue;
			const fullFrame =
				clip.fit === 'cover' &&
				clip.width >= 1 &&
				clip.height >= 1 &&
				Math.abs(clip.x - 0.5) <= (clip.width - 1) / 2 &&
				Math.abs(clip.y - 0.5) <= (clip.height - 1) / 2 &&
				clip.opacity === 1 &&
				clip.keyframes.every(
					(point) =>
						Math.abs(point.x - 0.5) <= (clip.width - 1) / 2 &&
						Math.abs(point.y - 0.5) <= (clip.height - 1) / 2
				);
			video(
				clip,
				productionProgramSeconds(production!, clip.startSeconds, clip.clock),
				layer.id,
				fullFrame
			);
		}
	}
	const ranges = mergeRanges(spans);
	const uncovered = gaps(ranges, 0, programmeFrames);
	const uncoveredFrames = uncovered.reduce(
		(total, range) => total + range.endFrameExclusive - range.startFrame,
		0
	);
	return {
		schema: 'aimvs-dj-mix-motion-coverage/v1' as const,
		fps,
		programmeFrames,
		firstPassVideoFrames: programmeFrames - uncoveredFrames,
		uncoveredFrames,
		firstPassCoverage: programmeFrames ? (programmeFrames - uncoveredFrames) / programmeFrames : 0,
		completeFirstPassVideoCoverage: programmeFrames > 0 && uncoveredFrames === 0,
		spans,
		uncoveredRanges: uncovered,
		repeatedVideoSources: [...sourceUses]
			.filter(([, ids]) => ids.length > 1)
			.map(([sha256, ids]) => ({ sha256, ids })),
		risks,
		chapters: draft.tracks.map((track) => {
			const startFrame = Math.round((track.startSeconds + pre) * fps);
			const endFrameExclusive = Math.round((track.endSeconds + pre) * fps);
			const missing = gaps(ranges, startFrame, endFrameExclusive);
			return {
				trackId: track.id,
				startFrame,
				endFrameExclusive,
				uncoveredRanges: missing,
				uncoveredFrames: missing.reduce(
					(total, range) => total + range.endFrameExclusive - range.startFrame,
					0
				)
			};
		}),
		review: {
			contentMotionVerified: false as const,
			compositionUniquenessVerified: false as const,
			meaning:
				'Full-frame first-pass video source intervals before compositing. Inspect picture motion, image overlays, fades, transitions, identity and story separately.'
		}
	};
}
