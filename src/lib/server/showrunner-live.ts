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
	recentOnly?: boolean;
	checkedAt: string;
	teamPreview: boolean;
}

export interface LiveCommandOptions {
	/** Auto-Pilot only. Manual inventory always reads the full catalog. */
	createdSinceMs?: number;
	/** `cloud` requires a bearer and never sends a cookie. */
	mode?: 'local' | 'cloud';
	/** The resolved plane's Showrunner base URL. Never a client-supplied URL. */
	baseUrl?: string | null;
	/** The caller's Sentinel bearer (cloud only). */
	accessToken?: string | null;
	/** Optional explicit desktop session path (used by tests and isolated runtimes). */
	sessionPath?: string;
	fetchFn?: typeof fetch;
}

interface LiveContent {
	status?: string;
	deactivated?: boolean | number;
	deactivatedAt?: unknown;
	permanentlyDeletedAt?: unknown;
	splitSheetId?: string | null;
	splitSheet?: ShowrunnerContentItem['splitSheet'];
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
			message: 'The selected Showrunner plane has no resolved base URL.'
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
	const explicitBaseUrl = typeof baseUrl === 'string' && baseUrl.trim() ? baseUrl.trim() : undefined;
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
		return { ok: false, code: 'showrunner_state_unreadable', message: 'Reconnect the local Showrunner session.' } as const;
	}
	if (cookie.state === 'unset') {
		return { ok: false, code: 'showrunner_auth_required',
			message: 'Connect a local Showrunner session to browse the cloud library. Cached media stays available locally.' } as const;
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

function statusFor(assignment: LiveAssignment | undefined): ShowrunnerContentItem['status'] {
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
			return assignment?.brandedMediaDid ? 'pending_review' : 'draft';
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
	if (typeof value === 'number') return new Date(value < 1e12 ? value * 1000 : value).toISOString();
	if (typeof value === 'string' && value.trim()) return value;
	return new Date().toISOString();
}

export function mapLiveCommand(
	contents: LiveContent[],
	assignments: LiveAssignment[]
): ShowrunnerContentItem[] {
	const byContent = new Map(
		assignments
			.filter((assignment) => Boolean(assignment.contentDid))
			.map((assignment) => [didEquivalenceKey(assignment.contentDid), assignment])
	);
	return contents
		.filter((content): content is LiveContent & { did: string } => {
			if (!content.did || content.deactivated || content.deactivatedAt != null ||
				content.permanentlyDeletedAt != null ||
				['deleted', 'pending_deletion', 'archived', 'deactivated', 'withdrawn'].includes(
					content.status?.trim().toLowerCase() ?? ''
				)) return false;
			// Never re-ingest branded variants or derived branded outputs as raw uploads
			if (content.surfaceClass && content.surfaceClass !== 'personal_upload') return false;
			if (content.derivedFrom) return false;
			if (BRANDED_SUFFIX_RE.test(content.title ?? '')) return false;
			return true;
		})
		.map((content) => {
			const assignment = byContent.get(didEquivalenceKey(content.did));
			const tags = parseContentTags(content);
			return {
				contentDid: content.did,
				...(content.splitSheetId ? { splitSheetId: content.splitSheetId } : {}),
				...(content.splitSheetId && Array.isArray(content.splitSheet?.allocations) ?
					{ splitSheet: content.splitSheet } : {}),
				mediaDid: mediaDid(content),
				title: content.title ?? 'Untitled',
				description: typeof content.description === 'string' ? content.description : '',
				creatorName: content.creatorName ?? 'Unknown creator',
				creatorEmail: content.creatorEmail ?? '',
				creatorDid: content.creatorDid ?? '',
				durationSeconds: Number(content.durationSeconds ?? 0),
				genre: content.genre ?? 'AI Music Video',
				format: content.genre === 'music_video' ? 'music_video' : (content.genre ?? 'music_video'),
				status: statusFor(assignment),
				assignedTo: assignment?.assignedTo ?? content.assignedTo ?? null,
				thumbnailUrl: content.thumbnailUrl ?? '/assets/ai-logo-coral.png',
				...(tags.length ? { tags } : {}),
				...(content.originApp ? { originApp: content.originApp } : {}),
				...(content.surfaceClass ? { surfaceClass: content.surfaceClass } : {}),
				...(assignment?.brandedMediaDid ? { brandedMediaDid: assignment.brandedMediaDid } : {}),
				...(assignment?.status ? { assignmentStatus: assignment.status } : {}),
				createdAt: createdAt(content.createdAt)
			} satisfies ShowrunnerContentItem;
		});
}

const SHOWRUNNER_LIVE_MAX_BODY_BYTES = 8 * 1024 * 1024;
const SHOWRUNNER_LIVE_TIMEOUT_MS = 15_000;

export async function fetchLiveShowrunnerCommand(
	options: LiveCommandOptions = {}
): Promise<LiveCommandResult> {
	const mode = options.mode ?? 'local';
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
		desktopSession = readStoredDesktopSession(options.sessionPath);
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
		const ensured = await ensureFreshDesktopSession({
			session: desktopSession,
			sessionPath: options.sessionPath,
			fetchFn
		});
		if (ensured.ok) {
			desktopSession = ensured.session;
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
		requestHeaders: Record<string, string>
	): Promise<Response> =>
		withRetry(
			async () => {
				const res = await fetchFn(url, {
					headers: url.includes('/api/showrunner/content/list?')
						? { ...requestHeaders, 'x-studio-credits': '1' } : requestHeaders,
					redirect: 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(SHOWRUNNER_LIVE_TIMEOUT_MS)
				});
				if (!res.ok) {
					const info = classifyHttpStatus(res.status, res.headers.get('retry-after'), url);
					// Avoid stacking SDK retries on top of D1 retries. A busy server
					// should not trigger page shrinking or a sign-in refresh.
					if (res.status === 503 && (info.retryAfterMs ?? 0) > 0) {
						await res.body?.cancel().catch(() => {});
						throw new ClassifiedError({
							...info, disposition: 'permanent', code: 'catalog_busy',
							message: 'Showrunner is busy. Keep the current queue and refresh after ' +
								Math.ceil(info.retryAfterMs! / 1000) + ' seconds.'
						});
					}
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

	// The production library exceeds twenty pages. Preserve the actual offset
	// if a large response needs a smaller page. Fail closed on incomplete operator reads.
	// The Showrunner API defaults to descending creation time. Only stop at an
	// explicit, valid, ordered boundary. Missing dates must not truncate a poll.
	const pastLookback = (page: LiveContent[]) => {
		const since = options.createdSinceMs;
		if (!page.length || since === undefined || !Number.isFinite(since)) return false;
		let previous = Infinity;
		for (const row of page) {
			if (!row.createdAt) return false;
			const t = Date.parse(createdAt(row.createdAt));
			if (!Number.isFinite(t) || t > previous) return false;
			previous = t;
		}
		return previous < since;
	};
	const PAGE_SIZE = 200;
	const MAX_EXTRA_PAGES = 500;
	let contentPageSize = PAGE_SIZE;
	const contentPage = async (offset: number, requestHeaders: Record<string, string>) => {
		for (;;) {
			const query = 'limit=' + contentPageSize + (offset ? '&offset=' + offset : '');
			try {
				return await fetchJsonEndpoint(base.baseUrl + '/api/showrunner/content/list?' + query, requestHeaders);
			} catch (error) {
				if (!(error instanceof ClassifiedError) || error.httpStatus !== 500 || contentPageSize <= 50) throw error;
				contentPageSize /= 2;
			}
		}
	};

	const requestBoth = async (requestHeaders: Record<string, string>) =>
		Promise.all([
			contentPage(0, requestHeaders),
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
		if (!assignmentsForbiddenOnly && (!assignmentBody.success || !Array.isArray(assignmentBody.data))) {
			return preview('showrunner_response_invalid', 'Assignment state unavailable. Refresh before downloading.', transport);
		}
		if (!contentBody.success || !Array.isArray(contentBody.data)) {
			return preview(
				'showrunner_response_invalid',
				'Showrunner content returned an unusable response.',
				transport
			);
		}
		const allContents: LiveContent[] = [...contentBody.data];
		const seenDids = new Set(allContents.map((c) => didEquivalenceKey(c.did)).filter(Boolean));
		// A role-restricted account can browse recent content, but cannot establish
		// which older work was already accepted. Never auto-queue these rows.
		const recentOnly = assignmentsForbiddenOnly && contentBody.data.length >= contentPageSize;
		if (!assignmentsForbiddenOnly && contentBody.data.length >= contentPageSize && !pastLookback(contentBody.data)) {
			let offset = contentBody.data.length;
			for (let page = 1; page <= MAX_EXTRA_PAGES; page += 1) {
				const pageRes = await contentPage(offset, headers);
				if (desktopSession) {
					desktopSession = absorbDesktopSetCookieRotation(
						pageRes,
						desktopSession,
						options.sessionPath
					);
					headers = buildDesktopAuthHeaders(desktopSession);
				}
				if (!pageRes.ok) {
					throw new Error(`Showrunner content page ${page} returned HTTP ${pageRes.status}.`);
				}
				const pageBody = (await readBoundedJsonResponse(
					pageRes,
					SHOWRUNNER_LIVE_MAX_BODY_BYTES
				)) as { success?: boolean; data?: LiveContent[] };
				if (!pageBody.success || !Array.isArray(pageBody.data)) throw new Error('Incomplete content page.');
				if (!pageBody.data.length) break;
				let added = 0;
				for (const row of pageBody.data) {
					const rowKey = didEquivalenceKey(row.did);
					if (rowKey && seenDids.has(rowKey)) continue;
					if (rowKey) seenDids.add(rowKey);
					allContents.push(row);
					added += 1;
				}
				offset += pageBody.data.length;
				if (pageBody.data.length < contentPageSize || pastLookback(pageBody.data)) break;
				if (!added || page === MAX_EXTRA_PAGES) throw new Error('Incomplete content pagination.');
			}
		}
		// Paginate assignments across all pages too so older branded_approved rows
		// beyond page 0 never fall back to `draft` and re-enter the branding review queue.
		const allAssignments: LiveAssignment[] = [...(assignmentBody.data ?? [])];
		const seenAssignmentDids = new Set(
			allAssignments.map((a) => didEquivalenceKey(a.contentDid)).filter(Boolean)
		);
		const MAX_EXTRA_ASSIGNMENT_PAGES = MAX_EXTRA_PAGES;
		if ((assignmentBody.data?.length ?? 0) >= PAGE_SIZE) {
			for (let page = 1; page <= MAX_EXTRA_ASSIGNMENT_PAGES; page += 1) {
				const offset = page * PAGE_SIZE;
				const aRes = await fetchJsonEndpoint(
					`${base.baseUrl}/api/showrunner/assignments?limit=${PAGE_SIZE}&offset=${offset}`,
					headers
				);
				if (desktopSession) {
					desktopSession = absorbDesktopSetCookieRotation(aRes, desktopSession, options.sessionPath);
					headers = buildDesktopAuthHeaders(desktopSession);
				}
				if (!aRes.ok) {
					throw new Error(`Showrunner assignments page ${page} returned HTTP ${aRes.status}.`);
				}
				const aBody = (await readBoundedJsonResponse(
					aRes,
					SHOWRUNNER_LIVE_MAX_BODY_BYTES
				)) as { success?: boolean; data?: LiveAssignment[] };
				if (!aBody.success || !Array.isArray(aBody.data)) throw new Error('Incomplete assignment page.');
				if (!aBody.data.length) break;
				let added = 0;
				for (const row of aBody.data) {
					const rowKey = didEquivalenceKey(row.contentDid);
					if (rowKey && seenAssignmentDids.has(rowKey)) continue;
					if (rowKey) seenAssignmentDids.add(rowKey);
					allAssignments.push(row);
					added += 1;
				}
				if (aBody.data.length < PAGE_SIZE) break;
				if (!added || page === MAX_EXTRA_ASSIGNMENT_PAGES) throw new Error('Incomplete assignment pagination.');
			}
		}

		return {
			source: 'live',
			transport,
			items: mapLiveCommand(allContents, allAssignments).filter((row) => {
				if (options.createdSinceMs === undefined) return true;
				const t = Date.parse(row.createdAt);
				return !Number.isFinite(t) || t >= options.createdSinceMs;
			}).map((row) =>
				assignmentsForbiddenOnly ? { ...row, assignmentStatus: 'unavailable' } : row
			),
			...(assignmentsForbiddenOnly
				? {
						assignmentsUnavailable: true,
						recentOnly,
						message: recentOnly
							? 'Showing the latest page only. Team access is required for assignment and approval history.'
							:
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
