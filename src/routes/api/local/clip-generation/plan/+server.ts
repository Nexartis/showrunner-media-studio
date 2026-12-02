// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { planClipGenerationBatch, type Intent, type ShotSpec } from '$lib/server/clip-generation';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: { shots?: ShotSpec[]; onlyLive?: boolean; defaultIntent?: Intent };
	try {
		body = (await event.request.json()) as {
			shots?: ShotSpec[];
			onlyLive?: boolean;
			defaultIntent?: Intent;
		};
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}
	const result = planClipGenerationBatch(body);
	if (!result.ok) {
		return localApiError(result.class, 400, result.message);
	}
	return json(result, { headers: { 'Cache-Control': 'no-store' } });
};
