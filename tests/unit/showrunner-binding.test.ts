// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it, vi } from 'vitest';
import {
	bindingProvenance,
	crossEnvDataplaneRefusal,
	fetchShowrunnerBinding,
	parseShowrunnerBinding,
	type ShowrunnerSessionBinding
} from '../../src/lib/server/showrunner-binding';
import { GET as getBinding } from '../../src/routes/api/showrunner/binding/+server';
import {
	STUDIO_SHOWRUNNER_COOKIE,
	serializeSelection
} from '../../src/lib/server/showrunner-selection';

const baseUrl = 'https://showrunner.test';
const allowedOrigins = ['https://showrunner.test'];

const validPayload = {
	ok: true,
	schemaVersion: 'showrunner-session-binding/1',
	authenticated: true,
	actorId: 'actor-1',
	sub: 'sub-1',
	email: 'actor@example.com',
	did: 'did:webvh:showrunner:gold-hour',
	siteDid: 'did:webvh:site:gold-hour',
	role: 'member',
	membershipStatus: 'active',
	ownerFallback: false,
	resolvedAt: '2026-11-14T00:00:00.000Z',
	source: 'sentinel-validate'
} satisfies ShowrunnerSessionBinding;

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function fetchReturning(response: Response | Promise<Response>) {
	return vi.fn().mockResolvedValue(response) as unknown as typeof fetch;
}

describe('fetchShowrunnerBinding status mapping', () => {
	it('parses the exact contract on 200 and sends the bearer', async () => {
		const fetchFn = fetchReturning(jsonResponse(validPayload));
		const result = await fetchShowrunnerBinding({
			baseUrl,
			accessToken: 'token',
			fetchFn,
			allowedOrigins
		});
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error('expected success');
		expect(result.binding).toMatchObject({
			schemaVersion: 'showrunner-session-binding/1',
			actorId: 'actor-1',
			did: 'did:webvh:showrunner:gold-hour',
			membershipStatus: 'active'
		});
		expect(fetchFn).toHaveBeenCalledWith(
			'https://showrunner.test/api/session-binding',
			expect.objectContaining({
				method: 'GET',
				redirect: 'error',
				cache: 'no-store',
				headers: expect.objectContaining({ authorization: 'Bearer token' })
			})
		);
	});

	it('refuses an unknown contract major with a mismatch', async () => {
		const result = await fetchShowrunnerBinding({
			baseUrl,
			accessToken: 'token',
			fetchFn: fetchReturning(
				jsonResponse({ ...validPayload, schemaVersion: 'showrunner-session-binding/2' })
			)
		});
		expect(result).toMatchObject({
			ok: false,
			class: 'showrunner_binding_contract_mismatch',
			status: 502
		});
	});

	it('refuses any schemaVersion other than the exact v1 literal', () => {
		expect(() =>
			parseShowrunnerBinding({ ...validPayload, schemaVersion: 'showrunner-session-binding/1.4' })
		).toThrow(/showrunner_binding_contract_mismatch/);
	});

	it('refuses an extra key (exact-key discipline)', () => {
		expect(() => parseShowrunnerBinding({ ...validPayload, extra: true })).toThrow(
			/showrunner_binding_contract_mismatch/
		);
	});

	it('parses a non-member binding with a null role', () => {
		const binding = parseShowrunnerBinding({
			...validPayload,
			membershipStatus: 'none',
			role: null,
			ownerFallback: false
		});
		expect(binding.membershipStatus).toBe('none');
		expect(binding.role).toBeNull();
	});

	it('enforces the membership/role invariants', () => {
		expect(() =>
			parseShowrunnerBinding({
				...validPayload,
				membershipStatus: 'none',
				role: 'member'
			})
		).toThrow(/showrunner_binding_contract_mismatch/);
		expect(() =>
			parseShowrunnerBinding({
				...validPayload,
				membershipStatus: 'none',
				role: null,
				ownerFallback: true
			})
		).toThrow(/showrunner_binding_contract_mismatch/);
		expect(() => parseShowrunnerBinding({ ...validPayload, role: null })).toThrow(
			/showrunner_binding_contract_mismatch/
		);
	});

	it('refuses a non-literal source or an unauthenticated 200 body', () => {
		expect(() => parseShowrunnerBinding({ ...validPayload, source: 'other' })).toThrow(
			/showrunner_binding_contract_mismatch/
		);
		expect(() => parseShowrunnerBinding({ ...validPayload, authenticated: false })).toThrow(
			/showrunner_binding_contract_mismatch/
		);
		expect(() =>
			parseShowrunnerBinding({ ...validPayload, resolvedAt: '2026-11-14T00:00:00+00:00' })
		).toThrow(/showrunner_binding_contract_mismatch/);
	});

	it('refuses a malformed contract body', async () => {
		const result = await fetchShowrunnerBinding({
			baseUrl,
			accessToken: 'token',
			fetchFn: fetchReturning(jsonResponse({ ...validPayload, did: undefined }))
		});
		expect(result).toMatchObject({
			ok: false,
			class: 'showrunner_binding_contract_mismatch'
		});
	});

	it.each([
		[401, 'binding_authentication_required', 401],
		[403, 'probe_forbidden', 403],
		[429, 'probe_rate_limited', 429],
		[500, 'probe_error', 502],
		[503, 'probe_error', 502]
	] as const)('maps HTTP %s to %s', async (upstream, errorClass, status) => {
		const result = await fetchShowrunnerBinding({
			baseUrl,
			accessToken: 'token',
			fetchFn: fetchReturning(jsonResponse({ ok: false }, upstream))
		});
		expect(result).toMatchObject({
			ok: false,
			class: errorClass,
			status,
			upstreamStatus: upstream
		});
	});

	it.each([404, 405] as const)('maps HTTP %s to receiver_absent', async (upstream) => {
		const result = await fetchShowrunnerBinding({
			baseUrl,
			accessToken: 'token',
			fetchFn: fetchReturning(jsonResponse({ ok: false }, upstream))
		});
		expect(result).toMatchObject({
			ok: false,
			class: 'showrunner_binding_unavailable',
			status: 404,
			subReason: 'receiver_absent',
			upstreamStatus: upstream
		});
	});

	it('maps a network failure to probe_error', async () => {
		const fetchFn = vi
			.fn()
			.mockRejectedValue(new Error('socket hang up')) as unknown as typeof fetch;
		const result = await fetchShowrunnerBinding({ baseUrl, accessToken: 'token', fetchFn });
		expect(result).toMatchObject({ ok: false, class: 'probe_error', status: 502 });
	});

	it('refuses a non-https base URL before any fetch', async () => {
		const fetchFn = fetchReturning(jsonResponse(validPayload));
		const result = await fetchShowrunnerBinding({
			baseUrl: 'http://showrunner.test',
			accessToken: 'token',
			fetchFn
		});
		expect(result).toMatchObject({ ok: false, class: 'probe_error' });
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it('refuses userinfo and an origin outside the resolved plane', async () => {
		const userinfo = await fetchShowrunnerBinding({
			baseUrl: 'https://user:pass@showrunner.test',
			accessToken: 'token',
			fetchFn: fetchReturning(jsonResponse(validPayload))
		});
		expect(userinfo).toMatchObject({ ok: false, class: 'probe_error' });

		const foreign = await fetchShowrunnerBinding({
			baseUrl,
			accessToken: 'token',
			fetchFn: fetchReturning(jsonResponse(validPayload)),
			allowedOrigins: ['https://other.test']
		});
		expect(foreign).toMatchObject({ ok: false, class: 'probe_error' });
	});
});

describe('bindingProvenance', () => {
	it('maps a member, a non-member, and an owner', () => {
		expect(bindingProvenance(validPayload)).toBe('member');
		expect(
			bindingProvenance({
				...validPayload,
				membershipStatus: 'none',
				role: null,
				ownerFallback: false
			})
		).toBe('none');
		expect(bindingProvenance({ ...validPayload, role: 'owner' })).toBe('owner');
		expect(bindingProvenance({ ...validPayload, ownerFallback: true })).toBe('owner');
	});

	it('never upgrades an owner fallback to member', () => {
		expect(bindingProvenance({ ...validPayload, role: 'member', ownerFallback: true })).toBe(
			'owner'
		);
	});

	it('does not claim membership for an unauthenticated binding', () => {
		expect(
			bindingProvenance({
				...validPayload,
				authenticated: false
			} as unknown as ShowrunnerSessionBinding)
		).toBe('none');
	});
});

describe('crossEnvDataplaneRefusal', () => {
	it('allows the deployment data plane', () => {
		expect(crossEnvDataplaneRefusal({ deploymentEnv: 'dev', studioEnv: 'dev' })).toBeNull();
		expect(crossEnvDataplaneRefusal({ deploymentEnv: 'prod', studioEnv: 'prod' })).toBeNull();
		expect(crossEnvDataplaneRefusal({ deploymentEnv: 'feature', studioEnv: 'dev' })).toBeNull();
		expect(crossEnvDataplaneRefusal({ deploymentEnv: 'local', studioEnv: 'local' })).toBeNull();
	});

	it('refuses a cross-environment data-plane read', () => {
		expect(crossEnvDataplaneRefusal({ deploymentEnv: 'dev', studioEnv: 'prod' })).toMatchObject({
			error: 'cross_env_dataplane_refused'
		});
		expect(crossEnvDataplaneRefusal({ deploymentEnv: 'prod', studioEnv: 'dev' })).toMatchObject({
			error: 'cross_env_dataplane_refused'
		});
	});
});

interface CookieOp {
	type: 'set' | 'delete';
	name: string;
	value?: string;
	options?: Record<string, unknown>;
}

const selection = { did: validPayload.did, slug: 'gold-hour' };
const siteDid = validPayload.siteDid;

function site(overrides: Record<string, unknown> = {}) {
	return {
		site_did: siteDid,
		showrunner_did: validPayload.did,
		showrunner_slug: 'gold-hour',
		site_slug: 'dev',
		name: 'Gold Hour',
		character_badge_name: null,
		character_badge_label: null,
		domain: 'gold.example.com',
		status: 'active',
		...overrides
	};
}

function directoryResponse(rows: unknown[] = [site()]): Response {
	return jsonResponse({ success: true, data: { sites: rows, total: rows.length } });
}

function bindingRouteFetch(bindingResponse: Response = jsonResponse(validPayload)) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/api/sites')) return directoryResponse();
		if (url === 'https://gold.example.com/api/session-binding') return bindingResponse;
		throw new Error(`unexpected fetch ${url}`);
	}) as unknown as typeof fetch;
}

function cloudBindingEvent(overrides: {
	authSource?: 'bearer' | 'session-cookie' | 'test';
	accessToken?: string | null;
	deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
	studioEnv?: 'local' | 'dev' | 'prod';
	cookie?: string | null;
	fetch?: typeof fetch;
	cookieOps?: CookieOp[];
}) {
	const request = new Request('https://studio.example/api/showrunner/binding');
	const ops = overrides.cookieOps ?? [];
	const cookie =
		overrides.cookie === undefined ? serializeSelection(selection) : overrides.cookie;
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'dev' } },
		locals: {
			requestId: 'req-1',
			deploymentEnv: overrides.deploymentEnv ?? 'dev',
			studioEnv: overrides.studioEnv ?? 'dev',
			authSource: overrides.authSource ?? 'bearer',
			accessToken: overrides.accessToken === undefined ? 'token' : overrides.accessToken,
			user: { isAuthenticated: true, id: 'actor-1', email: 'actor@example.com', roles: [] }
		},
		cookies: {
			get: (name: string) => (name === STUDIO_SHOWRUNNER_COOKIE ? cookie : null),
			set: (name: string, value: string, options?: Record<string, unknown>) =>
				ops.push({ type: 'set', name, value, options }),
			delete: (name: string, options?: Record<string, unknown>) =>
				ops.push({ type: 'delete', name, options })
		},
		fetch: overrides.fetch
	} as never;
}

describe('GET /api/showrunner/binding', () => {
	it('requires a bearer', async () => {
		const response = await getBinding(
			cloudBindingEvent({ authSource: 'session-cookie', accessToken: null })
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authentication_required' });
	});

	it('refuses a cross-environment data-plane read', async () => {
		const response = await getBinding(
			cloudBindingEvent({ deploymentEnv: 'dev', studioEnv: 'prod' })
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'cross_env_dataplane_refused'
		});
	});

	it('requires a selection', async () => {
		const response = await getBinding(cloudBindingEvent({ cookie: null }));
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({ ok: false, error: 'showrunner_unselected' });
	});

	it('clears a v1/tampered selection instead of using it', async () => {
		const ops: CookieOp[] = [];
		const response = await getBinding(
			cloudBindingEvent({
				cookie: JSON.stringify({ ...selection, siteDid }),
				cookieOps: ops
			})
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_selection_invalid'
		});
		expect(ops.map((op) => op.name)).toContain(STUDIO_SHOWRUNNER_COOKIE);
		expect(ops.map((op) => op.name)).toContain('studio_showrunner_v1');
	});

	it('refuses a Showrunner missing from the directory', async () => {
		const response = await getBinding(
			cloudBindingEvent({
				fetch: vi.fn(async (input: RequestInfo | URL) => {
					if (String(input).endsWith('/api/sites')) return directoryResponse([]);
					throw new Error('unexpected fetch');
				}) as unknown as typeof fetch
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_unresolved'
		});
	});

	it('refuses a site with no public address with site_address_missing', async () => {
		const response = await getBinding(
			cloudBindingEvent({
				fetch: vi.fn(async (input: RequestInfo | URL) => {
					if (String(input).endsWith('/api/sites')) {
						return directoryResponse([site({ domain: null })]);
					}
					throw new Error('unexpected fetch');
				}) as unknown as typeof fetch
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'site_address_missing'
		});
	});

	it('refuses an invalid site address with site_address_invalid', async () => {
		const response = await getBinding(
			cloudBindingEvent({
				fetch: vi.fn(async (input: RequestInfo | URL) => {
					if (String(input).endsWith('/api/sites')) {
						return directoryResponse([site({ domain: '127.0.0.1' })]);
					}
					throw new Error('unexpected fetch');
				}) as unknown as typeof fetch
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'site_address_invalid'
		});
	});

	it('returns the contract with no-store and never the token', async () => {
		const response = await getBinding(
			cloudBindingEvent({ fetch: bindingRouteFetch(jsonResponse(validPayload)) })
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			schemaVersion: 'showrunner-session-binding/1',
			actorId: 'actor-1'
		});
		expect(JSON.stringify(body)).not.toContain('token');
	});

	it('returns the classified receiver-absent failure', async () => {
		const response = await getBinding(
			cloudBindingEvent({ fetch: bindingRouteFetch(jsonResponse({ ok: false }, 404)) })
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'showrunner_binding_unavailable',
			sub_reason: 'receiver_absent'
		});
	});

	it('refuses a probe that answered for another site', async () => {
		const response = await getBinding(
			cloudBindingEvent({
				fetch: bindingRouteFetch(
					jsonResponse({ ...validPayload, siteDid: 'did:webvh:site:other' })
				)
			})
		);
		expect(response.status).toBe(409);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'selection_binding_mismatch'
		});
	});
});
