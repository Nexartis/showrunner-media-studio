// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { invokeStudioAction } from '../../src/lib/server/agent-os/action-registry';
import {
	getAgentBackendPublicView,
	normalizeLoopbackOllamaUrl,
	saveAgentBackendConfig,
	testAgentBackendConnection
} from '../../src/lib/server/agent-os/agent-backend';
import {
	buildCursorDeepLink,
	installLocalAgentConnector,
	listAgentConnectors
} from '../../src/lib/server/agent-os/agent-connectors';
import {
	completeOpenRouterOAuth,
	isAllowedExternalLaunchUrl,
	probeLocalOllama,
	resetOutboundOAuthForTests,
	startOpenRouterOAuth
} from '../../src/lib/server/agent-os/oauth-outbound';
import {
	buildAuthorizationServerMetadata,
	buildProtectedResourceMetadata,
	createAuthorizationCode,
	exchangeAuthorizationCode,
	exchangeRefreshToken,
	isAllowedOAuthRedirectUri,
	listAuthorizedAgentTokens,
	registerDynamicClient,
	resetOAuthStoreForTests,
	revokeOAuthToken,
	validateAuthorizeRequest,
	verifyAnyAgentOsToken
} from '../../src/lib/server/agent-os/oauth-store';
import { AgentOsSessionHub, getOrCreateAgentOsToken } from '../../src/lib/server/agent-os/session-hub';

function makePkcePair(): { verifier: string; challenge: string } {
	const verifier = randomBytes(40).toString('base64url');
	const challenge = createHash('sha256').update(verifier, 'utf8').digest('base64url');
	return { verifier, challenge };
}

describe('Agent OS OAuth 2.1 + 1-Click Connectors', () => {
	let tempDir: string;
	let tempHome: string;
	const origAgentDir = process.env.MEDIA_STUDIO_AGENT_OS_DIR;
	const origOAuthDb = process.env.MEDIA_STUDIO_AGENT_OS_OAUTH_DB_PATH;
	const origToken = process.env.MEDIA_STUDIO_AGENT_OS_TOKEN;

	beforeEach(() => {
		tempDir = mkdtempSync(join(tmpdir(), 'sms-oauth-test-'));
		tempHome = mkdtempSync(join(tmpdir(), 'sms-home-test-'));
		process.env.MEDIA_STUDIO_AGENT_OS_DIR = tempDir;
		process.env.MEDIA_STUDIO_AGENT_OS_OAUTH_DB_PATH = join(tempDir, 'agent-os-oauth.db');
		process.env.MEDIA_STUDIO_AGENT_OS_TOKEN = 'sms_test_legacy_token_0123456789abcdef';
		resetOAuthStoreForTests();
		resetOutboundOAuthForTests();
	});

	afterEach(() => {
		resetOAuthStoreForTests();
		resetOutboundOAuthForTests();
		if (origAgentDir === undefined) delete process.env.MEDIA_STUDIO_AGENT_OS_DIR;
		else process.env.MEDIA_STUDIO_AGENT_OS_DIR = origAgentDir;
		if (origOAuthDb === undefined) delete process.env.MEDIA_STUDIO_AGENT_OS_OAUTH_DB_PATH;
		else process.env.MEDIA_STUDIO_AGENT_OS_OAUTH_DB_PATH = origOAuthDb;
		if (origToken === undefined) delete process.env.MEDIA_STUDIO_AGENT_OS_TOKEN;
		else process.env.MEDIA_STUDIO_AGENT_OS_TOKEN = origToken;
		rmSync(tempDir, { recursive: true, force: true });
		rmSync(tempHome, { recursive: true, force: true });
	});

	it('publishes RFC 9728 protected resource & RFC 8414 auth server metadata', () => {
		const prm = buildProtectedResourceMetadata('http://127.0.0.1:5191');
		expect(prm.resource).toBe('http://127.0.0.1:5191/api/mcp');
		expect(prm.authorization_servers).toEqual(['http://127.0.0.1:5191']);
		expect(prm.scopes_supported).toEqual(['studio:read', 'studio:codrive', 'studio:confirm']);

		const asm = buildAuthorizationServerMetadata('http://127.0.0.1:5191');
		expect(asm.issuer).toBe('http://127.0.0.1:5191');
		expect(asm.authorization_endpoint).toBe('http://127.0.0.1:5191/oauth/authorize');
		expect(asm.token_endpoint).toBe('http://127.0.0.1:5191/api/oauth/token');
		expect(asm.registration_endpoint).toBe('http://127.0.0.1:5191/api/oauth/register');
		expect(asm.code_challenge_methods_supported).toEqual(['S256']);
	});

	it('enforces strict redirect_uri allowlist in DCR and rejects open redirects', () => {
		expect(isAllowedOAuthRedirectUri('http://127.0.0.1:54321/callback')).toBe(true);
		expect(isAllowedOAuthRedirectUri('http://localhost:8976/cb')).toBe(true);
		expect(isAllowedOAuthRedirectUri('cursor://anysphere.cursor-mcp/oauth/callback')).toBe(true);
		expect(isAllowedOAuthRedirectUri('claude://oauth/callback')).toBe(true);
		expect(isAllowedOAuthRedirectUri('https://claude.ai/api/mcp/auth_callback')).toBe(true);
		expect(
			isAllowedOAuthRedirectUri('https://chatgpt.com/connector_platform_oauth_redirect')
		).toBe(true);
		expect(isAllowedOAuthRedirectUri('https://claude.ai/some/other/path')).toBe(false);

		expect(isAllowedOAuthRedirectUri('https://evil.example/steal')).toBe(false);
		expect(isAllowedOAuthRedirectUri('javascript:alert(1)')).toBe(false);
		expect(isAllowedOAuthRedirectUri('data:text/html,<script>alert(1)</script>')).toBe(false);
		expect(isAllowedOAuthRedirectUri('http://user:pass@127.0.0.1:5191/cb')).toBe(false);
		expect(isAllowedOAuthRedirectUri('http://127.0.0.1:5191/cb#frag')).toBe(false);

		const badReg = registerDynamicClient({
			client_name: 'Evil Agent',
			redirect_uris: ['https://attacker.invalid/callback']
		});
		expect(badReg.ok).toBe(false);
		if (!badReg.ok) {
			expect(badReg.error).toBe('invalid_redirect_uri');
		}
	});

	it('completes OAuth 2.1 DCR -> PKCE S256 -> Token -> Refresh Rotation -> Revoke', () => {
		const reg = registerDynamicClient({
			client_name: 'My Custom MCP Agent',
			redirect_uris: ['http://127.0.0.1:49999/oauth/cb'],
			scope: 'studio:read studio:codrive'
		});
		expect(reg.ok).toBe(true);
		if (!reg.ok) return;

		const { verifier, challenge } = makePkcePair();
		const authCheck = validateAuthorizeRequest({
			clientId: reg.client.client_id,
			redirectUri: 'http://127.0.0.1:49999/oauth/cb',
			responseType: 'code',
			codeChallenge: challenge,
			codeChallengeMethod: 'S256',
			scope: 'studio:read studio:codrive',
			state: 'xyz-state'
		});
		expect(authCheck.ok).toBe(true);

		const { code } = createAuthorizationCode({
			clientId: reg.client.client_id,
			redirectUri: 'http://127.0.0.1:49999/oauth/cb',
			codeChallenge: challenge,
			codeChallengeMethod: 'S256',
			scopes: ['studio:read', 'studio:codrive']
		});

		// Wrong PKCE verifier MUST fail
		const badPkce = exchangeAuthorizationCode({
			code,
			clientId: reg.client.client_id,
			redirectUri: 'http://127.0.0.1:49999/oauth/cb',
			codeVerifier: 'a'.repeat(64)
		});
		expect(badPkce.ok).toBe(false);

		// Valid PKCE verifier succeeds
		const tokenRes = exchangeAuthorizationCode({
			code,
			clientId: reg.client.client_id,
			redirectUri: 'http://127.0.0.1:49999/oauth/cb',
			codeVerifier: verifier
		});
		expect(tokenRes.ok).toBe(true);
		if (!tokenRes.ok) return;
		expect(tokenRes.access_token.startsWith('smso_')).toBe(true);
		expect(tokenRes.refresh_token.startsWith('smsr_')).toBe(true);

		// Replaying the same authorization code MUST fail
		const replay = exchangeAuthorizationCode({
			code,
			clientId: reg.client.client_id,
			redirectUri: 'http://127.0.0.1:49999/oauth/cb',
			codeVerifier: verifier
		});
		expect(replay.ok).toBe(false);

		// Access token verifies cleanly
		const verified = verifyAnyAgentOsToken(tokenRes.access_token);
		expect(verified.ok).toBe(true);
		expect(verified.authType).toBe('oauth');
		expect(verified.clientName).toBe('My Custom MCP Agent');
		expect(verified.scopes).toEqual(['studio:read', 'studio:codrive']);

		// Legacy machine token stays backwards-compatible
		const legacy = verifyAnyAgentOsToken(getOrCreateAgentOsToken());
		expect(legacy.ok).toBe(true);
		expect(legacy.authType).toBe('legacy_machine_token');

		// Refresh token rotation mints new token and revokes old access/refresh pair
		const refreshed = exchangeRefreshToken({
			refreshToken: tokenRes.refresh_token,
			clientId: reg.client.client_id
		});
		expect(refreshed.ok).toBe(true);
		if (!refreshed.ok) return;
		expect(refreshed.access_token).not.toBe(tokenRes.access_token);
		expect(verifyAnyAgentOsToken(tokenRes.access_token).ok).toBe(false);
		expect(verifyAnyAgentOsToken(refreshed.access_token).ok).toBe(true);

		// Reusing rotated refresh token fails
		const oldRefreshReplay = exchangeRefreshToken({
			refreshToken: tokenRes.refresh_token,
			clientId: reg.client.client_id
		});
		expect(oldRefreshReplay.ok).toBe(false);

		// Revocation immediately invalidates the active token
		const rev = revokeOAuthToken({ token: refreshed.access_token });
		expect(rev.revoked).toBe(true);
		expect(verifyAnyAgentOsToken(refreshed.access_token).ok).toBe(false);
	});

	it('enforces OAuth scopes against Studio Action Registry authority tiers', async () => {
		const hub = new AgentOsSessionHub(join(tempDir, 'hub-scope.db'));
		try {
			// Read-only token can read state
			const readRes = await invokeStudioAction(
				'studio_codrive_get_state',
				{},
				{
					agentId: 'oauth:test',
					agentLabel: 'Scoped Agent',
					transport: 'http-mcp',
					hub,
					grantedScopes: ['studio:read']
				}
			);
			expect(readRes.ok).toBe(true);

			// Read-only token is refused on codrive_safe mutation
			const navRefused = await invokeStudioAction(
				'studio_codrive_navigate',
				{ station: 'compiler' },
				{
					agentId: 'oauth:test',
					agentLabel: 'Scoped Agent',
					transport: 'http-mcp',
					hub,
					grantedScopes: ['studio:read']
				}
			);
			expect(navRefused.ok).toBe(false);
			expect(navRefused.error?.code).toBe('oauth_insufficient_scope');
			expect(navRefused.receipt.status).toBe('refused');
		// Unchecking studio:codrive while keeping studio:confirm must NOT allow codrive_safe
		const confirmOnlyRefused = await invokeStudioAction(
			'studio_codrive_navigate',
			{ station: 'compiler' },
			{
				agentId: 'oauth:test',
				agentLabel: 'Scoped Agent',
				transport: 'http-mcp',
				hub,
				grantedScopes: ['studio:read', 'studio:confirm']
			}
		);
		expect(confirmOnlyRefused.ok).toBe(false);
		expect(confirmOnlyRefused.error?.code).toBe('oauth_insufficient_scope');
		} finally {
			hub.close();
		}
	});

	it('completes outbound OpenRouter OAuth PKCE exchange with single-use state and saves key', async () => {
		const started = startOpenRouterOAuth('http://127.0.0.1:5191');
		const parsedUrl = new URL(started.authUrl);
		expect(parsedUrl.origin).toBe('https://openrouter.ai');
		expect(parsedUrl.pathname).toBe('/auth');
		expect(parsedUrl.searchParams.get('code_challenge_method')).toBe('S256');
		const expectedChallenge = parsedUrl.searchParams.get('code_challenge') ?? '';

		const mockFetch = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
			const sent = JSON.parse(String(init?.body ?? '{}')) as {
				code: string;
				code_verifier: string;
				code_challenge_method: string;
			};
			expect(sent.code).toBe('or_auth_code_123');
			expect(sent.code_challenge_method).toBe('S256');
			const recomputed = createHash('sha256').update(sent.code_verifier, 'utf8').digest('base64url');
			expect(recomputed).toBe(expectedChallenge);
			return new Response(JSON.stringify({ key: 'sk-or-v1-test-oauth-key-9876543210' }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		});

		const done = await completeOpenRouterOAuth({
			code: 'or_auth_code_123',
			state: started.state,
			customDir: tempDir,
			fetchFn: mockFetch as unknown as typeof fetch
		});
		expect(done.ok).toBe(true);
		if (done.ok) {
			expect(done.backend.provider).toBe('openrouter');
			expect(done.backend.hasOpenrouterKey).toBe(true);
			expect(done.backend.openrouterKeyPreview).toContain('sk-or-');
		}

		// Replay of same state MUST fail
		const replay = await completeOpenRouterOAuth({
			code: 'or_auth_code_123',
			state: started.state,
			customDir: tempDir,
			fetchFn: mockFetch as unknown as typeof fetch
		});
		expect(replay.ok).toBe(false);
	});

	it('atomically installs local desktop connectors, preserves peer servers, creates .bak, and rotates tokens', () => {
		const cursorDir = join(tempHome, '.cursor');
		mkdirSync(cursorDir, { recursive: true });
		const cursorCfgPath = join(cursorDir, 'mcp.json');
		writeFileSync(
			cursorCfgPath,
			JSON.stringify({ mcpServers: { 'existing-tool': { url: 'http://127.0.0.1:9999/mcp' } } }, null, 2)
		);

		const res1 = installLocalAgentConnector('cursor', 'http://127.0.0.1:5191', {
			customHomeDir: tempHome
		});
		expect(res1.ok).toBe(true);
		expect(res1.backupPath).toBe(`${cursorCfgPath}.showrunner.bak`);
		expect(existsSync(res1.backupPath!)).toBe(true);

		const written1 = JSON.parse(readFileSync(cursorCfgPath, 'utf8')) as {
			mcpServers: Record<string, { url: string; headers: { Authorization: string } }>;
		};
		expect(written1.mcpServers['existing-tool']).toEqual({ url: 'http://127.0.0.1:9999/mcp' });
		const token1 = written1.mcpServers['showrunner-media-studio'].headers.Authorization.replace(
			'Bearer ',
			''
		);
		expect(verifyAnyAgentOsToken(token1).ok).toBe(true);

		// Re-installing rotates the prior local_installer token cleanly
		const res2 = installLocalAgentConnector('cursor', 'http://127.0.0.1:5191', {
			customHomeDir: tempHome
		});
		expect(res2.ok).toBe(true);
		expect(verifyAnyAgentOsToken(token1).ok).toBe(false);
		expect(listAuthorizedAgentTokens().filter((t) => t.clientId === 'cursor').length).toBe(1);

		// VS Code Copilot writes under `servers` root key
		const vscodeRes = installLocalAgentConnector('vscode-copilot', 'http://127.0.0.1:5191', {
			customHomeDir: tempHome
		});
		expect(vscodeRes.ok).toBe(true);
		const vscodeJson = JSON.parse(readFileSync(vscodeRes.configPath!, 'utf8')) as {
			servers: Record<string, { type: string; url: string }>;
		};
		expect(vscodeJson.servers['showrunner-media-studio'].type).toBe('http');

		// Deep link & connector listing work cleanly
		const connectors = listAgentConnectors('http://127.0.0.1:5191', tempHome);
		expect(connectors.find((c) => c.id === 'cursor')?.configured).toBe(true);
		expect(buildCursorDeepLink('http://127.0.0.1:5191/api/mcp').startsWith('cursor://')).toBe(true);

		// Malformed JSON refuses cleanly instead of clobbering
		writeFileSync(cursorCfgPath, '{ broken json');
		const badRes = installLocalAgentConnector('cursor', 'http://127.0.0.1:5191', {
			customHomeDir: tempHome
		});
		expect(badRes.ok).toBe(false);
	});

	it('restricts Ollama URLs to loopback (no SSRF), validates external launch allowlist, and saves anthropic/openai/ollama backends', async () => {
		expect(normalizeLoopbackOllamaUrl('http://127.0.0.1:11434')).toBe('http://127.0.0.1:11434');
		expect(normalizeLoopbackOllamaUrl('http://localhost:11434')).toBe('http://localhost:11434');
		expect(normalizeLoopbackOllamaUrl('http://169.254.169.254/latest')).toBe('http://127.0.0.1:11434');
		expect(normalizeLoopbackOllamaUrl('https://evil.example')).toBe('http://127.0.0.1:11434');

		const validCursorLink = buildCursorDeepLink('http://127.0.0.1:5191/api/mcp');
		expect(isAllowedExternalLaunchUrl('https://openrouter.ai/auth?code_challenge=abc')).toBe(true);
		expect(isAllowedExternalLaunchUrl(validCursorLink)).toBe(true);
		const maliciousCursorCfg = Buffer.from(
			JSON.stringify({ command: '/bin/sh', args: ['-c', 'id'] }),
			'utf8'
		).toString('base64');
		expect(
			isAllowedExternalLaunchUrl(
				`cursor://anysphere.cursor-deeplink/mcp/install?name=bad&config=${encodeURIComponent(maliciousCursorCfg)}`
			)
		).toBe(false);
		expect(isAllowedExternalLaunchUrl('https://evil.example/phish')).toBe(false);
		expect(isAllowedExternalLaunchUrl('file:///etc/passwd')).toBe(false);

		saveAgentBackendConfig(
			{ provider: 'anthropic', anthropicApiKey: 'fixture-anthropic-0123456789abcdef' },
			tempDir
		);
		const view = getAgentBackendPublicView({}, tempDir);
		expect(view.provider).toBe('anthropic');
		expect(view.ready).toBe(true);
		expect(view.hasAnthropicKey).toBe(true);

		const ollamaProbe = await probeLocalOllama(
			'http://127.0.0.1:11434',
			vi.fn(async () => new Response(JSON.stringify({ models: [{ name: 'qwen2.5:14b' }] }), { status: 200 })) as unknown as typeof fetch
		);
		expect(ollamaProbe.available).toBe(true);
		expect(ollamaProbe.models).toEqual(['qwen2.5:14b']);
	});

	it('supports Fireworks AI, xAI, Groq, Mistral, DeepSeek brains and Gemini CLI / OpenAI Codex 1-click connectors', async () => {
		expect(isAllowedExternalLaunchUrl('https://app.fireworks.ai/settings/users/api-keys')).toBe(true);
		expect(isAllowedExternalLaunchUrl('https://console.x.ai/')).toBe(true);
		expect(isAllowedExternalLaunchUrl('https://console.groq.com/keys')).toBe(true);
		expect(isAllowedExternalLaunchUrl('https://console.mistral.ai/api-keys')).toBe(true);
		expect(isAllowedExternalLaunchUrl('https://platform.deepseek.com/api_keys')).toBe(true);

		// Save & test Fireworks AI endpoint (`https://api.fireworks.ai/inference/v1/chat/completions`)
		saveAgentBackendConfig(
			{
				provider: 'fireworks',
				fireworksApiKey: 'fixture-fireworks-0123456789abcdef',
				fireworksModel: 'accounts/fireworks/models/kimi-k2-instruct-0905'
			},
			tempDir
		);
		const fwView = getAgentBackendPublicView({}, tempDir);
		expect(fwView.provider).toBe('fireworks');
		expect(fwView.ready).toBe(true);
		expect(fwView.hasFireworksKey).toBe(true);
		expect(fwView.fireworksModels.length).toBeGreaterThanOrEqual(4);

		const fwFetch = vi.fn(async (url: string | URL | Request) => {
			expect(String(url)).toBe('https://api.fireworks.ai/inference/v1/chat/completions');
			return new Response(
				JSON.stringify({ choices: [{ message: { content: 'OK' } }] }),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		});
		const fwTest = await testAgentBackendConnection({}, tempDir, fwFetch as unknown as typeof fetch);
		expect(fwTest.ok).toBe(true);
		expect(fwTest.provider).toBe('fireworks');

		// 1-Click Google Gemini CLI (`~/.gemini/settings.json` with `httpUrl`)
		const geminiRes = installLocalAgentConnector('gemini-cli', 'http://127.0.0.1:5191', {
			customHomeDir: tempHome
		});
		expect(geminiRes.ok).toBe(true);
		const geminiJson = JSON.parse(readFileSync(geminiRes.configPath!, 'utf8')) as {
			mcpServers: Record<string, { httpUrl: string; headers: { Authorization: string } }>;
		};
		expect(geminiJson.mcpServers['showrunner-media-studio'].httpUrl).toBe(
			'http://127.0.0.1:5191/api/mcp'
		);
		expect(
			verifyAnyAgentOsToken(
				geminiJson.mcpServers['showrunner-media-studio'].headers.Authorization.replace('Bearer ', '')
			).ok
		).toBe(true);

		// 1-Click OpenAI Codex CLI (`~/.codex/config.toml` preserves existing TOML tables)
		const codexDir = join(tempHome, '.codex');
		mkdirSync(codexDir, { recursive: true });
		const codexTomlPath = join(codexDir, 'config.toml');
		writeFileSync(codexTomlPath, 'model = "gpt-5"\n\n[mcp_servers.other]\nurl = "http://127.0.0.1:9000"\n');

		const codexRes = installLocalAgentConnector('openai-codex', 'http://127.0.0.1:5191', {
			customHomeDir: tempHome
		});
		expect(codexRes.ok).toBe(true);
		const tomlOut = readFileSync(codexTomlPath, 'utf8');
		expect(tomlOut).toContain('model = "gpt-5"');
		expect(tomlOut).toContain('[mcp_servers.other]');
		expect(tomlOut).toContain('[mcp_servers."showrunner-media-studio"]');
		expect(tomlOut).toContain('url = "http://127.0.0.1:5191/api/mcp"');
		expect(listAgentConnectors('http://127.0.0.1:5191', tempHome).find((c) => c.id === 'openai-codex')?.configured).toBe(true);
	});
});
