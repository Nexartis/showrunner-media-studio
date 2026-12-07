// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';
import { join } from 'node:path';
import {
	createProviderSettingsService,
	ProviderSettingsError
} from '$lib/server/provider-settings';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';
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

export const GET: RequestHandler = async (event) => {
	const refused = guard(event);
	if (refused) return refused;
	try {
		return json(await service(event).view(), {
			headers: { 'Cache-Control': 'no-store' }
		});
	} catch (error) {
		return failure(error);
	}
};
export const PUT: RequestHandler = async (event) => {
	const refused = guard(event);
	if (refused) return refused;
	try {
		if (Number(event.request.headers.get('content-length')) > 8192)
			return localApiError(
				'provider_settings_request_too_large',
				413,
				'Provider settings request is too large'
			);
		const text = await event.request.text();
		if (text.length > 8192)
			return localApiError(
				'provider_settings_request_too_large',
				413,
				'Provider settings request is too large'
			);
		let body;
		try {
			body = JSON.parse(text);
		} catch {
			return localApiError(
				'provider_settings_request_invalid',
				400,
				'Expected a JSON settings request'
			);
		}
		if (!body || typeof body !== 'object' || Array.isArray(body))
			return localApiError(
				'provider_settings_request_invalid',
				400,
				'Expected a JSON settings request'
			);
		const allowed = [
			'expectedRevision',
			'providerId',
			'credential',
			'clearCredential',
			'defaultModelId',
			'enabled'
		];
		if (Object.keys(body).some((key) => !allowed.includes(key)))
			return localApiError('provider_settings_request_invalid', 400, 'Unknown settings field');
		return json(await service(event).update(body), {
			headers: { 'Cache-Control': 'no-store' }
		});
	} catch (error) {
		return failure(error);
	}
};
