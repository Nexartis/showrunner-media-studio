// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { clearPlaylistMetadata } from '../../src/lib/show-compiler/client';
import { planCompilationFit } from '../../src/lib/dj-mix/compilation-fit';
import {
	BROADCAST_TRANSITION_TEMPLATES,
	CURATED_TRANSITION_COMBOS,
	VISUAL_TRANSITION_EFFECTS,
	formatTransitionSummaryBadge,
	isCustomTransitionSpec,
	resolveBoundaryTransition,
	suggestCompilationTransitions
} from '../../src/lib/show-compiler/transition-templates';
import {
	buildBroadcastDiscoveryReport,
	extractContextualFacets,
	getBroadcastHistory,
	type BroadcastHistorySnapshot
} from '../../src/lib/server/showrunner-broadcast-history';
import {
	analyzeMonoPcmEnergyAndBpm,
	boundaryEdgeSeconds,
	classifyBoundaryCadences,
	parseBlackIntervals,
	parseLoudnormJson,
	parseSilenceIntervals
} from '../../src/lib/server/analysis/contextual-intelligence';
import { getStudioActionRegistry } from '../../src/lib/server/agent-os/action-registry';

describe('Broadcast Transition Templates & Frame-Accurate Pacing Planner', () => {
	it('exposes curated restrained templates and resolves exact 30fps frames', () => {
		expect(BROADCAST_TRANSITION_TEMPLATES.length).toBeGreaterThanOrEqual(7);
		const dramatic = resolveBoundaryTransition({ templateId: 'dramatic_breath' }, 30);
		expect(dramatic.fadeOutFrames).toBe(36); // 1.2s
		expect(dramatic.pauseFrames).toBe(54); // 1.8s breathing room
		expect(dramatic.fadeInFrames).toBe(12); // 0.4s
		expect(dramatic.audioCurve).toBe('exp');

		const linger = resolveBoundaryTransition({ templateId: 'gentle_linger' }, 30);
		expect(linger.holdLastFrameFrames).toBe(18); // 0.6s hold
		expect(linger.pauseFrames).toBe(30); // 1.0s black pause
	});

	it('suggests Dramatic Breath for dramatic endings, Tight Bumper / Hard Cut for premieres, and Respect Natural Fade for pre-faded clips', () => {
		const report = suggestCompilationTransitions([
			{
				id: 'bumper-premiere',
				title: 'World Premiere Drop',
				kind: 'bumper',
				role: 'premiere'
			},
			{
				id: 'clip-1',
				title: 'Neon Overdrive',
				kind: 'clip',
				openingCadence: 'cold_open',
				endingCadence: 'hard_stop',
				energyBand: 'high'
			},
			{
				id: 'clip-2',
				title: 'The Unfinished Prayer',
				kind: 'clip',
				openingCadence: 'ambient_build',
				endingCadence: 'dramatic_tail',
				energyBand: 'chill',
				moods: ['dramatic']
			},
			{
				id: 'clip-3',
				title: 'Midnight Horizon',
				kind: 'clip',
				endingCadence: 'soft_fade',
				tailBlackSeconds: 1.1,
				energyBand: 'mid'
			},
			{
				id: 'clip-4',
				title: 'Final Anthem',
				kind: 'clip',
				energyBand: 'upbeat'
			}
		]);

		expect(report.suggestions[0].suggested.templateId).toBe('hard_cut');
		expect(report.suggestions[1].suggested.templateId).toBe('gentle_linger');
		expect(report.suggestions[2].suggested.templateId).toBe('dramatic_breath');
		expect(report.suggestions[3].suggested.templateId).toBe('natural_tail');
		expect(report.recommendedChanges.length).toBe(4);
		expect(report.totalRuntimeDeltaSeconds).toBeGreaterThan(2);
	});

	it('applies variable per-boundary pause & hold frames in planCompilationFit while keeping source frameCount exact', () => {
		const clips = [
			{ id: 'c1', durationSeconds: 10 },
			{ id: 'c2', durationSeconds: 10 },
			{ id: 'c3', durationSeconds: 10 }
		];
		const basePlan = planCompilationFit({
			fps: 30,
			clips,
			broadcast: {
				showId: 'comp-01',
				items: [
					{ id: 'c1', kind: 'clip' },
					{ id: 'c2', kind: 'clip' },
					{ id: 'c3', kind: 'clip' }
				]
			}
		});
		// Standard: 300 + 3 + 300 + 3 + 300 = 906 frames
		expect(basePlan.totalFrames).toBe(906);

		const pacedPlan = planCompilationFit({
			fps: 30,
			clips,
			broadcast: {
				showId: 'comp-01',
				items: [
					{ id: 'c1', kind: 'clip', transitionToNext: { templateId: 'dramatic_breath' } }, // +54 pause frames
					{ id: 'c2', kind: 'clip', transitionToNext: { templateId: 'hard_cut' } }, // +0 pause frames
					{ id: 'c3', kind: 'clip' }
				]
			}
		});
		// 300 + 54 + 300 + 0 + 300 = 954 frames
		expect(pacedPlan.totalFrames).toBe(954);
		const clipSegments = pacedPlan.segments.filter((s) => s.kind === 'clip');
		// Source frame counts MUST stay exact (300 each) so programming audit never flags trimming
		expect(clipSegments.map((s) => s.frameCount)).toEqual([300, 300, 300]);
		expect(clipSegments[0].transitionOut?.templateId).toBe('dramatic_breath');
		expect(clipSegments[1].fadeInFrames).toBe(12); // 0.4s from dramatic_breath
		expect(clipSegments[1].transitionOut?.templateId).toBe('hard_cut');
		expect(clipSegments[2].fadeInFrames).toBe(0);
	});

	it('exposes the 27 FFmpeg visual xfade effects, dip colors, edge polish FX, and zero-gap xfade planning', () => {
		expect(VISUAL_TRANSITION_EFFECTS.length).toBe(28);
		expect(CURATED_TRANSITION_COMBOS.length).toBeGreaterThanOrEqual(6);

		const wipe = resolveBoundaryTransition(
			{
				templateId: 'standard_broadcast',
				visualEffect: 'smoothleft',
				effectDurationSeconds: 0.75,
				audioCurve: 'qsin'
			},
			30
		);
		expect(wipe.visualEffect).toBe('smoothleft');
		expect(wipe.xfadeFrames).toBe(23);
		expect(formatTransitionSummaryBadge(wipe)).toBe('Soft ← · 0.75s');
		expect(
			isCustomTransitionSpec(
				{ templateId: 'standard_broadcast', visualEffect: 'smoothleft', effectDurationSeconds: 0.75 },
				'standard_broadcast'
			)
		).toBe(true);

		const blurWhite = resolveBoundaryTransition(
			{
				templateId: 'dramatic_breath',
				dipColor: 'white',
				edgeEffect: 'blur'
			},
			30
		);
		expect(blurWhite.dipColor).toBe('white');
		expect(blurWhite.edgeEffect).toBe('blur');
		expect(formatTransitionSummaryBadge(blurWhite)).toContain('flash');
		expect(formatTransitionSummaryBadge(blurWhite)).toContain('Blur');

		const xfadePlan = planCompilationFit({
			fps: 30,
			clips: [
				{ id: 'c1', durationSeconds: 10 },
				{ id: 'c2', durationSeconds: 10 }
			],
			broadcast: {
				showId: 'comp-01',
				items: [
					{
						id: 'c1',
						kind: 'clip',
						transitionToNext: {
							templateId: 'standard_broadcast',
							visualEffect: 'circleopen',
							effectDurationSeconds: 0.8
						}
					},
					{ id: 'c2', kind: 'clip' }
				]
			}
		});
		// Visual xfade removes black pause gap and zeroes incoming fade-in on c2
		const clipSegs = xfadePlan.segments.filter((s) => s.kind === 'clip');
		expect(xfadePlan.segments.filter((s) => s.kind === 'pause').length).toBe(0);
		expect(clipSegs[0].transitionOut?.visualEffect).toBe('circleopen');
		expect(clipSegs[0].transitionOut?.xfadeFrames).toBe(24);
		expect(clipSegs[1].fadeInFrames).toBe(0);
	});
});

describe('Prior Broadcast History & Contextual Discovery', () => {
	it('keeps local catalog identity and drops playlist details after access changes', () => {
		const clean = clearPlaylistMetadata({
			id: 'clip', path: 'file', name: 'Song', durationSeconds: 30, kind: 'clip',
			priorEpisodes: ['Removed'], seasonalTags: ['winter'], playlistAppearances: 2, isFavorite: true
		});
		expect(clean).toMatchObject({ name: 'Song', path: 'file', priorEpisodes: [], seasonalTags: [] });
		expect(clean.playlistAppearances).toBeUndefined();
		expect(clean.isFavorite).toBeUndefined();
	});

	it('extracts seasonal, mood, and theme facets from titles & descriptions', () => {
		const christmas = extractContextualFacets("Hallelujah, It's Christmas — acoustic winter prayer ballad");
		expect(christmas.seasons).toEqual(expect.arrayContaining(['christmas', 'holiday', 'winter']));
		expect(christmas.moods).toEqual(expect.arrayContaining(['dramatic', 'chill']));
		expect(christmas.themes).toContain('faith');

		const scifi = extractContextualFacets('Phantom of the Code — dark cyberpunk neon synthwave');
		expect(scifi.moods).toContain('dark');
		expect(scifi.themes).toEqual(expect.arrayContaining(['sci_fi', 'retro']));
	});

	it('classifies Greatest Hits, Unplayed Gems, Rested Classics, and Seasonal Matches cleanly', () => {
		const snapshot: BroadcastHistorySnapshot = {
			schema: 'aimvs-broadcast-history/v1',
			fetchedAt: '2026-12-04T00:00:00.000Z',
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			source: 'live',
			warnings: [],
			totals: {
				episodes: 2,
				publishedEpisodes: 2,
				uniqueTrackedContentDids: 3,
				totalVerifiedAirings: 9,
				favorites: 1
			},
			favorites: ['did:hit'],
			episodes: [],
			byContentDid: {
				'did:gem': {
					contentDid: 'did:gem', title: 'Christmas', creatorName: 'Artist',
					airingCount: 0, playlistAppearances: 0, firstAiredAt: null,
					lastAiredAt: null, daysSinceLastAired: null, neverAired: true,
					isFavorite: false, episodeIds: [], episodeTitles: [], seasonalTags: []
				},
				'did:hit': {
					contentDid: 'did:hit',
					title: 'Synapse',
					creatorName: 'Binary Beats',
					airingCount: 7,
					playlistAppearances: 3,
					firstAiredAt: '2026-09-01T00:00:00.000Z',
					lastAiredAt: '2026-11-28T00:00:00.000Z',
					daysSinceLastAired: 6,
					neverAired: false,
					isFavorite: true,
					episodeIds: ['ep-1', 'ep-2', 'ep-3'],
					episodeTitles: ['Week 40', 'Week 44', 'Week 48'],
					seasonalTags: []
				},
				'did:rested': {
					contentDid: 'did:rested',
					title: 'Spooky Night',
					creatorName: 'Ghost Crew',
					airingCount: 2,
					playlistAppearances: 1,
					firstAiredAt: '2026-08-01T00:00:00.000Z',
					lastAiredAt: '2026-08-15T00:00:00.000Z',
					daysSinceLastAired: 111,
					neverAired: false,
					isFavorite: false,
					episodeIds: ['ep-old'],
					episodeTitles: ['Halloween Special'],
					seasonalTags: ['halloween']
				}
			}
		};

		const report = buildBroadcastDiscoveryReport(snapshot, [
			{ id: 'local-1', title: 'Synapse', contentDid: 'did:hit', kind: 'clip', durationSeconds: 210 },
			{ id: 'local-2', title: "Hallelujah, It's Christmas", contentDid: 'did:gem', kind: 'clip', durationSeconds: 240 },
			{ id: 'unknown', contentDid: 'did:missing', kind: 'clip' },
			{ id: 'local-3', title: 'World Premiere Bumper', contentDid: 'did:bmp', kind: 'bumper', durationSeconds: 12 }
		]);

		expect(report.greatestHits[0].contentDid).toBe('did:hit');
		expect(report.unplayedGems.map((g) => g.contentDid)).toEqual(['did:gem']);
		expect(report.restedClassics.map((r) => r.contentDid)).toEqual(['did:rested']);
		expect(report.favorites.map((f) => f.contentDid)).toEqual(['did:hit']);
		expect(report.seasonalMatches.map((s) => s.contentDid)).toEqual(expect.arrayContaining(['did:gem', 'did:rested']));
	});

	it('does not fetch musicvideochannel.ai unless channelOrigin or SHOWRUNNER_CHANNEL_ORIGIN is explicitly configured', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'broadcast-history-isolation-'));
		const prevChannelOrigin = process.env.SHOWRUNNER_CHANNEL_ORIGIN;
		delete process.env.SHOWRUNNER_CHANNEL_ORIGIN;
		try {
			const jwtPayload = Buffer.from(
				JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })
			).toString('base64url');
			const session = {
				schemaVersion: 1 as const,
				plane: 'prod' as const,
				email: 'producer@myshow.tv',
				accessToken: `hdr.${jwtPayload}.sig`,
				refreshToken: 'fixture-refresh',
				showrunnerDid: 'did:webvh:showrunner:myshow',
				showrunnerSlug: 'myshow',
				showrunnerName: 'MyShow',
				siteDid: 'did:example:myshow',
				siteSlug: 'myshow',
				siteLabel: 'myshow.tv',
				showrunnerBaseUrl: 'https://myshow.tv',
				role: 'producer',
				connectedAt: '2026-12-01T00:00:00.000Z',
				updatedAt: '2026-12-01T00:00:00.000Z'
			};

			const calledUrls: string[] = [];
			const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				calledUrls.push(url);
				if (url.startsWith('https://myshow.tv/api/showrunner/playlists')) {
					return Response.json({ success: true, data: [] });
				}
				if (url.startsWith('https://channel.myshow.tv/api/broadcasts')) {
					return Response.json({ broadcasts: [], slots: [] });
				}
				return new Response('unexpected', { status: 404 });
			}) as unknown as typeof fetch;

			const withoutChannel = await getBroadcastHistory({
				outDir,
				forceRefresh: true,
				session,
				fetchImpl
			});
			expect(withoutChannel.episodes).toEqual([]);
			expect(calledUrls.some((u) => u.includes('musicvideochannel.ai'))).toBe(false);
			expect(calledUrls).toEqual([
				'https://myshow.tv/api/showrunner/playlists?includeAll=true'
			]);

			calledUrls.length = 0;
			await getBroadcastHistory({
				outDir,
				forceRefresh: true,
				session,
				channelOrigin: 'https://channel.myshow.tv',
				fetchImpl
			});
			expect(calledUrls).toContain('https://channel.myshow.tv/api/broadcasts');
			expect(calledUrls).toHaveLength(2);
		} finally {
			if (prevChannelOrigin === undefined) delete process.env.SHOWRUNNER_CHANNEL_ORIGIN;
			else process.env.SHOWRUNNER_CHANNEL_ORIGIN = prevChannelOrigin;
			rmSync(outDir, { recursive: true, force: true });
		}
	});
});

describe('Contextual Video Intelligence Parsers & DSP', () => {
	it('parses FFmpeg loudnorm JSON, silencedetect, and blackdetect edge windows accurately', () => {
		const loud = parseLoudnormJson(
			`[Parsed_loudnorm_0] {\n  "input_i" : "-14.25",\n  "input_tp" : "-0.85",\n  "input_lra" : "6.40"\n}`
		);
		expect(loud).toEqual({ integratedLufs: -14.25, truePeakDbtp: -0.85, loudnessRangeLu: 6.4 });

		const silences = parseSilenceIntervals(
			'silence_start: 0.0\nsilence_end: 0.9 | silence_duration: 0.9\nsilence_start: 178.4\n',
			180
		);
		expect(boundaryEdgeSeconds(silences, 180)).toEqual({ headSeconds: 0.9, tailSeconds: 1.6 });

		const blacks = parseBlackIntervals(
			'black_start:0 black_end:0.6 black_duration:0.6\nblack_start:178.8 black_end:180 black_duration:1.2'
		);
		expect(boundaryEdgeSeconds(blacks, 180)).toEqual({ headSeconds: 0.6, tailSeconds: 1.2 });

		const cadence = classifyBoundaryCadences({
			headSilenceSeconds: 0.9,
			tailSilenceSeconds: 1.6,
			headBlackSeconds: 0.6,
			tailBlackSeconds: 1.2,
			introRmsDb: -24,
			bodyRmsDb: -12,
			tailDecayDb: 11,
			energyBand: 'chill',
			moods: ['dramatic']
		});
		expect(cadence.openingCadence).toBe('fade_in');
		expect(cadence.endingCadence).toBe('dramatic_tail');
		expect(cadence.recommendedExitTemplate).toBe('dramatic_breath');
	});

	it('estimates BPM from a synthetic 120 BPM pulsed PCM buffer', () => {
		const sr = 8000;
		const seconds = 12;
		const buf = Buffer.alloc(sr * seconds * 4);
		for (let i = 0; i < sr * seconds; i += 1) {
			const t = i / sr;
			// 2 beats/sec = 120 BPM sharp percussive envelope
			const beatPhase = (t * 2) % 1;
			const env = beatPhase < 0.08 ? Math.exp(-beatPhase * 35) : 0.05;
			const sample = env * Math.sin(2 * Math.PI * 220 * t) * 0.6;
			buf.writeFloatLE(sample, i * 4);
		}
		const res = analyzeMonoPcmEnergyAndBpm(buf, sr);
		expect(res.bpm).not.toBeNull();
		expect(Math.abs((res.bpm ?? 0) - 120)).toBeLessThanOrEqual(4);
	});
});

describe('Agent OS Compiler Tool Registration', () => {
	it('registers all 6 compiler intelligence, broadcast history, and transition advisor tools', () => {
		const registry = getStudioActionRegistry();
		const expected = [
			'compiler_inspect_show',
			'compiler_broadcast_history',
			'compiler_search_catalog',
			'compiler_analyze_clips',
			'compiler_suggest_transitions',
			'compiler_apply_transitions'
		];
		for (const name of expected) {
			const action = registry.get(name);
			expect(action, `Expected ${name} to be registered`).toBeDefined();
			expect(action?.family).toBe('compiler');
		}
	});
});
