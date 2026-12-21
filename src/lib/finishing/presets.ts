// SPDX-License-Identifier: MIT
import {
	formatOriginAttributionCredit,
	sanitizeOriginCustodianName,
	validateOriginAttribution,
	type OriginAttribution
} from '../origin-attribution.ts';
import {
	createDefaultFinishingProfile,
	type AttributionFields,
	type FinishingOverlay,
	type FinishingProfile,
	type TextOverlay
} from './contracts.ts';

export type ShowFinishingPresetId =
	| 'bumper'
	| 'music-video'
	| 'collection-standard'
	| 'soundroom-standard'
	| 'short-episodic'
	| 'film'
	| 'world-premiere';

export interface ShowFinishingPreset {
	id: ShowFinishingPresetId;
	name: string;
	description: string;
}

export const SHOW_FINISHING_PRESETS: readonly ShowFinishingPreset[] = [
	{
		id: 'collection-standard',
		name: 'AI Music Video Show (Default)',
		description:
			'1920×1080 broadcast standard: Poppins Medium 53px lower-left attribution (0–5s + final 5s, drop shadow) + top-right animated pastel AI™ channel bug.'
	},
	{
		id: 'soundroom-standard',
		name: 'The SoundRoom (Simple Underline ≤6m · Logo-Only >6m)',
		description:
			'1920×1080 The SoundRoom standard: top-right cream THE SOUND ROOM watermark + red Simple Underline lower-third (Title above, Creator · @handle below) for ≤6m tracks; watermark-only for >6m sets.'
	},
	{
		id: 'bumper',
		name: 'AIMVS bumper',
		description: 'Compact handle credit with a persistent channel mark.'
	},
	{
		id: 'music-video',
		name: 'Showrunner music video (legacy panel)',
		description: 'Opening credit plus a final-seven-seconds attribution reprise with dark panel.'
	},
	{
		id: 'world-premiere',
		name: 'AIMVS world premiere',
		description: 'World Premiere bug plus opening attribution and final reprise.'
	},
	{
		id: 'short-episodic',
		name: 'Short Film / Episodic Short (Bottom-Center Slide)',
		description:
			'1920×1080 narrative treatment: single-line bottom-center attribution (Creator | Title | Handle) sliding in from right, holding 7s, sliding out left on intro & outro.'
	},
	{
		id: 'film',
		name: 'AIMVS film',
		description: 'Centered opening title card with a channel mark.'
	}
] as const;

function labelFor(id: ShowFinishingPresetId): string {
	if (id === 'world-premiere') return 'World premiere';
	if (id === 'collection-standard') return 'Collection standard';
	if (id === 'soundroom-standard') return 'The SoundRoom standard';
	if (id === 'music-video') return 'Music video';
	if (id === 'short-episodic') return 'Short / episodic';
	if (id === 'film') return 'Film';
	return 'Bumper';
}

function attributionOverlay(
	id: string,
	layout: TextOverlay['attributionLayout'],
	timing: TextOverlay['timing'],
	anchor: TextOverlay['anchor'] = 'bottom-left',
	attributionOverride?: Partial<AttributionFields>
): TextOverlay {
	const defaultAttribution: AttributionFields = {
		title: 'VIDEO TITLE',
		creator: 'Creator name',
		platform: 'IG',
		handles: '@socialmediahandle'
	};
	return {
		kind: 'text',
		id,
		role: 'attribution',
		content: '',
		attribution: attributionOverride
			? { ...defaultAttribution, ...attributionOverride }
			: defaultAttribution,
		attributionLayout: layout,
		stylePreset: 'black-panel',
		fontFamily: 'Inter',
		fontWeight: 700,
		fontSizePixels: anchor === 'center' ? 64 : 54,
		color: '#ffffff',
		align: anchor === 'center' ? 'center' : 'left',
		anchor,
		margin: anchor === 'center' ? 0 : 0.045,
		opacity: 1,
		timing
	};
}

export function createShowFinishingProfile(input: {
	presetId: ShowFinishingPresetId;
	durationSeconds: number;
	logoAssetId?: string;
	// Real credit for automated branding. Any omitted field keeps the template
	// placeholder, so the operator surface still starts from editable defaults.
	attribution?: Partial<AttributionFields>;
	originAttribution?: OriginAttribution | null;
	custodianName?: string | null;
}): FinishingProfile {
	if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0)
		throw new Error('finishing_duration_invalid');
	const profile = createDefaultFinishingProfile();
	const label = labelFor(input.presetId);
	profile.id = `aimvs-${input.presetId}-v1`;
	profile.name = `AIMVS ${label}`;
	profile.output = {
		...profile.output!,
		...(input.presetId === 'collection-standard'
			? { preset: 'landscape' as const, fit: 'pad' as const }
			: {}),
		metadataComment: `Finished by Showrunner Media Studio — ${label}`
	};
	const overlays: FinishingOverlay[] = [];
	if (input.logoAssetId) {
		const isCollectionStandard = input.presetId === 'collection-standard';
		overlays.push({
			kind: 'logo',
			id: 'aimvs-channel-mark',
			assetId: input.logoAssetId,
			anchor: 'top-right',
			margin: isCollectionStandard ? 0.025 : 0.012,
			width: isCollectionStandard ? 0.095 : 0.1,
			opacity: isCollectionStandard ? 0.95 : 0.9,
			timing: {
				startSeconds: 0,
				fadeInSeconds: isCollectionStandard ? 0 : 0.5,
				fadeOutSeconds: isCollectionStandard ? 0 : 0.5
			}
		});
	}
	if (input.presetId === 'world-premiere') {
		const introEnd = Math.min(8, input.durationSeconds);
		const introStart = Math.max(0, Math.min(5, introEnd - 0.1));
		overlays.push(
			{
				kind: 'text',
				id: 'aimvs-premiere-badge',
				role: 'custom',
				content: 'WORLD PREMIERE',
				fontFamily: 'Inter',
				fontWeight: 700,
				fontSizePixels: 36,
				color: '#fbbf24',
				align: 'left',
				anchor: 'top-left',
				margin: 0.045,
				opacity: 0.95,
				timing: {
					startSeconds: 0,
					endSeconds: Math.min(10, input.durationSeconds),
					fadeInSeconds: 0.5,
					fadeOutSeconds: 0.5
				}
			},
			attributionOverlay('aimvs-opening-credit', 'stacked', {
				startSeconds: introStart,
				endSeconds: introEnd,
				fadeInSeconds: Math.min(0.5, (introEnd - introStart) / 2),
				fadeOutSeconds: Math.min(0.5, (introEnd - introStart) / 2)
			}),
			attributionOverlay('aimvs-closing-credit', 'stacked', {
				startSeconds: 0,
				startFromEndSeconds: Math.min(7, input.durationSeconds),
				endBeforeEndSeconds: 0,
				fadeInSeconds: 0.5,
				fadeOutSeconds: 0.5
			})
		);
	} else if (input.presetId === 'collection-standard') {
		const introEnd = Math.min(5, input.durationSeconds);
		const makeCollectionCredit = (id: string, timing: TextOverlay['timing']): TextOverlay => ({
			...attributionOverlay(id, 'stacked', timing, 'bottom-left'),
			stylePreset: 'clean',
			fontFamily: 'poppins',
			fontWeight: 400,
			fontSizePixels: 53,
			margin: 0.018
		});
		overlays.push(
			makeCollectionCredit('showrunner-opening-credit', {
				startSeconds: 0,
				endSeconds: introEnd,
				fadeInSeconds: 0,
				fadeOutSeconds: Math.min(0.4, introEnd / 2)
			}),
			makeCollectionCredit('showrunner-closing-credit', {
				startSeconds: 0,
				startFromEndSeconds: Math.min(5, input.durationSeconds),
				endBeforeEndSeconds: 0,
				fadeInSeconds: 0.4,
				fadeOutSeconds: 0
			})
		);
	} else if (input.presetId === 'music-video') {
		const introEnd = Math.min(7, input.durationSeconds);
		const introStart = Math.max(0, Math.min(5, introEnd - 0.1));
		overlays.push(
			attributionOverlay('aimvs-opening-credit', 'stacked', {
				startSeconds: introStart,
				endSeconds: introEnd,
				fadeInSeconds: Math.min(0.5, (introEnd - introStart) / 2),
				fadeOutSeconds: Math.min(0.5, (introEnd - introStart) / 2)
			}),
			attributionOverlay('aimvs-closing-credit', 'stacked', {
				startSeconds: 0,
				startFromEndSeconds: Math.min(7, input.durationSeconds),
				endBeforeEndSeconds: 0,
				fadeInSeconds: 0.5,
				fadeOutSeconds: 0.5
			})
		);
	} else if (input.presetId === 'short-episodic') {
		const introEnd = Math.min(8.2, input.durationSeconds);
		const outroDuration = Math.min(8.2, input.durationSeconds);
		const makeShortEpisodicCredit = (id: string, timing: TextOverlay['timing']): TextOverlay => ({
			...attributionOverlay(id, 'inline', timing, 'bottom-left'),
			stylePreset: 'clean',
			fontFamily: 'poppins',
			fontWeight: 400,
			fontSizePixels: 42,
			align: 'center',
			x: 0.5,
			margin: 0.044
		});
		overlays.push(
			makeShortEpisodicCredit('showrunner-short-episodic-opening-slide', {
				startSeconds: 0,
				endSeconds: introEnd,
				fadeInSeconds: Math.min(0.6, introEnd / 3),
				fadeOutSeconds: Math.min(0.6, introEnd / 3)
			}),
			makeShortEpisodicCredit('showrunner-short-episodic-closing-slide', {
				startSeconds: 0,
				startFromEndSeconds: outroDuration,
				endBeforeEndSeconds: 0,
				fadeInSeconds: Math.min(0.6, outroDuration / 3),
				fadeOutSeconds: Math.min(0.6, outroDuration / 3)
			})
		);
	} else if (input.presetId === 'film') {
		overlays.push(
			attributionOverlay(
				'aimvs-title-card',
				'title-card',
				{
					startSeconds: 0,
					endSeconds: Math.min(6, input.durationSeconds),
					fadeInSeconds: 0.75,
					fadeOutSeconds: 0.75
				},
				'center'
			)
		);
	} else {
		overlays.push(
			attributionOverlay(
				'aimvs-attribution',
				input.presetId === 'bumper' ? 'handle-only' : 'inline',
				{
					startSeconds: 0,
					fadeInSeconds: 0.5,
					fadeOutSeconds: 0.5
				}
			)
		);
	}
	const rawOrigin = input.originAttribution ?? input.attribution?.originAttribution ?? null;
	const rawCustodian = input.custodianName ?? input.attribution?.custodianName;
	const safeCustodian =
		rawCustodian !== undefined ? sanitizeOriginCustodianName(rawCustodian) : undefined;
	let mergedAttribution = input.attribution
		? {
				...input.attribution,
				...(safeCustodian !== undefined ? { custodianName: safeCustodian } : {})
			}
		: safeCustodian !== undefined
			? { custodianName: safeCustodian }
			: undefined;
	if (rawOrigin !== null && rawOrigin !== undefined) {
		const originRes = validateOriginAttribution(rawOrigin);
		if (!originRes.ok) {
			throw new Error(`finishing_origin_attribution_invalid:${originRes.error}`);
		}
		const credit = formatOriginAttributionCredit(originRes.originAttribution, rawCustodian);
		mergedAttribution = {
			title: input.attribution?.title ?? credit.headline,
			creator: input.attribution?.creator ?? credit.byline,
			platform: input.attribution?.platform ?? '',
			handles: input.attribution?.handles ?? '',
			originAttribution: originRes.originAttribution,
			custodianName: credit.custodian
		};
	}

	profile.overlays = mergedAttribution
		? overlays.map((overlay) =>
				overlay.kind === 'text' && overlay.role === 'attribution' && overlay.attribution
					? { ...overlay, attribution: { ...overlay.attribution, ...mergedAttribution } }
					: overlay
			)
		: overlays;
	return profile;
}

export function selectFinishingPreset(metadata: {
	format?: string;
	premiere?: string;
	genre?: string;
	durationSeconds: number;
}): ShowFinishingPresetId {
	if (metadata.premiere === 'world_premiere' || metadata.premiere === 'channel_premiere') {
		return 'world-premiere';
	}
	if (
		metadata.format === 'feature_film' ||
		metadata.format === 'film' ||
		metadata.format === 'movie'
	) {
		return 'film';
	}
	if (metadata.format === 'bumper') {
		return 'bumper';
	}
	if (
		metadata.format === 'short-episodic' ||
		metadata.format === 'short_film' ||
		metadata.format === 'episodic_short' ||
		metadata.format === 'episodic' ||
		metadata.format === 'series' ||
		metadata.format === 'interview' ||
		metadata.format === 'documentary'
	) {
		return 'short-episodic';
	}
	if (metadata.format === 'music_video') {
		return 'collection-standard';
	}
	// Fallback duration heuristic
	if (metadata.durationSeconds <= 30) return 'bumper';
	if (metadata.durationSeconds > 1200) return 'film';
	return 'collection-standard';
}
