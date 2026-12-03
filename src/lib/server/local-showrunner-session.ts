// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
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
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { SentinelClient } from '@nexartis/sentinel-sdk/core';
import { PLANE_HOSTS, type SelectableEnv } from './studio-env';
import {
	fetchShowrunnerDirectory,
	mergeShowrunnerDirectory,
	validateSiteOrigin,
	type DirectoryShowrunner
} from './showrunner-directory';

export interface StoredDesktopShowrunnerSession {
	schemaVersion: 1;
	plane: SelectableEnv;
	email: string;
	accessToken: string;
	refreshToken: string;
	showrunnerDid: string | null;
	showrunnerSlug: string | null;
	showrunnerName: string | null;
	siteSlug: string | null;
	siteLabel: string | null;
	showrunnerBaseUrl: string | null;
	role: string | null;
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
	siteSlug: string | null;
	siteLabel: string | null;
	showrunnerBaseUrl: string | null;
	role: string | null;
	connectedAt: string | null;
	updatedAt: string | null;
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
			typeof raw.refreshToken !== 'string' ||
			!raw.refreshToken.trim()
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
			siteSlug: typeof raw.siteSlug === 'string' ? raw.siteSlug : null,
			siteLabel: typeof raw.siteLabel === 'string' ? raw.siteLabel : null,
			showrunnerBaseUrl: typeof raw.showrunnerBaseUrl === 'string' ? raw.showrunnerBaseUrl : null,
			role: typeof raw.role === 'string' ? raw.role : null,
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
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 });
	try {
		chmodSync(tmp, 0o600);
	} catch {
		// Best-effort permission tightening on non-POSIX filesystems.
	}
	renameSync(tmp, target);
	return target;
}

export function clearStoredDesktopSession(sessionPath?: string): boolean {
	const target = resolveDesktopSessionPath(sessionPath);
	if (!target || !existsSync(target)) return false;
	rmSync(target, { force: true });
	return true;
}

export function toPublicDesktopSession(
	session: StoredDesktopShowrunnerSession | null
): PublicDesktopShowrunnerSession {
	if (session) {
		return {
			authenticated: true,
			connected: Boolean(session.showrunnerBaseUrl),
			plane: session.plane,
			email: session.email,
			showrunnerDid: session.showrunnerDid,
			showrunnerSlug: session.showrunnerSlug,
			showrunnerName: session.showrunnerName,
			siteSlug: session.siteSlug,
			siteLabel: session.siteLabel,
			showrunnerBaseUrl: session.showrunnerBaseUrl,
			role: session.role,
			connectedAt: session.connectedAt,
			updatedAt: session.updatedAt,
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
			plane: host.includes('dev.') ? 'dev' : 'prod',
			email: null,
			showrunnerDid: null,
			showrunnerSlug: host,
			showrunnerName: host,
			siteSlug: null,
			siteLabel: host,
			showrunnerBaseUrl: envUrl,
			role: null,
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
		siteSlug: null,
		siteLabel: null,
		showrunnerBaseUrl: null,
		role: null,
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

export function buildDesktopAuthHeaders(session: StoredDesktopShowrunnerSession): Record<string, string> {
	return {
		accept: 'application/json',
		authorization: `Bearer ${session.accessToken}`,
		cookie: `access_token=${session.accessToken}; refresh_token=${session.refreshToken}`
	};
}

export function buildDesktopCookieHeader(session: StoredDesktopShowrunnerSession): string {
	return `access_token=${session.accessToken}; refresh_token=${session.refreshToken}`;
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
	const updated: StoredDesktopShowrunnerSession = {
		...current,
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

export async function refreshDesktopShowrunnerTokens(options: {
	session?: StoredDesktopShowrunnerSession | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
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
		return {
			ok: false,
			code: 'showrunner_refresh_expired',
			message: 'Your Showrunner session expired. Sign in again to reconnect.'
		};
	} catch (error) {
		return {
			ok: false,
			code: 'showrunner_refresh_failed',
			message: error instanceof Error ? error.message : 'Unable to refresh Showrunner session.'
		};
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
		return {
			ok: false,
			code: directoryResult.class,
			status: directoryResult.status,
			message: directoryResult.message
		};
	}
	if (!catalogResult.ok) {
		return {
			ok: false,
			code: catalogResult.class,
			status: catalogResult.status,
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

export async function selectDesktopShowrunner(input: {
	showrunnerBaseUrl: string;
	showrunnerDid?: string | null;
	showrunnerSlug?: string | null;
	showrunnerName?: string | null;
	siteSlug?: string | null;
	siteLabel?: string | null;
	sessionPath?: string;
	fetchFn?: typeof fetch;
}): Promise<
	| { ok: true; session: PublicDesktopShowrunnerSession }
	| { ok: false; code: string; status: number; message: string }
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

	const fetchFn = input.fetchFn ?? fetch;
	let verifiedRole: string | null = null;
	let resolvedDid = input.showrunnerDid ?? null;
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
		resolvedDid = resolvedDid ?? binding.binding.did;
	} else {
		// Older or custom Showrunner deployments that authenticate via Sentinel cookies
		// on /api/showrunner/content/list may not expose /api/session-binding yet.
		try {
			const verifyRes = await fetchFn(
				`${validated.origin}/api/showrunner/content/list?limit=1`,
				{
					headers: buildDesktopAuthHeaders(session),
					redirect: 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(8000)
				}
			);
			if (verifyRes.status === 401 || verifyRes.status === 403) {
				return {
					ok: false,
					code: 'membership_denied',
					status: verifyRes.status,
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
	}

	const now = new Date().toISOString();
	const updated: StoredDesktopShowrunnerSession = {
		...session,
		showrunnerDid: resolvedDid,
		showrunnerSlug: input.showrunnerSlug ?? validated.host,
		showrunnerName: input.showrunnerName?.trim() || validated.host,
		siteSlug: input.siteSlug ?? null,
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
			siteSlug: keepSelection ? existing.siteSlug : null,
			siteLabel: keepSelection ? existing.siteLabel : null,
			showrunnerBaseUrl: keepSelection ? existing.showrunnerBaseUrl : null,
			role: keepSelection ? existing.role : null,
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
