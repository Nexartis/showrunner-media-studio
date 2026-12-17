// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Cleanup retains raw intake, pre-masters, alternate deliveries and receipts.
// Published master removal requires verified delivery bytes and both hardlinks.
// When configured, the archive must also pass verification before unlinking.
// The local cap is a target. Only unchanged verified branded copies and old,
// unreferenced Showrunner cache files can be evicted.

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import {
	copyFile as copyFileAsync,
	mkdir as mkdirAsync,
	rename as renameAsync,
	rm as rmAsync,
	stat as statAsync
} from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import {
	didEquivalenceKey,
	extractContentDidFromEncodedFileName
} from '../did/ocme-did.ts';
import { writeJsonAtomicSync } from './atomic-file.ts';
import { logger } from './logger.ts';
import {
	getConfiguredStorageLocationsForRole,
	getPrimaryStoragePathForRole
} from './storage-locations.ts';

export const DEFAULT_AUTO_DELETE_PUBLISHED_WHEELS = true;
export const DEFAULT_LOCAL_BRANDED_CACHE_LIMIT_GB = 25;

export interface EvictedIntakeLedger {
	schema: 'aimvs-evicted-intake-ledger/v1';
	updatedAt: string;
	contentDids: string[];
	titleCreatorKeys: string[];
}

/** Capture this before reading upload bytes, not after a delayed cloud response. */
export function brandedFileIdentity(st: ReturnType<typeof statSync>): string | undefined {
	if (!st?.isFile() || !st.ino || st.size <= 0) return undefined;
	return [st.dev, st.ino, st.size, st.mtimeMs, st.ctimeMs].join(':');
}

export interface CloudVerifiedBrandedEntry {
	brandedIdentity?: string;
	brandedSha256?: string;
	sourcePath: string;
	brandedPath?: string | null;
	contentDid?: string | null;
	title?: string | null;
	creatorName?: string | null;
	verifiedAt: string;
}

export interface DiskHygieneSweepOptions {
	intakeRoot: string;
	outDir: string;
	autoDeletePublishedWheels: boolean;
	localBrandedCacheLimitGb: number;
	activeCompIds?: Iterable<string>;
	protectedPaths?: Iterable<string>;
	/** Check for new render reservations, uploads or branding after asynchronous archival. */
	stillSafe?: () => boolean;
	/** Grace period protecting newly downloaded/hydrated showrunner-cache clips from mid-render LRU eviction (default: 60 min). */
	minShowrunnerCacheAgeMs?: number;
	dryRun?: boolean;
}

export interface DiskHygieneSweepResult {
	dryRun: boolean;
	publishedWheelsPruned: string[];
	rawIntakeRemoved: number;
	supersededBrandedRemoved: number;
	brandedCacheEvicted: number;
	showrunnerCacheEvicted: number;
	freedBytes: number;
	localCacheBytesBefore: number;
	localCacheBytesAfter: number;
	limitBytes: number;
}

const EVICTED_LEDGER_FILENAME = 'evicted-intake-ledger.json';
const CLOUD_VERIFIED_FILENAME = 'cloud-verified-branded.json';
const COMP_ID_RE = /^comp-\d{2,}$/u;

function ledgerPath(intakeRoot: string): string {
	return join(dirname(resolve(intakeRoot)), EVICTED_LEDGER_FILENAME);
}

function cloudVerifiedPath(intakeRoot: string): string {
	return join(dirname(resolve(intakeRoot)), CLOUD_VERIFIED_FILENAME);
}

export function normalizeTitleCreatorKey(title?: string | null, creator?: string | null): string {
	const t = String(title ?? '')
		.replace(/\(\s*branded\s*\)\s*$/iu, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, ' ')
		.trim();
	const c = String(creator ?? '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/gu, ' ')
		.trim();
	return t && c ? `${t}::${c}` : '';
}

export function extractContentDidFromFileName(filePath: string): string | null {
	return extractContentDidFromEncodedFileName(basename(filePath));
}

export function readEvictedIntakeLedger(intakeRoot: string): {
	contentDids: Set<string>;
	titleCreatorKeys: Set<string>;
} {
	const target = ledgerPath(intakeRoot);
	if (!existsSync(target)) {
		return { contentDids: new Set(), titleCreatorKeys: new Set() };
	}
	try {
		const parsed = JSON.parse(readFileSync(target, 'utf8')) as Partial<EvictedIntakeLedger>;
		const rawDids = Array.isArray(parsed.contentDids) ? parsed.contentDids.filter(Boolean) : [];
		const contentDids = new Set<string>();
		for (const raw of rawDids) {
			contentDids.add(raw);
			const key = didEquivalenceKey(raw);
			if (key) contentDids.add(key);
		}
		return {
			contentDids,
			titleCreatorKeys: new Set(
				Array.isArray(parsed.titleCreatorKeys) ? parsed.titleCreatorKeys.filter(Boolean) : []
			)
		};
	} catch {
		return { contentDids: new Set(), titleCreatorKeys: new Set() };
	}
}

export function recordEvictedIntakeEntries(
	intakeRoot: string,
	entries: Array<{ contentDid?: string | null; title?: string | null; creatorName?: string | null }>
): void {
	if (entries.length === 0) return;
	const current = readEvictedIntakeLedger(intakeRoot);
	let changed = false;
	for (const entry of entries) {
		if (entry.contentDid && !current.contentDids.has(entry.contentDid)) {
			current.contentDids.add(entry.contentDid);
			changed = true;
		}
		const key = normalizeTitleCreatorKey(entry.title, entry.creatorName);
		if (key && !current.titleCreatorKeys.has(key)) {
			current.titleCreatorKeys.add(key);
			changed = true;
		}
	}
	if (!changed) return;
	const payload: EvictedIntakeLedger = {
		schema: 'aimvs-evicted-intake-ledger/v1',
		updatedAt: new Date().toISOString(),
		contentDids: [...current.contentDids].sort(),
		titleCreatorKeys: [...current.titleCreatorKeys].sort()
	};
	writeJsonAtomicSync(ledgerPath(intakeRoot), payload);
}

export function readCloudVerifiedBranded(intakeRoot: string): CloudVerifiedBrandedEntry[] {
	const file = cloudVerifiedPath(intakeRoot);
	if (!existsSync(file)) return [];
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
			entries?: CloudVerifiedBrandedEntry[];
		};
		return Array.isArray(parsed.entries) ? parsed.entries : [];
	} catch {
		return [];
	}
}

export function recordCloudVerifiedBranded(
	intakeRoot: string,
	entry: CloudVerifiedBrandedEntry
): void {
	const existing = readCloudVerifiedBranded(intakeRoot);
	const byKey = new Map<string, CloudVerifiedBrandedEntry>();
	for (const row of existing) {
		const k = resolve(row.brandedPath || row.sourcePath);
		byKey.set(k, row);
	}
	byKey.set(resolve(entry.brandedPath || entry.sourcePath), entry);
	writeJsonAtomicSync(cloudVerifiedPath(intakeRoot), {
		schema: 'aimvs-cloud-verified-branded/v1',
		updatedAt: new Date().toISOString(),
		entries: [...byKey.values()]
	});
}

function walkMp4Files(rootDir: string): Array<{ path: string; size: number; mtimeMs: number }> {
	const out: Array<{ path: string; size: number; mtimeMs: number }> = [];
	if (!existsSync(rootDir)) return out;
	const stack = [rootDir];
	while (stack.length > 0) {
		const dir = stack.pop()!;
		let entries;
		try {
			entries = readdirSync(dir, { withFileTypes: true });
		} catch {
			continue;
		}
		for (const ent of entries) {
			const full = join(dir, ent.name);
			if (ent.isDirectory()) {
				stack.push(full);
			} else if (ent.isFile() && /\.(mp4|mov|m4v|mkv)$/iu.test(ent.name)) {
				try {
					const st = statSync(full);
					out.push({ path: resolve(full), size: st.size, mtimeMs: st.mtimeMs });
				} catch {
					// Skip transient files
				}
			}
		}
	}
	return out;
}

/**
 * Deletes local MP4 artifacts for a wheel that is verified published & HLS-ready on the
 * broadcaster channel. Both hardlinks (`comp-XX/dj-sets-comp-XX-mastered-broadcast.mp4` and
 * `delivery-versions/comp-XX/.../*-broadcast.mp4`) plus pre-master `-v2.mp4`, `.segment-cache`,
 * and `programme-audio.wav` are removed while preserving JSON/CSV manifests and cues.
 *
 * Fail-closed archival guard: if the operator configured a `published_archive` storage volume
 * and `archiveCompleted` is not true, local broadcast masters are NOT deleted by sync pruning
 * (call `archiveAndPrunePublishedWheelAsync` so the multi-GB copy runs non-blocking first).
 */
export function prunePublishedWheelArtifacts(
	outDir: string,
	compId: string,
	options: { dryRun?: boolean; archiveCompleted?: boolean } = {}
): { freedBytes: number; removedFiles: string[]; skippedAwaitingArchive?: boolean } {
	if (!COMP_ID_RE.test(compId)) return { freedBytes: 0, removedFiles: [] };
	const dryRun = options.dryRun === true;
	const compDir = join(outDir, compId);
	const deliveryCompDir = join(outDir, 'delivery-versions', compId);
	const broadcastMaster = join(compDir, `dj-sets-${compId}-mastered-broadcast.mp4`);

	// Guard against stale publish records on reused comp-XX slots:
	// if compilation.json has a different planDigest than the published record, do NOT prune!
	try {
		const compMetaPath = join(compDir, 'compilation.json');
		const pubStatePath = join(outDir, 'broadcast-publish-state.json');
		if (existsSync(compMetaPath) && existsSync(pubStatePath)) {
			const compMeta = JSON.parse(readFileSync(compMetaPath, 'utf8')) as { planDigest?: string };
			const pubState = JSON.parse(readFileSync(pubStatePath, 'utf8')) as {
				records?: Record<string, { planDigest?: string }>;
			};
			const publishedDigest = pubState.records?.[compId]?.planDigest;
			if (compMeta.planDigest && publishedDigest && compMeta.planDigest !== publishedDigest) {
				return { freedBytes: 0, removedFiles: [] };
			}
		}
	} catch {
		// Best-effort guard
	}

	// Fail closed if a published_archive volume is configured and archival has not succeeded yet
	if (
		!dryRun &&
		!options.archiveCompleted &&
		existsSync(broadcastMaster) &&
		getConfiguredStorageLocationsForRole('published_archive').length > 0
	) {
		return { freedBytes: 0, removedFiles: [], skippedAwaitingArchive: true };
	}

	const removedFiles: string[] = [];
	const seenInodes = new Set<string>();
	let freedBytes = 0;

	const unlinkIfExists = (filePath: string) => {
		if (!existsSync(filePath)) return;
		try {
			const st = statSync(filePath);
			const inodeKey = `${st.dev}:${st.ino}`;
			if (!seenInodes.has(inodeKey)) {
				seenInodes.add(inodeKey);
				freedBytes += st.size;
			}
			removedFiles.push(filePath);
			if (!dryRun) {
				rmSync(filePath, { force: true });
			}
		} catch {
			// Best-effort
		}
	};

	unlinkIfExists(join(compDir, `dj-sets-${compId}-v2.mp4`));
	unlinkIfExists(broadcastMaster);
	unlinkIfExists(join(compDir, `dj-sets-${compId}-mastered-publication.mp4`));
	unlinkIfExists(join(compDir, 'programme-audio.wav'));

	const segCache = join(compDir, '.segment-cache');
	if (existsSync(segCache)) {
		for (const f of walkMp4Files(segCache)) {
			freedBytes += f.size;
		}
		removedFiles.push(segCache);
		if (!dryRun) {
			rmSync(segCache, { recursive: true, force: true });
		}
	}

	if (existsSync(deliveryCompDir)) {
		for (const mp4 of walkMp4Files(deliveryCompDir)) {
			unlinkIfExists(mp4.path);
		}
	}

	if (!dryRun && removedFiles.length > 0) {
		logger.info('disk_hygiene_published_wheel_pruned', {
			compId,
			removedCount: removedFiles.length,
			freedMb: Math.round(freedBytes / 1_048_576)
		});
	}

	return { freedBytes, removedFiles };
}

/**
 * Non-blocking post-publish archival + local SSD pruning.
 * Streams the mastered broadcast MP4 + manifests to the user's configured `published_archive`
 * volume (e.g. Synology NAS) asynchronously, verifies exact byte size, and ONLY THEN unlinks
 * local SSD copies. Fails closed (keeps local master intact) if the archive volume is offline
 * or copying fails.
 */
export async function archiveAndPrunePublishedWheelAsync(
	outDir: string,
	compId: string
): Promise<{
	freedBytes: number;
	removedFiles: string[];
	archivedTo: string | null;
	archiveFailed?: boolean;
}> {
	if (!COMP_ID_RE.test(compId)) return { freedBytes: 0, removedFiles: [], archivedTo: null };
	const compDir = join(outDir, compId);
	const broadcastMaster = join(compDir, `dj-sets-${compId}-mastered-broadcast.mp4`);
	const configuredArchives = getConfiguredStorageLocationsForRole('published_archive');
	let archivedTo: string | null = null;

	if (configuredArchives.length > 0 && existsSync(broadcastMaster)) {
		const archiveRoot = getPrimaryStoragePathForRole('published_archive');
		if (!archiveRoot) {
			logger.warn('disk_hygiene_published_wheel_archive_offline', {
				compId,
				reason: 'Configured published_archive volume is offline — retaining local master until online.'
			});
			return { freedBytes: 0, removedFiles: [], archivedTo: null, archiveFailed: true };
		}
		const stamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19);
		const destDir = join(archiveRoot, 'Showrunner-Published-Wheels', `${compId}-${stamp}`);
		const destMaster = join(destDir, basename(broadcastMaster));
		const tmpMaster = `${destMaster}.${process.pid}.${randomUUID().slice(0, 8)}.part`;
		try {
			await mkdirAsync(destDir, { recursive: true });
			const masterSize = (await statAsync(broadcastMaster)).size;
			await copyFileAsync(broadcastMaster, tmpMaster);
			const copiedSize = (await statAsync(tmpMaster)).size;
			if (copiedSize !== masterSize || masterSize <= 0) {
				await rmAsync(tmpMaster, { force: true }).catch(() => {});
				logger.warn('disk_hygiene_published_wheel_archive_size_mismatch', {
					compId,
					expectedBytes: masterSize,
					copiedBytes: copiedSize
				});
				return { freedBytes: 0, removedFiles: [], archivedTo: null, archiveFailed: true };
			}
			await renameAsync(tmpMaster, destMaster);
			for (const metaFile of [
				join(compDir, 'compilation.json'),
				join(compDir, 'render-plan.json'),
				join(outDir, `mastering-report-broadcast-${compId}.json`)
			]) {
				if (existsSync(metaFile)) {
					await copyFileAsync(metaFile, join(destDir, basename(metaFile)));
				}
			}
			archivedTo = destDir;
			logger.info('disk_hygiene_published_wheel_archived', {
				compId,
				destDir,
				bytes: masterSize
			});
		} catch (err) {
			await rmAsync(tmpMaster, { force: true }).catch(() => {});
			logger.warn('disk_hygiene_published_wheel_archive_failed', {
				compId,
				archiveRoot,
				error: err instanceof Error ? err.message : String(err)
			});
			// Fail closed: keep local broadcast master safe on SSD until NAS archive succeeds
			return { freedBytes: 0, removedFiles: [], archivedTo: null, archiveFailed: true };
		}
	}

	const pruned = prunePublishedWheelArtifacts(outDir, compId, { archiveCompleted: true });
	return { ...pruned, archivedTo };
}

/**
 * Returns the set of resolved local file paths referenced by current wheels
 * (including `items`, legacy `clipIds`, and `bookends`), or `null` if state cannot be parsed
 * (fail-closed: callers MUST abort eviction when `null` is returned).
 */
function collectProtectedCompilationPaths(outDir: string): Set<string> | null {
	const protectedPaths = new Set<string>();
	const statePath = join(outDir, 'state-v2.json');
	const catalogPath = join(outDir, 'catalog-v2.json');
	if (!existsSync(statePath) || !existsSync(catalogPath)) return null;
	try {
		const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
			comps?: Array<{
				id?: string;
				items?: Array<{ id?: string }>;
				clipIds?: string[];
				bookends?: Record<string, string | null | undefined>;
			}>;
		};
		const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
			items?: Array<{ id?: string; path?: string; browserPreview?: { path?: string } | null }>;
		};
		if (!Array.isArray(state.comps) || !Array.isArray(catalog.items)) return null;
		const byId = new Map<string, { path?: string; browserPreview?: { path?: string } | null }>();
		for (const item of catalog.items ?? []) {
			if (item?.id) byId.set(item.id, item);
		}
		for (const comp of state.comps ?? []) {
			// A published slot can be reused. Keep inputs for all current plans.
			if (!comp?.id) return null;
			const referencedIds = new Set<string>();
			for (const cue of comp.items ?? []) {
				if (cue?.id) referencedIds.add(cue.id);
			}
			for (const cid of comp.clipIds ?? []) {
				if (cid) referencedIds.add(cid);
			}
			for (const bid of Object.values(comp.bookends ?? {})) {
				if (typeof bid === 'string' && bid) referencedIds.add(bid);
			}
			for (const refId of referencedIds) {
				const catItem = byId.get(refId);
				if (!catItem) return null;
				if (catItem.path) protectedPaths.add(resolve(catItem.path));
				if (catItem?.browserPreview?.path) protectedPaths.add(resolve(catItem.browserPreview.path));
			}
		}
		return protectedPaths;
	} catch (err) {
		logger.warn('disk_hygiene_protected_paths_parse_failed', {
			error: err instanceof Error ? err.message : String(err)
		});
		return null;
	}
}

function readPublishedCompIds(outDir: string): Set<string> {
	const published = new Set<string>();
	const full = join(outDir, 'broadcast-publish-state.json');
	if (!existsSync(full)) return published;
	try {
		const parsed = JSON.parse(readFileSync(full, 'utf8')) as Record<string, unknown>;
		const records =
			parsed && typeof parsed.records === 'object' && parsed.records !== null
				? (parsed.records as Record<string, unknown>)
				: parsed;
		for (const [compId, raw] of Object.entries(records)) {
			if (!COMP_ID_RE.test(compId) || !raw || typeof raw !== 'object') continue;
			const rec = raw as { phase?: string; hlsStatus?: string; channelAttachStatus?: string; broadcastDid?: string };
			if (
				rec.phase === 'published_to_broadcaster' &&
				rec.hlsStatus === 'ready' &&
				rec.channelAttachStatus === 'published' &&
				typeof rec.broadcastDid === 'string' &&
				rec.broadcastDid.trim() !== ''
			) {
				published.add(compId);
			}
		}
	} catch {
		// Ignore malformed state
	}
	return published;
}

/**
 * Runs a full automated disk hygiene pass:
 *   1. If `autoDeletePublishedWheels` is enabled, prunes local wheel MP4s for verified-live wheels
 *      (non-blocking: kicks off async NAS archival if `published_archive` storage is configured).
 *   2. If `localBrandedCacheLimitGb > 0` and local media cache exceeds the user-configured cap,
 *      evicts unchanged verified branded files and unreferenced cache clips oldest-first.
 *      A branded upload does not verify the original or other copies with the same DID.
 *      Strictly protects active/unpublished compilations, active upload/rebrand files, and
 *      unverified local files. Fails closed if compilation state cannot be parsed.
 */
export function runDiskHygieneSweep(opts: DiskHygieneSweepOptions): DiskHygieneSweepResult {
	const dryRun = opts.dryRun === true || process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1';
	const external = new Set<string>();
	for (const path of opts.protectedPaths ?? []) {
		if (path) external.add(resolve(path));
	}
	const activeSet = new Set<string>(opts.activeCompIds ?? []);
	const publishedCompIds = readPublishedCompIds(opts.outDir);
	const protectedPaths = collectProtectedCompilationPaths(opts.outDir);

	const publishedWheelsPruned: string[] = [];
	let freedBytes = 0;

	// Pass 1: Prune local wheel MP4s once verified published & live on channel
	// A job may be reading a versioned master or writing files in a protected
	// directory. Defer the entire wheel pass until active producers finish.
	if (opts.autoDeletePublishedWheels && protectedPaths !== null && external.size === 0) {
		for (const compId of publishedCompIds) {
			if (activeSet.has(compId)) continue;
			const pruned = prunePublishedWheelArtifacts(opts.outDir, compId, { dryRun });
			if (pruned.skippedAwaitingArchive && !dryRun) {
				// Trigger async non-blocking archive-then-prune in background
				void archiveAndPrunePublishedWheelAsync(opts.outDir, compId, opts.stillSafe).catch(() => {});
				continue;
			}
			if (pruned.removedFiles.length > 0) {
				publishedWheelsPruned.push(compId);
				freedBytes += pruned.freedBytes;
			}
		}
	}

	// Pass 2: Enforce user-configured local branded/media cache limit (GB)
	const limitBytes =
		opts.localBrandedCacheLimitGb > 0
			? Math.round(opts.localBrandedCacheLimitGb * 1024 * 1024 * 1024)
			: 0;

	const intakeFiles = walkMp4Files(opts.intakeRoot);
	const cacheFiles = walkMp4Files(join(opts.outDir, 'showrunner-cache'));
	const localCacheBytesBefore =
		intakeFiles.reduce((acc, f) => acc + f.size, 0) +
		cacheFiles.reduce((acc, f) => acc + f.size, 0);
	let currentBytes = localCacheBytesBefore;

	const rawIntakeRemoved = 0;
	const supersededBrandedRemoved = 0;
	let brandedCacheEvicted = 0;
	let showrunnerCacheEvicted = 0;

	// Fail closed: if state-v2/catalog-v2 could not be parsed, skip Pass 2 LRU eviction completely
	if (protectedPaths !== null && limitBytes > 0 && currentBytes > limitBytes) {
		const cloudVerified = readCloudVerifiedBranded(opts.intakeRoot);
		const verifiedByPath = new Map<string, CloudVerifiedBrandedEntry>();
		for (const entry of cloudVerified) {
			if (entry?.brandedPath) verifiedByPath.set(resolve(entry.brandedPath), entry);
		}

		const evictedLedgerBatch: Array<{
			contentDid?: string | null;
			title?: string | null;
			creatorName?: string | null;
		}> = [];

		const evictFile = (filePath: string, size: number): boolean => {
			if (protectedPaths.has(filePath)) return false;
			// Protect whole output trees, including files created after the job snapshot.
			// Walk path components so a sibling with a shared prefix stays independent.
			for (let path = resolve(filePath); ; path = dirname(path)) {
				if (external.has(path)) return false;
				if (path === dirname(path)) break;
			}
			if (!dryRun) {
				try {
					rmSync(filePath, { force: true });
				} catch {
					return false;
				}
			}
			currentBytes = Math.max(0, currentBytes - size);
			freedBytes += size;
			const meta = verifiedByPath.get(filePath);
			const did = meta?.contentDid || extractContentDidFromFileName(filePath);
			if (did || meta?.title) {
				evictedLedgerBatch.push({
					contentDid: did,
					title: meta?.title,
					creatorName: meta?.creatorName
				});
			}
			return true;
		};

		// A DID, label or newer timestamp is not evidence that an older file
		// was backed up. Never infer custody of the original from a branded upload.
		for (const file of intakeFiles.sort((a, b) => a.mtimeMs - b.mtimeMs)) {
			if (currentBytes <= limitBytes) break;
			if (!file.path.includes('/_branded_curated_')) continue;
			const receipt = verifiedByPath.get(file.path);
			if (!receipt?.brandedIdentity || !/^[a-f0-9]{64}$/iu.test(receipt.brandedSha256 ?? '')) continue;
			try {
				if (brandedFileIdentity(statSync(file.path)) !== receipt.brandedIdentity) continue;
			} catch {
				continue;
			}
			if (evictFile(file.path, file.size)) brandedCacheEvicted += 1;
		}

		// Evict unreferenced showrunner-cache clips oldest-first (already permanent in R2),
		// preserving freshly downloaded/hydrated files within the grace window (default 60 min) so
		// multi-clip compilation hydration never loses clip #1 while downloading clip #4.
		if (currentBytes > limitBytes) {
			const minAgeMs =
				typeof opts.minShowrunnerCacheAgeMs === 'number' && Number.isFinite(opts.minShowrunnerCacheAgeMs)
					? Math.max(0, opts.minShowrunnerCacheAgeMs)
					: 60 * 60_000;
			const nowMs = Date.now();
			const sortedCache = [...cacheFiles]
				.filter((f) => nowMs - f.mtimeMs >= minAgeMs)
				.sort((a, b) => a.mtimeMs - b.mtimeMs);
			for (const file of sortedCache) {
				if (currentBytes <= limitBytes) break;
				if (evictFile(file.path, file.size)) showrunnerCacheEvicted += 1;
			}
		}

		if (!dryRun && evictedLedgerBatch.length > 0) {
			recordEvictedIntakeEntries(opts.intakeRoot, evictedLedgerBatch);
		}
	}

	const result: DiskHygieneSweepResult = {
		dryRun,
		publishedWheelsPruned,
		rawIntakeRemoved,
		supersededBrandedRemoved,
		brandedCacheEvicted,
		showrunnerCacheEvicted,
		freedBytes,
		localCacheBytesBefore,
		localCacheBytesAfter: currentBytes,
		limitBytes
	};

	if (!dryRun && freedBytes > 0) {
		logger.info('disk_hygiene_sweep_completed', {
			publishedWheelsPruned: publishedWheelsPruned.join(','),
			rawIntakeRemoved,
			supersededBrandedRemoved,
			brandedCacheEvicted,
			showrunnerCacheEvicted,
			freedBytes,
			localCacheBytesBefore,
			localCacheBytesAfter: currentBytes,
			limitBytes,
			freedMb: Math.round(freedBytes / 1_048_576),
			afterGb: Number((currentBytes / 1_073_741_824).toFixed(2))
		});
	}

	return result;
}

export function readDiskHygienePolicy(intakeRoot: string): {
	autoDeletePublishedWheels: boolean;
	localBrandedCacheLimitGb: number;
} {
	const explicit = process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH?.trim();
	const path = explicit
		? resolve(explicit)
		: join(dirname(resolve(intakeRoot)), 'showrunner-autopilot.json');
	const defaults = {
		autoDeletePublishedWheels: DEFAULT_AUTO_DELETE_PUBLISHED_WHEELS,
		localBrandedCacheLimitGb: DEFAULT_LOCAL_BRANDED_CACHE_LIMIT_GB
	};
	if (!existsSync(path)) return defaults;
	try {
		const raw = JSON.parse(readFileSync(path, 'utf8')) as {
			autoDeletePublishedWheels?: unknown;
			localBrandedCacheLimitGb?: unknown;
		};
		const autoDeletePublishedWheels =
			typeof raw.autoDeletePublishedWheels === 'boolean'
				? raw.autoDeletePublishedWheels
				: defaults.autoDeletePublishedWheels;
		const limit = Number(raw.localBrandedCacheLimitGb);
		const localBrandedCacheLimitGb =
			raw.localBrandedCacheLimitGb !== null &&
			raw.localBrandedCacheLimitGb !== '' &&
			Number.isFinite(limit) &&
			limit >= 0
				? Math.min(500, Math.round(limit))
				: defaults.localBrandedCacheLimitGb;
		return { autoDeletePublishedWheels, localBrandedCacheLimitGb };
	} catch {
		return defaults;
	}
}

export function getDiskUsageSummary(intakeRoot: string, outDir: string): {
	intakeBytes: number;
	showrunnerCacheBytes: number;
	totalManagedCacheBytes: number;
	publishedWheelMp4Bytes: number;
} {
	const intakeBytes = walkMp4Files(intakeRoot).reduce((acc, f) => acc + f.size, 0);
	const showrunnerCacheBytes = walkMp4Files(join(outDir, 'showrunner-cache')).reduce(
		(acc, f) => acc + f.size,
		0
	);
	let publishedWheelMp4Bytes = 0;
	for (const compId of readPublishedCompIds(outDir)) {
		const compDir = join(outDir, compId);
		const seenInodes = new Set<string>();
		const addUnique = (filePath: string) => {
			if (!existsSync(filePath)) return;
			try {
				const st = statSync(filePath);
				const key = `${st.dev}:${st.ino}`;
				if (!seenInodes.has(key)) {
					seenInodes.add(key);
					publishedWheelMp4Bytes += st.size;
				}
			} catch {
				// ignore
			}
		};
		addUnique(join(compDir, `dj-sets-${compId}-mastered-broadcast.mp4`));
		addUnique(join(compDir, `dj-sets-${compId}-mastered-publication.mp4`));
		addUnique(join(compDir, `dj-sets-${compId}-v2.mp4`));
		addUnique(join(compDir, 'programme-audio.wav'));
		for (const f of walkMp4Files(join(compDir, '.segment-cache'))) addUnique(f.path);
		for (const f of walkMp4Files(join(outDir, 'delivery-versions', compId))) addUnique(f.path);
	}
	return {
		intakeBytes,
		showrunnerCacheBytes,
		totalManagedCacheBytes: intakeBytes + showrunnerCacheBytes,
		publishedWheelMp4Bytes
	};
}
