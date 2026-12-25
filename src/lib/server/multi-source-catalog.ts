// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified Multi-Source Showrunner + OCME Registry (ocmeco.org) Catalog Loader.
// Fans out across all enabled Showrunners AND ocmeco.org (filtered by creator
// tags like `ocme` / `aimv`) under a single proactively-refreshed Sentinel session,
// deduplicating by Content DID with Showrunner-first precedence so multi-posted
// videos inherit both their sanctioned Showrunner download route AND ocmeco tags.

import { deriveFallbackMediaDid, didEquivalenceKey } from '../did/ocme-did';
import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	clearDesktopSessionNeedsReconnect,
	ensureFreshDesktopSession,
	markDesktopSessionNeedsReconnect,
	onDesktopSessionChanged,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	resolveConfiguredSources,
	type ConfiguredContentSource,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import { ClassifiedError, SingleFlight, classifyHttpStatus, withRetry } from './resilience';
import { fetchLiveShowrunnerCommand, type LiveCommandResult } from './showrunner-live';

const SOURCE_CACHE_FRESH_TTL_MS = 20_000;
const SOURCE_CACHE_STALE_TTL_MS = 5 * 60_000;
const SOURCE_CACHE_MAX_ENTRIES = 64;

function setBoundedCache<T>(cache: Map<string, T>, key: string, value: T): void {
	if (cache.has(key)) cache.delete(key);
	cache.set(key, value);
	while (cache.size > SOURCE_CACHE_MAX_ENTRIES) {
		const oldest = cache.keys().next().value;
		if (oldest === undefined) break;
		cache.delete(oldest);
	}
}

const showrunnerSourceFlight = new SingleFlight<LiveCommandResult>();
const showrunnerSourceCache = new Map<string, { at: number; res: LiveCommandResult }>();
const ocmeSourceFlight = new SingleFlight<{
	ok: boolean;
	items: ShowrunnerContentItem[];
	totalScanned: number;
	code?: string;
	message?: string;
}>();
const ocmeSourceCache = new Map<
	string,
	{
		at: number;
		res: {
			ok: boolean;
			items: ShowrunnerContentItem[];
			totalScanned: number;
			code?: string;
			message?: string;
		};
	}
>();

export function clearMultiSourceCatalogCache(): void {
	showrunnerSourceCache.clear();
	ocmeSourceCache.clear();
}

onDesktopSessionChanged(() => {
	clearMultiSourceCatalogCache();
});

export interface SourceFetchSummary {
	sourceId: string;
	sourceType: 'showrunner' | 'ocmeco';
	sourceName: string;
	baseUrl: string;
	ok: boolean;
	itemCount: number;
	totalScanned?: number;
	tags?: string[];
	partialPagination?: boolean;
	assignmentsIncomplete?: boolean;
	code?: string;
	message?: string;
}

export interface UnifiedCatalogResult extends LiveCommandResult {
	sourcesSummary: SourceFetchSummary[];
}

interface RawOcmeMedia {
	id?: string;
	did?: string;
	mediaDid?: string;
	duration?: number;
	durationSeconds?: number;
}

interface RawOcmeContentRow {
	id?: string;
	did?: string;
	title?: string;
	description?: string | null;
	keywords?: string | string[] | null;
	tags?: string[] | null;
	status?: string | null;
	createdAt?: string | number | null;
	creatorEmail?: string | null;
	creatorName?: string | null;
	creatorDid?: string | null;
	contentType?: string | null;
	genre?: string | null;
	duration?: number | null;
	durationSeconds?: number | null;
	media?: RawOcmeMedia[] | null;
	mediaIds?: string | string[] | null;
	originApp?: string | null;
	originShowrunnerDid?: string | null;
	surfaceClass?: string | null;
	derivedFrom?: string | null;
	brandedMediaDid?: string | null;
	deactivated?: boolean | number | null;
}

const BRANDED_TITLE_SUFFIX_RE = /\(\s*branded\s*\)\s*$/iu;
const DIRECT_AIMVS_HOST_RE = /(?:^|\.)musicvideoshow\.ai$/iu;

export function isDirectMusicVideoShowSource(baseUrl?: string | null): boolean {
	if (!baseUrl) return false;
	try {
		return DIRECT_AIMVS_HOST_RE.test(new URL(baseUrl).hostname);
	} catch {
		return false;
	}
}

export function isSameSourceOrigin(a?: string | null, b?: string | null): boolean {
	if (!a || !b) return false;
	try {
		return new URL(a).origin.toLowerCase() === new URL(b).origin.toLowerCase();
	} catch {
		return a.trim().replace(/\/+$/u, '').toLowerCase() === b.trim().replace(/\/+$/u, '').toLowerCase();
	}
}

export function isAlreadyBrandedSubmission(item: {
	title?: string | null;
	surfaceClass?: string | null;
	derivedFrom?: string | null;
	brandedMediaDid?: string | null;
	assignmentStatus?: string | null;
	status?: string | null;
}): boolean {
	if (item.surfaceClass && item.surfaceClass !== 'personal_upload') return true;
	if (item.derivedFrom) return true;
	if (item.brandedMediaDid) return true;
	if (
		item.assignmentStatus === 'branded_approved' ||
		item.assignmentStatus === 'branded_pending_approval' ||
		item.assignmentStatus === 'completed' ||
		item.assignmentStatus === 'source_withdrawn' ||
		item.assignmentStatus === 'archived'
	) {
		return true;
	}
	if (item.status === 'approved' || item.status === 'published') return true;
	if (BRANDED_TITLE_SUFFIX_RE.test(item.title ?? '')) return true;
	return false;
}

export function passesSourceTagEligibility(
	item: {
		tags?: string[];
		originApp?: string | null;
		description?: string | null;
		title?: string | null;
		sourceBaseUrl?: string | null;
		sourceType?: 'showrunner' | 'ocmeco';
	},
	filterTags?: readonly string[] | null,
	options?: { primaryShowrunnerBaseUrl?: string | null }
): boolean {
	// Videos in the operator's primary connected Showrunner queue (including musicvideoshow.ai)
	// were explicitly submitted to that Showrunner and never require extra free-text tags.
	if (item.sourceType === 'showrunner') {
		if (
			(options?.primaryShowrunnerBaseUrl &&
				isSameSourceOrigin(item.sourceBaseUrl, options.primaryShowrunnerBaseUrl)) ||
			isDirectMusicVideoShowSource(item.sourceBaseUrl)
		) {
			return true;
		}
	}

	// Only apply tag filtering when a source explicitly configures non-empty tags
	// (e.g. an opt-in cross-Showrunner or ocmeco.org discovery feed).
	const effectiveFilter = Array.isArray(filterTags)
		? filterTags.map((t) => t.trim().replace(/^#+/u, '')).filter(Boolean)
		: [];
	if (effectiveFilter.length === 0) {
		return true;
	}

	const tags = item.tags?.length
		? item.tags
		: parseOcmeTags({ title: item.title, description: item.description });
	return matchesOcmeTagFilter(
		{
			tags,
			originApp: item.originApp,
			description: item.description,
			title: item.title
		},
		effectiveFilter,
		false
	);
}

export function parseOcmeTags(row: {
	keywords?: string | string[] | null;
	tags?: string[] | null;
	description?: string | null;
	title?: string | null;
}): string[] {
	const out: string[] = [];
	const seen = new Set<string>();
	const add = (raw: string) => {
		const clean = raw.trim().replace(/^#+/u, '');
		if (!clean || clean.length > 64) return;
		const key = clean.toLowerCase();
		if (seen.has(key)) return;
		seen.add(key);
		out.push(clean);
	};

	if (Array.isArray(row.keywords)) {
		for (const k of row.keywords) {
			if (typeof k === 'string') add(k);
		}
	} else if (typeof row.keywords === 'string' && row.keywords.trim()) {
		const trimmed = row.keywords.trim();
		if (trimmed.startsWith('[')) {
			try {
				const parsed = JSON.parse(trimmed);
				if (Array.isArray(parsed)) {
					for (const k of parsed) {
						if (typeof k === 'string') add(k);
					}
				}
			} catch {
				for (const part of trimmed.split(',')) add(part);
			}
		} else {
			for (const part of trimmed.split(',')) add(part);
		}
	}

	if (Array.isArray(row.tags)) {
		for (const t of row.tags) {
			if (typeof t === 'string') add(t);
		}
	}

	// Also honor explicit #hashtags in description or title (e.g. #ocme, #aimv, #aimvs)
	const prose = `${row.title ?? ''} ${row.description ?? ''}`;
	for (const match of prose.matchAll(/#([A-Za-z0-9_-]{2,40})\b/gu)) {
		add(match[1]);
	}

	return out;
}

export function matchesOcmeTagFilter(
	row: {
		tags: string[];
		originApp?: string | null;
		description?: string | null;
		title?: string | null;
	},
	filterTags: readonly string[],
	includeAllOriginUploads = false
): boolean {
	if (includeAllOriginUploads && row.originApp === 'ocmeco-org') {
		return true;
	}
	const needles = filterTags
		.map((t) => t.trim().replace(/^#+/u, '').toLowerCase())
		.filter(Boolean);
	if (needles.length === 0) return true;

	const normalizedTags = row.tags.map((t) => t.toLowerCase());
	const origin = (row.originApp ?? '').trim().toLowerCase();
	const prose = `${row.title ?? ''} ${row.description ?? ''}`.toLowerCase();

	for (const needle of needles) {
		if (
			normalizedTags.some(
				(t) =>
					t === needle ||
					t === `${needle}s` ||
					(needle === 'aimv' &&
						(t === 'aimvs' || t === 'ai music video' || t === 'ai music video show')) ||
					(needle === 'ocme' && (t === 'ocmeco' || t === 'ocme registry'))
			)
		) {
			return true;
		}
		if (needle === 'aimv' && (origin === 'musicvideoshow-ai' || origin === 'aimv' || origin === 'aimvs')) {
			return true;
		}
		if (prose.trim()) {
			const escaped = needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const wordRe =
				needle === 'aimv'
					? /\b(?:aimvs?|ai\s+music\s+video(?:\s+show)?|musicvideoshow)\b/iu
					: needle === 'ocme'
						? /\b(?:ocme|ocmeco)\b/iu
						: new RegExp(`\\b${escaped}s?\\b`, 'iu');
			if (wordRe.test(prose)) {
				return true;
			}
		}
	}
	return false;
}

function firstOcmeMediaDid(row: RawOcmeContentRow, contentDid: string): string {
	if (Array.isArray(row.media) && row.media.length > 0) {
		const m = row.media[0];
		const id = m?.did || m?.mediaDid || m?.id;
		if (typeof id === 'string' && id.trim()) return id.trim();
	}
	if (Array.isArray(row.mediaIds) && typeof row.mediaIds[0] === 'string') {
		return row.mediaIds[0];
	}
	if (typeof row.mediaIds === 'string' && row.mediaIds.trim()) {
		try {
			const parsed = JSON.parse(row.mediaIds);
			if (Array.isArray(parsed) && typeof parsed[0] === 'string') return parsed[0];
		} catch {
			return row.mediaIds.trim();
		}
	}
	return deriveFallbackMediaDid(contentDid);
}

function normalizeIsoTimestamp(value: string | number | null | undefined): string {
	if (typeof value === 'number') {
		const ms = value > 1e12 ? value : value * 1000;
		return new Date(ms).toISOString();
	}
	if (typeof value === 'string' && value.trim()) {
		const parsed = Date.parse(value);
		if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
	}
	return new Date().toISOString();
}

export async function fetchOcmeSourceItems(
	source: ConfiguredContentSource,
	session: StoredDesktopShowrunnerSession,
	options: { sessionPath?: string; fetchFn?: typeof fetch; maxPages?: number } = {}
): Promise<{
	ok: boolean;
	items: ShowrunnerContentItem[];
	totalScanned: number;
	code?: string;
	message?: string;
}> {
	const fetchFn = options.fetchFn ?? fetch;
	const maxPages = Math.max(1, Math.min(8, options.maxPages ?? 4));
	const pageSize = 100;
	const filterTags = Array.isArray(source.tags) ? source.tags.filter(Boolean) : [];
	const items: ShowrunnerContentItem[] = [];
	let totalScanned = 0;
	let currentSession = session;

	for (let page = 0; page < maxPages; page += 1) {
		const offset = page * pageSize;
		const url = `${source.baseUrl}/api/content/all?limit=${pageSize}&offset=${offset}`;
		const fetchPage = async () =>
			withRetry(
				async () => {
					const res = await fetchFn(url, {
						headers: buildDesktopAuthHeaders(currentSession, { includeCookie: true }),
						redirect: 'error',
						cache: 'no-store',
						signal: AbortSignal.timeout(15_000)
					});
					if (!res.ok) {
						const info = classifyHttpStatus(res.status, res.headers.get('retry-after'), url);
						if (info.disposition === 'transient') {
							try {
								await res.body?.cancel();
							} catch {
								// ignore
							}
							throw new ClassifiedError(info);
						}
					}
					return res;
				},
				{ maxAttempts: 3, baseDelayMs: 600, maxDelayMs: 5_000 }
			);

		let response: Response;
		try {
			response = await fetchPage();
		} catch (cause) {
			return {
				ok: page > 0,
				items,
				totalScanned,
				code: 'ocmeco_unreachable',
				message: cause instanceof Error ? cause.message : 'Unable to reach ocmeco.org'
			};
		}

		currentSession = absorbDesktopSetCookieRotation(response, currentSession, options.sessionPath);

		if (response.status === 401) {
			const refreshed = await refreshDesktopShowrunnerTokens({
				session: currentSession,
				sessionPath: options.sessionPath,
				fetchFn
			});
			if (refreshed.ok) {
				currentSession = refreshed.session;
				try {
					response = await fetchPage();
					currentSession = absorbDesktopSetCookieRotation(
						response,
						currentSession,
						options.sessionPath
					);
				} catch (cause) {
					return {
						ok: page > 0,
						items,
						totalScanned,
						code: 'ocmeco_unreachable',
						message: cause instanceof Error ? cause.message : 'Unable to reach ocmeco.org'
					};
				}
			}
		}

		if (response.status === 401 || response.status === 403) {
			return {
				ok: false,
				items: [],
				totalScanned,
				code: 'showrunner_auth_required',
				message: `ocmeco.org returned HTTP ${response.status}. Reconnect your Sentinel session or verify broadcaster role.`
			};
		}
		if (!response.ok) {
			return {
				ok: page > 0,
				items,
				totalScanned,
				code: `ocmeco_http_${response.status}`,
				message: `ocmeco.org returned HTTP ${response.status}.`
			};
		}

		let payload: {
			data?: { content?: RawOcmeContentRow[]; hasMore?: boolean; total?: number };
			content?: RawOcmeContentRow[];
		};
		try {
			payload = (await response.json()) as typeof payload;
		} catch {
			return {
				ok: page > 0,
				items,
				totalScanned,
				code: 'ocmeco_invalid_json',
				message: 'ocmeco.org returned an invalid JSON payload.'
			};
		}
		const rows = payload.data?.content ?? payload.content ?? [];
		totalScanned += rows.length;

		for (const row of rows) {
			const contentDid = (row.did || row.id || '').trim();
			if (!contentDid) continue;
			if (row.deactivated) continue;
			const rawStatus = String(row.status ?? 'active').toLowerCase();
			if (['deleted', 'deactivated', 'archived', 'pending_deletion'].includes(rawStatus)) continue;
			// Never re-ingest already branded team variants as raw submissions
			if (row.surfaceClass && row.surfaceClass !== 'personal_upload') continue;
			if (row.derivedFrom || row.brandedMediaDid) continue;
			if (BRANDED_TITLE_SUFFIX_RE.test(row.title ?? '')) continue;

			const tags = parseOcmeTags(row);
			if (filterTags.length > 0) {
				const directOriginMvs =
					isDirectMusicVideoShowSource(currentSession.showrunnerBaseUrl) &&
					(row.originApp ?? '').trim().toLowerCase() === 'musicvideoshow-ai';
				if (
					!directOriginMvs &&
					!matchesOcmeTagFilter(
						{ tags, originApp: row.originApp, description: row.description, title: row.title },
						filterTags,
						false
					)
				) {
					continue;
				}
			}

			const isSelfOwner =
				Boolean(row.creatorEmail) &&
				row.creatorEmail!.trim().toLowerCase() === currentSession.email.trim().toLowerCase();

			items.push({
				contentDid,
				mediaDid: firstOcmeMediaDid(row, contentDid),
				title: (row.title || 'Untitled').trim(),
				description: typeof row.description === 'string' ? row.description : '',
				creatorName: (row.creatorName || 'Unknown creator').trim(),
				creatorEmail: (row.creatorEmail || '').trim(),
				creatorDid: (row.creatorDid || '').trim(),
				durationSeconds: Number(row.durationSeconds ?? row.duration ?? row.media?.[0]?.durationSeconds ?? row.media?.[0]?.duration ?? 0),
				genre: row.genre || tags[0] || row.contentType || 'AI Music Video',
				format: row.contentType || 'music_video',
				status: 'pending_review',
				assignedTo: null,
				thumbnailUrl: '/assets/ai-logo-coral.png',
				sourceId: source.id,
				sourceType: 'ocmeco',
				sourceName: source.name,
				sourceBaseUrl: source.baseUrl,
				tags,
				originApp: row.originApp ?? 'ocmeco-org',
				downloadPolicy: isSelfOwner ? 'owner' : 'public_showcase',
				createdAt: normalizeIsoTimestamp(row.createdAt)
			});
		}

		if (!payload.data?.hasMore || rows.length < pageSize) break;
	}

	return { ok: true, items, totalScanned };
}

/**
 * Fetch and unify submissions across ALL enabled Showrunners AND OCME Registry
 * (`ocmeco.org` with `ocme` / `aimv` tag filtering). Deduplicates by `contentDid`
 * with Showrunner-first precedence while merging `ocmeco.org` tags & `originApp`.
 */
export async function fetchUnifiedMultiSourceCatalog(options: {
	sessionPath?: string;
	fetchFn?: typeof fetch;
	sourceFilter?: string | null;
	bypassCache?: boolean;
} = {}): Promise<UnifiedCatalogResult> {
	const checkedAt = new Date().toISOString();
	const fetchFn = options.fetchFn ?? fetch;

	// If explicit env cookies are configured without a desktop store, delegate to single-source command
	const hasExplicitEnvCreds = Boolean(
		process.env.SHOWRUNNER_COOKIE_HEADER?.trim() || process.env.SHOWRUNNER_STORAGE_STATE?.trim()
	);
	const rawSession = hasExplicitEnvCreds ? null : readStoredDesktopSession(options.sessionPath);
	if (!rawSession) {
		const single = await fetchLiveShowrunnerCommand({
			mode: 'local',
			sessionPath: options.sessionPath,
			fetchFn
		});
		return { ...single, sourcesSummary: [] };
	}

	// Proactively ensure Sentinel access token is fresh ONCE under mutex BEFORE fanning out
	const fresh = await ensureFreshDesktopSession({
		session: rawSession,
		sessionPath: options.sessionPath,
		fetchFn
	});
	if (!fresh.ok) {
		return {
			source: 'preview',
			transport: 'none',
			items: [],
			code: 'showrunner_auth_required',
			message: fresh.message || 'Your Showrunner session expired. Sign in again to reconnect.',
			checkedAt,
			teamPreview: true,
			sourcesSummary: []
		};
	}
	const session = fresh.session;

	const enabledSources = resolveConfiguredSources(session).filter((s) => {
		if (!s.enabled) return false;
		if (options.sourceFilter && options.sourceFilter !== 'all' && s.id !== options.sourceFilter) {
			return false;
		}
		return true;
	});

	if (enabledSources.length === 0) {
		return {
			source: 'preview',
			transport: 'none',
			items: [],
			code: 'showrunner_unresolved',
			message: 'No content sources are enabled. Enable a Showrunner or ocmeco.org in Sources.',
			checkedAt,
			teamPreview: true,
			sourcesSummary: []
		};
	}

	// Fetch Showrunners AND OCME Registry in parallel (coalesced via per-source SingleFlight +
	// short 20s TTL cache + 5m stale-if-error), then merge in Showrunner-first order so
	// deduplication always prefers sanctioned Showrunner routes.
	const showrunnerSources = enabledSources.filter((s) => s.type === 'showrunner');
	const ocmeSources = enabledSources.filter((s) => s.type === 'ocmeco');
	const useSourceCache = !options.bypassCache && !options.fetchFn;

	const byDid = new Map<string, ShowrunnerContentItem>();
	const sourcesSummary: SourceFetchSummary[] = [];
	let anyLive = false;
	let anyAssignmentsIncomplete = false;
	let firstFailureCode: LiveCommandResult['code'] | undefined;
	let firstFailureMessage: string | undefined;

	const fetchShowrunnerCached = async (src: ConfiguredContentSource): Promise<LiveCommandResult> => {
		const key = `${session.plane}:${session.email.toLowerCase()}:${src.id}:${src.baseUrl}`;
		const cached = useSourceCache ? showrunnerSourceCache.get(key) : undefined;
		if (cached && Date.now() - cached.at < SOURCE_CACHE_FRESH_TTL_MS) {
			return cached.res;
		}
		const run = async () => {
			const liveRes = await fetchLiveShowrunnerCommand({
				mode: 'local',
				baseUrl: src.baseUrl,
				sessionPath: options.sessionPath,
				resolvedSession: session,
				fetchFn
			});
			if (liveRes.source === 'live') {
				if (liveRes.partialPagination || liveRes.assignmentsIncomplete) {
					// Never cache truncated/incomplete snapshots; prefer a complete recent snapshot
					// within the stale window so older approved items do not lose their assignments.
					if (
						useSourceCache &&
						cached &&
						!cached.res.partialPagination &&
						!cached.res.assignmentsIncomplete &&
						Date.now() - cached.at < SOURCE_CACHE_STALE_TTL_MS
					) {
						return cached.res;
					}
					return liveRes;
				}
				if (useSourceCache) {
					setBoundedCache(showrunnerSourceCache, key, { at: Date.now(), res: liveRes });
				}
				return liveRes;
			}
			// Stale-if-error on transient upstream outages (never mask auth failures)
			if (
				useSourceCache &&
				cached &&
				liveRes.code !== 'showrunner_auth_required' &&
				Date.now() - cached.at < SOURCE_CACHE_STALE_TTL_MS
			) {
				return cached.res;
			}
			return liveRes;
		};
		return useSourceCache ? showrunnerSourceFlight.run(key, run) : run();
	};

	const fetchOcmeCached = async (src: ConfiguredContentSource) => {
		const key = `${session.plane}:${session.email.toLowerCase()}:${src.id}:${src.baseUrl}:${(src.tags ?? []).join(',')}`;
		const cached = useSourceCache ? ocmeSourceCache.get(key) : undefined;
		if (cached && Date.now() - cached.at < SOURCE_CACHE_FRESH_TTL_MS) {
			return cached.res;
		}
		const run = async () => {
			const ocmeRes = await fetchOcmeSourceItems(src, session, {
				sessionPath: options.sessionPath,
				fetchFn
			});
			if (ocmeRes.ok) {
				if (useSourceCache) {
					setBoundedCache(ocmeSourceCache, key, { at: Date.now(), res: ocmeRes });
				}
				return ocmeRes;
			}
			if (
				useSourceCache &&
				cached &&
				ocmeRes.code !== 'showrunner_auth_required' &&
				Date.now() - cached.at < SOURCE_CACHE_STALE_TTL_MS
			) {
				return cached.res;
			}
			return ocmeRes;
		};
		return useSourceCache ? ocmeSourceFlight.run(key, run) : run();
	};

	const [srResults, ocmeResults] = await Promise.all([
		Promise.all(
			showrunnerSources.map(async (src) => ({
				src,
				res: await fetchShowrunnerCached(src)
			}))
		),
		Promise.all(
			ocmeSources.map(async (src) => ({
				src,
				res: await fetchOcmeCached(src)
			}))
		)
	]);

	const primaryBaseUrl = session.showrunnerBaseUrl?.replace(/\/+$/u, '') ?? null;
	for (const { src, res } of srResults) {
		if (res.source === 'live') {
			anyLive = true;
			if (res.assignmentsIncomplete) anyAssignmentsIncomplete = true;
			const isPrimary = isSameSourceOrigin(src.baseUrl, primaryBaseUrl);
			const directMvs = isDirectMusicVideoShowSource(src.baseUrl);
			const configuredTags = Array.isArray(src.tags) ? src.tags.filter(Boolean) : [];
			const applyTagFilter = !isPrimary && !directMvs && configuredTags.length > 0;
			let acceptedCount = 0;
			for (const item of res.items) {
				const enriched: ShowrunnerContentItem = {
					...item,
					sourceId: src.id,
					sourceType: 'showrunner',
					sourceName: src.name,
					sourceBaseUrl: src.baseUrl,
					downloadPolicy: 'showrunner'
				};
				if (
					applyTagFilter &&
					!passesSourceTagEligibility(enriched, configuredTags, {
						primaryShowrunnerBaseUrl: primaryBaseUrl
					})
				) {
					continue;
				}
				acceptedCount += 1;
				const equivKey = didEquivalenceKey(item.contentDid);
				if (equivKey && !byDid.has(equivKey)) {
					byDid.set(equivKey, enriched);
				}
			}
			sourcesSummary.push({
				sourceId: src.id,
				sourceType: 'showrunner',
				sourceName: src.name,
				baseUrl: src.baseUrl,
				ok: true,
				itemCount: acceptedCount,
				...(res.partialPagination ? { partialPagination: true } : {}),
				...(res.assignmentsIncomplete ? { assignmentsIncomplete: true } : {}),
				...(res.assignmentsUnavailable && res.message ? { message: res.message } : {}),
				...(applyTagFilter ? { totalScanned: res.items.length, tags: configuredTags } : {})
			});
		} else {
			if (!firstFailureCode) {
				firstFailureCode = res.code;
				firstFailureMessage = res.message;
			}
			sourcesSummary.push({
				sourceId: src.id,
				sourceType: 'showrunner',
				sourceName: src.name,
				baseUrl: src.baseUrl,
				ok: false,
				itemCount: 0,
				code: res.code,
				message: res.message
			});
		}
	}

	for (const { src, res } of ocmeResults) {
		if (res.ok) {
			anyLive = true;
			sourcesSummary.push({
				sourceId: src.id,
				sourceType: 'ocmeco',
				sourceName: src.name,
				baseUrl: src.baseUrl,
				ok: true,
				itemCount: res.items.length,
				totalScanned: res.totalScanned,
				tags: src.tags ?? []
			});
			for (const item of res.items) {
				const equivKey = didEquivalenceKey(item.contentDid);
				if (!equivKey) continue;
				const existing = byDid.get(equivKey);
				if (existing) {
					// Merge OCME tags & originApp onto the Showrunner-authoritative item!
					const mergedTags = [...new Set([...(existing.tags ?? []), ...(item.tags ?? [])])];
					existing.tags = mergedTags;
					if (!existing.originApp && item.originApp) existing.originApp = item.originApp;
				} else {
					byDid.set(equivKey, item);
				}
			}
		} else {
			if (!firstFailureCode && res.code === 'showrunner_auth_required') {
				firstFailureCode = 'showrunner_auth_required';
				firstFailureMessage = res.message;
			}
			sourcesSummary.push({
				sourceId: src.id,
				sourceType: 'ocmeco',
				sourceName: src.name,
				baseUrl: src.baseUrl,
				ok: false,
				itemCount: 0,
				totalScanned: res.totalScanned,
				tags: src.tags ?? [],
				code: res.code,
				message: res.message
			});
		}
	}

	const unifiedItems = [...byDid.values()].sort(
		(a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt)
	);

	if (!anyLive) {
		if (firstFailureCode === 'showrunner_auth_required') {
			markDesktopSessionNeedsReconnect(rawSession.email, rawSession.plane);
		}
		return {
			source: 'preview',
			transport: 'none',
			items: [],
			code: firstFailureCode ?? 'showrunner_unreachable',
			message: firstFailureMessage ?? 'Could not reach any configured content source.',
			checkedAt,
			teamPreview: true,
			sourcesSummary
		};
	}

	const anyAuthFailed = sourcesSummary.some((s) => !s.ok && s.code === 'showrunner_auth_required');
	if (!anyAuthFailed) {
		clearDesktopSessionNeedsReconnect(session.email, session.plane);
	}
	const anyPartialPagination = sourcesSummary.some((s) => s.partialPagination === true);
	return {
		source: 'live',
		transport: 'bearer',
		items: unifiedItems,
		...(anyPartialPagination ? { partialPagination: true } : {}),
		...(anyAssignmentsIncomplete ? { assignmentsIncomplete: true } : {}),
		checkedAt,
		teamPreview: true,
		sourcesSummary
	};
}
