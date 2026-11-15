// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	LEGACY_STUDIO_SHOWRUNNER_COOKIE,
	MAX_SELECTION_COOKIE_BYTES,
	SELECTION_COOKIE_OPTIONS,
	ShowrunnerSelectionError,
	STUDIO_SHOWRUNNER_COOKIE,
	clearLegacySelection,
	clearSelection,
	isShowrunnerDid,
	resolveSelection,
	selectionMatchesBinding,
	serializeSelection,
	type ShowrunnerSelection
} from '../../src/lib/server/showrunner-selection';

const selection: ShowrunnerSelection = {
	did: 'did:webvh:showrunner:gold-hour',
	slug: 'gold-hour'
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

describe('Showrunner selection cookie (v2)', () => {
	it('round-trips the did + slug payload only', () => {
		const serialized = serializeSelection(selection);
		expect(JSON.parse(serialized)).toEqual({ did: selection.did, slug: selection.slug });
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
		expectInvalid(() => resolveSelection(JSON.stringify({ did: selection.did })));
		expectInvalid(() => resolveSelection(JSON.stringify({ did: selection.did, slug: '' })));
		expectInvalid(() =>
			resolveSelection(JSON.stringify({ ...selection, did: 'https://evil.example' }))
		);
		expectInvalid(() =>
			resolveSelection(JSON.stringify({ ...selection, slug: 'https://evil.example' }))
		);
		expectInvalid(() => resolveSelection(JSON.stringify({ ...selection, did: 42 })));
	});

	it.each(['siteDid', 'siteOrigin', 'origin', 'url'])(
		'refuses a payload carrying %s (v1 / address smuggle)',
		(key) => {
			expectInvalid(() =>
				resolveSelection(
					JSON.stringify({ ...selection, [key]: 'did:webvh:site:gold-hour' })
				)
			);
			expectInvalid(() =>
				serializeSelection({ ...selection, [key]: 'https://attacker.example' } as never)
			);
		}
	);

	it('refuses any unknown key (exact-key discipline)', () => {
		expectInvalid(() => resolveSelection(JSON.stringify({ ...selection, extra: true })));
	});

	it('refuses an oversized cookie', () => {
		const oversized = 'x'.repeat(MAX_SELECTION_COOKIE_BYTES + 1);
		expectInvalid(() => resolveSelection(oversized));
	});

	it('names the v2 cookie and the retired v1 cookie', () => {
		expect(STUDIO_SHOWRUNNER_COOKIE).toBe('studio_showrunner_v2');
		expect(LEGACY_STUDIO_SHOWRUNNER_COOKIE).toBe('studio_showrunner_v1');
		expect(SELECTION_COOKIE_OPTIONS.httpOnly).toBe(true);
		expect(SELECTION_COOKIE_OPTIONS.secure).toBe(true);
		expect(SELECTION_COOKIE_OPTIONS.sameSite).toBe('lax');
	});

	it('clears v2 and the legacy v1 cookie by name and path', () => {
		const calls: Array<{ name: string; options?: { path?: string } }> = [];
		const cookies = {
			delete(name: string, options?: { path?: string }) {
				calls.push({ name, options });
			}
		} as never;
		clearSelection(cookies);
		expect(calls).toEqual([
			{ name: STUDIO_SHOWRUNNER_COOKIE, options: { path: '/' } },
			{ name: LEGACY_STUDIO_SHOWRUNNER_COOKIE, options: { path: '/' } }
		]);
	});

	it('clears only the legacy cookie on a read', () => {
		const calls: Array<{ name: string; options?: { path?: string } }> = [];
		const cookies = {
			delete(name: string, options?: { path?: string }) {
				calls.push({ name, options });
			}
		} as never;
		clearLegacySelection(cookies);
		expect(calls).toEqual([{ name: LEGACY_STUDIO_SHOWRUNNER_COOKIE, options: { path: '/' } }]);
	});
});

describe('isShowrunnerDid', () => {
	it('accepts a DID and refuses an address', () => {
		expect(isShowrunnerDid(selection.did)).toBe(true);
		expect(isShowrunnerDid(' did:webvh:showrunner:gold-hour ')).toBe(true);
		expect(isShowrunnerDid('https://attacker.example')).toBe(false);
		expect(isShowrunnerDid('')).toBe(false);
	});
});

describe('selectionMatchesBinding', () => {
	const siteDid = 'did:webvh:site:gold-hour';
	const binding = {
		authenticated: true,
		did: selection.did,
		siteDid
	};

	it('matches the same DID and the directory-resolved site', () => {
		expect(selectionMatchesBinding(selection, binding, siteDid)).toBe(true);
	});

	it('refuses a different Showrunner DID', () => {
		expect(
			selectionMatchesBinding(selection, { ...binding, did: 'did:webvh:showrunner:other' }, siteDid)
		).toBe(false);
	});

	it('refuses a binding that answered for another site', () => {
		expect(
			selectionMatchesBinding(selection, { ...binding, siteDid: 'did:webvh:site:other' }, siteDid)
		).toBe(false);
	});

	it('refuses an unauthenticated binding', () => {
		expect(selectionMatchesBinding(selection, { ...binding, authenticated: false }, siteDid)).toBe(
			false
		);
	});

	it('proves an owner-fallback binding (no DID) by its site', () => {
		expect(selectionMatchesBinding(selection, { ...binding, did: '' }, siteDid)).toBe(true);
		expect(
			selectionMatchesBinding(selection, { ...binding, did: '', siteDid: 'did:webvh:site:other' }, siteDid)
		).toBe(false);
	});

	it('falls back to identity-only comparison when no site is known', () => {
		expect(selectionMatchesBinding(selection, binding)).toBe(true);
		expect(selectionMatchesBinding(selection, { ...binding, did: '' })).toBe(false);
	});
});
