// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseSignalStatsOutput } from '../../src/lib/server/analysis/contextual-intelligence';
import {
	batchUpsertEnrichedMetadata,
	findEnrichedMetadata,
	readEnrichedMetadataLibrary
} from '../../src/lib/server/enriched-metadata-store';
import { refineConceptToV4 } from '../../src/lib/server/concept-refinement';
import {
	CONTEXTUAL_CATALOG_SCHEMA,
	type ContextualCatalogItem,
	type ContextualCatalogStore
} from '../../src/lib/show-compiler/concept-drafter';
import { selectFreshChallengers } from '../../src/lib/show-compiler/iterative-refiner';

const tempDirs: string[] = [];
function makeTempDir(): string {
	const dir = mkdtempSync(join(tmpdir(), 'v4-refiner-test-'));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	for (const d of tempDirs.splice(0)) {
		rmSync(d, { recursive: true, force: true });
	}
});

function makeCatalogItem(
	idx: number,
	overrides: Partial<ContextualCatalogItem> = {}
): ContextualCatalogItem {
	const id = `local-clip-${idx}`;
	return {
		key: `local:${id}`,
		localCatalogId: id,
		contentDid: `did:aimvs:clip-${idx}`,
		mediaDid: null,
		sha256: idx.toString(16).padStart(64, '0'),
		title: `Track ${idx}`,
		creatorName: `Creator ${idx}`,
		creatorDid: null,
		creatorEmail: null,
		handle: null,
		platform: null,
		description: 'Cinematic sci-fi neon journey',
		genre: 'Electronic',
		kind: 'clip',
		format: 'music_video',
		durationSeconds: 180,
		width: 1920,
		height: 1080,
		hasAudio: true,
		availability: 'local_ready',
		localPath: null,
		brandedPath: null,
		reviewDecision: 'approved',
		researchStatus: 'verified',
		safetyStatus: 'pass',
		isPremiere: false,
		sourceIds: ['local:show-compiler'],
		sourceNames: ['Local Show Compiler Library'],
		primarySourceType: 'local',
		primarySourceName: 'Local Show Compiler Library',
		primarySourceBaseUrl: null,
		downloadPolicy: 'local_ready',
		remoteStatus: null,
		uploadedAt: null,
		thumbnailUrl: null,
		airingCount: 0,
		playlistAppearances: 0,
		lastAiredAt: null,
		daysSinceLastAired: null,
		neverAired: true,
		isFavorite: false,
		priorEpisodes: [],
		integratedLufs: -14.2,
		bpm: 105,
		energy: 0.45,
		energyBand: 'mid',
		openingCadence: 'ambient_build',
		endingCadence: 'soft_fade',
		recommendedExitTemplate: 'gentle_linger',
		visualAnalysisVersion: 2,
		visualPacing: 'measured',
		visualTone: 'moody_twilight',
		colorSaturation: 'rich',
		dominantPalette: 'cool_cyan',
		cutsPerMinute: 10,
		averageLuminance: 88,
		averageSaturation: 64,
		speechVsMusicHint: 'balanced_vocal',
		tags: [],
		moods: ['cinematic', 'dreamy'],
		themes: ['cosmic', 'noir'],
		seasons: [],
		narrativeWeight: 0.6,
		signalDossierSlug: null,
		signalSummary: null,
		searchText: `track ${idx} creator ${idx} cosmic noir cinematic sci-fi`,
		...overrides
	};
}

describe('deep visual analysis, living metadata library, and 3-round V4 refinement', () => {
	it('parses FFmpeg signalstats frame metrics into visual cinematography profile', () => {
		const fakeSignalStats = [
			'frame:0 pts:0 pts_time:0',
			'lavfi.signalstats.YAVG=58.2',
			'lavfi.signalstats.UAVG=136.5',
			'lavfi.signalstats.VAVG=118.4',
			'lavfi.signalstats.SATAVG=48.0',
			'lavfi.signalstats.YDIF=4.5',
			'frame:1 pts:1 pts_time:1',
			'lavfi.signalstats.YAVG=61.0',
			'lavfi.signalstats.UAVG=138.0',
			'lavfi.signalstats.VAVG=117.0',
			'lavfi.signalstats.SATAVG=52.0',
			'lavfi.signalstats.YDIF=28.4',
			'frame:2 pts:2 pts_time:2',
			'lavfi.signalstats.YAVG=59.5',
			'lavfi.signalstats.UAVG=137.0',
			'lavfi.signalstats.VAVG=119.0',
			'lavfi.signalstats.SATAVG=50.0',
			'lavfi.signalstats.YDIF=6.1',
			'frame:3 pts:3 pts_time:3',
			'lavfi.signalstats.YAVG=62.0',
			'lavfi.signalstats.UAVG=139.0',
			'lavfi.signalstats.VAVG=116.5',
			'lavfi.signalstats.SATAVG=54.0',
			'lavfi.signalstats.YDIF=31.0'
		].join('\n');

		const profile = parseSignalStatsOutput(fakeSignalStats, 60);
		expect(profile).not.toBeNull();
		expect(profile?.sampleCount).toBe(4);
		expect(profile?.visualTone).toBe('noir_dark');
		expect(profile?.dominantPalette).toBe('cool_cyan');
		expect(profile?.sceneCutCount).toBe(2);
		expect(profile?.cutsPerMinute).toBe(2);
		expect(profile?.visualPacing).toBe('contemplative');
	});

	it('cumulatively merges Living Enriched Metadata Library without wiping prior notes or tags', async () => {
		const dir = makeTempDir();
		const sha = 'a'.repeat(64);

		await batchUpsertEnrichedMetadata(dir, [
			{
				sha256: sha,
				contentDid: 'did:aimvs:test-1',
				localCatalogId: 'local-1',
				title: 'Neon Horizon',
				creatorName: 'Vega',
				editorialTags: ['movie_night'],
				themes: ['cosmic'],
				cinematicNote: 'Slow anamorphic pan',
				reviewEvent: {
					compId: 'comp-13',
					round: 1,
					action: 'evaluated',
					score: 76,
					note: 'Round 1 challenger'
				}
			}
		]);

		await batchUpsertEnrichedMetadata(dir, [
			{
				sha256: sha,
				contentDid: 'did:aimvs:test-1',
				localCatalogId: 'local-1',
				title: 'Neon Horizon',
				creatorName: 'Vega',
				editorialTags: ['after_credits'],
				themes: ['noir'],
				cinematicNote: 'Soft fade landing',
				reviewEvent: {
					compId: 'comp-15',
					round: 3,
					action: 'selected',
					score: 88,
					note: 'Confirmed V4 closer'
				}
			}
		]);

		const lib = readEnrichedMetadataLibrary(dir);
		expect(lib.totalEntries).toBe(1);
		const entry = findEnrichedMetadata(lib, { sha256: sha });
		expect(entry).not.toBeNull();
		expect(entry?.enrichmentCount).toBe(2);
		expect(entry?.editorialTags).toEqual(expect.arrayContaining(['movie_night', 'after_credits']));
		expect(entry?.themes).toEqual(expect.arrayContaining(['cosmic', 'noir']));
		expect(entry?.cinematicNotes).toEqual(
			expect.arrayContaining(['Slow anamorphic pan', 'Soft fade landing'])
		);
		expect(entry?.timesEvaluated).toBe(2);
		expect(entry?.timesSelected).toBe(1);
		expect(entry?.reviewHistory).toHaveLength(2);
	});

	it('brings in strictly disjoint fresh challenger waves across Rounds 1, 2, and 3 and produces Version 4', async () => {
		const dir = makeTempDir();
		const items: ContextualCatalogItem[] = [];

		// 6 weaker seed tracks (high prior play count + vivid bright clash for afterglow)
		for (let i = 1; i <= 6; i += 1) {
			items.push(
				makeCatalogItem(i, {
					title: `Old Rotation ${i}`,
					neverAired: false,
					airingCount: 5,
					daysSinceLastAired: 2,
					energy: 0.78,
					energyBand: 'high',
					visualTone: 'vivid_bright',
					themes: ['club_electronic'],
					moods: ['energetic'],
					searchText: `old rotation ${i} club electronic`
				})
			);
		}
		// 24 strong fresh cosmic noir challengers
		for (let i = 7; i <= 30; i += 1) {
			items.push(
				makeCatalogItem(i, {
					title: `Cosmic Noir Dream ${i}`,
					neverAired: true,
					airingCount: 0,
					energy: 0.34,
					energyBand: 'chill',
					visualTone: 'noir_dark',
					visualPacing: 'contemplative',
					themes: ['cosmic', 'noir', 'surreal'],
					moods: ['dreamy', 'cinematic', 'dark'],
					searchText: `cosmic noir dream ${i} midnight afterglow atmospheric ambient`
				})
			);
		}

		const store: ContextualCatalogStore = {
			schema: CONTEXTUAL_CATALOG_SCHEMA,
			syncedAt: new Date().toISOString(),
			broadcastHistorySyncedAt: new Date().toISOString(),
			sources: [],
			totals: {
				total: items.length,
				localReady: items.length,
				localPendingApproval: 0,
				remoteDownloadable: 0,
				remoteGrantRequired: 0,
				withIntelligence: items.length,
				withVisualAnalysis: items.length,
				enrichedLibraryCount: 0,
				withPlayHistory: 6,
				neverAired: 24,
				narrativeOrFilm: 0,
				withSignalDossier: 0
			},
			items
		};

		const req = {
			title: 'After-Credits Midnight Drift',
			concept: 'Late-night cosmic noir ambient afterglow wind-down with hypnotic visuals',
			arcStyle: 'midnight_afterglow' as const,
			targetMinutes: 18,
			preferFresh: true
		};

		// Verify selectFreshChallengers produces disjoint waves across rounds
		const seedIds = new Set(['local-clip-1', 'local-clip-2', 'local-clip-3', 'local-clip-4', 'local-clip-5', 'local-clip-6']);
		const seen = new Set(seedIds);
		const w1 = selectFreshChallengers(store, seedIds, seen, req, 6, 1);
		for (const c of w1) seen.add(c.localCatalogId!);
		const w2 = selectFreshChallengers(store, seedIds, seen, req, 6, 2);
		for (const c of w2) seen.add(c.localCatalogId!);
		const w3 = selectFreshChallengers(store, seedIds, seen, req, 6, 3);
		expect(w1).toHaveLength(6);
		expect(w2).toHaveLength(6);
		expect(w3).toHaveLength(6);
		const allWaveIds = [...w1, ...w2, ...w3].map((c) => c.localCatalogId);
		expect(new Set(allWaveIds).size).toBe(18);

		// Run full 3-round -> V4 refinement starting from the 6 weaker seed tracks
		const result = await refineConceptToV4({
			outDir: dir,
			artifactRoot: dir,
			store,
			req,
			seedClipIds: [...seedIds],
			seedCompId: 'comp-15',
			challengersPerRound: 6,
			skipFfmpeg: true
		});

		expect(result.refinementTrace.version).toBe(4);
		expect(result.refinementTrace.roundsCompleted).toBe(3);
		expect(result.refinementTrace.rounds).toHaveLength(3);
		expect(result.refinementTrace.totalNewChallengersEvaluated).toBe(18);
		expect(result.refinementTrace.finalScore).toBeGreaterThan(result.refinementTrace.initialScore);
		expect(result.proposal.concept.refinementTrace?.version).toBe(4);
		expect(result.proposal.concept.curatorialNotes).toContain(
			`${result.proposal.stats.neverAiredCount} never-aired, 0 rested (30d+)`
		);

		// Verify Living Enriched Metadata Library persisted cumulative review logs
		const lib = readEnrichedMetadataLibrary(dir);
		expect(lib.totalEntries).toBeGreaterThanOrEqual(18);
	});
});
