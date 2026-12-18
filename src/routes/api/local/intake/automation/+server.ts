// SPDX-License-Identifier: MIT
import { dirname, resolve } from 'node:path';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { localApiError, requireLocalOperator } from '../../_control-plane';
import { readDirectorIntake, updateDirectorIntake } from '$lib/server/director-intake';

const headers = { 'cache-control': 'no-store' };
const handler: RequestHandler = async (event) => {
	const allowed = requireLocalOperator(event);
	if (allowed instanceof Response) return allowed;
	const db = process.env.MEDIA_STUDIO_DB_PATH;
	if (!db || process.env.MEDIA_STUDIO_DESKTOP_RUNTIME !== '1')
		return localApiError('desktop_required', 503, 'Open the desktop app to manage intake.');
	const root = dirname(resolve(db));
	if (event.request.method === 'POST') {
		if (
			event.request.headers.get('origin') !== event.url.origin ||
			event.request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
				'application/json'
		)
			return localApiError('invalid_request', 403, 'Save from this Studio window.');
		try {
			return json(updateDirectorIntake(root, await event.request.json()), { headers });
		} catch {
			return localApiError(
				'intake_policy',
				400,
				'Could not save the intake settings. Reload to check the connection.'
			);
		}
	}
	try {
		return json(readDirectorIntake(root), { headers });
	} catch {
		return localApiError('intake_read', 503, 'Intake settings are unavailable.');
	}
};
export const GET = handler;
export const POST = handler;
