// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openBrandingReviewStore } from '../../src/lib/server/branding-reviews';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function base() {
	return {
		sourceSha256: 'a'.repeat(64),
		sourcePath: '/media/incoming.mp4',
		title: 'Gold Hour',
		artist: 'Blake Brody',
		handle: 'X: @blakebrody',
		platform: 'X',
		template: 'aimvs-music-video-v1',
		decision: 'pending' as const,
		note: '',
		reviewerName: 'Curator',
		researchStatus: 'pending' as const,
		research: { status: 'pending' }
	};
}

describe('branding review store', () => {
	it('persists a proposed label and lists it', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		const saved = store.upsert(base());
		expect(saved).toMatchObject({
			sourceSha256: base().sourceSha256,
			title: 'Gold Hour',
			artist: 'Blake Brody',
			handle: 'X: @blakebrody',
			decision: 'pending',
			researchStatus: 'pending'
		});
		expect(store.list()).toHaveLength(1);
		expect(store.get(base().sourceSha256)?.updatedAt).toBe(saved.updatedAt);
		store.close();
	});

	it('refuses approval until SIGNAL validation exists', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		expect(() => store.upsert({ ...base(), decision: 'approved' })).toThrow(
			'Validate the label with SIGNAL'
		);
		store.close();
	});

	it('allows approval after a needs_review validation and preserves evidence', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		const saved = store.upsert({
			...base(),
			decision: 'approved',
			researchStatus: 'needs_review',
			research: {
				status: 'needs_review',
				dossier: { slug: 'blake-brody', href: 'http://127.0.0.1:5175/research/doc/blake-brody' },
				sources: [{ label: 'DistroKid', url: 'https://distrokid.com/example' }]
			}
		});
		expect(saved.decision).toBe('approved');
		expect(saved.researchStatus).toBe('needs_review');
		expect(saved.research).toMatchObject({ dossier: { slug: 'blake-brody' } });
		store.close();
	});

	it('refuses an invalid handle and an invalid source key', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-review-'));
		roots.push(root);
		const store = openBrandingReviewStore(join(root, 'branding.db'));
		expect(() => store.upsert({ ...base(), handle: '@bad' })).toThrow('X: @handle');
		expect(() => store.upsert({ ...base(), sourceSha256: 'short' })).toThrow('64 hex');
		store.close();
	});
});
