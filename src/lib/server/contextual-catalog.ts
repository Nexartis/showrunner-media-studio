// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified Local Contextual Catalog Store.
// Fuses all 6 authoritative data sources into one durable, concept-searchable
// local index (`contextual-catalog-v1.json`) so curators and the AI Co-Drive
// agent can explore the entire catalog across local drives AND all connected
// remote sources, check historical play records, draft themed compilations,
// and pull missing remote clips on demand.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { didEquivalenceKey } from '../did/ocme-did';
import { listSignalDocs } from '../../../packages/signal-core/src/index';
import { writeJsonAtomic } from './atomic-file';
import { listBrandingReviews, type BrandingReviewItem } from './branding-service';
import { expandBrandingContentTagAliases } from './branding-reviews';
import { listCreatorAttributions, normalizeCreatorKey } from './creator-attributions';
import {
	findEnrichedMetadata,
	readEnrichedMetadataLibrary,
	type EnrichedClipMetadata
} from './enriched-metadata-store';
import { fetchUnifiedMultiSourceCatalog } from './multi-source-catalog';
import { isEmbeddedSignalMode } from './research-validation';
import {
	getBroadcastHistory,
	readCachedBroadcastHistory,
	type BroadcastHistorySnapshot,
	type ContentBroadcastStats
} from './showrunner-broadcast-history';
import {
	getShowrunnerDownloadManager,
	type EnqueueDownloadInput
} from './showrunner-downloads';
import { getEmbeddedSignalRuntime } from './signal-runtime';
import {
	CONTEXTUAL_CATALOG_SCHEMA,
	extractRichNarrativeFacets,
	type ContextualAvailability,
	type ContextualCatalogItem,
	type ContextualCatalogSourceSummary,
	type ContextualCatalogStore,
	type RemotePendingItem
} from '../show-compiler/concept-drafter';
import type {
	BroadcastTransitionTemplateId,
	EndingCadence,
	EnergyBand,
	OpeningCadence
} from '../show-compiler/transition-templates';

const CONTEXTUAL_CATALOG_TTL_MS = 10 * 60_000;

export function contextualCatalogPath(outDir: string): string {
	return join(outDir, 'contextual-catalog-v1.json');
}

export function readCachedContextualCatalog(outDir: string): ContextualCatalogStore | null {
	const file = contextualCatalogPath(outDir);
	if (!existsSync(file)) return null;
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as ContextualCatalogStore;
		if (parsed?.schema !== CONTEXTUAL_CATALOG_SCHEMA || !Array.isArray(parsed.items)) return null;
		return parsed;
	} catch {
		return null;
	}
}

function normTitleCreator(title: string, creator: string): string {
	const t = String(title || '')
		.toLowerCase()
		.replace(/\(branded\)/giu, '')
		.replace(/[^a-z0-9]+/gu, '');
	const c = String(creator || '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, '');
	return t ? `${t}::${c}` : '';
}

function normalizeDid(raw: unknown): string | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return trimmed || null;
}

function buildSearchText(item: {
	title: string;
	creatorName: string;
	handle: string | null;
	description: string;
	genre: string;
	format: string;
	tags: string[];
	moods: string[];
	themes: string[];
	seasons: string[];
	priorEpisodes: string[];
	signalSummary: string | null;
	sourceNames: string[];
	editorialTags?: string[];
	cinematicNotes?: string[];
	visualTone?: string | null;
	visualPacing?: string | null;
	dominantPalette?: string | null;
}): string {
	return [
		item.title,
		item.creatorName,
		item.handle ?? '',
		item.description,
		item.genre,
		item.format,
		...item.tags,
		...item.moods,
		...item.themes,
		...item.seasons,
		...item.priorEpisodes,
		...(item.editorialTags ?? []),
		...(item.cinematicNotes ?? []),
		item.visualTone ? item.visualTone.replace(/_/gu, ' ') : '',
		item.visualPacing ?? '',
		item.dominantPalette ? item.dominantPalette.replace(/_/gu, ' ') : '',
		item.signalSummary ?? '',
		...item.sourceNames
	]
		.join(' ')
		.toLowerCase()
		.replace(/\s+/gu, ' ')
		.trim();
}

export interface SyncContextualCatalogOptions {
	outDir: string;
	runtimeEnv?: Record<string, unknown>;
	/** Enriched local catalog items from `loadEnrichedCatalog()` (catalog-v2.json + intelligence + history). */
	localCatalogItems: Array<Record<string, any>>;
	/** When true, forces live refresh of remote sources & broadcast history. */
	forceRefresh?: boolean;
	/** Skip remote fetches (used in offline/unit tests). */
	skipRemote?: boolean;
}

/**
 * Builds and atomically persists the unified Local Contextual Catalog Store.
 */
export async function syncContextualCatalog(
	options: SyncContextualCatalogOptions
): Promise<ContextualCatalogStore> {
	const { outDir, localCatalogItems } = options;
	const runtimeEnv = options.runtimeEnv ?? ({ ...process.env } as Record<string, unknown>);

	// 1. Load cached or refreshed Broadcast History
	let historySnapshot: BroadcastHistorySnapshot | null = await readCachedBroadcastHistory(outDir);
	if (!options.skipRemote && (options.forceRefresh || !historySnapshot)) {
		try {
			historySnapshot = await getBroadcastHistory({
				outDir,
				forceRefresh: Boolean(options.forceRefresh)
			});
		} catch {
			// Keep cached history if live Showrunner is temporarily offline
		}
	}

	// 2. Load local Branding Review inventory (catches downloaded/branded items awaiting approval)
	let brandingItems: BrandingReviewItem[];
	try {
		brandingItems = listBrandingReviews(runtimeEnv).items.filter((i) => !i.isTest);
	} catch {
		brandingItems = [];
	}

	// 3. Load Creator Attribution Registry + SIGNAL Dossiers
	const attributionByCreatorKey = new Map<
		string,
		{ handle: string; platform: string; verified: boolean }
	>();
	try {
		for (const rec of listCreatorAttributions()) {
			const keys = [
				normalizeCreatorKey(rec.displayName),
				normalizeCreatorKey(rec.displayName.replace(/\s+/gu, ''))
			].filter(Boolean);
			for (const k of keys) {
				if (!attributionByCreatorKey.has(k) && rec.primaryHandle) {
					attributionByCreatorKey.set(k, {
						handle: rec.primaryHandle,
						platform: rec.primaryPlatform,
						verified: rec.verificationSource === 'curator' || rec.verificationSource === 'signal'
					});
				}
			}
		}
	} catch {
		// Best-effort attribution enrichment
	}

	const signalDocByCreatorKey = new Map<string, { slug: string; summary: string }>();
	if (isEmbeddedSignalMode()) {
		try {
			const runtime = await getEmbeddedSignalRuntime();
			const docs = await listSignalDocs(runtime.db, { limit: 300 });
			for (const doc of docs) {
				const k = normalizeCreatorKey(doc.title);
				const summary = String(doc.body || '')
					.replace(/[#*_`[\]()]/gu, ' ')
					.replace(/\s+/gu, ' ')
					.trim()
					.slice(0, 360);
				if (k) {
					signalDocByCreatorKey.set(k, { slug: doc.slug, summary });
					const compact = k.replace(/\s+/gu, '');
					if (compact && !signalDocByCreatorKey.has(compact)) {
						signalDocByCreatorKey.set(compact, { slug: doc.slug, summary });
					}
				}
			}
		} catch {
			// SIGNAL enrichment is best-effort
		}
	}

	// 3b. Load cumulative Living Enriched Metadata Library
	const enrichedLibrary = readEnrichedMetadataLibrary(outDir);
	const applyEnrichedMetadata = (
		item: ContextualCatalogItem,
		rawIntel?: Record<string, any> | null
	) => {
		const enriched: EnrichedClipMetadata | null = findEnrichedMetadata(enrichedLibrary, {
			sha256: item.sha256,
			contentDid: item.contentDid,
			localCatalogId: item.localCatalogId
		});
		const visualAnalysisVersion = Math.max(
			typeof rawIntel?.visualAnalysisVersion === 'number' ? rawIntel.visualAnalysisVersion : 0,
			enriched?.visualAnalysisVersion ?? 0
		);
		item.visualAnalysisVersion = visualAnalysisVersion;
		item.visualPacing =
			(rawIntel?.visualPacing as ContextualCatalogItem['visualPacing']) ??
			enriched?.visualPacing ??
			null;
		item.visualTone =
			(rawIntel?.visualTone as ContextualCatalogItem['visualTone']) ??
			enriched?.visualTone ??
			null;
		item.colorSaturation =
			(rawIntel?.colorSaturation as ContextualCatalogItem['colorSaturation']) ??
			enriched?.colorSaturation ??
			null;
		item.dominantPalette =
			(rawIntel?.dominantPalette as ContextualCatalogItem['dominantPalette']) ??
			enriched?.dominantPalette ??
			null;
		item.cutsPerMinute =
			typeof rawIntel?.cutsPerMinute === 'number'
				? rawIntel.cutsPerMinute
				: (enriched?.cutsPerMinute ?? null);
		item.averageLuminance =
			typeof rawIntel?.averageLuminance === 'number'
				? rawIntel.averageLuminance
				: (enriched?.averageLuminance ?? null);
		item.averageSaturation =
			typeof rawIntel?.averageSaturation === 'number'
				? rawIntel.averageSaturation
				: (enriched?.averageSaturation ?? null);
		item.speechVsMusicHint =
			(rawIntel?.speechVsMusicHint as ContextualCatalogItem['speechVsMusicHint']) ??
			enriched?.speechVsMusicHint ??
			null;
		if (enriched) {
			if (enriched.formatHint && item.format === 'music_video') {
				item.format = enriched.formatHint;
			}
			item.editorialTags = [...enriched.editorialTags];
			item.cinematicNotes = [...enriched.cinematicNotes];
			item.suitability = [...enriched.suitability];
			item.enrichmentCount = enriched.enrichmentCount;
			item.themes = [...new Set([...item.themes, ...enriched.themes])].sort();
			item.moods = [...new Set([...item.moods, ...enriched.moods])].sort();
			item.seasons = [...new Set([...item.seasons, ...enriched.seasons])].sort();
		} else {
			item.editorialTags = [];
			item.cinematicNotes = [];
			item.suitability = [];
			item.enrichmentCount = 0;
		}
		item.searchText = buildSearchText(item);
	};

	// 4. Fetch ALL live remote sources (all enabled Showrunners + ocmeco.org)
	const sourcesSummary: ContextualCatalogSourceSummary[] = [
		{
			sourceId: 'local:show-compiler',
			sourceType: 'local',
			sourceName: 'Local Show Compiler Library',
			ok: true,
			itemCount: localCatalogItems.length
		}
	];
	let remoteItems: Array<Record<string, any>> = [];
	if (!options.skipRemote) {
		try {
			const unified = await fetchUnifiedMultiSourceCatalog({});
			remoteItems = unified.items as Array<Record<string, any>>;
			for (const s of unified.sourcesSummary ?? []) {
				sourcesSummary.push({
					sourceId: s.sourceId,
					sourceType: s.sourceType,
					sourceName: s.sourceName,
					baseUrl: s.baseUrl,
					ok: s.ok,
					itemCount: s.itemCount,
					message: s.message
				});
			}
		} catch (err) {
			sourcesSummary.push({
				sourceId: 'remote:multi-source',
				sourceType: 'showrunner',
				sourceName: 'Remote Showrunner Sources',
				ok: false,
				itemCount: 0,
				message: err instanceof Error ? err.message : 'Remote catalog sync failed'
			});
		}
	}

	// Helper to look up play stats by Wave-2 DID equivalence key or normalized title+creator
	const didLookupKey = (did: string | null | undefined): string => {
		if (!did) return '';
		return didEquivalenceKey(did) || did.trim();
	};
	const historyByDid = new Map<string, ContentBroadcastStats>();
	for (const [rawDid, stat] of Object.entries(historySnapshot?.byContentDid ?? {})) {
		const k = didLookupKey(rawDid);
		if (k && !historyByDid.has(k)) historyByDid.set(k, stat);
		if (!historyByDid.has(rawDid)) historyByDid.set(rawDid, stat);
	}
	const historyByTitleCreator = new Map<string, ContentBroadcastStats>();
	for (const stat of historyByDid.values()) {
		const k = normTitleCreator(stat.title, stat.creatorName);
		if (k && !historyByTitleCreator.has(k)) {
			historyByTitleCreator.set(k, stat);
		}
	}

	const lookupHistory = (
		did: string | null,
		title: string,
		creator: string
	): ContentBroadcastStats | null => {
		const dk = didLookupKey(did);
		if (dk && historyByDid.has(dk)) return historyByDid.get(dk)!;
		if (did && historyByDid.has(did)) return historyByDid.get(did)!;
		const k = normTitleCreator(title, creator);
		return k ? (historyByTitleCreator.get(k) ?? null) : null;
	};

	const lookupAttribution = (creator: string) => {
		const k = normalizeCreatorKey(creator);
		return (
			attributionByCreatorKey.get(k) ??
			attributionByCreatorKey.get(k.replace(/\s+/gu, '')) ??
			null
		);
	};

	const lookupSignal = (creator: string) => {
		const k = normalizeCreatorKey(creator);
		return (
			signalDocByCreatorKey.get(k) ??
			signalDocByCreatorKey.get(k.replace(/\s+/gu, '')) ??
			null
		);
	};

	// Unified item registry indexed by DID, SHA, and normalized title::creator
	const byKey = new Map<string, ContextualCatalogItem>();
	const didToKey = new Map<string, string>();
	const shaToKey = new Map<string, string>();
	const titleCreatorToKey = new Map<string, string>();

	const registerItem = (item: ContextualCatalogItem) => {
		byKey.set(item.key, item);
		if (item.contentDid) {
			didToKey.set(item.contentDid, item.key);
			const dk = didLookupKey(item.contentDid);
			if (dk) didToKey.set(dk, item.key);
		}
		if (item.sha256) shaToKey.set(item.sha256, item.key);
		const tk = normTitleCreator(item.title, item.creatorName);
		if (tk && !titleCreatorToKey.has(tk)) titleCreatorToKey.set(tk, item.key);
	};

	const findExisting = (
		did: string | null,
		sha: string | null,
		title: string,
		creator: string
	): ContextualCatalogItem | null => {
		if (did) {
			const dk = didLookupKey(did);
			const hit = (dk ? didToKey.get(dk) : undefined) ?? didToKey.get(did);
			if (hit) return byKey.get(hit) ?? null;
		}
		if (sha && shaToKey.has(sha)) return byKey.get(shaToKey.get(sha)!) ?? null;
		const tk = normTitleCreator(title, creator);
		if (tk && titleCreatorToKey.has(tk)) return byKey.get(titleCreatorToKey.get(tk)!) ?? null;
		return null;
	};

	// Pass 1: Local Show Compiler Library (highest precedence -> availability: 'local_ready')
	for (const raw of localCatalogItems) {
		const title = String(raw.title || raw.name || raw.id || 'Untitled').trim();
		const creatorName = String(raw.creatorName || raw.artist || 'Unknown creator').trim();
		const contentDid = normalizeDid(raw.contentDid);
		const sha256 = typeof raw.sha256 === 'string' && raw.sha256.length >= 16 ? raw.sha256 : null;
		const key = contentDid ? `did:${contentDid}` : sha256 ? `sha:${sha256}` : `local:${String(raw.id)}`;
		const hist = lookupHistory(contentDid, title, creatorName);
		const attr = lookupAttribution(creatorName);
		const sig = lookupSignal(creatorName);
		const durationSeconds =
			typeof raw.durationSeconds === 'number' && Number.isFinite(raw.durationSeconds) && raw.durationSeconds > 0
				? raw.durationSeconds
				: null;
		const kind: 'clip' | 'bumper' = raw.kind === 'bumper' ? 'bumper' : 'clip';
		const rawTags = Array.isArray(raw.tags)
			? raw.tags.filter((t: unknown): t is string => typeof t === 'string')
			: [];
		const rich = extractRichNarrativeFacets({
			title,
			description: typeof raw.description === 'string' ? raw.description : '',
			genre: typeof raw.genre === 'string' ? raw.genre : '',
			tags: rawTags,
			creatorName,
			signalSummary: sig?.summary,
			durationSeconds,
			kind
		});

		const moods = [...new Set([
			...(Array.isArray(raw.moods) ? raw.moods : []),
			...rich.moods
		])].sort();
		const themes = [...new Set([
			...(Array.isArray(raw.themes) ? raw.themes : []),
			...rich.themes
		])].sort();
		const seasons = [...new Set([
			...(Array.isArray(raw.seasonalTags) ? raw.seasonalTags : []),
			...(hist?.seasonalTags ?? []),
			...rich.seasons
		])].sort();

		const airingCount = Number(raw.airingCount ?? hist?.airingCount ?? 0);
		const playlistAppearances = Number(raw.playlistAppearances ?? hist?.playlistAppearances ?? 0);
		const lastAiredAt =
			(typeof raw.lastAiredAt === 'string' ? raw.lastAiredAt : null) ??
			hist?.lastAiredAt ??
			null;
		const daysSinceLastAired =
			typeof raw.daysSinceLastAired === 'number'
				? raw.daysSinceLastAired
				: (hist?.daysSinceLastAired ?? null);
		const neverAired =
			typeof raw.neverAired === 'boolean'
				? raw.neverAired
				: hist
					? hist.neverAired
					: airingCount === 0 && playlistAppearances === 0;
		const priorEpisodes = Array.isArray(raw.priorEpisodes)
			? raw.priorEpisodes
			: (hist?.episodeTitles ?? []);

		const handle =
			(typeof raw.handle === 'string' && raw.handle.trim() ? raw.handle.trim() : null) ??
			attr?.handle ??
			null;
		const platform = attr?.platform ?? (handle?.match(/^([A-Za-z]+):/u)?.[1] ?? null);

		const unifiedItem: ContextualCatalogItem = {
			key,
			localCatalogId: String(raw.id),
			contentDid,
			mediaDid: normalizeDid(raw.mediaDid),
			sha256,
			title,
			creatorName,
			creatorDid: normalizeDid(raw.creatorDid),
			creatorEmail: null,
			handle,
			platform,
			description: typeof raw.description === 'string' ? raw.description.trim() : '',
			genre: typeof raw.genre === 'string' ? raw.genre.trim() : '',
			kind,
			format: rich.format,
			durationSeconds,
			width: typeof raw.width === 'number' ? raw.width : null,
			height: typeof raw.height === 'number' ? raw.height : null,
			hasAudio: raw.hasAudio !== false,
			availability: 'local_ready',
			localPath: typeof raw.path === 'string' ? raw.path : null,
			brandedPath: typeof raw.path === 'string' ? raw.path : null,
			reviewDecision: 'approved',
			researchStatus: sig ? 'verified' : null,
			safetyStatus: typeof raw.safetyStatus === 'string' ? raw.safetyStatus : null,
			isPremiere: Boolean(raw.isPremiere),
			sourceIds: ['local:show-compiler'],
			sourceNames: ['Local Show Compiler Library'],
			primarySourceType: 'local',
			primarySourceName: 'Local Show Compiler Library',
			primarySourceBaseUrl: null,
			downloadPolicy: 'local_ready',
			remoteStatus: null,
			uploadedAt: typeof raw.uploadedAt === 'string' ? raw.uploadedAt : null,
			thumbnailUrl: null,
			airingCount,
			playlistAppearances,
			lastAiredAt,
			daysSinceLastAired,
			neverAired,
			isFavorite: Boolean(raw.isFavorite ?? hist?.isFavorite),
			priorEpisodes,
			integratedLufs: typeof raw.integratedLufs === 'number' ? raw.integratedLufs : null,
			bpm: typeof raw.bpm === 'number' ? raw.bpm : null,
			energy: typeof raw.energy === 'number' ? raw.energy : null,
			energyBand: (raw.energyBand as EnergyBand | null) ?? null,
			openingCadence: (raw.openingCadence as OpeningCadence | null) ?? null,
			endingCadence: (raw.endingCadence as EndingCadence | null) ?? null,
			recommendedExitTemplate:
				(raw.recommendedExitTemplate as BroadcastTransitionTemplateId | null) ?? null,
			tags: rawTags,
			moods,
			themes,
			seasons,
			narrativeWeight: rich.narrativeWeight,
			signalDossierSlug: sig?.slug ?? null,
			signalSummary: sig?.summary ?? null,
			searchText: ''
		};
		applyEnrichedMetadata(unifiedItem, raw);
		registerItem(unifiedItem);
	}

	// Pass 2: Local Branding Review / Intake inventory (pending approval / newly branded)
	for (const b of brandingItems) {
		const title = b.label.title.trim() || b.fileName;
		const creatorName = b.label.artist.trim() || 'Unknown creator';
		const contentDid = normalizeDid(b.contentDid);
		const existing = findExisting(contentDid, b.sourceSha256, title, creatorName);
		if (existing) {
			// A title-only match is not proof that two sources share a review.
			if (existing.sha256 === b.sourceSha256 || (contentDid && existing.contentDid === contentDid) ||
				existing.localCatalogId === `local-${b.sourceSha256.slice(0, 16)}`) {
				existing.reviewDecision = b.decision;
				if (b.analysis) existing.safetyStatus = b.analysis.safetyStatus;
			}
			if (!existing.handle && b.label.handle) existing.handle = b.label.handle;
			if (!existing.brandedPath && b.brandedPath) existing.brandedPath = b.brandedPath;
			if (!existing.researchStatus && b.researchStatus) existing.researchStatus = b.researchStatus;
			if (b.showrunnerName && !existing.sourceNames.includes(b.showrunnerName)) {
				existing.sourceNames.push(b.showrunnerName);
			}
			continue;
		}
		const hist = lookupHistory(contentDid, title, creatorName);
		const attr = lookupAttribution(creatorName);
		const sig = lookupSignal(creatorName);
		const kind: 'clip' | 'bumper' = b.label.template === 'bumper' ? 'bumper' : 'clip';
		const rich = extractRichNarrativeFacets({
			title,
			description: b.note || '',
			genre: b.genre || '',
			creatorName,
			signalSummary: sig?.summary,
			durationSeconds: b.durationSeconds,
			kind
		});
		const key = contentDid ? `did:${contentDid}` : `sha:${b.sourceSha256}`;
		const contentTags = b.contentTags ?? [];
		const isTaggedShortFilm =
			contentTags.includes('short_film') || contentTags.includes('episodic_short');
		const item: ContextualCatalogItem = {
			key,
			localCatalogId: null,
			contentDid,
			mediaDid: null,
			sha256: b.sourceSha256,
			title,
			creatorName,
			creatorDid: b.creatorDid ?? null,
			creatorEmail: null,
			handle: b.label.handle || attr?.handle || null,
			platform: b.label.platform || attr?.platform || null,
			description: b.note || '',
			genre: b.genre || '',
			kind,
			format: isTaggedShortFilm ? 'short_film' : rich.format,
			durationSeconds: b.durationSeconds,
			width: b.width,
			height: b.height,
			hasAudio: Boolean(b.audioCodec),
			availability: 'local_pending_approval',
			localPath: b.filePath,
			brandedPath: b.brandedPath ?? null,
			reviewDecision: b.decision,
			researchStatus: b.researchStatus,
			safetyStatus: b.analysis?.safetyStatus ?? null,
			isPremiere: b.isPremiere,
			sourceIds: ['local:intake'],
			sourceNames: [b.showrunnerName || 'Local Brand & Label Intake'],
			primarySourceType: 'local',
			primarySourceName: b.showrunnerName || 'Local Brand & Label Intake',
			primarySourceBaseUrl: b.showrunnerBaseUrl ?? null,
			downloadPolicy: 'local_intake',
			remoteStatus: null,
			uploadedAt: b.modifiedAt,
			thumbnailUrl: null,
			airingCount: hist?.airingCount ?? 0,
			playlistAppearances: hist?.playlistAppearances ?? 0,
			lastAiredAt: hist?.lastAiredAt ?? null,
			daysSinceLastAired: hist?.daysSinceLastAired ?? null,
			neverAired: hist ? hist.neverAired : true,
			isFavorite: Boolean(hist?.isFavorite),
			priorEpisodes: hist?.episodeTitles ?? [],
			integratedLufs: null,
			bpm: null,
			energy: null,
			energyBand: null,
			openingCadence: null,
			endingCadence: null,
			recommendedExitTemplate: null,
			tags: expandBrandingContentTagAliases(contentTags),
			moods: rich.moods,
			themes: rich.themes,
			seasons: [...new Set([...(hist?.seasonalTags ?? []), ...rich.seasons])].sort(),
			narrativeWeight: isTaggedShortFilm ? Math.max(rich.narrativeWeight, 0.85) : rich.narrativeWeight,
			signalDossierSlug: sig?.slug ?? null,
			signalSummary: sig?.summary ?? null,
			searchText: ''
		};
		applyEnrichedMetadata(item, null);
		registerItem(item);
	}

	// Pass 3: All Remote Sources (Showrunners + OCMECO) — enriches existing local items with
	// descriptions/tags/provenance AND adds every remote-only gem for concept discovery & 1-click pull!
	for (const r of remoteItems) {
		const contentDid = normalizeDid(r.contentDid);
		const title = String(r.title || 'Untitled').trim();
		const creatorName = String(r.creatorName || 'Unknown creator').trim();
		const description = typeof r.description === 'string' ? r.description.trim() : '';
		const genre = typeof r.genre === 'string' ? r.genre.trim() : '';
		const tags = Array.isArray(r.tags)
			? r.tags.filter((t: unknown): t is string => typeof t === 'string')
			: [];
		const sourceId = String(r.sourceId || 'showrunner');
		const sourceName = String(r.sourceName || 'Showrunner');
		const sourceType: 'showrunner' | 'ocmeco' =
			r.sourceType === 'ocmeco' ? 'ocmeco' : 'showrunner';
		const sourceBaseUrl = typeof r.sourceBaseUrl === 'string' ? r.sourceBaseUrl : null;
		const downloadPolicy = typeof r.downloadPolicy === 'string' ? r.downloadPolicy : null;
		const remoteStatus = typeof r.status === 'string' ? r.status : null;

		const existing = findExisting(contentDid, null, title, creatorName);
		if (existing) {
			if (!existing.contentDid && contentDid) {
				existing.contentDid = contentDid;
				didToKey.set(contentDid, existing.key);
				const dk = didLookupKey(contentDid);
				if (dk) didToKey.set(dk, existing.key);
			}
			if (!existing.mediaDid && r.mediaDid) existing.mediaDid = String(r.mediaDid);
			if (!existing.description && description) existing.description = description;
			if (!existing.genre && genre) existing.genre = genre;
			if (!existing.thumbnailUrl && typeof r.thumbnailUrl === 'string') {
				existing.thumbnailUrl = r.thumbnailUrl;
			}
			if (!existing.creatorEmail && typeof r.creatorEmail === 'string') {
				existing.creatorEmail = r.creatorEmail;
			}
			if (!existing.creatorDid && typeof r.creatorDid === 'string') {
				existing.creatorDid = r.creatorDid;
			}
			if (!existing.primarySourceBaseUrl && sourceBaseUrl) {
				existing.primarySourceBaseUrl = sourceBaseUrl;
			}
			if (!existing.remoteStatus && remoteStatus) existing.remoteStatus = remoteStatus;
			if (!existing.sourceIds.includes(sourceId)) existing.sourceIds.push(sourceId);
			if (!existing.sourceNames.includes(sourceName)) existing.sourceNames.push(sourceName);
			if (tags.length > 0) {
				existing.tags = [...new Set([...existing.tags, ...tags])];
			}
			// Re-run rich narrative facet extraction now that we have the full remote description!
			const reRich = extractRichNarrativeFacets({
				title: existing.title,
				description: existing.description,
				genre: existing.genre,
				tags: existing.tags,
				creatorName: existing.creatorName,
				signalSummary: existing.signalSummary ?? undefined,
				durationSeconds: existing.durationSeconds,
				kind: existing.kind
			});
			if (reRich.narrativeWeight > existing.narrativeWeight) {
				existing.narrativeWeight = reRich.narrativeWeight;
				if (existing.format === 'music_video') existing.format = reRich.format;
			}
			existing.themes = [...new Set([...existing.themes, ...reRich.themes])].sort();
			existing.moods = [...new Set([...existing.moods, ...reRich.moods])].sort();
			existing.seasons = [...new Set([...existing.seasons, ...reRich.seasons])].sort();
			existing.searchText = buildSearchText(existing);
			continue;
		}

		// Remote-only item (not yet on local disk)
		if (remoteStatus === 'rejected') continue;
		const durationSeconds =
			typeof r.durationSeconds === 'number' && Number.isFinite(r.durationSeconds) && r.durationSeconds > 0
				? r.durationSeconds
				: null;
		const hist = lookupHistory(contentDid, title, creatorName);
		const attr = lookupAttribution(creatorName);
		const sig = lookupSignal(creatorName);
		const kind: 'clip' | 'bumper' =
			durationSeconds !== null && durationSeconds < 45 ? 'bumper' : 'clip';
		const rich = extractRichNarrativeFacets({
			title,
			description,
			genre,
			tags,
			creatorName,
			signalSummary: sig?.summary,
			durationSeconds,
			kind
		});
		const availability: ContextualAvailability =
			downloadPolicy === 'showrunner_grant_required'
				? 'remote_grant_required'
				: 'remote_downloadable';
		const key = contentDid
			? `did:${contentDid}`
			: `remote:${normTitleCreator(title, creatorName) || title}`;

		const item: ContextualCatalogItem = {
			key,
			localCatalogId: null,
			contentDid,
			mediaDid: normalizeDid(r.mediaDid),
			sha256: null,
			title,
			creatorName,
			creatorDid: normalizeDid(r.creatorDid),
			creatorEmail: typeof r.creatorEmail === 'string' ? r.creatorEmail : null,
			handle: attr?.handle ?? null,
			platform: attr?.platform ?? null,
			description,
			genre,
			kind,
			format: rich.format,
			durationSeconds,
			width: null,
			height: null,
			hasAudio: true,
			availability,
			localPath: null,
			brandedPath: null,
			reviewDecision: null,
			researchStatus: sig ? 'verified' : null,
			safetyStatus: null,
			isPremiere: hist ? hist.neverAired : true,
			sourceIds: [sourceId],
			sourceNames: [sourceName],
			primarySourceType: sourceType,
			primarySourceName: sourceName,
			primarySourceBaseUrl: sourceBaseUrl,
			downloadPolicy,
			remoteStatus,
			uploadedAt: typeof r.createdAt === 'string' ? r.createdAt : null,
			thumbnailUrl: typeof r.thumbnailUrl === 'string' ? r.thumbnailUrl : null,
			airingCount: hist?.airingCount ?? 0,
			playlistAppearances: hist?.playlistAppearances ?? 0,
			lastAiredAt: hist?.lastAiredAt ?? null,
			daysSinceLastAired: hist?.daysSinceLastAired ?? null,
			neverAired: hist ? hist.neverAired : true,
			isFavorite: Boolean(hist?.isFavorite),
			priorEpisodes: hist?.episodeTitles ?? [],
			integratedLufs: null,
			bpm: null,
			energy: null,
			energyBand: null,
			openingCadence: null,
			endingCadence: null,
			recommendedExitTemplate: null,
			tags,
			moods: rich.moods,
			themes: rich.themes,
			seasons: [...new Set([...(hist?.seasonalTags ?? []), ...rich.seasons])].sort(),
			narrativeWeight: rich.narrativeWeight,
			signalDossierSlug: sig?.slug ?? null,
			signalSummary: sig?.summary ?? null,
			searchText: ''
		};
		applyEnrichedMetadata(item, null);
		registerItem(item);
	}

	const items = [...byKey.values()].sort((a, b) => {
		const rank: Record<ContextualAvailability, number> = {
			local_ready: 0,
			local_pending_approval: 1,
			remote_downloadable: 2,
			remote_grant_required: 3
		};
		if (rank[a.availability] !== rank[b.availability]) {
			return rank[a.availability] - rank[b.availability];
		}
		return a.title.localeCompare(b.title);
	});

	const store: ContextualCatalogStore = {
		schema: CONTEXTUAL_CATALOG_SCHEMA,
		syncedAt: new Date().toISOString(),
		broadcastHistorySyncedAt: historySnapshot?.fetchedAt ?? null,
		sources: sourcesSummary,
		totals: {
			total: items.length,
			localReady: items.filter((i) => i.availability === 'local_ready').length,
			localPendingApproval: items.filter((i) => i.availability === 'local_pending_approval').length,
			remoteDownloadable: items.filter((i) => i.availability === 'remote_downloadable').length,
			remoteGrantRequired: items.filter((i) => i.availability === 'remote_grant_required').length,
			withIntelligence: items.filter((i) => i.energy !== null || i.bpm !== null).length,
			withVisualAnalysis: items.filter((i) => (i.visualAnalysisVersion ?? 0) >= 2).length,
			enrichedLibraryCount: enrichedLibrary.totalEntries,
			withPlayHistory: items.filter((i) => i.airingCount > 0 || i.playlistAppearances > 0).length,
			neverAired: items.filter((i) => i.neverAired).length,
			narrativeOrFilm: items.filter(
				(i) =>
					['short_film', 'narrative', 'trailer', 'documentary', 'spoken_word'].includes(
						i.format
					) || i.narrativeWeight >= 0.55
			).length,
			withSignalDossier: items.filter((i) => Boolean(i.signalDossierSlug)).length
		},
		items
	};

	await writeJsonAtomic(contextualCatalogPath(outDir), store);
	return store;
}

export async function getOrSyncContextualCatalog(
	options: SyncContextualCatalogOptions
): Promise<ContextualCatalogStore> {
	if (!options.forceRefresh) {
		const cached = readCachedContextualCatalog(options.outDir);
		if (cached) {
			const ageMs = Date.now() - Date.parse(cached.syncedAt);
			if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < CONTEXTUAL_CATALOG_TTL_MS) {
				return cached;
			}
		}
	}
	return syncContextualCatalog(options);
}

/**
 * Enqueues remote contextual catalog items into the durable ShowrunnerDownloadManager
 * so operators or the AI Co-Drive agent can pull remote gems into local custody in 1 click.
 */
export function pullRemoteContextualItems(
	items: RemotePendingItem[]
): { ok: boolean; added: number; skipped: number; code?: string; message?: string } {
	const inputs: EnqueueDownloadInput[] = items
		.filter((i) => Boolean(i.contentDid?.trim()))
		.map((i) => ({
			contentDid: i.contentDid.trim(),
			mediaDid: i.mediaDid,
			title: i.title,
			creatorName: i.creatorName,
			sourceBaseUrl: i.sourceBaseUrl,
			sourceName: i.sourceName,
			sourceType: i.sourceType === 'ocmeco' ? 'ocmeco' : 'showrunner',
			kind: i.kind === 'branded' ? 'branded' : 'original'
		}));
	if (inputs.length === 0) {
		return { ok: true, added: 0, skipped: 0 };
	}
	const res = getShowrunnerDownloadManager().enqueue(inputs);
	return {
		ok: res.ok,
		added: res.added,
		skipped: res.skipped,
		code: res.code,
		message: res.message
	};
}
