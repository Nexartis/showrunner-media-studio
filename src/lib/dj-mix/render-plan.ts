// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import type { AssetProvenanceRef } from './provenance';

import { compileDjMixBranding } from './branding.ts';
import {
	djMixDraftSchema,
	djMixDuration,
	type DjMixDraft,
	type DjMixVisualFit,
	type DjMixVisualKind,
	type DjMixVisualTransitionType
} from './contracts.ts';
import { compileDjMixFinishingPlan } from './finishing-profile.ts';
import type { FinishingOverlay, FinishingProfile } from '../finishing/contracts.ts';
import { productionDuration, type DjMixProduction } from './production.ts';

export const DJ_MIX_RENDER_PLAN_SCHEMA = 'aimvs-dj-mix-render-plan/v1';

const MIX_ID_PATTERN = /^[a-z0-9][a-z0-9-]{2,80}$/u;

export interface DjMixRenderPlan {
	schema: typeof DJ_MIX_RENDER_PLAN_SCHEMA;
	mixId: string;
	sourceRevision?: { projectId: string; revision: number; sha256: string };
	title: string;
	artist: string;
	storyPlan?: DjMixDraft['storyPlan'];
	encodedAssembly?: DjMixDraft['encodedAssembly'];
	durationSeconds: number;
	production?: DjMixProduction;
	clock?: {
		recordingDurationSeconds: number;
		recordingZeroProgramSeconds: number;
		programDurationSeconds: number;
	};
	audio: {
		joinMode: 'concat' | 'crossfade';
		normalize?: boolean;
		crossfadeSeconds: number;
		sources: Array<{
			id: string;
			filePath: string;
			sha256: string;
			byteLength?: number;
			durationSeconds: number;
			startOffsetSeconds: number;
		}>;
		loudnessTargetLufs: number;
		targetStandard: 'streaming' | 'broadcast-tv';
	};
	video: {
		width: number;
		height: number;
		fps: number;
		background: { kind: 'color'; color: string };
		visualRegions: Array<{
			id: string;
			storyBeatId?: string;
			trackIndex?: number;
			startSeconds: number;
			endSeconds: number;
			kind: DjMixVisualKind;
			filePath?: string;
			sha256?: string;
			provenanceRefs?: AssetProvenanceRef[];
			fit: DjMixVisualFit;
			loop: boolean;
			inSeconds: number;
			transitionToNext?: {
				type: DjMixVisualTransitionType;
				align?: 'start' | 'midpoint' | 'end';
				durationSeconds: number;
			};
			card: 'track' | 'none';
		}>;
		stationBug: {
			filePath: string;
			position: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
			height: number;
			opacity: number;
		} | null;
		watermark: {
			text: string;
			position: 'top-right';
			primaryColor: string;
			accentColor: string;
		} | null;
		finishing: { profile: FinishingProfile; overlays: FinishingOverlay[] };
		reactivity?: NonNullable<DjMixDraft['visual']>['reactivity'];
	};
	overlays: Array<{
		trackIndex: number;
		startSeconds: number;
		endSeconds: number;
		lines: string[];
		style: 'clean' | 'panel' | 'edge';
		position: 'bottom-left';
		primaryColor: string;
		accentColor: string;
	}>;
	chapters: Array<{
		index: number;
		startSeconds: number;
		endSeconds: number;
		title: string;
	}>;
	output: {
		encoder: 'mac-hardware-h264' | 'software-h264';
		videoBitrate: string;
		preset: 'landscape' | 'vertical' | 'square';
	};
}

export interface CompileDjMixRenderPlanOptions {
	mixId?: string;
	sourceRevision?: { projectId: string; revision: number; sha256: string };
}

function assertMixId(mixId: string): string {
	if (typeof mixId !== 'string' || !MIX_ID_PATTERN.test(mixId)) {
		throw new Error(
			`Mix id must match ${MIX_ID_PATTERN.source} (received ${String(mixId)}) (dj_mix_render_mix_id_invalid)`
		);
	}
	return mixId;
}

function deriveMixId(parsed: DjMixDraft): string {
	const digest = createHash('sha256').update(JSON.stringify(parsed)).digest('hex');
	return `aimvs-dj-mix-${digest.slice(0, 32)}`;
}

export function compileDjMixRenderPlan(
	draft: DjMixDraft,
	options: CompileDjMixRenderPlanOptions = {}
): DjMixRenderPlan {
	const parsed = djMixDraftSchema.parse(draft);
	const branding = compileDjMixBranding(parsed);
	const finishing = compileDjMixFinishingPlan(parsed);
	const preroll = parsed.production?.program.prerollSeconds ?? 0;
	if (parsed.production) {
		for (const overlay of finishing.overlays) {
			overlay.timing.startSeconds += preroll;
			if (overlay.timing.endSeconds !== undefined) overlay.timing.endSeconds += preroll;
			for (const frame of overlay.keyframes ?? []) frame.timeSeconds += preroll;
		}
	}
	const mixId = options.mixId === undefined ? deriveMixId(parsed) : assertMixId(options.mixId);
	const loudnessTargetLufs =
		parsed.audio.targetStandard === 'broadcast-tv' ? -23 : parsed.audio.loudnessTargetLufs;

	const trackIndexById = new Map(parsed.tracks.map((track) => [track.id, track.index] as const));
	const cardByTrackIndex = new Map(
		branding.trackCards.map((card) => [card.trackIndex, card] as const)
	);

	const visualRegions: DjMixRenderPlan['video']['visualRegions'] = (
		parsed.visual?.regions ?? []
	).map((region) => {
		let trackIndex: number | undefined;
		if (region.trackId !== undefined) {
			trackIndex = trackIndexById.get(region.trackId);
			if (trackIndex === undefined) {
				throw new Error(
					`Visual region ${region.id} references unknown track ${region.trackId} (dj_mix_visual_track_unknown)`
				);
			}
		}

		return {
			id: region.id,
			...(region.storyBeatId ? { storyBeatId: region.storyBeatId } : {}),
			...(trackIndex !== undefined ? { trackIndex } : {}),
			startSeconds: region.startSeconds,
			endSeconds: region.endSeconds,
			kind: region.kind,
			...(region.filePath !== undefined ? { filePath: region.filePath } : {}),
			...(region.sha256 !== undefined ? { sha256: region.sha256 } : {}),
			...(region.provenanceRefs?.length ? { provenanceRefs: region.provenanceRefs } : {}),
			fit: region.fit,
			loop: region.loop,
			inSeconds: region.inSeconds,
			...(region.transitionToNext !== undefined
				? {
						transitionToNext: {
							type: region.transitionToNext.type,
							...(region.transitionToNext.align && region.transitionToNext.align !== 'start'
								? { align: region.transitionToNext.align }
								: {}),
							durationSeconds: region.transitionToNext.durationSeconds
						}
					}
				: {}),
			card: region.card
		};
	});

	const overlays: DjMixRenderPlan['overlays'] =
		visualRegions.length > 0
			? visualRegions.flatMap((region): DjMixRenderPlan['overlays'] => {
					if (region.card !== 'track' || region.trackIndex === undefined) return [];
					const card = cardByTrackIndex.get(region.trackIndex);
					if (!card) return [];
					return [
						{
							trackIndex: card.trackIndex,
							startSeconds: region.startSeconds,
							endSeconds: region.endSeconds,
							lines: card.lines,
							style: card.style,
							position: branding.lowerThird.anchor,
							primaryColor: card.primaryColor,
							accentColor: card.accentColor
						}
					];
				})
			: branding.trackCards.map((card) => ({
					trackIndex: card.trackIndex,
					startSeconds: card.startSeconds,
					endSeconds: card.endSeconds,
					lines: card.lines,
					style: card.style,
					position: branding.lowerThird.anchor,
					primaryColor: card.primaryColor,
					accentColor: card.accentColor
				}));

	const stationBug: DjMixRenderPlan['video']['stationBug'] = parsed.branding.stationBug
		? {
				filePath: parsed.branding.stationBug.filePath,
				position: parsed.branding.stationBug.position,
				height: parsed.branding.stationBug.height,
				opacity: parsed.branding.stationBug.opacity ?? 1
			}
		: null;

	return {
		schema: DJ_MIX_RENDER_PLAN_SCHEMA,
		mixId,
		...(options.sourceRevision ? { sourceRevision: options.sourceRevision } : {}),
		title: parsed.title,
		artist: parsed.artist,
		...(parsed.storyPlan ? { storyPlan: parsed.storyPlan } : {}),
		...(parsed.encodedAssembly ? { encodedAssembly: parsed.encodedAssembly } : {}),
		durationSeconds: productionDuration(parsed.production, djMixDuration(parsed)),
		...(parsed.production
			? {
					production: parsed.production,
					clock: {
						recordingDurationSeconds: djMixDuration(parsed),
						recordingZeroProgramSeconds: preroll,
						programDurationSeconds: productionDuration(parsed.production, djMixDuration(parsed))
					}
				}
			: {}),
		audio: {
			joinMode: parsed.audio.joinMode,
			normalize: parsed.audio.normalize,
			crossfadeSeconds: parsed.audio.crossfadeSeconds,
			sources: parsed.audio.sources.map((source) => ({
				id: source.id,
				filePath: source.filePath,
				sha256: source.sha256,
				byteLength: source.byteLength,
				durationSeconds: source.durationSeconds,
				startOffsetSeconds: source.startOffsetSeconds
			})),
			loudnessTargetLufs,
			targetStandard: parsed.audio.targetStandard
		},
		video: {
			width: parsed.output.width,
			height: parsed.output.height,
			fps: parsed.output.fps,
			background: {
				kind: 'color',
				color: parsed.visual?.background?.color ?? parsed.branding.primaryColor
			},
			visualRegions,
			stationBug,
			watermark: branding.watermark
				? {
						text: branding.watermark.text,
						position: branding.watermark.position,
						primaryColor: branding.watermark.primaryColor,
						accentColor: branding.watermark.accentColor
					}
				: null,
			finishing,
			...(parsed.visual?.reactivity ? { reactivity: parsed.visual.reactivity } : {})
		},
		overlays: overlays.map((overlay) => ({
			...overlay,
			startSeconds: overlay.startSeconds + preroll,
			endSeconds: overlay.endSeconds + preroll
		})),
		chapters: (parsed.output.chapters ? parsed.tracks : []).map((track) => ({
			index: track.index,
			startSeconds: track.startSeconds + preroll,
			endSeconds: track.endSeconds + preroll,
			title: `${track.index}. ${track.artist} — ${track.title}`
		})),
		output: {
			encoder: parsed.output.encoder,
			videoBitrate: parsed.output.videoBitrate,
			preset: parsed.output.preset
		}
	};
}
