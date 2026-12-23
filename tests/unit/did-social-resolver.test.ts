// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	buildCreatorDidDocumentUrl,
	clearDidSocialCache,
	extractSocialHandlesFromDidDocument,
	resolveCreatorSocialsFromDid
} from '$lib/server/did-social-resolver';

afterEach(() => {
	clearDidSocialCache();
});

describe('OCME creator DID social media resolver', () => {
	it('builds canonical did.json URLs for trusted OCME creator DIDs and rejects untrusted/non-creator DIDs', () => {
		expect(
			buildCreatorDidDocumentUrl(
				'did:webvh:QmYTAkEGTs8PYGeV1pr5corDgBfoaeSBNtay5x97c6GPmV:did.ocmeregistry.com:creator:0000000028fe1e5d'
			)
		).toBe('https://did.ocmeregistry.com/creator/0000000028fe1e5d/did.json');

		expect(
			buildCreatorDidDocumentUrl(
				'did:webvh:prod.ocmeregistry.com:creator:00000000448767b2'
			)
		).toBe('https://did.ocmeregistry.com/creator/00000000448767b2/did.json');

		// Content DIDs and untrusted domains must never be fetched
		expect(
			buildCreatorDidDocumentUrl(
				'did:webvh:QmX4uc92xA3QBsv8xEPJCMsWRYJtYU9wxPJ85zRQfCYy3S:did.ocmeregistry.com:content:upload-123'
			)
		).toBeNull();
		expect(
			buildCreatorDidDocumentUrl('did:webvh:QmTest:evil.example.com:creator:12345')
		).toBeNull();
	});

	it('extracts and ranks social handles strictly from creatorData.socialMedia', () => {
		const doc = {
			id: 'did:webvh:QmWCYZxf2szdtVfuEJ6judaxzwrz9izFgi2pJgE2GbvSNH:did.ocmeregistry.com:creator:0000000009f1b5b5',
			creatorData: {
				name: 'Afro Futcha',
				socialMedia: {
					instagram: 'afrofutcha',
					spotify: 'not-a-broadcast-handle',
					tiktok: 'afrofutcha',
					x: 'misslaidlaw',
					youtube: 'afrofutcha'
				},
				website: 'https://www.afrofutcha.com/'
			}
		};
		const parsed = extractSocialHandlesFromDidDocument(doc);
		expect(parsed.creatorName).toBe('Afro Futcha');
		expect(parsed.primaryHandle).toBe('X: @misslaidlaw');
		expect(parsed.primaryPlatform).toBe('X');
		expect(parsed.allHandles.map((h) => h.handle)).toEqual([
			'X: @misslaidlaw',
			'YT: @afrofutcha',
			'IG: @afrofutcha',
			'TikTok: @afrofutcha'
		]);
	});

	it('resolves populated DIDs and returns resolved_empty when socialMedia is blank', async () => {
		const fetchFn = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('00000000448767b2')) {
				return new Response(
					JSON.stringify({
						creatorData: {
							name: 'Flat-Hat Productions.',
							socialMedia: { instagram: '', spotify: '', tiktok: '', x: 'wormscorner1221', youtube: '' }
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/did+json' } }
				);
			}
			return new Response(
				JSON.stringify({
					creatorData: {
						name: 'Arkborne Music',
						socialMedia: {}
					}
				}),
				{ status: 200, headers: { 'content-type': 'application/did+json' } }
			);
		}) as unknown as typeof fetch;

		const populated = await resolveCreatorSocialsFromDid(
			'did:webvh:QmWNzWm7TQiMxyTYcS8Btog2uzTdiwNKE5uNUR7trL8sFV:did.ocmeregistry.com:creator:00000000448767b2',
			{ fetchFn }
		);
		expect(populated.status).toBe('resolved_with_handles');
		expect(populated.primaryHandle).toBe('X: @wormscorner1221');
		expect(populated.primaryPlatform).toBe('X');

		const empty = await resolveCreatorSocialsFromDid(
			'did:webvh:QmUyPepLnvB53YWa6EWmr3DutqvkFCjTnfhwyDoVeatcid:did.ocmeregistry.com:creator:000000006f18ba8b',
			{ fetchFn }
		);
		expect(empty.status).toBe('resolved_empty');
		expect(empty.primaryHandle).toBe('');
		expect(empty.allHandles).toEqual([]);
	});
});
