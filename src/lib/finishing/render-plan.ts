// SPDX-License-Identifier: MIT
import {
	canonicalFinishingSnapshot,
	finishingOverlayText,
	normalizeFinishingProfile,
	resolveOverlayTiming,
	type FinishingEncoder,
	type FinishingOverlay,
	type FinishingOutputPreset,
	type FinishingProfile
} from './contracts.ts';
import { safeAreaGuide } from './safe-areas.ts';

export type FinishingRenderEngine = 'native-ffmpeg' | 'wasm-ffmpeg';

export interface FinishingRenderCapability {
	engine: FinishingRenderEngine;
	supported: boolean;
	reasons: string[];
}

export interface FinishingRenderPlan {
	schema: 'aimvs-media-render-plan/v1';
	profileSnapshot: string;
	durationSeconds: number;
	frame: { preset: FinishingOutputPreset; width?: number; height?: number; fit: 'pad' | 'blur' };
	safeArea: ReturnType<typeof safeAreaGuide>;
	video: FinishingProfile['video'];
	overlays: Array<FinishingOverlay & { endSeconds: number }>;
	audio: { normalize: boolean };
	captions: { enabled: boolean; model: 'base' | 'small' };
	encoder: FinishingEncoder;
	metadata: { title?: string; comment?: string };
}

const OUTPUT_DIMENSIONS: Record<
	Exclude<FinishingOutputPreset, 'source'>,
	{ width: number; height: number }
> = {
	vertical: { width: 1080, height: 1920 },
	square: { width: 1080, height: 1080 },
	landscape: { width: 1920, height: 1080 }
};

export function finishingRenderCapability(
	profile: FinishingProfile,
	engine: FinishingRenderEngine
): FinishingRenderCapability {
	const normalized = normalizeFinishingProfile(profile);
	const reasons: string[] = [];
	if (engine === 'wasm-ffmpeg') {
		if (normalized.output!.autoCaptions)
			reasons.push('automatic captions require the native sidecar');
		if (normalized.output!.encoder === 'mac-hardware-h264')
			reasons.push('macOS hardware encoding requires the native sidecar');
		if (normalized.output!.fit === 'blur')
			reasons.push('blur-fill output requires the native sidecar');
		if (normalized.video.blur > 0) reasons.push('video blur requires the native sidecar');
	}
	return { engine, supported: reasons.length === 0, reasons };
}

export function compileFinishingRenderPlan(input: {
	profile: FinishingProfile;
	durationSeconds: number;
	engine: FinishingRenderEngine;
}): FinishingRenderPlan {
	if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0)
		throw new Error('finishing_duration_invalid');
	const capability = finishingRenderCapability(input.profile, input.engine);
	if (!capability.supported)
		throw new Error(`finishing_engine_unsupported: ${capability.reasons.join('; ')}`);
	const profile = normalizeFinishingProfile(input.profile);
	const dimensions =
		profile.output!.preset === 'source' ? {} : OUTPUT_DIMENSIONS[profile.output!.preset];
	return {
		schema: 'aimvs-media-render-plan/v1',
		profileSnapshot: canonicalFinishingSnapshot(profile),
		durationSeconds: input.durationSeconds,
		frame: { preset: profile.output!.preset, ...dimensions, fit: profile.output!.fit },
		safeArea: safeAreaGuide(profile.safeArea),
		video: { ...profile.video },
		overlays: profile.overlays.map((overlay) => {
			const timing = resolveOverlayTiming(overlay.timing, input.durationSeconds);
			return {
				...overlay,
				...(overlay.kind === 'text' ? { content: finishingOverlayText(overlay) } : {}),
				timing,
				endSeconds: timing.endSeconds!,
				keyframes: [...(overlay.keyframes ?? [])].sort(
					(left, right) => left.timeSeconds - right.timeSeconds
				)
			};
		}),
		audio: { normalize: profile.output!.normalizeAudio },
		captions: { enabled: profile.output!.autoCaptions, model: profile.output!.captionsModel },
		encoder: profile.output!.encoder,
		metadata: {
			...(profile.output!.metadataTitle ? { title: profile.output!.metadataTitle } : {}),
			...(profile.output!.metadataComment ? { comment: profile.output!.metadataComment } : {})
		}
	};
}
