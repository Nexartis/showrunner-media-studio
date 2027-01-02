// SPDX-License-Identifier: MIT
import { existsSync, readFileSync } from 'node:fs';
import { deriveFallbackMediaDid, didEquivalenceKey } from '../did/ocme-did';
import type { ShowrunnerContentItem } from '$lib/showrunner/contracts';
import { readBoundedJsonResponse, validateSiteOrigin } from './showrunner-directory';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	buildDesktopCookieHeader,
	ensureFreshDesktopSession,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import { ClassifiedError, classifyHttpStatus, withRetry } from './resilience';

export interface LiveCommandResult {
	source: 'live' | 'preview';
	/** How the request authenticated. A cloud read is always `bearer`. */
	transport: 'bearer' | 'cookie' | 'none';
	items: ShowrunnerContentItem[];
	code?:
		| 'showrunner_auth_required'
		| 'showrunner_state_unreadable'
		| 'showrunner_unreachable'
		| 'showrunner_unresolved'
		| 'showrunner_response_invalid';
	message?: string;
	/** True when `content/list` succeeded while `assignments` returned HTTP 403 (degraded partial read). */
	assignmentsUnavailable?: boolean;
	/** True when assignments could not be fully fetched (403, error, timeout, or pagination exhaustion). */
	assignmentsIncomplete?: boolean;
	/** True when page 0 succeeded but later pagination hit a deadline or transient upstream error. */
	partialPagination?: boolean;
	checkedAt: string;
	teamPreview: boolean;
}

export interface LiveCommandOptions {
	/** `cloud` requires a bearer and never sends a cookie. */
	mode?: 'local' | 'cloud';
	/** The resolved plane's Showrunner base URL. Never a client-supplied URL. */
	baseUrl?: string | null;
	/** The caller's Sentinel bearer (cloud only). */
	accessToken?: string | null;
	/** Optional explicit desktop session path (used by tests and isolated runtimes). */
	sessionPath?: string;
	/** Already-refreshed desktop session (skips duplicate ensureFreshDesktopSession in multi-source fan-out). */
	resolvedSession?: StoredDesktopShowrunnerSession | null;
	/** Total wall-clock budget across initial fetch + pagination (default 28_000 ms). */
	deadlineMs?: number;
	fetchFn?: typeof fetch;
}

interface LiveContent {
	did?: string;
	title?: string;
	description?: string | null;
	creatorName?: string;
	creatorEmail?: string;
	creatorDid?: string;
	durationSeconds?: number | null;
	genre?: string | null;
	thumbnailUrl?: string | null;
	mediaIds?: string | null;
	createdAt?: string | number | null;
	assignedTo?: string | null;
	surfaceClass?: string | null;
	derivedFrom?: string | null;
	originApp?: string | null;
	keywords?: string | string[] | null;
	tags?: string[] | null;
}

interface LiveAssignment {
	contentDid?: string;
	assignedTo?: string | null;
	status?: string;
	brandedMediaDid?: string | null;
	createdAt?: string | number | null;
	updatedAt?: string | number | null;
}

interface BaseResolution {
	state: 'ok';
	baseUrl: string;
	host: string;
}

function resolveBaseUrl(
	options: LiveCommandOptions
): BaseResolution | { state: 'invalid'; message: string } {
	const cloud = options.mode === 'cloud';
	const explicit = typeof options.baseUrl === 'string' ? options.baseUrl.trim() : '';
	// Cloud NEVER falls back to deployment configuration: the base URL is the
	// directory-resolved site origin, validated before the first byte. The
	// labelled `SHOWRUNNER_BASE_URL` fallback is local/automation only.
	const fallback = cloud ? '' : (process.env.SHOWRUNNER_BASE_URL ?? '').trim();
	const raw = explicit || fallback;
	if (!raw) {
		return {
			state: 'invalid',
			message: 'Connect a Showrunner in Settings to load submissions.'
		};
	}
	if (cloud) {
		const validated = validateSiteOrigin(raw);
		if (!validated.ok) return { state: 'invalid', message: validated.message };
		return { state: 'ok', baseUrl: validated.origin, host: validated.host };
	}
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return { state: 'invalid', message: 'The Showrunner base URL is not an absolute URL.' };
	}
	if (url.username || url.password || url.search || url.hash) {
		return {
			state: 'invalid',
			message: 'The Showrunner base URL must not carry userinfo, a query, or a fragment.'
		};
	}
	const loopback =
		url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
	if (url.protocol !== 'https:' && !(loopback && url.protocol === 'http:')) {
		return { state: 'invalid', message: 'The Showrunner base URL must use https.' };
	}
	const baseUrl = `${url.origin}${url.pathname}`.replace(/\/+$/u, '');
	return { state: 'ok', baseUrl, host: url.hostname.toLowerCase() };
}

type CookieResolution =
	{ state: 'ok'; header: string } | { state: 'unset' } | { state: 'unreadable'; message: string };

interface StoredCookie {
	name?: string;
	value?: string;
	domain?: string;
	expires?: number;
}

function domainMatches(domain: string, host: string): boolean {
	const normalized = domain.trim().toLowerCase().replace(/^\./u, '');
	if (!normalized) return true;
	return host === normalized || host.endsWith(`.${normalized}`);
}

/**
 * Local/automation cookie relay. Cloud reads never reach this function: they
 * send the caller's bearer instead. Cookies are filtered to the Showrunner host
 * and dropped once expired, so a storage-state file cannot leak a foreign
 * domain's session.
 */
function resolveCookieHeader(showrunnerHost: string): CookieResolution {
	const direct = process.env.SHOWRUNNER_COOKIE_HEADER?.trim();
	if (direct) return { state: 'ok', header: direct };
	const state = process.env.SHOWRUNNER_STORAGE_STATE?.trim();
	if (!state) return { state: 'unset' };
	try {
		if (!state.startsWith('{') && !existsSync(state)) {
			return {
				state: 'unreadable',
				message: `SHOWRUNNER_STORAGE_STATE points at a file that does not exist: ${state}`
			};
		}
		const parsed = JSON.parse(state.startsWith('{') ? state : readFileSync(state, 'utf8')) as {
			cookies?: StoredCookie[];
		};
		const nowSeconds = Date.now() / 1000;
		const cookies = (parsed.cookies ?? [])
			.filter(
				(cookie): cookie is StoredCookie & { name: string; value: string } =>
					typeof cookie.name === 'string' && typeof cookie.value === 'string'
			)
			.filter((cookie) => {
				if (typeof cookie.domain === 'string' && !domainMatches(cookie.domain, showrunnerHost)) {
					return false;
				}
				if (
					typeof cookie.expires === 'number' &&
					cookie.expires > 0 &&
					cookie.expires <= nowSeconds
				) {
					return false;
				}
				return true;
			})
			.map((cookie) => `${cookie.name}=${cookie.value}`);
		if (!cookies.length) {
			return {
				state: 'unreadable',
				message: 'SHOWRUNNER_STORAGE_STATE contains no usable cookies for this Showrunner.'
			};
		}
		return { state: 'ok', header: cookies.join('; ') };
	} catch (error) {
		return {
			state: 'unreadable',
			message: `SHOWRUNNER_STORAGE_STATE could not be read: ${
				error instanceof Error ? error.message : String(error)
			}`
		};
	}
}

export function resolveLocalShowrunnerSession(baseUrl?: string, sessionPath?: string) {
	const explicitBaseUrl =
		typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : undefined;
	const stored = readStoredDesktopSession(sessionPath);
	const hasExplicitEnvCreds = Boolean(
		process.env.SHOWRUNNER_COOKIE_HEADER?.trim() || process.env.SHOWRUNNER_STORAGE_STATE?.trim()
	);
	if (!hasExplicitEnvCreds && stored?.showrunnerBaseUrl) {
		const storedBase = resolveBaseUrl({
			baseUrl: explicitBaseUrl ?? stored.showrunnerBaseUrl,
			mode: 'local'
		});
		if (storedBase.state === 'ok') {
			return {
				ok: true,
				baseUrl: storedBase.baseUrl,
				cookie: buildDesktopCookieHeader(stored),
				accessToken: stored.accessToken,
				storedSession: stored
			} as const;
		}
	}
	const base = resolveBaseUrl({ baseUrl: explicitBaseUrl, mode: 'local' });
	if (base.state !== 'ok') {
		if (!explicitBaseUrl && !process.env.SHOWRUNNER_BASE_URL?.trim() && !hasExplicitEnvCreds) {
			return {
				ok: false,
				code: 'showrunner_auth_required',
				message:
					'Connect a local Showrunner session to browse the cloud library. Cached media stays available locally.'
			} as const;
		}
		return { ok: false, code: 'showrunner_unresolved', message: base.message } as const;
	}
	const cookie = resolveCookieHeader(base.host);
	if (cookie.state === 'unreadable') {
		return {
			ok: false,
			code: 'showrunner_state_unreadable',
			message: 'Reconnect the local Showrunner session.'
		} as const;
	}
	if (cookie.state === 'unset') {
		return {
			ok: false,
			code: 'showrunner_auth_required',
			message:
				'Connect a local Showrunner session to browse the cloud library. Cached media stays available locally.'
		} as const;
	}
	return { ok: true, baseUrl: base.baseUrl, cookie: cookie.header } as const;
}

function preview(
	code: LiveCommandResult['code'],
	message: string,
	transport: LiveCommandResult['transport'] = 'none'
): LiveCommandResult {
	return {
		source: 'preview',
		transport,
		items: [],
		code,
		message,
		checkedAt: new Date().toISOString(),
		teamPreview: true
	};
}

const BRANDED_SUFFIX_RE = /\(\s*branded\s*\)\s*$/iu;

function parseContentTags(content: LiveContent): string[] {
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
	if (Array.isArray(content.tags)) {
		for (const t of content.tags) if (typeof t === 'string') add(t);
	}
	if (Array.isArray(content.keywords)) {
		for (const k of content.keywords) if (typeof k === 'string') add(k);
	} else if (typeof content.keywords === 'string' && content.keywords.trim()) {
		const trimmed = content.keywords.trim();
		if (trimmed.startsWith('[')) {
			try {
				const parsed = JSON.parse(trimmed);
				if (Array.isArray(parsed)) {
					for (const k of parsed) if (typeof k === 'string') add(k);
				}
			} catch {
				for (const part of trimmed.split(',')) add(part);
			}
		} else {
			for (const part of trimmed.split(',')) add(part);
		}
	}
	const prose = `${content.title ?? ''} ${content.description ?? ''}`;
	for (const match of prose.matchAll(/#([A-Za-z0-9_-]{2,40})\b/gu)) {
		add(match[1]);
	}
	return out;
}

function statusFor(
	assignment: LiveAssignment | undefined,
	assignmentsIncomplete = false
): ShowrunnerContentItem['status'] {
	switch (assignment?.status) {
		case 'branded_approved':
		case 'completed':
			return 'approved';
		case 'branded_pending_approval':
		case 'assigned':
		case 'in-progress':
			return 'pending_review';
		case 'branded_rejected':
			return 'rejected';
		case 'archived':
			return 'published';
		default:
			if (assignment?.brandedMediaDid) return 'approved';
			if (!assignment && assignmentsIncomplete) return 'unknown';
			return 'draft';
	}
}

function mediaDid(content: LiveContent): string {
	try {
		const parsed = JSON.parse(content.mediaIds ?? '[]');
		if (Array.isArray(parsed) && typeof parsed[0] === 'string') return parsed[0];
	} catch {
		// A malformed mediaIds value falls back to the content DID derivation.
	}
	return deriveFallbackMediaDid(content.did);
}

function createdAt(value: LiveContent['createdAt']): string {
	if (typeof value === 'number') return new Date(value * 1000).toISOString();
	if (typeof value === 'string' && value.trim()) return value;
	return new Date().toISOString();
}

export function mapLiveCommand(
	contents: LiveContent[],
	assignments: LiveAssignment[],
	options?: { assignmentsIncomplete?: boolean }
): ShowrunnerContentItem[] {
	const assignmentsIncomplete = options?.assignmentsIncomplete === true;
	const byContent = new Map(
		assignments
			.filter((assignment) => Boolean(assignment.contentDid))
			.map((assignment) => [didEquivalenceKey(assignment.contentDid), assignment])
	);
	return contents
		.filter((content): content is LiveContent & { did: string } => {
			if (!content.did) return false;
			// Never re-ingest branded variants or derived branded outputs as raw uploads
			if (content.surfaceClass && content.surfaceClass !== 'personal_upload') return false;
			if (content.derivedFrom) return false;
			if (BRANDED_SUFFIX_RE.test(content.title ?? '')) return false;
			return true;
		})
		.map((content) => {
			const assignment = byContent.get(didEquivalenceKey(content.did));
			const hasUnknownAssignment = !assignment && assignmentsIncomplete;
			const tags = parseContentTags(content);
			return {
				contentDid: content.did,
				mediaDid: mediaDid(content),
				title: content.title ?? 'Untitled',
				description: typeof content.description === 'string' ? content.description : '',
				creatorName: content.creatorName ?? 'Unknown creator',
				creatorEmail: content.creatorEmail ?? '',
				creatorDid: content.creatorDid ?? '',
				durationSeconds: Number(content.durationSeconds ?? 0),
				genre: content.genre ?? 'AI Music Video',
				format: content.genre === 'music_video' ? 'music_video' : (content.genre ?? 'music_video'),
				status: statusFor(assignment, assignmentsIncomplete),
				assignedTo: assignment?.assignedTo ?? content.assignedTo ?? null,
				thumbnailUrl: content.thumbnailUrl ?? '/assets/ai-logo-coral.png',
				...(tags.length ? { tags } : {}),
				...(content.originApp ? { originApp: content.originApp } : {}),
				...(content.surfaceClass ? { surfaceClass: content.surfaceClass } : {}),
				...(assignment?.brandedMediaDid ? { brandedMediaDid: assignment.brandedMediaDid } : {}),
				...(assignment?.status
					? { assignmentStatus: assignment.status }
					: hasUnknownAssignment
						? { assignmentStatus: 'unknown', assignmentsIncomplete: true }
						: {}),
				createdAt: createdAt(content.createdAt)
			} satisfies ShowrunnerContentItem;
		});
}

const SHOWRUNNER_LIVE_MAX_BODY_BYTES = 8 * 1024 * 1024;
const SHOWRUNNER_LIVE_PAGE0_TIMEOUT_MS = 20_000;
const SHOWRUNNER_LIVE_EXTRA_PAGE_TIMEOUT_MS = 10_000;
const SHOWRUNNER_LIVE_DEFAULT_DEADLINE_MS = 28_000;

export async function fetchLiveShowrunnerCommand(
	options: LiveCommandOptions = {}
): Promise<LiveCommandResult> {
	const mode = options.mode ?? 'local';
	const deadlineAt = Date.now() + Math.max(5_000, options.deadlineMs ?? SHOWRUNNER_LIVE_DEFAULT_DEADLINE_MS);
	// Authentication is the first cloud gate: never resolve (or reject) a site
	// origin before we know the caller even has a bearer.
	if (mode === 'cloud' && !(options.accessToken?.trim() ?? '')) {
		return preview(
			'showrunner_auth_required',
			'Sign in to read the live Showrunner; no bearer token is available.',
			'none'
		);
	}
	const hasExplicitEnvCreds = Boolean(
		process.env.SHOWRUNNER_COOKIE_HEADER?.trim() || process.env.SHOWRUNNER_STORAGE_STATE?.trim()
	);
	let desktopSession: StoredDesktopShowrunnerSession | null = null;
	if (mode === 'local' && !hasExplicitEnvCreds) {
		desktopSession = options.resolvedSession ?? readStoredDesktopSession(options.sessionPath);
	}
	const effectiveBaseUrl =
		options.baseUrl ?? (mode === 'local' ? desktopSession?.showrunnerBaseUrl : undefined);
	const base = resolveBaseUrl({ ...options, baseUrl: effectiveBaseUrl });
	if (base.state !== 'ok') {
		return preview('showrunner_unresolved', base.message);
	}

	const fetchFn = options.fetchFn ?? fetch;
	let headers: Record<string, string>;
	let transport: LiveCommandResult['transport'];
	if (mode === 'cloud') {
		const token = options.accessToken?.trim() ?? '';
		headers = { accept: 'application/json', authorization: `Bearer ${token}` };
		transport = 'bearer';
	} else if (desktopSession && desktopSession.showrunnerBaseUrl) {
		if (!options.resolvedSession) {
			const ensured = await ensureFreshDesktopSession({
				session: desktopSession,
				sessionPath: options.sessionPath,
				fetchFn
			});
			if (ensured.ok) {
				desktopSession = ensured.session;
			}
		}
		headers = buildDesktopAuthHeaders(desktopSession);
		transport = 'bearer';
	} else {
		const resolution = resolveCookieHeader(base.host);
		if (resolution.state === 'unset') {
			return preview(
				'showrunner_auth_required',
				'Connect your Showrunner account to load live submissions and download videos.',
				'none'
			);
		}
		if (resolution.state === 'unreadable') {
			return preview('showrunner_state_unreadable', resolution.message, 'none');
		}
		headers = { accept: 'application/json', cookie: resolution.header };
		transport = 'cookie';
	}

	const fetchJsonEndpoint = async (
		url: string,
		requestHeaders: Record<string, string>,
		perAttemptMaxMs = SHOWRUNNER_LIVE_PAGE0_TIMEOUT_MS,
		maxAttempts = 2
	): Promise<Response> =>
		withRetry(
			async () => {
				const remaining = deadlineAt - Date.now();
				if (remaining <= 400) {
					throw new Error('Showrunner request budget exceeded.');
				}
				const timeoutMs = Math.min(perAttemptMaxMs, Math.max(1_000, remaining));
				const res = await fetchFn(url, {
					headers: requestHeaders,
					redirect: 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(timeoutMs)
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
			{ maxAttempts, baseDelayMs: 500, maxDelayMs: 3_000 }
		);

	const requestBoth = async (requestHeaders: Record<string, string>) =>
		Promise.all([
			fetchJsonEndpoint(`${base.baseUrl}/api/showrunner/content/list?limit=200`, requestHeaders),
			fetchJsonEndpoint(`${base.baseUrl}/api/showrunner/assignments?limit=200`, requestHeaders)
		]);

	try {
		let [contentResponse, assignmentResponse] = await requestBoth(headers);
		if (desktopSession) {
			desktopSession = absorbDesktopSetCookieRotation(
				contentResponse,
				desktopSession,
				options.sessionPath
			);
			desktopSession = absorbDesktopSetCookieRotation(
				assignmentResponse,
				desktopSession,
				options.sessionPath
			);
		}
		// Only refresh on 401 (either endpoint) or content/list 403. When content/list
		// is 200 and only /assignments returns 403 (e.g. role gate), do not burn the
		// single-use Sentinel refresh token on every poll.
		const needsAuthRefresh =
			contentResponse.status === 401 ||
			contentResponse.status === 403 ||
			assignmentResponse.status === 401 ||
			(!contentResponse.ok && assignmentResponse.status === 403);
		if (desktopSession && needsAuthRefresh) {
			const refreshed = await refreshDesktopShowrunnerTokens({
				session: desktopSession,
				sessionPath: options.sessionPath,
				fetchFn
			});
			if (refreshed.ok) {
				desktopSession = refreshed.session;
				headers = buildDesktopAuthHeaders(desktopSession);
				[contentResponse, assignmentResponse] = await requestBoth(headers);
				desktopSession = absorbDesktopSetCookieRotation(
					contentResponse,
					desktopSession,
					options.sessionPath
				);
				desktopSession = absorbDesktopSetCookieRotation(
					assignmentResponse,
					desktopSession,
					options.sessionPath
				);
				headers = buildDesktopAuthHeaders(desktopSession);
			}
		}
		const assignmentsForbiddenOnly = contentResponse.ok && assignmentResponse.status === 403;
		if (
			contentResponse.status === 401 ||
			contentResponse.status === 403 ||
			assignmentResponse.status === 401 ||
			(!contentResponse.ok && assignmentResponse.status === 403)
		) {
			return preview(
				'showrunner_auth_required',
				'The Showrunner session is no longer authorized. Sign in again to load live submissions.',
				transport
			);
		}
		if (assignmentsForbiddenOnly) {
			try {
				await assignmentResponse.body?.cancel();
			} catch {
				// ignore
			}
		}
		if (!contentResponse.ok) {
			return preview(
				'showrunner_unreachable',
				`Showrunner content returned HTTP ${contentResponse.status}.`,
				transport
			);
		}
		const contentBody = (await readBoundedJsonResponse(
			contentResponse,
			SHOWRUNNER_LIVE_MAX_BODY_BYTES
		)) as {
			success?: boolean;
			data?: LiveContent[];
		};
		const assignmentBody = assignmentResponse.ok
			? ((await readBoundedJsonResponse(assignmentResponse, SHOWRUNNER_LIVE_MAX_BODY_BYTES)) as {
					success?: boolean;
					data?: LiveAssignment[];
				})
			: { success: false, data: [] };
		if (!contentBody.success || !Array.isArray(contentBody.data)) {
			return preview(
				'showrunner_response_invalid',
				'Showrunner content returned an unusable response.',
				transport
			);
		}
		const allContents: LiveContent[] = [...contentBody.data];
		const seenDids = new Set(allContents.map((c) => didEquivalenceKey(c.did)).filter(Boolean));
		const allAssignments: LiveAssignment[] = [...(assignmentBody.data ?? [])];
		const seenAssignmentDids = new Set(
			allAssignments.map((a) => didEquivalenceKey(a.contentDid)).filter(Boolean)
		);
		const PAGE_SIZE = 200;
		const MAX_EXTRA_PAGES = 2;
		const MAX_EXTRA_ASSIGNMENT_PAGES = 25;
		const ASSIGNMENT_HORIZON_BUFFER_MS = 48 * 60 * 60 * 1000;
		let partialPagination = false;
		let assignmentsIncomplete =
			assignmentsForbiddenOnly ||
			!assignmentResponse.ok ||
			!assignmentBody.success ||
			!Array.isArray(assignmentBody.data);

		const parseTimestampMs = (value: string | number | null | undefined): number | null => {
			if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
				return value > 1e12 ? value : value * 1000;
			}
			if (typeof value === 'string' && value.trim()) {
				const parsed = Date.parse(value);
				return Number.isFinite(parsed) ? parsed : null;
			}
			return null;
		};

		// Paginate recent content first (at most 2 extra pages = 600 newest items) so
		// assignment pagination knows the exact DID set and time horizon it needs to cover
		// rather than scanning every historical assignment row on large Showrunners (8,000+).
		const paginateContents = async () => {
			if ((contentBody.data?.length ?? 0) < PAGE_SIZE) return;
			for (let page = 1; page <= MAX_EXTRA_PAGES; page += 1) {
				if (deadlineAt - Date.now() <= 1_000) {
					partialPagination = true;
					break;
				}
				const offset = page * PAGE_SIZE;
				try {
					const pageRes = await fetchJsonEndpoint(
						`${base.baseUrl}/api/showrunner/content/list?limit=${PAGE_SIZE}&offset=${offset}`,
						headers,
						SHOWRUNNER_LIVE_EXTRA_PAGE_TIMEOUT_MS,
						2
					);
					if (desktopSession) {
						desktopSession = absorbDesktopSetCookieRotation(
							pageRes,
							desktopSession,
							options.sessionPath
						);
						headers = buildDesktopAuthHeaders(desktopSession);
					}
					if (!pageRes.ok) {
						partialPagination = true;
						break;
					}
					const pageBody = (await readBoundedJsonResponse(
						pageRes,
						SHOWRUNNER_LIVE_MAX_BODY_BYTES
					)) as { success?: boolean; data?: LiveContent[] };
					if (!pageBody.success || !Array.isArray(pageBody.data) || pageBody.data.length === 0) {
						break;
					}
					let added = 0;
					for (const row of pageBody.data) {
						const rowKey = didEquivalenceKey(row.did);
						if (rowKey && seenDids.has(rowKey)) continue;
						if (rowKey) seenDids.add(rowKey);
						allContents.push(row);
						added += 1;
					}
					if (pageBody.data.length < PAGE_SIZE || added === 0) break;
				} catch {
					partialPagination = true;
					break;
				}
			}
		};

		await paginateContents();

		const requiredContentKeys = new Set<string>();
		let oldestContentMs: number | null = null;
		for (const row of allContents) {
			if (!row.did) continue;
			if (row.surfaceClass && row.surfaceClass !== 'personal_upload') continue;
			if (row.derivedFrom) continue;
			if (BRANDED_SUFFIX_RE.test(row.title ?? '')) continue;
			const key = didEquivalenceKey(row.did);
			if (key) requiredContentKeys.add(key);
			const ts = parseTimestampMs(row.createdAt);
			if (ts !== null && (oldestContentMs === null || ts < oldestContentMs)) {
				oldestContentMs = ts;
			}
		}

		const allRequiredContentsCovered = (): boolean => {
			if (requiredContentKeys.size === 0) return true;
			for (const key of requiredContentKeys) {
				if (!seenAssignmentDids.has(key)) return false;
			}
			return true;
		};

		const pagePassedContentHorizon = (rows: LiveAssignment[]): boolean => {
			if (oldestContentMs === null || rows.length === 0) return false;
			let oldestRowMs: number | null = null;
			for (const row of rows) {
				const ts = parseTimestampMs(row.createdAt);
				if (ts !== null && (oldestRowMs === null || ts < oldestRowMs)) {
					oldestRowMs = ts;
				}
			}
			return oldestRowMs !== null && oldestRowMs < oldestContentMs - ASSIGNMENT_HORIZON_BUFFER_MS;
		};

		const paginateAssignments = async () => {
			if (assignmentsIncomplete) return;
			const page0Rows = assignmentBody.data ?? [];
			if (page0Rows.length < PAGE_SIZE) return;
			// Stop before fetching extra pages if page 0 already resolved every fetched
			// content item or already extends past the oldest fetched content timestamp.
			if (allRequiredContentsCovered() || pagePassedContentHorizon(page0Rows)) {
				return;
			}
			let completedAllPages = false;
			// Fetch in bounded 2-page batches to cut sequential latency in half while stopping early.
			for (let page = 1; page <= MAX_EXTRA_ASSIGNMENT_PAGES; page += 2) {
				if (deadlineAt - Date.now() <= 1_000) {
					partialPagination = true;
					assignmentsIncomplete = true;
					break;
				}
				const batchPages = [page];
				if (page + 1 <= MAX_EXTRA_ASSIGNMENT_PAGES) batchPages.push(page + 1);
				const batchResults = await Promise.all(
					batchPages.map(async (p) => {
						const offset = p * PAGE_SIZE;
						try {
							const aRes = await fetchJsonEndpoint(
								`${base.baseUrl}/api/showrunner/assignments?limit=${PAGE_SIZE}&offset=${offset}`,
								headers,
								SHOWRUNNER_LIVE_EXTRA_PAGE_TIMEOUT_MS,
								2
							);
							if (desktopSession) {
								desktopSession = absorbDesktopSetCookieRotation(
									aRes,
									desktopSession,
									options.sessionPath
								);
								headers = buildDesktopAuthHeaders(desktopSession);
							}
							if (!aRes.ok) return { ok: false as const, rows: [] as LiveAssignment[] };
							const aBody = (await readBoundedJsonResponse(
								aRes,
								SHOWRUNNER_LIVE_MAX_BODY_BYTES
							)) as { success?: boolean; data?: LiveAssignment[] };
							if (!aBody.success || !Array.isArray(aBody.data)) {
								return { ok: false as const, rows: [] as LiveAssignment[] };
							}
							return { ok: true as const, rows: aBody.data };
						} catch {
							return { ok: false as const, rows: [] as LiveAssignment[] };
						}
					})
				);
				let stop = false;
				for (const res of batchResults) {
					if (!res.ok) {
						partialPagination = true;
						assignmentsIncomplete = true;
						stop = true;
						break;
					}
					if (res.rows.length === 0) {
						completedAllPages = true;
						stop = true;
						break;
					}
					let added = 0;
					for (const row of res.rows) {
						const rowKey = didEquivalenceKey(row.contentDid);
						if (rowKey && seenAssignmentDids.has(rowKey)) continue;
						if (rowKey) seenAssignmentDids.add(rowKey);
						allAssignments.push(row);
						added += 1;
					}
					if (
						res.rows.length < PAGE_SIZE ||
						added === 0 ||
						allRequiredContentsCovered() ||
						pagePassedContentHorizon(res.rows)
					) {
						completedAllPages = true;
						stop = true;
						break;
					}
				}
				if (stop) break;
			}
			if (!completedAllPages) {
				partialPagination = true;
				assignmentsIncomplete = true;
			}
		};

		await paginateAssignments();

		return {
			source: 'live',
			transport,
			items: mapLiveCommand(allContents, allAssignments, { assignmentsIncomplete }),
			...(partialPagination ? { partialPagination: true } : {}),
			...(assignmentsIncomplete ? { assignmentsIncomplete: true } : {}),
			...(assignmentsForbiddenOnly
				? {
						assignmentsUnavailable: true,
						message:
							'Loaded live submissions, but Showrunner assignments returned HTTP 403 (team role required).'
					}
				: {}),
			checkedAt: new Date().toISOString(),
			teamPreview: true
		};
	} catch (error) {
		return preview(
			'showrunner_unreachable',
			error instanceof Error ? error.message : 'Showrunner request failed.',
			transport
		);
	}
}
