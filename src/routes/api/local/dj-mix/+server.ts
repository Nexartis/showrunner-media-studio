// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestHandler } from '@sveltejs/kit';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';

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
		const body = await event.request.json();
		if (
			!body ||
			typeof body !== 'object' ||
			typeof body.projectId !== 'string' ||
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
		return json({ ok: true, ...service.save(body) });
	} catch (error) {
		return failure(error);
	}
};

function failure(error: unknown) {
	if (error instanceof DjMixDraftError)
		return localApiError(error.code, error.status, error.message);
	return localApiError(
		'dj_mix_draft_failed',
		400,
		error instanceof Error ? error.message : 'DJ mix draft operation failed'
	);
}
