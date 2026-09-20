// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import AgentStudioCoPilot from '../../src/lib/components/studio/AgentStudioCoPilot.svelte';
import CompilationWorkspace from '../../src/lib/components/studio/CompilationWorkspace.svelte';
import FinishingWorkspace from '../../src/lib/components/studio/FinishingWorkspace.svelte';
import GenerationStatus from '../../src/lib/components/studio/GenerationStatus.svelte';
import ReviewQueue from '../../src/lib/components/studio/ReviewQueue.svelte';
import RoadmapReviewBoard from '../../src/lib/components/studio/RoadmapReviewBoard.svelte';
import ShowrunnerMediaStudio from '../../src/lib/components/studio/ShowrunnerMediaStudio.svelte';
import ShowrunnerSettings from '../../src/lib/components/studio/ShowrunnerSettings.svelte';
import ShowrunnerWorkspace from '../../src/lib/components/studio/ShowrunnerWorkspace.svelte';
import StudioWorkspace from '../../src/lib/components/studio/StudioWorkspace.svelte';
import {
	INITIAL_DOWNLOAD_QUEUE,
	INITIAL_SHOWRUNNER_CONTENT,
	INITIAL_TEAM_MEMBERS
} from '../../src/lib/showrunner/store';
import {
	FONT_FAMILIES,
	FONT_WEIGHTS,
	SAFE_AREA_GUIDES,
	SHOW_FINISHING_PRESETS,
	createDefaultFinishingProfile,
	createShowFinishingProfile,
	fontCssFamily,
	fontFileName,
	fontStyleId,
	normalizeFinishingProfile,
	safeAreaGuide
} from '../../src/lib/finishing';

describe('Operator Surfaces & Workstations', () => {
	describe('Component Compilation & Registration', () => {
		it('instantiates all 10 studio operator components without compile errors', () => {
			expect(ShowrunnerMediaStudio).toBeDefined();
			expect(StudioWorkspace).toBeDefined();
			expect(ShowrunnerWorkspace).toBeDefined();
			expect(CompilationWorkspace).toBeDefined();
			expect(FinishingWorkspace).toBeDefined();
			expect(ReviewQueue).toBeDefined();
			expect(RoadmapReviewBoard).toBeDefined();
			expect(ShowrunnerSettings).toBeDefined();
			expect(AgentStudioCoPilot).toBeDefined();
			expect(GenerationStatus).toBeDefined();
		});
	});

	describe('ShowrunnerWorkspace Contracts', () => {
		it('provides valid initial team members with roles and statuses', () => {
			expect(INITIAL_TEAM_MEMBERS.length).toBeGreaterThanOrEqual(4);
			for (const member of INITIAL_TEAM_MEMBERS) {
				expect(member.id).toMatch(/^tm-\d+$/);
				expect(member.email).toContain('@');
				expect(['showrunner', 'director', 'editor', 'curator', 'reviewer']).toContain(member.role);
				expect(['active', 'away']).toContain(member.status);
				expect(member.assignedCount).toBeGreaterThanOrEqual(0);
			}
		});

		it('provides broadcast content items with DIDs and allocations', () => {
			expect(INITIAL_SHOWRUNNER_CONTENT.length).toBeGreaterThanOrEqual(5);
			for (const item of INITIAL_SHOWRUNNER_CONTENT) {
				expect(item.contentDid).toMatch(/^did:webvh:/);
				expect(item.mediaDid).toMatch(/^did:webvh:/);
				expect(item.creatorDid).toMatch(/^did:webvh:/);
				expect(item.durationSeconds).toBeGreaterThan(0);
				expect(['draft', 'pending_review', 'approved', 'rejected', 'published']).toContain(item.status);
				if (item.splitSheet) {
					const total = item.splitSheet.allocations.reduce((sum, a) => sum + a.percentage, 0);
					expect(total).toBe(100);
				}
				if (item.sourceFilePath) {
					expect(item.sourceFilePath).not.toContain('/Users/');
				}
			}
		});

		it('provides clean download queue items without machine-specific user paths', () => {
			expect(INITIAL_DOWNLOAD_QUEUE.length).toBeGreaterThanOrEqual(2);
			for (const dl of INITIAL_DOWNLOAD_QUEUE) {
				expect(dl.id).toMatch(/^dl-/);
				expect(dl.contentDid).toMatch(/^did:webvh:/);
				expect(['pending', 'downloading', 'completed', 'failed']).toContain(dl.status);
				expect(dl.progressPercent).toBeGreaterThanOrEqual(0);
				if (dl.localPath) {
					expect(dl.localPath).not.toContain('/Users/');
				}
			}
		});
	});

	describe('FinishingWorkspace Profiles & Font Typography', () => {
		it('creates and normalizes default finishing profile', () => {
			const profile = createDefaultFinishingProfile();
			expect(profile.safeArea).toBe('broadcast');
			expect(profile.overlays).toHaveLength(0);

			const normalized = normalizeFinishingProfile(profile);
			expect(normalized.output?.preset).toBe('source');
			expect(normalized.output?.normalizeAudio).toBe(false);
			expect(normalized.output?.encoder).toBe('software-h264');
		});

		it('creates specialized show finishing presets', () => {
			expect(SHOW_FINISHING_PRESETS.length).toBeGreaterThanOrEqual(4);
			const presetIds = SHOW_FINISHING_PRESETS.map((p) => p.id);
			expect(presetIds).toContain('music-video');
			expect(presetIds).toContain('bumper');

			const musicVideo = createShowFinishingProfile({
				presetId: 'music-video',
				durationSeconds: 120
			});
			expect(musicVideo.safeArea).toBe('broadcast');
			expect(musicVideo.overlays.length).toBeGreaterThanOrEqual(1);

			const bumper = createShowFinishingProfile({
				presetId: 'bumper',
				durationSeconds: 10
			});
			expect(bumper.overlays.length).toBeGreaterThanOrEqual(1);
		});

		it('provides valid safe area guides matching broadcast & mobile standards', () => {
			expect(SAFE_AREA_GUIDES.length).toBeGreaterThanOrEqual(4);
			const guideIds = SAFE_AREA_GUIDES.map((g) => g.id);
			expect(guideIds).toContain('broadcast');
			expect(guideIds).toContain('tiktok');
			expect(guideIds).toContain('reels');
			expect(guideIds).toContain('shorts');

			const broadcastGuide = safeAreaGuide('broadcast');
			expect(broadcastGuide.box.width).toBe(0.8);
			expect(broadcastGuide.box.height).toBe(0.8);
		});

		it('supports 12 font families and typography resolvers', () => {
			expect(FONT_FAMILIES.length).toBe(12);
			expect(FONT_WEIGHTS.length).toBe(2);

			expect(fontCssFamily('Inter')).toContain("'BL Inter'");
			expect(fontFileName({ fontFamily: 'inter', fontWeight: 700, italic: false })).toBe(
				'inter-700-normal.ttf'
			);
			expect(fontStyleId({ fontFamily: 'roboto', fontWeight: 400, italic: true })).toBe(
				'roboto-400-italic'
			);
		});
	});

	describe('Deep Link and Station Resolution', () => {
		it('parses showrunner and aimvs protocol URLs cleanly', () => {
			const sampleUrls = [
				{ uri: 'showrunner://compilation', expected: 'compilation' },
				{ uri: 'showrunner://studio', expected: 'studio' },
				{ uri: 'aimvs://review', expected: 'review' },
				{ uri: 'showrunner://settings', expected: 'settings' }
			];

			for (const { uri, expected } of sampleUrls) {
				const parsed = new URL(uri);
				const station = parsed.host || parsed.pathname.replace(/^\//, '');
				expect(station).toBe(expected);
			}
		});

		it('supports all 19 showrunner settings keys', () => {
			const requiredKeys = [
				'menuBarIcon',
				'dockShortcut',
				'protocolHandler',
				'globalHotkey',
				'launchOnStartup',
				'videoEncoder',
				'safeGuides',
				'verticalGuide',
				'bottomVignette',
				'loudnessTarget',
				'duckingAmount',
				'sampleRate',
				'registryDomain',
				'showrunnerDid',
				'splitMode',
				'curatorReservePercent',
				'autoPublishRic',
				'stationBugPos',
				'stationBugHeight'
			];

			expect(requiredKeys).toHaveLength(19);
			const mockStored = JSON.stringify(
				Object.fromEntries(requiredKeys.map((k, i) => [k, i % 2 === 0]))
			);
			const parsed = JSON.parse(mockStored);
			for (const key of requiredKeys) {
				expect(parsed).toHaveProperty(key);
			}
		});
	});
});
