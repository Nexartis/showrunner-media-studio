// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it, vi } from 'vitest';
import {
	fetchShowrunnerCatalog,
	localPreviewCatalog,
	mapCatalogRows,
	type CatalogGatewayRow,
	type ShowrunnerBindingResult,
	type ShowrunnerSessionBinding
} from '../../src/lib/server/showrunner-binding';
import { serializeSelection } from '../../src/lib/server/showrunner-selection';
import { GET as getCatalog } from '../../src/routes/api/showrunners/+server';

const rows: CatalogGatewayRow[] = [
	{
		did: 'did:webvh:showrunner:gold-hour',
		slug: 'gold-hour',
		name: 'Gold Hour',
		description: 'Bound showrunner',
		logoUrl: null
	},
	{
		did: 'did:webvh:showrunner:other',
		slug: 'other',
		name: 'Other Showrunner',
		description: 'Catalog-only row',
		logoUrl: 'https://cdn.example.com/other.png'
	}
];

const selection = {
	did: rows[0].did,
	slug: rows[0].slug,
	siteDid: 'did:webvh:site:gold-hour'
};

const bindingPayload: ShowrunnerSessionBinding = {
	ok: true,
	schemaVersion: 'showrunner-session-binding/1',
	authenticated: true,
	actorId: 'actor-1',
	sub: 'sub-1',
	email: 'actor@example.com',
	did: rows[0].did,
	siteDid: selection.siteDid,
	role: 'member',
	membershipStatus: 'active',
	ownerFallback: false,
	resolvedAt: '2026-11-14T00:00:00.000Z',
	source: 'sentinel-validate'
};

function bindingSuccess(
	overrides: Partial<ShowrunnerSessionBinding> = {}
): ShowrunnerBindingResult {
	return {
		ok: true,
		status: 200,
		binding: { ...bindingPayload, ...overrides },
		checkedAt: '2026-11-14T00:00:00.000Z'
	};
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

describe('mapCatalogRows provenance', () => {
	it('marks the bound row as member and every other row unreachable', () => {
		const mapped = mapCatalogRows({
			rows,
			binding: bindingSuccess(),
			selection: null
		});
		expect(mapped.showrunners.map((row) => row.provenance)).toEqual(['member', 'unreachable']);
		expect(mapped.coverage).toMatchObject({
			total: 2,
			bound: 1,
			reachable: 1,
			member: 1,
			unreachable: 1
		});
		expect(mapped.boundDid).toBe(rows[0].did);
	});

	it('maps an owner fallback to owner, never member', () => {
		const mapped = mapCatalogRows({
			rows,
			binding: bindingSuccess({ role: 'member', ownerFallback: true }),
			selection: null
		});
		expect(mapped.showrunners[0].provenance).toBe('owner');
		expect(mapped.coverage.owner).toBe(1);
		expect(mapped.coverage.member).toBe(0);
	});

	it('maps a non-member binding to none', () => {
		const mapped = mapCatalogRows({
			rows,
			binding: bindingSuccess({
				membershipStatus: 'none',
				role: null,
				ownerFallback: false
			}),
			selection
		});
		expect(mapped.showrunners[0].provenance).toBe('none');
		expect(mapped.coverage.none).toBe(1);
		expect(mapped.coverage.reachable).toBe(0);
	});

	it('keeps the bound row listed with the probe class when the probe fails', () => {
		const mapped = mapCatalogRows({
			rows,
			binding: {
				ok: false,
				class: 'showrunner_binding_unavailable',
				code: 'showrunner_binding_unavailable',
				status: 404,
				message: 'receiver absent',
				subReason: 'receiver_absent',
				checkedAt: '2026-11-14T00:00:00.000Z'
			},
			selection
		});
		expect(mapped.showrunners[0]).toMatchObject({
			provenance: 'listed',
			probeClass: 'showrunner_binding_unavailable'
		});
		expect(mapped.showrunners[1].provenance).toBe('unreachable');
		expect(mapped.showrunners.some((row) => row.provenance === 'none')).toBe(false);
		expect(mapped.probe).toMatchObject({
			status: 'failed',
			class: 'showrunner_binding_unavailable'
		});
		expect(mapped.note).toContain('not confirmed');
	});

	it('marks the selected row listed when no probe ran', () => {
		const mapped = mapCatalogRows({ rows, binding: null, selection });
		expect(mapped.showrunners[0].provenance).toBe('listed');
		expect(mapped.showrunners[1].provenance).toBe('unreachable');
		expect(mapped.probe.status).toBe('not_probed');
		expect(mapped.note).toContain('was not probed');
	});

	it('marks every row unreachable when neither a binding nor a selection names one', () => {
		const mapped = mapCatalogRows({ rows, binding: null, selection: null });
		expect(mapped.showrunners.every((row) => row.provenance === 'unreachable')).toBe(true);
		expect(mapped.coverage.bound).toBe(0);
	});
});

describe('local preview catalog', () => {
	it('is never a live membership claim', () => {
		const catalog = localPreviewCatalog();
		expect(catalog.showrunners).toHaveLength(1);
		expect(catalog.showrunners[0].provenance).toBe('listed');
		expect(catalog.probe.status).toBe('not_probed');
		expect(catalog.note).toContain('preview');
	});
});

describe('fetchShowrunnerCatalog', () => {
	const baseUrl = 'https://gateway.test';
	const allowedOrigins = ['https://gateway.test'];

	it('parses the gateway contract and sends the bearer', async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValue(
				jsonResponse({ success: true, data: { showrunners: rows, total: 2 } })
			) as unknown as typeof fetch;
		const result = await fetchShowrunnerCatalog({
			baseUrl,
			accessToken: 'token',
			fetchFn,
			allowedOrigins
		});
		expect(result).toMatchObject({ ok: true, total: 2 });
		if (!result.ok) throw new Error('expected success');
		expect(result.rows).toHaveLength(2);
		expect(fetchFn).toHaveBeenCalledWith(
			'https://gateway.test/api/showrunners',
			expect.objectContaining({
				redirect: 'error',
				cache: 'no-store',
				headers: expect.objectContaining({ authorization: 'Bearer token' })
			})
		);
	});

	it.each([
		[401, 'authentication_required', 401],
		[403, 'catalog_forbidden', 403],
		[500, 'catalog_error', 502]
	] as const)('maps HTTP %s to %s', async (upstream, errorClass, status) => {
		const result = await fetchShowrunnerCatalog({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi
				.fn()
				.mockResolvedValue(jsonResponse({ success: false }, upstream)) as unknown as typeof fetch
		});
		expect(result).toMatchObject({ ok: false, class: errorClass, status });
	});

	it('maps a network failure to catalog_unreachable', async () => {
		const result = await fetchShowrunnerCatalog({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch
		});
		expect(result).toMatchObject({ ok: false, class: 'catalog_unreachable', status: 502 });
	});

	it('refuses an invalid row instead of silently dropping it', async () => {
		const result = await fetchShowrunnerCatalog({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi.fn().mockResolvedValue(
				jsonResponse({
					success: true,
					data: { showrunners: [{ did: rows[0].did, slug: '', name: 'broken' }], total: 1 }
				})
			) as unknown as typeof fetch
		});
		expect(result).toMatchObject({ ok: false, class: 'catalog_error', status: 502 });
	});
});

function catalogEvent(overrides: {
	authSource?: 'bearer' | 'session-cookie' | 'test';
	accessToken?: string | null;
	deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
	studioEnv?: 'local' | 'dev' | 'prod';
	cookie?: string | null;
	fetch?: typeof fetch;
	env?: Record<string, unknown>;
}) {
	const request = new Request('https://studio.example/api/showrunners');
	return {
		request,
		url: new URL(request.url),
		platform: {
			env: overrides.env ?? { MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'dev' }
		},
		locals: {
			requestId: 'req-1',
			deploymentEnv: overrides.deploymentEnv ?? 'dev',
			studioEnv: overrides.studioEnv ?? 'dev',
			authSource: overrides.authSource ?? 'bearer',
			accessToken: overrides.accessToken === undefined ? 'token' : overrides.accessToken,
			user: { isAuthenticated: true, id: 'actor-1', email: 'actor@example.com', roles: [] }
		},
		cookies: {
			get: (name: string) => (name === 'studio_showrunner_v1' ? (overrides.cookie ?? null) : null),
			set: () => undefined,
			delete: () => undefined
		},
		fetch: overrides.fetch
	} as never;
}

function catalogFetch(bindingResponse: Response) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/api/showrunners')) {
			return jsonResponse({ success: true, data: { showrunners: rows, total: 2 } });
		}
		if (url.endsWith('/api/session-binding')) return bindingResponse;
		return new Response('not found', { status: 404 });
	}) as unknown as typeof fetch;
}

describe('GET /api/showrunners', () => {
	it('returns the labeled local preview', async () => {
		const response = await getCatalog(
			catalogEvent({
				env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' },
				deploymentEnv: 'local',
				studioEnv: 'local',
				authSource: 'test',
				accessToken: null
			})
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			source: 'preview',
			catalogSource: 'local_preview',
			env: 'local'
		});
		expect(body.showrunners[0].provenance).toBe('listed');
	});

	it('requires a bearer in cloud', async () => {
		const response = await getCatalog(
			catalogEvent({ authSource: 'session-cookie', accessToken: null })
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authentication_required' });
	});

	it('maps a gateway 403 to catalog_forbidden', async () => {
		const response = await getCatalog(
			catalogEvent({
				fetch: vi
					.fn()
					.mockResolvedValue(jsonResponse({ success: false }, 403)) as unknown as typeof fetch
			})
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'catalog_forbidden' });
	});

	it('returns live rows with member/unreachable provenance and no-store', async () => {
		const response = await getCatalog(
			catalogEvent({
				cookie: serializeSelection(selection),
				fetch: catalogFetch(jsonResponse(bindingPayload))
			})
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			source: 'live',
			catalogSource: 'gateway',
			total: 2
		});
		expect(body.showrunners.map((row: { provenance: string }) => row.provenance)).toEqual([
			'member',
			'unreachable'
		]);
		expect(body.coverage).toMatchObject({ bound: 1, member: 1, unreachable: 1 });
	});

	it('keeps a failed probe as listed with its class, never none', async () => {
		const response = await getCatalog(
			catalogEvent({
				cookie: serializeSelection(selection),
				fetch: catalogFetch(jsonResponse({ ok: false }, 404))
			})
		);
		expect(response.status).toBe(200);
		const body = await response.json();
		expect(body.showrunners[0]).toMatchObject({
			provenance: 'listed',
			probeClass: 'showrunner_binding_unavailable'
		});
		expect(body.showrunners.some((row: { provenance: string }) => row.provenance === 'none')).toBe(
			false
		);
		expect(body.probe).toMatchObject({
			status: 'failed',
			class: 'showrunner_binding_unavailable'
		});
	});
});
