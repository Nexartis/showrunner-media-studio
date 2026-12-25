// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	CONTEXTUAL_CATALOG_SCHEMA,
	draftCompilationFromConcept,
	evaluateBuilderPool,
	type ContextualCatalogItem,
	type ContextualCatalogStore
} from '../../src/lib/show-compiler/concept-drafter';
import { syncContextualCatalog } from '../../src/lib/server/contextual-catalog';
import {
	CatalogIntelligenceStore,
	catalogIntelligenceDbPath
} from '../../src/lib/server/catalog-intelligence/store';

function makeItem(overrides: Partial<ContextualCatalogItem> & { key: string; title: string }): ContextualCatalogItem {
	return {
		localCatalogId: overrides.key.startsWith('local:') ? overrides.key.slice(6) : `id-${overrides.key}`,
		contentDid: `did:ocme:content:${overrides.key}`,
		mediaDid: null,
		sha256: null,
		creatorName: 'Test Creator',
		creatorDid: null,
		creatorEmail: null,
		handle: null,
		platform: null,
		description: 'Festive upbeat holiday music video',
		genre: 'Pop',
		kind: 'clip',
		format: 'music_video',
		durationSeconds: 180,
		width: 1920,
		height: 1080,
		hasAudio: true,
		availability: 'local_ready',
		localPath: '/tmp/fake.mp4',
		brandedPath: '/tmp/fake.mp4',
		playableOnDisk: true,
		unplayableReason: null,
		reviewDecision: 'approved',
		researchStatus: null,
		safetyStatus: 'pass',
		isPremiere: false,
		sourceIds: ['local:show-compiler', 'showrunner:aimv'],
		sourceNames: ['Local Show Compiler Library', 'musicvideoshow.ai'],
		primarySourceType: 'local',
		primarySourceName: 'Local Show Compiler Library',
		primarySourceBaseUrl: 'https://musicvideoshow.ai',
		downloadPolicy: 'local_ready',
		remoteStatus: 'branded_approved',
		uploadedAt: '2026-12-22T12:00:00Z',
		thumbnailUrl: null,
		airingCount: 0,
		playlistAppearances: 0,
		lastAiredAt: null,
		daysSinceLastAired: null,
		neverAired: true,
		isFavorite: false,
		priorEpisodes: [],
		integratedLufs: -14,
		bpm: 122,
		energy: 0.72,
		energyBand: 'upbeat',
		openingCadence: null,
		endingCadence: null,
		recommendedExitTemplate: null,
		visualAnalysisVersion: 2,
		deepAnalyzed: true,
		hasTranscript: true,
		explicitFlag: 'clean',
		tags: ['holiday'],
		moods: ['uplifting'],
		themes: ['holiday_winter'],
		seasons: ['holiday'],
		narrativeWeight: 0.2,
		signalDossierSlug: null,
		signalSummary: null,
		searchText: `${overrides.title} festive upbeat holiday pop`.toLowerCase(),
		...overrides
	};
}

function makeStore(items: ContextualCatalogItem[]): ContextualCatalogStore {
	return {
		schema: CONTEXTUAL_CATALOG_SCHEMA,
		syncedAt: '2026-12-24T00:00:00Z',
		broadcastHistorySyncedAt: null,
		sources: [],
		totals: {
			total: items.length,
			localReady: items.filter((i) => i.availability === 'local_ready').length,
			localPendingApproval: 0,
			remoteDownloadable: items.filter((i) => i.availability === 'remote_downloadable').length,
			remoteGrantRequired: 0,
			withIntelligence: items.filter((i) => i.bpm !== null).length,
			withVisualAnalysis: items.filter((i) => (i.visualAnalysisVersion ?? 0) >= 2).length,
			enrichedLibraryCount: 0,
			withPlayHistory: 0,
			neverAired: items.length,
			narrativeOrFilm: items.filter((i) => i.format === 'short_film').length,
			withSignalDossier: 0,
			playableOnDisk: items.filter((i) => i.playableOnDisk === true).length,
			offlineLocal: items.filter((i) => i.playableOnDisk === false).length,
			deepAnalyzed: items.filter((i) => i.deepAnalyzed === true).length,
			withTranscript: items.filter((i) => i.hasTranscript === true).length,
			needsCloudSync: 0
		},
		items
	};
}

describe('Compilation Builder Pool & Deep Intelligence Hydration', () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		for (const dir of tempDirs.splice(0)) {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('hard-filters offline, held, explicit, trailer, Paradox, and out-of-window items in evaluateBuilderPool', () => {
		const store = makeStore([
			makeItem({ key: 'good-1', title: 'Joyful Snowfall', creatorName: 'Luna Vega' }),
			makeItem({ key: 'offline-1', title: 'Offline Video', playableOnDisk: false, unplayableReason: 'offline_drive' }),
			makeItem({ key: 'held-1', title: 'Held Video', reviewDecision: 'held', unplayableReason: 'held' }),
			makeItem({ key: 'paradox-1', title: 'Paradox Track', creatorName: 'Paradox' }),
			makeItem({ key: 'explicit-1', title: 'Explicit Track', explicitFlag: 'viewer_discretion' }),
			makeItem({ key: 'trailer-1', title: 'Movie Trailer', format: 'trailer' }),
			makeItem({ key: 'old-1', title: 'Old Archive Track', uploadedAt: '2026-10-01T00:00:00Z' }),
			makeItem({ key: 'film-1', title: 'Christmas Miracle Short', creatorName: 'Storyteller', format: 'short_film', durationSeconds: 360 })
		]);

		const pool = evaluateBuilderPool(store, {
			concept: 'Upbeat festive holiday showcase with a short film',
			onlyPlayableOnDisk: true,
			requireApproved: true,
			explicitMax: 'clean',
			excludeTrailers: true,
			excludeCreators: ['Paradox'],
			uploadedAfter: '2026-12-21'
		});

		expect(pool.eligible.map((i) => i.key)).toEqual(['good-1', 'film-1']);
		expect(pool.excludedCounts.offline_or_unplayable).toBe(1);
		expect(pool.excludedCounts.not_approved).toBe(1);
		expect(pool.excludedCounts.excluded_creator).toBe(1);
		expect(pool.excludedCounts.explicit_filtered).toBe(1);
		expect(pool.excludedCounts.trailer_excluded).toBe(1);
		expect(pool.excludedCounts.date_window_filtered).toBe(1);
		expect(pool.deepCoverage.deepAnalyzed).toBe(2);
	});

	it('draftCompilationFromConcept honors requiredFormats and mustIncludeIds while excluding offline clips', () => {
		const store = makeStore([
			makeItem({ key: 'mv-1', localCatalogId: 'loc-mv-1', title: 'Winter Lights', creatorName: 'Artist A' }),
			makeItem({ key: 'mv-2', localCatalogId: 'loc-mv-2', title: 'Festive Groove', creatorName: 'Artist B' }),
			makeItem({ key: 'mv-3', localCatalogId: 'loc-mv-3', title: 'Starlight Bounce', creatorName: 'Artist C' }),
			makeItem({
				key: 'film-anchor',
				localCatalogId: 'loc-film-1',
				title: 'Holiday Short Film',
				creatorName: 'Director D',
				format: 'short_film',
				durationSeconds: 420,
				description: 'Heartwarming holiday short film story'
			}),
			makeItem({
				key: 'offline-trap',
				localCatalogId: 'loc-offline',
				title: 'Festive Holiday Mega Hit',
				creatorName: 'Artist Z',
				playableOnDisk: false,
				unplayableReason: 'evicted_cache'
			})
		]);

		const proposal = draftCompilationFromConcept(store, {
			concept: 'Upbeat holiday compilation with a festive short film',
			targetMinutes: 15,
			onlyPlayableOnDisk: true,
			requiredFormats: { short_film: 1 },
			mustIncludeIds: ['loc-mv-3']
		});

		const selectedIds = proposal.slots.map((s) => s.localCatalogId);
		expect(selectedIds).toContain('loc-film-1');
		expect(selectedIds).toContain('loc-mv-3');
		expect(selectedIds).not.toContain('loc-offline');
	});

	it('syncContextualCatalog hydrates catalog-intelligence.db and verifies live disk playability', async () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-ctx-hydrate-'));
		tempDirs.push(root);
		const outDir = join(root, 'show-compiler');
		const existingMedia = join(root, 'playable-clip.mp4');
		writeFileSync(existingMedia, Buffer.alloc(1024, 1));

		const db = new CatalogIntelligenceStore(catalogIntelligenceDbPath(root));
		try {
			db.upsertFromContextualItems([
				makeItem({
					key: 'did:did:ocme:content:playable-1',
					localCatalogId: 'clip-playable',
					contentDid: 'did:ocme:content:playable-1',
					title: 'Playable Hit'
				})
			]);
			db.saveDeepAnalysis({
				itemKey: 'did:did:ocme:content:playable-1',
				sha256: 'a'.repeat(64),
				intelligence: {
					schema: 'aimvs-media-intelligence/v1',
					sha256: 'a'.repeat(64),
					durationSeconds: 195,
					integratedLufs: -13.8,
					truePeakDbtp: -1.1,
					loudnessRangeLu: 6.2,
					bpm: 126,
					bpmConfidence: 0.9,
					energy: 0.81,
					energyBand: 'high',
					introRmsDb: -18,
					bodyRmsDb: -12,
					tailRmsDb: -22,
					tailDecayDb: 10,
					headSilenceSeconds: 0.2,
					tailSilenceSeconds: 0.5,
					headBlackSeconds: 0,
					tailBlackSeconds: 0.2,
					openingCadence: 'cold_open',
					endingCadence: 'soft_fade',
					recommendedExitTemplate: 'standard_broadcast',
					moods: ['uplifting'],
					themes: ['holiday_winter'],
					seasons: ['holiday'],
					blackSegmentCount: 1,
					visualAnalysisVersion: 2,
					sceneCutCount: 42,
					cutsPerMinute: 13,
					averageLuminance: 0.58,
					averageSaturation: 0.66,
					averageMotionDelta: 0.4,
					visualPacing: 'kinetic',
					visualTone: 'vivid_bright',
					colorSaturation: 'rich',
					dominantPalette: 'warm_amber',
					speechVsMusicHint: 'balanced_vocal',
					analyzedAt: '2026-12-24T00:00:00Z'
				},
				transcript: {
					text: 'Dancing under festive winter lights all night long',
					language: 'en',
					wordCount: 8,
					model: 'ggml-small.bin',
					segments: [{ startSec: 0, endSec: 5, text: 'Dancing under festive winter lights all night long' }]
				},
				dossier: {
					tier: 'deterministic_v2',
					provider: 'local',
					artStyle: 'neon_cinema',
					oneLinePitch: 'High-energy winter dance anthem with warm amber visuals',
					emotionalArc: 'uplifting_peak',
					explicitFlag: 'clean',
					explicitReasons: [],
					idealShowSlots: ['holiday_special', 'energy_spike'],
					recommendedTransitionsIn: [],
					recommendedTransitionsOut: [],
					visualMotifs: ['winter_lights'],
					lyricalThemes: ['celebration'],
					hookQuote: 'Dancing under festive winter lights',
					bestTrailerWindow: null,
					language: 'en',
					notes: []
				}
			});
		} finally {
			db.close();
		}

		const synced = await syncContextualCatalog({
			outDir,
			artifactRoot: root,
			runtimeEnv: {
				SHOWRUNNER_INCOMING_DIR: join(root, 'incoming'),
				SHOWRUNNER_BRANDED_DIR: join(root, 'branded'),
				STUDIO_ARTIFACT_ROOT: root
			},
			skipRemote: true,
			skipBranding: true,
			localCatalogItems: [
				{
					id: 'clip-playable',
					title: 'Playable Hit',
					creatorName: 'Test Creator',
					contentDid: 'did:ocme:content:playable-1',
					kind: 'clip',
					durationSeconds: 195,
					path: existingMedia
				},
				{
					id: 'clip-offline',
					title: 'Missing Drive Clip',
					creatorName: 'Test Creator',
					contentDid: 'did:ocme:content:offline-1',
					kind: 'clip',
					durationSeconds: 200,
					path: '/Volumes/NonExistentDrive999/missing.mp4'
				}
			]
		});

		const playable = synced.items.find((i) => i.localCatalogId === 'clip-playable');
		const offline = synced.items.find((i) => i.localCatalogId === 'clip-offline');

		expect(playable?.playableOnDisk).toBe(true);
		expect(playable?.deepAnalyzed).toBe(true);
		expect(playable?.hasTranscript).toBe(true);
		expect(playable?.bpm).toBe(126);
		expect(playable?.energyBand).toBe('high');
		expect(playable?.explicitFlag).toBe('clean');
		expect(playable?.oneLinePitch).toContain('High-energy winter dance anthem');
		expect(playable?.searchText).toContain('dancing under festive winter lights');

		expect(offline?.playableOnDisk).toBe(false);
		expect(offline?.unplayableReason).toBe('offline_drive');
		expect(offline?.availability).toBe('remote_downloadable');

		expect(synced.totals.playableOnDisk).toBe(1);
		expect(synced.totals.offlineLocal).toBe(1);
		expect(synced.totals.deepAnalyzed).toBe(1);
		expect(synced.totals.withTranscript).toBe(1);
		expect(synced.totals.withIntelligence).toBe(1);
	});
});
