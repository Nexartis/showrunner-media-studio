// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { didEquivalenceKey } from '$lib/did/ocme-did';
import { withTimeout } from '$lib/server/atomic-file';
import {
	catalogIntelligenceDbPath,
	getCatalogIntelligenceStore,
	type DeepCatalogCoverageSummary
} from '$lib/server/catalog-intelligence/store';
import { runDeepCatalogAnalysisBatch } from '$lib/server/catalog-intelligence/deep-analyzer';
import {
	getOrSyncContextualCatalog,
	pullRemoteContextualItems,
	readCachedContextualCatalog,
	rehydrateDeepMetadataInPlace,
	syncContextualCatalog
} from '$lib/server/contextual-catalog';
import { resolveShowCompilerOutDir } from '$lib/server/catalog-self-repair';
import { resolveArtifactRoot } from '$lib/server/media-boundary';
import type { ContextualCatalogItem, RemotePendingItem } from '$lib/show-compiler/concept-drafter';
import { localApiError, requireLocalOperator } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

const SYNOLOGY_COUNTS_FILENAME = 'synology-ocme-counts.json';

interface SynologyArchiveSnapshot {
	updatedAt: string | null;
	totalVideos: number;
	totalBytes: number;
	totalAudio: number;
	totalZips: number;
	totalBroadcasts: number;
	verifiedCount: number;
	releasedCount: number;
	releasedBytes: number;
	reviewQueueCount: number;
	groups: Array<{ name: string; files: number; bytes: number }>;
	coverage: Record<string, number>;
	holds: Record<string, number>;
	shares?: Array<{ name: string; files: number; bytes: number }>;
}

async function readSynologySnapshot(
	artifactRoot: string,
	revealSourceLocations: boolean
): Promise<SynologyArchiveSnapshot | null> {
	const countsPath =
		process.env.SYNOLOGY_OCME_COUNTS_PATH?.trim() || join(artifactRoot, SYNOLOGY_COUNTS_FILENAME);
	try {
		const text = await withTimeout(
			readFile(countsPath, 'utf8').catch(() => null),
			1500,
			null
		);
		if (!text) return null;
		const raw = JSON.parse(text) as Record<string, any>;
		const groups = Object.entries((raw.groups ?? {}) as Record<string, [number, number]>)
			.map(([name, pair]) => ({
				name,
				files: Number(pair?.[0] ?? 0),
				bytes: Number(pair?.[1] ?? 0)
			}))
			.sort((a, b) => b.bytes - a.bytes);
		const shares = Object.entries((raw.shares ?? {}) as Record<string, [number, number]>)
			.map(([name, pair]) => ({
				name,
				files: Number(pair?.[0] ?? 0),
				bytes: Number(pair?.[1] ?? 0)
			}))
			.sort((a, b) => b.bytes - a.bytes);
		return {
			updatedAt: typeof raw.at === 'string' ? raw.at : null,
			totalVideos: Number(raw.video ?? 0),
			totalBytes: Number(raw.bytes ?? 0),
			totalAudio: Number(raw.audio ?? 0),
			totalZips: Number(raw.zips ?? 0),
			totalBroadcasts: Number(raw.broadcasts ?? 0),
			verifiedCount: Number(raw.verified ?? 0),
			releasedCount: Number(raw.count ?? 0),
			releasedBytes: Number(raw.released ?? 0),
			reviewQueueCount: Number(raw.queue ?? 0),
			groups,
			coverage: (raw.coverage ?? {}) as Record<string, number>,
			holds: (raw.holds ?? {}) as Record<string, number>,
			...(revealSourceLocations ? { shares } : {})
		};
	} catch {
		return null;
	}
}

function loadLocalCatalogItems(outDir: string): Array<Record<string, any>> {
	const catalogFile = join(outDir, 'catalog-v2.json');
	if (!existsSync(catalogFile)) return [];
	try {
		const parsed = JSON.parse(readFileSync(catalogFile, 'utf8')) as {
			items?: Array<Record<string, any>>;
		};
		return Array.isArray(parsed?.items) ? parsed.items : [];
	} catch {
		return [];
	}
}

function readDeepCoverage(
	artifactRoot: string,
	revealSourceLocations: boolean
): DeepCatalogCoverageSummary | null {
	const dbPath = catalogIntelligenceDbPath(artifactRoot);
	if (!existsSync(dbPath)) return null;
	try {
		const summary = getCatalogIntelligenceStore(dbPath).getCoverageSummary();
		return revealSourceLocations
			? summary
			: { ...summary, dbPath: basename(summary.dbPath) };
	} catch {
		return null;
	}
}

function sanitizeCustodyItem(item: ContextualCatalogItem, revealSourceLocations: boolean) {
	return {
		key: item.key,
		localCatalogId: item.localCatalogId,
		contentDid: item.contentDid,
		mediaDid: item.mediaDid,
		title: item.title,
		creatorName: item.creatorName,
		handle: item.handle,
		genre: item.genre,
		kind: item.kind,
		format: item.format,
		durationSeconds: item.durationSeconds,
		uploadedAt: item.uploadedAt,
		availability: item.availability,
		reviewDecision: item.reviewDecision,
		playableOnDisk: item.playableOnDisk === true,
		unplayableReason: item.unplayableReason ?? null,
		custody: item.custody ?? null,
		deepAnalyzed: item.deepAnalyzed === true,
		hasTranscript: item.hasTranscript === true,
		hasContactSheet: item.hasContactSheet === true,
		transcriptWordCount: item.transcriptWordCount ?? 0,
		explicitFlag: item.explicitFlag ?? null,
		bpm: item.bpm,
		energyBand: item.energyBand,
		visualTone: item.visualTone ?? null,
		oneLinePitch: item.oneLinePitch ?? null,
		moods: item.moods,
		themes: item.themes,
		seasons: item.seasons,
		primarySourceName: item.primarySourceName,
		primarySourceType: item.primarySourceType,
		primarySourceBaseUrl: item.primarySourceBaseUrl,
		sourceIds: item.sourceIds,
		remoteStatus: item.remoteStatus,
		airingCount: item.airingCount,
		neverAired: item.neverAired,
		...(revealSourceLocations
			? {
					localPath: item.localPath,
					brandedPath: item.brandedPath
				}
			: {
					localPath: null,
					brandedPath: null
				})
	};
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalOperator(event);
	if (context instanceof Response) return context;

	const env = process.env as Record<string, unknown>;
	const outDir = resolveShowCompilerOutDir(env);
	const artifactRoot = resolveArtifactRoot(env);
	const url = event.url;

	const refresh = url.searchParams.get('refresh') === '1';
	const revealSourceLocations = url.searchParams.get('revealSourceLocations') === '1';
	const q = (url.searchParams.get('q') ?? '').trim().toLowerCase();
	const queue = (url.searchParams.get('queue') ?? 'all').trim();
	const format = (url.searchParams.get('format') ?? 'all').trim();
	const kind = (url.searchParams.get('kind') ?? 'all').trim();
	const deepOnly = url.searchParams.get('deepOnly') === '1';
	const sortBy = (url.searchParams.get('sort') ?? 'uploaded_asc').trim();
	const limitRaw = Number(url.searchParams.get('limit') ?? 120);
	const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(10, limitRaw)) : 120;

	let store = !refresh ? readCachedContextualCatalog(outDir) : null;
	if (!store) {
		const localCatalogItems = loadLocalCatalogItems(outDir);
		store = await getOrSyncContextualCatalog({
			outDir,
			artifactRoot,
			localCatalogItems,
			forceRefresh: refresh
		});
	}

	const allItems = store.items;
	const missingCloudProduction = allItems.filter((i) => i.custody?.needsCloudSync === true);
	const missingLocalBackup = allItems.filter(
		(i) => i.custody?.status === 'cloud_only' && i.availability === 'remote_downloadable'
	);
	const unregisteredLocal = allItems.filter((i) => i.custody?.needsOcmeRegistration === true);
	const offlineLocal = allItems.filter((i) => Boolean(i.localCatalogId) && i.playableOnDisk !== true);
	const bumpers = allItems.filter((i) => i.kind === 'bumper');
	const bumpersMissingCloud = bumpers.filter((i) => i.custody?.needsCloudSync === true);

	let filtered = allItems;
	if (queue === 'missing_cloud') {
		filtered = missingCloudProduction;
	} else if (queue === 'cloud_only') {
		filtered = missingLocalBackup;
	} else if (queue === 'needs_ocme') {
		filtered = unregisteredLocal;
	} else if (queue === 'offline') {
		filtered = offlineLocal;
	} else if (queue === 'complete') {
		filtered = allItems.filter((i) => i.custody?.status === 'complete');
	}

	if (format && format !== 'all') {
		filtered = filtered.filter((i) => i.format === format);
	}
	if (kind === 'clip' || kind === 'bumper') {
		filtered = filtered.filter((i) => i.kind === kind);
	}
	if (deepOnly) {
		filtered = filtered.filter((i) => i.deepAnalyzed === true);
	}
	if (q) {
		filtered = filtered.filter(
			(i) =>
				i.searchText.includes(q) ||
				i.title.toLowerCase().includes(q) ||
				i.creatorName.toLowerCase().includes(q)
		);
	}

	const sorted = [...filtered].sort((a, b) => {
		if (sortBy === 'uploaded_asc') {
			const pa = a.uploadedAt ? Date.parse(a.uploadedAt) : Number.NaN;
			const pb = b.uploadedAt ? Date.parse(b.uploadedAt) : Number.NaN;
			const at = Number.isFinite(pa) ? pa : Number.MAX_SAFE_INTEGER;
			const bt = Number.isFinite(pb) ? pb : Number.MAX_SAFE_INTEGER;
			if (at !== bt) return at - bt;
			return a.title.localeCompare(b.title);
		}
		if (sortBy === 'uploaded_desc') {
			const pa = a.uploadedAt ? Date.parse(a.uploadedAt) : Number.NaN;
			const pb = b.uploadedAt ? Date.parse(b.uploadedAt) : Number.NaN;
			const at = Number.isFinite(pa) ? pa : 0;
			const bt = Number.isFinite(pb) ? pb : 0;
			if (at !== bt) return bt - at;
			return a.title.localeCompare(b.title);
		}
		if (sortBy === 'creator') {
			const c = a.creatorName.localeCompare(b.creatorName);
			return c !== 0 ? c : a.title.localeCompare(b.title);
		}
		return a.title.localeCompare(b.title);
	});

	const deepCoverage = readDeepCoverage(artifactRoot, revealSourceLocations);
	const synologySnapshot = await readSynologySnapshot(artifactRoot, revealSourceLocations);

	return json(
		{
			ok: true,
			syncedAt: store.syncedAt,
			revealSourceLocations,
			summary: {
				totalCatalog: allItems.length,
				playableOnDisk: allItems.filter((i) => i.playableOnDisk === true).length,
				offlineLocal: offlineLocal.length,
				deepAnalyzed: allItems.filter((i) => i.deepAnalyzed === true).length,
				withTranscript: allItems.filter((i) => i.hasTranscript === true).length,
				inCloud: allItems.filter((i) => i.custody?.inCloud === true).length,
				completeCustody: allItems.filter((i) => i.custody?.status === 'complete').length,
				missingCloudProduction: missingCloudProduction.length,
				missingLocalBackup: missingLocalBackup.length,
				unregisteredLocal: unregisteredLocal.length,
				bumpersTotal: bumpers.length,
				bumpersMissingCloud: bumpersMissingCloud.length
			},
			deepCoverage,
			synologySnapshot,
			totalFiltered: sorted.length,
			items: sorted.slice(0, limit).map((i) => sanitizeCustodyItem(i, revealSourceLocations))
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalOperator(event);
	if (context instanceof Response) return context;

	let body: Record<string, any>;
	try {
		const rawText = await event.request.text();
		if (rawText.length > 512 * 1024) {
			return localApiError('payload_too_large', 413, 'Request body exceeds limit.');
		}
		const parsed = JSON.parse(rawText);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			return localApiError('invalid_json', 400, 'Request body must be a JSON object.');
		}
		body = parsed as Record<string, any>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}

	const env = process.env as Record<string, unknown>;
	const outDir = resolveShowCompilerOutDir(env);
	const artifactRoot = resolveArtifactRoot(env);
	const action = typeof body.action === 'string' ? body.action.trim() : '';

	try {
		if (action === 'sync_catalog') {
			const store = await syncContextualCatalog({
				outDir,
				artifactRoot,
				localCatalogItems: async () => loadLocalCatalogItems(outDir),
				forceRefresh: true
			});
			return json({ ok: true, syncedAt: store.syncedAt, totals: store.totals }, { headers: NO_STORE });
		}

		if (action === 'pull_to_local') {
			const contentDids = Array.isArray(body.contentDids)
				? body.contentDids
						.filter((d: unknown): d is string => typeof d === 'string' && d.trim().length > 0)
						.slice(0, 100)
				: [];
			if (contentDids.length === 0) {
				return localApiError('content_dids_required', 400, 'Select at least one cloud item to pull locally.');
			}
			const store = await getOrSyncContextualCatalog({
				outDir,
				artifactRoot,
				localCatalogItems: async () => loadLocalCatalogItems(outDir)
			});
			const wantedExact = new Set(contentDids);
			const wantedEquiv = new Set(contentDids.map((d: string) => didEquivalenceKey(d)).filter(Boolean));
			const toPull: RemotePendingItem[] = [];
			for (const item of store.items) {
				if (!item.contentDid) continue;
				const eq = didEquivalenceKey(item.contentDid);
				if (wantedExact.has(item.contentDid) || (eq && wantedEquiv.has(eq))) {
					toPull.push({
						contentDid: item.contentDid,
						mediaDid: item.mediaDid ?? undefined,
						title: item.title,
						creatorName: item.creatorName,
						sourceBaseUrl: item.primarySourceBaseUrl ?? undefined,
						sourceName: item.primarySourceName,
						sourceType: item.primarySourceType === 'ocmeco' ? 'ocmeco' : 'showrunner',
						kind: item.remoteStatus === 'branded_approved' ? 'branded' : 'original',
						durationSeconds: item.durationSeconds ?? undefined
					});
				}
			}
			if (toPull.length === 0) {
				return localApiError('items_not_found', 404, 'No matching cloud items found to pull locally.');
			}
			const res = pullRemoteContextualItems(toPull);
			return json({ ...res, requestedCount: toPull.length }, { status: res.ok ? 200 : 422, headers: NO_STORE });
		}

		if (action === 'deep_analyze_historical') {
			const localCatalogItems = loadLocalCatalogItems(outDir);
			const store = await getOrSyncContextualCatalog({ outDir, artifactRoot, localCatalogItems });
			const localPathById = new Map<string, string>();
			for (const it of localCatalogItems) {
				if (typeof it.id === 'string' && typeof it.path === 'string' && it.path) {
					localPathById.set(it.id, it.path);
				}
			}
			const limit = Math.min(50, Math.max(1, Number(body.limit ?? 10) || 10));
			const sourceFilter =
				body.sourceFilter === null || body.sourceFilter === ''
					? undefined
					: typeof body.sourceFilter === 'string' && body.sourceFilter.trim()
						? body.sourceFilter.trim()
						: 'musicvideoshow.ai';
			const result = await runDeepCatalogAnalysisBatch({
				artifactRoot,
				outDir,
				contextualItems: store.items,
				localPathById,
				scope: 'all',
				sortOrder: 'chronological_asc',
				sourceFilter,
				limit,
				concurrency: 2,
				includeWhisper: true,
				includeContactSheet: true
			});
			// Re-hydrate deep metadata in place without wiping remote items or cloud custody provenance
			await rehydrateDeepMetadataInPlace(outDir, artifactRoot).catch(() => {});
			return json(result, { headers: NO_STORE });
		}

		return localApiError('unknown_action', 400, `Unsupported custody-inventory action: ${action}`);
	} catch (err) {
		return localApiError(
			'custody_action_failed',
			500,
			err instanceof Error ? err.message : 'Custody action failed.'
		);
	}
};
