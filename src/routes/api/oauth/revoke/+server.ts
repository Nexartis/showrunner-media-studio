// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// RFC 7009 OAuth 2.0 Token Revocation Endpoint.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { revokeOAuthToken } from '$lib/server/agent-os/oauth-store';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedBytes
} from '$lib/server/local-request-guard';
import { requireLocalControlPlane } from '../../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let token: string | null = null;
	try {
		const bytes = await readBoundedBytes(event.request, MAX_LOCAL_JSON_BYTES);
		const raw = new TextDecoder().decode(bytes);
		const ct = (event.request.headers.get('content-type') ?? '').toLowerCase();
		if (ct.includes('application/json')) {
			const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
			if (typeof parsed.token === 'string') token = parsed.token;
		} else {
			const params = new URLSearchParams(raw);
			token = params.get('token');
		}
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return json({ ok: false, error: err.message }, { status: err.status, headers: NO_STORE });
		}
		return json({ ok: false, error: 'Invalid revocation request.' }, { status: 400, headers: NO_STORE });
	}

	// RFC 7009 §2.1: revoke by presented access/refresh token only (UI revokes by tokenId via /api/local/agent-os/connectors)
	const res = revokeOAuthToken({ token });
	return json({ ok: true, revoked: res.revoked }, { headers: NO_STORE });
};
