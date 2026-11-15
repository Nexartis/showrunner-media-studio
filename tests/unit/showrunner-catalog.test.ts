// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it, vi } from 'vitest';
import type { CatalogGatewayRow } from '../../src/lib/server/showrunner-binding';
import type { DirectorySiteRow } from '../../src/lib/server/showrunner-directory';
import { GET as getCatalog } from '../../src/routes/api/showrunners/+server';

const gatewayOrigin = 'https://gateway-dev.theric.link';

const names: CatalogGatewayRow[] = [
	{
		did: 'did:webvh:showrunner:gold-hour',
		slug: 'gold-hour',
		name: 'Gold Hour',
		description: 'Bound showrunner',
		logoUrl: null
	},
	{
		did: 'did:webvh:showrunner:aurora',
		slug: 'aurora',
		name: 'Aurora',
		description: 'Addressless showrunner',
		logoUrl: null
	}
];

function site(overrides: Partial<DirectorySiteRow>): DirectorySiteRow {
	return {
		siteDid: 'did:webvh:site:gold-hour:dev',
		showrunnerDid: 'did:webvh:showrunner:gold-hour',
		showrunnerSlug: 'gold-hour',
		siteSlug: 'dev',
		name: 'Gold Hour Dev',
		characterBadgeName: null,
		characterBadgeLabel: null,
		domain: 'gold.example.com',
		status: 'active',
		...overrides
	};
}

const sites: DirectorySiteRow[] = [
	site({}),
	site({
		siteDid: 'did:webvh:site:aurora:dev',
		showrunnerDid: 'did:webvh:showrunner:aurora',
		showrunnerSlug: 'aurora',
		siteSlug: 'dev',
		name: 'Aurora Dev',
		domain: null
	})
];

function wireSite(row: DirectorySiteRow) {
	return {
		site_did: row.siteDid,
		showrunner_did: row.showrunnerDid,
		showrunner_slug: row.showrunnerSlug,
		site_slug: row.siteSlug,
		name: row.name,
		character_badge_name: row.characterBadgeName,
		character_badge_label: row.characterBadgeLabel,
		domain: row.domain,
		status: row.status
	};
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

function gatewayFetch(overrides: { sitesStatus?: number; catalogStatus?: number } = {}) {
	return vi.fn(async (input: RequestInfo | URL) => {
		const url = String(input);
		if (url.endsWith('/api/sites')) {
			return overrides.sitesStatus
				? jsonResponse({ success: false }, overrides.sitesStatus)
				: jsonResponse({ success: true, data: { sites: sites.map(wireSite), total: sites.length } });
		}
		if (url.endsWith('/api/showrunners')) {
			return overrides.catalogStatus
				? jsonResponse({ success: false }, overrides.catalogStatus)
				: jsonResponse({ success: true, data: { showrunners: names, total: names.length } });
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

function catalogEvent(overrides: {
	authSource?: 'bearer' | 'session-cookie' | 'test';
	accessToken?: string | null;
	deploymentEnv?: 'local' | 'feature' | 'dev' | 'prod';
	studioEnv?: 'local' | 'dev' | 'prod';
	fetch?: typeof fetch;
	env?: Record<string, unknown>;
	cookieOps?: CookieOp[];
}) {
	const request = new Request('https://studio.example/api/showrunners');
	const ops = overrides.cookieOps ?? [];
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
			get: () => null,
			set: () => undefined,
			delete: (name: string, options?: Record<string, unknown>) =>
				ops.push({ type: 'delete', name, options })
		},
		fetch: overrides.fetch
	} as never;
}

describe('GET /api/showrunners (v2 directory)', () => {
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
			env: 'local',
			total: 1,
			coverage: { total: 1, addressable: 0, listed: 1 }
		});
		expect(body.showrunners[0]).toMatchObject({
			slug: 'local',
			sites: [],
			addressable: false,
			provenance: 'listed'
		});
		expect(body).not.toHaveProperty('probe');
	});

	it('requires a bearer in cloud', async () => {
		const response = await getCatalog(
			catalogEvent({ authSource: 'session-cookie', accessToken: null })
		);
		expect(response.status).toBe(401);
		expect(await response.json()).toMatchObject({ ok: false, error: 'authentication_required' });
	});

	it('returns the merged directory and never probes a site origin', async () => {
		const fetchFn = gatewayFetch();
		const response = await getCatalog(catalogEvent({ fetch: fetchFn }));
		expect(response.status).toBe(200);
		expect(response.headers.get('cache-control')).toBe('no-store');
		const body = await response.json();
		expect(body).toMatchObject({
			ok: true,
			source: 'live',
			env: 'dev',
			total: 2,
			coverage: { total: 2, addressable: 1, listed: 1 }
		});
		expect(body.showrunners).toHaveLength(2);
		expect(body.showrunners[0]).toMatchObject({
			slug: 'aurora',
			addressable: false,
			provenance: 'listed',
			sites: [
				{
					siteSlug: 'dev',
					domain: null,
					siteOrigin: null,
					addressState: 'missing'
				}
			]
		});
		expect(body.showrunners[1]).toMatchObject({
			slug: 'gold-hour',
			addressable: true,
			provenance: 'selectable',
			sites: [
				{
					siteSlug: 'dev',
					domain: 'gold.example.com',
					siteOrigin: 'https://gold.example.com',
					addressState: 'ready'
				}
			]
		});
		// v2 list shape: no probe, no catalogSource.
		expect(body).not.toHaveProperty('probe');
		expect(body).not.toHaveProperty('catalogSource');

		const calls = (fetchFn as unknown as { mock: { calls: [RequestInfo | URL][] } }).mock.calls;
		expect(calls).toHaveLength(2);
		const origins = calls.map((call) => new URL(String(call[0])).origin);
		expect(new Set(origins)).toEqual(new Set([gatewayOrigin]));
		expect(origins.some((origin) => origin === 'https://gold.example.com')).toBe(false);
		expect(
			calls.some((call) => String(call[0]).includes('/api/session-binding'))
		).toBe(false);
	});

	it('clears the retired v1 selection cookie on read', async () => {
		const ops: CookieOp[] = [];
		await getCatalog(catalogEvent({ fetch: gatewayFetch(), cookieOps: ops }));
		expect(ops).toContainEqual({
			type: 'delete',
			name: 'studio_showrunner_v1',
			options: { path: '/' }
		});
	});

	it('maps a gateway directory 403 to directory_forbidden', async () => {
		const response = await getCatalog(catalogEvent({ fetch: gatewayFetch({ sitesStatus: 403 }) }));
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'directory_forbidden'
		});
	});

	it('maps a gateway names 403 to catalog_forbidden', async () => {
		const response = await getCatalog(
			catalogEvent({ fetch: gatewayFetch({ catalogStatus: 403 }) })
		);
		expect(response.status).toBe(403);
		expect(await response.json()).toMatchObject({ ok: false, error: 'catalog_forbidden' });
	});
});
