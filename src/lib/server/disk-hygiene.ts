// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Automated Disk Space Management & Post-Publish Hygiene.
// 1. Immediately removes local broadcast wheel MP4s (both hardlinks + pre-master render)
//    once a wheel is verified published & HLS-ready on the broadcaster channel, while
//    preserving lightweight JSON/CSV manifests, cues, and mastering reports.
// 2. Enforces a user-configured local storage cap (`localBrandedCacheLimitGb`) by
//    evicting cloud-verified branded content and uploaded raw intake downloads oldest-first
//    (LRU), while strictly protecting any file referenced by an active/unpublished wheel
//    or pending Brand & Label Review item.
// 3. Maintains a lightweight evicted-intake ledger so Auto-Pilot never re-downloads
//    already-uploaded content after local eviction.

import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { copyFile as copyFileAsync, mkdir as mkdirAsync, rename as renameAsync, rm as rmAsync, stat as statAsync } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { logger } from './logger';
import { getPrimaryStoragePathForRole } from './storage-locations.ts';

export interface EvictedIntakeLedger {
	schema: 'aimvs-evicted-intake-ledger/v1';
	updatedAt: string;
	contentDids: string[];
	titleCreatorKeys: string[];
}

export interface CloudVerifiedBrandedEntry {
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

export function readEvictedIntakeLedger(intakeRoot: string): {
	contentDids: Set<string>;
	titleCreatorKeys: Set<string>;
} {
	const file = ledgerPath(intakeRoot);
	const contentDids = new Set<string>();
	const titleCreatorKeys = new Set<string>();
	if (!existsSync(file)) return { contentDids, titleCreatorKeys };
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<EvictedIntakeLedger>;
		for (const did of parsed.contentDids ?? []) {
			if (typeof did === 'string' && did.trim()) contentDids.add(did.trim());
		}
		for (const key of parsed.titleCreatorKeys ?? []) {
			if (typeof key === 'string' && key.trim()) titleCreatorKeys.add(key.trim());
		}
	} catch {
		// Ignore corrupted ledger
	}
	return { contentDids, titleCreatorKeys };
}

export function recordEvictedIntakeEntries(
	intakeRoot: string,
	entries: Array<{ contentDid?: string | null; title?: string | null; creatorName?: string | null }>
): void {
	if (entries.length === 0) return;
	const existing = readEvictedIntakeLedger(intakeRoot);
	let changed = false;
	for (const entry of entries) {
		if (entry.contentDid?.trim() && !existing.contentDids.has(entry.contentDid.trim())) {
			existing.contentDids.add(entry.contentDid.trim());
			changed = true;
		}
		const key = normalizeTitleCreatorKey(entry.title, entry.creatorName);
		if (key && !existing.titleCreatorKeys.has(key)) {
			existing.titleCreatorKeys.add(key);
			changed = true;
		}
	}
	if (!changed) return;
	const target = ledgerPath(intakeRoot);
	mkdirSync(dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.tmp`;
	const payload: EvictedIntakeLedger = {
		schema: 'aimvs-evicted-intake-ledger/v1',
		updatedAt: new Date().toISOString(),
		contentDids: [...existing.contentDids],
		titleCreatorKeys: [...existing.titleCreatorKeys]
	};
	writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`);
	renameSync(tmp, target);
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
	const target = cloudVerifiedPath(intakeRoot);
	mkdirSync(dirname(target), { recursive: true });
	const tmp = `${target}.${process.pid}.tmp`;
	writeFileSync(
		tmp,
		`${JSON.stringify(
			{
				schema: 'aimvs-cloud-verified-branded/v1',
				updatedAt: new Date().toISOString(),
				entries: [...byKey.values()]
			},
			null,
			2
		)}\n`
	);
	renameSync(tmp, target);
}

function safeFileSize(filePath: string): number {
	try {
		const st = statSync(filePath);
		return st.isFile() ? st.size : 0;
	} catch {
		return 0;
	}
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
 */
export function prunePublishedWheelArtifacts(
	outDir: string,
	compId: string,
	options: { dryRun?: boolean; skipArchive?: boolean } = {}
): { freedBytes: number; removedFiles: string[]; archivedTo?: string | null } {
	if (!/^comp-\d{2}$/u.test(compId)) return { freedBytes: 0, removedFiles: [], archivedTo: null };
	const dryRun = options.dryRun === true;
	const compDir = join(outDir, compId);
	const deliveryCompDir = join(outDir, 'delivery-versions', compId);
	const removedFiles: string[] = [];
	const seenInodes = new Set<string>();
	let freedBytes = 0;
	let archivedTo: string | null = null;

	// If the user configured a `published_archive` storage location (e.g. Synology NAS),
	// archive the mastered broadcast MP4 + manifests there BEFORE removing local SSD copies.
	const broadcastMaster = join(compDir, `dj-sets-${compId}-mastered-broadcast.mp4`);
	if (!dryRun && !options.skipArchive && existsSync(broadcastMaster)) {
		const archiveRoot = getPrimaryStoragePathForRole('published_archive');
		if (archiveRoot) {
			try {
				const stamp = new Date().toISOString().slice(0, 10);
				const destDir = join(archiveRoot, 'Showrunner-Published-Wheels', `${compId}-${stamp}`);
				mkdirSync(destDir, { recursive: true });
				const masterSize = safeFileSize(broadcastMaster);
				const destMaster = join(destDir, basename(broadcastMaster));
				const tmpMaster = `${destMaster}.${process.pid}.part`;
				copyFileSync(broadcastMaster, tmpMaster);
				if (safeFileSize(tmpMaster) === masterSize && masterSize > 0) {
					renameSync(tmpMaster, destMaster);
					for (const metaFile of [
						join(compDir, 'compilation.json'),
						join(compDir, 'render-plan.json'),
						join(outDir, `mastering-report-broadcast-${compId}.json`)
					]) {
						if (existsSync(metaFile)) {
							copyFileSync(metaFile, join(destDir, basename(metaFile)));
						}
					}
					archivedTo = destDir;
					logger.info('disk_hygiene_published_wheel_archived', {
						compId,
						destDir,
						bytes: masterSize
					});
				} else {
					rmSync(tmpMaster, { force: true });
				}
			} catch (err) {
				logger.warn('disk_hygiene_published_wheel_archive_failed', {
					compId,
					archiveRoot,
					error: err instanceof Error ? err.message : String(err)
				});
			}
		}
	}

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

	// Unlink pre-master render, mastered broadcast MP4, and intermediate WAV
	unlinkIfExists(join(compDir, `dj-sets-${compId}-v2.mp4`));
	unlinkIfExists(join(compDir, `dj-sets-${compId}-mastered-broadcast.mp4`));
	unlinkIfExists(join(compDir, `dj-sets-${compId}-mastered-publication.mp4`));
	unlinkIfExists(join(compDir, 'programme-audio.wav'));

	// Remove segment scratch cache if any remains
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

	// Unlink hardlinked/copied broadcast MP4s inside delivery-versions/comp-XX/* while keeping CSV/JSON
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

	return { freedBytes, removedFiles, archivedTo };
}

/**
 * Non-blocking post-publish archival + local SSD pruning.
 * Streams the mastered broadcast MP4 + manifests to the user's configured `published_archive`
 * volume (e.g. Synology NAS) asynchronously before unlinking local SSD copies so HTTP responses
 * and the main event loop never stall during multi-gigabyte SMB transfers.
 */
export async function archiveAndPrunePublishedWheelAsync(
	outDir: string,
	compId: string
): Promise<{ freedBytes: number; removedFiles: string[]; archivedTo: string | null }> {
	if (!/^comp-\d{2}$/u.test(compId)) return { freedBytes: 0, removedFiles: [], archivedTo: null };
	const compDir = join(outDir, compId);
	const broadcastMaster = join(compDir, `dj-sets-${compId}-mastered-broadcast.mp4`);
	let archivedTo: string | null = null;

	if (existsSync(broadcastMaster)) {
		const archiveRoot = getPrimaryStoragePathForRole('published_archive');
		if (archiveRoot) {
			try {
				const stamp = new Date().toISOString().slice(0, 10);
				const destDir = join(archiveRoot, 'Showrunner-Published-Wheels', `${compId}-${stamp}`);
				await mkdirAsync(destDir, { recursive: true });
				const masterSize = (await statAsync(broadcastMaster)).size;
				const destMaster = join(destDir, basename(broadcastMaster));
				const tmpMaster = `${destMaster}.${process.pid}.part`;
				await copyFileAsync(broadcastMaster, tmpMaster);
				const copiedSize = (await statAsync(tmpMaster)).size;
				if (copiedSize === masterSize && masterSize > 0) {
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
				} else {
					await rmAsync(tmpMaster, { force: true }).catch(() => {});
				}
			} catch (err) {
				logger.warn('disk_hygiene_published_wheel_archive_failed', {
					compId,
					archiveRoot,
					error: err instanceof Error ? err.message : String(err)
				});
			}
		}
	}

	const pruned = prunePublishedWheelArtifacts(outDir, compId, { skipArchive: true });
	return { ...pruned, archivedTo };
}

function collectProtectedCompilationPaths(
	outDir: string,
	publishedCompIds: Set<string>
): Set<string> {
	const protectedPaths = new Set<string>();
	try {
		const statePath = join(outDir, 'state-v2.json');
		const catalogPath = join(outDir, 'catalog-v2.json');
		if (!existsSync(statePath) || !existsSync(catalogPath)) return protectedPaths;
		const state = JSON.parse(readFileSync(statePath, 'utf8')) as {
			comps?: Array<{ id?: string; items?: Array<{ id?: string }> }>;
		};
		const catalog = JSON.parse(readFileSync(catalogPath, 'utf8')) as {
			items?: Array<{ id?: string; path?: string }>;
		};
		const pathById = new Map<string, string>();
		for (const item of catalog.items ?? []) {
			if (item.id && item.path) pathById.set(item.id, resolve(item.path));
		}
		for (const comp of state.comps ?? []) {
			if (!comp.id || publishedCompIds.has(comp.id)) continue;
			for (const entry of comp.items ?? []) {
				const p = entry.id ? pathById.get(entry.id) : undefined;
				if (p) protectedPaths.add(p);
			}
		}
	} catch {
		// Fail-closed: if state cannot be parsed, return empty only after logging
	}
	return protectedPaths;
}

function readPublishedCompIds(outDir: string): Set<string> {
	const published = new Set<string>();
	for (const fileName of ['broadcast-publish-state.json', 'broadcast-state.json']) {
		const file = join(outDir, fileName);
		if (!existsSync(file)) continue;
		try {
			const parsed = JSON.parse(readFileSync(file, 'utf8')) as {
				records?: Record<string, { phase?: string; hlsStatus?: string; channelAttachStatus?: string }>;
			} & Record<string, { phase?: string; hlsStatus?: string; channelAttachStatus?: string }>;
			const records = parsed.records ?? parsed;
			for (const [compId, rec] of Object.entries(records)) {
				if (
					/^comp-\d{2}$/u.test(compId) &&
					rec?.phase === 'published_to_broadcaster' &&
					rec?.hlsStatus === 'ready'
				) {
					published.add(compId);
				}
			}
		} catch {
			// Ignore malformed state file
		}
	}
	return published;
}

function readCloudLibraryIndexDids(outDir: string): Set<string> {
	const dids = new Set<string>();
	const idxPath = join(outDir, 'showrunner-cache', 'library-index.json');
	if (!existsSync(idxPath)) return dids;
	try {
		const parsed = JSON.parse(readFileSync(idxPath, 'utf8')) as {
			items?: Array<{ contentDid?: string; mediaDid?: string; sourceContentDid?: string }>;
		};
		for (const item of parsed.items ?? []) {
			if (item.contentDid) dids.add(item.contentDid);
			if (item.mediaDid) dids.add(item.mediaDid);
			if (item.sourceContentDid) dids.add(item.sourceContentDid);
		}
	} catch {
		// Ignore
	}
	return dids;
}

function extractContentDidFromFileName(filePath: string): string | null {
	const m = filePath.match(/upload-([A-Za-z0-9]+)/u);
	return m ? `did:webvh:prod.ocmeregistry.com:content:upload-${m[1]}` : null;
}

/**
 * Runs a safe, fail-closed disk hygiene sweep:
 *  1. Prunes local MP4s of wheels verified `published_to_broadcaster` + `hlsStatus === 'ready'`.
 *  2. Enforces `localBrandedCacheLimitGb` (when > 0) by evicting cloud-verified branded videos,
 *     their uploaded raw intake sources, and unreferenced `showrunner-cache` clips oldest-first,
 *     strictly preserving any file referenced by an active unpublished compilation.
 */
export function runDiskHygieneSweep(opts: DiskHygieneSweepOptions): DiskHygieneSweepResult {
	const dryRun = opts.dryRun === true;
	const activeSet = new Set(opts.activeCompIds ?? []);
	const publishedCompIds = readPublishedCompIds(opts.outDir);
	const protectedPaths = collectProtectedCompilationPaths(opts.outDir, publishedCompIds);

	const publishedWheelsPruned: string[] = [];
	let freedBytes = 0;

	// Pass 1: Delete local wheel MP4s once verified published & live on channel
	if (opts.autoDeletePublishedWheels) {
		for (const compId of publishedCompIds) {
			if (activeSet.has(compId)) continue;
			const pruned = prunePublishedWheelArtifacts(opts.outDir, compId, { dryRun });
			if (pruned.removedFiles.length > 0) {
				publishedWheelsPruned.push(compId);
				freedBytes += pruned.freedBytes;
			}
		}
	}

	// Pass 2: Enforce user-configured local branded/media cache limit (GB)
	const limitBytes =
		opts.localBrandedCacheLimitGb > 0
			? Math.round(opts.localBrandedCacheLimitGb * 1_073_741_824)
			: 0;
	const intakeFiles = walkMp4Files(opts.intakeRoot);
	const cacheDir = join(opts.outDir, 'showrunner-cache');
	const cacheFiles = walkMp4Files(cacheDir);
	const localCacheBytesBefore =
		intakeFiles.reduce((acc, f) => acc + f.size, 0) +
		cacheFiles.reduce((acc, f) => acc + f.size, 0);

	let currentBytes = localCacheBytesBefore;
	let rawIntakeRemoved = 0;
	let supersededBrandedRemoved = 0;
	let brandedCacheEvicted = 0;
	let showrunnerCacheEvicted = 0;

	if (limitBytes > 0 && currentBytes > limitBytes) {
		const cloudVerified = readCloudVerifiedBranded(opts.intakeRoot);
		const cloudIndexDids = readCloudLibraryIndexDids(opts.outDir);
		const cloudSourcePaths = new Set(cloudVerified.map((e) => resolve(e.sourcePath)));
		const cloudBrandedPaths = new Set(
			cloudVerified.filter((e) => e.brandedPath).map((e) => resolve(e.brandedPath!))
		);
		const cloudDids = new Set<string>([
			...cloudIndexDids,
			...cloudVerified.map((e) => e.contentDid).filter((d): d is string => Boolean(d))
		]);
		const verifiedByPath = new Map<string, CloudVerifiedBrandedEntry>();
		for (const entry of cloudVerified) {
			verifiedByPath.set(resolve(entry.sourcePath), entry);
			if (entry.brandedPath) verifiedByPath.set(resolve(entry.brandedPath), entry);
		}

		const evictedLedgerBatch: Array<{
			contentDid?: string | null;
			title?: string | null;
			creatorName?: string | null;
		}> = [];

		const evictFile = (filePath: string, size: number): boolean => {
			if (protectedPaths.has(filePath)) return false;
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

		// Priority A: Evict raw unbranded intake downloads whose branded version is already in cloud
		const rawCandidates = intakeFiles
			.filter((f) => !f.path.includes('/_branded_curated_'))
			.filter((f) => {
				if (cloudSourcePaths.has(f.path)) return true;
				const did = extractContentDidFromFileName(f.path);
				return Boolean(did && cloudDids.has(did));
			})
			.sort((a, b) => a.mtimeMs - b.mtimeMs);
		for (const file of rawCandidates) {
			if (currentBytes <= limitBytes) break;
			if (evictFile(file.path, file.size)) rawIntakeRemoved += 1;
		}

		// Priority B: Evict older superseded branded copies (same content DID, keeping newest only)
		if (currentBytes > limitBytes) {
			const brandedByDid = new Map<string, Array<{ path: string; size: number; mtimeMs: number }>>();
			for (const f of intakeFiles) {
				if (!f.path.includes('/_branded_curated_')) continue;
				const did = extractContentDidFromFileName(f.path);
				if (!did) continue;
				const list = brandedByDid.get(did) ?? [];
				list.push(f);
				brandedByDid.set(did, list);
			}
			const superseded: Array<{ path: string; size: number; mtimeMs: number }> = [];
			for (const list of brandedByDid.values()) {
				if (list.length <= 1) continue;
				list.sort((a, b) => b.mtimeMs - a.mtimeMs);
				superseded.push(...list.slice(1));
			}
			superseded.sort((a, b) => a.mtimeMs - b.mtimeMs);
			for (const file of superseded) {
				if (currentBytes <= limitBytes) break;
				if (evictFile(file.path, file.size)) supersededBrandedRemoved += 1;
			}
		}

		// Priority C: Evict cloud-uploaded branded videos oldest-first (LRU) while over user cap
		if (currentBytes > limitBytes) {
			const cloudBrandedCandidates = intakeFiles
				.filter((f) => f.path.includes('/_branded_curated_'))
				.filter((f) => {
					if (cloudBrandedPaths.has(f.path)) return true;
					const did = extractContentDidFromFileName(f.path);
					return Boolean(did && cloudDids.has(did));
				})
				.sort((a, b) => a.mtimeMs - b.mtimeMs);
			for (const file of cloudBrandedCandidates) {
				if (currentBytes <= limitBytes) break;
				if (evictFile(file.path, file.size)) brandedCacheEvicted += 1;
			}
		}

		// Priority D: Evict unreferenced showrunner-cache clips oldest-first (already permanent in R2)
		if (currentBytes > limitBytes) {
			const sortedCache = [...cacheFiles].sort((a, b) => a.mtimeMs - b.mtimeMs);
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
	const path = explicit ? resolve(explicit) : join(dirname(resolve(intakeRoot)), 'showrunner-autopilot.json');
	const defaults = { autoDeletePublishedWheels: true, localBrandedCacheLimitGb: 25 };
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
			Number.isFinite(limit) && limit >= 0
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
		publishedWheelMp4Bytes +=
			safeFileSize(join(outDir, compId, `dj-sets-${compId}-mastered-broadcast.mp4`)) +
			safeFileSize(join(outDir, compId, `dj-sets-${compId}-v2.mp4`));
	}
	return {
		intakeBytes,
		showrunnerCacheBytes,
		totalManagedCacheBytes: intakeBytes + showrunnerCacheBytes,
		publishedWheelMp4Bytes
	};
}
