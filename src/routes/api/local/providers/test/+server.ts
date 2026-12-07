// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';
import { join } from 'node:path';
import {
	createProviderSettingsService,
	ProviderSettingsError
} from '$lib/server/provider-settings';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';
function guard(event: RequestEvent): Response | undefined {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	if (!event.locals.user?.roles.includes('owner'))
		return localApiError('provider_admin_required', 403, 'Local owner is required');
	const origin = event.request.headers.get('origin');
	if (
		event.request.headers.get('sec-fetch-site') === 'cross-site' ||
		(origin && origin !== event.url.origin)
	)
		return localApiError(
			'provider_same_origin_required',
			403,
			'Provider settings require same-origin access'
		);
}
function service(event: RequestEvent) {
	return createProviderSettingsService({
		root: join(process.cwd(), '.media-studio', 'provider-settings'),
		environment: { ...process.env, ...env, ...event.platform?.env }
	});
}
function failure(error: unknown) {
	if (error instanceof ProviderSettingsError)
		return localApiError(error.code, error.status, error.message);
	return localApiError('provider_settings_failed', 503, 'Provider settings operation failed');
}

export const POST: RequestHandler = async (event) => {
	const refused = guard(event);
	if (refused) return refused;
	try {
		const text = await event.request.text();
		if (text.length > 1024)
			return localApiError(
				'provider_settings_request_invalid',
				400,
				'Invalid provider test request'
			);
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			return localApiError(
				'provider_settings_request_invalid',
				400,
				'Expected a JSON provider request'
			);
		}
		return json(await service(event).test(body?.providerId), {
			headers: { 'Cache-Control': 'no-store' }
		});
	} catch (error) {
		return failure(error);
	}
};
