// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { describe, expect, it } from 'vitest';
import {
	CONTEXTUAL_CATALOG_SCHEMA,
	draftCompilationFromConcept,
	extractRichNarrativeFacets,
	queryContextualCatalog,
	type ContextualCatalogItem,
	type ContextualCatalogStore
} from '../../src/lib/show-compiler/concept-drafter';

function makeItem(overrides: Partial<ContextualCatalogItem>): ContextualCatalogItem {
	const title = overrides.title ?? 'Untitled Track';
	const creatorName = overrides.creatorName ?? 'Creator';
	const description = overrides.description ?? '';
	const genre = overrides.genre ?? 'electronic';
	const rich = extractRichNarrativeFacets({
		title,
		description,
		genre,
		tags: overrides.tags ?? [],
		durationSeconds: overrides.durationSeconds ?? 180,
		kind: overrides.kind ?? 'clip'
	});
	const item: ContextualCatalogItem = {
		key: overrides.key ?? `local:${title.toLowerCase().replace(/\s+/gu, '-')}`,
		localCatalogId: overrides.localCatalogId ?? `local-${title.toLowerCase().replace(/\s+/gu, '-')}`,
		contentDid: overrides.contentDid ?? null,
		mediaDid: null,
		sha256: null,
		title,
		creatorName,
		creatorDid: null,
		creatorEmail: null,
		handle: overrides.handle ?? 'X: @creator',
		platform: 'X',
		description,
		genre,
		kind: overrides.kind ?? 'clip',
		format: overrides.format ?? rich.format,
		durationSeconds: overrides.durationSeconds ?? 180,
		width: 1920,
		height: 1080,
		hasAudio: true,
		availability: overrides.availability ?? 'local_ready',
		localPath: '/tmp/clip.mp4',
		brandedPath: '/tmp/clip.mp4',
		reviewDecision: 'approved',
		researchStatus: 'verified',
		safetyStatus: 'clear',
		isPremiere: overrides.isPremiere ?? false,
		sourceIds: ['local:show-compiler'],
		sourceNames: ['Local Show Compiler Library'],
		primarySourceType: overrides.primarySourceType ?? 'local',
		primarySourceName: overrides.primarySourceName ?? 'Local Show Compiler Library',
		primarySourceBaseUrl: null,
		downloadPolicy: 'local_ready',
		remoteStatus: null,
		uploadedAt: '2026-12-01T00:00:00.000Z',
		thumbnailUrl: null,
		airingCount: overrides.airingCount ?? 0,
		playlistAppearances: overrides.playlistAppearances ?? 0,
		lastAiredAt: overrides.lastAiredAt ?? null,
		daysSinceLastAired: overrides.daysSinceLastAired ?? null,
		neverAired: overrides.neverAired ?? (overrides.airingCount ?? 0) === 0,
		isFavorite: overrides.isFavorite ?? false,
		priorEpisodes: [],
		integratedLufs: -14,
		bpm: overrides.bpm ?? 110,
		energy: overrides.energy ?? 0.55,
		energyBand: overrides.energyBand ?? 'mid',
		openingCadence: overrides.openingCadence ?? null,
		endingCadence: overrides.endingCadence ?? null,
		recommendedExitTemplate: null,
		tags: overrides.tags ?? [],
		moods: overrides.moods ?? rich.moods,
		themes: overrides.themes ?? rich.themes,
		seasons: overrides.seasons ?? rich.seasons,
		narrativeWeight: overrides.narrativeWeight ?? rich.narrativeWeight,
		signalDossierSlug: null,
		signalSummary: null,
		searchText: ''
	};
	item.searchText = [
		item.title,
		item.creatorName,
		item.description,
		item.genre,
		item.format,
		...item.themes,
		...item.moods,
		...item.tags
	]
		.join(' ')
		.toLowerCase();
	return item;
}

function makeStore(items: ContextualCatalogItem[]): ContextualCatalogStore {
	return {
		schema: CONTEXTUAL_CATALOG_SCHEMA,
		syncedAt: new Date().toISOString(),
		broadcastHistorySyncedAt: new Date().toISOString(),
		sources: [],
		totals: {
			total: items.length,
			localReady: items.filter((i) => i.availability === 'local_ready').length,
			localPendingApproval: items.filter((i) => i.availability === 'local_pending_approval').length,
			remoteDownloadable: items.filter((i) => i.availability === 'remote_downloadable').length,
			remoteGrantRequired: items.filter((i) => i.availability === 'remote_grant_required').length,
			withIntelligence: items.length,
			withPlayHistory: items.filter((i) => i.airingCount > 0).length,
			neverAired: items.filter((i) => i.neverAired).length,
			narrativeOrFilm: items.filter((i) => i.narrativeWeight >= 0.55).length,
			withSignalDossier: 0
		},
		items
	};
}

describe('Contextual Catalog & Concept-to-Compilation Architect', () => {
	it('extracts rich narrative formats, cinema themes, and moods accurately', () => {
		const cthulhu = extractRichNarrativeFacets({
			title: 'The Call of Cthulhu',
			description:
				'The team wrote the screenplay, directed the sequences and edited the film. An occult folk narrative music video based on H. P. Lovecraft.',
			durationSeconds: 260
		});
		expect(cthulhu.format).toBe('short_film');
		expect(cthulhu.narrativeWeight).toBeGreaterThanOrEqual(0.8);
		expect(cthulhu.themes).toContain('horror_mythos');

		const trailer = extractRichNarrativeFacets({
			title: 'Official Release Trailer',
			description: 'Cyberpunk neural signal launch trailer in 4K',
			durationSeconds: 95
		});
		expect(trailer.format).toBe('trailer');
		expect(trailer.themes).toContain('cyberpunk');
		expect(trailer.moods).toContain('cinematic');
	});

	it('ranks contextual catalog matches by concept relevance, freshness, and availability', () => {
		const store = makeStore([
			makeItem({
				title: 'Drowned City of Rlyeh',
				creatorName: 'Unspeakable Tales',
				description: 'Lovecraftian occult short film narrative',
				neverAired: true,
				availability: 'local_ready'
			}),
			makeItem({
				title: 'Sunny Beach Party',
				creatorName: 'Pop Star',
				description: 'Summer beach dance track',
				airingCount: 5,
				daysSinceLastAired: 2,
				neverAired: false,
				availability: 'local_ready'
			}),
			makeItem({
				title: 'Cosmic Abyss',
				creatorName: 'Void Walker',
				description: 'Dark cosmic sci-fi short film',
				localCatalogId: null,
				contentDid: 'did:webvh:remote:cosmic-abyss',
				availability: 'remote_downloadable',
				primarySourceType: 'showrunner',
				primarySourceName: 'musicvideoshow.ai'
			})
		]);

		const matches = queryContextualCatalog(store, {
			q: 'dark Lovecraftian cosmic short film',
			availability: 'all'
		});
		expect(matches.length).toBeGreaterThanOrEqual(2);
		expect(matches[0]?.item.title).toBe('Drowned City of Rlyeh');
		expect(matches.some((m) => m.item.availability === 'remote_downloadable')).toBe(true);
	});

	it('keeps unavailable airing evidence out of draft notes without changing the proposal', () => {
		const item = makeItem({ airingCount: 0, neverAired: false });
		const draft = draftCompilationFromConcept(makeStore([item]), { concept: 'Opening reel' });
		expect(draft.slots).toHaveLength(1);
		expect(draft.slots[0]?.localCatalogId).toBe(item.localCatalogId);
		expect(draft.stats).toMatchObject({ neverAiredCount: 0, restedCount: 0 });
		expect(draft.concept.curatorialNotes).toContain('History unknown');
		expect(draft.concept.curatorialNotes).not.toContain('0 never-aired');
	});

	it('drafts three non-overlapping Movie Night companions honoring play history, arc pacing, and remote gems', () => {
		const store = makeStore([
			makeItem({
				localCatalogId: 'clip-trailer',
				title: 'Omarchy Launch Trailer',
				creatorName: 'DJ Squircle',
				description: 'Cinematic cyberpunk 4K release trailer',
				durationSeconds: 300,
				energy: 0.58,
				energyBand: 'mid',
				neverAired: true
			}),
			makeItem({
				localCatalogId: 'clip-cyber',
				title: 'Neon Grid Rising',
				creatorName: 'Binary Beats',
				description: 'Cinematic cyberpunk neon synth opening anthem',
				durationSeconds: 300,
				energy: 0.72,
				energyBand: 'upbeat',
				neverAired: true
			}),
			makeItem({
				localCatalogId: 'clip-cthulhu',
				title: 'The Call of Cthulhu',
				creatorName: 'Unspeakable Tales',
				description: 'Lovecraftian occult horror narrative short film screenplay',
				durationSeconds: 360,
				energy: 0.55,
				energyBand: 'mid',
				neverAired: true
			}),
			makeItem({
				localCatalogId: 'clip-myth',
				title: 'Babylon Prophecy',
				creatorName: 'Zenith Apex',
				description: 'Ancient mythic narrative chronicle of fallen empires',
				durationSeconds: 320,
				energy: 0.62,
				energyBand: 'upbeat',
				airingCount: 1,
				daysSinceLastAired: 60,
				neverAired: false
			}),
			makeItem({
				localCatalogId: 'clip-drift',
				title: 'Midnight Nebula Drift',
				creatorName: 'Luna Vega',
				description: 'Dreamy cosmic afterglow ambient visuals for late night',
				durationSeconds: 340,
				energy: 0.25,
				energyBand: 'chill',
				neverAired: true
			}),
			makeItem({
				localCatalogId: 'clip-noir',
				title: 'Velvet Rain Alley',
				creatorName: 'S.Oliver',
				description: 'Noir midnight melancholic ballad in glowing neon rain',
				durationSeconds: 300,
				energy: 0.3,
				energyBand: 'chill',
				airingCount: 1,
				daysSinceLastAired: 50,
				neverAired: false
			}),
			makeItem({
				localCatalogId: null,
				contentDid: 'did:webvh:remote:starship-odyssey',
				title: 'Starship Odyssey',
				creatorName: 'Cosmic Director',
				description: 'Epic sci-fi cosmic short film narrative',
				durationSeconds: 280,
				availability: 'remote_downloadable',
				primarySourceType: 'showrunner',
				primarySourceName: 'musicvideoshow.ai'
			})
		]);

		const comp1 = draftCompilationFromConcept(store, {
			title: 'Movie Night I · Pre-Show',
			concept: 'Cinematic cyberpunk trailer opening reel',
			arcStyle: 'movie_night_preshow',
			targetMinutes: 9,
			companionGroup: 'Movie Night'
		});
		expect(comp1.slots.length).toBeGreaterThanOrEqual(2);
		expect(comp1.slots[0]?.localCatalogId).toBe('clip-trailer');
		expect(comp1.concept.rationaleByClipId?.['clip-trailer']).toContain('Opener');
		expect(comp1.remoteRecommendations.some((r) => r.contentDid === 'did:webvh:remote:starship-odyssey')).toBe(true);

		const comp2 = draftCompilationFromConcept(store, {
			title: 'Movie Night II · Narrative Feature Companion',
			concept: 'Lovecraftian mythic horror narrative short film',
			arcStyle: 'narrative_feature_companion',
			targetMinutes: 12,
			excludeCatalogIds: comp1.slots.map((s) => s.localCatalogId)
		});
		const comp1Ids = new Set(comp1.slots.map((s) => s.localCatalogId));
		expect(comp2.slots.every((s) => !comp1Ids.has(s.localCatalogId))).toBe(true);
		expect(comp2.slots.some((s) => s.localCatalogId === 'clip-cthulhu')).toBe(true);

		const comp3 = draftCompilationFromConcept(store, {
			title: 'Movie Night III · Midnight Afterglow',
			concept: 'Dreamy cosmic noir late night wind-down',
			arcStyle: 'midnight_afterglow',
			targetMinutes: 11,
			excludeCatalogIds: [...comp1.slots, ...comp2.slots].map((s) => s.localCatalogId)
		});
		const used12 = new Set([...comp1.slots, ...comp2.slots].map((s) => s.localCatalogId));
		expect(comp3.slots.every((s) => !used12.has(s.localCatalogId))).toBe(true);
		expect(comp3.slots.some((s) => s.localCatalogId === 'clip-drift')).toBe(true);
	});
});
