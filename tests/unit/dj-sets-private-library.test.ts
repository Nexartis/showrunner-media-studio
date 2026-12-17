// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stringify } from 'devalue';
import { expect, it, vi } from 'vitest';
import { canVerifyBrandedETagFromBytes, createShowrunnerBrandedClient } from '$lib/server/showrunner-branded';
import { createDesktopShowrunnerSession } from '../../scripts/dj-sets-showrunner-session.mts';

const contentDid = 'did:test:content';
const mediaDid = 'did:test:media';
const row = {
	assignment: { contentDid, brandedMediaDid: mediaDid, status: 'branded_approved',
		brandedTitle: 'Private Bumper 2', brandedCreatorName: 'Station', genre: null, brandedFileHash: 'A'.repeat(64), updatedAt: new Date('2026-11-02T04:30:00.000Z') },
	content: { title: 'Original Title', creatorDid: 'did:test:creator', updatedAt: new Date('2026-11-01') }
};

function client(fetchFn: typeof fetch) {
	return createShowrunnerBrandedClient({
		baseUrl: 'https://musicvideoshow.ai', headers: { cookie: 'fixture-session=private' },
		desktopLibraryPage: true, fetchFn
	});
}

it('loads the authenticated branded library page and downloads the signed content object without sending the session cookie to storage', async () => {
	const fetchFn = vi.fn<typeof fetch>();
	const data = JSON.parse(stringify({ brandedContent: [row, { ...row,
		assignment: { ...row.assignment, brandedMediaDid: null } }], total: 51, totalPages: 2, error: null }));
	fetchFn.mockResolvedValueOnce(new Response(JSON.stringify({
		type: 'data', nodes: [{ type: 'skip' }, { type: 'data', data }]
	}) + '\n' + JSON.stringify({ type: 'chunk', id: 4, data: [-1] })));
	const signed = 'https://video.' + 'a'.repeat(32) + '.r2.cloudflarestorage.com/clip.mp4?X-Amz-Signature=test';
	fetchFn.mockResolvedValueOnce(Response.json({ success: true, source: 'r2', url: signed }));
	fetchFn.mockResolvedValueOnce(new Response('fixture bytes', { headers: { 'content-type': 'video/mp4' } }));
	const app = client(fetchFn);
	const library = await app.list({ q: 'Private Bumper', kind: 'bumper', offset: 0 });
	expect(library).toMatchObject({
		items: [
			{ name: 'Private Bumper 2', kind: 'bumper', creatorName: 'Station', mediaDid, contentDid, expectedSha256: 'a'.repeat(64), approvalUpdatedAt: '2026-11-02T04:30:00.000Z' },
			{ name: 'Private Bumper 2', kind: 'bumper', contentDid, expectedSha256: 'a'.repeat(64) }
		],
		total: 51, nextOffset: 50
	});
	expect(library.items[1]).not.toHaveProperty('mediaDid');
	expect(await (await app.downloadDesktop(library.items[1])).text()).toBe('fixture bytes');
	const [lookup, sign, stream] = fetchFn.mock.calls;
	expect(new URL(String(lookup[0])).pathname).toBe('/showrunner/branded-library/__data.json');
	expect(new URL(String(lookup[0])).searchParams.get('q')).toBe('Private Bumper');
	expect(new URL(String(sign[0])).pathname).toBe('/api/showrunner/branded/presigned-url');
	expect(new URL(String(sign[0])).searchParams.get('contentDid')).toBe(contentDid);
	expect(String(stream[0])).toBe(signed);
	expect(new Headers(stream[1]?.headers).has('cookie')).toBe(false);
	expect(stream[1]?.redirect).toBe('error');
	for (const [, init] of [lookup, sign]) {
		expect(new Headers(init?.headers).get('cookie')).toBe('fixture-session=private');
		expect(init?.redirect).toBe('error');
	}
});

it('refuses private library lookup when Showrunner asks for sign-in', async () => {
	const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ type: 'redirect', location: '/magic-link' }));
	await expect(client(fetchFn).list({ q: '', kind: '', offset: 0 })).rejects.toMatchObject({
		code: 'showrunner_auth_required', status: 401
	});
});

it('downloads registered desktop media by its approved branded media DID', async () => {
	const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('approved bytes', {
		headers: { 'content-type': 'video/mp4' }
	}));
	expect(await (await client(fetchFn).downloadDesktop({ contentDid, mediaDid })).text()).toBe('approved bytes');
	expect(fetchFn).toHaveBeenCalledTimes(1);
	const [url, init] = fetchFn.mock.calls[0];
	expect(String(url)).toBe('https://musicvideoshow.ai/api/media/' + encodeURIComponent(mediaDid) + '/stream');
	expect(new Headers(init?.headers).get('cookie')).toBe('fixture-session=private');
	expect(init?.redirect).toBe('error');
});

it.each([
	{ status: 200, header: 'x-branded-media-fallback', value: 'canonical-source' },
	{ status: 206, header: 'content-range', value: 'bytes 0-0/100' }
])('refuses substituted or partial desktop media ($status)', async ({ status, header, value }) => {
	const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(new Response('other bytes', {
		status, headers: { 'content-type': 'video/mp4', [header]: value }
	}));
	await expect(client(fetchFn).downloadDesktop({ contentDid, mediaDid })).rejects.toMatchObject({
		code: 'showrunner_exact_branded_file_unavailable', status: 422
	});
	expect(fetchFn).toHaveBeenCalledTimes(1);
});


it('refuses an object URL outside the storage endpoint', async () => {
	const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(Response.json({
		success: true, source: 'r2', url: 'https://untrusted.example/video.mp4?X-Amz-Signature=test'
	}));
	await expect(client(fetchFn).downloadDesktop({ contentDid })).rejects.toMatchObject({
		code: 'showrunner_branded_object_invalid', status: 502
	});
	expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('falls back to /api/showrunner/branded/stream by contentDid when /presigned-url returns 404 (v2 tenants)', async () => {
	const fetchFn = vi.fn<typeof fetch>()
		.mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
		.mockResolvedValueOnce(new Response('v2 stream bytes', { status: 200, headers: { 'content-type': 'video/mp4' } }));
	expect(await (await client(fetchFn).downloadDesktop({ contentDid })).text()).toBe('v2 stream bytes');
	expect(fetchFn).toHaveBeenCalledTimes(2);
	const [firstUrl] = fetchFn.mock.calls[0];
	const [secondUrl, secondInit] = fetchFn.mock.calls[1];
	expect(new URL(String(firstUrl)).pathname).toBe('/api/showrunner/branded/presigned-url');
	expect(new URL(String(secondUrl)).pathname).toBe('/api/showrunner/branded/stream');
	expect(new URL(String(secondUrl)).searchParams.get('contentDid')).toBe(contentDid);
	expect(new URL(String(secondUrl)).searchParams.get('download')).toBe('1');
	expect(secondInit?.redirect).toBe('error');
});

it.each(['match', 'mismatch', 'missing', 'original'] as const)(
	'enforces approved multipart ETag after a signer 404 (%s)',
	async (variant) => {
		const expectedETag = 'a'.repeat(32) + '-2';
		const headers = new Headers({ 'content-type': 'video/mp4' });
		if (variant === 'match' || variant === 'original') headers.set('etag', `"${expectedETag.toUpperCase()}"`);
		if (variant === 'mismatch') headers.set('etag', `"${'b'.repeat(32)}-2"`);
		if (variant === 'original') headers.set('x-branded-media-fallback', 'canonical-source');
		const stream = new Response('synthetic branded bytes', { headers });
		const fetchFn = vi.fn<typeof fetch>()
			.mockResolvedValueOnce(new Response('Not Found', { status: 404 }))
			.mockResolvedValueOnce(stream);
		const download = client(fetchFn).downloadDesktop({ contentDid, expectedETag });
		if (variant === 'match') {
			expect(await (await download).text()).toBe('synthetic branded bytes');
		} else {
			await expect(download).rejects.toMatchObject({
				code: variant === 'original' ? 'showrunner_exact_branded_file_unavailable' : 'showrunner_file_etag_mismatch',
				status: 422
			});
			expect(stream.bodyUsed).toBe(true);
		}
	}
);

it('does not fall back from /presigned-url on non-404 errors', async () => {
	const fetchFn = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('Forbidden', { status: 403 }));
	await expect(client(fetchFn).downloadDesktop({ contentDid })).rejects.toMatchObject({
		code: 'showrunner_library_refused', status: 403
	});
	expect(fetchFn).toHaveBeenCalledTimes(1);
});

it('persists rotated Showrunner session cookies atomically and never sends cookies to R2 storage', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'showrunner-session-'));
	const statePath = join(dir, 'storage-state.json');
	const previousState = process.env.SHOWRUNNER_STORAGE_STATE;
	const previousCookie = process.env.SHOWRUNNER_COOKIE_HEADER;
	try {
		await writeFile(statePath, JSON.stringify({
			cookies: [
				{ name: 'access_token', value: 'old-access', domain: 'musicvideoshow.ai', path: '/', secure: true, httpOnly: true },
				{ name: 'refresh_token', value: 'old-refresh', domain: 'musicvideoshow.ai', path: '/', secure: true, httpOnly: true }
			]
		}), { mode: 0o600 });
		process.env.SHOWRUNNER_STORAGE_STATE = statePath;
		delete process.env.SHOWRUNNER_COOKIE_HEADER;

		const fetchFn = vi.fn<typeof fetch>();
		const rotatedHeaders = new Headers({ 'content-type': 'application/json' });
		rotatedHeaders.append('set-cookie', 'access_token=new-access; Path=/; HttpOnly; Secure; Max-Age=3600');
		rotatedHeaders.append('set-cookie', 'refresh_token=new-refresh; Path=/; HttpOnly; Secure; Max-Age=7200');
		fetchFn.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200, headers: rotatedHeaders }));
		fetchFn.mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
		fetchFn.mockResolvedValueOnce(new Response('r2-bytes', { status: 200 }));

		const session = createDesktopShowrunnerSession('https://musicvideoshow.ai', fetchFn);
		const conn = session.connect();
		await conn.fetchFn('https://musicvideoshow.ai/api/showrunner/branded-library');
		await conn.fetchFn('https://musicvideoshow.ai/api/showrunner/branded/presigned-url?contentDid=did:test:content');
		await conn.fetchFn('https://video.' + 'a'.repeat(32) + '.r2.cloudflarestorage.com/clip.mp4?X-Amz-Signature=test');

		expect(new Headers(fetchFn.mock.calls[0][1]?.headers).get('cookie')).toContain('access_token=old-access');
		expect(new Headers(fetchFn.mock.calls[1][1]?.headers).get('cookie')).toContain('access_token=new-access');
		expect(new Headers(fetchFn.mock.calls[1][1]?.headers).get('cookie')).toContain('refresh_token=new-refresh');
		expect(new Headers(fetchFn.mock.calls[2][1]?.headers).has('cookie')).toBe(false);

		const persisted = JSON.parse(await readFile(statePath, 'utf8')) as { cookies: Array<{ name: string; value: string }> };
		expect(persisted.cookies.find((c) => c.name === 'access_token')?.value).toBe('new-access');
		expect(persisted.cookies.find((c) => c.name === 'refresh_token')?.value).toBe('new-refresh');
	} finally {
		if (previousState === undefined) delete process.env.SHOWRUNNER_STORAGE_STATE;
		else process.env.SHOWRUNNER_STORAGE_STATE = previousState;
		if (previousCookie === undefined) delete process.env.SHOWRUNNER_COOKIE_HEADER;
		else process.env.SHOWRUNNER_COOKIE_HEADER = previousCookie;
		await rm(dir, { recursive: true, force: true });
	}
});

it('recognizes legacy R2 ETag fingerprints and refuses mismatched multipart ETag headers', async () => {
	const singlePartMd5 = createHash('md5').update('fixture bytes').digest('hex');
	expect(canVerifyBrandedETagFromBytes(singlePartMd5)).toBe(true);
	expect(canVerifyBrandedETagFromBytes(singlePartMd5 + '-1')).toBe(true);
	expect(canVerifyBrandedETagFromBytes(singlePartMd5 + '-2')).toBe(false);

	const fetchFn = vi.fn<typeof fetch>();
	const multipartEtag = 'b'.repeat(32) + '-2';
	const data = JSON.parse(stringify({
		brandedContent: [{
			...row,
			assignment: { ...row.assignment, brandedMediaDid: null, brandedFileHash: `"${multipartEtag}"` }
		}],
		total: 1, totalPages: 1, error: null
	}));
	fetchFn.mockResolvedValueOnce(new Response(JSON.stringify({
		type: 'data', nodes: [{ type: 'skip' }, { type: 'data', data }]
	})));
	const signed = 'https://video.' + 'a'.repeat(32) + '.r2.cloudflarestorage.com/clip.mp4?X-Amz-Signature=test';
	fetchFn.mockResolvedValueOnce(Response.json({ success: true, source: 'r2', url: signed }));
	fetchFn.mockResolvedValueOnce(new Response('fixture bytes', {
		headers: { 'content-type': 'video/mp4', etag: `"${'c'.repeat(32)}-2"` }
	}));

	const app = client(fetchFn);
	const library = await app.list({ q: '', kind: '', offset: 0 });
	expect(library.items[0]).toMatchObject({ expectedETag: multipartEtag });
	await expect(app.downloadDesktop(library.items[0])).rejects.toMatchObject({
		code: 'showrunner_file_etag_mismatch', status: 422
	});
});
