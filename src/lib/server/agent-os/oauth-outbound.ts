// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Outbound 1-Click AI Account Connectors:
//  - OpenRouter official OAuth PKCE (S256) flow (`https://openrouter.ai/auth`)
//  - Local Ollama auto-detection (`http://127.0.0.1:11434/api/tags`)
//  - 1-Click Studio Keychain Vault reuse (`openrouter`, `anthropic`, `openai`)
//  - Safe allowlisted external browser opener (`open` via execFile, zero shell interpolation)

import { execFile } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';
import { keychainProviderSecrets } from '../provider-settings';
import {
	getAgentBackendPublicView,
	normalizeLoopbackOllamaUrl,
	saveAgentBackendConfig,
	toBackendUpdatedEventData,
	type AgentBackendPublicView
} from './agent-backend';
import { getAgentOsHub } from './session-hub';

const execFileAsync = promisify(execFile);

const OPENROUTER_OAUTH_TTL_MS = 10 * 60_000; // 10 minutes
const MAX_PENDING_SESSIONS = 24;

interface PendingOpenRouterSession {
	state: string;
	codeVerifier: string;
	createdAtMs: number;
	expiresAtMs: number;
}

const pendingOpenRouterSessions = new Map<string, PendingOpenRouterSession>();

function sha256Base64Url(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('base64url');
}

function pruneExpiredSessions(): void {
	const now = Date.now();
	for (const [k, v] of pendingOpenRouterSessions.entries()) {
		if (v.expiresAtMs < now) {
			pendingOpenRouterSessions.delete(k);
		}
	}
	if (pendingOpenRouterSessions.size > MAX_PENDING_SESSIONS) {
		const sorted = [...pendingOpenRouterSessions.entries()].sort(
			(a, b) => a[1].createdAtMs - b[1].createdAtMs
		);
		for (const [k] of sorted.slice(0, pendingOpenRouterSessions.size - MAX_PENDING_SESSIONS)) {
			pendingOpenRouterSessions.delete(k);
		}
	}
}

export function resetOutboundOAuthForTests(): void {
	pendingOpenRouterSessions.clear();
}

export function startOpenRouterOAuth(origin: string): {
	state: string;
	authUrl: string;
	callbackUrl: string;
	expiresAt: string;
} {
	pruneExpiredSessions();
	const cleanOrigin = origin.replace(/\/+$/u, '');
	const state = `or_${randomBytes(18).toString('base64url')}`;
	const codeVerifier = randomBytes(48).toString('base64url');
	const codeChallenge = sha256Base64Url(codeVerifier);
	const nowMs = Date.now();
	const expiresAtMs = nowMs + OPENROUTER_OAUTH_TTL_MS;

	pendingOpenRouterSessions.set(state, {
		state,
		codeVerifier,
		createdAtMs: nowMs,
		expiresAtMs
	});

	const callbackUrl = `${cleanOrigin}/oauth/openrouter/callback?state=${encodeURIComponent(state)}`;
	const authUrl = new URL('https://openrouter.ai/auth');
	authUrl.searchParams.set('callback_url', callbackUrl);
	authUrl.searchParams.set('code_challenge', codeChallenge);
	authUrl.searchParams.set('code_challenge_method', 'S256');

	return {
		state,
		authUrl: authUrl.toString(),
		callbackUrl,
		expiresAt: new Date(expiresAtMs).toISOString()
	};
}

export async function completeOpenRouterOAuth(input: {
	code?: string | null;
	state?: string | null;
	runtimeEnv?: Record<string, unknown>;
	customDir?: string;
	fetchFn?: typeof fetch;
}): Promise<
	| {
			ok: true;
			provider: 'openrouter';
			keyPreview: string | null;
			activeModel: string;
			backend: AgentBackendPublicView;
	  }
	| { ok: false; error: string }
> {
	pruneExpiredSessions();
	const code = (input.code ?? '').trim();
	const state = (input.state ?? '').trim();
	if (!code || !state) {
		return { ok: false, error: 'Missing OAuth code or state parameter.' };
	}

	const session = pendingOpenRouterSessions.get(state);
	if (!session) {
		return {
			ok: false,
			error: 'OAuth session expired or already used. Start Sign in with OpenRouter again.'
		};
	}
	// Single-use consumption prevents CSRF & replay
	pendingOpenRouterSessions.delete(state);

	if (session.expiresAtMs < Date.now()) {
		return {
			ok: false,
			error: 'OAuth session timed out (10 minutes). Start Sign in with OpenRouter again.'
		};
	}

	const fetchImpl = input.fetchFn ?? fetch;
	let res: Response;
	try {
		res = await fetchImpl('https://openrouter.ai/api/v1/auth/keys', {
			method: 'POST',
			headers: {
				'content-type': 'application/json'
			},
			signal: AbortSignal.timeout(15_000),
			body: JSON.stringify({
				code,
				code_verifier: session.codeVerifier,
				code_challenge_method: 'S256'
			})
		});
	} catch (err) {
		return {
			ok: false,
			error: `Failed to reach OpenRouter key exchange: ${err instanceof Error ? err.message : String(err)}`
		};
	}

	const payload = (await res.json().catch(() => null)) as {
		key?: string;
		error?: { message?: string } | string;
	} | null;

	const apiKey = typeof payload?.key === 'string' ? payload.key.trim() : '';
	if (!res.ok || !apiKey) {
		const errMsg =
			typeof payload?.error === 'string'
				? payload.error
				: payload?.error?.message || `OpenRouter exchange failed (HTTP ${res.status}).`;
		return { ok: false, error: errMsg };
	}

	const runtimeEnv = input.runtimeEnv ?? {};
	saveAgentBackendConfig(
		{
			provider: 'openrouter',
			openrouterApiKey: apiKey
		},
		input.customDir,
		runtimeEnv
	);
	const backend = getAgentBackendPublicView(runtimeEnv, input.customDir);
	getAgentOsHub().notifyBackendUpdated(toBackendUpdatedEventData(backend));

	return {
		ok: true,
		provider: 'openrouter',
		keyPreview: backend.openrouterKeyPreview,
		activeModel: backend.openrouterModel,
		backend
	};
}

export interface LocalOllamaProbeResult {
	available: boolean;
	baseUrl: string;
	models: string[];
	error?: string;
}

export async function probeLocalOllama(
	rawBaseUrl?: string,
	fetchFn?: typeof fetch
): Promise<LocalOllamaProbeResult> {
	const baseUrl = normalizeLoopbackOllamaUrl(rawBaseUrl);
	const fetchImpl = fetchFn ?? fetch;
	try {
		const res = await fetchImpl(`${baseUrl}/api/tags`, {
			method: 'GET',
			redirect: 'error',
			signal: AbortSignal.timeout(2_000)
		});
		if (!res.ok) {
			return {
				available: false,
				baseUrl,
				models: [],
				error: `Ollama HTTP ${res.status}`
			};
		}
		const payload = (await res.json().catch(() => null)) as {
			models?: Array<{ name?: string }>;
		} | null;
		const models = (payload?.models ?? [])
			.map((m) => (typeof m.name === 'string' ? m.name.trim() : ''))
			.filter(Boolean);
		return { available: true, baseUrl, models };
	} catch (err) {
		return {
			available: false,
			baseUrl,
			models: [],
			error: err instanceof Error ? err.message : String(err)
		};
	}
}

export type VaultImportableProvider = 'openrouter' | 'anthropic' | 'openai';

export async function getStudioVaultAvailability(): Promise<
	Record<VaultImportableProvider, boolean>
> {
	const result: Record<VaultImportableProvider, boolean> = {
		openrouter: false,
		anthropic: false,
		openai: false
	};
	for (const provider of ['openrouter', 'anthropic', 'openai'] as const) {
		try {
			const val = await keychainProviderSecrets.read(provider);
			result[provider] = Boolean(val && val.trim().length >= 8);
		} catch {
			result[provider] = false;
		}
	}
	return result;
}

export async function importKeyFromStudioVault(
	provider: VaultImportableProvider,
	runtimeEnv: Record<string, unknown> = {},
	customDir?: string
): Promise<
	| { ok: true; provider: VaultImportableProvider; backend: AgentBackendPublicView }
	| { ok: false; error: string }
> {
	let secret: string | null;
	try {
		secret = (await keychainProviderSecrets.read(provider)) ?? null;
	} catch {
		secret = null;
	}
	if (!secret || !secret.trim()) {
		return {
			ok: false,
			error: `No saved ${provider} key found in the Studio Keychain Vault.`
		};
	}
	const key = secret.trim();
	const patch =
		provider === 'openrouter'
			? { provider: 'openrouter' as const, openrouterApiKey: key }
			: provider === 'anthropic'
				? { provider: 'anthropic' as const, anthropicApiKey: key }
				: { provider: 'openai' as const, openaiApiKey: key };

	saveAgentBackendConfig(patch, customDir, runtimeEnv);
	const backend = getAgentBackendPublicView(runtimeEnv, customDir);
	getAgentOsHub().notifyBackendUpdated(toBackendUpdatedEventData(backend));
	return { ok: true, provider, backend };
}

const ALLOWED_EXTERNAL_HTTPS_HOSTS = new Set([
	'openrouter.ai',
	'aistudio.google.com',
	'console.anthropic.com',
	'platform.openai.com',
	'app.fireworks.ai',
	'fireworks.ai',
	'console.x.ai',
	'console.groq.com',
	'console.mistral.ai',
	'platform.deepseek.com',
	'ollama.com'
]);

const CURSOR_MCP_DEEPLINK_PREFIX = 'cursor://anysphere.cursor-deeplink/mcp/install?';

function hasControlOrWhitespace(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code <= 0x20 || code === 0x7f) return true;
	}
	return false;
}

export function isAllowedExternalLaunchUrl(rawUrl: string): boolean {
	const trimmed = rawUrl.trim();
	if (!trimmed || trimmed.length > 4096) return false;
	if (hasControlOrWhitespace(trimmed)) return false;

	if (trimmed.startsWith(CURSOR_MCP_DEEPLINK_PREFIX)) {
		try {
			const parsed = new URL(trimmed);
			const configB64 = parsed.searchParams.get('config');
			if (!configB64) return false;
			const decoded = JSON.parse(Buffer.from(configB64, 'base64').toString('utf8')) as Record<
				string,
				unknown
			>;
			// Only allow loopback HTTP MCP URL configs — never arbitrary stdio command/args!
			if ('command' in decoded || 'args' in decoded) return false;
			if (typeof decoded.url !== 'string') return false;
			const targetUrl = new URL(decoded.url);
			const host = targetUrl.hostname.toLowerCase();
			return (
				(targetUrl.protocol === 'http:' || targetUrl.protocol === 'https:') &&
				(host === '127.0.0.1' || host === 'localhost' || host === '[::1]' || host === '::1')
			);
		} catch {
			return false;
		}
	}

	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'https:') return false;
		if (parsed.username || parsed.password) return false;
		return ALLOWED_EXTERNAL_HTTPS_HOSTS.has(parsed.hostname.toLowerCase());
	} catch {
		return false;
	}
}

export async function openAllowedExternalUrl(
	rawUrl: string
): Promise<{ ok: true } | { ok: false; error: string }> {
	const trimmed = rawUrl.trim();
	if (!isAllowedExternalLaunchUrl(trimmed)) {
		return {
			ok: false,
			error: 'External URL is not in the permitted AI provider / agent deep-link allowlist.'
		};
	}
	try {
		if (process.platform === 'darwin') {
			await execFileAsync('open', [trimmed], { timeout: 5_000 });
			return { ok: true };
		}
		if (process.platform === 'linux') {
			await execFileAsync('xdg-open', [trimmed], { timeout: 5_000 });
			return { ok: true };
		}
		return { ok: false, error: `Unsupported platform for system launcher: ${process.platform}` };
	} catch (err) {
		return {
			ok: false,
			error: `Unable to open browser/app: ${err instanceof Error ? err.message : String(err)}`
		};
	}
}
