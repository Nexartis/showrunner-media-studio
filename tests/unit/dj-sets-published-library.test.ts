// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { createShowrunnerLibrary, ShowrunnerLibraryError } from '../../scripts/dj-sets-showrunner-library.mts';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session';

const originalBaseUrl = process.env.SHOWRUNNER_BASE_URL;
const originalSessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;

afterEach(() => {
	if (originalBaseUrl === undefined) delete process.env.SHOWRUNNER_BASE_URL;
	else process.env.SHOWRUNNER_BASE_URL = originalBaseUrl;
	if (originalSessionPath === undefined) delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
	else process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = originalSessionPath;
});

it('searches the public catalogue without credentials and keys each observed rendition separately', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-published-library-'));
	process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.example.test';
	try {
		const row = {
			contentDid: 'did:test:friendsgiving',
			title: 'FriendsgivingBumper_1 (Branded)',
			creatorName: 'Fixture Artist',
			genre: null,
			durationSeconds: 52.5,
			updatedAt: '2026-11-26T03:55:09.668Z'
		};
		const fetchFn = vi.fn<typeof fetch>(async () =>
			Response.json({ success: true, items: [row], total: 90, totalPages: 2 }));
		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit: async (item) => item, fetchFn
		});
		const query = { q: 'Friendsgiving', kind: 'bumper', offset: 0, cacheOnly: false, published: true };
		const first = await library.list(query);
		expect(first).toMatchObject({
			source: 'published', nextOffset: 50, items: [{
				name: row.title, kind: 'bumper', contentDid: row.contentDid, durationSeconds: 52.5
			}]
		});
		expect(first.items[0]).not.toHaveProperty('mediaDid');
		const [url, request] = fetchFn.mock.calls[0];
		expect(String(url)).toBe('https://showrunner.example.test/api/public/branded?q=Friendsgiving&page=1&limit=50');
		expect(new Headers(request?.headers).has('cookie')).toBe(false);
		expect(new Headers(request?.headers).has('authorization')).toBe(false);
		row.updatedAt = '2026-11-27T03:55:09.668Z';
		const second = await library.list(query);
		expect(second.items[0].key).not.toBe(first.items[0].key);
		const cache = await library.list({ ...query, cacheOnly: true });
		expect(cache).toMatchObject({ source: 'cached' });
		expect(cache.items.map(({ key }) => key)).toContain(second.items[0].key);
		expect(fetchFn).toHaveBeenCalledTimes(2);
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});

it('reuses the verified private file for the same published approval and refuses a stale revision', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-shared-approval-'));
	process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.example.test';
	try {
		const path = join(out, 'verified-private.mp4');
		await writeFile(path, 'cached fixture');
		const info = await stat(path);
		const row = { contentDid: 'did:test:disco', title: 'Disco (Branded)', updatedAt: '2026-11-26T03:55:09.668Z' };
		const hash = 'a'.repeat(64);
		const cached = {
			...row, id: path, path, name: row.title, creatorName: 'Fixture Artist', creatorDid: 'did:test:creator',
			mediaDid: 'did:test:branded', artist: 'Fixture Artist', genre: '', kind: 'clip' as const,
			expectedSha256: hash, sha256: hash, approvalUpdatedAt: row.updatedAt, cloudKey: 'b'.repeat(64),
			bytes: info.size, mtimeMs: info.mtimeMs, width: 1920, height: 1080, durationSeconds: 120,
			hasAudio: true, browserPreview: null
		};
		const fetchFn = vi.fn<typeof fetch>(async (url) => {
			if (String(url).includes('/api/public/branded/stream?')) return new Response(null, { status: 404 });
			return Response.json({ success: true, items: [row], total: 1, totalPages: 1 });
		});
		const admit = vi.fn(async (item) => item);
		const library = createShowrunnerLibrary({ out, catalog: async () => ({ items: [cached] }), admit, fetchFn });
		const query = { q: 'Disco', kind: '', offset: 0, cacheOnly: false, published: true };
		const first = (await library.list(query)).items[0];
		expect(first).toMatchObject({ cachedLocally: true });
		await library.start(first.key);
		await vi.waitFor(() => expect(library.getJob(first.key)).toMatchObject({
			phase: 'complete', received: 0, item: { id: path, cloudKey: cached.cloudKey }
		}));
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(admit).not.toHaveBeenCalled();

		row.updatedAt = '2026-11-27T03:55:09.668Z';
		const second = (await library.list(query)).items[0];
		expect(second).toMatchObject({ cachedLocally: false });
		await library.start(second.key);
		await vi.waitFor(() => expect(library.getJob(second.key)).toMatchObject({
			phase: 'failed', error: 'showrunner_published_refused'
		}));
		expect(fetchFn).toHaveBeenCalledTimes(3);
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});

it('returns showrunner_auth_required when disconnected and dynamically resolves stored showrunnerBaseUrl per call', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-dynamic-origin-'));
	const sessionPath = join(out, 'showrunner-connection.json');
	delete process.env.SHOWRUNNER_BASE_URL;
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	try {
		const fetchFn = vi.fn<typeof fetch>(async () =>
			Response.json({
				success: true,
				items: [{
					contentDid: 'did:test:myshow-track',
					title: 'MyShow Track (Branded)',
					creatorName: 'Indie Creator',
					genre: null,
					durationSeconds: 180,
					updatedAt: '2026-12-01T00:00:00.000Z'
				}],
				total: 1,
				totalPages: 1
			})
		);
		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit: async (item) => item, fetchFn
		});

		// Disconnected: never falls back to musicvideoshow.ai
		await expect(
			library.list({ q: '', kind: '', offset: 0, cacheOnly: false, published: true })
		).rejects.toThrowError(ShowrunnerLibraryError);
		await expect(
			library.list({ q: '', kind: '', offset: 0, cacheOnly: false, published: false })
		).rejects.toMatchObject({ code: 'showrunner_auth_required', status: 401 });
		expect(fetchFn).not.toHaveBeenCalled();

		// After connecting to a custom Showrunner, the SAME library instance uses its origin dynamically
		writeStoredDesktopSession({
			schemaVersion: 1,
			plane: 'prod',
			email: 'producer@myshow.tv',
			accessToken: 'fixture-access',
			refreshToken: 'fixture-refresh',
			showrunnerDid: 'did:webvh:showrunner:myshow',
			showrunnerSlug: 'myshow',
			showrunnerName: 'MyShow TV',
			siteSlug: 'myshow',
			siteLabel: 'myshow.tv',
			showrunnerBaseUrl: 'https://myshow.tv',
			role: 'producer',
			connectedAt: '2026-12-01T00:00:00.000Z',
			updatedAt: '2026-12-01T00:00:00.000Z'
		}, sessionPath);

		const res = await library.list({ q: '', kind: '', offset: 0, cacheOnly: false, published: true });
		expect(res.items).toHaveLength(1);
		expect(String(fetchFn.mock.calls[0][0])).toBe('https://myshow.tv/api/public/branded?q=&page=1&limit=50');
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});
