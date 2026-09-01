import type { RequestHandler } from './$types';

import { platformGuardResponse, requireSentinelActor } from '$lib/auth/platform-guards';
import { isResponse, requireLocalControlPlane } from '../../../_control-plane';

export const GET: RequestHandler = (event) => {
	try {
		requireSentinelActor(event.locals.user);
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		if (event.params.role !== 'raw' && event.params.role !== 'delivery') {
			return new Response('Media role not found', { status: 404 });
		}
		return context.store.serveFixtureMedia(
			event.params.jobId,
			event.params.role,
			event.request.headers.get('range') ?? undefined
		);
	} catch (error) {
		return platformGuardResponse(error);
	}
};
