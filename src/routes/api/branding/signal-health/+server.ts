// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	probeSignalHealth,
	ResearchValidationError,
	saveExaApiKey,
	saveSignalDeskUrl
} from '$lib/server/research-validation';
import { isResponse, localApiError, requireLocalControlPlane } from '../../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const health = await probeSignalHealth();
	return json({ ok: true, ...health }, { headers: NO_STORE });
};

export const PUT: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}
	try {
		if (typeof body.url === 'string' && body.url.trim()) {
			saveSignalDeskUrl(body.url.trim());
		}
		if (typeof body.exaApiKey === 'string') {
			saveExaApiKey(body.exaApiKey);
		}
		const health = await probeSignalHealth();
		return json({ ok: true, ...health }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof ResearchValidationError) {
			return localApiError(error.code, error.status, error.message);
		}
		return localApiError('signal_config_failed', 400, 'Could not save SIGNAL Research Desk settings.');
	}
};
