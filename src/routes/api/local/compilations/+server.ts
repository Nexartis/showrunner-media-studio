// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { env } from '$env/dynamic/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import { MAX_LOCAL_JSON_BYTES, RequestBodyError, readBoundedJson } from '$lib/server/local-request-guard';
import {
	createCompilationDraftService,
	CompilationDraftError
} from '$lib/server/compilation-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const projectId = event.url.searchParams.get('projectId');
	if (projectId !== null && !SAFE_SEGMENT_PATTERN.test(projectId))
		return localApiError('compilation_draft_request_invalid', 400, 'Project ID is invalid');
	try {
		const service = createCompilationDraftService(context.store, context.tenantRef, []);
		return json({ ok: true, ...(projectId ? service.get(projectId) : { drafts: service.list() }) });
	} catch (error) {
		return failure(error);
	}
};
export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: Record<string, unknown>;
	try {
		body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as Record<string, unknown>;
	} catch (error) {
		if (error instanceof RequestBodyError)
			return localApiError(error.errorClass, error.status, error.message);
		return localApiError(
			'compilation_draft_request_invalid',
			400,
			'The draft request is not valid JSON'
		);
	}
	try {
		const expectedRevision = body.expectedRevision;
		if (
			typeof body.projectId !== 'string' ||
			!SAFE_SEGMENT_PATTERN.test(body.projectId) ||
			!Number.isSafeInteger(expectedRevision) ||
			(expectedRevision as number) < 0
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
		return json({
			ok: true,
			...service.save({
				projectId: body.projectId,
				expectedRevision: expectedRevision as number,
				draft: body.draft
			})
		});
	} catch (error) {
		return failure(error);
	}
};
function failure(error: unknown) {
	// Only a real draft refusal carries a caller-facing status. Anything else is
	// an internal failure, not a 400 the operator could resolve.
	if (error instanceof CompilationDraftError)
		return localApiError(error.code, error.status, error.message);
	return localApiError('compilation_draft_failed', 500, 'The draft operation failed.');
}
