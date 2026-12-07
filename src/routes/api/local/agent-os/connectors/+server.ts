// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified 1-Click Agent Connect Control Plane API (`/api/local/agent-os/connectors`).
// Powers both tabs of the Connect Your Agent modal:
//  - Inbound: 1-click desktop agent installers, Cursor deep link, OAuth 2.1 URLs, token revocation
//  - Outbound: 1-click OpenRouter OAuth PKCE, local Ollama auto-detect, Studio Keychain Vault import

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import {
	getAgentBackendPublicView,
	saveAgentBackendConfig,
	toBackendUpdatedEventData
} from '$lib/server/agent-os/agent-backend';
import {
	installLocalAgentConnector,
	listAgentConnectors,
	type AgentConnectorId
} from '$lib/server/agent-os/agent-connectors';
import {
	getStudioVaultAvailability,
	importKeyFromStudioVault,
	openAllowedExternalUrl,
	probeLocalOllama,
	startOpenRouterOAuth
} from '$lib/server/agent-os/oauth-outbound';
import {
	OAUTH_SUPPORTED_SCOPES,
	buildAuthorizationServerMetadata,
	buildProtectedResourceMetadata,
	listAuthorizedAgentTokens,
	revokeOAuthToken,
	type AgentOAuthScope
} from '$lib/server/agent-os/oauth-store';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

const CONNECTOR_IDS = [
	'claude-desktop',
	'claude-code',
	'gemini-cli',
	'openai-codex',
	'cursor',
	'antigravity',
	'windsurf',
	'vscode-copilot',
	'chatgpt'
] as const;

const postSchema = z.discriminatedUnion('action', [
	z.object({
		action: z.literal('install_connector'),
		connectorId: z.enum(CONNECTOR_IDS),
		scopes: z.array(z.enum(OAUTH_SUPPORTED_SCOPES)).optional()
	}),
	z.object({
		action: z.literal('revoke_token'),
		tokenId: z.string().trim().min(1).max(120)
	}),
	z.object({
		action: z.literal('start_openrouter_oauth'),
		openInBrowser: z.boolean().optional()
	}),
	z.object({
		action: z.literal('import_vault_key'),
		provider: z.enum(['openrouter', 'anthropic', 'openai'])
	}),
	z.object({
		action: z.literal('probe_ollama'),
		baseUrl: z.string().trim().max(200).optional()
	}),
	z.object({
		action: z.literal('activate_ollama'),
		model: z.string().trim().min(1).max(160),
		baseUrl: z.string().trim().max(200).optional()
	}),
	z.object({
		action: z.literal('open_external_url'),
		url: z.string().trim().min(1).max(4096)
	})
]);

function buildRuntimeEnv(event: Parameters<RequestHandler>[0]): Record<string, unknown> {
	return { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const runtimeEnv = buildRuntimeEnv(event);
	const origin = event.url.origin;
	const backend = getAgentBackendPublicView(runtimeEnv);
	const [vaultAvailability, ollama] = await Promise.all([
		getStudioVaultAvailability(),
		probeLocalOllama(backend.ollamaBaseUrl)
	]);

	return json(
		{
			ok: true,
			mcpUrl: `${origin}/api/mcp`,
			oauthEndpoints: {
				protectedResource: `${origin}/.well-known/oauth-protected-resource`,
				authorizationServer: `${origin}/.well-known/oauth-authorization-server`,
				authorize: `${origin}/oauth/authorize`,
				token: `${origin}/api/oauth/token`,
				register: `${origin}/api/oauth/register`,
				revoke: `${origin}/api/oauth/revoke`
			},
			protectedResourceMetadata: buildProtectedResourceMetadata(origin),
			authorizationServerMetadata: buildAuthorizationServerMetadata(origin),
			connectors: listAgentConnectors(origin),
			authorizedTokens: listAuthorizedAgentTokens(),
			backend,
			vaultAvailability,
			ollama
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let raw: unknown;
	try {
		raw = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return localApiError(err.errorClass, err.status, err.message);
		}
		raw = null;
	}

	const parsed = postSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'invalid_connector_action',
				message: 'Invalid connector action payload.'
			},
			{ status: 400, headers: NO_STORE }
		);
	}

	const data = parsed.data;
	const origin = event.url.origin;
	const runtimeEnv = buildRuntimeEnv(event);

	switch (data.action) {
		case 'install_connector': {
			const res = installLocalAgentConnector(data.connectorId as AgentConnectorId, origin, {
				scopes: data.scopes as AgentOAuthScope[] | undefined
			});
			return json(
				{
					...res,
					connectors: listAgentConnectors(origin),
					authorizedTokens: listAuthorizedAgentTokens()
				},
				{ status: res.ok ? 200 : 400, headers: NO_STORE }
			);
		}

		case 'revoke_token': {
			const res = revokeOAuthToken({ tokenId: data.tokenId });
			return json(
				{
					ok: true,
					revoked: res.revoked,
					tokenId: res.tokenId,
					connectors: listAgentConnectors(origin),
					authorizedTokens: listAuthorizedAgentTokens()
				},
				{ headers: NO_STORE }
			);
		}

		case 'start_openrouter_oauth': {
			const started = startOpenRouterOAuth(origin);
			let opened = false;
			let openError: string | undefined;
			if (data.openInBrowser !== false) {
				const launch = await openAllowedExternalUrl(started.authUrl);
				opened = launch.ok;
				if (!launch.ok) openError = launch.error;
			}
			return json(
				{
					ok: true,
					...started,
					openedInBrowser: opened,
					...(openError ? { openError } : {})
				},
				{ headers: NO_STORE }
			);
		}

		case 'import_vault_key': {
			const res = await importKeyFromStudioVault(data.provider, runtimeEnv);
			if (!res.ok) {
				return json({ ok: false, error: res.error }, { status: 404, headers: NO_STORE });
			}
			return json(
				{
					ok: true,
					provider: res.provider,
					backend: res.backend
				},
				{ headers: NO_STORE }
			);
		}

		case 'probe_ollama': {
			const ollama = await probeLocalOllama(data.baseUrl);
			return json({ ok: true, ollama }, { headers: NO_STORE });
		}

		case 'activate_ollama': {
			saveAgentBackendConfig(
				{
					provider: 'ollama',
					ollamaModel: data.model,
					...(data.baseUrl ? { ollamaBaseUrl: data.baseUrl } : {})
				},
				undefined,
				runtimeEnv
			);
			const backend = getAgentBackendPublicView(runtimeEnv);
			getAgentOsHub().notifyBackendUpdated(toBackendUpdatedEventData(backend));
			return json({ ok: true, backend }, { headers: NO_STORE });
		}

		case 'open_external_url': {
			const launch = await openAllowedExternalUrl(data.url);
			if (!launch.ok) {
				return json({ ok: false, error: launch.error }, { status: 400, headers: NO_STORE });
			}
			return json({ ok: true }, { headers: NO_STORE });
		}
	}
};
