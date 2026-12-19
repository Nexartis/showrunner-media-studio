// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as switchEnv } from '../../src/routes/api/studio-env/+server';
import {
	DELETE as deleteCommand,
	GET as getCommand,
	PATCH as patchCommand,
	POST as postCommand,
	PUT as putCommand
} from '../../src/routes/api/showrunner/command/+server';
import { serializeSelection } from '../../src/lib/server/showrunner-selection';

const selection = {
	did: 'did:webvh:showrunner:gold-hour',
	slug: 'gold-hour'
};
const siteDid = 'did:webvh:site:gold-hour';
const siteOrigin = 'https://gold.example.com';

const bindingPayload = {
	ok: true,
	schemaVersion: 'showrunner-session-binding/1',
	authenticated: true,
	actorId: 'actor-1',
	sub: 'sub-1',
	email: 'actor@example.com',
	did: selection.did,
	siteDid,
	role: 'member',
	membershipStatus: 'active',
	ownerFallback: false,
	resolvedAt: '2026-11-14T00:00:00.000Z',
	source: 'sentinel-validate'
};

const content = {
	did: 'did:webvh:content:gold-hour',
	title: 'Gold Hour',
	creatorName: 'Blake Brody',
	creatorEmail: 'blake@example.com',
	creatorDid: 'did:webvh:creator:blake',
	durationSeconds: 145,
	genre: 'music_video',
	mediaIds: JSON.stringify(['did:webvh:media:gold-hour']),
	createdAt: '2026-11-12T20:00:00.000Z'
};

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

afterEach(() => {
	delete process.env.SHOWRUNNER_BASE_URL;
	delete process.env.SHOWRUNNER_COOKIE_HEADER;
	delete process.env.SHOWRUNNER_STORAGE_STATE;
	vi.unstubAllGlobals();
});

interface CookieOp {
	type: 'set' | 'delete';
	name: string;
	value?: string;
	path?: string;
}

function cookieJar(ops: CookieOp[], cookieValue: string | null = null) {
	return {
		get: (name: string) => (name === 'studio_showrunner_v2' ? cookieValue : null),
		set: (name: string, value: string) => ops.push({ type: 'set', name, value }),
		delete: (name: string, options?: { path?: string }) =>
			ops.push({ type: 'delete', name, path: options?.path })
	};
}

function localEvent(url = 'http://localhost/api/showrunner/command') {
	const request = new Request(url);
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' } },
		locals: {
			requestId: 'req-local',
			user: {
				isAuthenticated: true,
				id: 'local-sidecar-operator',
				email: 'local-operator@localhost.invalid',
				roles: ['owner']
			},
			tenantRef: 'local-musicvideoshow',
			authSource: 'test',
			deploymentEnv: 'local',
			studioEnv: 'local',
			platformServices: { localControlPlane: {} }
		},
		cookies: cookieJar([]),
		fetch: undefined
	} as never;
}

function cloudEvent(overrides: {
	authSource?: 'bearer' | 'session-cookie' | 'test';
	accessToken?: string | null;
	deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
	studioEnv?: 'local' | 'dev' | 'prod';
	cookie?: string | null;
	fetch?: typeof fetch;
	query?: URLSearchParams;
}) {
	const url = new URL('https://studio.example/api/showrunner/command');
	if (overrides.query) url.search = overrides.query.toString();
	const request = new Request(url);
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'dev' } },
		locals: {
			requestId: 'req-cloud',
			deploymentEnv: overrides.deploymentEnv ?? 'dev',
			studioEnv: overrides.studioEnv ?? 'dev',
			authSource: overrides.authSource ?? 'bearer',
			accessToken: overrides.accessToken === undefined ? 'token' : overrides.accessToken,
			user: { isAuthenticated: true, id: 'actor-1', email: 'actor@example.com', roles: [] }
		},
		cookies: cookieJar([], overrides.cookie ?? null),
		fetch: overrides.fetch
	} as never;
}

function directoryResponse(): Response {
	return jsonResponse({
		success: true,
		data: {
			sites: [
				{
					site_did: siteDid,
					showrunner_did: selection.did,
					showrunner_slug: selection.slug,
					site_slug: 'dev',
					name: 'Gold Hour Dev',
					character_badge_name: null,
					character_badge_label: null,
					domain: 'gold.example.com',
					status: 'active'
				}
			],
			total: 1
		}
	});
}

function liveFetch(binding: unknown): typeof fetch {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/api/sites')) return directoryResponse();
		if (url.endsWith('/api/session-binding')) return jsonResponse(binding);
		if (url.startsWith(`${siteOrigin}/api/showrunner/content/list`)) {
			return jsonResponse({ success: true, data: [content] });
		}
		if (url.startsWith(`${siteOrigin}/api/showrunner/assignments`)) {
			return jsonResponse({ success: true, data: [] });
		}
		throw new Error(`unexpected fetch ${url}`);
	}) as unknown as typeof fetch;
}

describe('GET /api/showrunner/command', () => {
	it('keeps the loopback control-plane gate in local', async () => {
		const response = await getCommand(localEvent('https://studio.example/api/showrunner/command'));
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({ ok: false, error: 'local_sqlite_unavailable' });
	});

	it('returns an honest preview when local has no resolved Showrunner URL', async () => {
		const response = await getCommand(localEvent());
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: false,
			live: false,
			source: 'preview',
			code: 'showrunner_unresolved'
		});
	});

	it('requires a bearer in cloud', async () => {
		const response = await getCommand(
			cloudEvent({ authSource: 'session-cookie', accessToken: null })
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authentication_required' });
	});

	it('refuses a cross-environment data-plane read', async () => {
		const response = await getCommand(cloudEvent({ deploymentEnv: 'dev', studioEnv: 'prod' }));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'cross_env_dataplane_refused'
		});
	});

	it('requires a selection', async () => {
		const response = await getCommand(cloudEvent({}));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ ok: false, error: 'showrunner_unselected' });
	});

	it('refuses a selection that does not match the binding', async () => {
		const other = { ...bindingPayload, did: 'did:webvh:showrunner:other' };
		const response = await getCommand(
			cloudEvent({ cookie: serializeSelection(selection), fetch: liveFetch(other) })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'selection_binding_mismatch'
		});
	});

	it('refuses a matching selection with no membership', async () => {
		const none = {
			...bindingPayload,
			membershipStatus: 'none',
			role: null,
			ownerFallback: false
		};
		const response = await getCommand(
			cloudEvent({ cookie: serializeSelection(selection), fetch: liveFetch(none) })
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'membership_denied' });
	});

	it('reads live with the bearer from the directory-resolved site origin', async () => {
		const fetchFn = liveFetch(bindingPayload);
		const response = await getCommand(
			cloudEvent({
				cookie: serializeSelection(selection),
				fetch: fetchFn
			})
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const body = await response.json();
		expect(body).toMatchObject({ ok: true, live: true, source: 'live', transport: 'bearer' });
		expect(body.items[0]).toMatchObject({ contentDid: content.did, title: 'Gold Hour' });

		const calls = (fetchFn as unknown as { mock: { calls: [RequestInfo | URL][] } }).mock.calls;
		const liveCalls = calls.filter((call) =>
			String(call[0]).includes('/api/showrunner/')
		);
		expect(liveCalls.length).toBeGreaterThan(0);
		expect(
			liveCalls.every((call) => String(call[0]).startsWith(`${siteOrigin}/`))
		).toBe(true);
		expect(calls.some((call) => String(call[0]).includes('/api/sites'))).toBe(true);
	});

	it('uses the selected Showrunner session to search and stream its approved branded media', async () => {
		const mediaDid = 'did:webvh:media:approved-station-ident';
		const fetchFn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
			const url = new URL(String(input));
			if (url.pathname === '/api/sites') return directoryResponse();
			if (url.pathname === '/api/session-binding') return jsonResponse(bindingPayload);
			expect(url.origin).toBe(siteOrigin);
			expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token');
			expect(init?.redirect).toBe('error');
			if (url.pathname === '/api/showrunner/branded-library') {
				expect(url.searchParams.get('q')).toBe('station');
				expect(url.searchParams.get('genre')).toBe('Bumper');
				const assignment = { brandedMediaDid: mediaDid, contentDid: content.did, genre: 'bumper' };
				return jsonResponse({ success: true, total: 1, hasMore: false, items: [
					{ content, assignment: { ...assignment, status: 'pending' } },
					{ content, assignment: { ...assignment, status: 'branded_approved' } }
				] });
			}
			expect(url.pathname).toBe('/api/showrunner/branded/stream');
			const contentKey = url.searchParams.get('contentDid');
			if (contentKey) {
				expect(contentKey).toBe(content.did);
				expect(url.searchParams.has('mediaDid')).toBe(false);
			} else {
				expect(url.searchParams.get('mediaDid')).toBe(mediaDid);
			}
			expect(url.searchParams.get('download')).toBe('1');
			return new Response('branded fixture bytes', {
				headers: { 'content-type': 'video/mp4', 'content-disposition': contentKey ? 'inline' : 'attachment' }
			});
		});
		const get = (query: URLSearchParams) => getCommand(cloudEvent({
			cookie: serializeSelection(selection), fetch: fetchFn, query
		}));
		const list = await get(new URLSearchParams({ view: 'branded-library', q: 'station', kind: 'bumper' }));
		expect(list.status).toBe(200);
		expect(await list.json()).toMatchObject({ ok: true, items: [{ mediaDid, title: content.title, kind: 'bumper' }] });
		const selectors = [
			new URLSearchParams({ view: 'branded-file', mediaDid }),
			new URLSearchParams({ view: 'branded-file', contentDid: content.did }),
			new URLSearchParams({ view: 'branded-file', contentDid: content.did, mediaDid })
		];
		for (const selector of selectors) {
			const download = await get(selector);
			expect(download.status).toBe(200);
			expect(download.headers.get('content-type')).toBe('video/mp4');
			expect(download.headers.get('content-disposition')).toBe('attachment');
			expect(await download.text()).toBe('branded fixture bytes');
		}
	});

	it.each([
		['POST', postCommand],
		['PUT', putCommand],
		['PATCH', patchCommand],
		['DELETE', deleteCommand]
	] as const)('closes the %s write path with a classified reason', async (_method, handler) => {
		const response = await handler(cloudEvent({}));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'write_path_not_open',
			reason: 'release_1_read_only'
		});
	});
});

function envEvent(options: {
	env?: string;
	rawBody?: string;
	deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
	origin?: string;
	cookieOps?: CookieOp[];
}) {
	const body = options.rawBody ?? JSON.stringify({ env: options.env ?? 'dev' });
	const headers: Record<string, string> = { 'content-type': 'application/json' };
	if (options.origin) headers.origin = options.origin;
	const request = new Request('https://studio.example/api/studio-env', {
		method: 'POST',
		headers,
		body
	});
	const ops = options.cookieOps ?? [];
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'dev' } },
		locals: {
			requestId: 'req-env',
			deploymentEnv: options.deploymentEnv ?? 'dev',
			studioEnv: 'dev',
			user: { isAuthenticated: true, id: 'actor-1', email: 'actor@example.com', roles: [] }
		},
		cookies: cookieJar(ops),
		fetch: undefined
	} as never;
}

describe('POST /api/studio-env', () => {
	it('refuses an unknown environment with no cookie change', async () => {
		const ops: CookieOp[] = [];
		const response = await switchEnv(envEvent({ env: 'staging', cookieOps: ops }));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ ok: false, error: 'env_unknown' });
		expect(ops).toEqual([]);
	});

	it('refuses a feature deployment selecting prod without a cookie change', async () => {
		const ops: CookieOp[] = [];
		const response = await switchEnv(
			envEvent({ env: 'prod', deploymentEnv: 'feature', cookieOps: ops })
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ ok: false, error: 'env_unsupported' });
		expect(ops).toEqual([]);
	});

	it('refuses a local deployment', async () => {
		const ops: CookieOp[] = [];
		const response = await switchEnv(
			envEvent({ env: 'prod', deploymentEnv: 'local', cookieOps: ops })
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ ok: false, error: 'env_unsupported' });
		expect(ops).toEqual([]);
	});

	it('refuses a cross-origin switch before any cookie change', async () => {
		const ops: CookieOp[] = [];
		const response = await switchEnv(
			envEvent({ env: 'prod', origin: 'https://evil.example', cookieOps: ops })
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'origin_mismatch' });
		expect(ops).toEqual([]);
	});

	it('clears auth, selection, and env-scoped state before setting studio_env_v1', async () => {
		const ops: CookieOp[] = [];
		const response = await switchEnv(envEvent({ env: 'prod', cookieOps: ops }));
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(await response.json()).toEqual({ ok: true, env: 'prod' });

		const last = ops.at(-1);
		expect(last).toEqual({ type: 'set', name: 'studio_env_v1', value: 'prod' });
		expect(ops.every((op, index) => index === ops.length - 1 || op.type === 'delete')).toBe(true);

		const deleted = new Set(ops.filter((op) => op.type === 'delete').map((op) => op.name));
		expect(deleted).toContain('access_token');
		expect(deleted).toContain('refresh_token');
		expect(deleted).toContain('studio_showrunner_v1');
	});

	it('refuses malformed JSON without a cookie change', async () => {
		const ops: CookieOp[] = [];
		const response = await switchEnv(envEvent({ rawBody: '{not json', cookieOps: ops }));
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({ ok: false, error: 'env_request_invalid' });
		expect(ops).toEqual([]);
	});
});
