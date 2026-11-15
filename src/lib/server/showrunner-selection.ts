// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Server-only Showrunner selection.
 *
 * The Studio may be bound to exactly one Showrunner per environment. The
 * selection is an operator choice, never an address: it carries the catalog DID,
 * slug and site DID only. Every remote host is resolved from deployment
 * configuration (`showrunner-binding.ts` / `studio-env.ts`), so a tampered
 * cookie can select a *known* Showrunner or be refused — it can never become a
 * fetch target.
 *
 * Lives under `$lib/server`, so SvelteKit refuses to bundle it into the client.
 */
import type { Cookies } from '@sveltejs/kit';

export const STUDIO_SHOWRUNNER_COOKIE = 'studio_showrunner_v1';

/** Cookie lifetime for a selection. Membership is re-probed on every read. */
export const SELECTION_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

/** A selection is three short identifiers; anything larger is junk. */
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
	siteDid: string;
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

function invalid(message: string): ShowrunnerSelectionError {
	return new ShowrunnerSelectionError('showrunner_selection_invalid', message);
}

function assertSelection(value: unknown): ShowrunnerSelection {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw invalid('Showrunner selection must be a JSON object.');
	}
	const record = value as Record<string, unknown>;
	const did = typeof record.did === 'string' ? record.did.trim() : '';
	const slug = typeof record.slug === 'string' ? record.slug.trim() : '';
	const siteDid = typeof record.siteDid === 'string' ? record.siteDid.trim() : '';

	if (!DID_PATTERN.test(did)) {
		throw invalid('Showrunner selection did must be a DID.');
	}
	if (!SLUG_PATTERN.test(slug)) {
		throw invalid('Showrunner selection slug is not a catalog slug.');
	}
	if (!DID_PATTERN.test(siteDid)) {
		throw invalid('Showrunner selection siteDid must be a DID.');
	}
	return { did, slug, siteDid };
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
 * This compares identity only. Membership (`membershipStatus === 'none'`) is a
 * separate refusal: a selection can match a Showrunner the caller is not a
 * member of, and the caller must still be told precisely that.
 */
export function selectionMatchesBinding(
	selection: ShowrunnerSelection,
	binding: SelectionBindingView
): boolean {
	if (!binding.authenticated) return false;
	const bindingDid = binding.did.trim();
	const bindingSiteDid = binding.siteDid.trim();
	// A normal binding names both DIDs. An owner-fallback binding may omit the
	// showrunner DID; in that case the site DID is the remaining identity proof.
	if (bindingDid && bindingDid !== selection.did) return false;
	if (!bindingDid && bindingSiteDid && bindingSiteDid !== selection.siteDid) return false;
	if (bindingDid && bindingSiteDid && bindingSiteDid !== selection.siteDid) return false;
	return Boolean(bindingDid || bindingSiteDid);
}

/** Delete the selection cookie (used by the environment switcher). */
export function clearSelection(cookies: Cookies): void {
	cookies.delete(STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
}
