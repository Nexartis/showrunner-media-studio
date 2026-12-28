// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified Local Contextual Catalog Store.
// Fuses all 6 authoritative data sources into one durable, concept-searchable
// local index (`contextual-catalog-v1.json`) so curators and the AI Co-Drive
// agent can explore the entire catalog across local drives AND all connected
// remote sources, check historical play records, draft themed compilations,
// and pull missing remote clips on demand.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readStoredDesktopSession } from './local-showrunner-session';
import { didEquivalenceKey } from '../did/ocme-did';
import { listSignalDocs } from '../../../packages/signal-core/src/index';
import { writeJsonAtomic } from './atomic-file';
import { listBrandingReviews, type BrandingReviewItem } from './branding-service';
import { expandBrandingContentTagAliases } from './branding-reviews';
import {
	catalogIntelligenceDbPath,
	getCatalogIntelligenceStore,
	type DeepCatalogRecord
} from './catalog-intelligence/store';
import { listCreatorAttributions, normalizeCreatorKey } from './creator-attributions';
import {
	findEnrichedMetadata,
	readEnrichedMetadataLibrary,
	type EnrichedClipMetadata
} from './enriched-metadata-store';
import { resolveArtifactRoot } from './media-boundary';
import { fetchUnifiedMultiSourceCatalog } from './multi-source-catalog';
import { isEmbeddedSignalMode } from './research-validation';
import {
	contextualInventoryScope,
	currentInventoryIdentity,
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
	type AssetCustodyInfo,
	type AssetCustodyStatus,
	type ContextualAvailability,
	type ContextualCatalogItem,
	type ContextualCatalogSourceSummary,
	type ContextualCatalogStore,
	type ExplicitLevel,
	type RemotePendingItem,
	type UnplayableReason
} from '../show-compiler/concept-drafter';
import type {
	BroadcastTransitionTemplateId,
	EndingCadence,
	EnergyBand,
	OpeningCadence
} from '../show-compiler/transition-templates';

const CONTEXTUAL_CATALOG_TTL_MS = 10 * 60_000;

// The scope marker also excludes older caches containing inferred airing data.
type ScopedCatalog = ContextualCatalogStore & { inventoryScope: string | null };
const cachedCatalogByPath = new Map<string, { sig: string; store: ScopedCatalog }>();
const inFlightSyncByOutDir = new Map<string, Promise<ContextualCatalogStore>>();

export function contextualCatalogPath(outDir: string): string {
	return join(outDir, 'contextual-catalog-v1.json');
}

export function readCachedContextualCatalog(outDir: string): ContextualCatalogStore | null {
	return readScopedCatalog(outDir);
}

function readScopedCatalog(outDir: string): ScopedCatalog | null {
	const scope = contextualInventoryScope(outDir);
	if (!scope) return null;
	const file = contextualCatalogPath(outDir);
	try {
		const st = statSync(file);
		const sig = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
		const hit = cachedCatalogByPath.get(file);
		if (hit && hit.sig === sig) return hit.store.inventoryScope === scope ? hit.store : null;
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as ScopedCatalog;
		if (parsed?.inventoryScope !== scope) return null;
		if (parsed?.schema !== CONTEXTUAL_CATALOG_SCHEMA || !Array.isArray(parsed.items)) return null;
		cachedCatalogByPath.set(file, { sig, store: parsed });
		return parsed;
	} catch {
		cachedCatalogByPath.delete(file);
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
	oneLinePitch?: string | null;
	artStyle?: string | null;
	transcriptSnippet?: string | null;
	lyricalThemes?: string[];
	visualMotifs?: string[];
	idealShowSlots?: string[];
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
		...(item.lyricalThemes ?? []),
		...(item.visualMotifs ?? []),
		...(item.idealShowSlots ?? []).map((s) => s.replace(/_/gu, ' ')),
		item.visualTone ? item.visualTone.replace(/_/gu, ' ') : '',
		item.visualPacing ?? '',
		item.dominantPalette ? item.dominantPalette.replace(/_/gu, ' ') : '',
		item.artStyle ?? '',
		item.oneLinePitch ?? '',
		item.transcriptSnippet ?? '',
		item.signalSummary ?? '',
		...item.sourceNames
	]
		.join(' ')
		.toLowerCase()
		.replace(/\s+/gu, ' ')
		.trim();
}

function probeLocalPlayability(
	filePath: string | null | undefined,
	volumeOnlineCache?: Map<string, boolean>
): {
	playable: boolean;
	reason: UnplayableReason | null;
} {
	if (!filePath || typeof filePath !== 'string') {
		return { playable: false, reason: 'missing_file' };
	}
	const volMatch = filePath.match(/^(\/Volumes\/[^/]+)/u);
	if (volMatch) {
		const volRoot = volMatch[1]!;
		let volMounted = volumeOnlineCache?.get(volRoot);
		if (volMounted === undefined) {
			volMounted = existsSync(volRoot);
			volumeOnlineCache?.set(volRoot, volMounted);
		}
		if (!volMounted) {
			return { playable: false, reason: 'offline_drive' };
		}
	}
	try {
		const st = statSync(filePath);
		if (st.isFile() && st.size > 0) {
			return { playable: true, reason: null };
		}
		return { playable: false, reason: 'missing_file' };
	} catch {
		if (filePath.includes('/showrunner-cache/') || filePath.includes('\\showrunner-cache\\')) {
			return { playable: false, reason: 'evicted_cache' };
		}
		return { playable: false, reason: 'missing_file' };
	}
}

function computeAssetCustody(item: ContextualCatalogItem): AssetCustodyInfo {
	const hasContentDid = Boolean(item.contentDid);
	const inCloud =
		hasContentDid &&
		(item.sourceIds.some((s) => s.startsWith('showrunner:') || s.startsWith('ocmeco:')) ||
			item.primarySourceType === 'showrunner' ||
			item.primarySourceType === 'ocmeco' ||
			Boolean(item.remoteStatus));
	const cloudBranded =
		item.remoteStatus === 'branded_approved' || item.remoteStatus === 'branded';
	const onDiskPlayable = item.playableOnDisk === true;
	const needsCloudSync =
		onDiskPlayable &&
		!inCloud &&
		(item.kind === 'bumper' || item.reviewDecision === 'approved' || Boolean(item.brandedPath));
	const needsOcmeRegistration = onDiskPlayable && !hasContentDid;

	let status: AssetCustodyStatus;
	if (inCloud && onDiskPlayable) {
		status = 'complete';
	} else if (inCloud && !onDiskPlayable) {
		status = item.localCatalogId ? 'offline' : 'cloud_only';
	} else if (!inCloud && onDiskPlayable && !hasContentDid) {
		status = 'local_only_needs_ocme';
	} else if (!inCloud && onDiskPlayable) {
		status = 'missing_cloud_backup';
	} else {
		status = 'offline';
	}

	return {
		status,
		inCloud,
		cloudBranded,
		hasContentDid,
		onDiskPlayable,
		needsCloudSync,
		needsOcmeRegistration
	};
}

export interface SyncContextualCatalogOptions {
	outDir: string;
	/** Optional artifact root override for locating `catalog-intelligence.db`. */
	artifactRoot?: string;
	runtimeEnv?: Record<string, unknown>;
	/** Enriched local catalog items (or lazy loader called only on cache miss/sync). */
	localCatalogItems: Array<Record<string, any>> | (() => Promise<Array<Record<string, any>>>);
	/** When true, forces live refresh of remote sources & broadcast history. */
	forceRefresh?: boolean;
	/** Skip remote fetches (used in offline/unit tests). */
	skipRemote?: boolean;
	/** Skip host branding review scan (used in isolated unit tests). */
	skipBranding?: boolean;
}

/**
 * Builds and atomically persists the unified Local Contextual Catalog Store.
 */
export async function syncContextualCatalog(
	options: SyncContextualCatalogOptions
): Promise<ContextualCatalogStore> {
	const { outDir } = options;
	const original = currentInventoryIdentity();
	const localCatalogItems =
		typeof options.localCatalogItems === 'function'
			? await options.localCatalogItems()
			: options.localCatalogItems;
	const runtimeEnv = options.runtimeEnv ?? ({ ...process.env } as Record<string, unknown>);
	const volumeOnlineCache = new Map<string, boolean>();

	// 1. Load cached or refreshed Broadcast History
	let historySnapshot: BroadcastHistorySnapshot | null = null;
	try {
		historySnapshot = options.skipRemote
			? await readCachedBroadcastHistory(outDir)
			: await getBroadcastHistory({ outDir, forceRefresh: Boolean(options.forceRefresh) });
	} catch {
		// Only getBroadcastHistory may authorize a fallback to a previously cached inventory.
	}

	const inventoryScope = contextualInventoryScope(outDir);
	if (original !== currentInventoryIdentity() ||
		(historySnapshot?.inventoryStamp && historySnapshot.inventoryStamp !== inventoryScope)) {
		throw new Error('Showrunner session changed.');
	}

	// 2. Load local Branding Review inventory (catches downloaded/branded items awaiting approval)
	let brandingItems: BrandingReviewItem[] = [];
	if (!options.skipBranding) {
		try {
			brandingItems = listBrandingReviews(runtimeEnv).items.filter((i) => !i.isTest);
		} catch {
			brandingItems = [];
		}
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

	// 3b. Load cumulative Living Enriched Metadata Library + SQLite catalog-intelligence.db
	const enrichedLibrary = readEnrichedMetadataLibrary(outDir);
	const artifactRoot = options.artifactRoot ?? resolveArtifactRoot(runtimeEnv);
	const deepByKey = new Map<string, DeepCatalogRecord>();
	const deepByDid = new Map<string, DeepCatalogRecord>();
	const deepBySha = new Map<string, DeepCatalogRecord>();
	const deepByLocalId = new Map<string, DeepCatalogRecord>();
	const deepDbPath = catalogIntelligenceDbPath(artifactRoot);
	if (existsSync(deepDbPath)) {
		try {
			const deepStore = getCatalogIntelligenceStore(deepDbPath);
			for (const rec of deepStore.listAll()) {
				deepByKey.set(rec.itemKey, rec);
				if (rec.contentDid) {
					deepByDid.set(rec.contentDid, rec);
					const eq = didEquivalenceKey(rec.contentDid);
					if (eq && !deepByDid.has(eq)) deepByDid.set(eq, rec);
				}
				if (rec.sha256) deepBySha.set(rec.sha256, rec);
				if (rec.localCatalogId) deepByLocalId.set(rec.localCatalogId, rec);
			}
		} catch {
			// Best-effort SQLite deep intelligence hydration
		}
	}

	const lookupDeepRecord = (item: ContextualCatalogItem): DeepCatalogRecord | null => {
		if (deepByKey.has(item.key)) return deepByKey.get(item.key)!;
		if (item.contentDid) {
			const eq = didEquivalenceKey(item.contentDid);
			const hit = (eq ? deepByDid.get(eq) : undefined) ?? deepByDid.get(item.contentDid);
			if (hit) return hit;
		}
		if (item.sha256 && deepBySha.has(item.sha256)) return deepBySha.get(item.sha256)!;
		if (item.localCatalogId && deepByLocalId.has(item.localCatalogId)) {
			return deepByLocalId.get(item.localCatalogId)!;
		}
		return null;
	};

	const applyEnrichedMetadata = (
		item: ContextualCatalogItem,
		rawIntel?: Record<string, any> | null
	) => {
		const enriched: EnrichedClipMetadata | null = findEnrichedMetadata(enrichedLibrary, {
			sha256: item.sha256,
			contentDid: item.contentDid,
			localCatalogId: item.localCatalogId
		});
		const deep = lookupDeepRecord(item);

		// Hydrate Audio DSP from catalog-intelligence.db when raw item lacks it
		if (item.integratedLufs === null && typeof deep?.integratedLufs === 'number') {
			item.integratedLufs = deep.integratedLufs;
		}
		if (item.bpm === null && typeof deep?.bpm === 'number') {
			item.bpm = deep.bpm;
		}
		if (item.energy === null && typeof deep?.energy === 'number') {
			item.energy = deep.energy;
		}
		if (!item.energyBand && deep?.energyBand) {
			item.energyBand = deep.energyBand as EnergyBand;
		}
		if (!item.openingCadence && deep?.openingCadence) {
			item.openingCadence = deep.openingCadence as OpeningCadence;
		}
		if (!item.endingCadence && deep?.endingCadence) {
			item.endingCadence = deep.endingCadence as EndingCadence;
		}
		if (!item.recommendedExitTemplate && deep?.recommendedExitTemplate) {
			item.recommendedExitTemplate = deep.recommendedExitTemplate;
		}

		const visualAnalysisVersion = Math.max(
			typeof rawIntel?.visualAnalysisVersion === 'number' ? rawIntel.visualAnalysisVersion : 0,
			enriched?.visualAnalysisVersion ?? 0,
			deep?.visualAnalysisVersion ?? 0
		);
		item.visualAnalysisVersion = visualAnalysisVersion;
		item.visualPacing =
			(rawIntel?.visualPacing as ContextualCatalogItem['visualPacing']) ??
			enriched?.visualPacing ??
			(deep?.visualPacing as ContextualCatalogItem['visualPacing']) ??
			null;
		item.visualTone =
			(rawIntel?.visualTone as ContextualCatalogItem['visualTone']) ??
			enriched?.visualTone ??
			(deep?.visualTone as ContextualCatalogItem['visualTone']) ??
			null;
		item.colorSaturation =
			(rawIntel?.colorSaturation as ContextualCatalogItem['colorSaturation']) ??
			enriched?.colorSaturation ??
			(deep?.colorSaturation as ContextualCatalogItem['colorSaturation']) ??
			null;
		item.dominantPalette =
			(rawIntel?.dominantPalette as ContextualCatalogItem['dominantPalette']) ??
			enriched?.dominantPalette ??
			(deep?.dominantPalette as ContextualCatalogItem['dominantPalette']) ??
			null;
		item.cutsPerMinute =
			typeof rawIntel?.cutsPerMinute === 'number'
				? rawIntel.cutsPerMinute
				: (enriched?.cutsPerMinute ?? deep?.cutsPerMinute ?? null);
		item.averageLuminance =
			typeof rawIntel?.averageLuminance === 'number'
				? rawIntel.averageLuminance
				: (enriched?.averageLuminance ?? deep?.averageLuminance ?? null);
		item.averageSaturation =
			typeof rawIntel?.averageSaturation === 'number'
				? rawIntel.averageSaturation
				: (enriched?.averageSaturation ?? deep?.averageSaturation ?? null);
		item.speechVsMusicHint =
			(rawIntel?.speechVsMusicHint as ContextualCatalogItem['speechVsMusicHint']) ??
			enriched?.speechVsMusicHint ??
			(deep?.speechVsMusicHint as ContextualCatalogItem['speechVsMusicHint']) ??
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
			item.editorialTags = item.editorialTags ?? [];
			item.cinematicNotes = item.cinematicNotes ?? [];
			item.suitability = item.suitability ?? [];
			item.enrichmentCount = item.enrichmentCount ?? 0;
		}

		// Hydrate Deep Whisper Transcript, Keyframe Contact Sheet & Director Dossier
		const transcriptWordCount = deep?.transcriptWordCount ?? 0;
		const transcriptSnippet = deep?.transcriptText
			? deep.transcriptText.replace(/\s+/gu, ' ').trim().slice(0, 600)
			: null;
		const hasTranscript = Boolean(deep?.analyzedTranscriptAt || transcriptWordCount > 0);
		const hasContactSheet = Boolean(deep?.contactSheetPath && existsSync(deep.contactSheetPath));

		item.transcriptWordCount = transcriptWordCount;
		item.transcriptSnippet = transcriptSnippet;
		item.hasTranscript = hasTranscript;
		item.hasContactSheet = hasContactSheet;
		item.explicitFlag = (deep?.explicitFlag as ExplicitLevel | undefined) ?? null;
		item.idealShowSlots = deep?.idealShowSlots ? [...deep.idealShowSlots] : [];
		item.artStyle = deep?.artStyle ?? null;
		item.oneLinePitch = deep?.oneLinePitch ?? null;
		item.lyricalThemes = deep?.lyricalThemes ? [...deep.lyricalThemes] : [];
		item.visualMotifs = deep?.visualMotifs ? [...deep.visualMotifs] : [];
		if (deep) {
			if (deep.moods.length > 0) item.moods = [...new Set([...item.moods, ...deep.moods])].sort();
			if (deep.themes.length > 0) item.themes = [...new Set([...item.themes, ...deep.themes])].sort();
			if (deep.seasons.length > 0) item.seasons = [...new Set([...item.seasons, ...deep.seasons])].sort();
			if (deep.tags.length > 0) item.tags = [...new Set([...item.tags, ...deep.tags])];
		}
		item.deepAnalyzed =
			visualAnalysisVersion >= 2 &&
			(Boolean(deep?.analyzedDspAt) || item.energy !== null || item.bpm !== null) &&
			(Boolean(deep && deep.dossierTier !== 'none') || hasTranscript);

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

		// Only the current scoped snapshot can supply playlist and airing data.
		const airingCount = hist?.airingCount ?? 0;
		const playlistAppearances = hist?.playlistAppearances ?? 0;
		const lastAiredAt = hist?.lastAiredAt ?? null;
		const daysSinceLastAired = hist?.daysSinceLastAired ?? null;
		const neverAired = hist?.neverAired === true && airingCount === 0 && lastAiredAt === null;
		const priorEpisodes = hist?.episodeTitles ?? [];

		const handle =
			(typeof raw.handle === 'string' && raw.handle.trim() ? raw.handle.trim() : null) ??
			attr?.handle ??
			null;
		const platform = attr?.platform ?? (handle?.match(/^([A-Za-z]+):/u)?.[1] ?? null);

		const rawPath = typeof raw.path === 'string' ? raw.path : null;
		const diskProbe = probeLocalPlayability(rawPath, volumeOnlineCache);
		const availability: ContextualAvailability = diskProbe.playable
			? 'local_ready'
			: contentDid
				? 'remote_downloadable'
				: 'local_ready';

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
			availability,
			localPath: rawPath,
			brandedPath: rawPath,
			playableOnDisk: diskProbe.playable,
			unplayableReason: diskProbe.reason,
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
			isFavorite: Boolean(hist?.isFavorite),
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
			if (!existing.handle && b.label.handle) existing.handle = b.label.handle;
			if (!existing.brandedPath && b.brandedPath) existing.brandedPath = b.brandedPath;
			if (!existing.researchStatus && b.researchStatus) existing.researchStatus = b.researchStatus;
			if (b.decision === 'held' || b.decision === 'needs_correction') {
				existing.reviewDecision = b.decision;
				existing.playableOnDisk = false;
				existing.unplayableReason = b.decision;
			}
			if (!existing.uploadedAt && b.modifiedAt) existing.uploadedAt = b.modifiedAt;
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
		const brandingProbe = probeLocalPlayability(b.brandedPath ?? b.filePath, volumeOnlineCache);
		const brandingUnplayableReason: UnplayableReason | null =
			b.decision === 'held'
				? 'held'
				: b.decision === 'needs_correction'
					? 'needs_correction'
					: !b.brandedPath
						? 'unbranded'
						: brandingProbe.reason;
		const brandingPlayable = brandingProbe.playable && brandingUnplayableReason === null;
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
			playableOnDisk: brandingPlayable,
			unplayableReason: brandingUnplayableReason,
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
			neverAired: hist?.neverAired === true,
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
			const discoveredNewDid = !existing.contentDid && Boolean(contentDid);
			if (discoveredNewDid && contentDid) {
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
			if (!existing.uploadedAt && typeof r.createdAt === 'string') {
				existing.uploadedAt = r.createdAt;
			}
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
			if (discoveredNewDid) {
				applyEnrichedMetadata(existing, null);
			} else {
				existing.searchText = buildSearchText(existing);
			}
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
			playableOnDisk: false,
			unplayableReason: null,
			reviewDecision: null,
			researchStatus: sig ? 'verified' : null,
			safetyStatus: null,
			isPremiere: hist?.neverAired === true,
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
			neverAired: hist?.neverAired === true,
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

	const items = [...byKey.values()]
		.map((item) => {
			item.custody = computeAssetCustody(item);
			return item;
		})
		.sort((a, b) => {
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

	const store: ScopedCatalog = {
		inventoryScope,
		schema: CONTEXTUAL_CATALOG_SCHEMA,
		syncedAt: new Date().toISOString(),
		broadcastHistorySyncedAt: historySnapshot?.source === 'offline' ? null : historySnapshot?.fetchedAt ?? null,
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
			withPlayHistory: items.filter((i) => i.airingCount > 0).length,
			neverAired: items.filter((i) => i.neverAired).length,
			narrativeOrFilm: items.filter(
				(i) =>
					['short_film', 'narrative', 'trailer', 'documentary', 'spoken_word'].includes(
						i.format
					) || i.narrativeWeight >= 0.55
			).length,
			withSignalDossier: items.filter((i) => Boolean(i.signalDossierSlug)).length,
			playableOnDisk: items.filter((i) => i.playableOnDisk === true).length,
			offlineLocal: items.filter((i) => Boolean(i.localCatalogId) && i.playableOnDisk !== true).length,
			deepAnalyzed: items.filter((i) => i.deepAnalyzed === true).length,
			withTranscript: items.filter((i) => i.hasTranscript === true).length,
			needsCloudSync: items.filter((i) => i.custody?.needsCloudSync === true).length
		},
		items
	};

	const filePath = contextualCatalogPath(outDir);
	if (inventoryScope !== contextualInventoryScope(outDir) ||
		original !== currentInventoryIdentity()) {
		throw new Error('Showrunner access changed. Refresh the catalog.');
	}
	if (!inventoryScope) return store;
	await writeJsonAtomic(filePath, store, 0o600);
	if (inventoryScope !== contextualInventoryScope(outDir)) throw new Error('Playlist inventory changed.');
	try {
		const st = statSync(filePath);
		cachedCatalogByPath.set(filePath, {
			sig: `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`,
			store
		});
	} catch {
		// ignore
	}
	return store;
}

/**
 * Updates deep-intelligence fields in the cached contextual catalog directly from
 * `catalog-intelligence.db` WITHOUT discarding remote items or cloud custody provenance.
 */
export async function rehydrateDeepMetadataInPlace(
	outDir: string,
	artifactRoot: string
): Promise<ContextualCatalogStore | null> {
	const cached = readScopedCatalog(outDir);
	if (!cached) return null;
	const deepDbPath = catalogIntelligenceDbPath(artifactRoot);
	if (!existsSync(deepDbPath)) return cached;

	const deepByKey = new Map<string, DeepCatalogRecord>();
	const deepByDid = new Map<string, DeepCatalogRecord>();
	const deepBySha = new Map<string, DeepCatalogRecord>();
	const deepByLocalId = new Map<string, DeepCatalogRecord>();
	try {
		const deepStore = getCatalogIntelligenceStore(deepDbPath);
		for (const rec of deepStore.listAll()) {
			deepByKey.set(rec.itemKey, rec);
			if (rec.contentDid) {
				deepByDid.set(rec.contentDid, rec);
				const eq = didEquivalenceKey(rec.contentDid);
				if (eq && !deepByDid.has(eq)) deepByDid.set(eq, rec);
			}
			if (rec.sha256) deepBySha.set(rec.sha256, rec);
			if (rec.localCatalogId) deepByLocalId.set(rec.localCatalogId, rec);
		}
	} catch {
		return cached;
	}

	const items = cached.items.map((orig) => {
		const item = { ...orig };
		const eq = item.contentDid ? didEquivalenceKey(item.contentDid) : '';
		const deep =
			deepByKey.get(item.key) ??
			(eq ? deepByDid.get(eq) : undefined) ??
			(item.contentDid ? deepByDid.get(item.contentDid) : undefined) ??
			(item.sha256 ? deepBySha.get(item.sha256) : undefined) ??
			(item.localCatalogId ? deepByLocalId.get(item.localCatalogId) : undefined) ??
			null;
		if (!deep) return item;
		if (item.integratedLufs === null && typeof deep.integratedLufs === 'number') item.integratedLufs = deep.integratedLufs;
		if (item.bpm === null && typeof deep.bpm === 'number') item.bpm = deep.bpm;
		if (item.energy === null && typeof deep.energy === 'number') item.energy = deep.energy;
		if (!item.energyBand && deep.energyBand) item.energyBand = deep.energyBand as EnergyBand;
		item.visualAnalysisVersion = Math.max(item.visualAnalysisVersion ?? 0, deep.visualAnalysisVersion ?? 0);
		if (!item.visualPacing && deep.visualPacing) item.visualPacing = deep.visualPacing as ContextualCatalogItem['visualPacing'];
		if (!item.visualTone && deep.visualTone) item.visualTone = deep.visualTone as ContextualCatalogItem['visualTone'];
		if (!item.dominantPalette && deep.dominantPalette) item.dominantPalette = deep.dominantPalette as ContextualCatalogItem['dominantPalette'];
		item.transcriptWordCount = deep.transcriptWordCount ?? item.transcriptWordCount ?? 0;
		item.transcriptSnippet = deep.transcriptText
			? deep.transcriptText.replace(/\s+/gu, ' ').trim().slice(0, 600)
			: (item.transcriptSnippet ?? null);
		item.hasTranscript = Boolean(deep.analyzedTranscriptAt || (item.transcriptWordCount ?? 0) > 0);
		item.hasContactSheet = Boolean(deep.contactSheetPath && existsSync(deep.contactSheetPath));
		item.explicitFlag = (deep.explicitFlag as ExplicitLevel | undefined) ?? item.explicitFlag ?? null;
		item.idealShowSlots = deep.idealShowSlots.length > 0 ? [...deep.idealShowSlots] : (item.idealShowSlots ?? []);
		item.artStyle = deep.artStyle ?? item.artStyle ?? null;
		item.oneLinePitch = deep.oneLinePitch ?? item.oneLinePitch ?? null;
		item.lyricalThemes = deep.lyricalThemes.length > 0 ? [...deep.lyricalThemes] : (item.lyricalThemes ?? []);
		item.visualMotifs = deep.visualMotifs.length > 0 ? [...deep.visualMotifs] : (item.visualMotifs ?? []);
		item.deepAnalyzed =
			(item.visualAnalysisVersion ?? 0) >= 2 &&
			(Boolean(deep.analyzedDspAt) || item.energy !== null || item.bpm !== null) &&
			(deep.dossierTier !== 'none' || Boolean(item.hasTranscript));
		item.searchText = buildSearchText(item);
		return item;
	});

	const updated: ScopedCatalog = {
		...cached,
		syncedAt: new Date().toISOString(),
		totals: {
			...cached.totals,
			withIntelligence: items.filter((i) => i.energy !== null || i.bpm !== null).length,
			withVisualAnalysis: items.filter((i) => (i.visualAnalysisVersion ?? 0) >= 2).length,
			deepAnalyzed: items.filter((i) => i.deepAnalyzed === true).length,
			withTranscript: items.filter((i) => i.hasTranscript === true).length
		},
		items
	};
	const filePath = contextualCatalogPath(outDir);
	if (updated.inventoryScope !== contextualInventoryScope(outDir)) return null;
	await writeJsonAtomic(filePath, updated, 0o600);
	if (updated.inventoryScope !== contextualInventoryScope(outDir)) return null;
	try {
		const st = statSync(filePath);
		cachedCatalogByPath.set(filePath, {
			sig: `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`,
			store: updated
		});
	} catch {
		// ignore
	}
	return updated;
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
	const scope = contextualInventoryScope(options.outDir);
	if (!scope) return syncContextualCatalog(options);
	const inflightKey = JSON.stringify([options.outDir, scope, readStoredDesktopSession()?.updatedAt,
		Boolean(options.forceRefresh), Boolean(options.skipRemote), Boolean(options.skipBranding)]);
	const existing = inFlightSyncByOutDir.get(inflightKey);
	if (existing) return existing;
	const task = syncContextualCatalog(options).finally(() => {
		inFlightSyncByOutDir.delete(inflightKey);
	});
	inFlightSyncByOutDir.set(inflightKey, task);
	return task;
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
