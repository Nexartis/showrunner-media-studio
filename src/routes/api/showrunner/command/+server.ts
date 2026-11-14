// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { fetchLiveShowrunnerCommand } from '$lib/server/showrunner-live';

export const GET: RequestHandler = async () => {
	try {
		const result = await fetchLiveShowrunnerCommand();
		return json({ ok: true, ...result });
	} catch (error) {
		return json(
			{
				ok: false,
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
