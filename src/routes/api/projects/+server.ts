// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { platformGuardResponse, requireSentinelActor } from '$lib/auth/platform-guards';
import { RequestBodyError, readBoundedBytes } from '$lib/server/local-request-guard';
import {
	authorizeStudioProject,
	createStudioProject,
	StudioProjectAccessError
} from '$lib/server/studio-project-access';

const MAX_PROJECT_REQUEST_BYTES = 16_384;

export const GET: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		const projectId = event.url.searchParams.get('projectId')?.trim() ?? '';
		if (!tenantRef) return problem('tenant_context_required', 403, 'Tenant context is required');
		if (actor.id === 'local-sidecar-operator') {
			return json({ ok: true, projectId, role: 'owner', localOnly: true });
		}
		const db = event.platform?.env.STUDIO_DB;
		if (!db) return problem('studio_project_access_unavailable', 503, 'Projects are unavailable');
		const access = await authorizeStudioProject({
			db,
			tenantRef,
			projectId,
			actorId: actor.id
		});
		return json(
			{ ok: true, projectId, role: access.role },
			{ headers: { 'cache-control': 'no-store, max-age=0' } }
		);
	} catch (error) {
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

export const POST: RequestHandler = async (event) => {
	try {
		const actor = requireSentinelActor(event.locals.user);
		const tenantRef = event.locals.tenantRef;
		if (!tenantRef) return problem('tenant_context_required', 403, 'Tenant context is required');
		const body = await optionalJsonObject(event.request);
		if (actor.id === 'local-sidecar-operator') {
			const projectId =
				typeof body.projectId === 'string' && body.projectId
					? body.projectId
					: `project-${crypto.randomUUID()}`;
			return json({ ok: true, projectId, role: 'owner', localOnly: true });
		}
		if (Object.hasOwn(body, 'projectId')) {
			return problem(
				'studio_project_id_server_issued',
				400,
				'Cloud project IDs are issued by the server'
			);
		}
		const db = event.platform?.env.STUDIO_DB;
		if (!db) return problem('studio_project_access_unavailable', 503, 'Projects are unavailable');
		const created = await createStudioProject({ db, tenantRef, actorId: actor.id });
		return json(
			{ ok: true, projectId: created.projectId, role: created.access.role },
			{ status: 201, headers: { 'cache-control': 'no-store, max-age=0' } }
		);
	} catch (error) {
		if (error instanceof RequestBodyError)
			return problem('studio_project_invalid', 413, 'Request is too large');
		if (error instanceof SyntaxError)
			return problem('studio_project_invalid', 400, 'Request must be JSON');
		if (error instanceof StudioProjectAccessError)
			return problem(error.errorClass, error.status, error.message);
		return platformGuardResponse(error);
	}
};

async function optionalJsonObject(request: Request): Promise<Record<string, unknown>> {
	const bytes = await readBoundedBytes(request, MAX_PROJECT_REQUEST_BYTES);
	const text = new TextDecoder().decode(bytes);
	if (!text.trim()) return {};
	const value = JSON.parse(text) as unknown;
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		throw new StudioProjectAccessError('studio_project_invalid', 400, 'Request must be an object');
	}
	return value as Record<string, unknown>;
}

function problem(errorClass: string, status: number, message: string): Response {
	return json({ ok: false, error: errorClass, error_class: errorClass, message }, { status });
}
