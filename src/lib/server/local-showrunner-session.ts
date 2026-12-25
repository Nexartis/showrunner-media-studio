// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Persistent desktop Showrunner connection & CAPTCHA-free Sentinel passwordless
// authentication for local Media Studio workstations (macOS & Linux/Omarchy).
//
// Tokens are stored owner-only (0600) in the app data directory and are never
// returned to browser JavaScript or logged.

import { randomUUID } from 'node:crypto';
import {
	chmodSync,
	closeSync,
	constants,
	existsSync,
	fstatSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { SentinelClient } from '@nexartis/sentinel-sdk/core';
import { LEGACY_PROD_DID_DOMAIN, parseOcmeWebvhDid } from '../did/ocme-did';
import { PLANE_HOSTS, PLANE_ORIGINS, type SelectableEnv } from './studio-env';
import {
	fetchShowrunnerDirectory,
	mergeShowrunnerDirectory,
	validateSiteOrigin,
	type DirectoryShowrunner
} from './showrunner-directory';

export type ContentSourceType = 'showrunner' | 'ocmeco';

export interface ConfiguredContentSource {
	id: string;
	type: ContentSourceType;
	name: string;
	baseUrl: string;
	slug: string;
	showrunnerDid: string | null;
	enabled: boolean;
	autoDownload: boolean;
	tags?: string[];
	includeAllOriginUploads?: boolean;
	accessStatus?: 'verified' | 'forbidden' | 'unreachable' | 'unknown';
	lastCheckedAt?: string | null;
	itemCount?: number | null;
}

export interface StoredDesktopShowrunnerSession {
	schemaVersion: 1;
	plane: SelectableEnv;
	email: string;
	accessToken: string;
	refreshToken: string;
	showrunnerDid: string | null;
	showrunnerSlug: string | null;
	showrunnerName: string | null;
	siteDid?: string | null;
	siteSlug: string | null;
	siteLabel: string | null;
	showrunnerBaseUrl: string | null;
	role: string | null;
	sources?: ConfiguredContentSource[];
	connectedAt: string;
	updatedAt: string;
}

export interface PublicDesktopShowrunnerSession {
	authenticated: boolean;
	connected: boolean;
	plane: SelectableEnv | null;
	email: string | null;
	showrunnerDid: string | null;
	showrunnerSlug: string | null;
	showrunnerName: string | null;
	siteDid: string | null;
	siteSlug: string | null;
	siteLabel: string | null;
	showrunnerBaseUrl: string | null;
	role: string | null;
	sources: ConfiguredContentSource[];
	connectedAt: string | null;
	updatedAt: string | null;
	needsReconnect?: boolean;
	sessionSource: 'desktop-store' | 'env' | 'none';
}

interface PendingSentinelLogin {
	id: string;
	plane: SelectableEnv;
	email: string;
	sentinelApiUrl: string;
	baseUrl: string;
	customShowrunnerUrl: string | null;
	transactionId: string;
	clientToken: string;
	createdAtMs: number;
}

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const PENDING_TTL_MS = 10 * 60 * 1000;
const pendingLogins = new Map<string, PendingSentinelLogin>();
const desktopSessionChangeListeners = new Set<() => void>();

export function onDesktopSessionChanged(listener: () => void): () => void {
	desktopSessionChangeListeners.add(listener);
	return () => {
		desktopSessionChangeListeners.delete(listener);
	};
}

function notifyDesktopSessionChanged(): void {
	for (const listener of desktopSessionChangeListeners) {
		try {
			listener();
		} catch {
			// Ignore listener errors
		}
	}
}
const inFlightRefreshes = new Map<
	string,
	Promise<{ ok: true; session: StoredDesktopShowrunnerSession } | { ok: false; code: string; message: string }>
>();
const expiredSessionKeys = new Set<string>();

function sessionExpiryKey(email: string, plane: SelectableEnv | '*'): string {
	return `${plane}:${email.trim().toLowerCase()}`;
}

function isDesktopSessionMarkedExpired(email?: string | null, plane?: SelectableEnv): boolean {
	const clean = email?.trim().toLowerCase();
	if (!clean) return false;
	if (expiredSessionKeys.has(sessionExpiryKey(clean, '*'))) return true;
	if (plane) return expiredSessionKeys.has(sessionExpiryKey(clean, plane));
	return (
		expiredSessionKeys.has(sessionExpiryKey(clean, 'prod')) ||
		expiredSessionKeys.has(sessionExpiryKey(clean, 'dev'))
	);
}

export function markDesktopSessionNeedsReconnect(
	email?: string | null,
	plane?: SelectableEnv
): void {
	const clean = email?.trim().toLowerCase();
	if (!clean) return;
	expiredSessionKeys.add(sessionExpiryKey(clean, plane ?? '*'));
}

export function clearDesktopSessionNeedsReconnect(
	email?: string | null,
	plane?: SelectableEnv
): void {
	const clean = email?.trim().toLowerCase();
	if (!clean) return;
	if (plane) {
		expiredSessionKeys.delete(sessionExpiryKey(clean, plane));
		expiredSessionKeys.delete(sessionExpiryKey(clean, '*'));
		return;
	}
	expiredSessionKeys.delete(sessionExpiryKey(clean, 'prod'));
	expiredSessionKeys.delete(sessionExpiryKey(clean, 'dev'));
	expiredSessionKeys.delete(sessionExpiryKey(clean, '*'));
}

export const DEFAULT_OCMECO_TAGS: readonly string[] = [] as const;

function extractSiteSlugFromDid(siteDid: string | null | undefined): string | null {
	const trimmed = typeof siteDid === 'string' ? siteDid.trim() : '';
	if (!trimmed) return null;
	const match = /:site:([^:\s]+)$/u.exec(trimmed);
	return match?.[1]?.trim() || null;
}

function sanitizeTags(raw: unknown): string[] {
	if (!Array.isArray(raw)) return [];
	const clean = [
		...new Set(
			raw
				.filter((v): v is string => typeof v === 'string')
				.map((t) => t.trim().replace(/^#+/u, '').toLowerCase())
				.filter((t) => t.length > 0 && t.length <= 48)
		)
	];
	return clean;
}

function sanitizeSource(raw: Partial<ConfiguredContentSource>): ConfiguredContentSource | null {
	if (raw.type !== 'showrunner' && raw.type !== 'ocmeco') return null;
	const baseUrl = typeof raw.baseUrl === 'string' ? raw.baseUrl.trim().replace(/\/+$/u, '') : '';
	if (!baseUrl) return null;
	const slug =
		typeof raw.slug === 'string' && raw.slug.trim()
			? raw.slug.trim()
			: raw.type === 'ocmeco'
				? 'ocmeco'
				: baseUrl.replace(/^https?:\/\//u, '');
	const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `${raw.type}:${slug}`;
	return {
		id,
		type: raw.type,
		name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : slug,
		baseUrl,
		slug,
		showrunnerDid: typeof raw.showrunnerDid === 'string' ? raw.showrunnerDid : null,
		enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
		autoDownload: typeof raw.autoDownload === 'boolean' ? raw.autoDownload : true,
		tags: raw.tags !== undefined ? sanitizeTags(raw.tags) : [],
		...(raw.type === 'ocmeco'
			? {
					includeAllOriginUploads: Boolean(raw.includeAllOriginUploads)
				}
			: {}),
		accessStatus:
			raw.accessStatus === 'verified' ||
			raw.accessStatus === 'forbidden' ||
			raw.accessStatus === 'unreachable'
				? raw.accessStatus
				: 'unknown',
		lastCheckedAt: typeof raw.lastCheckedAt === 'string' ? raw.lastCheckedAt : null,
		itemCount: typeof raw.itemCount === 'number' ? raw.itemCount : null
	};
}

export function resolveConfiguredSources(
	session: StoredDesktopShowrunnerSession
): ConfiguredContentSource[] {
	const byId = new Map<string, ConfiguredContentSource>();
	const byUrl = new Map<string, string>();
	for (const raw of session.sources ?? []) {
		const clean = sanitizeSource(raw);
		if (!clean) continue;
		byId.set(clean.id, clean);
		byUrl.set(clean.baseUrl.toLowerCase(), clean.id);
	}

	// Ensure primary connected Showrunner is always present
	if (session.showrunnerBaseUrl) {
		const normalizedPrimary = session.showrunnerBaseUrl.replace(/\/+$/u, '');
		const existingId = byUrl.get(normalizedPrimary.toLowerCase());
		if (!existingId) {
			const slug = session.showrunnerSlug || normalizedPrimary.replace(/^https?:\/\//u, '');
			const primary: ConfiguredContentSource = {
				id: `showrunner:${slug}`,
				type: 'showrunner',
				name: session.showrunnerName || session.siteLabel || slug,
				baseUrl: normalizedPrimary,
				slug,
				showrunnerDid: session.showrunnerDid,
				enabled: true,
				autoDownload: true,
				tags: [],
				accessStatus: 'verified',
				lastCheckedAt: session.updatedAt,
				itemCount: null
			};
			byId.set(primary.id, primary);
			byUrl.set(normalizedPrimary.toLowerCase(), primary.id);
		}
	}

	// Seed OCME Registry (ocmeco.org) as opt-in (disabled, autoDownload off, empty tags)
	// so fresh Showrunners never auto-subscribe to cross-tenant discovery feeds.
	// Any existing operator-saved ocmeco entry in session.sources is preserved untouched above.
	const ocmeOrigin = PLANE_HOSTS[session.plane].ocmeco;
	if (!byUrl.has(ocmeOrigin.toLowerCase()) && !byId.has('ocmeco')) {
		const ocmeSource: ConfiguredContentSource = {
			id: 'ocmeco',
			type: 'ocmeco',
			name: session.plane === 'dev' ? 'OCME Registry (dev.ocmeco.org)' : 'OCME Registry (ocmeco.org)',
			baseUrl: ocmeOrigin,
			slug: 'ocmeco',
			showrunnerDid: null,
			enabled: false,
			autoDownload: false,
			tags: [],
			includeAllOriginUploads: false,
			accessStatus: 'unknown',
			lastCheckedAt: null,
			itemCount: null
		};
		byId.set(ocmeSource.id, ocmeSource);
	}

	return [...byId.values()];
}

const MAX_CUBI_BRIDGE_BYTES = 64 * 1024;

function isOwnerPrivateBridgeDir(targetPath: string): boolean {
	try {
		const st = lstatSync(targetPath);
		if (st.isSymbolicLink() || !st.isDirectory()) return false;
		if (process.platform !== 'win32') {
			const uid = typeof process.getuid === 'function' ? process.getuid() : null;
			if (uid !== null && st.uid !== uid) return false;
			if ((st.mode & 0o077) !== 0) return false;
		}
		return true;
	} catch {
		return false;
	}
}

function readOwnerPrivateBridgeFileText(targetPath: string): string | null {
	let fd: number | undefined;
	try {
		const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
		fd = openSync(targetPath, flags);
		const st = fstatSync(fd);
		if (!st.isFile() || st.size <= 0 || st.size > MAX_CUBI_BRIDGE_BYTES) return null;
		if (process.platform !== 'win32') {
			const uid = typeof process.getuid === 'function' ? process.getuid() : null;
			if (uid !== null && st.uid !== uid) return null;
			if ((st.mode & 0o077) !== 0) return null;
		}
		return readFileSync(fd, 'utf8');
	} catch {
		return null;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// ignore close error
			}
		}
	}
}

function resolveCubiBridgeDir(overrideDir?: string): string {
	if (overrideDir?.trim()) return resolve(overrideDir.trim());
	const xdgConfig = process.env.XDG_CONFIG_HOME?.trim();
	const configBase = xdgConfig && xdgConfig.length > 0 ? xdgConfig : join(homedir(), '.config');
	return join(configBase, 'nexartis-cubi-bridge');
}

function readPlaneCubiBridgeCandidate(
	plane: SelectableEnv,
	overrideDir?: string
): {
	accessToken: string;
	refreshToken: string;
	email?: string;
	expiresAt?: string;
} | null {
	const dir = resolveCubiBridgeDir(overrideDir);
	if (!isOwnerPrivateBridgeDir(dir)) return null;
	const files = plane === 'dev' ? ['session-dev.json'] : ['session-prod.json', 'session.json'];
	for (const file of files) {
		const full = join(dir, file);
		const rawText = readOwnerPrivateBridgeFileText(full);
		if (!rawText) continue;
		try {
			const parsed = JSON.parse(rawText) as {
				plane?: string;
				accessToken?: string;
				access_token?: string;
				token?: string;
				refreshToken?: string;
				refresh_token?: string;
				expiresAt?: string;
				email?: string;
				user?: { email?: string };
			};
			if (typeof parsed.plane === 'string' && parsed.plane.trim()) {
				if (parsed.plane.trim().toLowerCase() !== plane) continue;
			}
			const accessToken = (parsed.accessToken || parsed.access_token || parsed.token || '').trim();
			const refreshToken = (parsed.refreshToken || parsed.refresh_token || '').trim();
			if (!accessToken) continue;
			if (parsed.expiresAt) {
				const ts = Date.parse(parsed.expiresAt);
				if (Number.isFinite(ts) && ts <= Date.now() + 30_000) continue;
			}
			const rem = jwtSecondsRemaining(accessToken);
			if (rem !== null && rem <= 30 && !refreshToken) continue;
			const email = (parsed.email || parsed.user?.email || '').trim().toLowerCase() || undefined;
			return {
				accessToken,
				refreshToken,
				...(email ? { email } : {}),
				...(parsed.expiresAt ? { expiresAt: parsed.expiresAt } : {})
			};
		} catch {
			// Ignore malformed bridge file
		}
	}
	return null;
}

/**
 * Passive non-secret hint indicating whether valid owner-private `cubi-bridge`
 * session files exist per plane.
 */
export function detectCubiBridgeAvailability(options?: { bridgeDir?: string }): {
	prod: boolean;
	dev: boolean;
} {
	if (!options?.bridgeDir && (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test')) {
		return { prod: false, dev: false };
	}
	return {
		prod: Boolean(readPlaneCubiBridgeCandidate('prod', options?.bridgeDir)),
		dev: Boolean(readPlaneCubiBridgeCandidate('dev', options?.bridgeDir))
	};
}

/**
 * Explicit fail-closed operator import from `~/.config/nexartis-cubi-bridge/session*.json`.
 * Never auto-runs silently on boot, enforces symlink/mode/owner/plane checks, verifies via
 * Sentinel before persisting atomic `0600` session, and initializes with `sources: []` (R1-P0-5).
 */
export async function importCubiBridgeSession(options: {
	plane?: SelectableEnv;
	overwrite?: boolean;
	sessionPath?: string;
	bridgeDir?: string;
	fetchFn?: typeof fetch;
} = {}): Promise<
	| { ok: true; session: PublicDesktopShowrunnerSession }
	| { ok: false; code: string; status: number; message: string; needsReconnect?: boolean }
> {
	const plane: SelectableEnv = options.plane === 'dev' ? 'dev' : 'prod';
	const existing = readStoredDesktopSession(options.sessionPath);
	if (existing && !options.overwrite) {
		return {
			ok: false,
			code: 'session_already_exists',
			status: 409,
			message: 'A Showrunner session already exists; pass overwrite: true to replace it.'
		};
	}

	const candidate = readPlaneCubiBridgeCandidate(plane, options.bridgeDir);
	if (!candidate) {
		return {
			ok: false,
			code: 'cubi_bridge_unavailable',
			status: 404,
			message: `No valid owner-private cubi-bridge session found for ${plane} plane.`
		};
	}

	const fetchFn = options.fetchFn ?? fetch;
	const sentinelApiUrl = `${PLANE_HOSTS[plane].sentinel}/api`;
	const client = new SentinelClient(
		{ apiUrl: sentinelApiUrl, baseUrl: PLANE_HOSTS[plane].showrunner },
		fetchFn
	);

	let accessToken = candidate.accessToken;
	let refreshToken = candidate.refreshToken;
	let verifiedEmail = candidate.email ?? '';

	const rem = jwtSecondsRemaining(accessToken);
	if (rem !== null && rem <= 30 && refreshToken) {
		try {
			const refreshed = await client.refreshToken(refreshToken);
			if ((refreshed.code === 0 || refreshed.success) && refreshed.access_token) {
				accessToken = refreshed.access_token;
				refreshToken = refreshed.refresh_token || refreshToken;
			}
		} catch {
			// Fall through to token validation / fail-closed rejection
		}
	}

	try {
		const validated = (await client.validateToken(accessToken)) as {
			email?: string;
			user?: { email?: string };
		} | null;
		const resolvedEmail = (validated?.email || validated?.user?.email || verifiedEmail)
			.trim()
			.toLowerCase();
		if (!validated || !resolvedEmail || !EMAIL_REGEX.test(resolvedEmail)) {
			return {
				ok: false,
				code: 'cubi_bridge_token_invalid',
				status: 401,
				message: 'Sentinel rejected the cubi-bridge session token.'
			};
		}
		verifiedEmail = resolvedEmail;
	} catch {
		return {
			ok: false,
			code: 'cubi_bridge_verification_failed',
			status: 401,
			message: 'Unable to verify cubi-bridge session token with Sentinel.'
		};
	}

	const now = new Date().toISOString();
	const stored: StoredDesktopShowrunnerSession = {
		schemaVersion: 1,
		plane,
		email: verifiedEmail,
		accessToken,
		refreshToken,
		showrunnerDid: null,
		showrunnerSlug: null,
		showrunnerName: null,
		siteDid: null,
		siteSlug: null,
		siteLabel: null,
		showrunnerBaseUrl: null,
		role: null,
		sources: [],
		connectedAt: now,
		updatedAt: now
	};
	writeStoredDesktopSession(stored, options.sessionPath);
	return { ok: true, session: toPublicDesktopSession(stored) };
}

function purgeExpiredPending(): void {
	const cutoff = Date.now() - PENDING_TTL_MS;
	for (const [id, entry] of pendingLogins.entries()) {
		if (entry.createdAtMs < cutoff) pendingLogins.delete(id);
	}
}

export function resolveDesktopSessionPath(explicitPath?: string): string | null {
	if (explicitPath?.trim()) return resolve(explicitPath.trim());
	const envPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH?.trim();
	if (envPath) return resolve(envPath);
	const dbPath = process.env.MEDIA_STUDIO_DB_PATH?.trim();
	if (dbPath) return join(dirname(resolve(dbPath)), 'showrunner-connection.json');
	// Never read or write the developer machine's default session file inside Vitest
	// unless a test explicitly supplies a path.
	if (process.env.VITEST === 'true' || process.env.NODE_ENV === 'test') {
		return null;
	}
	return resolve(process.cwd(), '.media-studio', 'showrunner-connection.json');
}

export function resolveDesktopIntakeRoot(): string {
	const explicit = process.env.MEDIA_STUDIO_INTAKE_ROOT?.trim();
	if (explicit) return resolve(explicit);
	const artifactRoot = process.env.MEDIA_STUDIO_ARTIFACT_ROOT?.trim();
	if (artifactRoot) return join(dirname(resolve(artifactRoot)), 'intake');
	const dbPath = process.env.MEDIA_STUDIO_DB_PATH?.trim();
	if (dbPath) return join(dirname(resolve(dbPath)), 'intake');
	return resolve(process.cwd(), '.media-studio', 'intake');
}

export function readStoredDesktopSession(
	sessionPath?: string
): StoredDesktopShowrunnerSession | null {
	const target = resolveDesktopSessionPath(sessionPath);
	if (!target || !existsSync(target)) return null;
	try {
		const raw = JSON.parse(readFileSync(target, 'utf8')) as Partial<StoredDesktopShowrunnerSession>;
		if (
			raw.schemaVersion !== 1 ||
			(raw.plane !== 'prod' && raw.plane !== 'dev') ||
			typeof raw.email !== 'string' ||
			typeof raw.accessToken !== 'string' ||
			!raw.accessToken.trim() ||
			typeof raw.refreshToken !== 'string'
		) {
			return null;
		}
		return {
			schemaVersion: 1,
			plane: raw.plane,
			email: raw.email,
			accessToken: raw.accessToken,
			refreshToken: raw.refreshToken,
			showrunnerDid: typeof raw.showrunnerDid === 'string' ? raw.showrunnerDid : null,
			showrunnerSlug: typeof raw.showrunnerSlug === 'string' ? raw.showrunnerSlug : null,
			showrunnerName: typeof raw.showrunnerName === 'string' ? raw.showrunnerName : null,
			siteDid: typeof raw.siteDid === 'string' && raw.siteDid.trim() ? raw.siteDid.trim() : null,
			siteSlug: typeof raw.siteSlug === 'string' ? raw.siteSlug : null,
			siteLabel: typeof raw.siteLabel === 'string' ? raw.siteLabel : null,
			showrunnerBaseUrl: typeof raw.showrunnerBaseUrl === 'string' ? raw.showrunnerBaseUrl : null,
			role: typeof raw.role === 'string' ? raw.role : null,
			sources: Array.isArray(raw.sources)
				? raw.sources
						.map((entry) => sanitizeSource(entry))
						.filter((entry): entry is ConfiguredContentSource => Boolean(entry))
				: undefined,
			connectedAt:
				typeof raw.connectedAt === 'string' ? raw.connectedAt : new Date().toISOString(),
			updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString()
		};
	} catch {
		return null;
	}
}

export function writeStoredDesktopSession(
	session: StoredDesktopShowrunnerSession,
	sessionPath?: string
): string {
	const target = resolveDesktopSessionPath(sessionPath);
	if (!target) {
		throw new Error('desktop_session_path_unavailable');
	}
	const prior = readStoredDesktopSession(sessionPath);
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
	try {
		chmodSync(tmp, 0o600);
	} catch {
		// Best-effort permission tightening on non-POSIX filesystems.
	}
	renameSync(tmp, target);
	// Only clear the reconnect flag when credentials/account actually changed so
	// non-token writes (source edits, DID hydration, discovery) cannot mask expiry.
	const credentialsChanged =
		!prior ||
		prior.plane !== session.plane ||
		prior.email.trim().toLowerCase() !== session.email.trim().toLowerCase() ||
		prior.accessToken !== session.accessToken ||
		prior.refreshToken !== session.refreshToken;
	if (credentialsChanged) {
		clearDesktopSessionNeedsReconnect(session.email, session.plane);
		notifyDesktopSessionChanged();
	}
	return target;
}

export function clearStoredDesktopSession(sessionPath?: string): boolean {
	const existing = readStoredDesktopSession(sessionPath);
	if (existing?.email) clearDesktopSessionNeedsReconnect(existing.email, existing.plane);
	notifyDesktopSessionChanged();
	const target = resolveDesktopSessionPath(sessionPath);
	if (!target || !existsSync(target)) return false;
	rmSync(target, { force: true });
	return true;
}

export function toPublicDesktopSession(
	session: StoredDesktopShowrunnerSession | null
): PublicDesktopShowrunnerSession {
	if (session) {
		const remaining = jwtSecondsRemaining(session.accessToken);
		const expiredWithoutRefresh =
			remaining !== null && remaining <= 0 && !session.refreshToken.trim();
		const needsReconnect =
			expiredWithoutRefresh || isDesktopSessionMarkedExpired(session.email, session.plane);
		return {
			authenticated: true,
			connected: Boolean(session.showrunnerBaseUrl),
			plane: session.plane,
			email: session.email,
			showrunnerDid: session.showrunnerDid,
			showrunnerSlug: session.showrunnerSlug,
			showrunnerName: session.showrunnerName,
			siteDid: session.siteDid ?? null,
			siteSlug: session.siteSlug,
			siteLabel: session.siteLabel,
			showrunnerBaseUrl: session.showrunnerBaseUrl,
			role: session.role,
			sources: resolveConfiguredSources(session),
			connectedAt: session.connectedAt,
			updatedAt: session.updatedAt,
			needsReconnect,
			sessionSource: 'desktop-store'
		};
	}

	// Detect explicit env-var automation sessions cleanly without leaking secrets.
	const envUrl = process.env.SHOWRUNNER_BASE_URL?.trim() || null;
	const hasEnvCreds = Boolean(
		process.env.SHOWRUNNER_COOKIE_HEADER?.trim() || process.env.SHOWRUNNER_STORAGE_STATE?.trim()
	);
	if (envUrl && hasEnvCreds) {
		let host = envUrl;
		try {
			host = new URL(envUrl).host;
		} catch {
			// keep raw
		}
		return {
			authenticated: true,
			connected: true,
			plane: resolveOriginPlane(envUrl),
			email: null,
			showrunnerDid: null,
			showrunnerSlug: host,
			showrunnerName: host,
			siteDid: null,
			siteSlug: null,
			siteLabel: host,
			showrunnerBaseUrl: envUrl,
			role: null,
			sources: [
				{
					id: `showrunner:${host}`,
					type: 'showrunner',
					name: host,
					baseUrl: envUrl.replace(/\/+$/u, ''),
					slug: host,
					showrunnerDid: null,
					enabled: true,
					autoDownload: true,
					accessStatus: 'verified',
					lastCheckedAt: null,
					itemCount: null
				}
			],
			connectedAt: null,
			updatedAt: null,
			sessionSource: 'env'
		};
	}

	return {
		authenticated: false,
		connected: false,
		plane: null,
		email: null,
		showrunnerDid: null,
		showrunnerSlug: null,
		showrunnerName: null,
		siteDid: null,
		siteSlug: null,
		siteLabel: null,
		showrunnerBaseUrl: null,
		role: null,
		sources: [],
		connectedAt: null,
		updatedAt: null,
		sessionSource: 'none'
	};
}

export function validateDesktopShowrunnerUrl(
	raw: string
): { ok: true; origin: string; host: string } | { ok: false; message: string } {
	const trimmed = raw.trim();
	if (!trimmed) {
		return { ok: false, message: 'Showrunner URL is required.' };
	}
	const withScheme = /^https?:\/\//iu.test(trimmed) ? trimmed : `https://${trimmed}`;
	let parsed: URL;
	try {
		parsed = new URL(withScheme);
	} catch {
		return { ok: false, message: 'Enter a valid Showrunner URL (for example https://musicvideoshow.ai).' };
	}
	if (parsed.username || parsed.password || parsed.search || parsed.hash) {
		return { ok: false, message: 'Showrunner URL must not contain credentials, query strings, or fragments.' };
	}
	const isLoopback =
		parsed.hostname === 'localhost' ||
		parsed.hostname === '127.0.0.1' ||
		parsed.hostname === '[::1]';
	if (parsed.protocol !== 'https:' && !(isLoopback && parsed.protocol === 'http:')) {
		return { ok: false, message: 'Showrunner URL must use https://' };
	}
	if (!isLoopback) {
		const validated = validateSiteOrigin(parsed.origin);
		if (!validated.ok) return { ok: false, message: validated.message };
		return { ok: true, origin: validated.origin, host: validated.host };
	}
	return { ok: true, origin: parsed.origin, host: parsed.host.toLowerCase() };
}

export function buildDesktopAuthHeaders(
	session: StoredDesktopShowrunnerSession,
	options?: { includeCookie?: boolean }
): Record<string, string> {
	// Bearer-only on Showrunner/Gateway API calls: avoids core-cubi-showrunner-v2
	// same-origin CSRF rejections (which trigger whenever a session cookie is sent
	// without Origin) and prevents parallel requests from racing on single-use
	// refresh_token rotation. Pass `{ includeCookie: true }` only for endpoints
	// that still require the `access_token` cookie (e.g. ocmeco.org).
	const headers: Record<string, string> = {
		accept: 'application/json',
		authorization: `Bearer ${session.accessToken}`
	};
	if (options?.includeCookie) {
		headers.cookie = buildDesktopCookieHeader(session);
	}
	return headers;
}

export function buildDesktopCookieHeader(session: StoredDesktopShowrunnerSession): string {
	// Never emit the single-use refresh_token in cookie headers; refreshes are
	// serialized exclusively through refreshDesktopShowrunnerTokens (F-03).
	return `access_token=${session.accessToken}`;
}

/**
 * When a Showrunner server refreshes an expiring session in-flight, it returns
 * rotated `access_token` / `refresh_token` cookies via `Set-Cookie` (single-use
 * refresh rotation). Persist those immediately so long multi-gigabyte download
 * batches never lose session continuity.
 */
export function absorbDesktopSetCookieRotation(
	response: Response,
	current: StoredDesktopShowrunnerSession,
	sessionPath?: string
): StoredDesktopShowrunnerSession {
	const setCookies =
		typeof response.headers.getSetCookie === 'function'
			? response.headers.getSetCookie()
			: (() => {
					const single = response.headers.get('set-cookie');
					return single ? [single] : [];
				})();
	if (!setCookies.length) return current;

	let nextAccess = current.accessToken;
	let nextRefresh = current.refreshToken;
	let changed = false;

	for (const header of setCookies) {
		const firstPair = header.split(';')[0]?.trim() ?? '';
		const eq = firstPair.indexOf('=');
		if (eq <= 0) continue;
		const name = firstPair.slice(0, eq).trim();
		const value = firstPair.slice(eq + 1).trim();
		if (!value) continue;
		if (name === 'access_token' && value !== nextAccess) {
			nextAccess = value;
			changed = true;
		} else if (name === 'refresh_token' && value !== nextRefresh) {
			nextRefresh = value;
			changed = true;
		}
	}

	if (!changed) return current;
	const diskLatest = readStoredDesktopSession(sessionPath);
	const base =
		diskLatest &&
		diskLatest.email.toLowerCase() === current.email.toLowerCase() &&
		diskLatest.plane === current.plane
			? diskLatest
			: current;
	const updated: StoredDesktopShowrunnerSession = {
		...base,
		accessToken: nextAccess,
		refreshToken: nextRefresh,
		updatedAt: new Date().toISOString()
	};
	try {
		writeStoredDesktopSession(updated, sessionPath);
	} catch {
		// Best-effort persistence; caller still receives updated in-memory tokens.
	}
	return updated;
}

export function jwtSecondsRemaining(token: string): number | null {
	try {
		const parts = token.split('.');
		if (parts.length < 2) return null;
		const payloadJson = Buffer.from(parts[1], 'base64url').toString('utf8');
		const payload = JSON.parse(payloadJson) as { exp?: unknown };
		if (typeof payload.exp !== 'number' || !Number.isFinite(payload.exp)) return null;
		return payload.exp - Math.floor(Date.now() / 1000);
	} catch {
		return null;
	}
}

/**
 * Single-flight serialized Sentinel token refresh.
 * Sentinel refresh tokens are single-use; serializing concurrent refreshes prevents
 * multi-source polling or concurrent downloads from invalidating the active session.
 */
export async function refreshDesktopShowrunnerTokens(options: {
	session?: StoredDesktopShowrunnerSession | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
} = {}): Promise<
	| { ok: true; session: StoredDesktopShowrunnerSession }
	| { ok: false; code: string; message: string }
> {
	const lockKey = resolveDesktopSessionPath(options.sessionPath) ?? '__default__';
	const inFlight = inFlightRefreshes.get(lockKey);
	if (inFlight) return inFlight;

	const run = (async (): Promise<
		| { ok: true; session: StoredDesktopShowrunnerSession }
		| { ok: false; code: string; message: string }
	> => {
		// Always re-read latest disk session inside lock in case a peer just rotated it
		const diskLatest = readStoredDesktopSession(options.sessionPath);
		const current = diskLatest ?? options.session ?? null;
		if (!current) {
			return {
				ok: false,
				code: 'showrunner_auth_required',
				message: 'No desktop Showrunner session is connected.'
			};
		}
		if (!current.refreshToken.trim()) {
			markDesktopSessionNeedsReconnect(current.email, current.plane);
			return {
				ok: false,
				code: 'showrunner_refresh_missing',
				message: 'Paired session has no refresh token; please re-pair from your Showrunner site.'
			};
		}
		// If disk already has a fresher token than the stale caller passed in, reuse it!
		if (
			diskLatest &&
			options.session &&
			diskLatest.accessToken !== options.session.accessToken
		) {
			const remaining = jwtSecondsRemaining(diskLatest.accessToken);
			if (remaining === null || remaining > 120) {
				return { ok: true, session: diskLatest };
			}
		}

		const sentinelApiUrl = `${PLANE_HOSTS[current.plane].sentinel}/api`;
		const baseUrl = current.showrunnerBaseUrl ?? PLANE_HOSTS[current.plane].showrunner;
		const client = new SentinelClient({ apiUrl: sentinelApiUrl, baseUrl }, options.fetchFn ?? fetch);
		try {
			const result = await client.refreshToken(current.refreshToken);
			if ((result.code === 0 || result.success) && result.access_token) {
				const next: StoredDesktopShowrunnerSession = {
					...current,
					accessToken: result.access_token,
					refreshToken: result.refresh_token || current.refreshToken,
					updatedAt: new Date().toISOString()
				};
				writeStoredDesktopSession(next, options.sessionPath);
				return { ok: true, session: next };
			}
			markDesktopSessionNeedsReconnect(current.email, current.plane);
			return {
				ok: false,
				code: 'showrunner_refresh_expired',
				message: 'Your Showrunner session expired. Sign in again to reconnect.'
			};
		} catch (error) {
			const message =
				error instanceof Error ? error.message : 'Unable to refresh Showrunner session.';
			const remaining = jwtSecondsRemaining(current.accessToken);
			const isTransientNetwork = /timeout|abort|econn|enotfound|eai_again|fetch failed|network/iu.test(
				message
			);
			if (
				/\b(400|401|403)\b|unauthori|expired|invalid|revoked/iu.test(message) ||
				(remaining !== null && remaining <= 0 && !isTransientNetwork)
			) {
				markDesktopSessionNeedsReconnect(current.email, current.plane);
			}
			return {
				ok: false,
				code: 'showrunner_refresh_failed',
				message
			};
		}
	})();

	inFlightRefreshes.set(lockKey, run);
	try {
		return await run;
	} finally {
		if (inFlightRefreshes.get(lockKey) === run) {
			inFlightRefreshes.delete(lockKey);
		}
	}
}

/**
 * Proactively refresh the desktop Sentinel JWT when expiring within `minTtlSeconds`
 * so parallel multi-source polling never races on mid-flight token rotation.
 */
export async function ensureFreshDesktopSession(options: {
	session?: StoredDesktopShowrunnerSession | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
	minTtlSeconds?: number;
} = {}): Promise<
	| { ok: true; session: StoredDesktopShowrunnerSession }
	| { ok: false; code: string; message: string }
> {
	const current = options.session ?? readStoredDesktopSession(options.sessionPath);
	if (!current) {
		return {
			ok: false,
			code: 'showrunner_auth_required',
			message: 'No desktop Showrunner session is connected.'
		};
	}
	const minTtl = options.minTtlSeconds ?? 300;
	const remaining = jwtSecondsRemaining(current.accessToken);
	if (remaining !== null && remaining <= minTtl) {
		return refreshDesktopShowrunnerTokens({
			session: current,
			sessionPath: options.sessionPath,
			fetchFn: options.fetchFn
		});
	}
	return { ok: true, session: current };
}

function isLegacyOrMissingProdDid(did: string | null | undefined): boolean {
	if (!did || !did.trim()) return true;
	const parsed = parseOcmeWebvhDid(did);
	return parsed !== null && (!parsed.isScidFirst || parsed.domain === LEGACY_PROD_DID_DOMAIN);
}

/**
 * Best-effort upgrade for persisted legacy desktop sessions that lack `siteDid`
 * or carry a legacy SCID-less `prod.ocmeregistry.com` Showrunner/Site DID
 * (including matching primary entries in `sources[]`).
 * Kept separate from the Sentinel single-flight token refresh mutex so a slow
 * tenant probe never stalls concurrent token refreshes.
 */
export async function hydrateLegacyDesktopSessionDid(options: {
	session?: StoredDesktopShowrunnerSession | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
} = {}): Promise<StoredDesktopShowrunnerSession | null> {
	const current = options.session ?? readStoredDesktopSession(options.sessionPath);
	if (!current || !current.showrunnerBaseUrl) return current;
	const origin = current.showrunnerBaseUrl.replace(/\/+$/u, '');
	const originLower = origin.toLowerCase();
	const primarySourceNeedsUpgrade = (current.sources ?? []).some(
		(s) =>
			s.type === 'showrunner' &&
			s.baseUrl.replace(/\/+$/u, '').toLowerCase() === originLower &&
			isLegacyOrMissingProdDid(s.showrunnerDid)
	);
	const needsUpgrade =
		isLegacyOrMissingProdDid(current.siteDid) ||
		isLegacyOrMissingProdDid(current.showrunnerDid) ||
		primarySourceNeedsUpgrade;
	if (!needsUpgrade) return current;
	try {
		const { fetchShowrunnerBinding } = await import('./showrunner-binding');
		const binding = await fetchShowrunnerBinding({
			baseUrl: origin,
			accessToken: current.accessToken,
			fetchFn: options.fetchFn ?? fetch,
			allowedOrigins: [origin],
			timeoutMs: 4_000
		});
		if (!binding.ok || !binding.binding.authenticated) return current;
		const nextDid = binding.binding.did?.trim() || current.showrunnerDid;
		const nextSiteDid = binding.binding.siteDid?.trim() || current.siteDid || null;
		const nextRole = binding.binding.role ?? current.role;
		// Re-read disk right before persisting so tokens rotated during the 4s
		// /api/session-binding probe are never overwritten with stale values.
		const diskLatest = readStoredDesktopSession(options.sessionPath);
		const base =
			diskLatest &&
			diskLatest.email.toLowerCase() === current.email.toLowerCase() &&
			diskLatest.plane === current.plane
				? diskLatest
				: current;
		let sourcesChanged = false;
		const nextSources = base.sources
			? base.sources.map((s) => {
					if (
						nextDid &&
						s.type === 'showrunner' &&
						s.baseUrl.replace(/\/+$/u, '').toLowerCase() === originLower &&
						s.showrunnerDid !== nextDid
					) {
						sourcesChanged = true;
						return { ...s, showrunnerDid: nextDid };
					}
					return s;
				})
			: undefined;
		if (
			nextDid === base.showrunnerDid &&
			nextSiteDid === (base.siteDid ?? null) &&
			nextRole === base.role &&
			!sourcesChanged
		) {
			return base;
		}
		const updated: StoredDesktopShowrunnerSession = {
			...base,
			showrunnerDid: nextDid,
			siteDid: nextSiteDid,
			siteSlug: base.siteSlug || extractSiteSlugFromDid(nextSiteDid),
			role: nextRole,
			...(nextSources !== undefined ? { sources: nextSources } : {}),
			updatedAt: new Date().toISOString()
		};
		try {
			writeStoredDesktopSession(updated, options.sessionPath);
		} catch {
			// Best-effort persistence; return upgraded in-memory session regardless.
		}
		return updated;
	} catch {
		return current;
	}
}

export async function startDesktopSentinelLogin(input: {
	email: string;
	plane?: SelectableEnv;
	customShowrunnerUrl?: string | null;
	fetchFn?: typeof fetch;
}): Promise<
	| {
			ok: true;
			pendingId: string;
			plane: SelectableEnv;
			email: string;
			pollReady: boolean;
			message: string;
	  }
	| { ok: false; code: string; status: number; message: string }
> {
	purgeExpiredPending();
	const email = input.email.trim();
	if (!email || email.length > 254 || !EMAIL_REGEX.test(email)) {
		return {
			ok: false,
			code: 'invalid_email',
			status: 400,
			message: 'Enter a valid work email address.'
		};
	}
	const plane: SelectableEnv = input.plane === 'dev' ? 'dev' : 'prod';
	let customShowrunnerUrl: string | null = null;
	if (input.customShowrunnerUrl && input.customShowrunnerUrl.trim()) {
		const validated = validateDesktopShowrunnerUrl(input.customShowrunnerUrl);
		if (!validated.ok) {
			return {
				ok: false,
				code: 'invalid_showrunner_url',
				status: 400,
				message: validated.message
			};
		}
		customShowrunnerUrl = validated.origin;
	}

	const sentinelApiUrl = `${PLANE_HOSTS[plane].sentinel}/api`;
	const baseUrl = customShowrunnerUrl ?? PLANE_HOSTS[plane].showrunner;
	const client = new SentinelClient({ apiUrl: sentinelApiUrl, baseUrl }, input.fetchFn ?? fetch);

	try {
		const result = await client.startLogin(email, { rememberMe: true });
		if (!((result.code === 0 || result.success) && result.transactionId && result.clientToken)) {
			return {
				ok: false,
				code: 'sentinel_start_failed',
				status: 502,
				message:
					(result as { message?: string; error?: string }).message ??
					(result as { error?: string }).error ??
					'Sentinel did not issue a login transaction. Check the email and environment.'
			};
		}
		const id = randomUUID();
		pendingLogins.set(id, {
			id,
			plane,
			email,
			sentinelApiUrl,
			baseUrl,
			customShowrunnerUrl,
			transactionId: result.transactionId,
			clientToken: result.clientToken,
			createdAtMs: Date.now()
		});
		return {
			ok: true,
			pendingId: id,
			plane,
			email,
			pollReady: true,
			message: `Magic link sent to ${email}. Click the link in your email using your regular browser — Media Studio will connect automatically.`
		};
	} catch (error) {
		return {
			ok: false,
			code: 'sentinel_unreachable',
			status: 502,
			message:
				error instanceof Error
					? `Could not reach Sentinel (${error.message}).`
					: 'Could not reach Sentinel sign-in service.'
		};
	}
}

export async function listDesktopShowrunners(options: {
	session?: StoredDesktopShowrunnerSession | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
} = {}): Promise<
	| {
			ok: true;
			plane: SelectableEnv;
			showrunners: DirectoryShowrunner[];
			coverage: { total: number; addressable: number; listed: number };
			note: string;
	  }
	| { ok: false; code: string; status: number; message: string }
> {
	let session = options.session ?? readStoredDesktopSession(options.sessionPath);
	if (!session) {
		return {
			ok: false,
			code: 'showrunner_auth_required',
			status: 401,
			message: 'Sign in with Sentinel before loading the Showrunner directory.'
		};
	}
	const fetchFn = options.fetchFn ?? fetch;
	const gatewayOrigin = PLANE_HOSTS[session.plane].gateway;
	const allowedOrigins = [gatewayOrigin];
	const { fetchShowrunnerCatalog } = await import('./showrunner-binding');

	const fetchOnce = async (accessToken: string) =>
		Promise.all([
			fetchShowrunnerDirectory({
				baseUrl: gatewayOrigin,
				accessToken,
				fetchFn,
				allowedOrigins
			}),
			fetchShowrunnerCatalog({
				baseUrl: gatewayOrigin,
				accessToken,
				fetchFn,
				allowedOrigins
			})
		]);

	let [directoryResult, catalogResult] = await fetchOnce(session.accessToken);
	if (
		(!directoryResult.ok && directoryResult.status === 401) ||
		(!catalogResult.ok && catalogResult.status === 401)
	) {
		const refreshed = await refreshDesktopShowrunnerTokens({
			session,
			sessionPath: options.sessionPath,
			fetchFn
		});
		if (refreshed.ok) {
			session = refreshed.session;
			[directoryResult, catalogResult] = await fetchOnce(session.accessToken);
		}
	}

	if (!directoryResult.ok) {
		if (directoryResult.status === 401) {
			markDesktopSessionNeedsReconnect(session.email, session.plane);
		}
		return {
			ok: false,
			code: directoryResult.class,
			status: directoryResult.status,
			...(directoryResult.status === 401 ? { needsReconnect: true } : {}),
			message: directoryResult.message
		};
	}
	if (!catalogResult.ok) {
		if (catalogResult.status === 401) {
			markDesktopSessionNeedsReconnect(session.email, session.plane);
		}
		return {
			ok: false,
			code: catalogResult.class,
			status: catalogResult.status,
			...(catalogResult.status === 401 ? { needsReconnect: true } : {}),
			message: catalogResult.message
		};
	}

	const merged = mergeShowrunnerDirectory(directoryResult.rows, catalogResult.rows);
	return {
		ok: true,
		plane: session.plane,
		showrunners: merged.showrunners,
		coverage: merged.coverage,
		note: merged.note
	};
}

export function resolveOriginPlane(origin: string): SelectableEnv {
	try {
		const parsed = new URL(origin);
		const host = parsed.hostname.toLowerCase();
		if (
			host === 'localhost' ||
			host === '127.0.0.1' ||
			host === '::1' ||
			host === '[::1]' ||
			host.startsWith('dev.') ||
			host.includes('.dev.') ||
			host.includes('-dev.') ||
			host.endsWith('.cubicubes.ai') ||
			PLANE_ORIGINS.dev.has(parsed.origin)
		) {
			return 'dev';
		}
	} catch {
		// Unparseable origin conservatively defaults to prod
	}
	return 'prod';
}

export async function selectDesktopShowrunner(input: {
	showrunnerBaseUrl: string;
	showrunnerDid?: string | null;
	showrunnerSlug?: string | null;
	showrunnerName?: string | null;
	siteDid?: string | null;
	siteSlug?: string | null;
	siteLabel?: string | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
}): Promise<
	| { ok: true; session: PublicDesktopShowrunnerSession }
	| { ok: false; code: string; status: number; message: string; needsReconnect?: boolean }
> {
	let session = readStoredDesktopSession(input.sessionPath);
	if (!session) {
		return {
			ok: false,
			code: 'showrunner_auth_required',
			status: 401,
			message: 'Sign in with Sentinel before connecting to a Showrunner.'
		};
	}
	const validated = validateDesktopShowrunnerUrl(input.showrunnerBaseUrl);
	if (!validated.ok) {
		return {
			ok: false,
			code: 'invalid_showrunner_url',
			status: 400,
			message: validated.message
		};
	}
	const targetPlane = resolveOriginPlane(validated.origin);
	if (targetPlane !== session.plane) {
		return {
			ok: false,
			code: 'plane_mismatch',
			status: 400,
			message: `Session plane (${session.plane}) does not match Showrunner host ${validated.host}.`
		};
	}

	const fetchFn = input.fetchFn ?? fetch;
	let verifiedRole: string | null = null;
	let resolvedDid = input.showrunnerDid ?? null;
	let resolvedSiteDid = input.siteDid?.trim() || null;
	const { fetchShowrunnerBinding } = await import('./showrunner-binding');

	// First try the canonical /api/session-binding endpoint (bearer auth).
	const probeBinding = async (current: StoredDesktopShowrunnerSession) =>
		fetchShowrunnerBinding({
			baseUrl: validated.origin,
			accessToken: current.accessToken,
			fetchFn,
			allowedOrigins: [validated.origin]
		});

	let binding = await probeBinding(session);
	if (!binding.ok && binding.status === 401) {
		const refreshed = await refreshDesktopShowrunnerTokens({
			session,
			sessionPath: input.sessionPath,
			fetchFn
		});
		if (refreshed.ok) {
			session = refreshed.session;
			binding = await probeBinding(session);
		}
	}

	if (binding.ok) {
		const isMember =
			binding.binding.membershipStatus === 'active' || binding.binding.ownerFallback;
		if (!isMember) {
			return {
				ok: false,
				code: 'membership_denied',
				status: 403,
				message: `Your account (${session.email}) does not have active producer membership on ${validated.host}.`
			};
		}
		verifiedRole = binding.binding.role ?? (binding.binding.ownerFallback ? 'owner' : 'member');
		resolvedDid = binding.binding.did?.trim() || resolvedDid;
		resolvedSiteDid = binding.binding.siteDid?.trim() || resolvedSiteDid;
	} else if (binding.status === 401) {
		markDesktopSessionNeedsReconnect(session.email, session.plane);
		return {
			ok: false,
			code: 'showrunner_auth_required',
			status: 401,
			needsReconnect: true,
			message: 'Your Showrunner session expired. Sign in again to reconnect.'
		};
	} else if (binding.status === 403) {
		return {
			ok: false,
			code: 'membership_denied',
			status: 403,
			message: `Your account (${session.email}) was not authorized by ${validated.host}.`
		};
	} else if (binding.status === 404 || binding.status === 405) {
		// Older or custom Showrunner deployments that do not expose /api/session-binding yet.
		try {
			const verifyRes = await fetchFn(
				`${validated.origin}/api/showrunner/content/list?limit=1`,
				{
					headers: {
						accept: 'application/json',
						authorization: `Bearer ${session.accessToken}`
					},
					redirect: 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(8000)
				}
			);
			if (verifyRes.status === 401) {
				markDesktopSessionNeedsReconnect(session.email, session.plane);
				return {
					ok: false,
					code: 'showrunner_auth_required',
					status: 401,
					needsReconnect: true,
					message: 'Your Showrunner session expired. Sign in again to reconnect.'
				};
			}
			if (verifyRes.status === 403) {
				return {
					ok: false,
					code: 'membership_denied',
					status: 403,
					message: `Your account (${session.email}) was not authorized by ${validated.host}.`
				};
			}
			if (!verifyRes.ok) {
				return {
					ok: false,
					code: 'showrunner_unreachable',
					status: 502,
					message: `${validated.host} returned HTTP ${verifyRes.status} while verifying access.`
				};
			}
		} catch (error) {
			return {
				ok: false,
				code: 'showrunner_unreachable',
				status: 502,
				message:
					error instanceof Error
						? `Could not reach ${validated.host}: ${error.message}`
						: `Could not reach ${validated.host}.`
			};
		}
	} else {
		return {
			ok: false,
			code: binding.class || 'showrunner_unreachable',
			status: 502,
			message: binding.message || `Could not verify access to ${validated.host}.`
		};
	}

	const now = new Date().toISOString();
	const resolvedSiteSlug = input.siteSlug?.trim() || extractSiteSlugFromDid(resolvedSiteDid) || null;
	const diskLatest = readStoredDesktopSession(input.sessionPath);
	const base =
		diskLatest &&
		diskLatest.email.toLowerCase() === session.email.toLowerCase() &&
		diskLatest.plane === session.plane
			? diskLatest
			: session;
	const updated: StoredDesktopShowrunnerSession = {
		...base,
		showrunnerDid: resolvedDid,
		showrunnerSlug: input.showrunnerSlug ?? validated.host,
		showrunnerName: input.showrunnerName?.trim() || validated.host,
		siteDid: resolvedSiteDid,
		siteSlug: resolvedSiteSlug,
		siteLabel: input.siteLabel ?? validated.host,
		showrunnerBaseUrl: validated.origin,
		role: verifiedRole,
		updatedAt: now
	};
	writeStoredDesktopSession(updated, input.sessionPath);
	return { ok: true, session: toPublicDesktopSession(updated) };
}

export async function pollDesktopSentinelLogin(input: {
	pendingId: string;
	sessionPath?: string;
	fetchFn?: typeof fetch;
}): Promise<
	| {
			ok: true;
			status: 'pending' | 'expired' | 'completed';
			session?: PublicDesktopShowrunnerSession;
			showrunners?: DirectoryShowrunner[];
			directoryNote?: string;
			message?: string;
	  }
	| { ok: false; code: string; status: number; message: string }
> {
	purgeExpiredPending();
	const pending = pendingLogins.get(input.pendingId);
	if (!pending) {
		return {
			ok: true,
			status: 'expired',
			message: 'This sign-in request expired. Send a fresh magic link.'
		};
	}

	const fetchFn = input.fetchFn ?? fetch;
	const client = new SentinelClient(
		{ apiUrl: pending.sentinelApiUrl, baseUrl: pending.baseUrl },
		fetchFn
	);

	try {
		const polled = await client.pollStatus(pending.transactionId, pending.clientToken);
		if (!(polled.code === 0 || polled.success)) {
			return {
				ok: false,
				code: 'sentinel_poll_failed',
				status: 400,
				message: 'Could not check sign-in status with Sentinel.'
			};
		}
		if (polled.status === 'pending') {
			return { ok: true, status: 'pending' };
		}
		if (polled.status !== 'completed') {
			pendingLogins.delete(pending.id);
			return {
				ok: true,
				status: 'expired',
				message: 'The magic link expired before it was confirmed. Send a new one.'
			};
		}

		const claimed = await client.claimTokens(pending.transactionId, pending.clientToken);
		pendingLogins.delete(pending.id);

		if (
			!(
				(claimed.code === 0 || claimed.success) &&
				claimed.access_token &&
				claimed.refresh_token
			)
		) {
			return {
				ok: false,
				code: 'sentinel_claim_failed',
				status: 400,
				message: 'Sign-in was approved, but tokens could not be claimed. Try sending a fresh link.'
			};
		}

		const existing = readStoredDesktopSession(input.sessionPath);
		const keepSelection =
			!pending.customShowrunnerUrl &&
			existing &&
			existing.plane === pending.plane &&
			existing.email.toLowerCase() === pending.email.toLowerCase();

		const now = new Date().toISOString();
		const stored: StoredDesktopShowrunnerSession = {
			schemaVersion: 1,
			plane: pending.plane,
			email: pending.email,
			accessToken: claimed.access_token,
			refreshToken: claimed.refresh_token,
			showrunnerDid: keepSelection ? existing.showrunnerDid : null,
			showrunnerSlug: keepSelection ? existing.showrunnerSlug : null,
			showrunnerName: keepSelection ? existing.showrunnerName : null,
			siteDid: keepSelection ? (existing.siteDid ?? null) : null,
			siteSlug: keepSelection ? existing.siteSlug : null,
			siteLabel: keepSelection ? existing.siteLabel : null,
			showrunnerBaseUrl: keepSelection ? existing.showrunnerBaseUrl : null,
			role: keepSelection ? existing.role : null,
			sources: keepSelection ? existing.sources : undefined,
			connectedAt: keepSelection ? existing.connectedAt : now,
			updatedAt: now
		};
		writeStoredDesktopSession(stored, input.sessionPath);

		// If the user explicitly supplied a custom Showrunner URL, bind immediately.
		if (pending.customShowrunnerUrl) {
			const selected = await selectDesktopShowrunner({
				showrunnerBaseUrl: pending.customShowrunnerUrl,
				sessionPath: input.sessionPath,
				fetchFn
			});
			if (selected.ok) {
				return {
					ok: true,
					status: 'completed',
					session: selected.session,
					message: `Connected to ${selected.session.showrunnerName ?? pending.customShowrunnerUrl}.`
				};
			}
		}

		// Load the fleet directory so the operator can pick their Showrunner immediately.
		const directory = await listDesktopShowrunners({
			session: stored,
			sessionPath: input.sessionPath,
			fetchFn
		});

		return {
			ok: true,
			status: 'completed',
			session: toPublicDesktopSession(stored),
			showrunners: directory.ok ? directory.showrunners : [],
			directoryNote: directory.ok ? directory.note : directory.message,
			message: `Signed in as ${pending.email}. Choose your Showrunner to start syncing.`
		};
	} catch (error) {
		return {
			ok: false,
			code: 'sentinel_poll_error',
			status: 502,
			message:
				error instanceof Error
					? `Sentinel check failed: ${error.message}`
					: 'Sentinel check failed.'
		};
	}
}

export function upsertDesktopContentSource(input: {
	id?: string;
	type: ContentSourceType;
	name?: string;
	baseUrl: string;
	slug?: string;
	showrunnerDid?: string | null;
	enabled?: boolean;
	autoDownload?: boolean;
	tags?: string[];
	includeAllOriginUploads?: boolean;
	sessionPath?: string;
}):
	| { ok: true; session: PublicDesktopShowrunnerSession; source: ConfiguredContentSource }
	| { ok: false; code: string; status: number; message: string } {
	const current = readStoredDesktopSession(input.sessionPath);
	if (!current) {
		return {
			ok: false,
			code: 'showrunner_auth_required',
			status: 401,
			message: 'Sign in with Sentinel before configuring content sources.'
		};
	}

	const validated = validateDesktopShowrunnerUrl(input.baseUrl);
	if (!validated.ok) {
		return { ok: false, code: 'invalid_source_url', status: 400, message: validated.message };
	}
	if (resolveOriginPlane(validated.origin) !== current.plane) {
		return {
			ok: false,
			code: 'source_plane_mismatch',
			status: 400,
			message: `Cannot attach ${validated.host} (${resolveOriginPlane(validated.origin)}) to a ${current.plane} Sentinel session.`
		};
	}

	const existingList = resolveConfiguredSources(current);
	const normalizedUrl = validated.origin.replace(/\/+$/u, '');
	const matchIdx = existingList.findIndex(
		(s) =>
			(input.id && s.id === input.id) || s.baseUrl.toLowerCase() === normalizedUrl.toLowerCase()
	);
	const prior = matchIdx >= 0 ? existingList[matchIdx] : null;
	const slug =
		input.slug?.trim() ||
		prior?.slug ||
		(input.type === 'ocmeco' ? 'ocmeco' : validated.host);
	const id = input.id?.trim() || prior?.id || (input.type === 'ocmeco' ? 'ocmeco' : `showrunner:${slug}`);

	const nextSource: ConfiguredContentSource = {
		id,
		type: input.type,
		name: input.name?.trim() || prior?.name || validated.host,
		baseUrl: normalizedUrl,
		slug,
		showrunnerDid: input.showrunnerDid !== undefined ? input.showrunnerDid : (prior?.showrunnerDid ?? null),
		enabled: input.enabled !== undefined ? input.enabled : (prior?.enabled ?? true),
		autoDownload: input.autoDownload !== undefined ? input.autoDownload : (prior?.autoDownload ?? true),
		tags: input.tags !== undefined ? sanitizeTags(input.tags) : (prior?.tags ?? []),
		...(input.type === 'ocmeco'
			? {
					includeAllOriginUploads:
						input.includeAllOriginUploads !== undefined
							? Boolean(input.includeAllOriginUploads)
							: Boolean(prior?.includeAllOriginUploads)
				}
			: {}),
		accessStatus: prior?.accessStatus ?? 'unknown',
		lastCheckedAt: prior?.lastCheckedAt ?? null,
		itemCount: prior?.itemCount ?? null
	};

	const nextSources =
		matchIdx >= 0
			? existingList.map((s, idx) => (idx === matchIdx ? nextSource : s))
			: [...existingList, nextSource];

	const updated: StoredDesktopShowrunnerSession = {
		...current,
		sources: nextSources,
		updatedAt: new Date().toISOString()
	};
	writeStoredDesktopSession(updated, input.sessionPath);
	return { ok: true, session: toPublicDesktopSession(updated), source: nextSource };
}

export function removeDesktopContentSource(
	sourceId: string,
	sessionPath?: string
):
	| { ok: true; session: PublicDesktopShowrunnerSession }
	| { ok: false; code: string; status: number; message: string } {
	const current = readStoredDesktopSession(sessionPath);
	if (!current) {
		return {
			ok: false,
			code: 'showrunner_auth_required',
			status: 401,
			message: 'Sign in with Sentinel first.'
		};
	}
	const sources = resolveConfiguredSources(current).filter((s) => s.id !== sourceId);
	const updated: StoredDesktopShowrunnerSession = {
		...current,
		sources,
		updatedAt: new Date().toISOString()
	};
	writeStoredDesktopSession(updated, sessionPath);
	return { ok: true, session: toPublicDesktopSession(updated) };
}

/**
 * Probe the RIC Gateway Showrunner directory + OCME Registry (ocmeco.org) with
 * the producer's Sentinel session to discover EVERY Showrunner they have producer
 * access to, and optionally auto-enable all accessible sources in one click.
 */
export async function discoverAccessibleShowrunners(options: {
	autoEnableAccessible?: boolean;
	sessionPath?: string;
	fetchFn?: typeof fetch;
} = {}): Promise<
	| {
			ok: true;
			session: PublicDesktopShowrunnerSession;
			discovered: ConfiguredContentSource[];
			accessibleCount: number;
			checkedCount: number;
	  }
	| { ok: false; code: string; status: number; message: string }
> {
	const fetchFn = options.fetchFn ?? fetch;
	const fresh = await ensureFreshDesktopSession({
		sessionPath: options.sessionPath,
		fetchFn
	});
	if (!fresh.ok) {
		return { ok: false, code: fresh.code, status: 401, message: fresh.message };
	}

	let session = fresh.session;
	const dir = await listDesktopShowrunners({
		session,
		sessionPath: options.sessionPath,
		fetchFn
	});
	if (!dir.ok) {
		return { ok: false, code: dir.code, status: dir.status, message: dir.message };
	}

	// Re-read latest session in case directory check refreshed tokens
	session = readStoredDesktopSession(options.sessionPath) ?? session;
	const existing = resolveConfiguredSources(session);
	const existingByUrl = new Map(existing.map((s) => [s.baseUrl.toLowerCase(), s]));
	const existingById = new Map(existing.map((s) => [s.id, s]));
	const existingBySlug = new Map(
		existing
			.filter((s) => s.type === 'showrunner' && Boolean(s.slug))
			.map((s) => [s.slug.toLowerCase(), s])
	);
	const matchedExistingIds = new Set<string>();
	const now = new Date().toISOString();
	const autoEnable = options.autoEnableAccessible === true;
	let saw401 = false;

	const probed: ConfiguredContentSource[] = [];

	// 1. Probe OCME Registry (ocmeco.org) — requires `access_token` cookie (rejects Bearer-only with 401)
	const ocmeOrigin = PLANE_HOSTS[session.plane].ocmeco;
	const priorOcme = existingByUrl.get(ocmeOrigin.toLowerCase()) ?? existingById.get('ocmeco');
	if (priorOcme) matchedExistingIds.add(priorOcme.id);
	let ocmeStatus: ConfiguredContentSource['accessStatus'] = 'unreachable';
	let ocmeTotal: number | null = priorOcme?.itemCount ?? null;
	try {
		const ocmeRes = await fetchFn(`${ocmeOrigin}/api/content/all?limit=1`, {
			headers: buildDesktopAuthHeaders(session, { includeCookie: true }),
			redirect: 'error',
			signal: AbortSignal.timeout(7_000)
		});
		if (ocmeRes.ok) {
			ocmeStatus = 'verified';
			const body = (await ocmeRes.json().catch(() => ({}))) as { data?: { total?: number } };
			if (typeof body.data?.total === 'number') ocmeTotal = body.data.total;
		} else if (ocmeRes.status === 401) {
			saw401 = true;
			ocmeStatus = 'forbidden';
		} else if (ocmeRes.status === 403) {
			ocmeStatus = 'forbidden';
		}
	} catch {
		ocmeStatus = 'unreachable';
	}
	probed.push({
		id: priorOcme?.id ?? 'ocmeco',
		type: 'ocmeco',
		name: priorOcme?.name ?? (session.plane === 'dev' ? 'OCME Registry (dev.ocmeco.org)' : 'OCME Registry (ocmeco.org)'),
		baseUrl: ocmeOrigin,
		slug: 'ocmeco',
		showrunnerDid: null,
		enabled: priorOcme ? priorOcme.enabled : false,
		autoDownload: priorOcme?.autoDownload ?? false,
		tags: priorOcme?.tags ?? [],
		includeAllOriginUploads: priorOcme?.includeAllOriginUploads ?? false,
		accessStatus: ocmeStatus,
		lastCheckedAt: now,
		itemCount: ocmeTotal
	});

	// 2. Probe every addressable Showrunner site in the RIC Gateway directory (concurrency 4)
	const candidates: Array<{
		did: string;
		slug: string;
		name: string;
		origin: string;
		siteLabel: string;
	}> = [];
	for (const sr of dir.showrunners) {
		const site = sr.sites.find((s) => s.addressState === 'ready' && s.siteOrigin);
		if (!site?.siteOrigin) continue;
		const validatedOrigin = validateDesktopShowrunnerUrl(site.siteOrigin);
		if (!validatedOrigin.ok) continue;
		if (resolveOriginPlane(validatedOrigin.origin) !== session.plane) continue;
		candidates.push({
			did: sr.did,
			slug: sr.slug || site.siteSlug,
			name: sr.name || site.name || site.domain || sr.slug,
			origin: validatedOrigin.origin,
			siteLabel: site.domain || site.siteSlug
		});
	}

	// Match existing sources deterministically before parallel probes so a Pattern B
	// origin move (e.g. apex -> upload.<apex>) upgrades the existing entry in place
	// instead of leaving a dead duplicate behind in customExtras.
	const priorByCandidate = new Map<(typeof candidates)[number], ConfiguredContentSource | undefined>();
	for (const c of candidates) {
		const byUrl = existingByUrl.get(c.origin.toLowerCase());
		const byId = existingById.get(`showrunner:${c.slug}`);
		const bySlug = existingBySlug.get(c.slug.toLowerCase());
		const matched = [byUrl, byId, bySlug].find((s) => s && !matchedExistingIds.has(s.id));
		if (matched) matchedExistingIds.add(matched.id);
		priorByCandidate.set(c, matched);
	}

	const probeOne = async (c: (typeof candidates)[number]): Promise<ConfiguredContentSource> => {
		const prior = priorByCandidate.get(c);
		let accessStatus: ConfiguredContentSource['accessStatus'] = 'unreachable';
		let itemCount: number | null = prior?.itemCount ?? null;
		try {
			const res = await fetchFn(`${c.origin}/api/showrunner/content/list?limit=1`, {
				headers: buildDesktopAuthHeaders(session),
				redirect: 'error',
				signal: AbortSignal.timeout(7_000)
			});
			if (res.ok) {
				accessStatus = 'verified';
				const body = (await res.json().catch(() => ({}))) as {
					total?: number;
					data?: { total?: number; content?: unknown[] };
					content?: unknown[];
				};
				if (typeof body.total === 'number') itemCount = body.total;
				else if (typeof body.data?.total === 'number') itemCount = body.data.total;
				else if (Array.isArray(body.content)) itemCount = body.content.length;
			} else if (res.status === 401) {
				saw401 = true;
				accessStatus = 'forbidden';
			} else if (res.status === 403) {
				accessStatus = 'forbidden';
			}
		} catch {
			accessStatus = 'unreachable';
		}

		const isPrimary =
			Boolean(session.showrunnerBaseUrl) &&
			session.showrunnerBaseUrl!.replace(/\/+$/u, '').toLowerCase() === c.origin.toLowerCase();
		const shouldEnable =
			isPrimary ||
			(prior ? prior.enabled && accessStatus !== 'forbidden' : false) ||
			(autoEnable && accessStatus === 'verified');

		return {
			id: prior?.id ?? `showrunner:${c.slug}`,
			type: 'showrunner',
			name: c.name !== c.slug ? `${c.name} (${c.siteLabel})` : c.siteLabel,
			baseUrl: c.origin,
			slug: c.slug,
			showrunnerDid: c.did,
			enabled: shouldEnable,
			autoDownload: prior?.autoDownload ?? isPrimary,
			tags: prior?.tags ?? [],
			accessStatus,
			lastCheckedAt: now,
			itemCount
		};
	};

	const concurrency = 4;
	for (let i = 0; i < candidates.length; i += concurrency) {
		const batch = await Promise.all(candidates.slice(i, i + concurrency).map(probeOne));
		probed.push(...batch);
	}

	const accessibleCount = probed.filter((s) => s.accessStatus === 'verified').length;
	if (saw401 && accessibleCount === 0) {
		markDesktopSessionNeedsReconnect(session.email, session.plane);
	} else if (accessibleCount > 0) {
		clearDesktopSessionNeedsReconnect(session.email, session.plane);
	}

	// Preserve any custom user-added sources not matched by the directory
	const probedUrls = new Set(probed.map((s) => s.baseUrl.toLowerCase()));
	const customExtras = existing.filter(
		(s) => !matchedExistingIds.has(s.id) && !probedUrls.has(s.baseUrl.toLowerCase())
	);
	// Keep enabled, verified, ocmeco, or previously configured sources that became forbidden
	// (now updated with their canonical origin/DID and disabled for visibility instead of silently looping)
	const merged = [
		...probed.filter(
			(s) =>
				s.enabled ||
				s.accessStatus === 'verified' ||
				s.type === 'ocmeco' ||
				(s.accessStatus === 'forbidden' && matchedExistingIds.has(s.id))
		),
		...customExtras
	];

	const latestDisk = readStoredDesktopSession(options.sessionPath);
	const base =
		latestDisk &&
		latestDisk.email.toLowerCase() === session.email.toLowerCase() &&
		latestDisk.plane === session.plane
			? latestDisk
			: session;
	const updated: StoredDesktopShowrunnerSession = {
		...base,
		sources: merged,
		updatedAt: now
	};
	writeStoredDesktopSession(updated, options.sessionPath);

	return {
		ok: true,
		session: toPublicDesktopSession(updated),
		discovered: probed,
		accessibleCount: probed.filter((s) => s.accessStatus === 'verified').length,
		checkedCount: probed.length
	};
}
