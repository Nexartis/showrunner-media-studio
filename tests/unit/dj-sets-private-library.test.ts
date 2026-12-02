// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { stringify } from 'devalue';
import { expect, it, vi } from 'vitest';
import { createShowrunnerBrandedClient } from '$lib/server/showrunner-branded';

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
