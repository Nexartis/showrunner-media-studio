// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import { djMixDraftSchema, type DjMixDraft } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';

const SHA_A = 'a'.repeat(64);
const SHA_VISUAL = 'c'.repeat(64);
const DURATION = 100;

type RawDraft = Record<string, unknown>;
type RawRegion = Record<string, unknown>;

function baseDraft(): RawDraft {
	return {
		schemaVersion: 1,
		state: 'draft',
		title: 'Visual Regions Mix',
		artist: 'DJ Visual',
		genre: 'deep house',
		audio: {
			joinMode: 'concat',
			crossfadeSeconds: 0,
			loudnessTargetLufs: -14,
			targetStandard: 'streaming',
			sources: [
				{
					id: 'source-1',
					filePath: '/audio/master.wav',
					sha256: SHA_A,
					byteLength: 4096,
					durationSeconds: DURATION,
					sampleRate: 44_100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 50,
				title: 'First Light',
				artist: 'Alice',
				label: 'Nightside Records'
			},
			{
				id: 'track-2',
				index: 2,
				startSeconds: 50,
				endSeconds: DURATION,
				title: 'Second Wind',
				artist: 'Bob',
				label: 'Nightside Records'
			}
		],
		branding: {
			labelName: 'Nightside Records',
			catalogNumber: 'AIMVS-0007',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81',
			lowerThirdStyle: 'panel',
			watermark: true
		},
		output: {
			preset: 'landscape',
			width: 1920,
			height: 1080,
			fps: 30,
			encoder: 'software-h264',
			videoBitrate: '8M',
			chapters: true,
			variants: ['full']
		}
	};
}

function mediaRegion(overrides: RawRegion = {}): RawRegion {
	return {
		id: 'region-1',
		trackId: 'track-1',
		startSeconds: 0,
		endSeconds: 40,
		kind: 'video',
		filePath: '/media/clip.mp4',
		sha256: SHA_VISUAL,
		byteLength: 2048,
		sourceDurationSeconds: 50,
		inSeconds: 0,
		fit: 'cover',
		loop: true,
		card: 'track',
		...overrides
	};
}

function colorRegion(overrides: RawRegion = {}): RawRegion {
	return {
		id: 'region-2',
		startSeconds: 40,
		endSeconds: DURATION,
		kind: 'color',
		fit: 'cover',
		loop: true,
		inSeconds: 0,
		card: 'none',
		...overrides
	};
}

function issuePaths(value: unknown): string[] {
	const result = djMixDraftSchema.safeParse(value);
	if (result.success) return [];
	return result.error.issues.map((issue) => issue.path.join('.'));
}

describe('DJ mix visual regions', () => {
	it('compiles a color-only draft with no visual regions and one overlay per track', () => {
		const draft = baseDraft();
		const parsed: DjMixDraft = djMixDraftSchema.parse(draft);
		const plan = compileDjMixRenderPlan(parsed);

		expect(plan.video.background).toEqual({ kind: 'color', color: '#0f172a' });
		expect(plan.video.visualRegions).toEqual([]);
		expect(plan.video.stationBug).toBeNull();
		expect(plan.overlays.map((overlay) => overlay.trackIndex)).toEqual([1, 2]);
		expect(plan.overlays[0]).toMatchObject({
			startSeconds: 0,
			endSeconds: 50,
			lines: ['Alice', 'First Light', 'Nightside Records']
		});
	});

	it('compiles two tiling regions with track mapping, transition and station bug', () => {
		const draft = baseDraft();
		draft.visual = {
			regions: [
				mediaRegion({
					inSeconds: 5,
					transitionToNext: { type: 'fade', durationSeconds: 1 }
				}),
				colorRegion({ card: 'none' })
			]
		};
		(draft.branding as RawDraft).stationBug = {
			filePath: '/media/station-bug.png',
			position: 'top-right',
			height: 64,
			opacity: 0.5
		};

		const plan = compileDjMixRenderPlan(djMixDraftSchema.parse(draft));

		expect(plan.durationSeconds).toBe(DURATION);
		expect(plan.video.visualRegions).toEqual([
			{
				id: 'region-1',
				trackIndex: 1,
				startSeconds: 0,
				endSeconds: 40,
				kind: 'video',
				filePath: '/media/clip.mp4',
				sha256: SHA_VISUAL,
				fit: 'cover',
				loop: true,
				inSeconds: 5,
				transitionToNext: { type: 'fade', durationSeconds: 1 },
				card: 'track'
			},
			{
				id: 'region-2',
				startSeconds: 40,
				endSeconds: DURATION,
				kind: 'color',
				fit: 'cover',
				loop: true,
				inSeconds: 0,
				card: 'none'
			}
		]);
		expect(plan.video.visualRegions[1]?.transitionToNext).toBeUndefined();
		expect(plan.video.stationBug).toEqual({
			filePath: '/media/station-bug.png',
			position: 'top-right',
			height: 64,
			opacity: 0.5
		});

		expect(plan.overlays).toHaveLength(1);
		expect(plan.overlays[0]).toMatchObject({
			trackIndex: 1,
			startSeconds: 0,
			endSeconds: 40,
			lines: ['Alice', 'First Light', 'Nightside Records'],
			style: 'panel',
			position: 'bottom-left'
		});
	});

	it('refuses gaps, overlaps, custody gaps, unknown tracks and last-region transitions', () => {
		const gap = baseDraft();
		gap.visual = {
			regions: [mediaRegion({ endSeconds: 40 }), colorRegion({ startSeconds: 41 })]
		};
		expect(issuePaths(gap)).toContain('visual.regions.1.startSeconds');

		const overlap = baseDraft();
		overlap.visual = {
			regions: [mediaRegion({ endSeconds: 40 }), colorRegion({ startSeconds: 39 })]
		};
		expect(issuePaths(overlap)).toContain('visual.regions.1.startSeconds');

		const missingCustody = baseDraft();
		missingCustody.visual = {
			regions: [mediaRegion({ endSeconds: DURATION, sha256: undefined })]
		};
		expect(issuePaths(missingCustody)).toContain('visual.regions.0.sha256');

		const colorWithMedia = baseDraft();
		colorWithMedia.visual = {
			regions: [mediaRegion({ endSeconds: DURATION, kind: 'color' })]
		};
		expect(issuePaths(colorWithMedia)).toContain('visual.regions.0.filePath');

		const unknownTrack = baseDraft();
		unknownTrack.visual = {
			regions: [mediaRegion({ trackId: 'ghost-track', endSeconds: 40 }), colorRegion()]
		};
		expect(() => compileDjMixRenderPlan(djMixDraftSchema.parse(unknownTrack))).toThrowError(
			/dj_mix_visual_track_unknown/u
		);

		const lastTransition = baseDraft();
		lastTransition.visual = {
			regions: [
				mediaRegion({ endSeconds: 40 }),
				colorRegion({
					startSeconds: 40,
					transitionToNext: { type: 'fade', durationSeconds: 1 }
				})
			]
		};
		expect(issuePaths(lastTransition)).toContain('visual.regions.1.transitionToNext');
	});

	it('resolves broadcast loudness to -23 while streaming keeps the draft value', () => {
		const broadcast = baseDraft();
		(broadcast.audio as RawDraft).targetStandard = 'broadcast-tv';
		(broadcast.audio as RawDraft).loudnessTargetLufs = -16;
		const broadcastPlan = compileDjMixRenderPlan(djMixDraftSchema.parse(broadcast));
		expect(broadcastPlan.audio).toMatchObject({
			targetStandard: 'broadcast-tv',
			loudnessTargetLufs: -23
		});

		const streaming = baseDraft();
		const streamingPlan = compileDjMixRenderPlan(djMixDraftSchema.parse(streaming));
		expect(streamingPlan.audio).toMatchObject({
			targetStandard: 'streaming',
			loudnessTargetLufs: -14
		});
	});

	it('parses old drafts without a visual block', () => {
		const parsed = djMixDraftSchema.safeParse(baseDraft());
		expect(parsed.success).toBe(true);
		if (!parsed.success) return;
		expect(parsed.data.visual).toBeUndefined();
		expect(parsed.data.branding.stationBug).toBeUndefined();
	});
});
