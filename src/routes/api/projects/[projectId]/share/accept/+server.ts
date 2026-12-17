// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { platformGuardResponse, requireSentinelActor } from '$lib/auth/platform-guards';
import {
	acceptStudioProjectInvite,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

export const POST: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const projectId = event.params.projectId ?? '';
		if (!tenantRef) return problem('tenant_context_required', 403, 'Tenant context is required');
		if (actor.id === 'local-sidecar-operator') {
			return json({ ok: true, role: 'owner', localOnly: true });
		}
		const db = event.platform?.env.STUDIO_DB;
		if (!db)
			return problem('studio_project_access_unavailable', 503, 'Project sharing is not configured');
		const body = (await event.request.json().catch(() => ({}))) as { token?: unknown };
		const membership = await acceptStudioProjectInvite({
			db,
			tenantRef,
			projectId,
			actorId: actor.id,
			token: typeof body.token === 'string' ? body.token : ''
		});
		return json({ ok: true, role: membership.role });
	} catch (error) {
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

function problem(errorClass: string, status: number, message: string): Response {
	return json({ ok: false, error: errorClass, error_class: errorClass, message }, { status });
}
