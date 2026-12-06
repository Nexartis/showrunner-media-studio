// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// OAuth 2.1 Token Endpoint (supports application/x-www-form-urlencoded & JSON).
// Enforces PKCE S256 on authorization_code grants and single-use refresh token rotation.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	exchangeAuthorizationCode,
	exchangeRefreshToken
} from '$lib/server/agent-os/oauth-store';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedBytes
} from '$lib/server/local-request-guard';
import { requireLocalControlPlane } from '../../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store', pragma: 'no-cache' } as const;

async function parseTokenBody(request: Request): Promise<Record<string, string>> {
	const bytes = await readBoundedBytes(request, MAX_LOCAL_JSON_BYTES);
	const raw = new TextDecoder().decode(bytes);
	const contentType = (request.headers.get('content-type') ?? '').toLowerCase();
	if (contentType.includes('application/json')) {
		const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(parsed)) {
			if (typeof v === 'string') out[k] = v;
		}
		return out;
	}
	const params = new URLSearchParams(raw);
	const out: Record<string, string> = {};
	for (const [k, v] of params.entries()) {
		out[k] = v;
	}
	return out;
}

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let params: Record<string, string>;
	try {
		params = await parseTokenBody(event.request);
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return json(
				{ error: 'invalid_request', error_description: err.message },
				{ status: err.status, headers: NO_STORE }
			);
		}
		return json(
			{ error: 'invalid_request', error_description: 'Unable to parse token request body.' },
			{ status: 400, headers: NO_STORE }
		);
	}

	const grantType = (params.grant_type ?? '').trim();
	if (grantType === 'authorization_code') {
		const result = exchangeAuthorizationCode({
			code: params.code,
			clientId: params.client_id,
			redirectUri: params.redirect_uri,
			codeVerifier: params.code_verifier
		});
		if (!result.ok) {
			return json(
				{ error: result.error, error_description: result.error_description },
				{ status: result.status, headers: NO_STORE }
			);
		}
		return json(
			{
				access_token: result.access_token,
				token_type: result.token_type,
				expires_in: result.expires_in,
				refresh_token: result.refresh_token,
				scope: result.scope
			},
			{ headers: NO_STORE }
		);
	}

	if (grantType === 'refresh_token') {
		const result = exchangeRefreshToken({
			refreshToken: params.refresh_token,
			clientId: params.client_id
		});
		if (!result.ok) {
			return json(
				{ error: result.error, error_description: result.error_description },
				{ status: result.status, headers: NO_STORE }
			);
		}
		return json(
			{
				access_token: result.access_token,
				token_type: result.token_type,
				expires_in: result.expires_in,
				refresh_token: result.refresh_token,
				scope: result.scope
			},
			{ headers: NO_STORE }
		);
	}

	return json(
		{
			error: 'unsupported_grant_type',
			error_description: `Unsupported grant_type: ${grantType || '(missing)'}. Use authorization_code or refresh_token.`
		},
		{ status: 400, headers: NO_STORE }
	);
};
