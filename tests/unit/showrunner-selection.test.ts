// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	MAX_SELECTION_COOKIE_BYTES,
	SELECTION_COOKIE_OPTIONS,
	ShowrunnerSelectionError,
	STUDIO_SHOWRUNNER_COOKIE,
	clearSelection,
	resolveSelection,
	selectionMatchesBinding,
	serializeSelection,
	type ShowrunnerSelection
} from '../../src/lib/server/showrunner-selection';

const selection: ShowrunnerSelection = {
	did: 'did:webvh:showrunner:gold-hour',
	slug: 'gold-hour',
	siteDid: 'did:webvh:site:gold-hour'
};

function expectInvalid(fn: () => unknown): void {
	let thrown: unknown;
	try {
		fn();
	} catch (error) {
		thrown = error;
	}
	expect(thrown).toBeInstanceOf(ShowrunnerSelectionError);
	expect((thrown as ShowrunnerSelectionError).code).toBe('showrunner_selection_invalid');
}

describe('Showrunner selection cookie', () => {
	it('round-trips a strict selection', () => {
		const serialized = serializeSelection(selection);
		expect(resolveSelection(serialized)).toEqual(selection);
	});

	it('treats a missing or blank cookie as no selection', () => {
		expect(resolveSelection(null)).toBeNull();
		expect(resolveSelection(undefined)).toBeNull();
		expect(resolveSelection('')).toBeNull();
		expect(resolveSelection('   ')).toBeNull();
	});

	it('refuses malformed JSON', () => {
		expectInvalid(() => resolveSelection('{not json'));
	});

	it('refuses missing or invalid identifiers', () => {
		expectInvalid(() =>
			resolveSelection(JSON.stringify({ did: selection.did, slug: selection.slug }))
		);
		expectInvalid(() =>
			resolveSelection(JSON.stringify({ ...selection, did: 'https://evil.example' }))
		);
		expectInvalid(() =>
			resolveSelection(JSON.stringify({ ...selection, slug: 'https://evil.example' }))
		);
		expectInvalid(() => resolveSelection(JSON.stringify({ ...selection, siteDid: 'not-a-did' })));
		expectInvalid(() => resolveSelection(JSON.stringify({ ...selection, did: 42 })));
	});

	it('refuses a client-supplied URL smuggled into the slug field', () => {
		expectInvalid(() =>
			resolveSelection(
				JSON.stringify({
					did: selection.did,
					slug: 'https://attacker.example',
					siteDid: selection.siteDid
				})
			)
		);
	});

	it('refuses an oversized cookie', () => {
		const oversized = 'x'.repeat(MAX_SELECTION_COOKIE_BYTES + 1);
		expectInvalid(() => resolveSelection(oversized));
	});

	it('exports server-only cookie metadata', () => {
		expect(STUDIO_SHOWRUNNER_COOKIE).toBe('studio_showrunner_v1');
		expect(SELECTION_COOKIE_OPTIONS.httpOnly).toBe(true);
		expect(SELECTION_COOKIE_OPTIONS.secure).toBe(true);
		expect(SELECTION_COOKIE_OPTIONS.sameSite).toBe('lax');
	});

	it('clears the selection cookie by name and path', () => {
		const calls: Array<{ name: string; options?: { path?: string } }> = [];
		const cookies = {
			delete(name: string, options?: { path?: string }) {
				calls.push({ name, options });
			}
		} as never;
		clearSelection(cookies);
		expect(calls).toEqual([{ name: STUDIO_SHOWRUNNER_COOKIE, options: { path: '/' } }]);
	});
});

describe('selectionMatchesBinding', () => {
	const binding = {
		authenticated: true,
		did: selection.did,
		siteDid: selection.siteDid
	};

	it('matches the same DID and site DID', () => {
		expect(selectionMatchesBinding(selection, binding)).toBe(true);
	});

	it('refuses a different Showrunner DID', () => {
		expect(
			selectionMatchesBinding(selection, { ...binding, did: 'did:webvh:showrunner:other' })
		).toBe(false);
	});

	it('refuses a different site DID', () => {
		expect(
			selectionMatchesBinding(selection, { ...binding, siteDid: 'did:webvh:site:other' })
		).toBe(false);
	});

	it('refuses an unauthenticated binding', () => {
		expect(selectionMatchesBinding(selection, { ...binding, authenticated: false })).toBe(false);
	});

	it('falls back to the site DID for an owner-fallback binding without a DID', () => {
		expect(selectionMatchesBinding(selection, { ...binding, did: '' })).toBe(true);
		expect(
			selectionMatchesBinding(selection, {
				...binding,
				did: '',
				siteDid: 'did:webvh:site:other'
			})
		).toBe(false);
	});
});
