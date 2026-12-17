// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import {
	attributionContent,
	canonicalFinishingSnapshot,
	compileFinishingRenderPlan,
	createDefaultFinishingProfile,
	createShowFinishingProfile,
	finishingRenderCapability,
	normalizeFinishingProfile,
	resolveOverlayTiming,
	validateFinishingProfile
} from '$lib/finishing';

describe('media finishing contract', () => {
	it('creates a valid deterministic broadcast profile', () => {
		const profile = createDefaultFinishingProfile();
		expect(validateFinishingProfile(profile)).toEqual([]);
		expect(canonicalFinishingSnapshot(profile)).toContain('aimvs-media-finishing/v1');
	});

	it('rejects unsafe geometry and invalid timing', () => {
		const profile = createDefaultFinishingProfile();
		profile.overlays.push({
			kind: 'logo',
			id: 'mark',
			assetId: 'asset-mark',
			anchor: 'top-right',
			margin: 1.2,
			opacity: 1,
			width: 0.15,
			timing: { startSeconds: 8, endSeconds: 2, fadeInSeconds: 0, fadeOutSeconds: 0 }
		});
		expect(validateFinishingProfile(profile)).toEqual([
			'overlay 0: margin must be within 0..1',
			'overlay 0: end time precedes start time'
		]);
	});

	it('rejects non-finite end times and invalid fade durations', () => {
		const profile = createDefaultFinishingProfile();
		profile.overlays.push({
			kind: 'logo',
			id: 'invalid-timing',
			assetId: 'asset-mark',
			anchor: 'top-right',
			margin: 0.1,
			opacity: 1,
			width: 0.15,
			timing: {
				startSeconds: 0,
				endSeconds: Number.POSITIVE_INFINITY,
				fadeInSeconds: Number.NaN,
				fadeOutSeconds: -1
			}
		});

		expect(validateFinishingProfile(profile)).toEqual([
			'overlay 0: invalid end time',
			'overlay 0: invalid fade-in duration',
			'overlay 0: invalid fade-out duration'
		]);
		expect(() => canonicalFinishingSnapshot(profile)).toThrow(/invalid end time/);
	});

	it('canonicalizes equivalent profiles for approval and receipt hashing', () => {
		const profile = createDefaultFinishingProfile();
		const reordered = {
			name: profile.name,
			id: profile.id,
			schema: profile.schema,
			video: profile.video,
			overlays: profile.overlays,
			safeArea: profile.safeArea
		};
		expect(canonicalFinishingSnapshot(profile)).toBe(canonicalFinishingSnapshot(reordered));
	});

	it('normalizes legacy v1 drafts to the explicit delivery defaults', () => {
		const profile = createDefaultFinishingProfile();
		delete profile.output;

		expect(normalizeFinishingProfile(profile).output).toEqual({
			preset: 'source',
			fit: 'pad',
			normalizeAudio: false,
			autoCaptions: false,
			captionsModel: 'base',
			encoder: 'software-h264'
		});
		expect(canonicalFinishingSnapshot(profile)).toBe(
			canonicalFinishingSnapshot(createDefaultFinishingProfile())
		);
	});

	it('compiles a deterministic native plan and orders motion keyframes', () => {
		const profile = createDefaultFinishingProfile();
		profile.output = {
			...profile.output!,
			preset: 'vertical',
			autoCaptions: true,
			normalizeAudio: true
		};
		profile.overlays.push({
			kind: 'text',
			id: 'title',
			content: 'AIMVS',
			fontFamily: 'Inter',
			fontWeight: 700,
			fontSizePixels: 72,
			color: '#ffffff',
			align: 'center',
			anchor: 'center',
			margin: 0.1,
			opacity: 1,
			timing: { startSeconds: 1, fadeInSeconds: 0.25, fadeOutSeconds: 0.25 },
			keyframes: [
				{ timeSeconds: 5, x: 0.6, y: 0.5 },
				{ timeSeconds: 1, x: 0.4, y: 0.5 }
			]
		});

		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 8,
			engine: 'native-ffmpeg'
		});
		expect(plan.frame).toEqual({ preset: 'vertical', width: 1080, height: 1920, fit: 'pad' });
		expect(plan.overlays[0].endSeconds).toBe(8);
		expect(plan.overlays[0].keyframes?.map((keyframe) => keyframe.timeSeconds)).toEqual([1, 5]);
		expect(plan.captions).toEqual({ enabled: true, model: 'base' });
	});

	it('resolves end-relative timing against each source duration', () => {
		expect(
			resolveOverlayTiming(
				{
					startSeconds: 0,
					startFromEndSeconds: 7,
					endBeforeEndSeconds: 1,
					fadeInSeconds: 0.5,
					fadeOutSeconds: 0.5
				},
				30
			)
		).toEqual({
			startSeconds: 23,
			endSeconds: 29,
			fadeInSeconds: 0.5,
			fadeOutSeconds: 0.5
		});
	});

	it('builds valid show presets and resolves editable attribution into the render plan', () => {
		const profile = createShowFinishingProfile({
			presetId: 'music-video',
			durationSeconds: 30,
			logoAssetId: 'asset-channel-mark'
		});
		expect(validateFinishingProfile(profile)).toEqual([]);
		expect(profile.overlays).toHaveLength(3);
		expect(
			attributionContent(
				{
					title: 'Signal',
					creator: 'AIMVS',
					platform: 'IG:',
					handles: '@aimvs'
				},
				'inline'
			)
		).toBe('Signal | AIMVS | IG: @aimvs');

		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 30,
			engine: 'native-ffmpeg'
		});
		const closing = plan.overlays.find((overlay) => overlay.id === 'aimvs-closing-credit');
		expect(closing?.timing).toMatchObject({ startSeconds: 23, endSeconds: 30 });
		expect(closing?.endSeconds).toBe(30);
		expect(closing?.kind === 'text' ? closing.content : '').toContain('VIDEO TITLE');
	});

	it('applies real attribution to show presets while keeping placeholders for unset fields', () => {
		const profile = createShowFinishingProfile({
			presetId: 'music-video',
			durationSeconds: 30,
			attribution: { title: 'My Absurd Trip to Work', creator: 'Paradox', handles: '@aimvshow' }
		});
		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 30,
			engine: 'native-ffmpeg'
		});
		const opening = plan.overlays.find((overlay) => overlay.id === 'aimvs-opening-credit');
		const closing = plan.overlays.find((overlay) => overlay.id === 'aimvs-closing-credit');
		for (const overlay of [opening, closing]) {
			const content = overlay?.kind === 'text' ? overlay.content : '';
			expect(content).toContain('My Absurd Trip to Work');
			expect(content).toContain('Paradox');
			expect(content).toContain('IG: @aimvshow');
		}
		// Platform is not supplied, so the template placeholder survives.
		expect(opening?.kind === 'text' ? opening.content : '').toContain('IG:');
	});

	it('reports browser-renderer limitations without silently degrading the plan', () => {
		const profile = createDefaultFinishingProfile();
		profile.output = { ...profile.output!, autoCaptions: true, fit: 'blur' };
		const capability = finishingRenderCapability(profile, 'wasm-ffmpeg');

		expect(capability.supported).toBe(false);
		expect(capability.reasons).toContain('automatic captions require the native sidecar');
		expect(() =>
			compileFinishingRenderPlan({ profile, durationSeconds: 8, engine: 'wasm-ffmpeg' })
		).toThrow(/finishing_engine_unsupported/);
	});

	it('formats originAttribution into show finishing profiles without leaking placeholder social handles or raw emails', () => {
		const profile = createShowFinishingProfile({
			presetId: 'collection-standard',
			durationSeconds: 30,
			originAttribution: {
				originSource: 'loc_av',
				originAgencyOrAuthor: 'Library of Congress',
				originTitle: 'Silent Newsreel 1924',
				originUrl: 'https://www.loc.gov/item/1924001',
				originYear: 1924,
				licenseCode: 'PDM-1.0',
				licenseUrl: 'https://creativecommons.org/publicdomain/mark/1.0/',
				archiveIdentifier: 'LOC-1924-001'
			},
			custodianName: 'curator@ocmeco.org'
		});
		expect(validateFinishingProfile(profile)).toEqual([]);
		const plan = compileFinishingRenderPlan({
			profile,
			durationSeconds: 30,
			engine: 'native-ffmpeg'
		});
		const opening = plan.overlays.find((o) => o.id === 'showrunner-opening-credit');
		const content = opening?.kind === 'text' ? opening.content : '';
		expect(content).toContain('Silent Newsreel 1924');
		expect(content).toContain('Library of Congress · loc_av (1924)');
		expect(content).toContain('PDM-1.0 · LOC-1924-001 · CUSTODIAN curator');
		expect(content).not.toContain('@');
		expect(content).not.toContain('IG:');
		expect(canonicalFinishingSnapshot(profile)).not.toContain('@');
		expect(JSON.stringify(profile)).not.toContain('curator@ocmeco.org');

		const nonOriginWithEmail = createShowFinishingProfile({
			presetId: 'music-video',
			durationSeconds: 30,
			attribution: {
				title: 'Creator Track',
				creator: 'Creator',
				custodianName: 'editor@ocmeco.org'
			}
		});
		expect(JSON.stringify(nonOriginWithEmail)).not.toContain('editor@ocmeco.org');
		expect(canonicalFinishingSnapshot(nonOriginWithEmail)).not.toContain('editor@ocmeco.org');
	});
});
