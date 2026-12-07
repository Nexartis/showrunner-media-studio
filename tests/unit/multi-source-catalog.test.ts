// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	removeDesktopContentSource,
	resolveConfiguredSources,
	upsertDesktopContentSource,
	writeStoredDesktopSession,
	type StoredDesktopShowrunnerSession
} from '../../src/lib/server/local-showrunner-session';
import {
	fetchUnifiedMultiSourceCatalog,
	matchesOcmeTagFilter,
	parseOcmeTags
} from '../../src/lib/server/multi-source-catalog';

function makeJwt(expOffsetSeconds: number): string {
	const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
	const payload = Buffer.from(
		JSON.stringify({ exp: Math.floor(Date.now() / 1000) + expOffsetSeconds })
	).toString('base64url');
	return `${header}.${payload}.sig`;
}

function makeFixtureToken(label: string): string {
	return ['fixture', label, 'placeholder'].join('-');
}

describe('multi-source Showrunner + ocmeco.org catalog & auth hardening', () => {
	let tempDir = '';
	let sessionPath = '';

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'aimvs-multi-source-'));
		sessionPath = join(tempDir, 'showrunner-connection.json');
		const seed: StoredDesktopShowrunnerSession = {
			schemaVersion: 1,
			plane: 'prod',
			email: 'laura@musicvideoshow.ai',
			accessToken: makeJwt(3600),
			refreshToken: makeFixtureToken('initial'),
			showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv',
			showrunnerSlug: 'aimv',
			showrunnerName: 'AI Music Video Show',
			siteSlug: 'aimv',
			siteLabel: 'musicvideoshow.ai',
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			role: 'producer',
			connectedAt: '2026-12-03T00:00:00.000Z',
			updatedAt: '2026-12-03T00:00:00.000Z'
		};
		writeStoredDesktopSession(seed, sessionPath);
	});

	afterEach(() => {
		if (tempDir) rmSync(tempDir, { recursive: true, force: true });
	});

	it('parses ocmeco.org keywords JSON and description hashtags cleanly', () => {
		const tags = parseOcmeTags({
			keywords: '["Rock","AIMV","Synth"]',
			description: 'Premiere submitted for #ocme and #aimvs showcase'
		});
		expect(tags).toEqual(['Rock', 'AIMV', 'Synth', 'ocme', 'aimvs']);
		expect(matchesOcmeTagFilter({ tags, originApp: 'ocmeco-org' }, ['ocme', 'aimv'])).toBe(true);
		expect(
			matchesOcmeTagFilter({ tags: ['Rock'], originApp: 'ocmeco-org' }, ['ocme', 'aimv'], false)
		).toBe(false);
		expect(
			matchesOcmeTagFilter({ tags: ['Rock'], originApp: 'ocmeco-org' }, ['ocme', 'aimv'], true)
		).toBe(true);
		// Plain prose AIMVS / OCME mentions and musicvideoshow-ai originApp match without requiring #hashtags
		expect(
			matchesOcmeTagFilter(
				{
					tags: ['Christmas'],
					originApp: 'ocmeco-org',
					title: 'Hallelujah, Its Christmas',
					description: 'Cody M Brooks | AIMVS 4K Music Video'
				},
				['ocme', 'aimv'],
				false
			)
		).toBe(true);
		expect(
			matchesOcmeTagFilter(
				{
					tags: ['Synthwave'],
					originApp: 'musicvideoshow-ai',
					title: 'Neon Highway',
					description: ''
				},
				['ocme', 'aimv'],
				false
			)
		).toBe(true);
		expect(
			matchesOcmeTagFilter(
				{
					tags: ['Electronic'],
					originApp: 'ocmeco-org',
					title: 'Showcase',
					description: 'Submitted via OCME showcase'
				},
				['ocme'],
				false
			)
		).toBe(true);
	});

	it('seeds primary Showrunner enabled (tags: []) and ocmeco.org opt-in (disabled, autoDownload: false, tags: []), preserving saved user sources', () => {
		const stored = readStoredDesktopSession(sessionPath)!;
		const defaults = resolveConfiguredSources(stored);
		expect(defaults.map((s) => s.id)).toEqual(['showrunner:aimv', 'ocmeco']);
		expect(defaults.find((s) => s.id === 'showrunner:aimv')).toMatchObject({
			enabled: true,
			autoDownload: true,
			tags: []
		});
		expect(defaults.find((s) => s.id === 'ocmeco')).toMatchObject({
			enabled: false,
			autoDownload: false,
			tags: []
		});

		const added = upsertDesktopContentSource({
			type: 'showrunner',
			name: 'Drop a Signal',
			baseUrl: 'https://dropasignal.link',
			slug: 'azu4',
			enabled: true,
			autoDownload: true,
			tags: ['aimv', 'ocme'],
			sessionPath
		});
		expect(added.ok).toBe(true);
		if (added.ok) {
			expect(added.session.sources.length).toBe(3);
			expect(added.session.sources.some((s) => s.baseUrl === 'https://dropasignal.link')).toBe(true);
			expect(added.session.sources.find((s) => s.id === 'showrunner:azu4')?.tags).toEqual([
				'aimv',
				'ocme'
			]);
		}

		// Explicitly opted-in ocmeco source is preserved across resolveConfiguredSources calls
		const enabledOcme = upsertDesktopContentSource({
			id: 'ocmeco',
			type: 'ocmeco',
			name: 'OCME Registry (ocmeco.org)',
			baseUrl: 'https://ocmeco.org',
			enabled: true,
			autoDownload: true,
			tags: ['ocme', 'aimv'],
			sessionPath
		});
		expect(enabledOcme.ok).toBe(true);
		const preserved = resolveConfiguredSources(readStoredDesktopSession(sessionPath)!);
		expect(preserved.find((s) => s.id === 'ocmeco')).toMatchObject({
			enabled: true,
			autoDownload: true,
			tags: ['ocme', 'aimv']
		});

		const removed = removeDesktopContentSource('showrunner:azu4', sessionPath);
		expect(removed.ok).toBe(true);
		if (removed.ok) {
			expect(removed.session.sources.length).toBe(2);
		}
	});

	it('unifies Showrunners + opted-in ocmeco.org tagged videos and deduplicates with Showrunner-first precedence', async () => {
		upsertDesktopContentSource({
			type: 'showrunner',
			name: 'Drop a Signal',
			baseUrl: 'https://dropasignal.link',
			slug: 'azu4',
			enabled: true,
			autoDownload: true,
			tags: ['aimv', 'ocme'],
			sessionPath
		});
		upsertDesktopContentSource({
			id: 'ocmeco',
			type: 'ocmeco',
			name: 'OCME Registry (ocmeco.org)',
			baseUrl: 'https://ocmeco.org',
			enabled: true,
			autoDownload: true,
			tags: ['ocme', 'aimv'],
			sessionPath
		});

		const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.startsWith('https://musicvideoshow.ai/api/showrunner/content/list')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: [
							{
								did: 'did:webvh:prod.ocmeregistry.com:content:shared-1',
								title: 'Shared Track',
								creatorName: 'Binary Beats',
								createdAt: '2026-12-03T05:00:00.000Z'
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.startsWith('https://dropasignal.link/api/showrunner/content/list')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: [
							{
								did: 'did:webvh:prod.ocmeregistry.com:content:drop-2',
								title: 'Signal Exclusive',
								creatorName: 'Laura Studio',
								keywords: '["aimv"]',
								createdAt: '2026-12-03T06:00:00.000Z'
							},
							{
								did: 'did:webvh:prod.ocmeregistry.com:content:drop-untagged-5',
								title: 'Dropasignal Only Untracked',
								creatorName: 'Other Studio',
								keywords: '["acoustic"]',
								createdAt: '2026-12-03T06:30:00.000Z'
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/api/showrunner/assignments')) {
				return new Response(JSON.stringify({ success: true, data: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.startsWith('https://ocmeco.org/api/content/all')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							hasMore: false,
							total: 3,
							content: [
								{
									id: 'did:webvh:prod.ocmeregistry.com:content:shared-1',
									title: 'Shared Track',
									creatorName: 'Binary Beats',
									keywords: '["aimv","Synthwave"]',
									originApp: 'ocmeco-org',
									status: 'active',
									createdAt: '2026-12-03T05:00:00.000Z'
								},
								{
									id: 'did:webvh:prod.ocmeregistry.com:content:ocme-only-3',
									title: 'OCME Tagged Premiere',
									creatorName: 'Nova',
									keywords: '["ocme","Electronic"]',
									originApp: 'ocmeco-org',
									status: 'active',
									createdAt: '2026-12-03T07:00:00.000Z'
								},
								{
									id: 'did:webvh:prod.ocmeregistry.com:content:untagged-4',
									title: 'Untagged Private',
									creatorName: 'Other',
									keywords: '["Jazz"]',
									originApp: 'ocmeco-org',
									status: 'active',
									createdAt: '2026-12-03T07:00:00.000Z'
								}
							]
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response('not found', { status: 404 });
		}) as typeof fetch;

		const result = await fetchUnifiedMultiSourceCatalog({ sessionPath, fetchFn: mockFetch });
		expect(result.source).toBe('live');
		expect(result.sourcesSummary.length).toBe(3);
		expect(result.items.map((i) => i.contentDid).sort()).toEqual([
			'did:webvh:prod.ocmeregistry.com:content:drop-2',
			'did:webvh:prod.ocmeregistry.com:content:ocme-only-3',
			'did:webvh:prod.ocmeregistry.com:content:shared-1'
		]);

		// Shared item keeps Showrunner download authority while inheriting ocmeco tags!
		const shared = result.items.find((i) => i.contentDid.endsWith('shared-1'))!;
		expect(shared.sourceType).toBe('showrunner');
		expect(shared.sourceBaseUrl).toBe('https://musicvideoshow.ai');
		expect(shared.tags).toEqual(['aimv', 'Synthwave']);

		// OCME-only tagged item is included cleanly
		const ocmeOnly = result.items.find((i) => i.contentDid.endsWith('ocme-only-3'))!;
		expect(ocmeOnly.sourceType).toBe('ocmeco');
		expect(ocmeOnly.tags).toEqual(['ocme', 'Electronic']);
	});

	it('accepts all untagged submissions from any primary connected Showrunner without querying ocmeco.org by default', async () => {
		const customSessionPath = join(tempDir, 'myshow-connection.json');
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'producer@myshow.tv',
				accessToken: makeJwt(3600),
				refreshToken: makeFixtureToken('myshow'),
				showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:myshow',
				showrunnerSlug: 'myshow',
				showrunnerName: 'MyShow TV',
				siteSlug: 'myshow',
				siteLabel: 'myshow.tv',
				showrunnerBaseUrl: 'https://myshow.tv',
				role: 'producer',
				connectedAt: '2026-12-03T00:00:00.000Z',
				updatedAt: '2026-12-03T00:00:00.000Z'
			},
			customSessionPath
		);

		const calledUrls: string[] = [];
		const mockFetch: typeof fetch = (async (input: RequestInfo | URL) => {
			const url = String(input);
			calledUrls.push(url);
			if (url.startsWith('https://myshow.tv/api/showrunner/content/list')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: [
							{
								did: 'did:webvh:prod.ocmeregistry.com:content:myshow-1',
								title: 'MyShow Exclusive Track',
								creatorName: 'Indie Artist',
								createdAt: '2026-12-03T08:00:00.000Z'
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.startsWith('https://myshow.tv/api/showrunner/assignments')) {
				return new Response(JSON.stringify({ success: true, data: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response('unexpected', { status: 404 });
		}) as typeof fetch;

		const result = await fetchUnifiedMultiSourceCatalog({
			sessionPath: customSessionPath,
			fetchFn: mockFetch
		});
		expect(result.source).toBe('live');
		expect(result.items.map((i) => i.contentDid)).toEqual([
			'did:webvh:prod.ocmeregistry.com:content:myshow-1'
		]);
		expect(calledUrls.some((u) => u.includes('ocmeco.org'))).toBe(false);
		expect(calledUrls.some((u) => u.includes('musicvideoshow.ai'))).toBe(false);
	});

	it('serializes concurrent Sentinel refresh requests under a single-flight mutex', async () => {
		let refreshCalls = 0;
		const freshAccess = makeJwt(7200);
		const rotatedToken = makeFixtureToken('rotated-once');
		const mockFetch: typeof fetch = (async () => {
			refreshCalls += 1;
			await new Promise((r) => setTimeout(r, 25));
			return new Response(
				JSON.stringify({
					code: 0,
					success: true,
					access_token: freshAccess,
					refresh_token: rotatedToken
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}) as typeof fetch;

		const [r1, r2, r3] = await Promise.all([
			refreshDesktopShowrunnerTokens({ sessionPath, fetchFn: mockFetch }),
			refreshDesktopShowrunnerTokens({ sessionPath, fetchFn: mockFetch }),
			refreshDesktopShowrunnerTokens({ sessionPath, fetchFn: mockFetch })
		]);

		expect(refreshCalls).toBe(1);
		expect(r1.ok && r2.ok && r3.ok).toBe(true);
		const disk = readStoredDesktopSession(sessionPath)!;
		expect(disk.refreshToken).toBe(rotatedToken);
		expect(disk.accessToken).toBe(freshAccess);
	});
});
