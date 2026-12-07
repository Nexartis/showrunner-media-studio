// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it, vi } from 'vitest';
import {
	directoryEntryFromSites,
	fetchShowrunnerDirectory,
	mergeShowrunnerDirectory,
	resolveShowrunnerSite,
	resolveSiteAddress,
	validateSiteOrigin,
	type DirectorySiteRow
} from '../../src/lib/server/showrunner-directory';
import type { CatalogGatewayRow } from '../../src/lib/server/showrunner-binding';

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
		logoUrl: 'https://cdn.example.com/aurora.png'
	},
	{
		did: 'did:webvh:showrunner:no-site',
		slug: 'no-site',
		name: 'No Site',
		description: 'No active site',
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
		siteDid: 'did:webvh:site:gold-hour:www',
		siteSlug: 'www',
		name: 'Gold Hour WWW',
		domain: 'www.gold.example.com'
	}),
	site({
		siteDid: 'did:webvh:site:aurora:dev',
		showrunnerDid: 'did:webvh:showrunner:aurora',
		showrunnerSlug: 'aurora',
		siteSlug: 'dev',
		name: 'Aurora Dev',
		domain: null
	}),
	site({
		siteDid: 'did:webvh:site:aurora:bad',
		showrunnerDid: 'did:webvh:showrunner:aurora',
		showrunnerSlug: 'aurora',
		siteSlug: 'bad',
		name: 'Aurora Bad',
		domain: '127.0.0.1'
	}),
	site({
		siteDid: 'did:webvh:site:new:dev',
		showrunnerDid: 'did:webvh:showrunner:new',
		showrunnerSlug: 'new',
		siteSlug: 'dev',
		name: 'New Showrunner',
		domain: 'new.example.com'
	})
];

describe('mergeShowrunnerDirectory', () => {
	it('merges names and sites by Showrunner DID and slug', () => {
		const merged = mergeShowrunnerDirectory(sites, names);
		expect(merged.showrunners.map((row) => row.slug)).toEqual([
			'aurora',
			'gold-hour',
			'new',
			'no-site'
		]);

		const gold = merged.showrunners.find((row) => row.slug === 'gold-hour');
		expect(gold).toMatchObject({
			did: 'did:webvh:showrunner:gold-hour',
			name: 'Gold Hour',
			description: 'Bound showrunner',
			addressable: true,
			provenance: 'selectable'
		});
		expect(gold?.sites.map((row) => row.siteOrigin)).toEqual([
			'https://gold.example.com',
			'https://www.gold.example.com'
		]);

		const aurora = merged.showrunners.find((row) => row.slug === 'aurora');
		expect(aurora).toMatchObject({
			addressable: false,
			provenance: 'listed',
			description: 'Addressless showrunner',
			logoUrl: 'https://cdn.example.com/aurora.png'
		});
		expect(aurora?.sites.map((row) => row.addressState).sort()).toEqual(['invalid', 'missing']);

		const noSite = merged.showrunners.find((row) => row.slug === 'no-site');
		expect(noSite).toMatchObject({ sites: [], addressable: false, provenance: 'listed' });

		// A Showrunner known only by its sites is still listed.
		const onlySites = merged.showrunners.find((row) => row.slug === 'new');
		expect(onlySites).toMatchObject({
			name: 'New Showrunner',
			addressable: true,
			provenance: 'selectable'
		});

		expect(merged.coverage).toEqual({ total: 4, addressable: 2, listed: 2 });
	});

	it('never merges two sites into one row by site DID', () => {
		const duplicated = [...sites, site({ siteDid: 'did:webvh:site:gold-hour:dev' })];
		const merged = mergeShowrunnerDirectory(duplicated, names);
		const gold = merged.showrunners.find((row) => row.slug === 'gold-hour');
		expect(gold?.sites).toHaveLength(2);
	});

	it('lists sites ready-first, domain-first', () => {
		const merged = mergeShowrunnerDirectory(
			[
				site({ siteDid: 'did:webvh:site:z', siteSlug: 'z', domain: null }),
				site({ siteDid: 'did:webvh:site:b', siteSlug: 'b', domain: 'b.gold.example.com' }),
				site({ siteDid: 'did:webvh:site:a', siteSlug: 'a', domain: 'a.gold.example.com' })
			],
			names
		);
		const gold = merged.showrunners.find((row) => row.slug === 'gold-hour');
		expect(gold?.sites.map((row) => row.siteSlug)).toEqual(['a', 'b', 'z']);
	});
});

describe('resolveSiteAddress', () => {
	it.each([
		['gold.example.com', 'ready', 'https://gold.example.com'],
		['GOLD.example.com', 'ready', 'https://gold.example.com'],
		['', 'missing', null],
		[null, 'missing', null],
		[undefined, 'missing', null],
		['https://evil.test', 'invalid', null],
		['127.0.0.1', 'invalid', null],
		['0x7f000001', 'invalid', null],
		['0177.0.0.1', 'invalid', null],
		['2130706433', 'invalid', null],
		['[::1]', 'invalid', null],
		['::1', 'invalid', null],
		['example.com:8443', 'invalid', null],
		['user@example.com', 'invalid', null],
		['example.com/path', 'invalid', null],
		['example.com?x=1', 'invalid', null],
		['example.com#x', 'invalid', null],
		['localhost', 'invalid', null],
		['foo.local', 'invalid', null],
		['foo.internal', 'invalid', null],
		['foo.arpa', 'invalid', null],
		['foo.test', 'invalid', null],
		['nodot', 'invalid', null],
		['-bad.example.com', 'invalid', null],
		['bad-.example.com', 'invalid', null],
		['foo_bar.example.com', 'invalid', null]
	] as const)('classifies %s as %s', (domain, state, origin) => {
		const result = resolveSiteAddress(domain);
		expect(result.state).toBe(state);
		if (state === 'ready' && result.state === 'ready') {
			expect(result.siteOrigin).toBe(origin);
		}
		if (state !== 'ready') expect(result).not.toHaveProperty('siteOrigin');
	});
});

describe('validateSiteOrigin', () => {
	it('accepts a bare https FQDN origin, including an explicit 443', () => {
		expect(validateSiteOrigin('https://gold.example.com')).toMatchObject({
			ok: true,
			origin: 'https://gold.example.com',
			host: 'gold.example.com'
		});
		expect(validateSiteOrigin('https://gold.example.com:443')).toMatchObject({ ok: true });
	});

	it.each([
		['http://gold.example.com'],
		['https://gold.example.com:8443'],
		['https://user:pass@gold.example.com'],
		['https://gold.example.com?x=1'],
		['https://gold.example.com#x'],
		['https://gold.example.com/path'],
		['https://127.0.0.1'],
		['https://[::1]'],
		['https://localhost'],
		['https://gold.local']
	])('refuses %s', (origin) => {
		expect(validateSiteOrigin(origin)).toMatchObject({ ok: false });
	});

	it('refuses a non-string or blank origin', () => {
		expect(validateSiteOrigin(null)).toMatchObject({ ok: false });
		expect(validateSiteOrigin('  ')).toMatchObject({ ok: false });
	});
});

describe('resolveShowrunnerSite', () => {
	const merged = mergeShowrunnerDirectory(sites, names);
	const gold = merged.showrunners.find((row) => row.slug === 'gold-hour');
	const aurora = merged.showrunners.find((row) => row.slug === 'aurora');
	const noSite = merged.showrunners.find((row) => row.slug === 'no-site');

	it('resolves the first ready site (domain-first) without a siteSlug', () => {
		const result = resolveShowrunnerSite(gold!);
		expect(result).toMatchObject({
			ok: true,
			site: { siteSlug: 'dev', siteOrigin: 'https://gold.example.com' }
		});
	});

	it('honours a valid siteSlug that belongs to the Showrunner', () => {
		const result = resolveShowrunnerSite(gold!, 'www');
		expect(result).toMatchObject({
			ok: true,
			site: { siteSlug: 'www', siteOrigin: 'https://www.gold.example.com' }
		});
	});

	it('refuses an unknown siteSlug', () => {
		expect(resolveShowrunnerSite(gold!, 'nope')).toMatchObject({
			ok: false,
			class: 'site_address_missing'
		});
	});

	it('refuses an invalid requested site', () => {
		expect(resolveShowrunnerSite(aurora!, 'bad')).toMatchObject({
			ok: false,
			class: 'site_address_invalid'
		});
	});

	it('refuses a missing requested site', () => {
		expect(resolveShowrunnerSite(aurora!, 'dev')).toMatchObject({
			ok: false,
			class: 'site_address_missing'
		});
	});

	it('refuses all-invalid and empty site sets with distinct classes', () => {
		expect(resolveShowrunnerSite(aurora!)).toMatchObject({
			ok: false,
			class: 'site_address_missing'
		});
		expect(resolveShowrunnerSite(noSite!)).toMatchObject({
			ok: false,
			class: 'site_address_missing'
		});
	});
});

describe('directoryEntryFromSites', () => {
	it('builds one entry from the selected DID without gateway names', () => {
		const entry = directoryEntryFromSites(sites, 'did:webvh:showrunner:gold-hour');
		expect(entry).toMatchObject({
			did: 'did:webvh:showrunner:gold-hour',
			slug: 'gold-hour',
			addressable: true,
			provenance: 'selectable'
		});
		expect(entry?.sites).toHaveLength(2);
	});

	it('returns null for a DID that has no active site', () => {
		expect(directoryEntryFromSites(sites, 'did:webvh:showrunner:missing')).toBeNull();
	});
});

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

describe('fetchShowrunnerDirectory', () => {
	const baseUrl = 'https://gateway.test';
	const allowedOrigins = ['https://gateway.test'];

	function jsonResponse(body: unknown, status = 200): Response {
		return new Response(JSON.stringify(body), {
			status,
			headers: { 'content-type': 'application/json' }
		});
	}

	it('parses the active-only contract and sends the bearer', async () => {
		const fetchFn = vi
			.fn()
			.mockResolvedValue(
				jsonResponse({ success: true, data: { sites: sites.map(wireSite), total: sites.length } })
			) as unknown as typeof fetch;
		const result = await fetchShowrunnerDirectory({
			baseUrl,
			accessToken: 'token',
			fetchFn,
			allowedOrigins
		});
		expect(result.ok).toBe(true);
		if (!result.ok) throw new Error('expected success');
		expect(result.rows).toHaveLength(sites.length);
		expect(fetchFn).toHaveBeenCalledWith(
			'https://gateway.test/api/sites',
			expect.objectContaining({
				redirect: 'error',
				cache: 'no-store',
				headers: expect.objectContaining({ authorization: 'Bearer token' })
			})
		);
	});

	it('drops non-active rows and refuses a malformed row', async () => {
		const inactive = site({ siteDid: 'did:webvh:site:old', status: 'archived' });
		const ok = await fetchShowrunnerDirectory({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi
				.fn()
				.mockResolvedValue(
					jsonResponse({
					success: true,
					data: { sites: [inactive, sites[0]].map(wireSite), total: 2 }
				})
				) as unknown as typeof fetch
		});
		expect(ok.ok).toBe(true);
		if (!ok.ok) throw new Error('expected success');
		expect(ok.rows.map((row) => row.siteDid)).toEqual([sites[0].siteDid]);

		const broken = await fetchShowrunnerDirectory({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi.fn().mockResolvedValue(
				jsonResponse({
					success: true,
					data: { sites: [{ site_did: 'did:webvh:site:broken' }], total: 1 }
				})
			) as unknown as typeof fetch
		});
		expect(broken).toMatchObject({ ok: false, class: 'directory_error', status: 502 });
	});

	it.each([
		[401, 'authentication_required', 401],
		[403, 'directory_forbidden', 403],
		[500, 'directory_error', 502]
	] as const)('maps HTTP %s to %s', async (upstream, errorClass, status) => {
		const result = await fetchShowrunnerDirectory({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi
				.fn()
				.mockResolvedValue(jsonResponse({ success: false }, upstream)) as unknown as typeof fetch
		});
		expect(result).toMatchObject({ ok: false, class: errorClass, status });
	});

	it('maps a network failure to directory_unreachable', async () => {
		const result = await fetchShowrunnerDirectory({
			baseUrl,
			accessToken: 'token',
			fetchFn: vi.fn().mockRejectedValue(new Error('offline')) as unknown as typeof fetch
		});
		expect(result).toMatchObject({ ok: false, class: 'directory_unreachable', status: 502 });
	});

	it('requires a bearer and refuses a non-https gateway before any fetch', async () => {
		const fetchFn = vi.fn() as unknown as typeof fetch;
		expect(
			await fetchShowrunnerDirectory({ baseUrl, accessToken: '', fetchFn })
		).toMatchObject({ ok: false, class: 'authentication_required' });
		expect(
			await fetchShowrunnerDirectory({
				baseUrl: 'http://gateway.test',
				accessToken: 'token',
				fetchFn
			})
		).toMatchObject({ ok: false, class: 'directory_unreachable' });
		expect(fetchFn).not.toHaveBeenCalled();
	});
});
