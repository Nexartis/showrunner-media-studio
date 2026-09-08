import {
	createDefaultFinishingProfile,
	type FinishingOverlay,
	type FinishingProfile,
	type TextOverlay
} from './contracts.ts';

export type ShowFinishingPresetId = 'bumper' | 'music-video' | 'short-episodic' | 'film';

export interface ShowFinishingPreset {
	id: ShowFinishingPresetId;
	name: string;
	description: string;
}

export const SHOW_FINISHING_PRESETS: readonly ShowFinishingPreset[] = [
	{
		id: 'bumper',
		name: 'AIMVS bumper',
		description: 'Compact handle credit with a persistent channel mark.'
	},
	{
		id: 'music-video',
		name: 'AIMVS music video',
		description: 'Opening credit plus a final-seven-seconds attribution reprise.'
	},
	{
		id: 'short-episodic',
		name: 'AIMVS short / episodic',
		description: 'Inline title, creator, and platform attribution.'
	},
	{
		id: 'film',
		name: 'AIMVS film',
		description: 'Centered opening title card with a channel mark.'
	}
] as const;

function labelFor(id: ShowFinishingPresetId): string {
	if (id === 'music-video') return 'Music video';
	if (id === 'short-episodic') return 'Short / episodic';
	if (id === 'film') return 'Film';
	return 'Bumper';
}

function attributionOverlay(
	id: string,
	layout: TextOverlay['attributionLayout'],
	timing: TextOverlay['timing'],
	anchor: TextOverlay['anchor'] = 'bottom-left'
): TextOverlay {
	return {
		kind: 'text',
		id,
		role: 'attribution',
		content: '',
		attribution: {
			title: 'VIDEO TITLE',
			creator: 'Creator name',
			platform: 'IG',
			handles: '@socialmediahandle'
		},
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
}): FinishingProfile {
	if (!Number.isFinite(input.durationSeconds) || input.durationSeconds <= 0)
		throw new Error('finishing_duration_invalid');
	const profile = createDefaultFinishingProfile();
	const label = labelFor(input.presetId);
	profile.id = `aimvs-${input.presetId}-v1`;
	profile.name = `AIMVS ${label}`;
	profile.output = {
		...profile.output!,
		metadataComment: `Finished by AIMVS Media Studio — ${label}`
	};
	const overlays: FinishingOverlay[] = [];
	if (input.logoAssetId) {
		overlays.push({
			kind: 'logo',
			id: 'aimvs-channel-mark',
			assetId: input.logoAssetId,
			anchor: 'top-right',
			margin: 0.012,
			width: 0.1,
			opacity: 0.9,
			timing: {
				startSeconds: 0,
				fadeInSeconds: 0.5,
				fadeOutSeconds: 0.5
			}
		});
	}
	if (input.presetId === 'music-video') {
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
	profile.overlays = overlays;
	return profile;
}
