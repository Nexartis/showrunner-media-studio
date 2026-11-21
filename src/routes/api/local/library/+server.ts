// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';
import { ZodError } from 'zod';
import { createLibraryConnector, LibraryConnectorError } from '$lib/server/library-connector';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
function guard(event: RequestEvent) {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const origin = event.request.headers.get('origin');
	if (
		event.request.headers.get('sec-fetch-site') === 'cross-site' ||
		(origin && origin !== event.url.origin)
	)
		return localApiError(
			'library_same_origin_required',
			403,
			'Library access requires same-origin local requests'
		);
}
function connector(event: RequestEvent) {
	return createLibraryConnector({ environment: { ...env, ...event.platform?.env } });
}
function failure(error: unknown) {
	if (error instanceof LibraryConnectorError)
		return localApiError(error.code, error.status, error.message);
	if (error instanceof ZodError)
		return localApiError(
			'library_metadata_invalid',
			400,
			'Library metadata or visual recipe did not match the supported contract'
		);
	return localApiError('library_operation_failed', 503, 'Local music library operation failed');
}
export const GET: RequestHandler = async (event) => {
	const refused = guard(event);
	if (refused) return refused;
	try {
		return json(
			await connector(event).list({
				query: event.url.searchParams.get('query') ?? undefined,
				trackId: event.url.searchParams.get('trackId') ?? undefined,
				versionId: event.url.searchParams.get('versionId') ?? undefined
			}),
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (error) {
		return failure(error);
	}
};
export const PUT: RequestHandler = async (event) => {
	const refused = guard(event);
	if (refused) return refused;
	try {
		const text = await event.request.text();
		if (text.length > 100000)
			return localApiError(
				'library_request_too_large',
				413,
				'Visual recipe request exceeds supported size'
			);
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			return localApiError(
				'library_recipe_request_invalid',
				400,
				'Expected a JSON visual recipe request'
			);
		}
		if (
			!body ||
			typeof body !== 'object' ||
			Object.keys(body).some((key) => !['trackId', 'expectedRevision', 'recipe'].includes(key))
		)
			return localApiError('library_recipe_request_invalid', 400, 'Unknown visual recipe fields');
		return json(await connector(event).saveRecipe(body), {
			headers: { 'Cache-Control': 'no-store' }
		});
	} catch (error) {
		return failure(error);
	}
};
