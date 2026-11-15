// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as selectShowrunner } from '../../src/routes/api/showrunner/select/+server';
import {
	resolveSelection,
	STUDIO_SHOWRUNNER_COOKIE
} from '../../src/lib/server/showrunner-selection';

const did = 'did:webvh:showrunner:gold-hour';
const devSiteDid = 'did:webvh:site:gold-hour:dev';
const wwwSiteDid = 'did:webvh:site:gold-hour:www';

const names = [
	{
		did,
		slug: 'gold-hour',
		name: 'Gold Hour',
		description: 'Bound showrunner',
		logoUrl: null
	}
];

function site(overrides: Record<string, unknown> = {}) {
	return {
		site_did: devSiteDid,
		showrunner_did: did,
		showrunner_slug: 'gold-hour',
		site_slug: 'dev',
		name: 'Gold Hour Dev',
		character_badge_name: null,
		character_badge_label: null,
		domain: 'gold.example.com',
		status: 'active',
		...overrides
	};
}

const sites = [
	site(),
	site({
		site_did: wwwSiteDid,
		site_slug: 'www',
		name: 'Gold Hour WWW',
		domain: 'www.gold.example.com'
	})
];

const bindingPayload = {
	ok: true,
	schemaVersion: 'showrunner-session-binding/1',
	authenticated: true,
	actorId: 'actor-1',
	sub: 'sub-1',
	email: 'actor@example.com',
	did,
	siteDid: devSiteDid,
	role: 'member',
	membershipStatus: 'active',
	ownerFallback: false,
	resolvedAt: '2026-11-14T00:00:00.000Z',
	source: 'sentinel-validate'
};

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function directoryResponse(rows: unknown[] = sites): Response {
	return jsonResponse({ success: true, data: { sites: rows, total: rows.length } });
}

function selectFetch(options: {
	binding?: unknown;
	sites?: unknown[];
	catalog?: unknown[];
} = {}) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/api/sites')) return directoryResponse(options.sites ?? sites);
		if (url.endsWith('/api/showrunners')) {
			const rows = options.catalog ?? names;
			return jsonResponse({ success: true, data: { showrunners: rows, total: rows.length } });
		}
		if (url.endsWith('/api/session-binding')) {
			return jsonResponse(options.binding ?? bindingPayload);
		}
		throw new Error(`unexpected fetch ${url}`);
	}) as unknown as typeof fetch;
}

interface CookieOp {
	type: 'set' | 'delete';
	name: string;
	value?: string;
	options?: Record<string, unknown>;
}

function cookieJar(ops: CookieOp[]) {
	return {
		get: () => null,
		set: (name: string, value: string, options?: Record<string, unknown>) =>
			ops.push({ type: 'set', name, value, options }),
		delete: (name: string, options?: Record<string, unknown>) =>
			ops.push({ type: 'delete', name, options })
	};
}

function cloudEvent(overrides: {
	authSource?: 'bearer' | 'session-cookie' | 'test';
	accessToken?: string | null;
	deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
	studioEnv?: 'local' | 'dev' | 'prod';
	body?: unknown;
	rawBody?: string;
	fetch?: typeof fetch;
	cookieOps?: CookieOp[];
}) {
	const rawBody = overrides.rawBody ?? JSON.stringify(overrides.body ?? { did });
	const request = new Request('https://studio.example/api/showrunner/select', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: rawBody
	});
	const ops = overrides.cookieOps ?? [];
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
		cookies: cookieJar(ops),
		fetch: overrides.fetch
	} as never;
}

function localEvent() {
	const request = new Request('http://localhost/api/showrunner/select', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify({ did })
	});
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' } },
		locals: {
			requestId: 'req-local',
			deploymentEnv: 'local',
			studioEnv: 'local',
			authSource: 'test',
			accessToken: null
		},
		cookies: cookieJar([]),
		fetch: undefined
	} as never;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('POST /api/showrunner/select', () => {
	it('refuses the local sidecar — there is no remote binding', async () => {
		const response = await selectShowrunner(localEvent());
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_binding_unavailable',
			status: 404
		});
	});

	it('requires a bearer session', async () => {
		const ops: CookieOp[] = [];
		const response = await selectShowrunner(
			cloudEvent({ authSource: 'session-cookie', accessToken: null, cookieOps: ops })
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'authentication_required'
		});
		expect(ops).toEqual([]);
	});

	it('refuses a cross-environment data-plane selection before touching cookies', async () => {
		const ops: CookieOp[] = [];
		const response = await selectShowrunner(
			cloudEvent({ deploymentEnv: 'dev', studioEnv: 'prod', cookieOps: ops })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'cross_env_dataplane_refused'
		});
		expect(ops).toEqual([]);
	});

	it('refuses a malformed DID', async () => {
		const response = await selectShowrunner(
			cloudEvent({ body: { did: 'https://attacker.example' } })
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_selection_invalid'
		});
	});

	it('refuses a body carrying a site address', async () => {
		const response = await selectShowrunner(
			cloudEvent({ body: { did, siteOrigin: 'https://attacker.example' } })
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_selection_invalid'
		});
	});

	it('refuses a Showrunner that is not in the directory', async () => {
		const response = await selectShowrunner(
			cloudEvent({ fetch: selectFetch({ sites: [], catalog: [] }) })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_unresolved'
		});
	});

	it('refuses a Showrunner with no ready site', async () => {
		const response = await selectShowrunner(
			cloudEvent({ fetch: selectFetch({ sites: [site({ domain: null })] }) })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'site_address_missing'
		});
	});

	it('refuses a Showrunner whose sites are all invalid', async () => {
		const response = await selectShowrunner(
			cloudEvent({ fetch: selectFetch({ sites: [site({ domain: '127.0.0.1' })] }) })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'site_address_invalid'
		});
	});

	it('resolves domain-first and probes only that site origin', async () => {
		const ops: CookieOp[] = [];
		const fetchFn = selectFetch();
		const response = await selectShowrunner(cloudEvent({ fetch: fetchFn, cookieOps: ops }));
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(fetchFn).toHaveBeenCalledWith(
			'https://gold.example.com/api/session-binding',
			expect.objectContaining({
				headers: expect.objectContaining({ authorization: 'Bearer token' })
			})
		);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			selection: { did, slug: 'gold-hour' },
			site: {
				siteDid: devSiteDid,
				siteSlug: 'dev',
				siteOrigin: 'https://gold.example.com'
			},
			binding: { did, siteDid: devSiteDid, membershipStatus: 'active' }
		});
		expect(body).not.toHaveProperty('accessToken');

		const set = ops.find((op) => op.type === 'set');
		expect(set?.name).toBe(STUDIO_SHOWRUNNER_COOKIE);
		expect(resolveSelection(set?.value)).toEqual({ did, slug: 'gold-hour' });
		expect(set?.value).not.toContain('siteDid');
		expect(set?.value).not.toContain('origin');
		expect(set?.options).toMatchObject({
			path: '/',
			httpOnly: true,
			secure: true,
			sameSite: 'lax'
		});
	});

	it('honours a valid siteSlug that belongs to the Showrunner', async () => {
		const fetchFn = selectFetch({
			binding: { ...bindingPayload, siteDid: wwwSiteDid }
		});
		const response = await selectShowrunner(
			cloudEvent({ body: { did, siteSlug: 'www' }, fetch: fetchFn })
		);
		expect(response.status).toBe(200);
		expect(fetchFn).toHaveBeenCalledWith(
			'https://www.gold.example.com/api/session-binding',
			expect.anything()
		);
		expect(await response.json()).toMatchObject({
			ok: true,
			site: { siteDid: wwwSiteDid, siteSlug: 'www', siteOrigin: 'https://www.gold.example.com' }
		});
	});

	it('refuses an unknown siteSlug', async () => {
		const ops: CookieOp[] = [];
		const response = await selectShowrunner(
			cloudEvent({ body: { did, siteSlug: 'nope' }, fetch: selectFetch(), cookieOps: ops })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'site_address_missing'
		});
		expect(ops.filter((op) => op.type === 'set')).toEqual([]);
	});

	it('refuses a probe that answered for another site', async () => {
		const ops: CookieOp[] = [];
		const response = await selectShowrunner(
			cloudEvent({
				fetch: selectFetch({
					binding: { ...bindingPayload, siteDid: 'did:webvh:site:other' }
				}),
				cookieOps: ops
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'selection_binding_mismatch'
		});
		expect(ops.filter((op) => op.type === 'set')).toEqual([]);
	});

	it('refuses a binding for another Showrunner', async () => {
		const response = await selectShowrunner(
			cloudEvent({
				fetch: selectFetch({
					binding: { ...bindingPayload, did: 'did:webvh:showrunner:other' }
				})
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'selection_binding_mismatch'
		});
	});

	it('refuses a matching binding with no membership', async () => {
		const ops: CookieOp[] = [];
		const response = await selectShowrunner(
			cloudEvent({
				fetch: selectFetch({
					binding: {
						...bindingPayload,
						membershipStatus: 'none',
						role: null,
						ownerFallback: false
					}
				}),
				cookieOps: ops
			})
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'membership_denied' });
		expect(ops.filter((op) => op.type === 'set')).toEqual([]);
	});

	it('surfaces a failed binding probe as its class, never a selection', async () => {
		const ops: CookieOp[] = [];
		const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.endsWith('/api/sites')) return directoryResponse();
			if (url.endsWith('/api/showrunners')) {
				return jsonResponse({ success: true, data: { showrunners: names, total: 1 } });
			}
			if (url.endsWith('/api/session-binding')) {
				return jsonResponse({ error: 'unauthorized' }, 401);
			}
			throw new Error(`unexpected fetch ${url}`);
		}) as unknown as typeof fetch;
		const response = await selectShowrunner(cloudEvent({ fetch: fetchFn, cookieOps: ops }));
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'binding_authentication_required'
		});
		expect(ops.filter((op) => op.type === 'set')).toEqual([]);
	});
});
