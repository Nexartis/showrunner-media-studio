// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// MCP OAuth 2.1 Authorization Server Store (RFC 9728 / RFC 8414 / RFC 7591 / RFC 7009).
// Persists dynamic & predefined MCP clients, single-use PKCE S256 authorization codes,
// and SHA-256-hashed revocable scoped access/refresh tokens (`smso_...` / `smsr_...`)
// in a local mode-0600 SQLite database while remaining backwards-compatible with the
// legacy per-machine `sms_...` token.

import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { agentOsDataDir, verifyAgentOsBearerToken } from './session-hub';
import type { AuthorityTier } from './types';

export const OAUTH_SUPPORTED_SCOPES = ['studio:read', 'studio:codrive', 'studio:confirm'] as const;
export type AgentOAuthScope = (typeof OAUTH_SUPPORTED_SCOPES)[number];

export const DEFAULT_OAUTH_SCOPES: readonly AgentOAuthScope[] = [
	'studio:read',
	'studio:codrive',
	'studio:confirm'
];

export const OAUTH_SCOPE_DESCRIPTIONS: Record<
	AgentOAuthScope,
	{ label: string; summary: string; tier: AuthorityTier }
> = {
	'studio:read': {
		label: 'Read Studio Telemetry & State',
		summary:
			'Inspect live station state, selected clip, player timecode, catalog, compilations, and OAEI receipts.',
		tier: 'read'
	},
	'studio:codrive': {
		label: 'Co-Drive Safe Actions & Navigation',
		summary:
			'Navigate stations, spotlight clips, control playback, edit drafts, and render/stage/publish ready-to-schedule wheels when Co-Drive or Autopilot is active.',
		tier: 'codrive_safe'
	},
	'studio:confirm': {
		label: 'Request High-Impact Confirmations',
		summary:
			'Propose destructive or high-impact actions (deletes, branding uploads, SIGNAL publish, storage/settings, self-dev) — gated by your in-app approval card.',
		tier: 'operator_confirm'
	}
};

const ACCESS_TOKEN_TTL_MS = 30 * 24 * 60 * 60_000; // 30 days (revocable anytime)
const REFRESH_TOKEN_TTL_MS = 90 * 24 * 60 * 60_000; // 90 days
const AUTH_CODE_TTL_MS = 5 * 60_000; // 5 minutes
const MAX_DYNAMIC_CLIENTS = 200;

const TRUSTED_LOCAL_SCHEMES = new Set([
	'cursor:',
	'claude:',
	'antigravity:',
	'windsurf:',
	'vscode:',
	'vscode-insiders:'
]);

const TRUSTED_SAAS_MCP_CALLBACKS = new Set([
	'https://claude.ai/api/mcp/auth_callback',
	'https://chatgpt.com/connector_platform_oauth_redirect',
	'https://chat.openai.com/connector_platform_oauth_redirect'
]);

const PREDEFINED_CLIENTS: ReadonlyArray<{
	clientId: string;
	clientName: string;
	redirectUris: string[];
}> = [
	{
		clientId: 'claude-desktop',
		clientName: 'Claude Desktop',
		redirectUris: ['claude://oauth/callback', 'https://claude.ai/api/mcp/auth_callback']
	},
	{
		clientId: 'claude-code',
		clientName: 'Claude Code',
		redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback']
	},
	{
		clientId: 'cursor',
		clientName: 'Cursor',
		redirectUris: [
			'cursor://anysphere.cursor-mcp/oauth/callback',
			'http://127.0.0.1/callback',
			'http://localhost/callback'
		]
	},
	{
		clientId: 'antigravity',
		clientName: 'Antigravity',
		redirectUris: [
			'antigravity://oauth/callback',
			'http://127.0.0.1/callback',
			'http://localhost/callback'
		]
	},
	{
		clientId: 'windsurf',
		clientName: 'Windsurf',
		redirectUris: [
			'windsurf://oauth/callback',
			'http://127.0.0.1/callback',
			'http://localhost/callback'
		]
	},
	{
		clientId: 'vscode-copilot',
		clientName: 'VS Code Copilot',
		redirectUris: [
			'vscode://vscode.mcp/oauth/callback',
			'vscode-insiders://vscode.mcp/oauth/callback',
			'http://127.0.0.1/callback',
			'http://localhost/callback'
		]
	},
	{
		clientId: 'gemini-cli',
		clientName: 'Google Gemini CLI',
		redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback']
	},
	{
		clientId: 'openai-codex',
		clientName: 'OpenAI Codex CLI',
		redirectUris: ['http://127.0.0.1/callback', 'http://localhost/callback']
	},
	{
		clientId: 'chatgpt',
		clientName: 'ChatGPT',
		redirectUris: [
			'https://chatgpt.com/connector_platform_oauth_redirect',
			'https://chat.openai.com/connector_platform_oauth_redirect'
		]
	}
];

const OAUTH_SCHEMA = `
CREATE TABLE IF NOT EXISTS agent_oauth_clients (
  client_id TEXT PRIMARY KEY,
  client_name TEXT NOT NULL,
  redirect_uris_json TEXT NOT NULL,
  grant_types_json TEXT NOT NULL,
  scope TEXT NOT NULL,
  is_predefined INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS agent_oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  code_challenge_method TEXT NOT NULL,
  scope TEXT NOT NULL,
  resource TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  used_at TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS idx_agent_oauth_codes_exp ON agent_oauth_codes(expires_at);

CREATE TABLE IF NOT EXISTS agent_oauth_tokens (
  token_id TEXT PRIMARY KEY,
  access_hash TEXT NOT NULL UNIQUE,
  refresh_hash TEXT NOT NULL UNIQUE,
  client_id TEXT NOT NULL,
  client_name TEXT NOT NULL,
  scope TEXT NOT NULL,
  auth_method TEXT NOT NULL DEFAULT 'oauth_pkce',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  refresh_expires_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT ''
) STRICT;
CREATE INDEX IF NOT EXISTS idx_agent_oauth_tokens_client ON agent_oauth_tokens(client_id, revoked_at);
`;

export interface OAuthClientRecord {
	clientId: string;
	clientName: string;
	redirectUris: string[];
	grantTypes: string[];
	scope: string;
	isPredefined: boolean;
	createdAt: string;
}

export interface AuthorizedAgentTokenView {
	tokenId: string;
	clientId: string;
	clientName: string;
	scopes: AgentOAuthScope[];
	authMethod: 'oauth_pkce' | 'local_installer';
	createdAt: string;
	expiresAt: string;
	lastUsedAt: string | null;
}

export interface VerifiedAgentToken {
	ok: boolean;
	authType: 'oauth' | 'legacy_machine_token' | 'none';
	tokenId: string | null;
	clientId: string | null;
	clientName: string | null;
	agentId: string | null;
	agentLabel: string | null;
	scopes: AgentOAuthScope[];
	reason?: string;
}

function sha256Hex(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Base64Url(value: string): string {
	return createHash('sha256').update(value, 'utf8').digest('base64url');
}

function timingSafeStringEqual(a: string, b: string): boolean {
	const bufA = Buffer.from(a, 'utf8');
	const bufB = Buffer.from(b, 'utf8');
	if (bufA.length !== bufB.length) return false;
	return timingSafeEqual(bufA, bufB);
}

function isLoopbackHost(hostname: string): boolean {
	const h = hostname.toLowerCase();
	return h === '127.0.0.1' || h === 'localhost' || h === '[::1]' || h === '::1';
}

/**
 * Strict redirect URI validation preventing open redirects and dangerous schemes.
 * Allows ONLY:
 *  - Loopback HTTP/HTTPS (`127.0.0.1`, `localhost`, `[::1]`) on any port
 *  - Trusted local desktop agent URI schemes (`cursor://`, `claude://`, `antigravity://`, `windsurf://`, `vscode://`, `vscode-insiders://`)
 *  - Exact verified SaaS MCP callback origins (`https://claude.ai/`, `https://chatgpt.com/`, `https://chat.openai.com/`)
 */
export function isAllowedOAuthRedirectUri(rawUri: string): boolean {
	const trimmed = rawUri.trim();
	if (!trimmed || trimmed.length > 2048) return false;
	let parsed: URL;
	try {
		parsed = new URL(trimmed);
	} catch {
		return false;
	}
	if (parsed.username || parsed.password || parsed.hash) return false;

	const protocol = parsed.protocol.toLowerCase();
	if (protocol === 'http:' || protocol === 'https:') {
		if (isLoopbackHost(parsed.hostname)) return true;
		const normalizedCallback = `${parsed.origin.toLowerCase()}${parsed.pathname}`;
		if (protocol === 'https:' && TRUSTED_SAAS_MCP_CALLBACKS.has(normalizedCallback)) {
			return true;
		}
		return false;
	}

	if (TRUSTED_LOCAL_SCHEMES.has(protocol)) {
		return Boolean(parsed.host || (parsed.pathname && parsed.pathname !== '/'));
	}

	return false;
}

/**
 * Checks whether a requested redirect_uri matches a registered client's redirect_uris.
 * Per RFC 8252 §7.3 (Native Apps), loopback HTTP redirect URIs may vary by ephemeral port
 * while keeping scheme, loopback host, and path identical.
 */
export function redirectUriMatchesRegistered(
	candidate: string,
	registeredUris: readonly string[]
): boolean {
	if (!isAllowedOAuthRedirectUri(candidate)) return false;
	let candUrl: URL;
	try {
		candUrl = new URL(candidate);
	} catch {
		return false;
	}
	for (const reg of registeredUris) {
		if (candidate === reg) return true;
		try {
			const regUrl = new URL(reg);
			if (
				(candUrl.protocol === 'http:' || candUrl.protocol === 'https:') &&
				candUrl.protocol === regUrl.protocol &&
				isLoopbackHost(candUrl.hostname) &&
				isLoopbackHost(regUrl.hostname) &&
				candUrl.hostname.toLowerCase() === regUrl.hostname.toLowerCase() &&
				(regUrl.port === '' || candUrl.port === regUrl.port) &&
				candUrl.pathname === regUrl.pathname
			) {
				return true;
			}
		} catch {
			// skip malformed registered entry
		}
	}
	return false;
}

export function normalizeRequestedScopes(
	rawScope?: string | null,
	fallback: readonly AgentOAuthScope[] = ['studio:read']
): AgentOAuthScope[] {
	if (rawScope === undefined || rawScope === null || !rawScope.trim()) {
		return [...fallback];
	}
	const supported = new Set<string>(OAUTH_SUPPORTED_SCOPES);
	const out: AgentOAuthScope[] = [];
	const seen = new Set<string>();
	for (const part of rawScope.split(/[\s,]+/u)) {
		const trimmed = part.trim();
		if (trimmed && supported.has(trimmed) && !seen.has(trimmed)) {
			seen.add(trimmed);
			out.push(trimmed as AgentOAuthScope);
		}
	}
	// Never escalate unknown scopes upward to write/confirm tiers; fail closed to read-only.
	return out.length > 0 ? out : ['studio:read'];
}

export function scopeAllowsAuthorityTier(
	scopes: readonly string[],
	tier: AuthorityTier
): boolean {
	const set = new Set(scopes);
	if (tier === 'read') {
		return set.has('studio:read');
	}
	if (tier === 'codrive_safe') {
		return set.has('studio:codrive');
	}
	return set.has('studio:confirm');
}

export function requiredScopeForTier(tier: AuthorityTier): AgentOAuthScope {
	if (tier === 'read') return 'studio:read';
	if (tier === 'codrive_safe') return 'studio:codrive';
	return 'studio:confirm';
}

function oauthDbPath(): string {
	const explicit = process.env.MEDIA_STUDIO_AGENT_OS_OAUTH_DB_PATH?.trim();
	if (explicit) return resolve(explicit);
	return join(agentOsDataDir(), 'agent-os-oauth.db');
}

let cachedDb: Database.Database | null = null;
let cachedDbPath: string | null = null;
const lastUsedTouchMap = new Map<string, number>();

function getOAuthDb(): Database.Database {
	const targetPath = oauthDbPath();
	if (cachedDb && cachedDbPath === targetPath && cachedDb.open) {
		return cachedDb;
	}
	if (cachedDb && cachedDb.open) {
		try {
			cachedDb.close();
		} catch {
			// ignore
		}
	}
	mkdirSync(dirname(targetPath), { recursive: true, mode: 0o700 });
	const db = new Database(targetPath);
	db.pragma('journal_mode = WAL');
	db.pragma('synchronous = NORMAL');
	db.pragma('busy_timeout = 8000');
	db.pragma('temp_store = MEMORY');
	db.pragma('cache_size = -8000');
	db.exec(OAUTH_SCHEMA);
	try {
		if (existsSync(targetPath)) {
			chmodSync(targetPath, 0o600);
		}
	} catch {
		// ignore on unsupported filesystems
	}
	seedPredefinedClients(db);
	cachedDb = db;
	cachedDbPath = targetPath;
	return db;
}

export function resetOAuthStoreForTests(): void {
	if (cachedDb && cachedDb.open) {
		try {
			cachedDb.close();
		} catch {
			// ignore
		}
	}
	cachedDb = null;
	cachedDbPath = null;
	lastUsedTouchMap.clear();
}

function seedPredefinedClients(db: Database.Database): void {
	const upsert = db.prepare(`
		INSERT INTO agent_oauth_clients (
			client_id, client_name, redirect_uris_json, grant_types_json, scope, is_predefined, created_at
		) VALUES (?, ?, ?, ?, ?, 1, ?)
		ON CONFLICT(client_id) DO UPDATE SET
			client_name = excluded.client_name,
			redirect_uris_json = excluded.redirect_uris_json
		WHERE is_predefined = 1
	`);
	const now = new Date().toISOString();
	const grantTypes = JSON.stringify(['authorization_code', 'refresh_token']);
	const scope = DEFAULT_OAUTH_SCOPES.join(' ');
	const seedTx = db.transaction(() => {
		for (const client of PREDEFINED_CLIENTS) {
			upsert.run(
				client.clientId,
				client.clientName,
				JSON.stringify(client.redirectUris),
				grantTypes,
				scope,
				now
			);
		}
	});
	seedTx();
}

function rowToClient(row: Record<string, unknown>): OAuthClientRecord {
	let redirectUris: string[] = [];
	let grantTypes: string[] = ['authorization_code', 'refresh_token'];
	try {
		const parsed = JSON.parse(String(row.redirect_uris_json ?? '[]'));
		if (Array.isArray(parsed)) redirectUris = parsed.map(String);
	} catch {
		// ignore
	}
	try {
		const parsed = JSON.parse(String(row.grant_types_json ?? '[]'));
		if (Array.isArray(parsed)) grantTypes = parsed.map(String);
	} catch {
		// ignore
	}
	return {
		clientId: String(row.client_id),
		clientName: String(row.client_name),
		redirectUris,
		grantTypes,
		scope: String(row.scope || DEFAULT_OAUTH_SCOPES.join(' ')),
		isPredefined: Number(row.is_predefined) === 1,
		createdAt: String(row.created_at)
	};
}

export function getOAuthClient(clientId: string): OAuthClientRecord | null {
	const id = clientId.trim();
	if (!id) return null;
	const db = getOAuthDb();
	const row = db
		.prepare('SELECT * FROM agent_oauth_clients WHERE client_id = ?')
		.get(id) as Record<string, unknown> | undefined;
	return row ? rowToClient(row) : null;
}

export interface RegisterDynamicClientInput {
	client_name?: unknown;
	redirect_uris?: unknown;
	grant_types?: unknown;
	scope?: unknown;
	token_endpoint_auth_method?: unknown;
}

export type RegisterDynamicClientResult =
	| {
			ok: true;
			client: {
				client_id: string;
				client_name: string;
				redirect_uris: string[];
				grant_types: string[];
				response_types: string[];
				token_endpoint_auth_method: 'none';
				scope: string;
				client_id_issued_at: number;
			};
	  }
	| { ok: false; error: string; error_description: string; status: number };

export function registerDynamicClient(
	input: RegisterDynamicClientInput
): RegisterDynamicClientResult {
	const rawUris = input.redirect_uris;
	if (!Array.isArray(rawUris) || rawUris.length === 0 || rawUris.length > 10) {
		return {
			ok: false,
			error: 'invalid_redirect_uri',
			error_description: 'redirect_uris must be a non-empty array (1 to 10 URIs).',
			status: 400
		};
	}

	const redirectUris: string[] = [];
	for (const item of rawUris) {
		if (typeof item !== 'string' || !isAllowedOAuthRedirectUri(item)) {
			return {
				ok: false,
				error: 'invalid_redirect_uri',
				error_description: `Redirect URI is not permitted for local Studio MCP OAuth: ${String(item).slice(0, 120)}`,
				status: 400
			};
		}
		redirectUris.push(item.trim());
	}

	const rawName =
		typeof input.client_name === 'string' && input.client_name.trim()
			? input.client_name.trim().slice(0, 80)
			: 'External MCP Agent';

	const requestedGrants = Array.isArray(input.grant_types)
		? input.grant_types.filter(
				(g): g is string => g === 'authorization_code' || g === 'refresh_token'
			)
		: [];
	const grantTypes =
		requestedGrants.length > 0 ? requestedGrants : ['authorization_code', 'refresh_token'];

	const scopes = normalizeRequestedScopes(
		typeof input.scope === 'string' ? input.scope : undefined,
		DEFAULT_OAUTH_SCOPES
	);
	const scope = scopes.join(' ');
	const clientId = `dcr_${randomBytes(12).toString('hex')}`;
	const nowIso = new Date().toISOString();
	const issuedAt = Math.floor(Date.now() / 1000);

	const db = getOAuthDb();
	db.prepare(
		`INSERT INTO agent_oauth_clients (
			client_id, client_name, redirect_uris_json, grant_types_json, scope, is_predefined, created_at
		) VALUES (?, ?, ?, ?, ?, 0, ?)`
	).run(clientId, rawName, JSON.stringify(redirectUris), JSON.stringify(grantTypes), scope, nowIso);

	// Keep dynamic client table bounded
	db.prepare(
		`DELETE FROM agent_oauth_clients
		 WHERE is_predefined = 0
		   AND client_id NOT IN (
		     SELECT client_id FROM agent_oauth_clients
		     WHERE is_predefined = 0
		     ORDER BY created_at DESC
		     LIMIT ?
		   )
		   AND client_id NOT IN (
		     SELECT DISTINCT client_id FROM agent_oauth_tokens WHERE revoked_at = ''
		   )`
	).run(MAX_DYNAMIC_CLIENTS);

	return {
		ok: true,
		client: {
			client_id: clientId,
			client_name: rawName,
			redirect_uris: redirectUris,
			grant_types: grantTypes,
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
			scope,
			client_id_issued_at: issuedAt
		}
	};
}

export interface ValidateAuthorizeParamsResult {
	ok: boolean;
	error?: string;
	errorDescription?: string;
	client?: OAuthClientRecord;
	redirectUri?: string;
	codeChallenge?: string;
	codeChallengeMethod?: 'S256';
	scopes?: AgentOAuthScope[];
	state?: string;
	resource?: string;
}

const PKCE_CHALLENGE_RE = /^[A-Za-z0-9_-]{43,128}$/u;

export function validateAuthorizeRequest(params: {
	clientId?: string | null;
	redirectUri?: string | null;
	responseType?: string | null;
	codeChallenge?: string | null;
	codeChallengeMethod?: string | null;
	scope?: string | null;
	state?: string | null;
	resource?: string | null;
}): ValidateAuthorizeParamsResult {
	const responseType = (params.responseType ?? '').trim();
	if (responseType !== 'code') {
		return {
			ok: false,
			error: 'unsupported_response_type',
			errorDescription: 'Only response_type=code (OAuth 2.1 Authorization Code + PKCE) is supported.'
		};
	}

	const clientId = (params.clientId ?? '').trim();
	const client = getOAuthClient(clientId);
	if (!client) {
		return {
			ok: false,
			error: 'invalid_client',
			errorDescription: `Unknown OAuth client_id: ${clientId || '(missing)'}. Register via /api/oauth/register first.`
		};
	}

	const redirectUri = (params.redirectUri ?? '').trim();
	if (!redirectUri || !redirectUriMatchesRegistered(redirectUri, client.redirectUris)) {
		return {
			ok: false,
			error: 'invalid_redirect_uri',
			errorDescription: 'redirect_uri is missing or does not match a permitted URI for this client.'
		};
	}

	const method = (params.codeChallengeMethod ?? '').trim();
	const challenge = (params.codeChallenge ?? '').trim();
	if (method !== 'S256' || !PKCE_CHALLENGE_RE.test(challenge)) {
		return {
			ok: false,
			error: 'invalid_request',
			errorDescription:
				'OAuth 2.1 requires PKCE with code_challenge_method=S256 and a valid base64url code_challenge.'
		};
	}

	const registeredScopes = new Set(normalizeRequestedScopes(client.scope, ['studio:read']));
	const requested = normalizeRequestedScopes(params.scope, [...registeredScopes]);
	const intersected = requested.filter((s) => registeredScopes.has(s));
	const scopes: AgentOAuthScope[] = intersected.length > 0 ? intersected : ['studio:read'];
	const state = (params.state ?? '').trim().slice(0, 512);
	const resource = (params.resource ?? '').trim().slice(0, 512);

	return {
		ok: true,
		client,
		redirectUri,
		codeChallenge: challenge,
		codeChallengeMethod: 'S256',
		scopes,
		state,
		resource
	};
}

export function createAuthorizationCode(input: {
	clientId: string;
	redirectUri: string;
	codeChallenge: string;
	codeChallengeMethod: 'S256';
	scopes: readonly AgentOAuthScope[];
	resource?: string;
}): { code: string; expiresAt: string } {
	const db = getOAuthDb();
	const nowIso = new Date().toISOString();
	// Opportunistically clean expired codes
	db.prepare('DELETE FROM agent_oauth_codes WHERE expires_at < ?').run(nowIso);

	const code = `smsa_${randomBytes(24).toString('base64url')}`;
	const codeHash = sha256Hex(code);
	const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_MS).toISOString();

	db.prepare(
		`INSERT INTO agent_oauth_codes (
			code_hash, client_id, redirect_uri, code_challenge, code_challenge_method, scope, resource, expires_at, used_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, '')`
	).run(
		codeHash,
		input.clientId,
		input.redirectUri,
		input.codeChallenge,
		input.codeChallengeMethod,
		input.scopes.join(' '),
		input.resource ?? '',
		expiresAt
	);

	return { code, expiresAt };
}

export interface TokenExchangeSuccess {
	ok: true;
	token_type: 'Bearer';
	access_token: string;
	refresh_token: string;
	expires_in: number;
	scope: string;
	tokenId: string;
	clientId: string;
	clientName: string;
}

export interface TokenExchangeFailure {
	ok: false;
	error: 'invalid_request' | 'invalid_grant' | 'invalid_client' | 'unsupported_grant_type';
	error_description: string;
	status: number;
}

export type TokenExchangeResult = TokenExchangeSuccess | TokenExchangeFailure;

function insertMintedTokenRow(
	db: Database.Database,
	opts: {
		clientId: string;
		clientName: string;
		scope: string;
		authMethod: 'oauth_pkce' | 'local_installer';
	}
): TokenExchangeSuccess {
	const tokenId = `tok_${randomBytes(10).toString('hex')}`;
	const accessToken = `smso_${randomBytes(32).toString('base64url')}`;
	const refreshToken = `smsr_${randomBytes(32).toString('base64url')}`;
	const nowMs = Date.now();
	const createdAt = new Date(nowMs).toISOString();
	const expiresAt = new Date(nowMs + ACCESS_TOKEN_TTL_MS).toISOString();
	const refreshExpiresAt = new Date(nowMs + REFRESH_TOKEN_TTL_MS).toISOString();

	db.prepare(
		`INSERT INTO agent_oauth_tokens (
			token_id, access_hash, refresh_hash, client_id, client_name, scope, auth_method,
			created_at, expires_at, refresh_expires_at, last_used_at, revoked_at
		) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', '')`
	).run(
		tokenId,
		sha256Hex(accessToken),
		sha256Hex(refreshToken),
		opts.clientId,
		opts.clientName,
		opts.scope,
		opts.authMethod,
		createdAt,
		expiresAt,
		refreshExpiresAt
	);

	return {
		ok: true,
		token_type: 'Bearer',
		access_token: accessToken,
		refresh_token: refreshToken,
		expires_in: Math.floor(ACCESS_TOKEN_TTL_MS / 1000),
		scope: opts.scope,
		tokenId,
		clientId: opts.clientId,
		clientName: opts.clientName
	};
}

export function exchangeAuthorizationCode(input: {
	code?: string | null;
	clientId?: string | null;
	redirectUri?: string | null;
	codeVerifier?: string | null;
}): TokenExchangeResult {
	const code = (input.code ?? '').trim();
	const clientId = (input.clientId ?? '').trim();
	const redirectUri = (input.redirectUri ?? '').trim();
	const codeVerifier = (input.codeVerifier ?? '').trim();

	if (!code || !codeVerifier || !clientId || !redirectUri) {
		return {
			ok: false,
			error: 'invalid_request',
			error_description:
				'authorization_code grant requires code, client_id, redirect_uri, and PKCE code_verifier.',
			status: 400
		};
	}
	if (codeVerifier.length < 43 || codeVerifier.length > 128) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'PKCE code_verifier must be between 43 and 128 characters.',
			status: 400
		};
	}

	const db = getOAuthDb();
	const codeHash = sha256Hex(code);
	const row = db
		.prepare('SELECT * FROM agent_oauth_codes WHERE code_hash = ?')
		.get(codeHash) as Record<string, unknown> | undefined;

	if (!row) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Authorization code is invalid or expired.',
			status: 400
		};
	}

	const usedAt = String(row.used_at ?? '');
	const expiresAt = String(row.expires_at ?? '');
	const nowIso = new Date().toISOString();

	if (usedAt) {
		// Single-use enforcement (RFC 6749 §4.1.2): reject replay immediately.
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Authorization code has already been redeemed.',
			status: 400
		};
	}

	if (expiresAt < nowIso) {
		db.prepare('DELETE FROM agent_oauth_codes WHERE code_hash = ?').run(codeHash);
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Authorization code has expired.',
			status: 400
		};
	}

	const expectedClientId = String(row.client_id);
	if (clientId !== expectedClientId) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'client_id does not match the authorization code.',
			status: 400
		};
	}

	const expectedRedirect = String(row.redirect_uri);
	if (redirectUri !== expectedRedirect) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'redirect_uri does not match the authorization code.',
			status: 400
		};
	}

	const expectedChallenge = String(row.code_challenge);
	const computedChallenge = sha256Base64Url(codeVerifier);
	if (!timingSafeStringEqual(computedChallenge, expectedChallenge)) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'PKCE S256 code_verifier verification failed.',
			status: 400
		};
	}

	// Atomically claim the single-use authorization code
	const claim = db
		.prepare("UPDATE agent_oauth_codes SET used_at = ? WHERE code_hash = ? AND used_at = ''")
		.run(nowIso, codeHash);
	if (claim.changes !== 1) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Authorization code has already been redeemed.',
			status: 400
		};
	}

	const client = getOAuthClient(expectedClientId);
	const clientName = client?.clientName ?? expectedClientId;
	const scope = String(row.scope || DEFAULT_OAUTH_SCOPES.join(' '));

	return insertMintedTokenRow(db, {
		clientId: expectedClientId,
		clientName,
		scope,
		authMethod: 'oauth_pkce'
	});
}

export function exchangeRefreshToken(input: {
	refreshToken?: string | null;
	clientId?: string | null;
}): TokenExchangeResult {
	const raw = (input.refreshToken ?? '').trim();
	const clientId = (input.clientId ?? '').trim();
	if (!raw || !clientId) {
		return {
			ok: false,
			error: 'invalid_request',
			error_description: 'refresh_token grant requires refresh_token and client_id.',
			status: 400
		};
	}

	const db = getOAuthDb();
	const refreshHash = sha256Hex(raw);
	const row = db
		.prepare('SELECT * FROM agent_oauth_tokens WHERE refresh_hash = ?')
		.get(refreshHash) as Record<string, unknown> | undefined;

	if (!row || String(row.revoked_at ?? '') !== '') {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Refresh token is invalid or revoked.',
			status: 400
		};
	}

	const nowIso = new Date().toISOString();
	if (String(row.refresh_expires_at ?? '') < nowIso) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Refresh token has expired.',
			status: 400
		};
	}

	const expectedClientId = String(row.client_id);
	if (clientId !== expectedClientId) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'client_id does not match the refresh token.',
			status: 400
		};
	}

	// Atomically revoke old token row (refresh token rotation)
	const rotated = db
		.prepare("UPDATE agent_oauth_tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at = ''")
		.run(nowIso, String(row.token_id));
	if (rotated.changes !== 1) {
		return {
			ok: false,
			error: 'invalid_grant',
			error_description: 'Refresh token has already been rotated or revoked.',
			status: 400
		};
	}

	return insertMintedTokenRow(db, {
		clientId: expectedClientId,
		clientName: String(row.client_name),
		scope: String(row.scope),
		authMethod:
			String(row.auth_method) === 'local_installer' ? 'local_installer' : 'oauth_pkce'
	});
}

/**
 * Mints a dedicated, revocable, SQLite-tracked OAuth token for a 1-click local
 * desktop agent connector (Claude Desktop, Cursor, Claude Code, Antigravity, etc.).
 * Rotates any previous `local_installer` token for the same clientId.
 */
export function mintLocalConnectorToken(input: {
	clientId: string;
	clientName: string;
	scopes?: readonly AgentOAuthScope[];
	revokeExisting?: boolean;
}): TokenExchangeSuccess {
	const db = getOAuthDb();
	if (input.revokeExisting !== false) {
		const nowIso = new Date().toISOString();
		db.prepare(
			`UPDATE agent_oauth_tokens
			 SET revoked_at = ?
			 WHERE client_id = ? AND auth_method = 'local_installer' AND revoked_at = ''`
		).run(nowIso, input.clientId);
	}

	const scope = (input.scopes && input.scopes.length > 0 ? input.scopes : DEFAULT_OAUTH_SCOPES).join(
		' '
	);
	return insertMintedTokenRow(db, {
		clientId: input.clientId,
		clientName: input.clientName,
		scope,
		authMethod: 'local_installer'
	});
}

export function revokePriorLocalConnectorTokens(clientId: string, keepTokenId: string): void {
	const db = getOAuthDb();
	const nowIso = new Date().toISOString();
	db.prepare(
		`UPDATE agent_oauth_tokens
		 SET revoked_at = ?
		 WHERE client_id = ? AND auth_method = 'local_installer' AND token_id != ? AND revoked_at = ''`
	).run(nowIso, clientId, keepTokenId);
}

export function revokeOAuthToken(input: { token?: string | null; tokenId?: string | null }): {
	revoked: boolean;
	tokenId: string | null;
} {
	const db = getOAuthDb();
	const nowIso = new Date().toISOString();
	const tokenId = (input.tokenId ?? '').trim();
	if (tokenId) {
		const res = db
			.prepare("UPDATE agent_oauth_tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at = ''")
			.run(nowIso, tokenId);
		return { revoked: res.changes > 0, tokenId: res.changes > 0 ? tokenId : null };
	}

	const raw = (input.token ?? '').trim();
	if (!raw) return { revoked: false, tokenId: null };
	const hash = sha256Hex(raw);
	const existing = db
		.prepare(
			"SELECT token_id FROM agent_oauth_tokens WHERE (access_hash = ? OR refresh_hash = ?) AND revoked_at = ''"
		)
		.get(hash, hash) as { token_id?: string } | undefined;
	if (!existing?.token_id) return { revoked: false, tokenId: null };
	db.prepare("UPDATE agent_oauth_tokens SET revoked_at = ? WHERE token_id = ? AND revoked_at = ''").run(
		nowIso,
		existing.token_id
	);
	return { revoked: true, tokenId: existing.token_id };
}

export function verifyOAuthAccessToken(bearer: string | null | undefined): VerifiedAgentToken {
	const raw = (bearer ?? '').trim();
	if (!raw || !raw.startsWith('smso_')) {
		return {
			ok: false,
			authType: 'none',
			tokenId: null,
			clientId: null,
			clientName: null,
			agentId: null,
			agentLabel: null,
			scopes: [],
			reason: 'invalid_token_format'
		};
	}

	const db = getOAuthDb();
	const hash = sha256Hex(raw);
	const row = db
		.prepare('SELECT * FROM agent_oauth_tokens WHERE access_hash = ?')
		.get(hash) as Record<string, unknown> | undefined;

	if (!row) {
		return {
			ok: false,
			authType: 'none',
			tokenId: null,
			clientId: null,
			clientName: null,
			agentId: null,
			agentLabel: null,
			scopes: [],
			reason: 'token_not_found'
		};
	}

	if (String(row.revoked_at ?? '') !== '') {
		return {
			ok: false,
			authType: 'none',
			tokenId: String(row.token_id),
			clientId: String(row.client_id),
			clientName: String(row.client_name),
			agentId: null,
			agentLabel: null,
			scopes: [],
			reason: 'token_revoked'
		};
	}

	const nowMs = Date.now();
	const nowIso = new Date(nowMs).toISOString();
	if (String(row.expires_at ?? '') < nowIso) {
		return {
			ok: false,
			authType: 'none',
			tokenId: String(row.token_id),
			clientId: String(row.client_id),
			clientName: String(row.client_name),
			agentId: null,
			agentLabel: null,
			scopes: [],
			reason: 'token_expired'
		};
	}

	const tokenId = String(row.token_id);
	const lastTouched = lastUsedTouchMap.get(tokenId) ?? 0;
	if (nowMs - lastTouched > 30_000) {
		lastUsedTouchMap.set(tokenId, nowMs);
		try {
			db.prepare('UPDATE agent_oauth_tokens SET last_used_at = ? WHERE token_id = ?').run(
				nowIso,
				tokenId
			);
		} catch {
			// non-fatal
		}
	}

	const clientId = String(row.client_id);
	const clientName = String(row.client_name);
	const scopes = normalizeRequestedScopes(String(row.scope ?? ''));

	return {
		ok: true,
		authType: 'oauth',
		tokenId,
		clientId,
		clientName,
		agentId: `oauth:${clientId}`,
		agentLabel: clientName,
		scopes
	};
}

/**
 * Unified Agent OS token verifier:
 *  1. Checks SQLite-persisted OAuth 2.1 access tokens (`smso_...`)
 *  2. Falls back to the legacy per-machine token (`sms_...`) for backwards compatibility
 */
export function verifyAnyAgentOsToken(bearer: string | null | undefined): VerifiedAgentToken {
	const raw = (bearer ?? '').trim();
	if (!raw) {
		return {
			ok: false,
			authType: 'none',
			tokenId: null,
			clientId: null,
			clientName: null,
			agentId: null,
			agentLabel: null,
			scopes: [],
			reason: 'missing_token'
		};
	}
	if (raw.startsWith('smso_')) {
		return verifyOAuthAccessToken(raw);
	}
	if (verifyAgentOsBearerToken(raw)) {
		return {
			ok: true,
			authType: 'legacy_machine_token',
			tokenId: null,
			clientId: 'local-machine-token',
			clientName: 'Local Machine Token',
			agentId: null,
			agentLabel: null,
			scopes: [...DEFAULT_OAUTH_SCOPES]
		};
	}
	return {
		ok: false,
		authType: 'none',
		tokenId: null,
		clientId: null,
		clientName: null,
		agentId: null,
		agentLabel: null,
		scopes: [],
		reason: 'invalid_token'
	};
}

export function listAuthorizedAgentTokens(): AuthorizedAgentTokenView[] {
	const db = getOAuthDb();
	const nowIso = new Date().toISOString();
	const rows = db
		.prepare(
			`SELECT token_id, client_id, client_name, scope, auth_method, created_at, expires_at, last_used_at
			 FROM agent_oauth_tokens
			 WHERE revoked_at = '' AND expires_at > ?
			 ORDER BY created_at DESC
			 LIMIT 100`
		)
		.all(nowIso) as Array<Record<string, unknown>>;

	return rows.map((row) => ({
		tokenId: String(row.token_id),
		clientId: String(row.client_id),
		clientName: String(row.client_name),
		scopes: normalizeRequestedScopes(String(row.scope ?? '')),
		authMethod:
			String(row.auth_method) === 'local_installer' ? 'local_installer' : 'oauth_pkce',
		createdAt: String(row.created_at),
		expiresAt: String(row.expires_at),
		lastUsedAt: String(row.last_used_at || '') || null
	}));
}

export function buildProtectedResourceMetadata(origin: string): Record<string, unknown> {
	const cleanOrigin = origin.replace(/\/+$/u, '');
	return {
		resource: `${cleanOrigin}/api/mcp`,
		authorization_servers: [cleanOrigin],
		bearer_methods_supported: ['header'],
		scopes_supported: [...OAUTH_SUPPORTED_SCOPES],
		resource_name: 'Showrunner Media Studio Agent OS (MCP)',
		resource_documentation: `${cleanOrigin}/?station=settings`
	};
}

export function buildAuthorizationServerMetadata(origin: string): Record<string, unknown> {
	const cleanOrigin = origin.replace(/\/+$/u, '');
	return {
		issuer: cleanOrigin,
		authorization_endpoint: `${cleanOrigin}/oauth/authorize`,
		token_endpoint: `${cleanOrigin}/api/oauth/token`,
		registration_endpoint: `${cleanOrigin}/api/oauth/register`,
		revocation_endpoint: `${cleanOrigin}/api/oauth/revoke`,
		response_types_supported: ['code'],
		response_modes_supported: ['query'],
		grant_types_supported: ['authorization_code', 'refresh_token'],
		token_endpoint_auth_methods_supported: ['none'],
		code_challenge_methods_supported: ['S256'],
		scopes_supported: [...OAUTH_SUPPORTED_SCOPES],
		service_documentation: `${cleanOrigin}/?station=settings`
	};
}
