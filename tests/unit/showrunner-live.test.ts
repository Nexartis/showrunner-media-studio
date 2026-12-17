// SPDX-License-Identifier: MIT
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

it('reads beyond 4,200 catalog rows for an authorized operator', async () => {
	const seen: number[] = [];
	const result = await fetchLiveShowrunnerCommand({
		mode: 'cloud', baseUrl: 'https://gold.example.com', accessToken: 'fixture',
		fetchFn: async (url, init) => {
			const endpoint = new URL(String(url));
			if (endpoint.pathname.endsWith('assignments')) return Response.json({ success: true, data: [] });
			expect(new Headers(init?.headers).get('x-studio-credits')).toBe('1');
			const offset = Number(endpoint.searchParams.get('offset'));
			seen.push(offset);
			return Response.json({ success: true, data: Array.from({ length: offset === 4200 ? 1 : 200 },
				(_, i) => ({ ...content, did: 'did:content:' + (offset + i), splitSheetId: 'did:sheet:' + (offset + i) })) });
		}
	});
	expect(seen.at(-1)).toBe(4200);
	expect(result.items).toHaveLength(4201);
	expect(result.items.at(-1)).toMatchObject({ splitSheetId: 'did:sheet:4200' });
});

it('keeps unknown branded statuses out of approved inventory', () => {
	expect(mapLiveCommand([content], [{ contentDid: content.did, brandedMediaDid: 'did:media:brand' }])[0].status)
		.toBe('pending_review');
});

it('limits team-restricted reads to an explicitly marked recent page without auto-enqueue eligibility', async () => {
	let pages = 0;
	const result = await fetchLiveShowrunnerCommand({
		mode: 'cloud', baseUrl: 'https://gold.example.com', accessToken: 'fixture',
		fetchFn: async (url) => {
			if (String(url).includes('assignments')) return Response.json({}, { status: 403 });
			pages++;
			return Response.json({ success: true, data: Array.from({ length: 200 },
				(_, i) => ({ ...content, did: 'did:content:' + i })) });
		}
	});
	expect(pages).toBe(1);
	expect(result).toMatchObject({ source: 'live', recentOnly: true, assignmentsUnavailable: true });
	expect(result.items.every((item) => item.assignmentStatus === 'unavailable')).toBe(true);
});

it('adapts to large page failures at the same offset and never skips an approved work', async () => {
	const result = await fetchLiveShowrunnerCommand({
		mode: 'cloud', baseUrl: 'https://gold.example.com', accessToken: 'fixture',
		fetchFn: async (url) => {
			const page = new URL(String(url));
			if (page.pathname.endsWith('assignments')) return Response.json({
				success: true, data: [{ contentDid: 'did:content:200', status: 'branded_approved' }]
			});
			const offset = Number(page.searchParams.get('offset'));
			const limit = Number(page.searchParams.get('limit'));
			if (offset === 200 && limit === 200) return new Response(null, { status: 500 });
			const length = Math.min(limit, 301 - offset);
			return Response.json({ success: true, data: Array.from({ length },
				(_, i) => ({ ...content, did: 'did:content:' + (offset + i) })) });
		}
	});
	expect(result.items).toHaveLength(301);
	expect(result.items[200].status).toBe('approved');
	expect(result.items.at(-1)?.contentDid).toBe('did:content:300');
}, 15000);

it('limits an automated poll to the configured creation window and keeps manual reads complete', async () => {
	const cutoff = Date.parse('2026-12-10T00:00:00Z');
	const offsets: number[] = [];
	const options = {
		mode: 'cloud' as const, baseUrl: 'https://gold.example.com', accessToken: 'fixture',
		fetchFn: async (url: Parameters<typeof fetch>[0]) => {
			const page = new URL(String(url));
			if (page.pathname.endsWith('assignments')) return Response.json({ success: true, data: [] });
			const offset = Number(page.searchParams.get('offset'));
			offsets.push(offset);
			return Response.json({ success: true, data: Array.from({ length: offset ? 1 : 200 },
				(_, i) => ({ ...content, did: 'did:content:' + (offset + i), createdAt: cutoff + (3 - i - offset) * 1000 })) });
		}
	};
	expect((await fetchLiveShowrunnerCommand({ ...options, createdSinceMs: cutoff })).items).toHaveLength(4);
	expect(offsets).toEqual([0]);
	expect((await fetchLiveShowrunnerCommand(options)).items).toHaveLength(201);
	expect(offsets).toEqual([0, 0, 200]);
});

it('does not multiply page attempts or refresh login after a database overload signal', async () => {
	let attempts = 0;
	const reply = await fetchLiveShowrunnerCommand({
		mode: 'cloud', baseUrl: 'https://gold.example.com', accessToken: 'fixture',
		fetchFn: async (url) => {
			if (String(url).includes('assignments')) return Response.json({success: true, data: []});
			attempts++;
			return new Response(null, { status: 503, headers: { 'retry-after': '20' } });
		}
	});
	expect(reply).toMatchObject({source: 'preview', code: 'showrunner_unreachable', items: []});
	expect(reply.message).toContain('20 seconds');
	expect(attempts).toBe(1);
});

it('excludes withdrawn and pending deletion records before presenting drafts', () => {
	for (const state of [{status: 'pending_deletion'}, {status:'archived'}, {deactivated:true}, {permanentlyDeletedAt:'2026-11-18'}]) {
		expect(mapLiveCommand([{...content, ...state}], [])).toEqual([]);
	}
});
