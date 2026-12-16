// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * Showrunner Prior Broadcast History & Dataset Intelligence.
 *
 * Connects to the operator's authenticated Showrunner instance
 * (e.g. https://musicvideoshow.ai) to pull historical playlists/episodes,
 * canonical OCME Registry airing records, and curator favorites. Caches
 * locally in `broadcast-history.json` so both the Show Compiler UI and
 * Agent OS Co-Drive can instantly surface:
 *   - Greatest Hits / Most Played
 *   - Unplayed Gems (never aired in any prior broadcast)
 *   - Rested Classics (not aired in N days)
 *   - Seasonal & Holiday collections
 *   - Prior Episode tracklists
 */

import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { areWebvhDidsEquivalent, didEquivalenceKey } from '../did/ocme-did';
import { resolveCompanionChannelOrigin } from '../showrunner/canonical-hosts';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	ensureFreshDesktopSession,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens
} from './local-showrunner-session';
import { ClassifiedError, classifyHttpStatus, withRetry } from './resilience';

type DesktopSession = NonNullable<ReturnType<typeof readStoredDesktopSession>>;

export const BROADCAST_HISTORY_SCHEMA = 'aimvs-broadcast-history/v1' as const;
const DEFAULT_TTL_MS = 15 * 60 * 1000;
const MAX_AIRING_PLAYLIST_FETCHES = 40;
const AIRING_FETCH_CONCURRENCY = 4;

export interface HistoricalTrackEntry {
	contentDid: string;
	order: number;
	durationSeconds: number | null;
	title: string;
	creatorName: string;
	handle?: string;
}

export interface HistoricalEpisodeRecord {
	id: string;
	title: string;
	description: string;
	playlistDid: string | null;
	status: string;
	createdAt: string | null;
	updatedAt: string | null;
	trackCount: number;
	totalDurationSeconds: number;
	airingCount: number;
	neverAired: boolean;
	firstAiredAt: string | null;
	lastAiredAt: string | null;
	seasonalTags: string[];
	tracks: HistoricalTrackEntry[];
}

export interface ContentBroadcastStats {
	contentDid: string;
	title: string;
	creatorName: string;
	airingCount: number;
	playlistAppearances: number;
	firstAiredAt: string | null;
	lastAiredAt: string | null;
	daysSinceLastAired: number | null;
	neverAired: boolean;
	isFavorite: boolean;
	episodeIds: string[];
	episodeTitles: string[];
	seasonalTags: string[];
}

export interface BroadcastHistorySnapshot {
	schema: typeof BROADCAST_HISTORY_SCHEMA;
	fetchedAt: string;
	showrunnerBaseUrl: string;
	source: 'live' | 'cache' | 'offline';
	warnings: string[];
	totals: {
		episodes: number;
		publishedEpisodes: number;
		uniqueTrackedContentDids: number;
		totalVerifiedAirings: number;
		favorites: number;
	};
	favorites: string[];
	episodes: HistoricalEpisodeRecord[];
	byContentDid: Record<string, ContentBroadcastStats>;
}

const SEASONAL_RULES: ReadonlyArray<{ tag: string; pattern: RegExp }> = [
	{ tag: 'christmas', pattern: /\b(christmas|xmas|santa|yule|noel|jingle|mistletoe|hallelujah.*christmas|silent\s+night|december|north\s+pole|sleigh|reindeer|elf|elves)\b/i },
	{ tag: 'holiday', pattern: /\b(holiday|festive|hanukkah|kwanzaa|thanksgiving|solstice|carol)\b/i },
	{ tag: 'winter', pattern: /\b(winter|snow|frost|blizzard|icicle|frozen|cold\s+night|fireplace|cozy)\b/i },
	{ tag: 'new_year', pattern: /\b(new\s+year|midnight\s+countdown|auld\s+lang|2025|2026|2027)\b/i },
	{ tag: 'halloween', pattern: /\b(halloween|spooky|haunted|ghost|vampire|zombie|pumpkin|october|witch|monster|graveyard|skeleton)\b/i },
	{ tag: 'summer', pattern: /\b(summer|beach|sunshine|poolside|tropical|heatwave|july|august|ocean\s+breeze|surf)\b/i },
	{ tag: 'valentine', pattern: /\b(valentine|heartbreak|romance|lover|cupid|february|sweetheart)\b/i },
	{ tag: 'spring', pattern: /\b(spring|blossom|bloom|april|may\s+flowers|renewal)\b/i },
	{ tag: 'autumn', pattern: /\b(autumn|fall\s+leaves|harvest|november|september)\b/i }
];

const MOOD_THEME_RULES: ReadonlyArray<{ group: 'mood' | 'theme'; tag: string; pattern: RegExp }> = [
	{ group: 'mood', tag: 'dramatic', pattern: /\b(dramatic|epic|cinematic|orchestral|prayer|requiem|hallelujah|unfinished|tragic|emotional|soulful)\b/i },
	{ group: 'mood', tag: 'chill', pattern: /\b(chill|ambient|lofi|lo-fi|dreamy|calm|peaceful|sleep|midnight|downtempo|acoustic|ballad|soft)\b/i },
	{ group: 'mood', tag: 'energetic', pattern: /\b(hype|party|anthem|banger|club|dance|rave|electric|fire|wild|rush|turbo|pulse|pump)\b/i },
	{ group: 'mood', tag: 'dark', pattern: /\b(dark|shadow|phantom|abyss|void|noir|gothic|sinners|demon|hell|nightmare|cyberpunk)\b/i },
	{ group: 'mood', tag: 'uplifting', pattern: /\b(uplifting|hope|shine|rise|victory|joy|blessed|light|horizon|wings|fly|soar)\b/i },
	{ group: 'mood', tag: 'funny', pattern: /\b(comedy|funny|parody|meme|cat\s+show|silly|weird|satire|spoof)\b/i },
	{ group: 'theme', tag: 'sci_fi', pattern: /\b(sci-fi|scifi|space|stars|galaxy|cyber|neon|robot|android|ai\b|matrix|code|synapse|gravitron|cosmic|alien)\b/i },
	{ group: 'theme', tag: 'faith', pattern: /\b(jesus|prayer|hallelujah|god|gospel|grace|church|faith|angel|heaven|psalm)\b/i },
	{ group: 'theme', tag: 'fantasy', pattern: /\b(valhalla|dragon|kingdom|wizard|magic|sword|myth|legend|knights)\b/i },
	{ group: 'theme', tag: 'retro', pattern: /\b(retro|synthwave|80s|90s|vintage|arcade|vaporwave|vhs|disco|funk)\b/i },
	{ group: 'theme', tag: 'love', pattern: /\b(love|heart|kiss|infidelity|broken|romance|forever|darling|miss\s+you)\b/i }
];

export function extractContextualFacets(text: string): {
	seasons: string[];
	moods: string[];
	themes: string[];
} {
	const haystack = text.trim();
	if (!haystack) return { seasons: [], moods: [], themes: [] };
	const seasons = new Set<string>();
	const moods = new Set<string>();
	const themes = new Set<string>();
	for (const rule of SEASONAL_RULES) {
		if (rule.pattern.test(haystack)) seasons.add(rule.tag);
	}
	if (seasons.has('christmas')) seasons.add('holiday');
	for (const rule of MOOD_THEME_RULES) {
		if (rule.pattern.test(haystack)) {
			if (rule.group === 'mood') moods.add(rule.tag);
			else themes.add(rule.tag);
		}
	}
	return {
		seasons: [...seasons].sort(),
		moods: [...moods].sort(),
		themes: [...themes].sort()
	};
}

function parseScheduleTracks(rawSchedule: unknown): HistoricalTrackEntry[] {
	let parsed: unknown = rawSchedule;
	if (typeof rawSchedule === 'string' && rawSchedule.trim()) {
		try {
			parsed = JSON.parse(rawSchedule);
		} catch {
			return [];
		}
	}
	if (!Array.isArray(parsed)) return [];
	const tracks: HistoricalTrackEntry[] = [];
	for (let i = 0; i < parsed.length; i += 1) {
		const row = parsed[i];
		if (!row || typeof row !== 'object') continue;
		const rec = row as Record<string, unknown>;
		const did =
			typeof rec.broadcastId === 'string'
				? rec.broadcastId.trim()
				: typeof rec.contentDid === 'string'
					? rec.contentDid.trim()
					: '';
		if (!did || did.startsWith('pending:')) continue;
		const durationRaw = Number(rec.durationSeconds);
		tracks.push({
			contentDid: did,
			order: typeof rec.order === 'number' && Number.isFinite(rec.order) ? rec.order : i + 1,
			durationSeconds: Number.isFinite(durationRaw) && durationRaw > 0 ? durationRaw : null,
			title: String(rec.title ?? rec.csvTitle ?? '').trim() || did.slice(-16),
			creatorName: String(rec.creatorName ?? rec.csvCreator ?? '').trim() || 'Unknown',
			...(typeof rec.csvXHandle === 'string' && rec.csvXHandle.trim()
				? { handle: rec.csvXHandle.trim() }
				: {})
		});
	}
	return tracks.sort((a, b) => a.order - b.order);
}

function isoDate(value: unknown): string | null {
	if (typeof value !== 'string' || !value.trim()) return null;
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function daysSince(iso: string | null, nowMs: number): number | null {
	if (!iso) return null;
	const ms = Date.parse(iso);
	if (!Number.isFinite(ms)) return null;
	return Math.max(0, Math.round(((nowMs - ms) / 86_400_000) * 10) / 10);
}

async function runPool<T, R>(
	items: readonly T[],
	concurrency: number,
	worker: (item: T, index: number) => Promise<R>
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let cursor = 0;
	const workers = Array.from({ length: Math.min(concurrency, Math.max(1, items.length)) }, async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			results[idx] = await worker(items[idx], idx);
		}
	});
	await Promise.all(workers);
	return results;
}

export function broadcastHistoryCachePath(outDir: string): string {
	return join(outDir, 'broadcast-history.json');
}

export async function readCachedBroadcastHistory(outDir: string): Promise<BroadcastHistorySnapshot | null> {
	const path = broadcastHistoryCachePath(outDir);
	if (!existsSync(path)) return null;
	try {
		const parsed = JSON.parse(await readFile(path, 'utf8')) as BroadcastHistorySnapshot;
		if (parsed?.schema !== BROADCAST_HISTORY_SCHEMA) return null;
		return parsed;
	} catch {
		return null;
	}
}

async function writeAtomicSnapshot(outDir: string, snapshot: BroadcastHistorySnapshot): Promise<void> {
	const path = broadcastHistoryCachePath(outDir);
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${randomUUID()}.tmp`;
	await writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8');
	await rename(tmp, path);
}

export interface FetchBroadcastHistoryOptions {
	outDir: string;
	forceRefresh?: boolean;
	ttlMs?: number;
	session?: DesktopSession | null;
	channelOrigin?: string;
	fetchImpl?: typeof fetch;
}

/**
 * Resolves the default companion broadcaster channel origin for known OCME network
 * showrunners when neither `options.channelOrigin` nor `SHOWRUNNER_CHANNEL_ORIGIN`
 * is explicitly configured.
 */
export function resolveDefaultChannelOrigin(showrunnerBaseUrl: string): string {
	return resolveCompanionChannelOrigin(showrunnerBaseUrl);
}

/**
 * Fetch and cache Showrunner prior broadcast playlists, Registry airing records,
 * and operator favorites, aggregating per-content play counts and recency.
 */
export async function getBroadcastHistory(
	options: FetchBroadcastHistoryOptions
): Promise<BroadcastHistorySnapshot> {
	const ttlMs = options.ttlMs ?? DEFAULT_TTL_MS;
	const stored = options.session ?? readStoredDesktopSession();
	const storedBaseNormalized = (stored?.showrunnerBaseUrl ?? '').replace(/\/+$/u, '').toLowerCase();
	const rawCached = await readCachedBroadcastHistory(options.outDir);
	const cached =
		rawCached &&
		(!storedBaseNormalized ||
			!rawCached.showrunnerBaseUrl ||
			rawCached.showrunnerBaseUrl.replace(/\/+$/u, '').toLowerCase() === storedBaseNormalized)
			? rawCached
			: null;
	if (!options.forceRefresh && cached) {
		const ageMs = Date.now() - Date.parse(cached.fetchedAt);
		if (Number.isFinite(ageMs) && ageMs >= 0 && ageMs < ttlMs) {
			return { ...cached, source: 'cache' };
		}
	}

	if (!stored?.showrunnerBaseUrl) {
		if (cached) {
			return {
				...cached,
				source: 'cache',
				warnings: [...cached.warnings, 'Showrunner session not connected; serving cached history.']
			};
		}
		return {
			schema: BROADCAST_HISTORY_SCHEMA,
			fetchedAt: new Date().toISOString(),
			showrunnerBaseUrl: '',
			source: 'offline',
			warnings: ['Showrunner session not connected. Sign in to sync prior broadcast history.'],
			totals: {
				episodes: 0,
				publishedEpisodes: 0,
				uniqueTrackedContentDids: 0,
				totalVerifiedAirings: 0,
				favorites: 0
			},
			favorites: [],
			episodes: [],
			byContentDid: {}
		};
	}

	const fetcher = options.fetchImpl ?? fetch;
	const refreshed = await ensureFreshDesktopSession({ session: stored, fetchFn: fetcher });
	const warnings: string[] = [];
	if (!refreshed.ok) {
		const warnMsg =
			refreshed.message || 'Showrunner session expired. Reconnect in Settings to refresh broadcast history.';
		if (cached) {
			return {
				...cached,
				source: 'cache',
				warnings: [...cached.warnings, warnMsg]
			};
		}
		return {
			schema: BROADCAST_HISTORY_SCHEMA,
			fetchedAt: new Date().toISOString(),
			showrunnerBaseUrl: (stored.showrunnerBaseUrl ?? '').replace(/\/+$/u, ''),
			source: 'offline',
			warnings: [warnMsg],
			totals: {
				episodes: 0,
				publishedEpisodes: 0,
				uniqueTrackedContentDids: 0,
				totalVerifiedAirings: 0,
				favorites: 0
			},
			favorites: [],
			episodes: [],
			byContentDid: {}
		};
	}
	let activeSession = refreshed.session;
	const baseUrl = (activeSession.showrunnerBaseUrl ?? '').replace(/\/+$/u, '');
	const fetchShowrunnerGet = async (url: string): Promise<Response> => {
		let refreshedOn401 = false;
		return withRetry(
			async () => {
				let res = await fetcher(url, {
					headers: buildDesktopAuthHeaders(activeSession),
					redirect: 'error',
					signal: AbortSignal.timeout(15_000)
				});
				activeSession = absorbDesktopSetCookieRotation(res, activeSession);
				if (res.status === 401 && !refreshedOn401) {
					refreshedOn401 = true;
					await res.body?.cancel().catch(() => undefined);
					const next = await refreshDesktopShowrunnerTokens({
						session: activeSession,
						fetchFn: fetcher
					});
					if (next.ok) {
						activeSession = next.session;
						res = await fetcher(url, {
							headers: buildDesktopAuthHeaders(activeSession),
							redirect: 'error',
							signal: AbortSignal.timeout(15_000)
						});
						activeSession = absorbDesktopSetCookieRotation(res, activeSession);
					}
				}
				if (!res.ok) {
					const info = classifyHttpStatus(res.status, res.headers.get('retry-after'), url);
					if (info.disposition === 'transient') {
						await res.body?.cancel().catch(() => undefined);
						throw new ClassifiedError(info);
					}
				}
				return res;
			},
			{ maxAttempts: 3, baseDelayMs: 600, maxDelayMs: 5_000 }
		);
	};

	// 1. Fetch Showrunner playlists + favorites (plus external broadcast channel when configured,
	// or the known companion broadcaster for Channel 1 / Channel 2 showrunners).
	const rawChannelOrigin =
		options.channelOrigin?.trim() ||
		process.env.SHOWRUNNER_CHANNEL_ORIGIN?.trim() ||
		resolveDefaultChannelOrigin(baseUrl);
	const channelOrigin = rawChannelOrigin ? rawChannelOrigin.replace(/\/+$/u, '') : null;
	let rawPlaylists: Array<Record<string, unknown>> = [];
	let favorites: string[] = [];
	let channelBroadcasts: Array<Record<string, unknown>> = [];
	let weeklyScheduleSlots: Array<Record<string, unknown>> = [];

	const [playlistsRes, favoritesRes, channelBroadcastsRes, weeklyScheduleRes] = await Promise.all([
		fetchShowrunnerGet(`${baseUrl}/api/showrunner/playlists?includeAll=true`).catch((err) => {
			warnings.push(`Playlists fetch failed: ${err instanceof Error ? err.message : String(err)}`);
			return null;
		}),
		fetchShowrunnerGet(`${baseUrl}/api/showrunner/favorites`).catch((err) => {
			warnings.push(`Favorites fetch failed: ${err instanceof Error ? err.message : String(err)}`);
			return null;
		}),
		channelOrigin
			? fetcher(`${channelOrigin}/api/broadcasts`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
			: Promise.resolve(null),
		channelOrigin
			? fetcher(`${channelOrigin}/api/broadcasts/schedule/weekly`, { signal: AbortSignal.timeout(15_000) }).catch(() => null)
			: Promise.resolve(null)
	]);

	if (playlistsRes?.ok) {
		const payload = (await playlistsRes.json().catch(() => null)) as {
			data?: Array<Record<string, unknown>>;
			playlists?: Array<Record<string, unknown>>;
		} | null;
		rawPlaylists = Array.isArray(payload?.data)
			? payload.data
			: Array.isArray(payload?.playlists)
				? payload.playlists
				: [];
	} else if (playlistsRes) {
		warnings.push(`Playlists endpoint returned HTTP ${playlistsRes.status}.`);
	}

	if (favoritesRes?.ok) {
		const payload = (await favoritesRes.json().catch(() => null)) as { favorites?: unknown[] } | null;
		favorites = Array.isArray(payload?.favorites)
			? payload.favorites.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
			: [];
	}

	if (channelBroadcastsRes?.ok) {
		const payload = (await channelBroadcastsRes.json().catch(() => null)) as {
			broadcasts?: Array<Record<string, unknown>>;
		} | null;
		channelBroadcasts = Array.isArray(payload?.broadcasts) ? payload.broadcasts : [];
	}

	if (weeklyScheduleRes?.ok) {
		const payload = (await weeklyScheduleRes.json().catch(() => null)) as {
			slots?: Array<Record<string, unknown>>;
		} | null;
		weeklyScheduleSlots = Array.isArray(payload?.slots) ? payload.slots : [];
	}

	// If remote playlists failed completely and we have cache, fall back cleanly with warning
	if (rawPlaylists.length === 0 && warnings.length > 0 && cached) {
		return {
			...cached,
			source: 'cache',
			warnings: [...cached.warnings, ...warnings]
		};
	}

	// 2. Fetch canonical Registry airing records per published playlist (bounded concurrency)
	const playlistsWithDid = rawPlaylists
		.filter((p) => typeof p.playlistDid === 'string' && p.playlistDid.trim().length > 0 && typeof p.id === 'string')
		.slice(0, MAX_AIRING_PLAYLIST_FETCHES);

	type AiringResult = {
		playlistId: string;
		airingCount: number;
		neverAired: boolean;
		firstAiredAt: string | null;
		lastAiredAt: string | null;
		records: Array<{ contentDid: string; airedAt: string | null }>;
	};

	const airingResults = await runPool(playlistsWithDid, AIRING_FETCH_CONCURRENCY, async (pl): Promise<AiringResult> => {
		const id = String(pl.id);
		try {
			const res = await fetchShowrunnerGet(
				`${baseUrl}/api/showrunner/playlists/${encodeURIComponent(id)}/airings?limit=100`
			);
			if (!res.ok) {
				return { playlistId: id, airingCount: 0, neverAired: true, firstAiredAt: null, lastAiredAt: null, records: [] };
			}
			const body = (await res.json().catch(() => null)) as {
				data?: {
					summary?: {
						airingCount?: number;
						neverAired?: boolean;
						firstAiredAt?: string | null;
						lastAiredAt?: string | null;
					};
					records?: Array<{ contentDid?: string; airedAt?: string }>;
				};
			} | null;
			const summary = body?.data?.summary;
			const records = Array.isArray(body?.data?.records)
				? body.data.records
						.filter((r) => typeof r.contentDid === 'string' && r.contentDid.trim().length > 0)
						.map((r) => ({ contentDid: r.contentDid!.trim(), airedAt: isoDate(r.airedAt) }))
				: [];
			return {
				playlistId: id,
				airingCount: typeof summary?.airingCount === 'number' ? summary.airingCount : records.length,
				neverAired: typeof summary?.neverAired === 'boolean' ? summary.neverAired : records.length === 0,
				firstAiredAt: isoDate(summary?.firstAiredAt),
				lastAiredAt: isoDate(summary?.lastAiredAt),
				records
			};
		} catch {
			return { playlistId: id, airingCount: 0, neverAired: true, firstAiredAt: null, lastAiredAt: null, records: [] };
		}
	});

	const airingByPlaylistId = new Map<string, AiringResult>(airingResults.map((r) => [r.playlistId, r]));

	// 3. Aggregate episodes & per-contentDid stats
	const nowMs = Date.now();
	const favoriteSet = new Set(favorites.map((d) => didEquivalenceKey(d)).filter(Boolean));
	const episodes: HistoricalEpisodeRecord[] = [];
	const statsMap = new Map<
		string,
		{
			contentDid: string;
			title: string;
			creatorName: string;
			airingCount: number;
			playlistIds: Set<string>;
			episodeTitles: Set<string>;
			firstAiredAt: string | null;
			lastAiredAt: string | null;
			seasonalTags: Set<string>;
		}
	>();

	const touchContent = (did: string, title = '', creatorName = '') => {
		const key = didEquivalenceKey(did) || did;
		let entry = statsMap.get(key);
		if (!entry) {
			entry = {
				contentDid: did,
				title: title || did.slice(-16),
				creatorName: creatorName || 'Unknown',
				airingCount: 0,
				playlistIds: new Set(),
				episodeTitles: new Set(),
				firstAiredAt: null,
				lastAiredAt: null,
				seasonalTags: new Set()
			};
			statsMap.set(key, entry);
		} else {
			if (title && (entry.title === entry.contentDid.slice(-16) || !entry.title)) entry.title = title;
			if (creatorName && entry.creatorName === 'Unknown') entry.creatorName = creatorName;
		}
		return entry;
	};

	const updateDateBounds = (
		entry: { firstAiredAt: string | null; lastAiredAt: string | null },
		iso: string | null
	) => {
		if (!iso) return;
		if (!entry.firstAiredAt || iso < entry.firstAiredAt) entry.firstAiredAt = iso;
		if (!entry.lastAiredAt || iso > entry.lastAiredAt) entry.lastAiredAt = iso;
	};

	let totalVerifiedAirings = 0;

	for (const pl of rawPlaylists) {
		const id = String(pl.id ?? '');
		const title = String(pl.title ?? pl.name ?? 'Untitled Playlist').trim();
		const description = String(pl.description ?? '').trim();
		const status = String(pl.status ?? 'draft');
		const playlistDid = typeof pl.playlistDid === 'string' && pl.playlistDid.trim() ? pl.playlistDid.trim() : null;
		const createdAt = isoDate(pl.createdAt ?? pl.created_at);
		const updatedAt = isoDate(pl.updatedAt ?? pl.updated_at);
		const tracks = parseScheduleTracks(pl.broadcastSchedule ?? pl.broadcast_schedule ?? pl.tracks);
		const airing = airingByPlaylistId.get(id);
		const episodeAirings = airing?.airingCount ?? 0;
		totalVerifiedAirings += episodeAirings;
		const episodeFacets = extractContextualFacets(`${title} ${description}`);
		const totalDurationSeconds = tracks.reduce((sum, t) => sum + (t.durationSeconds ?? 0), 0);

		episodes.push({
			id,
			title,
			description,
			playlistDid,
			status,
			createdAt,
			updatedAt,
			trackCount: tracks.length,
			totalDurationSeconds,
			airingCount: episodeAirings,
			neverAired: airing ? airing.neverAired : true,
			firstAiredAt: airing?.firstAiredAt ?? null,
			lastAiredAt: airing?.lastAiredAt ?? null,
			seasonalTags: episodeFacets.seasons,
			tracks
		});

		const perTrackRecordCounts = new Map<
			string,
			{ rawDid: string; count: number; first: string | null; last: string | null }
		>();
		if (airing?.records) {
			for (const rec of airing.records) {
				const recKey = didEquivalenceKey(rec.contentDid) || rec.contentDid;
				const existing = perTrackRecordCounts.get(recKey) ?? {
					rawDid: rec.contentDid,
					count: 0,
					first: null,
					last: null
				};
				existing.count += 1;
				if (rec.airedAt) {
					if (!existing.first || rec.airedAt < existing.first) existing.first = rec.airedAt;
					if (!existing.last || rec.airedAt > existing.last) existing.last = rec.airedAt;
				}
				perTrackRecordCounts.set(recKey, existing);
			}
		}

		for (const track of tracks) {
			const entry = touchContent(track.contentDid, track.title, track.creatorName);
			entry.playlistIds.add(id);
			entry.episodeTitles.add(title);
			for (const s of episodeFacets.seasons) entry.seasonalTags.add(s);
			for (const s of extractContextualFacets(track.title).seasons) entry.seasonalTags.add(s);

			const exact = perTrackRecordCounts.get(didEquivalenceKey(track.contentDid) || track.contentDid);
			if (exact) {
				entry.airingCount += exact.count;
				updateDateBounds(entry, exact.first);
				updateDateBounds(entry, exact.last);
			} else if (episodeAirings > 0) {
				// Program aired even if per-track records weren't expanded for this track
				entry.airingCount += episodeAirings;
				updateDateBounds(entry, airing?.firstAiredAt ?? null);
				updateDateBounds(entry, airing?.lastAiredAt ?? null);
			} else if (status === 'approved' && createdAt) {
				// Track scheduled in an approved show (date fallback for recency if never reported in play_records)
				updateDateBounds(entry, createdAt);
			}
		}

		// Also capture any play_records contentDids not listed in the schedule JSON
		for (const [recKey, exact] of perTrackRecordCounts.entries()) {
			if (!tracks.some((t) => (didEquivalenceKey(t.contentDid) || t.contentDid) === recKey)) {
				const entry = touchContent(exact.rawDid);
				entry.playlistIds.add(id);
				entry.episodeTitles.add(title);
				entry.airingCount += exact.count;
				updateDateBounds(entry, exact.first);
				updateDateBounds(entry, exact.last);
			}
		}
	}

	// Merge configured external broadcast channel lineups & weekly schedule slot counts
	const weeklySlotsByBroadcastId = new Map<string, number>();
	const weeklySlotsByPlaylistDid = new Map<string, number>();
	for (const slot of weeklyScheduleSlots) {
		const bId = String(slot.broadcastDid ?? slot.broadcastId ?? '').trim();
		const pDid = String(slot.playlistDid ?? slot.playlistId ?? '').trim();
		if (bId) {
			const bKey = didEquivalenceKey(bId) || bId;
			weeklySlotsByBroadcastId.set(bKey, (weeklySlotsByBroadcastId.get(bKey) ?? 0) + 1);
		}
		if (pDid) {
			const pKey = didEquivalenceKey(pDid) || pDid;
			weeklySlotsByPlaylistDid.set(pKey, (weeklySlotsByPlaylistDid.get(pKey) ?? 0) + 1);
		}
	}
	const knownEpisodePlaylistDids = new Set(
		episodes.map((e) => (e.playlistDid ? didEquivalenceKey(e.playlistDid) : '')).filter(Boolean)
	);
	for (const bc of channelBroadcasts) {
		const bId = String(bc.broadcastDid ?? bc.id ?? '').trim();
		const title = String(bc.name ?? bc.title ?? '').trim() || bId;
		const items = Array.isArray(bc.items) ? (bc.items as Array<Record<string, unknown>>) : [];
		const pDid =
			typeof bc.playlistDid === 'string' && bc.playlistDid.trim()
				? bc.playlistDid.trim()
				: typeof items[0]?.playlistId === 'string'
					? String(items[0].playlistId).trim()
					: null;
		const bKey = bId ? didEquivalenceKey(bId) || bId : '';
		const pKey = pDid ? didEquivalenceKey(pDid) || pDid : '';
		const slotHits =
			(bKey ? (weeklySlotsByBroadcastId.get(bKey) ?? 0) : 0) ||
			(pKey ? (weeklySlotsByPlaylistDid.get(pKey) ?? 0) : 0);
		// Registry / Broadcaster GET /api/broadcasts stores frozenLineup under bc.items[i].frozenLineup;
		// accept top-level bc.frozenLineup only when present and non-empty.
		const topFrozen = Array.isArray(bc.frozenLineup)
			? (bc.frozenLineup as Array<Record<string, unknown>>)
			: [];
		const nestedFrozen = items.flatMap((it) =>
			Array.isArray(it.frozenLineup) ? (it.frozenLineup as Array<Record<string, unknown>>) : []
		);
		const frozen = topFrozen.length > 0 ? topFrozen : nestedFrozen;
		const alreadyTrackedPlaylist = Boolean(
			pDid && knownEpisodePlaylistDids.has(didEquivalenceKey(pDid))
		);
		const epFacets = extractContextualFacets(title);
		const parsedFrozenTracks: HistoricalTrackEntry[] = [];
		for (let idx = 0; idx < frozen.length; idx += 1) {
			const row = frozen[idx];
			const did = typeof row?.contentDid === 'string' ? row.contentDid.trim() : '';
			if (!did) continue;
			const trTitle = String(row.title ?? '').trim() || did.slice(-16);
			const trCreator = String(row.creatorName ?? '').trim() || 'Unknown';
			const dur = Number(row.durationSeconds);
			parsedFrozenTracks.push({
				contentDid: did,
				order: typeof row.position === 'number' ? row.position : idx + 1,
				durationSeconds: Number.isFinite(dur) && dur > 0 ? dur : null,
				title: trTitle,
				creatorName: trCreator,
				...(typeof row.xHandle === 'string' && row.xHandle.trim() ? { handle: row.xHandle.trim() } : {})
			});
			const entry = touchContent(did, trTitle, trCreator);
			if (bId && !alreadyTrackedPlaylist) entry.playlistIds.add(`channel:${bId}`);
			entry.episodeTitles.add(title);
			for (const s of epFacets.seasons) entry.seasonalTags.add(s);
			for (const s of extractContextualFacets(trTitle).seasons) entry.seasonalTags.add(s);
			if (entry.airingCount === 0 && slotHits > 0) {
				entry.airingCount += slotHits;
			}
		}
		if (
			parsedFrozenTracks.length > 0 &&
			(!pDid || !knownEpisodePlaylistDids.has(didEquivalenceKey(pDid)))
		) {
			episodes.push({
				id: bId || `channel-${episodes.length + 1}`,
				title,
				description: 'Published channel broadcast lineup',
				playlistDid: pDid,
				status: String(bc.status ?? 'published'),
				createdAt: isoDate(bc.createdAt ?? bc.updatedAt),
				updatedAt: isoDate(bc.updatedAt),
				trackCount: parsedFrozenTracks.length,
				totalDurationSeconds: parsedFrozenTracks.reduce((sum, t) => sum + (t.durationSeconds ?? 0), 0),
				airingCount: slotHits,
				neverAired: slotHits === 0,
				firstAiredAt: null,
				lastAiredAt: null,
				seasonalTags: epFacets.seasons,
				tracks: parsedFrozenTracks
			});
		}
	}

	// Ensure every favorite is represented in the lookup table
	for (const favDid of favorites) {
		touchContent(favDid);
	}

	const byContentDid: Record<string, ContentBroadcastStats> = {};
	for (const [key, entry] of statsMap.entries()) {
		const rawDid = entry.contentDid;
		byContentDid[rawDid] = {
			contentDid: rawDid,
			title: entry.title,
			creatorName: entry.creatorName,
			airingCount: entry.airingCount,
			playlistAppearances: entry.playlistIds.size,
			firstAiredAt: entry.firstAiredAt,
			lastAiredAt: entry.lastAiredAt,
			daysSinceLastAired: daysSince(entry.lastAiredAt, nowMs),
			neverAired: entry.airingCount === 0 && entry.playlistIds.size === 0,
			isFavorite: favoriteSet.has(key),
			episodeIds: [...entry.playlistIds],
			episodeTitles: [...entry.episodeTitles],
			seasonalTags: [...entry.seasonalTags].sort()
		};
	}

	const snapshot: BroadcastHistorySnapshot = {
		schema: BROADCAST_HISTORY_SCHEMA,
		fetchedAt: new Date(nowMs).toISOString(),
		showrunnerBaseUrl: baseUrl,
		source: 'live',
		warnings,
		totals: {
			episodes: episodes.length,
			publishedEpisodes: episodes.filter((e) => Boolean(e.playlistDid)).length,
			uniqueTrackedContentDids: Object.keys(byContentDid).length,
			totalVerifiedAirings,
			favorites: favorites.length
		},
		favorites,
		episodes,
		byContentDid
	};

	await writeAtomicSnapshot(options.outDir, snapshot).catch(() => undefined);
	return snapshot;
}

export interface CatalogItemLike {
	id: string;
	title?: string;
	name?: string;
	artist?: string;
	creatorName?: string;
	contentDid?: string;
	kind?: string;
	genre?: string;
	description?: string;
	tags?: string[];
	durationSeconds?: number;
	safetyStatus?: string;
	safety?: string;
	bpm?: number;
	energyBand?: string;
	endingCadence?: string;
}

export interface EnrichedHistoryCandidate {
	id: string | null;
	contentDid: string | null;
	title: string;
	creatorName: string;
	inLocalCatalog: boolean;
	durationSeconds: number | null;
	airingCount: number;
	playlistAppearances: number;
	lastAiredAt: string | null;
	daysSinceLastAired: number | null;
	neverAired: boolean;
	isFavorite: boolean;
	seasonalTags: string[];
	episodeTitles: string[];
}

export function buildBroadcastDiscoveryReport(
	snapshot: BroadcastHistorySnapshot,
	catalogItems: readonly CatalogItemLike[],
	options: { restedMinDays?: number; season?: string; limit?: number } = {}
): {
	totals: BroadcastHistorySnapshot['totals'] & { localClips: number; localUnplayedGems: number; localWithHistory: number };
	greatestHits: EnrichedHistoryCandidate[];
	unplayedGems: EnrichedHistoryCandidate[];
	restedClassics: EnrichedHistoryCandidate[];
	favorites: EnrichedHistoryCandidate[];
	seasonalMatches: EnrichedHistoryCandidate[];
	recentEpisodes: Array<Omit<HistoricalEpisodeRecord, 'tracks'> & { sampleTracks: string[] }>;
} {
	const restedMinDays = options.restedMinDays ?? 45;
	const limit = Math.min(100, Math.max(5, options.limit ?? 25));
	const seasonFilter = options.season?.trim().toLowerCase() ?? '';

	const localByDid = new Map<string, CatalogItemLike>();
	const localClips = catalogItems.filter((item) => item.kind !== 'bumper');
	for (const item of localClips) {
		if (item.contentDid) localByDid.set(didEquivalenceKey(item.contentDid), item);
	}

	const histByEquivKey = new Map<string, ContentBroadcastStats>();
	for (const [rawDid, hist] of Object.entries(snapshot.byContentDid)) {
		const key = didEquivalenceKey(rawDid);
		if (key && !histByEquivKey.has(key)) {
			histByEquivKey.set(key, hist);
		}
	}

	const candidates: EnrichedHistoryCandidate[] = [];
	const coveredDids = new Set<string>();

	for (const item of localClips) {
		const did = item.contentDid ?? null;
		const equivKey = did ? didEquivalenceKey(did) : '';
		const hist = did ? (snapshot.byContentDid[did] ?? histByEquivKey.get(equivKey)) : undefined;
		if (equivKey) coveredDids.add(equivKey);
		const facets = extractContextualFacets(
			`${item.title ?? item.name ?? ''} ${item.description ?? ''} ${item.genre ?? ''} ${(item.tags ?? []).join(' ')}`
		);
		const seasonalTags = [...new Set([...(hist?.seasonalTags ?? []), ...facets.seasons])].sort();
		candidates.push({
			id: item.id,
			contentDid: did,
			title: (item.title ?? item.name ?? item.id).trim(),
			creatorName: (item.creatorName ?? item.artist ?? hist?.creatorName ?? 'Unknown').trim(),
			inLocalCatalog: true,
			durationSeconds: typeof item.durationSeconds === 'number' ? item.durationSeconds : null,
			airingCount: hist?.airingCount ?? 0,
			playlistAppearances: hist?.playlistAppearances ?? 0,
			lastAiredAt: hist?.lastAiredAt ?? null,
			daysSinceLastAired: hist?.daysSinceLastAired ?? null,
			neverAired: hist ? hist.neverAired : true,
			isFavorite: hist?.isFavorite ?? false,
			seasonalTags,
			episodeTitles: hist?.episodeTitles ?? []
		});
	}

	// Include historical tracks from Showrunner not yet cached locally
	for (const [did, hist] of Object.entries(snapshot.byContentDid)) {
		const equivKey = didEquivalenceKey(did);
		if (equivKey && coveredDids.has(equivKey)) continue;
		if (localClips.some((c) => areWebvhDidsEquivalent(c.contentDid, did))) continue;
		candidates.push({
			id: null,
			contentDid: did,
			title: hist.title,
			creatorName: hist.creatorName,
			inLocalCatalog: false,
			durationSeconds: null,
			airingCount: hist.airingCount,
			playlistAppearances: hist.playlistAppearances,
			lastAiredAt: hist.lastAiredAt,
			daysSinceLastAired: hist.daysSinceLastAired,
			neverAired: hist.neverAired,
			isFavorite: hist.isFavorite,
			seasonalTags: hist.seasonalTags,
			episodeTitles: hist.episodeTitles
		});
	}

	const greatestHits = [...candidates]
		.filter((c) => c.airingCount > 0 || c.playlistAppearances > 0 || c.isFavorite)
		.sort(
			(a, b) =>
				b.airingCount - a.airingCount ||
				b.playlistAppearances - a.playlistAppearances ||
				Number(b.isFavorite) - Number(a.isFavorite) ||
				Number(b.inLocalCatalog) - Number(a.inLocalCatalog) ||
				a.title.localeCompare(b.title)
		)
		.slice(0, limit);

	const unplayedGems = candidates
		.filter((c) => c.inLocalCatalog && c.neverAired)
		.sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || a.title.localeCompare(b.title))
		.slice(0, limit);

	const restedClassics = candidates
		.filter((c) => !c.neverAired && c.daysSinceLastAired !== null && c.daysSinceLastAired >= restedMinDays)
		.sort(
			(a, b) =>
				(b.daysSinceLastAired ?? 0) - (a.daysSinceLastAired ?? 0) ||
				b.airingCount - a.airingCount ||
				a.title.localeCompare(b.title)
		)
		.slice(0, limit);

	const favoritesList = candidates
		.filter((c) => c.isFavorite)
		.sort((a, b) => Number(b.inLocalCatalog) - Number(a.inLocalCatalog) || b.airingCount - a.airingCount)
		.slice(0, limit);

	const seasonalMatches = candidates
		.filter((c) =>
			seasonFilter ? c.seasonalTags.includes(seasonFilter) : c.seasonalTags.length > 0
		)
		.sort(
			(a, b) =>
				Number(b.inLocalCatalog) - Number(a.inLocalCatalog) ||
				b.airingCount - a.airingCount ||
				a.title.localeCompare(b.title)
		)
		.slice(0, limit);

	const localWithHistory = candidates.filter((c) => c.inLocalCatalog && !c.neverAired).length;
	const localUnplayedGems = candidates.filter((c) => c.inLocalCatalog && c.neverAired).length;

	const recentEpisodes = snapshot.episodes.slice(0, 20).map(({ tracks, ...ep }) => ({
		...ep,
		sampleTracks: tracks.slice(0, 6).map((t) => `${t.title} — ${t.creatorName}`)
	}));

	return {
		totals: {
			...snapshot.totals,
			localClips: localClips.length,
			localUnplayedGems,
			localWithHistory
		},
		greatestHits,
		unplayedGems,
		restedClassics,
		favorites: favoritesList,
		seasonalMatches,
		recentEpisodes
	};
}
