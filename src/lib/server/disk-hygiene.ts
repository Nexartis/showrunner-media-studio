// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Cleanup retains raw intake, pre-masters, alternate deliveries and receipts.
// Published master removal requires verified delivery bytes and both hardlinks.
// When configured, the archive must also pass verification before unlinking.
// The local cap is a target. Only unchanged verified branded copies and old,
// unreferenced Showrunner cache files can be evicted.

import { createHash, randomUUID } from 'node:crypto';
import {
	closeSync,
	createReadStream,
	existsSync,
	lstatSync,
	openSync,
	readdirSync,
	readFileSync,
	readSync,
	realpathSync,
	rmSync,
	statSync,
	unlinkSync
} from 'node:fs';
import { workstationStateDir } from './working-storage-plan.ts';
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
import { resolveDesktopIntakeRoot } from './local-showrunner-session.ts';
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
	return join(workstationStateDir(intakeRoot), EVICTED_LEDGER_FILENAME);
}

function cloudVerifiedPath(intakeRoot: string): string {
	return join(workstationStateDir(intakeRoot), CLOUD_VERIFIED_FILENAME);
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

function canonicalPathKey(filePath: string): string {
	const resolved = resolve(filePath);
	const trailing: string[] = [];
	let cursor = resolved;
	for (;;) {
		try {
			const real = realpathSync(cursor);
			const combined = trailing.length ? join(real, ...trailing.reverse()) : real;
			return combined.normalize('NFC');
		} catch {
			const parent = dirname(cursor);
			if (parent === cursor) return resolved.normalize('NFC');
			trailing.push(basename(cursor));
			cursor = parent;
		}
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

const WHEEL_HASH = /^[a-f0-9]{64}$/u;
const SYNC_WHEEL_BYTES = 1024 * 1024;

function wheelJson(path: string) {
	const info = lstatSync(path);
	if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('wheel_proof_invalid');
	return JSON.parse(readFileSync(path, 'utf8'));
}

// The general storage reader returns [] on a damaged config. No archive
// requirement may be inferred from that fallback before deleting a master.
function archiveRequired() {
	const configured = getConfiguredStorageLocationsForRole('published_archive');
	const path =
		process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH?.trim() ||
		join(dirname(resolveDesktopIntakeRoot()), 'storage-locations.json');
	if (lstatSync(path, { throwIfNoEntry: false })) {
		const policy = wheelJson(path);
		if (policy.schema !== 'aimvs-storage-locations/v1' || !Array.isArray(policy.locations)) {
			throw new Error('wheel_archive_policy_invalid');
		}
		const expected = policy.locations.filter(
			(loc: { enabled?: boolean; roles: string[] }) =>
				loc.enabled !== false && loc.roles.includes('published_archive')
		);
		if (expected.length !== configured.length) throw new Error('wheel_archive_policy_invalid');
	}
	return configured.length > 0;
}

function wheelReceipt(outDir: string, compId: string) {
	if (!COMP_ID_RE.test(compId) || process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return null;
	try {
		const root = resolve(outDir);
		if (!statSync(root).isDirectory()) return null;
		const comp = join(root, compId);
		const versions = join(root, 'delivery-versions');
		const collection = join(versions, compId);
		if (![comp, versions, collection].every((path) => lstatSync(path).isDirectory())) return null;
		const state = wheelJson(join(root, 'broadcast-publish-state.json'));
		const rec = state.records?.[compId];
		if (
			state.schema !== 'aimvs-broadcast-publish-state/v1' ||
			rec?.compId !== compId ||
			rec.phase !== 'published_to_broadcaster' ||
			rec.hlsStatus !== 'ready' ||
			rec.channelAttachStatus !== 'published' ||
			rec.error ||
			(rec.playlistCreateUnconfirmed !== undefined && rec.playlistCreateUnconfirmed !== false) ||
			rec.unconfirmedPlaylistDid ||
			![rec.broadcastDid, rec.playlistId, rec.playlistDid].every(
				(s) => typeof s === 'string' && s.trim()
			) ||
			!WHEEL_HASH.test(rec.planDigest) ||
			!WHEEL_HASH.test(rec.masterSha256)
		)
			return null;

		const master = join(comp, `dj-sets-${compId}-mastered-broadcast.mp4`);
		const version = basename(dirname(rec.masterPath));
		if (!WHEEL_HASH.test(version)) return null;
		const deliveryDir = join(collection, version);
		const filename = `dj-sets-${compId}-${version.slice(0, 12)}-broadcast.mp4`;
		const delivery = join(deliveryDir, filename);
		if (
			typeof rec.masterPath !== 'string' ||
			canonicalPathKey(rec.masterPath) !== canonicalPathKey(delivery) ||
			!lstatSync(deliveryDir).isDirectory()
		)
			return null;
		const info = lstatSync(master);
		const link = lstatSync(delivery);
		if (
			!info.isFile() ||
			!link.isFile() ||
			info.size <= 0 ||
			info.nlink < 2 ||
			info.dev !== link.dev ||
			info.ino !== link.ino ||
			info.size !== link.size
		)
			return null;

		const manifests = [
			join(comp, 'compilation.json'),
			join(comp, 'render-plan.json'),
			join(root, `mastering-report-broadcast-${compId}.json`),
			join(deliveryDir, 'cues.json')
		];
		const [compiled, plan, report, cues] = manifests.map(wheelJson);
		const matching = report.comps.filter((entry: { comp: string }) => entry.comp === compId);
		const entry = matching[0];
		if (
			compiled.compId !== compId ||
			compiled.planDigest !== rec.planDigest ||
			plan.digest !== rec.planDigest ||
			(plan.compId !== undefined && plan.compId !== compId) ||
			matching.length !== 1 ||
			typeof entry.output !== 'string' ||
			canonicalPathKey(entry.output) !== canonicalPathKey(master) ||
			entry.planDigest !== rec.planDigest ||
			entry.sha256 !== rec.masterSha256 ||
			entry.bytes !== info.size ||
			entry.mtimeMs !== info.mtimeMs ||
			cues.schema !== 'aimvs-dj-sets-delivery/v1' ||
			cues.compId !== compId ||
			cues.planDigest !== rec.planDigest ||
			cues.version !== version ||
			cues.master?.filename !== filename ||
			cues.master.sha256 !== rec.masterSha256 ||
			cues.master.bytes !== info.size
		)
			return null;
		// Reconstruct the exact proof hashed by prepareDeliveryPackage before
		// it added the derived version and filename.
		delete cues.version;
		delete cues.master.filename;
		if (createHash('sha256').update(JSON.stringify(cues)).digest('hex') !== version) return null;
		const needsArchive = archiveRequired();
		const identity = JSON.stringify([
			rec,
			needsArchive,
			info.dev,
			info.ino,
			info.size,
			info.mtimeMs,
			info.ctimeMs,
			info.nlink
		]);
		return {
			master,
			delivery,
			info,
			manifests,
			identity,
			needsArchive,
			sha256: String(rec.masterSha256)
		};
	} catch {
		return null;
	}
}

type VerifiedWheel = NonNullable<ReturnType<typeof wheelReceipt>>;

function removeVerifiedWheel(outDir: string, compId: string, wheel: VerifiedWheel, dryRun = false) {
	const removedFiles: string[] = [];
	if (wheelReceipt(outDir, compId)?.identity !== wheel.identity) {
		return { freedBytes: 0, removedFiles };
	}
	// Never walk delivery-versions for deletion. A newer render, draft, cache,
	// or another version of this slot may still be the operator's only copy.
	for (const path of [wheel.master, wheel.delivery]) {
		try {
			const info = lstatSync(path);
			if (
				!info.isFile() ||
				info.dev !== wheel.info.dev ||
				info.ino !== wheel.info.ino ||
				info.size !== wheel.info.size ||
				info.mtimeMs !== wheel.info.mtimeMs
			)
				break;
			if (!dryRun) unlinkSync(path);
			removedFiles.push(path);
		} catch {
			break;
		}
	}
	const freedBytes = removedFiles.length === 2 && wheel.info.nlink === 2 ? wheel.info.size : 0;
	return { freedBytes, removedFiles };
}

/** Defer large-file verification and configured archives to the async path. */
export function prunePublishedWheelArtifacts(
	outDir: string,
	compId: string,
	options: { dryRun?: boolean; archiveCompleted?: boolean } = {}
): { freedBytes: number; removedFiles: string[]; skippedAwaitingArchive?: boolean } {
	const keep = { freedBytes: 0, removedFiles: [] };
	const wheel = wheelReceipt(outDir, compId);
	if (!wheel) return keep;
	// A caller-provided archiveCompleted flag is not proof of durable custody.
	if (wheel.info.size > SYNC_WHEEL_BYTES || (options.dryRun !== true && wheel.needsArchive))
		return { ...keep, skippedAwaitingArchive: true };
	try {
		// Bound even a file that grows after the metadata check.
		const bytes = Buffer.alloc(wheel.info.size + 1);
		const fd = openSync(wheel.master, 'r');
		try {
			if (readSync(fd, bytes, 0, bytes.length, 0) !== wheel.info.size) return keep;
		} finally {
			closeSync(fd);
		}
		if (createHash('sha256').update(bytes.subarray(0, -1)).digest('hex') !== wheel.sha256)
			return keep;
		return removeVerifiedWheel(outDir, compId, wheel, options.dryRun);
	} catch {
		return keep;
	}
}

async function streamWheelHash(path: string) {
	const hash = createHash('sha256');
	for await (const bytes of createReadStream(path)) hash.update(bytes);
	return hash.digest('hex');
}

type ArchiveAndPruneResult = {
	freedBytes: number;
	removedFiles: string[];
	archivedTo: string | null;
	archiveFailed?: boolean;
};

const archiveInFlight = new Map<string, Promise<ArchiveAndPruneResult>>();

/** Verify the archived bytes, or the local master when no archive is configured. */
export async function archiveAndPrunePublishedWheelAsync(
	outDir: string,
	compId: string,
	stillSafe?: () => boolean
): Promise<ArchiveAndPruneResult> {
	const key = `${canonicalPathKey(outDir)}::${compId}`;
	const existing = archiveInFlight.get(key);
	if (existing) return existing;
	const run = (async (): Promise<ArchiveAndPruneResult> => {
		const keep: ArchiveAndPruneResult = { freedBytes: 0, removedFiles: [], archivedTo: null };
		const wheel = wheelReceipt(outDir, compId);
		if (!wheel) return keep;
		let archivedTo: string | null = null;
		let tmpMaster: string | undefined;
		let archiveIntact: (() => boolean) | undefined;
		try {
			if (stillSafe && stillSafe() !== true) return keep;
			const archiveRoot = wheel.needsArchive
				? getPrimaryStoragePathForRole('published_archive')
				: null;
			if (wheel.needsArchive && !archiveRoot) return { ...keep, archiveFailed: true };
			if (archiveRoot) {
				const stamp = new Date().toISOString().replace(/[:.]/gu, '-').slice(0, 19);
				const destDir = join(
					archiveRoot,
					'Showrunner-Published-Wheels',
					`${compId}-${stamp}-${randomUUID()}`
				);
				const destMaster = join(destDir, basename(wheel.master));
				tmpMaster = `${destMaster}.part`;
				await mkdirAsync(destDir, { recursive: true });
				await copyFileAsync(wheel.master, tmpMaster);
				const copied = await statAsync(tmpMaster);
				if (copied.size !== wheel.info.size || (await streamWheelHash(tmpMaster)) !== wheel.sha256) {
					throw new Error('wheel_archive_mismatch');
				}
				await renameAsync(tmpMaster, destMaster);
				tmpMaster = undefined;
				archiveIntact = () => {
					const current = lstatSync(destMaster);
					return (
						current.isFile() &&
						current.dev === copied.dev &&
						current.ino === copied.ino &&
						current.size === copied.size &&
						current.mtimeMs === copied.mtimeMs
					);
				};
				for (const path of wheel.manifests) {
					await copyFileAsync(path, join(destDir, basename(path)));
				}
				archivedTo = destDir;
			} else if ((await streamWheelHash(wheel.master)) !== wheel.sha256) return keep;

			// Recheck after every awaited operation has finished and before unlinking.
			if (
				(archiveRoot && getPrimaryStoragePathForRole('published_archive') !== archiveRoot) ||
				(stillSafe && stillSafe() !== true)
			)
				return { ...keep, archivedTo };
			if (archiveIntact && !archiveIntact()) throw new Error('wheel_archive_changed');
			return { ...removeVerifiedWheel(outDir, compId, wheel), archivedTo };
		} catch {
			if (tmpMaster) await rmAsync(tmpMaster, { force: true }).catch(() => {});
			logger.warn('disk_hygiene_published_wheel_archive_failed', { compId });
			return { ...keep, archiveFailed: true };
		}
	})();
	archiveInFlight.set(key, run);
	try {
		return await run;
	} finally {
		if (archiveInFlight.get(key) === run) archiveInFlight.delete(key);
	}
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
			items?: Array<{
				id?: string;
				path?: string;
				contentDid?: string;
				mediaDid?: string;
				browserPreview?: { path?: string } | null;
			}>;
		};
		if (!Array.isArray(state.comps) || !Array.isArray(catalog.items)) return null;
		const byId = new Map<
			string,
			{
				id?: string;
				path?: string;
				contentDid?: string;
				mediaDid?: string;
				browserPreview?: { path?: string } | null;
			}
		>();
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
				if (catItem.path) protectedPaths.add(canonicalPathKey(catItem.path));
				if (catItem?.browserPreview?.path)
					protectedPaths.add(canonicalPathKey(catItem.browserPreview.path));
				// Also protect deterministic hydrated cache file for cloud-backed items even if path temporarily points elsewhere
				if (catItem.id && (catItem.contentDid || catItem.mediaDid)) {
					const safeKey = createHash('sha256')
						.update(
							`${String(catItem.contentDid || '')}:${String(catItem.mediaDid || '')}:${String(catItem.id)}`
						)
						.digest('hex');
					protectedPaths.add(
						canonicalPathKey(join(outDir, 'showrunner-cache', `${safeKey}-hydrated.mp4`))
					);
				}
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
		if (path) external.add(canonicalPathKey(path));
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
			if (entry?.brandedPath) verifiedByPath.set(canonicalPathKey(entry.brandedPath), entry);
		}

		const evictedLedgerBatch: Array<{
			contentDid?: string | null;
			title?: string | null;
			creatorName?: string | null;
		}> = [];

		const evictFile = (filePath: string, size: number): boolean => {
			const canonical = canonicalPathKey(filePath);
			if (protectedPaths.has(canonical)) return false;
			// Protect whole output trees, including files created after the job snapshot.
			// Walk path components so a sibling with a shared prefix stays independent.
			for (let path = canonical; ; path = dirname(path)) {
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
			const meta = verifiedByPath.get(canonical);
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
			const receipt = verifiedByPath.get(canonicalPathKey(file.path));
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
				.filter((f) => nowMs - Math.floor(f.mtimeMs) >= minAgeMs)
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
		: join(workstationStateDir(intakeRoot), 'showrunner-autopilot.json');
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
