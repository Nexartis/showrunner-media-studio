// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { brandingLinesForTrack } from './branding.ts';
import { djMixDuration, type DjMixDraft, type DjMixTrack } from './contracts.ts';
import type {
	AttributionStylePreset,
	BarOverlay,
	FinishingOverlay,
	FinishingProfile,
	OverlayTiming,
	TextOverlay
} from '../finishing/contracts.ts';

export interface DjMixFinishingPlan {
	profile: FinishingProfile;
	overlays: FinishingOverlay[];
}

const PROFILE_ID = 'aimvs-dj-mix';
const PROFILE_REVISION = '1';
const TRACK_FADE_SECONDS = 0.3;
const WATERMARK_FADE_SECONDS = 0.2;
const TRACK_MARGIN = 0.045;
const WATERMARK_MARGIN = 0.03;
const BAR_WIDTH = 8;
const BAR_HEIGHT_BASE = 40;
const BAR_HEIGHT_PER_LINE = 36;
const BAR_HEIGHT_MAX = 160;
const BAR_MARGIN = 0.045;
const BAR_X = 0.045;
const BAR_OPACITY = 0.95;
const TRACK_FONT_RATIO = 0.055;
const WATERMARK_FONT_RATIO = 0.04;

const STYLE_PRESETS: Record<'clean' | 'panel' | 'edge', AttributionStylePreset> = {
	clean: 'clean',
	panel: 'black-panel',
	edge: 'lower-edge'
};

const SAFE_AREAS: Record<DjMixDraft['output']['preset'], FinishingProfile['safeArea']> = {
	landscape: 'broadcast',
	vertical: 'tiktok',
	square: 'reels'
};

function clamp(value: number, minimum: number, maximum: number): number {
	return Math.min(maximum, Math.max(minimum, value));
}

function seconds(value: number): number {
	return Math.round(value * 1e6) / 1e6;
}

function trackTiming(track: DjMixTrack): OverlayTiming {
	const windowSeconds = Math.max(0, track.endSeconds - track.startSeconds);
	const fade = seconds(Math.min(TRACK_FADE_SECONDS, windowSeconds / 2));
	return {
		startSeconds: track.startSeconds,
		endSeconds: track.endSeconds,
		fadeInSeconds: fade,
		fadeOutSeconds: fade
	};
}

function joinedWatermark(draft: DjMixDraft): string {
	return [draft.branding.stationName.trim(), draft.branding.stationTagline.trim()]
		.filter(Boolean)
		.join(' · ');
}

export function compileDjMixFinishingPlan(draft: DjMixDraft): DjMixFinishingPlan {
	const { output, branding, audio } = draft;
	const durationSeconds = djMixDuration(draft);
	const trackFontSize = clamp(Math.round(output.height * TRACK_FONT_RATIO), 28, 96);
	const watermarkFontSize = clamp(Math.round(output.height * WATERMARK_FONT_RATIO), 20, 48);
	const stylePreset = STYLE_PRESETS[branding.lowerThirdStyle];
	const timingFade = seconds(Math.min(WATERMARK_FADE_SECONDS, durationSeconds / 2));
	const watermarkText = joinedWatermark(draft);
	const overlays: FinishingOverlay[] = [];

	const regions = draft.visual?.regions;
	const cardTracks = regions?.length
		? regions.flatMap((region) => {
				const track = draft.tracks.find((candidate) => candidate.id === region.trackId);
				return region.card === 'track' && track
					? [
							{
								...track,
								startSeconds: region.startSeconds,
								endSeconds: region.endSeconds
							}
						]
					: [];
			})
		: draft.tracks;
	for (const track of cardTracks) {
		const cardId = regions?.length ? `${track.index}-${track.startSeconds}` : String(track.index);
		const lines = brandingLinesForTrack(track);
		const timing = trackTiming(track);
		if (branding.lowerThirdStyle !== 'clean') {
			const bar: BarOverlay = {
				kind: 'bar',
				id: `bar-${cardId}`,
				assetId: '',
				anchor: 'bottom-left',
				margin: BAR_MARGIN,
				x: BAR_X,
				opacity: BAR_OPACITY,
				width: BAR_WIDTH,
				height: Math.min(BAR_HEIGHT_MAX, BAR_HEIGHT_BASE + lines.length * BAR_HEIGHT_PER_LINE),
				color: branding.accentColor,
				timing: { ...timing }
			};
			overlays.push(bar);
		}
		const card: TextOverlay = {
			kind: 'text',
			id: `track-${cardId}`,
			role: 'custom',
			content: lines.join('\n'),
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: trackFontSize,
			color: '#ffffff',
			align: 'left',
			anchor: 'bottom-left',
			margin: TRACK_MARGIN,
			opacity: 1,
			stylePreset,
			timing: { ...timing }
		};
		overlays.push(card);
	}

	if (branding.watermark && watermarkText) {
		const watermark: TextOverlay = {
			kind: 'text',
			id: 'watermark',
			role: 'custom',
			content: watermarkText,
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: watermarkFontSize,
			color: branding.accentColor,
			align: 'right',
			anchor: 'top-right',
			margin: WATERMARK_MARGIN,
			opacity: 1,
			timing: {
				startSeconds: 0,
				endSeconds: durationSeconds,
				fadeInSeconds: timingFade,
				fadeOutSeconds: timingFade
			}
		};
		overlays.push(watermark);
	}

	const targetLufs = audio.targetStandard === 'broadcast-tv' ? -23 : audio.loudnessTargetLufs;
	const profile: FinishingProfile = {
		schema: 'aimvs-media-finishing/v1',
		id: PROFILE_ID,
		name: 'AIMVS DJ mix',
		revision: PROFILE_REVISION,
		frame: { width: output.width, height: output.height, fps: output.fps },
		loudness: {
			targetLufs,
			toleranceLu: 2,
			maxTruePeakDb: -2,
			standard: audio.targetStandard
		},
		safeInsets: { titleSafe: 0.8, actionSafe: 0.9 },
		safeArea: SAFE_AREAS[output.preset],
		overlays,
		video: {
			brightness: 0,
			contrast: 1,
			saturation: 1,
			blur: 0,
			grayscale: false
		},
		output: {
			preset: output.preset,
			fit: 'pad',
			normalizeAudio: audio.normalize !== false,
			autoCaptions: false,
			captionsModel: 'base',
			encoder: output.encoder
		}
	};

	return { profile, overlays };
}
