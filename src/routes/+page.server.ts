// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { PageServerLoad } from './$types';
import {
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
 */
export const load: PageServerLoad = async ({ cookies }) => {
	try {
		return { selection: resolveSelection(cookies.get(STUDIO_SHOWRUNNER_COOKIE)) };
	} catch (error) {
		cookies.delete(STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
		return { selection: null };
	}
};
