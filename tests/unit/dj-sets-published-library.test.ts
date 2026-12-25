// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { stringify } from 'devalue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createShowrunnerLibrary, ShowrunnerLibraryError } from '../../scripts/dj-sets-showrunner-library.mts';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session';

const execFileAsync = promisify(execFile);

function writeFixtureSession(sessionPath: string, showrunnerBaseUrl = 'https://myshow.tv') {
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
		showrunnerBaseUrl,
		role: 'producer',
		connectedAt: '2026-12-01T00:00:00.000Z',
		updatedAt: '2026-12-01T00:00:00.000Z'
	}, sessionPath);
}

function privateLibraryPageResponse(rows: Array<{
	contentDid: string;
	title: string;
	creatorName: string;
	creatorDid: string;
	durationSeconds: number;
	mediaDid?: string;
	updatedAt?: string;
	brandedFileHash?: string;
}>) {
	const brandedContent = rows.map((row) => ({
		content: {
			did: row.contentDid,
			title: row.title,
			creatorName: row.creatorName,
			creatorDid: row.creatorDid,
			durationSeconds: row.durationSeconds
		},
		assignment: {
			...(row.mediaDid ? { brandedMediaDid: row.mediaDid } : {}),
			brandedTitle: row.title,
			brandedCreatorName: row.creatorName,
			...(row.brandedFileHash ? { brandedFileHash: row.brandedFileHash } : {}),
			...(row.updatedAt ? { updatedAt: row.updatedAt } : {}),
			status: 'branded_approved'
		},
		creator: {
			did: row.creatorDid,
			displayName: row.creatorName
		}
	}));
	const data = JSON.parse(stringify({ brandedContent, total: rows.length, totalPages: 1 }));
	return Response.json({
		type: 'data',
		nodes: [{ type: 'data', data }]
	});
}

async function createTinyMp4Bytes(dir: string, filename = 'fixture.mp4'): Promise<{ bytes: Buffer; sha256: string }> {
	const filePath = join(dir, filename);
	await execFileAsync('ffmpeg', [
		'-nostdin', '-v', 'error', '-y',
		'-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=0.2:r=10',
		'-f', 'lavfi', '-i', 'anullsrc=r=44100:cl=stereo',
		'-shortest',
		'-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac',
		'-movflags', '+faststart',
		filePath
	], { timeout: 15_000 });
	const bytes = await readFile(filePath);
	return { bytes, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const originalBaseUrl = process.env.SHOWRUNNER_BASE_URL;
const originalSessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
const originalCookieHeader = process.env.SHOWRUNNER_COOKIE_HEADER;
const originalStorageState = process.env.SHOWRUNNER_STORAGE_STATE;

beforeEach(() => {
	delete process.env.SHOWRUNNER_COOKIE_HEADER;
	delete process.env.SHOWRUNNER_STORAGE_STATE;
});

afterEach(() => {
	if (originalBaseUrl === undefined) delete process.env.SHOWRUNNER_BASE_URL;
	else process.env.SHOWRUNNER_BASE_URL = originalBaseUrl;
	if (originalSessionPath === undefined) delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
	else process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = originalSessionPath;
	if (originalCookieHeader === undefined) delete process.env.SHOWRUNNER_COOKIE_HEADER;
	else process.env.SHOWRUNNER_COOKIE_HEADER = originalCookieHeader;
	if (originalStorageState === undefined) delete process.env.SHOWRUNNER_STORAGE_STATE;
	else process.env.SHOWRUNNER_STORAGE_STATE = originalStorageState;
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

it('falls back to the authenticated private media stream when /api/public/branded/stream returns 404', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-published-404-fallback-'));
	const sessionPath = join(out, 'showrunner-connection.json');
	delete process.env.SHOWRUNNER_BASE_URL;
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	try {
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

		const contentDid = 'did:webvh:QmbYaazRHHik2eMzS4pZRQgr2j7TsziMqF2LCzBwiphxXo:did.ocmeregistry.com:content:upload-Qme1dH68Sj68XnZoPdGsqUYNg3tuzxzqk2wacj3gwF3wSp';
		const mediaDid = 'did:webvh:QmfKaNDs9WgHCVCYLoeJ123F1LhW3j5PcsAHKjPLBbzESX:did.ocmeregistry.com:media:upload-QmYRncSGAiN1KdJr3z4qdgMVm4pfYgamntQDwP3wyRajVh';

		// Pre-seed index with the private branded entry alongside the published entry
		const fetchFn = vi.fn<typeof fetch>(async (url) => {
			const s = String(url);
			if (s.includes('/api/public/branded?')) {
				return Response.json({
					success: true,
					items: [{
						contentDid,
						title: 'The Road to Bethlehem',
						creatorName: 'Cody M. Brooks',
						genre: null,
						durationSeconds: 362,
						updatedAt: '2026-12-11T19:34:08.707Z'
					}],
					total: 1,
					totalPages: 1
				});
			}
			if (s.includes('/api/public/branded/stream?')) {
				return new Response(null, { status: 404 });
			}
			if (s.includes('/showrunner/branded-library/__data.json')) {
				return Response.json({
					type: 'data',
					nodes: [{
						type: 'data',
						data: [
							{ brandedContent: 1, total: 2, totalPages: 3 },
							[4],
							1,
							1,
							{ content: 5, assignment: 6, creator: 7 },
							{ did: 8, title: 9, creatorName: 10, creatorDid: 11, durationSeconds: 12 },
							{ brandedMediaDid: 13, brandedTitle: 9, brandedCreatorName: 10, updatedAt: 14, status: 15 },
							{ did: 11, displayName: 10 },
							contentDid,
							'The Road to Bethlehem',
							'Cody M. Brooks',
							'did:webvh:creator:cody',
							362,
							mediaDid,
							'2026-12-11T19:34:08.707Z',
							'branded_approved'
						]
					}]
				});
			}
			if (s.includes(`/api/media/${encodeURIComponent(mediaDid)}/stream`)) {
				// Return a 500 here to assert we reached the authenticated private stream (not the public 404!)
				return new Response(null, { status: 503 });
			}
			return new Response(null, { status: 404 });
		});

		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit: async (item) => item, fetchFn
		});
		const pub = (await library.list({ q: 'The Road to Bethlehem', kind: '', offset: 0, cacheOnly: false, published: true })).items[0];
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('failed'));
		// Proves it fell back from public 404 -> authenticated /showrunner/branded-library -> /api/media/<mediaDid>/stream!
		expect(library.getJob(pub.key)).toMatchObject({
			phase: 'failed',
			error: 'showrunner_library_refused'
		});
		expect(fetchFn.mock.calls.some(([u]) => String(u).includes(`/api/media/${encodeURIComponent(mediaDid)}/stream`))).toBe(true);
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});

it('rejects a stale indexed private entry, refreshes the private lookup, and admits only the matching approval revision', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-stale-private-fallback-'));
	const sessionPath = join(out, 'showrunner-connection.json');
	delete process.env.SHOWRUNNER_BASE_URL;
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	try {
		writeFixtureSession(sessionPath);
		const { bytes: freshVideoBytes, sha256: freshSha256 } = await createTinyMp4Bytes(out, 'fresh.mp4');
		const contentDid = 'did:webvh:QmbYaazRHHik2eMzS4pZRQgr2j7TsziMqF2LCzBwiphxXo:did.ocmeregistry.com:content:upload-stale-refresh';
		const staleMediaDid = 'did:webvh:QmfStaleMedia1111111111111111111111111111111111:did.ocmeregistry.com:media:upload-stale';
		const freshMediaDid = 'did:webvh:QmfFreshMedia2222222222222222222222222222222222:did.ocmeregistry.com:media:upload-fresh';
		const staleUpdatedAt = '2026-12-01T10:00:00.000Z';
		const freshUpdatedAt = '2026-12-11T19:34:08.707Z';
		let privateListCalls = 0;
		const admitted: Array<Record<string, unknown>> = [];

		const fetchFn = vi.fn<typeof fetch>(async (url) => {
			const s = String(url);
			if (s.includes('/showrunner/branded-library/__data.json')) {
				privateListCalls += 1;
				if (privateListCalls === 1) {
					return privateLibraryPageResponse([{
						contentDid,
						title: 'The Road to Bethlehem',
						creatorName: 'Cody M. Brooks',
						creatorDid: 'did:webvh:creator:cody',
						durationSeconds: 362,
						mediaDid: staleMediaDid,
						updatedAt: staleUpdatedAt,
						brandedFileHash: '1'.repeat(64)
					}]);
				}
				return privateLibraryPageResponse([
					{
						contentDid,
						title: 'The Road to Bethlehem',
						creatorName: 'Cody M. Brooks',
						creatorDid: 'did:webvh:creator:cody',
						durationSeconds: 362,
						mediaDid: staleMediaDid,
						updatedAt: staleUpdatedAt,
						brandedFileHash: '1'.repeat(64)
					},
					{
						contentDid,
						title: 'The Road to Bethlehem',
						creatorName: 'Cody M. Brooks',
						creatorDid: 'did:webvh:creator:cody',
						durationSeconds: 362,
						mediaDid: freshMediaDid,
						updatedAt: freshUpdatedAt,
						brandedFileHash: freshSha256
					}
				]);
			}
			if (s.includes('/api/public/branded?')) {
				return Response.json({
					success: true,
					items: [{
						contentDid,
						title: 'The Road to Bethlehem',
						creatorName: 'Cody M. Brooks',
						genre: null,
						durationSeconds: 362,
						updatedAt: freshUpdatedAt
					}],
					total: 1,
					totalPages: 1
				});
			}
			if (s.includes('/api/public/branded/stream?')) {
				return new Response(null, { status: 404 });
			}
			if (s.includes(`/api/media/${encodeURIComponent(freshMediaDid)}/stream`)) {
				return new Response(new Uint8Array(freshVideoBytes), {
					status: 200,
					headers: {
						'content-type': 'video/mp4',
						'content-length': String(freshVideoBytes.byteLength)
					}
				});
			}
			return new Response(null, { status: 404 });
		});

		const admit = vi.fn(async (item: Record<string, unknown>) => {
			admitted.push(item);
			return item;
		});
		const library = createShowrunnerLibrary({
			out,
			catalog: async () => ({ items: admitted as never[] }),
			admit: admit as never,
			fetchFn
		});

		// Seed library-index.json with the stale private revision first.
		const seededPrivate = await library.list({ q: 'The Road to Bethlehem', kind: '', offset: 0, cacheOnly: false, published: false });
		expect(seededPrivate.items).toHaveLength(1);
		expect(seededPrivate.items[0]).toMatchObject({ mediaDid: staleMediaDid, approvalUpdatedAt: staleUpdatedAt });

		// Browse the newer published revision and attempt download (public stream returns 404).
		const pub = (await library.list({ q: 'The Road to Bethlehem', kind: '', offset: 0, cacheOnly: false, published: true })).items[0];
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('complete'), { timeout: 10_000 });

		expect(privateListCalls).toBe(2);
		expect(fetchFn.mock.calls.some(([u]) => String(u).includes(encodeURIComponent(staleMediaDid)))).toBe(false);
		expect(fetchFn.mock.calls.some(([u]) => String(u).includes(`/api/media/${encodeURIComponent(freshMediaDid)}/stream`))).toBe(true);
		expect(admit).toHaveBeenCalledTimes(1);
		expect(admitted[0]).toMatchObject({
			contentDid,
			mediaDid: freshMediaDid,
			approvalUpdatedAt: freshUpdatedAt,
			expectedSha256: freshSha256,
			sha256: freshSha256,
			cloudKey: pub.key
		});

		// Cached lookup now recognizes the admitted matching revision.
		const reloaded = await library.list({ q: 'The Road to Bethlehem', kind: '', offset: 0, cacheOnly: false, published: true });
		expect(reloaded.items[0]).toMatchObject({ cachedLocally: true });
	} finally {
		await rm(out, { recursive: true, force: true });
	}
}, 20_000);

it('fails closed without leaking or admitting unauthorized media on a 403 private lookup or stream error', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-403-private-fallback-'));
	const sessionPath = join(out, 'showrunner-connection.json');
	delete process.env.SHOWRUNNER_BASE_URL;
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	try {
		writeFixtureSession(sessionPath);
		const contentDid = 'did:webvh:QmbYaazRHHik2eMzS4pZRQgr2j7TsziMqF2LCzBwiphxXo:did.ocmeregistry.com:content:upload-forbidden';
		const mediaDid = 'did:webvh:QmfForbiddenMedia333333333333333333333333333333:did.ocmeregistry.com:media:upload-forbidden';
		const publishedAt = '2026-12-11T19:34:08.707Z';
		let denyLookup = true;

		const fetchFn = vi.fn<typeof fetch>(async (url) => {
			const s = String(url);
			if (s.includes('/api/public/branded?')) {
				return Response.json({
					success: true,
					items: [{
						contentDid,
						title: 'Restricted Track',
						creatorName: 'Scoped Artist',
						genre: null,
						durationSeconds: 210,
						updatedAt: publishedAt
					}],
					total: 1,
					totalPages: 1
				});
			}
			if (s.includes('/api/public/branded/stream?')) {
				return new Response(null, { status: 404 });
			}
			if (s.includes('/showrunner/branded-library/__data.json')) {
				if (denyLookup) return new Response(null, { status: 403 });
				return privateLibraryPageResponse([{
					contentDid,
					title: 'Restricted Track',
					creatorName: 'Scoped Artist',
					creatorDid: 'did:webvh:creator:scoped',
					durationSeconds: 210,
					mediaDid,
					updatedAt: publishedAt
				}]);
			}
			if (s.includes(`/api/media/${encodeURIComponent(mediaDid)}/stream`)) {
				return new Response(null, { status: 403 });
			}
			return new Response(null, { status: 404 });
		});

		const admit = vi.fn(async (item) => item);
		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit, fetchFn
		});

		// Case 1: 403 on private library lookup fails closed to original 404 without calling media stream or admit.
		const pub = (await library.list({ q: 'Restricted Track', kind: '', offset: 0, cacheOnly: false, published: true })).items[0];
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('failed'));
		expect(library.getJob(pub.key)).toMatchObject({
			phase: 'failed',
			error: 'showrunner_published_refused'
		});
		expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/api/media/'))).toBe(false);
		expect(admit).not.toHaveBeenCalled();

		// Case 2: 403 on private media stream fails closed and never admits unauthorized media.
		denyLookup = false;
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('failed'));
		expect(library.getJob(pub.key)).toMatchObject({
			phase: 'failed',
			error: 'showrunner_library_refused'
		});
		expect(admit).not.toHaveBeenCalled();
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});

it('propagates the original public 404 cleanly when no authenticated private revision matches publishedAt', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-no-matching-revision-'));
	const sessionPath = join(out, 'showrunner-connection.json');
	delete process.env.SHOWRUNNER_BASE_URL;
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	try {
		writeFixtureSession(sessionPath);
		const contentDid = 'did:webvh:QmbYaazRHHik2eMzS4pZRQgr2j7TsziMqF2LCzBwiphxXo:did.ocmeregistry.com:content:upload-mismatch';
		const staleMediaDid = 'did:webvh:QmfOldOnlyMedia44444444444444444444444444444444:did.ocmeregistry.com:media:upload-old-only';
		const undatedMediaDid = 'did:webvh:QmfUndatedMedia55555555555555555555555555555555:did.ocmeregistry.com:media:upload-undated';
		const staleUpdatedAt = '2026-12-01T10:00:00.000Z';
		const publishedAt = '2026-12-11T19:34:08.707Z';

		const fetchFn = vi.fn<typeof fetch>(async (url) => {
			const s = String(url);
			if (s.includes('/showrunner/branded-library/__data.json')) {
				return privateLibraryPageResponse([
					{
						contentDid,
						title: 'Unpublished Revision',
						creatorName: 'Fixture Artist',
						creatorDid: 'did:webvh:creator:fixture',
						durationSeconds: 180,
						mediaDid: staleMediaDid,
						updatedAt: staleUpdatedAt
					},
					{
						contentDid,
						title: 'Unpublished Revision',
						creatorName: 'Fixture Artist',
						creatorDid: 'did:webvh:creator:fixture',
						durationSeconds: 180,
						mediaDid: undatedMediaDid
					}
				]);
			}
			if (s.includes('/api/public/branded?')) {
				return Response.json({
					success: true,
					items: [{
						contentDid,
						title: 'Unpublished Revision',
						creatorName: 'Fixture Artist',
						genre: null,
						durationSeconds: 180,
						updatedAt: publishedAt
					}],
					total: 1,
					totalPages: 1
				});
			}
			if (s.includes('/api/public/branded/stream?')) {
				return new Response(null, { status: 404 });
			}
			return new Response(null, { status: 404 });
		});

		const admit = vi.fn(async (item) => item);
		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit, fetchFn
		});

		// Seed library-index.json with both a stale revision and an entry lacking approvalUpdatedAt.
		await library.list({ q: 'Unpublished Revision', kind: '', offset: 0, cacheOnly: false, published: false });
		const pub = (await library.list({ q: 'Unpublished Revision', kind: '', offset: 0, cacheOnly: false, published: true })).items[0];
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('failed'));

		expect(library.getJob(pub.key)).toMatchObject({
			phase: 'failed',
			error: 'showrunner_published_refused',
			message: expect.stringContaining('404')
		});
		expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/api/media/'))).toBe(false);
		expect(admit).not.toHaveBeenCalled();
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});

it('rejects private fallback on non-404 public stream errors and enforces SHA-256 verification on fallback downloads', async () => {
	const out = await mkdtemp(join(tmpdir(), 'dj-sets-fallback-integrity-'));
	const sessionPath = join(out, 'showrunner-connection.json');
	delete process.env.SHOWRUNNER_BASE_URL;
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	try {
		writeFixtureSession(sessionPath);
		const contentDid = 'did:webvh:QmbYaazRHHik2eMzS4pZRQgr2j7TsziMqF2LCzBwiphxXo:did.ocmeregistry.com:content:upload-integrity';
		const mediaDid = 'did:webvh:QmfIntegrityMedia6666666666666666666666666666666:did.ocmeregistry.com:media:upload-integrity';
		const publishedAt = '2026-12-11T19:34:08.707Z';
		let publicStreamStatus = 500;

		const fetchFn = vi.fn<typeof fetch>(async (url) => {
			const s = String(url);
			if (s.includes('/api/public/branded?')) {
				return Response.json({
					success: true,
					items: [{
						contentDid,
						title: 'Integrity Track',
						creatorName: 'Fixture Artist',
						genre: null,
						durationSeconds: 180,
						updatedAt: publishedAt
					}],
					total: 1,
					totalPages: 1
				});
			}
			if (s.includes('/api/public/branded/stream?')) {
				return new Response('error', { status: publicStreamStatus });
			}
			if (s.includes('/showrunner/branded-library/__data.json')) {
				return privateLibraryPageResponse([{
					contentDid,
					title: 'Integrity Track',
					creatorName: 'Fixture Artist',
					creatorDid: 'did:webvh:creator:fixture',
					durationSeconds: 180,
					mediaDid,
					updatedAt: publishedAt,
					brandedFileHash: 'f'.repeat(64)
				}]);
			}
			if (s.includes(`/api/media/${encodeURIComponent(mediaDid)}/stream`)) {
				const tampered = Buffer.from('not the expected bytes');
				return new Response(tampered, {
					status: 200,
					headers: { 'content-type': 'video/mp4', 'content-length': String(tampered.byteLength) }
				});
			}
			return new Response(null, { status: 404 });
		});

		const admit = vi.fn(async (item) => item);
		const library = createShowrunnerLibrary({
			out, catalog: async () => ({ items: [] }), admit, fetchFn
		});
		const pub = (await library.list({ q: 'Integrity Track', kind: '', offset: 0, cacheOnly: false, published: true })).items[0];

		// 500 on public stream must NOT fall back to private library.
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('failed'));
		expect(library.getJob(pub.key)).toMatchObject({ phase: 'failed', error: 'showrunner_published_refused' });
		expect(fetchFn.mock.calls.some(([u]) => String(u).includes('/showrunner/branded-library/'))).toBe(false);
		expect(admit).not.toHaveBeenCalled();

		// 404 fallback still enforces SHA-256 verification and fails closed on mismatch.
		publicStreamStatus = 404;
		await library.start(pub.key);
		await vi.waitFor(() => expect(library.getJob(pub.key)?.phase).toBe('failed'));
		expect(library.getJob(pub.key)).toMatchObject({ phase: 'failed', error: 'showrunner_file_digest_mismatch' });
		expect(admit).not.toHaveBeenCalled();
	} finally {
		await rm(out, { recursive: true, force: true });
	}
});
