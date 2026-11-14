// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchLiveShowrunnerCommand } from '$lib/server/showrunner-live';
import { logger } from '$lib/server/logger';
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
		logger.warn('showrunner_command_failed', {
			reason: error instanceof Error ? error.name : 'unknown'
		});
		return json(
			{
				ok: false,
				live: false,
				source: 'preview',
				code: 'showrunner_unreachable',
				error: 'showrunner_unreachable',
				error_class: 'showrunner_unreachable',
				message: 'The live Showrunner command could not be read.',
				items: [],
				teamPreview: true,
				checkedAt: new Date().toISOString()
			},
			{ status: 502 }
		);
	}
};
