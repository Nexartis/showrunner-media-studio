// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { platformGuardResponse, requireSentinelActor } from '$lib/auth/platform-guards';
import {
	createLinkedStudioProject,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

export const POST: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		if (!tenantRef) return problem('tenant_context_required', 403, 'Tenant context is required');
		const body = (await event.request.json()) as {
			projectId?: unknown;
			episodeId?: unknown;
			clipNumber?: unknown;
		};
		if (actor.id === 'local-sidecar-operator') {
			const projectId =
				typeof body.projectId === 'string' && body.projectId
					? body.projectId
					: `clip-${crypto.randomUUID()}`;
			return json({ ok: true, projectId, localOnly: true });
		}
		if (Object.hasOwn(body, 'projectId')) {
			return problem(
				'studio_project_id_server_issued',
				400,
				'Cloud project IDs are issued by the server'
			);
		}
		const db = event.platform?.env.STUDIO_DB;
		if (!db) return problem('studio_project_access_unavailable', 503, 'Sharing is unavailable');
		const projectId = await createLinkedStudioProject({
			db,
			tenantRef,
			sourceProjectId: event.params.projectId ?? '',
			episodeId: String(body.episodeId ?? ''),
			clipNumber: Number(body.clipNumber),
			actorId: actor.id
		});
		return json({ ok: true, projectId }, { status: 201 });
	} catch (error) {
		if (error instanceof SyntaxError)
			return problem('studio_project_link_invalid', 400, 'Request must be JSON');
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

function problem(errorClass: string, status: number, message: string): Response {
	return json({ ok: false, error: errorClass, error_class: errorClass, message }, { status });
}
