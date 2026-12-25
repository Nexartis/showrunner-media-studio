// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Self-repairing catalog & library-index DID upgrader.
// Upgrades legacy `did:webvh:prod.ocmeregistry.com:...` (and SCID-less) DIDs in
// `catalog-v2.json` and `showrunner-cache/library-index.json` to canonical
// SCID-first `did:webvh:<SCID>:did.ocmeregistry.com:...` identifiers returned by
// Showrunner, deduplicates legacy index entries, and safely backfills blank
// `creatorDid` fields only when the same content has an unambiguous creator binding.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import {
	areWebvhDidsEquivalent,
	CANONICAL_PROD_DID_DOMAIN,
	didEquivalenceKey,
	isProductionDidDomain,
	LEGACY_PROD_DID_DOMAIN,
	parseOcmeWebvhDid
} from '../did/ocme-did.ts';
import { writeJsonAtomic } from './atomic-file.ts';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	ensureFreshDesktopSession,
	readStoredDesktopSession,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session.ts';
import { resolveArtifactRoot } from './media-boundary.ts';

export interface CatalogHealthSnapshot {
	catalogExists: boolean;
	catalogTotal: number;
	legacyContentDids: number;
	legacyMediaDids: number;
	legacyCreatorDids: number;
	missingCreatorDids: number;
	libraryIndexTotal: number;
	legacyIndexContentDids: number;
	legacyIndexMediaDids: number;
	activeCompMissingOnDisk: number;
	activeCompCloudBackedMissing: number;
	activeCompLegacyDids: number;
	totalLegacyDids: number;
	needsRepair: boolean;
}

export interface CatalogRepairResult {
	ok: boolean;
	catalogUpgraded: number;
	contentDidsUpgraded: number;
	mediaDidsUpgraded: number;
	creatorDidsUpgraded: number;
	creatorDidsBackfilled: number;
	libraryIndexUpgraded: number;
	libraryIndexDeduplicated: number;
	sessionRefreshed: boolean;
	needsReconnect: boolean;
	remoteChecked: boolean;
	skippedReason?: string;
	before: CatalogHealthSnapshot;
	after: CatalogHealthSnapshot;
	checkedAt: string;
}

export interface CanonicalAssignmentRecord {
	contentDid: string;
	brandedMediaDid?: string;
	brandedFileHash?: string;
	status?: string;
	creatorDid?: string;
	creatorName?: string;
}

interface CachedAssignments {
	origin: string;
	fetchedAt: number;
	complete: boolean;
	byContentKey: Map<string, CanonicalAssignmentRecord>;
	unauthorized?: boolean;
}

const DEFAULT_MIN_INTERVAL_MS = 5 * 60_000;
const ASSIGNMENT_CACHE_TTL_MS = 5 * 60_000;
const MAX_ASSIGNMENT_PAGES = 30;
const MAX_CONTENT_LIST_PAGES = 8;
const PAGE_SIZE = 200;

const inFlightRepairs = new Map<string, Promise<CatalogRepairResult>>();
const lastRepairByOut = new Map<string, { at: number; result: CatalogRepairResult }>();
const catalogFileLocks = new Map<string, Promise<void>>();
const assignmentCacheByOrigin = new Map<string, CachedAssignments>();
const inFlightAssignments = new Map<string, Promise<CachedAssignments | null>>();

export function resolveShowCompilerOutDir(
	runtimeEnv: Record<string, unknown> = typeof process !== 'undefined' ? process.env : {}
): string {
	const configured = typeof runtimeEnv.DJ_SETS_OUT === 'string' ? runtimeEnv.DJ_SETS_OUT.trim() : '';
	if (configured) return resolve(configured);
	return join(resolveArtifactRoot(runtimeEnv), 'dj-sets-drafts-v2');
}

export function isLegacyProdDid(did: unknown): boolean {
	if (typeof did !== 'string') return false;
	const parsed = parseOcmeWebvhDid(did);
	if (!parsed) return false;
	return (
		isProductionDidDomain(parsed.domain) &&
		(!parsed.isScidFirst || parsed.domain === LEGACY_PROD_DID_DOMAIN)
	);
}

export function isCanonicalScidDid(did: unknown): boolean {
	if (typeof did !== 'string') return false;
	const parsed = parseOcmeWebvhDid(did);
	if (!parsed || !parsed.isScidFirst) return false;
	if (isProductionDidDomain(parsed.domain)) {
		return parsed.domain === CANONICAL_PROD_DID_DOMAIN;
	}
	return true;
}

export function preferScidDid(
	current: string | null | undefined,
	candidate: string | null | undefined,
	requireEquivalent = true
): string | undefined {
	const curr = typeof current === 'string' ? current.trim() : '';
	const cand = typeof candidate === 'string' ? candidate.trim() : '';
	if (!cand) return curr || undefined;
	if (!curr) return cand;
	if (curr === cand) return curr;
	if (requireEquivalent && !areWebvhDidsEquivalent(curr, cand)) return curr;
	if (isCanonicalScidDid(cand) && !isCanonicalScidDid(curr)) return cand;
	if (isLegacyProdDid(curr) && !isLegacyProdDid(cand)) return cand;
	return curr;
}

export function withCatalogFileLock<T>(outDir: string, fn: () => Promise<T>): Promise<T> {
	const key = resolve(outDir);
	const prev = catalogFileLocks.get(key) ?? Promise.resolve();
	const next = prev.then(fn, fn);
	const tail = next.then(
		() => undefined,
		() => undefined
	);
	catalogFileLocks.set(key, tail);
	void tail.finally(() => {
		if (catalogFileLocks.get(key) === tail) catalogFileLocks.delete(key);
	});
	return next;
}

export function getLastCatalogRepair(outDir: string): { at: number; result: CatalogRepairResult } | null {
	return lastRepairByOut.get(resolve(outDir)) ?? null;
}

export function clearCatalogRepairCaches(outDir?: string): void {
	if (outDir) {
		const key = resolve(outDir);
		lastRepairByOut.delete(key);
	} else {
		lastRepairByOut.clear();
		assignmentCacheByOrigin.clear();
	}
}

function collectReferencedCompItemIds(outDir: string): Set<string> {
	const ids = new Set<string>();
	const statePath = join(outDir, 'state-v2.json');
	if (!existsSync(statePath)) return ids;
	try {
		const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as {
			comps?: Array<{
				clipIds?: unknown[];
				items?: Array<{ id?: unknown }>;
			}>;
		};
		for (const comp of Array.isArray(parsed?.comps) ? parsed.comps : []) {
			for (const id of Array.isArray(comp?.clipIds) ? comp.clipIds : []) {
				if (typeof id === 'string' && id) ids.add(id);
			}
			for (const item of Array.isArray(comp?.items) ? comp.items : []) {
				if (typeof item?.id === 'string' && item.id) ids.add(item.id);
			}
		}
	} catch {
		// Ignore unreadable state file during non-blocking health probe.
	}
	return ids;
}

function readJsonFileSyncSafe<T>(filePath: string): T | null {
	if (!existsSync(filePath)) return null;
	try {
		return JSON.parse(readFileSync(filePath, 'utf8')) as T;
	} catch {
		return null;
	}
}

async function readJsonFileSafe<T>(filePath: string): Promise<T | null> {
	try {
		return JSON.parse(await readFile(filePath, 'utf8')) as T;
	} catch {
		return null;
	}
}

const catalogHealthCache = new Map<string, { sig: string; snapshot: CatalogHealthSnapshot }>();

function fileStatSig(filePath: string): string {
	try {
		const st = statSync(filePath);
		return `${st.size}:${st.mtimeMs}`;
	} catch {
		return 'missing';
	}
}

export function inspectCatalogHealth(
	outDir: string,
	options: { checkDiskExistence?: boolean } = {}
): CatalogHealthSnapshot {
	const checkDiskExistence = options.checkDiskExistence !== false;
	const root = resolve(outDir);
	const catalogPath = join(root, 'catalog-v2.json');
	const indexPath = join(root, 'showrunner-cache', 'library-index.json');
	const statePath = join(root, 'state-v2.json');
	const cacheKey = `${root}::${checkDiskExistence ? 'disk' : 'fast'}`;
	const sig = `${fileStatSig(catalogPath)}|${fileStatSig(indexPath)}|${fileStatSig(statePath)}`;
	const cached = catalogHealthCache.get(cacheKey);
	if (cached && cached.sig === sig && !checkDiskExistence) {
		return cached.snapshot;
	}
	const catalogExists = existsSync(catalogPath);
	const catalog = readJsonFileSyncSafe<{ items?: Array<Record<string, unknown>> }>(catalogPath);
	const index = readJsonFileSyncSafe<{ items?: Array<Record<string, unknown>> }>(indexPath);
	const catalogItems = Array.isArray(catalog?.items) ? catalog.items : [];
	const indexItems = Array.isArray(index?.items) ? index.items : [];
	const referencedIds = collectReferencedCompItemIds(root);

	let legacyContentDids = 0;
	let legacyMediaDids = 0;
	let legacyCreatorDids = 0;
	let missingCreatorDids = 0;
	let activeCompMissingOnDisk = 0;
	let activeCompCloudBackedMissing = 0;
	let activeCompLegacyDids = 0;

	for (const item of catalogItems) {
		if (!item || typeof item !== 'object') continue;
		const id = typeof item.id === 'string' ? item.id : '';
		const kind = typeof item.kind === 'string' ? item.kind : 'clip';
		const contentDid = typeof item.contentDid === 'string' ? item.contentDid.trim() : '';
		const mediaDid = typeof item.mediaDid === 'string' ? item.mediaDid.trim() : '';
		const creatorDid = typeof item.creatorDid === 'string' ? item.creatorDid.trim() : '';
		const itemPath = typeof item.path === 'string' ? item.path : '';

		const hasLegacyContent = isLegacyProdDid(contentDid);
		const hasLegacyMedia = isLegacyProdDid(mediaDid);
		if (hasLegacyContent) legacyContentDids += 1;
		if (hasLegacyMedia) legacyMediaDids += 1;
		if (isLegacyProdDid(creatorDid)) legacyCreatorDids += 1;
		if (kind !== 'bumper' && contentDid.startsWith('did:') && !creatorDid) {
			missingCreatorDids += 1;
		}

		if (id && referencedIds.has(id)) {
			if (hasLegacyContent || hasLegacyMedia) {
				activeCompLegacyDids += 1;
			}
			if (checkDiskExistence && itemPath && !existsSync(itemPath)) {
				activeCompMissingOnDisk += 1;
				if (contentDid.startsWith('did:') || mediaDid.startsWith('did:')) {
					activeCompCloudBackedMissing += 1;
				}
			}
		}
	}

	let legacyIndexContentDids = 0;
	let legacyIndexMediaDids = 0;
	for (const entry of indexItems) {
		if (!entry || typeof entry !== 'object') continue;
		if (isLegacyProdDid(entry.contentDid)) legacyIndexContentDids += 1;
		if (isLegacyProdDid(entry.mediaDid)) legacyIndexMediaDids += 1;
	}

	const totalLegacyDids =
		legacyContentDids +
		legacyMediaDids +
		legacyCreatorDids +
		legacyIndexContentDids +
		legacyIndexMediaDids;

	const snapshot: CatalogHealthSnapshot = {
		catalogExists,
		catalogTotal: catalogItems.length,
		legacyContentDids,
		legacyMediaDids,
		legacyCreatorDids,
		missingCreatorDids,
		libraryIndexTotal: indexItems.length,
		legacyIndexContentDids,
		legacyIndexMediaDids,
		activeCompMissingOnDisk,
		activeCompCloudBackedMissing,
		activeCompLegacyDids,
		totalLegacyDids,
		needsRepair: totalLegacyDids > 0 || missingCreatorDids > 0
	};
	catalogHealthCache.set(cacheKey, { sig, snapshot });
	return snapshot;
}

function normalizeOrigin(raw: string): string {
	return raw.trim().replace(/\/+$/u, '');
}

function mergeAssignmentRecord(
	existing: CanonicalAssignmentRecord | undefined,
	incoming: CanonicalAssignmentRecord
): CanonicalAssignmentRecord {
	if (!existing) return incoming;
	const existingApproved = existing.status === 'branded_approved';
	const incomingApproved = incoming.status === 'branded_approved';
	const nextContentDid =
		preferScidDid(existing.contentDid, incoming.contentDid, true) ?? existing.contentDid;
	const nextCreatorDid = preferScidDid(existing.creatorDid, incoming.creatorDid, true);

	let nextMediaDid = existing.brandedMediaDid;
	let nextFileHash = existing.brandedFileHash;
	let nextStatus = existing.status;

	if (incoming.brandedMediaDid) {
		const incomingCanonical = isCanonicalScidDid(incoming.brandedMediaDid);
		const existingCanonical = isCanonicalScidDid(existing.brandedMediaDid);
		const shouldReplaceMedia =
			!existing.brandedMediaDid ||
			(incomingApproved && !existingApproved) ||
			(incomingApproved === existingApproved && incomingCanonical && !existingCanonical) ||
			(incomingApproved && existingApproved && incomingCanonical && !existingCanonical);
		if (shouldReplaceMedia) {
			nextMediaDid = incoming.brandedMediaDid;
			if (incoming.brandedFileHash) nextFileHash = incoming.brandedFileHash;
			if (incoming.status) nextStatus = incoming.status;
		}
	} else if (incomingApproved && !existingApproved) {
		nextStatus = incoming.status;
	}

	return {
		contentDid: nextContentDid,
		...(nextMediaDid ? { brandedMediaDid: nextMediaDid } : {}),
		...(nextFileHash ? { brandedFileHash: nextFileHash } : {}),
		...(nextStatus ? { status: nextStatus } : {}),
		...(nextCreatorDid ? { creatorDid: nextCreatorDid } : {}),
		...(existing.creatorName || incoming.creatorName
			? { creatorName: existing.creatorName || incoming.creatorName }
			: {})
	};
}

export function getCachedAssignmentForDid(
	origin: string,
	contentDid: string | null | undefined
): CanonicalAssignmentRecord | null {
	if (!contentDid) return null;
	const cached = assignmentCacheByOrigin.get(normalizeOrigin(origin));
	if (!cached || Date.now() - cached.fetchedAt > ASSIGNMENT_CACHE_TTL_MS) return null;
	const key = didEquivalenceKey(contentDid);
	if (!key) return null;
	return cached.byContentKey.get(key) ?? null;
}

async function fetchAssignmentsIndex(opts: {
	origin: string;
	authHeaders: Record<string, string>;
	session?: StoredDesktopShowrunnerSession | null;
	fetchFn: typeof fetch;
	forceRefresh?: boolean;
}): Promise<CachedAssignments | null> {
	const origin = normalizeOrigin(opts.origin);
	const existing = assignmentCacheByOrigin.get(origin);
	if (!opts.forceRefresh && existing && Date.now() - existing.fetchedAt <= ASSIGNMENT_CACHE_TTL_MS) {
		return existing;
	}
	const inflight = inFlightAssignments.get(origin);
	if (inflight) return inflight;

	const run = (async (): Promise<CachedAssignments | null> => {
		const byContentKey = new Map<string, CanonicalAssignmentRecord>();
		let activeSession = opts.session ?? null;
		let headers = { ...opts.authHeaders };
		let complete = false;
		let anyOk = false;
		let sawUnauthorized = false;

		for (let page = 0; page < MAX_ASSIGNMENT_PAGES; page += 1) {
			try {
				const res = await opts.fetchFn(
					`${origin}/api/showrunner/assignments?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
					{
						headers,
						redirect: 'error',
						cache: 'no-store',
						signal: AbortSignal.timeout(15_000)
					}
				);
				if (activeSession) {
					const rotated = absorbDesktopSetCookieRotation(res, activeSession);
					if (rotated !== activeSession) {
						activeSession = rotated;
						headers = buildDesktopAuthHeaders(activeSession);
					}
				}
				if (res.status === 401) {
					sawUnauthorized = true;
					break;
				}
				if (!res.ok) break;
				anyOk = true;
				const payload = (await res.json().catch(() => null)) as {
					data?: unknown[];
					assignments?: unknown[];
					items?: unknown[];
				} | null;
				const rows = Array.isArray(payload?.data)
					? payload.data
					: Array.isArray(payload?.assignments)
						? payload.assignments
						: Array.isArray(payload?.items)
							? payload.items
							: [];
				for (const raw of rows) {
					if (!raw || typeof raw !== 'object') continue;
					const row = raw as Record<string, unknown>;
					const contentDid =
						typeof row.contentDid === 'string' && row.contentDid.startsWith('did:')
							? row.contentDid.trim()
							: typeof row.did === 'string' && row.did.startsWith('did:')
								? row.did.trim()
								: '';
					if (!contentDid) continue;
					const key = didEquivalenceKey(contentDid);
					if (!key) continue;
					const brandedMediaDid =
						typeof row.brandedMediaDid === 'string' && row.brandedMediaDid.startsWith('did:')
							? row.brandedMediaDid.trim()
							: typeof row.mediaDid === 'string' && row.mediaDid.startsWith('did:')
								? row.mediaDid.trim()
								: undefined;
					const creatorObj =
						row.creator && typeof row.creator === 'object'
							? (row.creator as Record<string, unknown>)
							: null;
					const creatorDid =
						typeof row.creatorDid === 'string' && row.creatorDid.startsWith('did:')
							? row.creatorDid.trim()
							: typeof creatorObj?.did === 'string' && creatorObj.did.startsWith('did:')
								? creatorObj.did.trim()
								: undefined;
					const creatorName =
						typeof row.creatorName === 'string' && row.creatorName.trim()
							? row.creatorName.trim()
							: typeof creatorObj?.name === 'string' && creatorObj.name.trim()
								? creatorObj.name.trim()
								: undefined;
					const record: CanonicalAssignmentRecord = {
						contentDid,
						...(brandedMediaDid ? { brandedMediaDid } : {}),
						...(typeof row.brandedFileHash === 'string' && row.brandedFileHash.trim()
							? { brandedFileHash: row.brandedFileHash.trim() }
							: {}),
						...(typeof row.status === 'string' && row.status.trim()
							? { status: row.status.trim() }
							: {}),
						...(creatorDid ? { creatorDid } : {}),
						...(creatorName ? { creatorName } : {})
					};
					byContentKey.set(key, mergeAssignmentRecord(byContentKey.get(key), record));
				}
				if (rows.length < PAGE_SIZE) {
					complete = true;
					break;
				}
			} catch {
				break;
			}
		}

		if (!anyOk) {
			if (sawUnauthorized) {
				return { origin, fetchedAt: Date.now(), complete: false, byContentKey, unauthorized: true };
			}
			return null;
		}
		const snapshot: CachedAssignments = {
			origin,
			fetchedAt: Date.now(),
			complete,
			byContentKey
		};
		assignmentCacheByOrigin.set(origin, snapshot);
		return snapshot;
	})();

	inFlightAssignments.set(origin, run);
	try {
		return await run;
	} finally {
		if (inFlightAssignments.get(origin) === run) {
			inFlightAssignments.delete(origin);
		}
	}
}

async function queryPublicBrandedForDid(opts: {
	origin: string;
	contentDid: string;
	title?: string;
	fetchFn: typeof fetch;
}): Promise<{ contentDid?: string; mediaDid?: string; creatorDid?: string } | null> {
	const title = typeof opts.title === 'string' ? opts.title.trim() : '';
	if (!title || !opts.contentDid) return null;
	const q = title.slice(0, 120);
	try {
		const res = await opts.fetchFn(
			`${normalizeOrigin(opts.origin)}/api/public/branded?q=${encodeURIComponent(q)}&limit=20`,
			{
				redirect: 'error',
				cache: 'no-store',
				signal: AbortSignal.timeout(10_000)
			}
		);
		if (!res.ok) return null;
		const payload = (await res.json().catch(() => null)) as {
			items?: unknown[];
			data?: unknown[];
		} | null;
		const rows = Array.isArray(payload?.items)
			? payload.items
			: Array.isArray(payload?.data)
				? payload.data
				: [];
		for (const raw of rows) {
			if (!raw || typeof raw !== 'object') continue;
			const row = raw as Record<string, unknown>;
			const rowDid = typeof row.contentDid === 'string' ? row.contentDid.trim() : '';
			if (!rowDid || !areWebvhDidsEquivalent(rowDid, opts.contentDid)) continue;
			const mediaDid =
				typeof row.brandedMediaDid === 'string' && row.brandedMediaDid.startsWith('did:')
					? row.brandedMediaDid.trim()
					: typeof row.mediaDid === 'string' && row.mediaDid.startsWith('did:')
						? row.mediaDid.trim()
						: undefined;
			const creatorDid =
				typeof row.creatorDid === 'string' && row.creatorDid.startsWith('did:')
					? row.creatorDid.trim()
					: undefined;
			return {
				contentDid: rowDid,
				...(mediaDid ? { mediaDid } : {}),
				...(creatorDid ? { creatorDid } : {})
			};
		}
	} catch {
		// Best-effort public gallery lookup.
	}
	return null;
}

export async function lookupCanonicalDidForItem(opts: {
	origin: string;
	authHeaders?: Record<string, string>;
	session?: StoredDesktopShowrunnerSession | null;
	contentDid?: string;
	title?: string;
	fetchFn?: typeof fetch;
	forceRefreshAssignments?: boolean;
}): Promise<{ contentDid?: string; mediaDid?: string; creatorDid?: string; status?: string } | null> {
	const contentDid = typeof opts.contentDid === 'string' ? opts.contentDid.trim() : '';
	if (!contentDid) return null;
	const fetchFn = opts.fetchFn ?? fetch;
	const origin = normalizeOrigin(opts.origin);
	const key = didEquivalenceKey(contentDid);
	const hasAuth = Boolean(opts.session || (opts.authHeaders && Object.keys(opts.authHeaders).length > 0));

	if (hasAuth && key) {
		const assignments = await fetchAssignmentsIndex({
			origin,
			authHeaders: opts.authHeaders ?? (opts.session ? buildDesktopAuthHeaders(opts.session) : {}),
			session: opts.session ?? null,
			fetchFn,
			forceRefresh: opts.forceRefreshAssignments
		});
		const match = assignments?.byContentKey.get(key);
		if (match) {
			return {
				contentDid: match.contentDid,
				...(match.brandedMediaDid ? { mediaDid: match.brandedMediaDid } : {}),
				...(match.creatorDid ? { creatorDid: match.creatorDid } : {}),
				...(match.status ? { status: match.status } : {})
			};
		}
	}

	if (opts.title) {
		const publicMatch = await queryPublicBrandedForDid({
			origin,
			contentDid,
			title: opts.title,
			fetchFn
		});
		if (publicMatch) return publicMatch;
	}

	return null;
}

export async function repairCanonicalDids(opts: {
	outDir: string;
	fetchFn?: typeof fetch;
	force?: boolean;
	minIntervalMs?: number;
	maxPublicQueries?: number;
	targetContentDids?: readonly string[];
	localOnly?: boolean;
	sessionPath?: string;
}): Promise<CatalogRepairResult> {
	const root = resolve(opts.outDir);
	const hasTargets = Array.isArray(opts.targetContentDids) && opts.targetContentDids.length > 0;
	const minIntervalMs = opts.minIntervalMs ?? DEFAULT_MIN_INTERVAL_MS;

	if (!opts.force && !hasTargets) {
		const prev = lastRepairByOut.get(root);
		if (prev && Date.now() - prev.at < minIntervalMs) {
			const snap = inspectCatalogHealth(root, { checkDiskExistence: false });
			// Bypass cooldown if newly synced clips introduced fresh legacy DIDs since last repair.
			if (snap.totalLegacyDids <= prev.result.after.totalLegacyDids) {
				return {
					...prev.result,
					catalogUpgraded: 0,
					contentDidsUpgraded: 0,
					mediaDidsUpgraded: 0,
					creatorDidsUpgraded: 0,
					creatorDidsBackfilled: 0,
					libraryIndexUpgraded: 0,
					libraryIndexDeduplicated: 0,
					skippedReason: 'cooldown',
					before: snap,
					after: snap,
					checkedAt: new Date().toISOString()
				};
			}
		}
	}

	const existingFlight = inFlightRepairs.get(root);
	if (existingFlight && !opts.force && !hasTargets) {
		return existingFlight;
	}

	const run = (async (): Promise<CatalogRepairResult> => {
		const fetchFn = opts.fetchFn ?? fetch;
		const catalogPath = join(root, 'catalog-v2.json');
		const indexPath = join(root, 'showrunner-cache', 'library-index.json');
		const before = inspectCatalogHealth(root);
		const checkedAt = new Date().toISOString();

		const canonicalByKey = new Map<string, string>();
		const mediaByContentKey = new Map<string, CanonicalAssignmentRecord>();
		const creatorDidByContentKey = new Map<string, string>();
		const conflictingCreators = new Set<string>();
		const canonicalBrandedByTitleArtist = new Map<
			string,
			{ contentDid: string; mediaDid?: string; creatorDid?: string } | 'ambiguous'
		>();

		const normalizeTitleArtistKey = (title: unknown, artist: unknown): string => {
			const t = String(title ?? '')
				.toLowerCase()
				.replace(/\(\s*branded\s*\)/giu, '')
				.replace(/[^a-z0-9]+/gu, '');
			const a = String(artist ?? '')
				.toLowerCase()
				.replace(/[^a-z0-9]+/gu, '');
			return t.length >= 4 && a.length >= 2 ? `${t}::${a}` : '';
		};

		const canonicalProdDidOf = (
			did: unknown,
			entityType: 'content' | 'media' | 'creator'
		): string | undefined => {
			if (typeof did !== 'string') return undefined;
			const trimmed = did.trim();
			if (!trimmed) return undefined;
			const parsed = parseOcmeWebvhDid(trimmed);
			if (
				!parsed ||
				!parsed.isScidFirst ||
				parsed.domain !== CANONICAL_PROD_DID_DOMAIN ||
				parsed.entityType !== entityType
			) {
				return undefined;
			}
			return trimmed;
		};

		const recordCanonicalBrandedFallback = (row: Record<string, unknown>) => {
			const cd = canonicalProdDidOf(row.contentDid, 'content');
			if (!cd) return;
			const key = normalizeTitleArtistKey(row.title, row.creatorName ?? row.artist);
			if (!key) return;
			const md = canonicalProdDidOf(row.mediaDid, 'media');
			const crd = canonicalProdDidOf(row.creatorDid, 'creator');
			const existing = canonicalBrandedByTitleArtist.get(key);
			if (!existing) {
				canonicalBrandedByTitleArtist.set(key, {
					contentDid: cd,
					...(md ? { mediaDid: md } : {}),
					...(crd ? { creatorDid: crd } : {})
				});
			} else if (existing !== 'ambiguous' && !areWebvhDidsEquivalent(existing.contentDid, cd)) {
				canonicalBrandedByTitleArtist.set(key, 'ambiguous');
			} else if (existing !== 'ambiguous') {
				if (!existing.mediaDid && md) existing.mediaDid = md;
				if (crd) {
					if (!existing.creatorDid) existing.creatorDid = crd;
					else if (!areWebvhDidsEquivalent(existing.creatorDid, crd)) {
						existing.creatorDid = undefined;
						const cKey = didEquivalenceKey(cd);
						if (cKey) {
							conflictingCreators.add(cKey);
							creatorDidByContentKey.delete(cKey);
						}
					}
				}
			}
		};

		const recordCanonicalDid = (did: unknown) => {
			if (typeof did !== 'string' || !did.trim()) return;
			const trimmed = did.trim();
			const key = didEquivalenceKey(trimmed);
			if (!key) return;
			const next = preferScidDid(canonicalByKey.get(key), trimmed, true);
			if (next) canonicalByKey.set(key, next);
		};

		const recordContentCreator = (contentDid: unknown, creatorDid: unknown) => {
			if (typeof contentDid !== 'string' || typeof creatorDid !== 'string') return;
			// A display credit is not an identity binding. Conflicting claims stay
			// unresolved even if one of the sources is fetched again later.
			const content = parseOcmeWebvhDid(contentDid);
			const creator = parseOcmeWebvhDid(creatorDid);
			if (content?.entityType !== 'content' || creator?.entityType !== 'creator') return;
			if (
				content.domain !== creator.domain &&
				!(isProductionDidDomain(content.domain) && isProductionDidDomain(creator.domain))
			) return;
			const cKey = didEquivalenceKey(contentDid);
			if (!cKey || conflictingCreators.has(cKey)) return;
			const previous = creatorDidByContentKey.get(cKey);
			if (previous && !areWebvhDidsEquivalent(previous, creatorDid)) {
				creatorDidByContentKey.delete(cKey);
				conflictingCreators.add(cKey);
				return;
			}
			recordCanonicalDid(contentDid);
			recordCanonicalDid(creatorDid);
			const next = preferScidDid(creatorDidByContentKey.get(cKey), creatorDid.trim(), true);
			if (next) creatorDidByContentKey.set(cKey, next);
		};

		// Phase A: harvest local canonical DIDs and creator mappings.
		const initialCatalog = await readJsonFileSafe<{
			items?: Array<Record<string, unknown>>;
		}>(catalogPath);
		const initialIndex = await readJsonFileSafe<{
			origin?: string;
			items?: Array<Record<string, unknown>>;
		}>(indexPath);

		const harvestRow = (row: Record<string, unknown>) => {
			recordCanonicalDid(row.contentDid);
			recordCanonicalDid(row.mediaDid);
			recordCanonicalDid(row.creatorDid);
			recordContentCreator(row.contentDid, row.creatorDid);
		};

		for (const item of Array.isArray(initialCatalog?.items) ? initialCatalog.items : []) {
			if (item && typeof item === 'object') harvestRow(item);
		}
		for (const entry of Array.isArray(initialIndex?.items) ? initialIndex.items : []) {
			if (entry && typeof entry === 'object') {
				harvestRow(entry);
				recordCanonicalBrandedFallback(entry);
			}
		}

		// Phase B: remote read-only Showrunner lookups (never throws; never writes upstream).
		let sessionRefreshed = false;
		let needsReconnect = false;
		let remoteChecked = false;
		const referencedIds = collectReferencedCompItemIds(root);
		const targetKeys = new Set(
			(opts.targetContentDids ?? []).map((d) => didEquivalenceKey(d)).filter(Boolean)
		);

		const stored = opts.localOnly ? null : readStoredDesktopSession(opts.sessionPath);
		const envOrigin = !opts.localOnly && hasTargets ? process.env.SHOWRUNNER_BASE_URL?.trim() : '';
		let activeOrigin = stored?.showrunnerBaseUrl?.trim() || envOrigin || '';
		let activeSession: StoredDesktopShowrunnerSession | null = null;

		if (stored?.showrunnerBaseUrl && !opts.localOnly) {
			const beforeToken = stored.accessToken;
			const ensured = await ensureFreshDesktopSession({
				session: stored,
				sessionPath: opts.sessionPath,
				fetchFn
			}).catch(() => null);
			if (ensured && ensured.ok) {
				activeSession = ensured.session;
				activeOrigin = ensured.session.showrunnerBaseUrl?.trim() || activeOrigin;
				if (ensured.session.accessToken !== beforeToken) {
					sessionRefreshed = true;
				}
			} else {
				needsReconnect = true;
			}
		}

		if (activeOrigin && activeSession && !opts.localOnly) {
			const origin = normalizeOrigin(activeOrigin);
			const assignments = await fetchAssignmentsIndex({
				origin,
				authHeaders: buildDesktopAuthHeaders(activeSession),
				session: activeSession,
				fetchFn,
				forceRefresh: opts.force
			});
			if (assignments?.unauthorized) {
				needsReconnect = true;
			} else if (assignments) {
				remoteChecked = true;
				for (const [key, rec] of assignments.byContentKey.entries()) {
					recordCanonicalDid(rec.contentDid);
					if (rec.brandedMediaDid) recordCanonicalDid(rec.brandedMediaDid);
					if (rec.creatorDid) {
						recordCanonicalDid(rec.creatorDid);
						recordContentCreator(rec.contentDid, rec.creatorDid);
					}
					mediaByContentKey.set(key, mergeAssignmentRecord(mediaByContentKey.get(key), rec));
				}
			}

			// Refresh session pointer if assignments rotated cookies.
			activeSession = readStoredDesktopSession(opts.sessionPath) ?? activeSession;

			// Harvest SCID-first contentDid + creatorDid from /api/showrunner/content/list.
			let headers = buildDesktopAuthHeaders(activeSession);
			for (let page = 0; page < MAX_CONTENT_LIST_PAGES; page += 1) {
				try {
					const res = await fetchFn(
						`${origin}/api/showrunner/content/list?limit=${PAGE_SIZE}&offset=${page * PAGE_SIZE}`,
						{
							headers,
							redirect: 'error',
							cache: 'no-store',
							signal: AbortSignal.timeout(15_000)
						}
					);
					const rotated = absorbDesktopSetCookieRotation(res, activeSession);
					if (rotated !== activeSession) {
						activeSession = rotated;
						headers = buildDesktopAuthHeaders(activeSession);
					}
					if (!res.ok) break;
					remoteChecked = true;
					const payload = (await res.json().catch(() => null)) as {
						data?: unknown[];
						items?: unknown[];
					} | null;
					const rows = Array.isArray(payload?.data)
						? payload.data
						: Array.isArray(payload?.items)
							? payload.items
							: [];
					for (const raw of rows) {
						if (!raw || typeof raw !== 'object') continue;
						const row = raw as Record<string, unknown>;
						const did =
							typeof row.contentDid === 'string' && row.contentDid.startsWith('did:')
								? row.contentDid.trim()
								: typeof row.did === 'string' && row.did.startsWith('did:')
									? row.did.trim()
									: '';
						if (did) recordCanonicalDid(did);
						if (typeof row.creatorDid === 'string' && row.creatorDid.startsWith('did:')) {
							recordCanonicalDid(row.creatorDid);
							if (did) recordContentCreator(did, row.creatorDid);
						}
					}
					if (rows.length < PAGE_SIZE) break;
				} catch {
					break;
				}
			}
		}

		// Public branded gallery fallback for remaining legacy catalog content DIDs
		// (prioritizing explicit targets and active compilation items first).
		const maxPublicQueries = opts.maxPublicQueries ?? 40;
		if (activeOrigin && !opts.localOnly && maxPublicQueries > 0) {
			const origin = normalizeOrigin(activeOrigin);
			const candidates: Array<{ contentDid: string; title: string; priority: number }> = [];
			const seenKeys = new Set<string>();
			for (const item of Array.isArray(initialCatalog?.items) ? initialCatalog.items : []) {
				if (!item || typeof item !== 'object') continue;
				const contentDid = typeof item.contentDid === 'string' ? item.contentDid.trim() : '';
				if (!isLegacyProdDid(contentDid)) continue;
				const key = didEquivalenceKey(contentDid);
				if (!key || seenKeys.has(key)) continue;
				const known = canonicalByKey.get(key);
				if (known && isCanonicalScidDid(known)) continue;
				const title =
					typeof item.title === 'string' && item.title.trim()
						? item.title.trim()
						: typeof item.name === 'string' && item.name.trim()
							? item.name.trim()
							: '';
				if (!title) continue;
				seenKeys.add(key);
				const id = typeof item.id === 'string' ? item.id : '';
				const priority = targetKeys.has(key) ? 0 : id && referencedIds.has(id) ? 1 : 2;
				candidates.push({ contentDid, title, priority });
			}
			candidates.sort((a, b) => a.priority - b.priority);
			let queried = 0;
			for (const cand of candidates) {
				if (queried >= maxPublicQueries) break;
				// If unauthenticated (envOrigin fallback), only probe explicitly targeted or active-comp items.
				if (!activeSession && cand.priority > 1) break;
				queried += 1;
				const match = await queryPublicBrandedForDid({
					origin,
					contentDid: cand.contentDid,
					title: cand.title,
					fetchFn
				});
				remoteChecked = true;
				if (match?.contentDid) {
					recordCanonicalDid(match.contentDid);
					if (match.mediaDid) {
						const key = didEquivalenceKey(match.contentDid);
						if (key) {
							mediaByContentKey.set(
								key,
								mergeAssignmentRecord(mediaByContentKey.get(key), {
									contentDid: match.contentDid,
									brandedMediaDid: match.mediaDid,
									...(match.creatorDid ? { creatorDid: match.creatorDid } : {})
								})
							);
						}
					}
					if (match.creatorDid) {
						recordContentCreator(match.contentDid, match.creatorDid);
					}
				}
			}
		}

		const resolveBestMediaDid = (
			contentDid: string,
			currentMediaDid: string
		): string | undefined => {
			const curr = currentMediaDid.trim();
			const currKey = curr ? didEquivalenceKey(curr) : '';
			const exactCanonical = currKey ? canonicalByKey.get(currKey) : undefined;
			let next = preferScidDid(curr, exactCanonical, true) ?? (curr || undefined);

			const cKey = contentDid ? didEquivalenceKey(contentDid) : '';
			const assigned = cKey ? mediaByContentKey.get(cKey) : undefined;
			if (assigned?.brandedMediaDid) {
				const assignedCanonical =
					preferScidDid(
						assigned.brandedMediaDid,
						canonicalByKey.get(didEquivalenceKey(assigned.brandedMediaDid)),
						true
					) ?? assigned.brandedMediaDid;
				// If our mediaDid is missing or legacy (e.g. prod.ocmeregistry.com), accept an
				// approved assignment's SCID-first brandedMediaDid even if its entityId changed.
				if (!next || isLegacyProdDid(next)) {
					if (isCanonicalScidDid(assignedCanonical) || !next) {
						next = assignedCanonical;
					}
				} else if (
					assigned.status === 'branded_approved' &&
					isCanonicalScidDid(assignedCanonical) &&
					!isCanonicalScidDid(next)
				) {
					next = assignedCanonical;
				}
			}
			return next;
		};

		// Apply & persist atomically against fresh on-disk state inside the file lock.
		let catalogUpgraded = 0;
		let contentDidsUpgraded = 0;
		let mediaDidsUpgraded = 0;
		let creatorDidsUpgraded = 0;
		let creatorDidsBackfilled = 0;
		let libraryIndexUpgraded = 0;
		let libraryIndexDeduplicated = 0;

		await withCatalogFileLock(root, async () => {
			const freshCatalog = await readJsonFileSafe<{
				items?: Array<Record<string, unknown>>;
				[key: string]: unknown;
			}>(catalogPath);
			const freshIndex = await readJsonFileSafe<{
				origin?: string;
				items?: Array<Record<string, unknown>>;
				[key: string]: unknown;
			}>(indexPath);
			// Recheck ownership and fallback index after remote lookups while holding the catalog lock.
			canonicalBrandedByTitleArtist.clear();
			for (const source of [freshCatalog, freshIndex]) {
				if (!Array.isArray(source?.items)) continue;
				for (const row of source.items) {
					if (row && typeof row === 'object') harvestRow(row);
				}
			}
			if (Array.isArray(freshIndex?.items)) {
				for (const row of freshIndex.items) {
					if (row && typeof row === 'object') recordCanonicalBrandedFallback(row);
				}
			}
			if (freshCatalog && Array.isArray(freshCatalog.items)) {
				let catalogDirty = false;
				for (const item of freshCatalog.items) {
					if (!item || typeof item !== 'object') continue;
					let itemChanged = false;
					const kind = typeof item.kind === 'string' ? item.kind : 'clip';
					const contentDid = typeof item.contentDid === 'string' ? item.contentDid.trim() : '';
					if (contentDid) {
						const cKey = didEquivalenceKey(contentDid);
						let bestContent = preferScidDid(contentDid, canonicalByKey.get(cKey), true);
						if ((!bestContent || bestContent === contentDid) && isLegacyProdDid(contentDid)) {
							// Fallback for legacy unbranded upload CIDs superseded by an unambiguous
							// canonical SCID branded entry for the exact same (title, artist).
							const taKey = normalizeTitleArtistKey(item.title, item.creatorName ?? item.artist);
							const fallback = taKey ? canonicalBrandedByTitleArtist.get(taKey) : undefined;
							if (fallback && fallback !== 'ambiguous') {
								bestContent = fallback.contentDid;
								if (fallback.mediaDid && (!item.mediaDid || isLegacyProdDid(item.mediaDid))) {
									item.mediaDid = fallback.mediaDid;
									mediaDidsUpgraded += 1;
									itemChanged = true;
								}
								const targetContentKey = didEquivalenceKey(fallback.contentDid);
								if (
									kind !== 'bumper' &&
									fallback.creatorDid &&
									(!targetContentKey || !conflictingCreators.has(targetContentKey))
								) {
									const existingCreator =
										typeof item.creatorDid === 'string' ? item.creatorDid.trim() : '';
									if (!existingCreator) {
										item.creatorDid = fallback.creatorDid;
										creatorDidsBackfilled += 1;
										itemChanged = true;
									} else if (
										isLegacyProdDid(existingCreator) &&
										areWebvhDidsEquivalent(existingCreator, fallback.creatorDid)
									) {
										item.creatorDid = fallback.creatorDid;
										creatorDidsUpgraded += 1;
										itemChanged = true;
									}
								}
							}
						}
						if (bestContent && bestContent !== contentDid) {
							item.contentDid = bestContent;
							contentDidsUpgraded += 1;
							itemChanged = true;
						}
					}
					const effectiveContentDid =
						typeof item.contentDid === 'string' ? item.contentDid.trim() : '';
					const mediaDid = typeof item.mediaDid === 'string' ? item.mediaDid.trim() : '';
					const bestMedia = resolveBestMediaDid(effectiveContentDid, mediaDid);
					if (bestMedia && bestMedia !== mediaDid) {
						item.mediaDid = bestMedia;
						mediaDidsUpgraded += 1;
						itemChanged = true;
					}

					const creatorDid = typeof item.creatorDid === 'string' ? item.creatorDid.trim() : '';
					if (creatorDid) {
						const crKey = didEquivalenceKey(creatorDid);
						const bestCreator = preferScidDid(creatorDid, canonicalByKey.get(crKey), true);
						if (bestCreator && bestCreator !== creatorDid) {
							item.creatorDid = bestCreator;
							creatorDidsUpgraded += 1;
							itemChanged = true;
						}
					} else if (kind !== 'bumper' && effectiveContentDid.startsWith('did:')) {
						const candidate = creatorDidByContentKey.get(didEquivalenceKey(effectiveContentDid));
						if (candidate) {
							const canonical = preferScidDid(
								candidate,
								canonicalByKey.get(didEquivalenceKey(candidate)),
								true
							);
							if (canonical) {
								item.creatorDid = canonical;
								creatorDidsBackfilled += 1;
								itemChanged = true;
							}
						}
					}

					if (itemChanged) {
						catalogUpgraded += 1;
						catalogDirty = true;
					}
				}
				if (catalogDirty) {
					await writeJsonAtomic(catalogPath, freshCatalog);
				}
			}

			if (freshIndex && Array.isArray(freshIndex.items)) {
				let indexDirty = false;
				const originallyCanonical = new WeakSet<Record<string, unknown>>();
				for (const entry of freshIndex.items) {
					if (!entry || typeof entry !== 'object') continue;
					if (isCanonicalScidDid(entry.contentDid)) originallyCanonical.add(entry);
					let entryChanged = false;
					const contentDid = typeof entry.contentDid === 'string' ? entry.contentDid.trim() : '';
					if (contentDid) {
						const cKey = didEquivalenceKey(contentDid);
						const bestContent = preferScidDid(contentDid, canonicalByKey.get(cKey), true);
						if (bestContent && bestContent !== contentDid) {
							entry.contentDid = bestContent;
							entryChanged = true;
						}
					}
					const effectiveContentDid =
						typeof entry.contentDid === 'string' ? entry.contentDid.trim() : '';
					const mediaDid = typeof entry.mediaDid === 'string' ? entry.mediaDid.trim() : '';
					const bestMedia = resolveBestMediaDid(effectiveContentDid, mediaDid);
					if (bestMedia && bestMedia !== mediaDid) {
						entry.mediaDid = bestMedia;
						entryChanged = true;
					}
					const creatorDid = typeof entry.creatorDid === 'string' ? entry.creatorDid.trim() : '';
					if (creatorDid) {
						const bestCreator = preferScidDid(
							creatorDid,
							canonicalByKey.get(didEquivalenceKey(creatorDid)),
							true
						);
						if (bestCreator && bestCreator !== creatorDid) {
							entry.creatorDid = bestCreator;
							entryChanged = true;
						}
					} else if (effectiveContentDid.startsWith('did:')) {
						const candidate = creatorDidByContentKey.get(didEquivalenceKey(effectiveContentDid));
						if (candidate) {
							entry.creatorDid = candidate;
							entryChanged = true;
						}
					}
					if (entryChanged) {
						libraryIndexUpgraded += 1;
						indexDirty = true;
					}
				}

				// Deduplicate legacy index entries superseded by a SCID-first entry with the
				// same content equivalence key and same mediaDid presence.
				const hasCanonicalKey = new Set<string>();
				for (const entry of freshIndex.items) {
					if (!entry || typeof entry !== 'object') continue;
					if (!isCanonicalScidDid(entry.contentDid)) continue;
					const cKey = didEquivalenceKey(String(entry.contentDid));
					const hasMedia = typeof entry.mediaDid === 'string' && entry.mediaDid.trim().length > 0;
					const isPublished = 'publishedAt' in entry && Boolean(entry.publishedAt);
					hasCanonicalKey.add(`${cKey}|${hasMedia ? 'm' : 'n'}|${isPublished ? 'p' : 'd'}`);
				}
				const exactToIdx = new Map<string, number>();
				const deduped: Array<Record<string, unknown>> = [];
				const scoreEntry = (row: Record<string, unknown>): number =>
					(originallyCanonical.has(row) ? 4 : 0) +
					(typeof row.expectedSha256 === 'string' && row.expectedSha256 ? 2 : 0) +
					(typeof row.creatorDid === 'string' && row.creatorDid ? 1 : 0);
				for (const entry of freshIndex.items) {
					if (!entry || typeof entry !== 'object') continue;
					const cKey = didEquivalenceKey(
						typeof entry.contentDid === 'string' ? entry.contentDid : ''
					);
					const hasMedia = typeof entry.mediaDid === 'string' && entry.mediaDid.trim().length > 0;
					const isPublished = 'publishedAt' in entry && Boolean(entry.publishedAt);
					// Preserve both contradictory records for review across future repair runs.
					if (conflictingCreators.has(cKey)) {
						deduped.push(entry);
						continue;
					}
					const slot = `${cKey}|${hasMedia ? 'm' : 'n'}|${isPublished ? 'p' : 'd'}`;
					if (cKey && isLegacyProdDid(entry.contentDid) && hasCanonicalKey.has(slot)) {
						libraryIndexDeduplicated += 1;
						indexDirty = true;
						continue;
					}
					if (cKey) {
						const mDid = typeof entry.mediaDid === 'string' ? entry.mediaDid.trim() : '';
						const exact = `${String(entry.contentDid ?? '').trim()}|${mDid}|${isPublished ? 'p' : 'd'}`;
						const prevIdx = exactToIdx.get(exact);
						if (prevIdx !== undefined) {
							if (scoreEntry(entry) > scoreEntry(deduped[prevIdx]!)) {
								deduped[prevIdx] = entry;
							}
							libraryIndexDeduplicated += 1;
							indexDirty = true;
							continue;
						}
						exactToIdx.set(exact, deduped.length);
					}
					deduped.push(entry);
				}

				if (indexDirty) {
					freshIndex.items = deduped;
					await writeJsonAtomic(indexPath, freshIndex);
				}
			}
		});

		const after = inspectCatalogHealth(root);
		const result: CatalogRepairResult = {
			ok: !needsReconnect,
			catalogUpgraded,
			contentDidsUpgraded,
			mediaDidsUpgraded,
			creatorDidsUpgraded,
			creatorDidsBackfilled,
			libraryIndexUpgraded,
			libraryIndexDeduplicated,
			sessionRefreshed,
			needsReconnect,
			remoteChecked,
			before,
			after,
			checkedAt
		};
		if (!opts.localOnly && !hasTargets && (remoteChecked || !stored)) {
			lastRepairByOut.set(root, { at: Date.now(), result });
		}
		return result;
	})();

	inFlightRepairs.set(root, run);
	try {
		return await run;
	} finally {
		if (inFlightRepairs.get(root) === run) {
			inFlightRepairs.delete(root);
		}
	}
}
