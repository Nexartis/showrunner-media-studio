// SPDX-License-Identifier: MIT
/**
 * Server-only Showrunner selection.
 *
 * The Studio may be bound to exactly one Showrunner per environment. The
 * selection is an operator choice, never an address: v2 carries the catalog DID
 * and slug ONLY. The site (and every remote host) is re-resolved from the
 * gateway directory on every request, so a tampered cookie can select a *known*
 * Showrunner or be refused — it can never become a fetch target.
 *
 * The v1 cookie carried a `siteDid`; it is no longer read. Legacy values are
 * cleared on the next read (`clearLegacySelection`) and removed by
 * `clearSelection`.
 *
 * Lives under `$lib/server`, so SvelteKit refuses to bundle it into the client.
 */
import type { Cookies } from '@sveltejs/kit';
import { areWebvhDidsEquivalent } from '../did/ocme-did';

export const STUDIO_SHOWRUNNER_COOKIE = 'studio_showrunner_v2';

/** The retired cookie name. Read nowhere; deleted on sight. */
export const LEGACY_STUDIO_SHOWRUNNER_COOKIE = 'studio_showrunner_v1';

/** Cookie lifetime for a selection. Membership is re-probed on every read. */
export const SELECTION_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/** A selection is two short identifiers; anything larger is junk. */
export const MAX_SELECTION_COOKIE_BYTES = 2048;

export const SELECTION_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	secure: true,
	sameSite: 'lax' as const,
	maxAge: SELECTION_COOKIE_MAX_AGE
} as const;

export type ShowrunnerSelectionErrorCode = 'showrunner_selection_invalid';

export class ShowrunnerSelectionError extends Error {
	constructor(
		readonly code: ShowrunnerSelectionErrorCode,
		message: string
	) {
		super(message);
		this.name = 'ShowrunnerSelectionError';
	}
}

export interface ShowrunnerSelection {
	did: string;
	slug: string;
}

/**
 * The subset of a binding the selection can be compared against. Kept as a
 * local view so this module never imports the binding client (no cycle).
 */
export interface SelectionBindingView {
	authenticated: boolean;
	did: string;
	siteDid: string;
}

const DID_PATTERN = /^did:[a-z0-9]+:\S+$/iu;
const SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
const SELECTION_KEYS = new Set(['did', 'slug']);

function invalid(message: string): ShowrunnerSelectionError {
	return new ShowrunnerSelectionError('showrunner_selection_invalid', message);
}

/** True when a value is a DID in the catalog's shape. */
export function isShowrunnerDid(value: unknown): value is string {
	return typeof value === 'string' && DID_PATTERN.test(value.trim());
}

function assertSelection(value: unknown): ShowrunnerSelection {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw invalid('Showrunner selection must be a JSON object.');
	}
	const record = value as Record<string, unknown>;
	// Exact-key discipline: a v1 payload (or a smuggled address) refuses.
	for (const key of Object.keys(record)) {
		if (!SELECTION_KEYS.has(key)) {
			throw invalid(`Showrunner selection must not carry ${JSON.stringify(key)}.`);
		}
	}
	const did = typeof record.did === 'string' ? record.did.trim() : '';
	const slug = typeof record.slug === 'string' ? record.slug.trim() : '';

	if (!DID_PATTERN.test(did)) {
		throw invalid('Showrunner selection did must be a DID.');
	}
	if (!SLUG_PATTERN.test(slug)) {
		throw invalid('Showrunner selection slug is not a catalog slug.');
	}
	return { did, slug };
}

/**
 * Parse and validate a selection cookie. Absent/blank is `null` (no selection);
 * a present but malformed value refuses with a classified error — it is never
 * silently repaired or turned into a fetch target.
 */
export function resolveSelection(
	cookieValue: string | null | undefined
): ShowrunnerSelection | null {
	if (typeof cookieValue !== 'string' || !cookieValue.trim()) return null;
	if (cookieValue.length > MAX_SELECTION_COOKIE_BYTES) {
		throw invalid('Showrunner selection cookie is too large.');
	}
	let parsed: unknown;
	try {
		parsed = JSON.parse(cookieValue) as unknown;
	} catch {
		throw invalid('Showrunner selection cookie is not valid JSON.');
	}
	return assertSelection(parsed);
}

/** Serialize a validated selection for `cookies.set`. */
export function serializeSelection(selection: ShowrunnerSelection): string {
	const value = assertSelection(selection);
	const serialized = JSON.stringify(value);
	if (serialized.length > MAX_SELECTION_COOKIE_BYTES) {
		throw invalid('Showrunner selection is too large.');
	}
	return serialized;
}

/**
 * True when the selected Showrunner is the one the tenant binding names.
 *
 * The caller passes the directory-resolved `siteDid` so an owner-fallback
 * binding (no showrunner DID) is still provable by its site identity. A binding
 * that names a different site is a mismatch — the site is transport, and the
 * probe must answer for the site we actually chose.
 */
export function selectionMatchesBinding(
	selection: ShowrunnerSelection,
	binding: SelectionBindingView,
	siteDid?: string | null
): boolean {
	if (!binding.authenticated) return false;
	const bindingDid = binding.did.trim();
	const bindingSiteDid = binding.siteDid.trim();
	const expectedSiteDid = typeof siteDid === 'string' ? siteDid.trim() : '';
	if (bindingDid && !areWebvhDidsEquivalent(bindingDid, selection.did)) return false;
	if (expectedSiteDid) {
		if (!bindingSiteDid || !areWebvhDidsEquivalent(bindingSiteDid, expectedSiteDid)) return false;
		return Boolean(bindingDid || bindingSiteDid);
	}
	// Identity-only comparison when no directory site is known.
	return Boolean(bindingDid);
}

/** Delete the selection cookies (v2 now, v1 legacy). */
export function clearSelection(cookies: Cookies): void {
	cookies.delete(STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
	cookies.delete(LEGACY_STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
}

/** Delete the retired v1 cookie only. Called wherever a selection is read. */
export function clearLegacySelection(cookies: Cookies): void {
	cookies.delete(LEGACY_STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
}
