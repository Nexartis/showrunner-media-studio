// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchLiveShowrunnerCommand } from '$lib/server/showrunner-live';
import { requireLocalControlPlane } from '../../local/_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		const result = await fetchLiveShowrunnerCommand();
		// A preview fallback is not a successful live read. `ok` is the honest
		// success flag; `live` lets the shell show the connected state without
		// depending on a code string.
		return json({ ok: result.source === 'live', live: result.source === 'live', ...result });
	} catch (error) {
		return json(
			{
				ok: false,
				live: false,
				source: 'preview',
				code: 'showrunner_unreachable',
				message: error instanceof Error ? error.message : 'Showrunner request failed.',
				items: [],
				teamPreview: true,
				checkedAt: new Date().toISOString()
			},
			{ status: 502 }
		);
	}
};
