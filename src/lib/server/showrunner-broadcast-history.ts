// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * Fetch playlist inventory for discovery. Only the authorized Showrunner playlist
 * view requests Registry airing evidence. A schedule, approval or missing record
 * cannot establish that a track has ever aired or has never aired.
 */

import { existsSync, mkdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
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

type DesktopSession = NonNullable<ReturnType<typeof readStoredDesktopSession>>;

export const BROADCAST_HISTORY_SCHEMA = 'aimvs-broadcast-history/v1' as const;
const DEFAULT_TTL_MS = 15 * 60 * 1000;
interface InventoryRead {
	callers: number;
	cache: Promise<BroadcastHistorySnapshot | null>;
	request?: Promise<BroadcastHistorySnapshot>;
}

const refreshes = new Map<string, InventoryRead>();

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
	airingCount: number | null;
	neverAired: boolean | null;
	firstAiredAt: string | null;
	lastAiredAt: string | null;
	seasonalTags: string[];
	tracks: HistoricalTrackEntry[];
}

export interface ContentBroadcastStats {
	contentDid: string;
	title: string;
	creatorName: string;
	airingCount: number | null;
	playlistAppearances: number;
	firstAiredAt: string | null;
	lastAiredAt: string | null;
	daysSinceLastAired: number | null;
	neverAired: boolean | null;
	isFavorite: boolean;
	episodeIds: string[];
	episodeTitles: string[];
	seasonalTags: string[];
}

export interface BroadcastHistorySnapshot {
	schema: typeof BROADCAST_HISTORY_SCHEMA;
	/** Older caches lack an operator scope and may contain inferred airings. */
	inventoryScope?: string;
	/** Set after the atomic write or read. Never trust a serialized stamp. */
	inventoryStamp?: string;
	fetchedAt: string;
	showrunnerBaseUrl: string;
	source: 'live' | 'cache' | 'offline';
	warnings: string[];
	totals: {
		episodes: number;
		publishedEpisodes: number;
		uniqueTrackedContentDids: number;
		totalVerifiedAirings: number | null;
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

function companionOrigin(session: DesktopSession, override?: string): string {
	return (override?.trim() || process.env.SHOWRUNNER_CHANNEL_ORIGIN?.trim() ||
		resolveDefaultChannelOrigin(session.showrunnerBaseUrl ?? '')).replace(/\/+$/u, '');
}

function inventoryScope(session: DesktopSession, channel: string): string | null {
	if (!session.email || !session.showrunnerBaseUrl || !session.showrunnerDid?.trim() || !session.siteDid?.trim() || !session.connectedAt || !session.role) return null;
	return createHash('sha256').update(JSON.stringify([
		session.plane, session.email, session.showrunnerBaseUrl, session.showrunnerDid,
		session.siteDid, session.role, session.connectedAt, channel,
		session.sources?.map(s => [s.id, s.baseUrl, s.showrunnerDid, s.enabled, s.accessStatus])
	])).digest('hex');
}

// A rejected login invalidates both playlist and derived catalog caches, including
// across restarts. Only a successful authenticated inventory can reopen this scope.
const revisions = new Map<string, { denied: boolean }>();

function denialPath(outDir: string, scope: string): string {
	return join(outDir, `.inventory-${scope}.denied`);
}

function denied(outDir: string, scope: string): boolean {
	const path = denialPath(outDir, scope);
	return revisions.get(path)?.denied === true || existsSync(path);
}

function denyCache(outDir: string, scope: string): void {
	const path = denialPath(outDir, scope);
	revisions.set(path, { denied: true });
	try {
		mkdirSync(outDir, { recursive: true });
		writeFileSync(path, '', { flag: 'wx', mode: 0o600 });
	} catch {
		// Keep the in-memory denial even on a read-only volume.
	}
}

function sessionStillCurrent(options: FetchBroadcastHistoryOptions, scope: string): boolean {
	if (options.session !== undefined) return true;
	const current = readStoredDesktopSession();
	return !!current && inventoryScope(current, companionOrigin(current, options.channelOrigin)) === scope;
}

export function currentInventoryIdentity(): string | null {
	const session = readStoredDesktopSession();
	return session ? inventoryScope(session, companionOrigin(session)) : 'local';
}

function inventoryStamp(outDir: string, scope: string): string {
	const file = statSync(broadcastHistoryCachePath(outDir), { throwIfNoEntry: false, bigint: true });
	const generation = file ? [file.dev, file.ino, file.size, file.ctimeNs, file.mtimeNs].join('-') : 'absent';
	return createHash('sha256').update(scope + '/' + generation).digest('hex');
}

export function contextualInventoryScope(outDir: string): string | null {
	const scope = currentInventoryIdentity();
	return scope && !denied(outDir, scope) ? inventoryStamp(outDir, scope) : null;
}

export function broadcastHistoryCachePath(outDir: string): string {
	return join(outDir, 'broadcast-history.json');
}

export async function readCachedBroadcastHistory(
	outDir: string,
	session: DesktopSession | null | undefined = undefined,
	channel?: string
): Promise<BroadcastHistorySnapshot | null> {
	const stored = session === undefined ? readStoredDesktopSession() : session;
	const scope = stored && inventoryScope(stored, companionOrigin(stored, channel));
	if (!scope || denied(outDir, scope)) return null;
	const version = revisions.get(denialPath(outDir, scope));
	const path = broadcastHistoryCachePath(outDir);
	if (!existsSync(path)) return null;
	try {
		const stamp = inventoryStamp(outDir, scope);
		const parsed = JSON.parse(await readFile(path, 'utf8')) as BroadcastHistorySnapshot;
		if (parsed?.schema !== BROADCAST_HISTORY_SCHEMA || parsed.inventoryScope !== scope || denied(outDir, scope) ||
			!Array.isArray(parsed.episodes) || !Array.isArray(parsed.warnings) || !parsed.byContentDid) return null;
		if (version !== revisions.get(denialPath(outDir, scope)) ||
			!sessionStillCurrent({ outDir, session, channelOrigin: channel }, scope)) return null;
		if (stamp !== inventoryStamp(outDir, scope)) return null;
		return { ...parsed, inventoryStamp: stamp };
	} catch {
		return null;
	}
}

async function writeAtomicSnapshot(
	outDir: string, snapshot: BroadcastHistorySnapshot, mayCommit: () => boolean
): Promise<boolean> {
	const path = broadcastHistoryCachePath(outDir);
	await mkdir(dirname(path), { recursive: true });
	const tmp = `${path}.${randomUUID()}.tmp`;
	await writeFile(tmp, `${JSON.stringify(snapshot, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });
	if (!mayCommit()) {
		await unlink(tmp).catch(() => undefined);
		return false;
	}
	renameSync(tmp, path);
	return true;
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

export async function getBroadcastHistory(
	options: FetchBroadcastHistoryOptions
): Promise<BroadcastHistorySnapshot> {
	const session = options.session === undefined ? readStoredDesktopSession() : options.session;
	const channel = session ? companionOrigin(session, options.channelOrigin) : '';
	const scope = session && inventoryScope(session, channel);
	if (!session || !scope) return refreshInventory(options, session, channel, null, null);
	// Join before disk I/O. A fast failure can otherwise finish between two
	// concurrent cache reads and trigger a new inventory request for each one.
	const key = JSON.stringify([options.outDir, scope, session.updatedAt]);
	let read = refreshes.get(key);
	if (!read) {
		read = { callers: 0, cache: readCachedBroadcastHistory(options.outDir, session, channel) };
		refreshes.set(key, read);
	}
	read.callers++;
	try {
		const cached = await read.cache;
		if (!sessionStillCurrent(options, scope)) return refreshInventory(options, null, channel, null, null);
		// Each caller still decides whether its own TTL permits a cache hit.
		if (!options.forceRefresh && cached && !denied(options.outDir, scope) &&
			cached.inventoryStamp === inventoryStamp(options.outDir, scope)) {
			const ageMs = Date.now() - Date.parse(cached.fetchedAt);
			if (ageMs >= 0 && ageMs < (options.ttlMs ?? DEFAULT_TTL_MS)) {
				return { ...cached, source: 'cache' };
			}
		}

		read.request ??= refreshInventory(options, session, channel, scope, cached);
		return await read.request;
	} finally {
		if (--read.callers === 0) refreshes.delete(key);
	}
}

async function refreshInventory(
	options: FetchBroadcastHistoryOptions,
	stored: DesktopSession | null,
	channelOrigin: string,
	scope: string | null,
	cached: BroadcastHistorySnapshot | null
): Promise<BroadcastHistorySnapshot> {
	const unavailable = (message: string, allowCache = true): BroadcastHistorySnapshot => {
		if (cached && allowCache && scope && !denied(options.outDir, scope) &&
			sessionStillCurrent(options, scope) && cached.inventoryStamp === inventoryStamp(options.outDir, scope)) {
			return { ...cached, source: 'cache', warnings: [...cached.warnings, message] };
		}
		return {
			schema: BROADCAST_HISTORY_SCHEMA,
			fetchedAt: new Date().toISOString(),
			showrunnerBaseUrl: stored?.showrunnerBaseUrl ?? '',
			source: 'offline',
			warnings: [message],
			totals: { episodes: 0, publishedEpisodes: 0, uniqueTrackedContentDids: 0, totalVerifiedAirings: null, favorites: 0 },
			favorites: [],
			episodes: [],
			byContentDid: {}
		};
	};
	if (!stored?.showrunnerBaseUrl || !scope) return unavailable('Connect a Showrunner site to sync playlists.', false);
	const accessDenied = (): BroadcastHistorySnapshot => {
		denyCache(options.outDir, scope);
		return unavailable('Reconnect Showrunner to sync playlists.', false);
	};

	const marker = denialPath(options.outDir, scope);
	let revision = revisions.get(marker);
	const mayCommit = () => revisions.get(marker) === revision && sessionStillCurrent(options, scope);
	const fetcher = options.fetchImpl ?? fetch;
	const warnings: string[] = [];
	let rawPlaylists: Array<Record<string, unknown>>;
	try {
		const refreshed = await ensureFreshDesktopSession({ session: stored, fetchFn: fetcher });
		if (!refreshed.ok) return accessDenied();
		let active = refreshed.session;
		const request = async () => {
			if (!active.showrunnerBaseUrl || active.showrunnerBaseUrl !== stored.showrunnerBaseUrl ||
				inventoryScope(active, channelOrigin) !== scope) {
				return null;
			}
			const base = active.showrunnerBaseUrl.replace(/\/+$/u, '');
			const res = await fetcher(`${base}/api/showrunner/playlists?includeAll=true`, {
				headers: buildDesktopAuthHeaders(active), redirect: 'error', signal: AbortSignal.timeout(15_000)
			});
			active = absorbDesktopSetCookieRotation(res, active);
			return res;
		};
		let res = await request();
		if (!res) return accessDenied();
		// Only an expired login warrants a second request. Never retry provider load.
		if (res.status === 401) {
			denyCache(options.outDir, scope);
			revision = revisions.get(marker);
			await res.body?.cancel().catch(() => undefined);
			const next = await refreshDesktopShowrunnerTokens({ session: active, fetchFn: fetcher }).catch(() => null);
			if (!next?.ok) return accessDenied();
			active = next.session;
			res = await request();
			if (!res) return accessDenied();
		}
		if (!res.ok) {
			await res.body?.cancel().catch(() => undefined);
			if (res.status === 401 || res.status === 403) return accessDenied();
			return unavailable(`Playlist sync unavailable (HTTP ${res.status}).`, res.status === 429 || res.status >= 500);
		}
		const payload = await res.json() as { success?: boolean; data?: unknown; playlists?: unknown };
		const rows = payload?.data ?? payload?.playlists;
		if (payload?.success === false || !Array.isArray(rows) ||
			!rows.every(row => row && typeof row.id === 'string' && row.id.trim())) {
			return unavailable('Playlist sync returned an incomplete inventory.');
		}
		rawPlaylists = rows;
	} catch {
		return unavailable('Playlist sync unavailable. Check your Showrunner connection.');
	}

	// Do not request favorites, weekly schedules or per-playlist airings on sync.
	// An approved or scheduled track is evidence of placement only.
	let channelBroadcasts: Array<Record<string, unknown>> = [];
	if (channelOrigin) {
		try {
			const res = await fetcher(`${channelOrigin}/api/broadcasts`, {
				redirect: 'error', signal: AbortSignal.timeout(15_000)
			});
			if (!res.ok) {
				await res.body?.cancel().catch(() => undefined);
				throw new Error('Channel unavailable');
			}
			const payload = await res.json() as { broadcasts?: unknown; data?: unknown };
			const rows = payload?.broadcasts ?? payload?.data;
			if (!Array.isArray(rows) || !rows.every(row => row && typeof row === 'object')) {
				throw new Error('Invalid channel inventory');
			}
			channelBroadcasts = rows;
		} catch {
			warnings.push('Channel lineups unavailable. Showing Showrunner playlists only.');
		}
	}

	if (!sessionStillCurrent(options, scope)) return unavailable('Showrunner session changed. Sync again.', false);
	if (!mayCommit()) return unavailable('Playlist access changed. Sync again.', false);

	const nowMs = Date.now();
	const episodes: HistoricalEpisodeRecord[] = [];
	const statsMap = new Map<
		string,
		{
			contentDid: string;
			title: string;
			creatorName: string;
			playlistIds: Set<string>;
			episodeTitles: Set<string>;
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
				playlistIds: new Set(),
				episodeTitles: new Set(),
				seasonalTags: new Set()
			};
			statsMap.set(key, entry);
		} else {
			if (title && (entry.title === entry.contentDid.slice(-16) || !entry.title)) entry.title = title;
			if (creatorName && entry.creatorName === 'Unknown') entry.creatorName = creatorName;
		}
		return entry;
	};

	for (const pl of rawPlaylists) {
		const id = String(pl.id ?? '');
		const title = String(pl.title ?? pl.name ?? 'Untitled Playlist').trim();
		const description = String(pl.description ?? '').trim();
		const status = String(pl.status ?? 'draft');
		const playlistDid = typeof pl.playlistDid === 'string' && pl.playlistDid.trim() ? pl.playlistDid.trim() : null;
		const createdAt = isoDate(pl.createdAt ?? pl.created_at);
		const updatedAt = isoDate(pl.updatedAt ?? pl.updated_at);
		const tracks = parseScheduleTracks(pl.broadcastSchedule ?? pl.broadcast_schedule ?? pl.tracks);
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
			airingCount: null,
			neverAired: null,
			firstAiredAt: null,
			lastAiredAt: null,
			seasonalTags: episodeFacets.seasons,
			tracks
		});

		for (const track of tracks) {
			const entry = touchContent(track.contentDid, track.title, track.creatorName);
			entry.playlistIds.add(id);
			entry.episodeTitles.add(title);
			for (const s of episodeFacets.seasons) entry.seasonalTags.add(s);
			for (const s of extractContextualFacets(track.title).seasons) entry.seasonalTags.add(s);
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
		// Registry / Broadcaster GET /api/broadcasts stores frozenLineup under bc.items[i].frozenLineup;
		// accept top-level bc.frozenLineup only when present and non-empty.
		const topFrozen = Array.isArray(bc.frozenLineup)
			? (bc.frozenLineup as Array<Record<string, unknown>>)
			: [];
		const nestedFrozen = items.flatMap((it) =>
			Array.isArray(it?.frozenLineup) ? (it.frozenLineup as Array<Record<string, unknown>>) : []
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
				airingCount: null,
				neverAired: null,
				firstAiredAt: null,
				lastAiredAt: null,
				seasonalTags: epFacets.seasons,
				tracks: parsedFrozenTracks
			});
		}
	}

	const byContentDid: Record<string, ContentBroadcastStats> = Object.create(null);
	for (const entry of statsMap.values()) {
		const rawDid = entry.contentDid;
		byContentDid[rawDid] = {
			contentDid: rawDid,
			title: entry.title,
			creatorName: entry.creatorName,
			airingCount: null,
			playlistAppearances: entry.playlistIds.size,
			firstAiredAt: null,
			lastAiredAt: null,
			daysSinceLastAired: null,
			neverAired: null,
			isFavorite: false,
			episodeIds: [...entry.playlistIds],
			episodeTitles: [...entry.episodeTitles],
			seasonalTags: [...entry.seasonalTags].sort()
		};
	}

	const snapshot: BroadcastHistorySnapshot = {
		schema: BROADCAST_HISTORY_SCHEMA,
		fetchedAt: new Date(nowMs).toISOString(),
		showrunnerBaseUrl: stored.showrunnerBaseUrl,
		...(scope ? { inventoryScope: scope } : {}),
		source: 'live',
		warnings,
		totals: {
			episodes: episodes.length,
			publishedEpisodes: episodes.filter((e) => Boolean(e.playlistDid)).length,
			uniqueTrackedContentDids: Object.keys(byContentDid).length,
			totalVerifiedAirings: null,
			favorites: 0
		},
		favorites: [],
		episodes,
		byContentDid
	};

	// A newer denial must win even if an earlier successful response was waiting
	// for the optional channel or an asynchronous write to finish.
	try {
		if (!await writeAtomicSnapshot(options.outDir, snapshot, mayCommit) || !mayCommit()) {
			return unavailable('Playlist access changed. Sync again.', false);
		}
		if (existsSync(marker)) unlinkSync(marker);
		revisions.set(marker, { denied: false });
		snapshot.inventoryStamp = inventoryStamp(options.outDir, scope);
	} catch {
		if (!mayCommit()) return unavailable('Playlist access changed. Sync again.', false);
		denyCache(options.outDir, scope);
		warnings.push('Playlist cache unavailable.');
	}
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
	airingCount: number | null;
	playlistAppearances: number;
	lastAiredAt: string | null;
	daysSinceLastAired: number | null;
	neverAired: boolean | null;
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
		const hist = did && Object.hasOwn(snapshot.byContentDid, did)
			? snapshot.byContentDid[did]
			: histByEquivKey.get(equivKey);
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
			airingCount: hist?.airingCount ?? null,
			playlistAppearances: hist?.playlistAppearances ?? 0,
			lastAiredAt: hist?.lastAiredAt ?? null,
			daysSinceLastAired: hist?.daysSinceLastAired ?? null,
			neverAired: hist?.neverAired ?? null,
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
		.filter((c) => (c.airingCount ?? 0) > 0)
		.sort(
			(a, b) =>
				(b.airingCount ?? 0) - (a.airingCount ?? 0) ||
				b.playlistAppearances - a.playlistAppearances ||
				Number(b.isFavorite) - Number(a.isFavorite) ||
				Number(b.inLocalCatalog) - Number(a.inLocalCatalog) ||
				a.title.localeCompare(b.title)
		)
		.slice(0, limit);

	const unplayedGems = candidates
		.filter((c) => c.inLocalCatalog && c.neverAired === true && c.airingCount === 0 && !c.lastAiredAt)
		.sort((a, b) => Number(b.isFavorite) - Number(a.isFavorite) || a.title.localeCompare(b.title))
		.slice(0, limit);

	const restedClassics = candidates
		.filter((c) => (c.airingCount ?? 0) > 0 && c.daysSinceLastAired !== null && c.daysSinceLastAired >= restedMinDays)
		.sort(
			(a, b) =>
				(b.daysSinceLastAired ?? 0) - (a.daysSinceLastAired ?? 0) ||
				(b.airingCount ?? 0) - (a.airingCount ?? 0) ||
				a.title.localeCompare(b.title)
		)
		.slice(0, limit);

	const favoritesList = candidates
		.filter((c) => c.isFavorite)
		.sort((a, b) => Number(b.inLocalCatalog) - Number(a.inLocalCatalog) || (b.airingCount ?? 0) - (a.airingCount ?? 0))
		.slice(0, limit);

	const seasonalMatches = candidates
		.filter((c) =>
			seasonFilter ? c.seasonalTags.includes(seasonFilter) : c.seasonalTags.length > 0
		)
		.sort(
			(a, b) =>
				Number(b.inLocalCatalog) - Number(a.inLocalCatalog) ||
				(b.airingCount ?? 0) - (a.airingCount ?? 0) ||
				a.title.localeCompare(b.title)
		)
		.slice(0, limit);

	const localWithHistory = candidates.filter((c) => c.inLocalCatalog && (c.airingCount ?? 0) > 0).length;
	const localUnplayedGems = candidates.filter((c) => c.inLocalCatalog && c.neverAired === true && c.airingCount === 0 && !c.lastAiredAt).length;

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
