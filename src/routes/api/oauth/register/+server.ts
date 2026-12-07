// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// RFC 7591 Dynamic Client Registration for MCP OAuth 2.1 external agents.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	registerDynamicClient,
	type RegisterDynamicClientInput
} from '$lib/server/agent-os/oauth-store';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { requireLocalControlPlane } from '../../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const ct = (event.request.headers.get('content-type') ?? '').toLowerCase();
	if (!ct.includes('application/json')) {
		return json(
			{
				error: 'invalid_client_metadata',
				error_description: 'Content-Type must be application/json.'
			},
			{ status: 415, headers: NO_STORE }
		);
	}

	let body: RegisterDynamicClientInput;
	try {
		body = (await readBoundedJson(
			event.request,
			MAX_LOCAL_JSON_BYTES
		)) as RegisterDynamicClientInput;
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return json(
				{ error: 'invalid_client_metadata', error_description: err.message },
				{ status: err.status, headers: NO_STORE }
			);
		}
		return json(
			{ error: 'invalid_client_metadata', error_description: 'Invalid JSON request body.' },
			{ status: 400, headers: NO_STORE }
		);
	}

	if (!body || typeof body !== 'object') {
		return json(
			{ error: 'invalid_client_metadata', error_description: 'JSON object body required.' },
			{ status: 400, headers: NO_STORE }
		);
	}

	const res = registerDynamicClient(body);
	if (!res.ok) {
		return json(
			{ error: res.error, error_description: res.error_description },
			{ status: res.status, headers: NO_STORE }
		);
	}

	return json(res.client, { status: 201, headers: NO_STORE });
};
