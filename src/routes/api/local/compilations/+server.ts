// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { env } from '$env/dynamic/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import {
	createCompilationDraftService,
	CompilationDraftError
} from '$lib/server/compilation-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const service = createCompilationDraftService(context.store, context.tenantRef, []);
		const projectId = event.url.searchParams.get('projectId');
		return json({ ok: true, ...(projectId ? service.get(projectId) : { drafts: service.list() }) });
	} catch (error) {
		return failure(error);
	}
};
export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const body = await event.request.json();
		if (
			typeof body.projectId !== 'string' ||
			!Number.isSafeInteger(body.expectedRevision) ||
			body.expectedRevision < 0
		)
			return localApiError(
				'compilation_draft_request_invalid',
				400,
				'Project and expected revision are required'
			);
		const runtime = { ...env, ...event.platform?.env };
		const service = createCompilationDraftService(
			context.store,
			context.tenantRef,
			resolveMediaRoots(runtime).roots
		);
		return json({ ok: true, ...service.save(body) });
	} catch (error) {
		return failure(error);
	}
};
function failure(error: unknown) {
	if (error instanceof CompilationDraftError)
		return localApiError(error.code, error.status, error.message);
	return localApiError(
		'compilation_draft_failed',
		400,
		error instanceof Error ? error.message : 'Draft operation failed'
	);
}
