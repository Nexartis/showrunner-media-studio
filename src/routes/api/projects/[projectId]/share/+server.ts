// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { platformGuardResponse, requireSentinelActor } from '$lib/auth/platform-guards';
import {
	createStudioProjectInvite,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

export const POST: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const projectId = event.params.projectId ?? '';
		if (!tenantRef) return problem('tenant_context_required', 403, 'Tenant context is required');
		if (actor.id === 'local-sidecar-operator') {
			return json({
				ok: true,
				localOnly: true,
				url: `${event.url.origin}/?project=${encodeURIComponent(projectId)}`,
				expiresAt: null
			});
		}
		const db = event.platform?.env.STUDIO_DB;
		if (!db)
			return problem('studio_project_access_unavailable', 503, 'Project sharing is not configured');
		const invite = await createStudioProjectInvite({
			db,
			tenantRef,
			projectId,
			actorId: actor.id,
			role: 'editor'
		});
		const url = new URL('/', event.url.origin);
		url.searchParams.set('project', projectId);
		url.searchParams.set('invite', invite.token);
		return json({ ok: true, url: url.toString(), expiresAt: invite.expiresAt, role: invite.role });
	} catch (error) {
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

function problem(errorClass: string, status: number, message: string): Response {
	return json({ ok: false, error: errorClass, error_class: errorClass, message }, { status });
}
