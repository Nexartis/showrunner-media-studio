// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	djMixDraftSchema,
	type DjMixDraft,
	type DjMixTrack
} from '../../src/lib/dj-mix/contracts.ts';
import {
	compileDjMixFinishingPlan,
	type DjMixFinishingPlan
} from '../../src/lib/dj-mix/finishing-profile.ts';
import { validateFinishingProfile } from '../../src/lib/finishing/contracts.ts';
import { compileFinishingRenderPlan } from '../../src/lib/finishing/render-plan.ts';
import type {
	BarOverlay,
	FinishingOverlay,
	FinishingProfile,
	LogoOverlay,
	TextOverlay
} from '../../src/lib/finishing/contracts.ts';
import { compileOverlayStages } from '../../src/lib/server/quality/native-finishing.ts';

const FONT_FILES = { 'Inter:700': '/fonts/inter-700.ttf' };
const FRAME_WIDTH = 1920;

function track(
	index: number,
	startSeconds: number,
	endSeconds: number,
	title: string,
	artist: string
): DjMixTrack {
	return {
		id: `track-${index}`,
		index,
		startSeconds,
		endSeconds,
		title,
		artist,
		label: 'Nightside Records',
		links: [],
		splits: []
	};
}

function makeDraft(overrides: Partial<DjMixDraft['output']> = {}): DjMixDraft {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Midnight Transmission',
		artist: 'DJ Nova',
		genre: 'deep house',
		audio: {
			joinMode: 'concat',
			crossfadeSeconds: 0,
			loudnessTargetLufs: -14,
			targetStandard: 'streaming',
			sources: [
				{
					id: 'source-1',
					filePath: '/audio/part-one.wav',
					sha256: 'a'.repeat(64),
					byteLength: 44_132,
					durationSeconds: 1,
					sampleRate: 44_100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				},
				{
					id: 'source-2',
					filePath: '/audio/part-two.wav',
					sha256: 'b'.repeat(64),
					byteLength: 44_132,
					durationSeconds: 1,
					sampleRate: 44_100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 1
				}
			]
		},
		tracks: [track(1, 0, 1, 'First Light', 'Alice'), track(2, 1, 1.4, 'Second Wind', 'Bob')],
		branding: {
			labelName: 'Nightside Records',
			catalogNumber: 'AIMVS-0007',
			stationName: 'The AI Music Video Show',
			stationTagline: 'Human DJs Meet AI VJs',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81',
			lowerThirdStyle: 'panel',
			watermark: true,
			explicit: false
		},
		output: {
			preset: 'landscape',
			width: 1920,
			height: 1080,
			fps: 30,
			encoder: 'software-h264',
			videoBitrate: '8M',
			chapters: true,
			variants: ['full'],
			...overrides
		}
	});
}

function stripLabels(stage: string): string {
	const start = stage.indexOf(']') + 1;
	const end = stage.lastIndexOf('[');
	return end > start ? stage.slice(start, end) : stage.slice(start);
}

function textOverlays(overlays: FinishingOverlay[]): TextOverlay[] {
	return overlays.filter((overlay): overlay is TextOverlay => overlay.kind === 'text');
}

describe('compileDjMixFinishingPlan', () => {
	it('builds the golden two-track finishing plan', () => {
		const plan = compileDjMixFinishingPlan(makeDraft());

		expect(plan.profile).toMatchObject({
			schema: 'aimvs-media-finishing/v1',
			id: 'aimvs-dj-mix',
			revision: '1',
			safeArea: 'broadcast',
			frame: { width: 1920, height: 1080, fps: 30 },
			loudness: { targetLufs: -14, toleranceLu: 2, maxTruePeakDb: -2 },
			safeInsets: { titleSafe: 0.8, actionSafe: 0.9 }
		});
		expect(plan.profile.output).toMatchObject({
			preset: 'landscape',
			encoder: 'software-h264',
			normalizeAudio: false
		});
		expect(validateFinishingProfile(plan.profile)).toEqual([]);

		expect(plan.overlays.map((overlay) => overlay.id)).toEqual([
			'bar-1',
			'track-1',
			'bar-2',
			'track-2',
			'watermark'
		]);

		const firstBar = plan.overlays[0] as BarOverlay;
		expect(firstBar).toMatchObject({
			kind: 'bar',
			assetId: '',
			anchor: 'bottom-left',
			x: 0.045,
			width: 8,
			height: 148,
			color: '#ff6b81',
			opacity: 0.95
		});
		expect((plan.overlays[2] as BarOverlay).height).toBe(148);

		const firstCard = plan.overlays[1] as TextOverlay;
		expect(firstCard).toMatchObject({
			kind: 'text',
			role: 'custom',
			content: 'Alice\nFirst Light\nNightside Records',
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: 59,
			color: '#ffffff',
			align: 'left',
			anchor: 'bottom-left',
			margin: 0.045,
			stylePreset: 'black-panel',
			timing: {
				startSeconds: 0,
				endSeconds: 1,
				fadeInSeconds: 0.3,
				fadeOutSeconds: 0.3
			}
		});

		const secondCard = plan.overlays[3] as TextOverlay;
		expect(secondCard.content).toBe('Bob\nSecond Wind\nNightside Records');
		expect(secondCard.timing).toEqual({
			startSeconds: 1,
			endSeconds: 1.4,
			fadeInSeconds: 0.2,
			fadeOutSeconds: 0.2
		});

		const watermark = plan.overlays[4] as TextOverlay;
		expect(watermark).toMatchObject({
			id: 'watermark',
			content: 'The AI Music Video Show · Human DJs Meet AI VJs',
			anchor: 'top-right',
			margin: 0.03,
			fontSizePixels: 43,
			color: '#ff6b81',
			timing: {
				startSeconds: 0,
				endSeconds: 2,
				fadeInSeconds: 0.2,
				fadeOutSeconds: 0.2
			}
		});
	});

	it('retains an explicit normalization choice through the shared finishing render plan', () => {
		const draft = makeDraft();
		for (const normalize of [false, true]) {
			const plan = compileDjMixFinishingPlan({ ...draft, audio: { ...draft.audio, normalize } });
			expect(plan.profile.output?.normalizeAudio).toBe(normalize);
			expect(
				compileFinishingRenderPlan({
					profile: plan.profile,
					durationSeconds: 2,
					engine: 'native-ffmpeg'
				}).audio.normalize
			).toBe(normalize);
		}
	});

	it('maps safe areas and loudness per output preset and standard', () => {
		expect(compileDjMixFinishingPlan(makeDraft({ preset: 'vertical' })).profile.safeArea).toBe(
			'tiktok'
		);
		expect(compileDjMixFinishingPlan(makeDraft({ preset: 'square' })).profile.safeArea).toBe(
			'reels'
		);
		const broadcast = makeDraft();
		const broadcastPlan = compileDjMixFinishingPlan({
			...broadcast,
			audio: { ...broadcast.audio, targetStandard: 'broadcast-tv' }
		});
		expect(broadcastPlan.profile.loudness).toMatchObject({
			targetLufs: -23,
			toleranceLu: 2,
			maxTruePeakDb: -2
		});
	});

	it('is deterministic', () => {
		const first = compileDjMixFinishingPlan(makeDraft());
		const second = compileDjMixFinishingPlan(makeDraft());
		expect(second).toEqual(first);
		expect(JSON.stringify(second)).toBe(JSON.stringify(first));
	});

	it('reports invalid bar geometry', () => {
		const draft = makeDraft();
		const plan = compileDjMixFinishingPlan(draft);
		const invalid: FinishingProfile = {
			...plan.profile,
			overlays: [
				...(plan.profile.overlays as FinishingOverlay[]),
				{
					kind: 'bar',
					id: 'bar-invalid',
					assetId: '',
					anchor: 'bottom-left',
					margin: 0.045,
					opacity: 0.9,
					width: 0,
					height: 8,
					color: '#ff6b81',
					timing: { startSeconds: 0, endSeconds: 1, fadeInSeconds: 0, fadeOutSeconds: 0 }
				}
			]
		};
		const issues = validateFinishingProfile(invalid);
		expect(issues.some((issue) => issue.includes('bar width must be positive'))).toBe(true);
		expect(issues.some((issue) => issue.includes('bar height must be within 16..480'))).toBe(true);
	});
});

describe('compileOverlayStages reuse', () => {
	function soloTextPlan(draft: DjMixDraft): DjMixFinishingPlan {
		const plan = compileDjMixFinishingPlan(draft);
		const card = plan.overlays.find(
			(overlay): overlay is TextOverlay => overlay.id === 'track-1' && overlay.kind === 'text'
		)!;
		return {
			profile: { ...plan.profile, overlays: [card] },
			overlays: [card]
		};
	}

	it('keeps text drawtext stages identical to the native command', () => {
		const plan = soloTextPlan(makeDraft());
		const renderPlan = compileFinishingRenderPlan({
			profile: plan.profile,
			durationSeconds: 2,
			engine: 'native-ffmpeg'
		});
		const stages = compileOverlayStages(plan.overlays, { fontFiles: FONT_FILES }, 'framed');

		expect(stages.outLabel).toBe('layer0');
		expect(stages.filters).toHaveLength(1);
		const stage = stages.filters[0];
		for (const token of [
			'drawtext=fontfile=/fonts/inter-700.ttf',
			'text=Alice',
			'box=1:boxcolor=black@0.78:boxborderw=18',
			"alpha='min(",
			'x=',
			'y=',
			'enable=between(t\\,0\\,1)'
		]) {
			expect(stage).toContain(token);
		}

		const planStages = compileOverlayStages(
			renderPlan.overlays,
			{ fontFiles: FONT_FILES },
			'framed'
		);
		expect(planStages.filters[0]).toBe(stage);
	});

	it('emits a drawbox bar stage and leaves text and logo stages unchanged', () => {
		const plan = compileDjMixFinishingPlan(makeDraft());
		const [bar, card] = plan.overlays as [BarOverlay, TextOverlay];
		const group = compileOverlayStages([bar, card], { fontFiles: FONT_FILES }, 'adjusted');
		const soloCard = compileOverlayStages([card], { fontFiles: FONT_FILES }, 'adjusted');

		expect(group.filters).toHaveLength(2);
		expect(group.filters[0]).toContain('drawbox=');
		expect(group.filters[0]).toContain('w=8:h=148');
		expect(group.filters[0]).toContain('color=0xff6b81@0.95');
		expect(group.filters[0]).toContain("enable='between(t,0,1)'");
		expect(stripLabels(group.filters[1])).toBe(stripLabels(soloCard.filters[0]));
		expect(group.outLabel).toBe('layer1');

		const logo: LogoOverlay = {
			kind: 'logo',
			id: 'mark',
			assetId: 'mark',
			width: 0.2,
			role: 'logo',
			anchor: 'top-right',
			margin: 0.05,
			opacity: 0.8,
			timing: { startSeconds: 0, endSeconds: 2, fadeInSeconds: 0, fadeOutSeconds: 0 }
		};
		const logoOnly = compileOverlayStages([logo], { frameWidth: FRAME_WIDTH }, 'adjusted');
		const barThenLogo = compileOverlayStages([bar, logo], { frameWidth: FRAME_WIDTH }, 'adjusted');
		expect(barThenLogo.filters).toHaveLength(3);
		expect(stripLabels(barThenLogo.filters[1])).toBe(stripLabels(logoOnly.filters[0]));
		const withoutLogoLabel = (stage: string) => stripLabels(stage).replace(/^\[logo\d+\]/u, '');
		expect(withoutLogoLabel(barThenLogo.filters[2])).toBe(withoutLogoLabel(logoOnly.filters[1]));
		expect(logoOnly.filters[1]).toContain('enable=between(t\\,0\\,2)');

		expect(() => compileOverlayStages([logo], {}, 'adjusted')).toThrow(
			/finishing_logo_frame_width_required/
		);
		expect(() => compileOverlayStages([card], {}, 'adjusted')).toThrow(
			/finishing_font_asset_missing:Inter:700/
		);
	});

	it('keeps the two-track plan valid after partial overlay reuse', () => {
		const plan = compileDjMixFinishingPlan(makeDraft());
		const cards = textOverlays(plan.overlays);
		expect(cards.map((card) => card.id)).toEqual(['track-1', 'track-2', 'watermark']);
		expect(validateFinishingProfile({ ...plan.profile, overlays: plan.overlays })).toEqual([]);
	});
});
