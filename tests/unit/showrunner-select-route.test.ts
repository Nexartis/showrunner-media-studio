// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, describe, expect, it, vi } from 'vitest';
import { POST as selectShowrunner } from '../../src/routes/api/showrunner/select/+server';
import {
	resolveSelection,
	STUDIO_SHOWRUNNER_COOKIE
} from '../../src/lib/server/showrunner-selection';

const selection = {
	did: 'did:webvh:showrunner:gold-hour',
	slug: 'gold-hour',
	siteDid: 'did:webvh:site:gold-hour'
};

const bindingPayload = {
	ok: true,
	schemaVersion: 'showrunner-session-binding/1',
	authenticated: true,
	actorId: 'actor-1',
	sub: 'sub-1',
	email: 'actor@example.com',
	did: selection.did,
	siteDid: selection.siteDid,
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

function bindingFetch(binding: unknown = bindingPayload): typeof fetch {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/api/session-binding')) return jsonResponse(binding);
		return new Response('not found', { status: 404 });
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
	const rawBody =
		overrides.rawBody ?? JSON.stringify(overrides.body ?? { ...selection, extra: 'ignored' });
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
		body: JSON.stringify(selection)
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

	it('refuses a selection that does not match the re-read binding', async () => {
		const ops: CookieOp[] = [];
		const other = { ...bindingPayload, did: 'did:webvh:showrunner:other' };
		const response = await selectShowrunner(
			cloudEvent({ fetch: bindingFetch(other), cookieOps: ops })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'selection_binding_mismatch'
		});
		expect(ops).toEqual([]);
	});

	it('refuses a matching binding with no membership', async () => {
		const ops: CookieOp[] = [];
		const none = {
			...bindingPayload,
			membershipStatus: 'none',
			role: null,
			ownerFallback: false
		};
		const response = await selectShowrunner(
			cloudEvent({ fetch: bindingFetch(none), cookieOps: ops })
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'membership_denied' });
		expect(ops).toEqual([]);
	});

	it('refuses malformed identifiers', async () => {
		const response = await selectShowrunner(
			cloudEvent({
				body: { ...selection, slug: 'https://attacker.example' },
				fetch: bindingFetch()
			})
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_selection_invalid'
		});
	});

	it('sets the httpOnly selection cookie and returns the binding on success', async () => {
		const ops: CookieOp[] = [];
		const response = await selectShowrunner(
			cloudEvent({ fetch: bindingFetch(), cookieOps: ops })
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');

		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			selection,
			binding: { did: selection.did, siteDid: selection.siteDid, membershipStatus: 'active' }
		});
		expect(body).not.toHaveProperty('accessToken');

		const set = ops.find((op) => op.type === 'set');
		expect(set).toBeDefined();
		expect(set?.name).toBe(STUDIO_SHOWRUNNER_COOKIE);
		expect(resolveSelection(set?.value)).toEqual(selection);
		expect(set?.options).toMatchObject({
			path: '/',
			httpOnly: true,
			secure: true,
			sameSite: 'lax'
		});
	});

	it('surfaces a failed binding probe as its class, never a selection', async () => {
		const ops: CookieOp[] = [];
		const fetchFn = vi.fn(async () =>
			jsonResponse({ error: 'unauthorized' }, 401)
		) as unknown as typeof fetch;
		const response = await selectShowrunner(cloudEvent({ fetch: fetchFn, cookieOps: ops }));
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'binding_authentication_required'
		});
		expect(ops).toEqual([]);
	});
});
