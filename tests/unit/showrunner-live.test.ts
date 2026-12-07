// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	fetchLiveShowrunnerCommand,
	mapLiveCommand,
	resolveLocalShowrunnerSession
} from '../../src/lib/server/showrunner-live';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session';

afterEach(() => {
	vi.unstubAllGlobals();
	delete process.env.SHOWRUNNER_COOKIE_HEADER;
	delete process.env.SHOWRUNNER_STORAGE_STATE;
	delete process.env.SHOWRUNNER_BASE_URL;
});

const content = {
	did: 'did:webvh:content:gold-hour',
	title: 'Gold Hour',
	creatorName: 'Blake Brody',
	creatorEmail: 'blake@example.com',
	creatorDid: 'did:webvh:creator:blake',
	durationSeconds: 145,
	genre: 'music_video',
	thumbnailUrl: 'https://cdn.example.com/gold-hour.jpg',
	mediaIds: JSON.stringify(['did:webvh:media:gold-hour']),
	createdAt: '2026-11-12T20:00:00.000Z'
};

describe('Showrunner live command adapter', () => {
	it('maps live content and assignment state into the Studio content contract', () => {
		const items = mapLiveCommand(
			[content],
			[{ contentDid: content.did, status: 'branded_approved', assignedTo: 'curator@example.com' }]
		);
		expect(items).toEqual([
			expect.objectContaining({
				contentDid: content.did,
				mediaDid: 'did:webvh:media:gold-hour',
				title: 'Gold Hour',
				creatorName: 'Blake Brody',
				durationSeconds: 145,
				status: 'approved',
				assignedTo: 'curator@example.com',
				format: 'music_video'
			})
		]);
	});

	it('maps pending branded work and falls back to the content DID for media', () => {
		const items = mapLiveCommand(
			[{ ...content, mediaIds: 'not-json' }],
			[{ contentDid: content.did, status: 'branded_pending_approval' }]
		);
		expect(items[0].mediaDid).toBe('did:webvh:media:gold-hour');
		expect(items[0].status).toBe('pending_review');
	});

	it('returns a preview with showrunner_unresolved when no base URL is resolved', async () => {
		const result = await fetchLiveShowrunnerCommand();
		expect(result).toMatchObject({
			source: 'preview',
			transport: 'none',
			code: 'showrunner_unresolved',
			items: [],
			teamPreview: true
		});
	});

	it('returns auth_required when the resolved local base URL has no session', async () => {
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.test';
		const result = await fetchLiveShowrunnerCommand({ mode: 'local' });
		expect(result).toMatchObject({
			source: 'preview',
			transport: 'none',
			code: 'showrunner_auth_required'
		});
	});

	it('cloud reads send the caller bearer and never a cookie', async () => {
		process.env.SHOWRUNNER_COOKIE_HEADER = 'session=must-not-be-used';
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.test';
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [content] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			baseUrl: 'https://showrunner.example.com',
			accessToken: 'caller-bearer'
		});
		expect(result.source).toBe('live');
		expect(result.transport).toBe('bearer');
		const init = fetchMock.mock.calls[0][1] as RequestInit;
		expect(init.headers).toMatchObject({ authorization: 'Bearer caller-bearer' });
		expect((init.headers as Record<string, string>).cookie).toBeUndefined();
		expect(init.redirect).toBe('error');
	});

	it('cloud never falls back to SHOWRUNNER_BASE_URL', async () => {
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.test';
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			accessToken: 'caller-bearer'
		});
		expect(result).toMatchObject({
			source: 'preview',
			transport: 'none',
			code: 'showrunner_unresolved'
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each([
		'http://showrunner.test',
		'https://127.0.0.1',
		'https://showrunner.test:8443',
		'https://user:pass@showrunner.test',
		'https://localhost'
	])('cloud refuses the untrusted origin %s before any fetch', async (baseUrl) => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			baseUrl,
			accessToken: 'caller-bearer'
		});
		expect(result).toMatchObject({
			source: 'preview',
			transport: 'none',
			code: 'showrunner_unresolved'
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('cloud uses the explicit resolved site origin', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [content] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			baseUrl: 'https://gold.example.com',
			accessToken: 'caller-bearer'
		});
		expect(result.source).toBe('live');
		expect(fetchMock.mock.calls[0][0]).toBe(
			'https://gold.example.com/api/showrunner/content/list?limit=200'
		);
	});

	it('cloud refuses to read without a bearer', async () => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			baseUrl: 'https://showrunner.test',
			accessToken: null
		});
		expect(result).toMatchObject({
			source: 'preview',
			transport: 'none',
			code: 'showrunner_auth_required'
		});
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('filters storage-state cookies by host and expiry', async () => {
		const future = Math.floor(Date.now() / 1000) + 3600;
		process.env.SHOWRUNNER_STORAGE_STATE = JSON.stringify({
			cookies: [
				{ name: 'session', value: 'ok', domain: '.showrunner.test', expires: future },
				{ name: 'foreign', value: 'x', domain: 'evil.test', expires: future },
				{ name: 'expired', value: 'x', domain: 'showrunner.test', expires: 1 }
			]
		});
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			)
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand({
			mode: 'local',
			baseUrl: 'https://showrunner.test'
		});
		expect(result.source).toBe('live');
		const init = fetchMock.mock.calls[0][1] as RequestInit;
		expect((init.headers as Record<string, string>).cookie).toBe('session=ok');
	});

	it('returns live items when a session and content API are available', async () => {
		process.env.SHOWRUNNER_COOKIE_HEADER = 'session=test';
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.test';
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				new Response(JSON.stringify({ success: true, data: [content] }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				})
			)
			.mockResolvedValueOnce(
				new Response(
					JSON.stringify({
						success: true,
						data: [{ contentDid: content.did, status: 'branded_approved' }]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				)
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await fetchLiveShowrunnerCommand();
		expect(result.source).toBe('live');
		expect(result.items).toHaveLength(1);
		expect(result.items[0].status).toBe('approved');
		expect(fetchMock).toHaveBeenCalledWith(
			'https://showrunner.test/api/showrunner/content/list?limit=200',
			expect.objectContaining({
				headers: expect.objectContaining({ cookie: 'session=test' })
			})
		);
	});

	it('treats an unauthorized content response as an auth gate', async () => {
		process.env.SHOWRUNNER_COOKIE_HEADER = 'session=expired';
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.test';
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				new Response(JSON.stringify({ success: false, error: 'Authentication required' }), {
					status: 401,
					headers: { 'content-type': 'application/json' }
				})
			)
		);
		const result = await fetchLiveShowrunnerCommand();
		expect(result).toMatchObject({ source: 'preview', code: 'showrunner_auth_required' });
	});

	it('resolveLocalShowrunnerSession uses stored.showrunnerBaseUrl when baseUrl is omitted or empty and returns auth_required when disconnected', () => {
		const disconnected = resolveLocalShowrunnerSession('');
		expect(disconnected).toMatchObject({ ok: false, code: 'showrunner_auth_required' });

		const dir = mkdtempSync(join(tmpdir(), 'showrunner-live-session-'));
		try {
			const sessionPath = join(dir, 'showrunner-connection.json');
			writeStoredDesktopSession(
				{
					schemaVersion: 1,
					plane: 'prod',
					email: 'host@myshow.tv',
					accessToken: 'fixture-access',
					refreshToken: 'fixture-refresh',
					showrunnerDid: 'did:webvh:showrunner:myshow',
					showrunnerSlug: 'myshow',
					showrunnerName: 'MyShow',
					siteSlug: 'myshow',
					siteLabel: 'myshow.tv',
					showrunnerBaseUrl: 'https://myshow.tv',
					role: 'producer',
					connectedAt: '2026-12-01T00:00:00.000Z',
					updatedAt: '2026-12-01T00:00:00.000Z'
				},
				sessionPath
			);
			expect(resolveLocalShowrunnerSession(undefined, sessionPath)).toMatchObject({
				ok: true,
				baseUrl: 'https://myshow.tv'
			});
			expect(resolveLocalShowrunnerSession('   ', sessionPath)).toMatchObject({
				ok: true,
				baseUrl: 'https://myshow.tv'
			});
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
