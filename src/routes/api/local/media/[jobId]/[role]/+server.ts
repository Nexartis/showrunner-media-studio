// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import {
	PlatformGuardError,
	platformGuardResponse,
	requireSentinelActor
} from '$lib/auth/platform-guards';
import { refusalBody } from '$lib/server/api-response';
import { isResponse, requireLocalControlPlane } from '../../../_control-plane';

export const GET: RequestHandler = (event) => {
	try {
		requireSentinelActor(event.locals.user);
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		if (event.params.role !== 'raw' && event.params.role !== 'delivery') {
			return Response.json(refusalBody('media_role_not_found', 'The media role does not exist.'), {
				status: 404,
				headers: { 'cache-control': 'no-store' }
			});
		}
		return context.store.serveFixtureMedia(
			event.params.jobId,
			event.params.role,
			event.request.headers.get('range') ?? undefined
		);
	} catch (error) {
		if (error instanceof PlatformGuardError) return platformGuardResponse(error);
		return Response.json(
			refusalBody('media_serve_failed', 'The media artifact could not be served.'),
			{ status: 500, headers: { 'cache-control': 'no-store' } }
		);
	}
};
