// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	createResearchTopic,
	validateLabel
} from '../../src/lib/server/research-validation';

const priorSignalUrl = process.env.SIGNAL_RESEARCH_URL;

beforeEach(() => {
	process.env.SIGNAL_RESEARCH_URL = 'http://signal.test';
});

afterEach(() => {
	vi.unstubAllGlobals();
	if (priorSignalUrl === undefined) delete process.env.SIGNAL_RESEARCH_URL;
	else process.env.SIGNAL_RESEARCH_URL = priorSignalUrl;
});

function response(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

describe('SIGNAL research validation', () => {
	it('returns needs_review with dossier sources and conflict notes', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				response({
					ok: true,
					hits: [
						{
							kind: 'doc',
							slug: '010-blake-brody-gold-hour',
							title: 'Blake Brody — Gold Hour',
							excerpt: 'Gold Hour by Blake Brody',
							href: '/research/doc/010-blake-brody-gold-hour',
							research_status: 'needs_review'
						}
					]
				})
			)
			.mockResolvedValueOnce(
				response({
					doc: {
						body: [
							'# Blake Brody — Gold Hour',
							'Gold Hour is credited to Blake Brody in the AIMVS weekly show library.',
							'- [DistroKid — Gold Hour](https://distrokid.com/hyperfollow/blakebrody/gold-hour)',
							'The open-web search returns a different Blake Brody footwear brand and is excluded.'
						].join('\n')
					}
				})
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await validateLabel({ title: 'Gold Hour', artist: 'Blake Brody' });
		expect(result.status).toBe('needs_review');
		expect(result.dossier?.slug).toBe('010-blake-brody-gold-hour');
		expect(result.sources).toEqual([
			{
				label: 'DistroKid — Gold Hour',
				url: 'https://distrokid.com/hyperfollow/blakebrody/gold-hour'
			}
		]);
		expect(result.conflictNotes.join(' ')).toContain('different Blake Brody');
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it('marks a verified research record as verified', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				response({
					ok: true,
					hits: [
						{
							kind: 'doc',
							slug: 'verified-artist',
							title: 'Verified Artist — Verified Work',
							excerpt: 'Verified Artist',
							href: '/research/doc/verified-artist',
							research_status: 'verified'
						}
					]
				})
			)
			.mockResolvedValueOnce(
				response({ doc: { body: 'Verified Artist — Verified Work\nhttps://example.com/source' } })
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await validateLabel({ title: 'Verified Work', artist: 'Verified Artist' });
		expect(result.status).toBe('verified');
		expect(result.sources[0].url).toBe('https://example.com/source');
	});

	it('marks a query with no document as unverified', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementation(() => Promise.resolve(response({ ok: true, hits: [] })))
		);
		const result = await validateLabel({ title: 'Unknown Work', artist: 'Unknown Artist' });
		expect(result.status).toBe('unverified');
		expect(result.dossier).toBeNull();
	});

	it('fails closed when the SIGNAL desk is unreachable', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockRejectedValue(new Error('connect ECONNREFUSED'))
		);
		const result = await validateLabel({ title: 'Desk Down', artist: 'Missing Desk' });
		expect(result.status).toBe('unavailable');
		expect(result.errorClass).toBe('research_unreachable');
	});


	it('does not attach an unrelated dossier to a label with no name or title match', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(
				response({
					ok: true,
					hits: [
						{
							kind: 'doc',
							slug: 'blake-brody',
							title: 'Blake Brody — Gold Hour',
							excerpt: 'Blake Brody',
							href: '/research/doc/blake-brody',
							research_status: 'needs_review'
						}
					]
				})
			)
			.mockResolvedValueOnce(
				response({ doc: { body: 'Blake Brody — Gold Hour\nhttps://example.com/blake' } })
			);
		vi.stubGlobal('fetch', fetchMock);
		const result = await validateLabel({
			title: "Don't Look Behind You",
			artist: 'Moth'
		});
		expect(result.status).toBe('unverified');
		expect(result.dossier).toBeNull();
	});

	it('creates a research topic and returns the SIGNAL door', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			response({ ok: true, topic: { id: 'topic_abc123' } })
		);
		vi.stubGlobal('fetch', fetchMock);
		const topic = await createResearchTopic({
			subject: 'New Creator',
			featuredWork: 'First Work'
		});
		expect(topic).toEqual({
			topicId: 'topic_abc123',
			href: expect.stringContaining('/research/topic_abc123')
		});
		const [url, init] = fetchMock.mock.calls[0];
		expect(String(url)).toContain('/api/monster/topics');
		expect(JSON.parse(String(init?.body))).toMatchObject({
			subject: 'New Creator',
			featured_work: 'First Work',
			link_pipeline: false
		});
	});
});
