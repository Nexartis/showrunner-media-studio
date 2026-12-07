// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// OAuth 2.1 Authorization Endpoint Backend.
// - GET validates query params and returns consent metadata (used by `/oauth/authorize` UI)
// - POST records explicit operator consent (Approve / Deny), mints single-use PKCE code,
//   and returns the safe validated redirectUrl back to the requesting MCP agent.

import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	OAUTH_SCOPE_DESCRIPTIONS,
	createAuthorizationCode,
	normalizeRequestedScopes,
	validateAuthorizeRequest
} from '$lib/server/agent-os/oauth-store';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { requireLocalControlPlane } from '../../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function isValidResourceForOrigin(resource: string | undefined, origin: string): boolean {
	if (!resource || !resource.trim()) return true;
	const clean = resource.trim().replace(/\/+$/u, '');
	const cleanOrigin = origin.replace(/\/+$/u, '');
	return clean === `${cleanOrigin}/api/mcp` || clean === cleanOrigin;
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const q = event.url.searchParams;
	const check = validateAuthorizeRequest({
		clientId: q.get('client_id'),
		redirectUri: q.get('redirect_uri'),
		responseType: q.get('response_type'),
		codeChallenge: q.get('code_challenge'),
		codeChallengeMethod: q.get('code_challenge_method'),
		scope: q.get('scope'),
		state: q.get('state'),
		resource: q.get('resource')
	});

	if (!check.ok || !check.client || !check.redirectUri || !check.scopes) {
		return json(
			{
				ok: false,
				error: check.error ?? 'invalid_request',
				errorDescription: check.errorDescription ?? 'Invalid authorization request.'
			},
			{ status: 400, headers: NO_STORE }
		);
	}
	if (!isValidResourceForOrigin(check.resource, event.url.origin)) {
		return json(
			{
				ok: false,
				error: 'invalid_target',
				errorDescription: `Requested resource does not match ${event.url.origin}/api/mcp.`
			},
			{ status: 400, headers: NO_STORE }
		);
	}

	return json(
		{
			ok: true,
			client: {
				clientId: check.client.clientId,
				clientName: check.client.clientName,
				isPredefined: check.client.isPredefined
			},
			redirectUri: check.redirectUri,
			scopes: check.scopes.map((scope) => ({
				scope,
				...OAUTH_SCOPE_DESCRIPTIONS[scope]
			})),
			state: check.state ?? '',
			resource: check.resource ?? `${event.url.origin}/api/mcp`
		},
		{ headers: NO_STORE }
	);
};

interface AuthorizeDecisionBody {
	decision?: 'approve' | 'deny';
	client_id?: string;
	redirect_uri?: string;
	response_type?: string;
	code_challenge?: string;
	code_challenge_method?: string;
	scope?: string;
	scopes?: string[];
	state?: string;
	resource?: string;
}

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let body: AuthorizeDecisionBody;
	try {
		body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as AuthorizeDecisionBody;
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return json({ ok: false, error: err.message }, { status: err.status, headers: NO_STORE });
		}
		return json({ ok: false, error: 'Invalid JSON body.' }, { status: 400, headers: NO_STORE });
	}

	const check = validateAuthorizeRequest({
		clientId: body.client_id,
		redirectUri: body.redirect_uri,
		responseType: body.response_type ?? 'code',
		codeChallenge: body.code_challenge,
		codeChallengeMethod: body.code_challenge_method,
		scope: Array.isArray(body.scopes) ? body.scopes.join(' ') : body.scope,
		state: body.state,
		resource: body.resource
	});

	if (!check.ok || !check.client || !check.redirectUri || !check.codeChallenge || !check.scopes) {
		return json(
			{
				ok: false,
				error: check.error ?? 'invalid_request',
				errorDescription: check.errorDescription ?? 'Invalid authorization request.'
			},
			{ status: 400, headers: NO_STORE }
		);
	}
	if (!isValidResourceForOrigin(check.resource, event.url.origin)) {
		return json(
			{
				ok: false,
				error: 'invalid_target',
				errorDescription: `Requested resource does not match ${event.url.origin}/api/mcp.`
			},
			{ status: 400, headers: NO_STORE }
		);
	}

	const redirectUrl = new URL(check.redirectUri);
	if (body.decision !== 'approve') {
		redirectUrl.searchParams.set('error', 'access_denied');
		redirectUrl.searchParams.set(
			'error_description',
			'Operator denied access in Showrunner Media Studio.'
		);
		if (check.state) redirectUrl.searchParams.set('state', check.state);
		return json(
			{
				ok: true,
				approved: false,
				redirectUrl: redirectUrl.toString()
			},
			{ headers: NO_STORE }
		);
	}

	const grantedScopes =
		Array.isArray(body.scopes) && body.scopes.length > 0
			? normalizeRequestedScopes(body.scopes.join(' '))
			: check.scopes;

	const { code, expiresAt } = createAuthorizationCode({
		clientId: check.client.clientId,
		redirectUri: check.redirectUri,
		codeChallenge: check.codeChallenge,
		codeChallengeMethod: 'S256',
		scopes: grantedScopes,
		resource: check.resource
	});

	redirectUrl.searchParams.set('code', code);
	if (check.state) redirectUrl.searchParams.set('state', check.state);

	return json(
		{
			ok: true,
			approved: true,
			expiresAt,
			scopes: grantedScopes,
			redirectUrl: redirectUrl.toString()
		},
		{ headers: NO_STORE }
	);
};
