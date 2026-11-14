// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	fetchLiveShowrunnerCommand,
	mapLiveCommand
} from '../../src/lib/server/showrunner-live';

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

	it('returns a preview with auth_required when no session is configured', async () => {
		const result = await fetchLiveShowrunnerCommand();
		expect(result).toMatchObject({
			source: 'preview',
			code: 'showrunner_auth_required',
			items: [],
			teamPreview: true
		});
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
});
