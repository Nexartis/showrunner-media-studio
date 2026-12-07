// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	MAX_LOCAL_JSON_BYTES,
	readBoundedJson,
	RequestBodyError
} from '$lib/server/local-request-guard';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	try {
		const runtime = { ...env, ...event.platform?.env };
		const service = createDjMixDraftService(
			context.store,
			context.tenantRef,
			resolveMediaRoots(runtime).roots
		);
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
		const body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as Record<
			string,
			unknown
		> | null;
		if (
			!body ||
			typeof body !== 'object' ||
			Array.isArray(body) ||
			typeof body.projectId !== 'string' ||
			typeof body.expectedRevision !== 'number' ||
			!Number.isSafeInteger(body.expectedRevision) ||
			body.expectedRevision < 0
		)
			return localApiError(
				'dj_mix_draft_request_invalid',
				400,
				'Project and expected revision are required'
			);
		const runtime = { ...env, ...event.platform?.env };
		const service = createDjMixDraftService(
			context.store,
			context.tenantRef,
			resolveMediaRoots(runtime).roots
		);
		return json({
			ok: true,
			...service.save({
				projectId: body.projectId,
				expectedRevision: body.expectedRevision,
				draft: body.draft
			})
		});
	} catch (error) {
		return failure(error);
	}
};

function failure(error: unknown) {
	if (error instanceof RequestBodyError)
		return localApiError(error.errorClass, error.status, error.message);
	if (error instanceof DjMixDraftError)
		return localApiError(error.code, error.status, error.message);
	return localApiError(
		'dj_mix_draft_failed',
		400,
		error instanceof Error ? error.message : 'DJ mix draft operation failed'
	);
}
