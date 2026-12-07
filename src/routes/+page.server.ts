// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { PageServerLoad } from './$types';
import {
	clearLegacySelection,
	clearSelection,
	resolveSelection,
	ShowrunnerSelectionError,
	STUDIO_SHOWRUNNER_COOKIE
} from '$lib/server/showrunner-selection';

/**
 * The page only adds the server-owned selection to the layout briefing.
 *
 * The selection cookie is httpOnly, so the badge and the picker cannot read it
 * in the browser. A tampered cookie is cleared here (the same rule the API
 * routes apply) and never becomes a fetch target. No network call: the layout
 * already resolves the environment plane.
 *
 * v2 carries `{did, slug}` only — never a site DID or an address. The site is
 * re-resolved server-side from the gateway directory on every request.
 */
export const load: PageServerLoad = async ({ cookies }) => {
	clearLegacySelection(cookies);
	try {
		const selection = resolveSelection(cookies.get(STUDIO_SHOWRUNNER_COOKIE));
		return { selection };
	} catch (error) {
		clearSelection(cookies);
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
		return { selection: null };
	}
};
