// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// 1-Click Local Desktop Agent Auto-Installers & Deep Links.
// Detects installed MCP-capable desktop/CLI agents (Claude Desktop, Claude Code,
// Cursor, Antigravity, Windsurf, VS Code Copilot, plus universal OAuth 2.1 clients
// like ChatGPT), mints per-agent revocable OAuth tokens, and atomically merges
// ONLY the `showrunner-media-studio` entry with `.bak` backup preservation.

import { randomBytes } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	realpathSync,
	renameSync,
	writeFileSync
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
	DEFAULT_OAUTH_SCOPES,
	listAuthorizedAgentTokens,
	mintLocalConnectorToken,
	revokeOAuthToken,
	revokePriorLocalConnectorTokens,
	type AgentOAuthScope
} from './oauth-store';

export type AgentConnectorId =
	| 'claude-desktop'
	| 'claude-code'
	| 'gemini-cli'
	| 'openai-codex'
	| 'cursor'
	| 'antigravity'
	| 'windsurf'
	| 'vscode-copilot'
	| 'chatgpt';

export interface AgentConnectorView {
	id: AgentConnectorId;
	name: string;
	tagline: string;
	category: 'desktop_app' | 'ide' | 'cli' | 'web_oauth';
	detected: boolean;
	configured: boolean;
	activeTokenId: string | null;
	configPath: string | null;
	supportsOneClickInstall: boolean;
	supportsOAuthDiscovery: boolean;
	supportsDeepLink: boolean;
	deepLinkUrl: string | null;
	cliCommand: string | null;
	restartHint: string;
	mcpUrl: string;
}

interface ConnectorSpec {
	id: AgentConnectorId;
	name: string;
	tagline: string;
	category: 'desktop_app' | 'ide' | 'cli' | 'web_oauth';
	configPath: (home: string) => string | null;
	detectPaths: (home: string) => string[];
	rootKey: 'mcpServers' | 'servers' | 'toml_mcp_servers' | null;
	entryFormat:
		| 'http_type'
		| 'http_url'
		| 'gemini_http_url'
		| 'server_url'
		| 'mcp_remote_stdio'
		| 'codex_toml'
		| 'oauth_url_only';
	supportsOAuthDiscovery: boolean;
	supportsDeepLink: boolean;
	restartHint: string;
}

const SERVER_KEY = 'showrunner-media-studio';

const CONNECTOR_SPECS: readonly ConnectorSpec[] = [
	{
		id: 'cursor',
		name: 'Cursor',
		tagline: '1-click deep link or auto-write to ~/.cursor/mcp.json',
		category: 'ide',
		configPath: (h) => join(h, '.cursor', 'mcp.json'),
		detectPaths: (h) => ['/Applications/Cursor.app', join(h, '.cursor')],
		rootKey: 'mcpServers',
		entryFormat: 'http_url',
		supportsOAuthDiscovery: true,
		supportsDeepLink: true,
		restartHint: 'Cursor picks up MCP config immediately or via MCP panel Refresh.'
	},
	{
		id: 'claude-code',
		name: 'Claude Code',
		tagline: 'Auto-install into ~/.claude.json or run OAuth 2.1 `claude mcp add`',
		category: 'cli',
		configPath: (h) => join(h, '.claude.json'),
		detectPaths: (h) => [join(h, '.claude'), join(h, '.claude.json')],
		rootKey: 'mcpServers',
		entryFormat: 'http_type',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Start a new `claude` session or run `/mcp` to see Showrunner Media Studio.'
	},
	{
		id: 'gemini-cli',
		name: 'Google Gemini CLI',
		tagline: 'Auto-install into ~/.gemini/settings.json (`httpUrl`) or run `gemini mcp add`',
		category: 'cli',
		configPath: (h) => join(h, '.gemini', 'settings.json'),
		detectPaths: (h) => [join(h, '.gemini'), join(h, '.gemini', 'settings.json')],
		rootKey: 'mcpServers',
		entryFormat: 'gemini_http_url',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Start a new `gemini` CLI session or run `/mcp` to use Showrunner Media Studio.'
	},
	{
		id: 'openai-codex',
		name: 'OpenAI Codex CLI',
		tagline: 'Auto-install into ~/.codex/config.toml or run `codex mcp add`',
		category: 'cli',
		configPath: (h) => join(h, '.codex', 'config.toml'),
		detectPaths: (h) => [join(h, '.codex'), join(h, '.codex', 'config.toml')],
		rootKey: 'toml_mcp_servers',
		entryFormat: 'codex_toml',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Start a new `codex` session to load Showrunner Media Studio.'
	},
	{
		id: 'claude-desktop',
		name: 'Claude Desktop',
		tagline: 'Auto-installs scoped bridge into claude_desktop_config.json',
		category: 'desktop_app',
		configPath: (h) =>
			join(h, 'Library', 'Application Support', 'Claude', 'claude_desktop_config.json'),
		detectPaths: (h) => [
			'/Applications/Claude.app',
			join(h, 'Library', 'Application Support', 'Claude')
		],
		rootKey: 'mcpServers',
		entryFormat: 'mcp_remote_stdio',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Quit and reopen Claude Desktop so it loads Showrunner Media Studio.'
	},
	{
		id: 'antigravity',
		name: 'Antigravity',
		tagline: 'Auto-installs directly into ~/.gemini/antigravity/mcp_config.json',
		category: 'ide',
		configPath: (h) => join(h, '.gemini', 'antigravity', 'mcp_config.json'),
		detectPaths: (h) => [join(h, '.gemini', 'antigravity')],
		rootKey: 'mcpServers',
		entryFormat: 'server_url',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Refresh MCP servers in Antigravity or open a new session.'
	},
	{
		id: 'windsurf',
		name: 'Windsurf',
		tagline: 'Auto-installs into ~/.codeium/windsurf/mcp_config.json',
		category: 'ide',
		configPath: (h) => join(h, '.codeium', 'windsurf', 'mcp_config.json'),
		detectPaths: (h) => ['/Applications/Windsurf.app', join(h, '.codeium', 'windsurf')],
		rootKey: 'mcpServers',
		entryFormat: 'server_url',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Reload MCP tools in Windsurf Cascade settings.'
	},
	{
		id: 'vscode-copilot',
		name: 'VS Code Copilot',
		tagline: 'Auto-installs into VS Code User mcp.json with scoped OAuth token',
		category: 'ide',
		configPath: (h) => join(h, 'Library', 'Application Support', 'Code', 'User', 'mcp.json'),
		detectPaths: (h) => [
			'/Applications/Visual Studio Code.app',
			join(h, 'Library', 'Application Support', 'Code')
		],
		rootKey: 'servers',
		entryFormat: 'http_type',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint: 'Reload VS Code window or start the server in Copilot Agent mode.'
	},
	{
		id: 'chatgpt',
		name: 'Any OAuth 2.1 MCP Client',
		tagline: 'Standards-compliant OAuth 2.1 + PKCE + DCR for local MCP hosts (or remote hosts via tunnel)',
		category: 'web_oauth',
		configPath: () => null,
		detectPaths: () => [],
		rootKey: null,
		entryFormat: 'oauth_url_only',
		supportsOAuthDiscovery: true,
		supportsDeepLink: false,
		restartHint:
			'Paste the MCP URL into any local OAuth 2.1 MCP host — Showrunner opens a 1-click Approve screen.'
	}
];

function buildServerEntry(
	format: ConnectorSpec['entryFormat'],
	mcpUrl: string,
	accessToken: string
): Record<string, unknown> {
	const authHeader = `Bearer ${accessToken}`;
	if (format === 'http_type') {
		return {
			type: 'http',
			url: mcpUrl,
			headers: {
				Authorization: authHeader
			}
		};
	}
	if (format === 'gemini_http_url') {
		return {
			httpUrl: mcpUrl,
			headers: {
				Authorization: authHeader
			}
		};
	}
	if (format === 'server_url') {
		return {
			serverUrl: mcpUrl,
			headers: {
				Authorization: authHeader
			}
		};
	}
	if (format === 'mcp_remote_stdio') {
		return {
			command: 'npx',
			args: [
				'-y',
				'mcp-remote@0.1.18',
				mcpUrl,
				'--allow-http',
				'--header',
				'Authorization:${SHOWRUNNER_MCP_AUTH}'
			],
			env: {
				SHOWRUNNER_MCP_AUTH: authHeader
			}
		};
	}
	return {
		url: mcpUrl,
		headers: {
			Authorization: authHeader
		}
	};
}

export function buildCursorDeepLink(mcpUrl: string, accessToken?: string): string {
	const cfg = accessToken
		? { url: mcpUrl, headers: { Authorization: `Bearer ${accessToken}` } }
		: { url: mcpUrl };
	const encoded = Buffer.from(JSON.stringify(cfg), 'utf8').toString('base64');
	return `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(SERVER_KEY)}&config=${encodeURIComponent(encoded)}`;
}

function escapeTomlString(value: string): string {
	return value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"');
}

function buildCodexTomlBlock(mcpUrl: string, accessToken: string): string {
	return [
		`[mcp_servers."${SERVER_KEY}"]`,
		`url = "${escapeTomlString(mcpUrl)}"`,
		`http_headers = { Authorization = "Bearer ${escapeTomlString(accessToken)}" }`
	].join('\n');
}

function upsertCodexTomlConfig(existingRaw: string, mcpUrl: string, accessToken: string): string {
	const block = buildCodexTomlBlock(mcpUrl, accessToken);
	const lines = existingRaw ? existingRaw.split(/\r?\n/u) : [];
	const out: string[] = [];
	let skipping = false;
	for (const line of lines) {
		const trimmed = line.trim();
		if (trimmed.startsWith('[')) {
			const isTargetHeader =
				trimmed === `[mcp_servers."${SERVER_KEY}"]` ||
				trimmed === `[mcp_servers.${SERVER_KEY}]` ||
				trimmed.startsWith(`[mcp_servers."${SERVER_KEY}".`) ||
				trimmed.startsWith(`[mcp_servers.${SERVER_KEY}.`);
			skipping = isTargetHeader;
			if (skipping) continue;
		}
		if (!skipping) {
			out.push(line);
		}
	}
	while (out.length > 0 && out[out.length - 1].trim() === '') {
		out.pop();
	}
	if (out.length > 0) out.push('');
	out.push(block, '');
	return out.join('\n');
}

function checkConfigured(
	filePath: string | null,
	rootKey: 'mcpServers' | 'servers' | 'toml_mcp_servers' | null
): boolean {
	if (!filePath || !rootKey || !existsSync(filePath)) return false;
	try {
		const raw = readFileSync(filePath, 'utf8');
		if (rootKey === 'toml_mcp_servers') {
			return (
				raw.includes(`[mcp_servers."${SERVER_KEY}"]`) ||
				raw.includes(`[mcp_servers.${SERVER_KEY}]`)
			);
		}
		const parsed = JSON.parse(raw) as Record<string, unknown>;
		const section = parsed?.[rootKey];
		return Boolean(
			section && typeof section === 'object' && !Array.isArray(section) && SERVER_KEY in section
		);
	} catch {
		return false;
	}
}

export function listAgentConnectors(
	origin: string,
	customHomeDir?: string
): AgentConnectorView[] {
	const home = customHomeDir ?? homedir();
	const mcpUrl = `${origin.replace(/\/+$/u, '')}/api/mcp`;
	const activeTokens = listAuthorizedAgentTokens();
	const tokenByClient = new Map<string, string>();
	for (const tok of activeTokens) {
		if (!tokenByClient.has(tok.clientId)) {
			tokenByClient.set(tok.clientId, tok.tokenId);
		}
	}

	return CONNECTOR_SPECS.map((spec) => {
		const cfgPath = spec.configPath(home);
		const detected =
			spec.detectPaths.length === 0
				? true
				: spec.detectPaths(home).some((p) => existsSync(p));
		const configured = checkConfigured(cfgPath, spec.rootKey);
		const cliCommand =
			spec.id === 'claude-code'
				? `claude mcp add --transport http ${SERVER_KEY} ${mcpUrl}`
				: spec.id === 'gemini-cli'
					? `gemini mcp add --transport http ${SERVER_KEY} ${mcpUrl}`
					: spec.id === 'openai-codex'
						? `codex mcp add ${SERVER_KEY} --url ${mcpUrl}`
						: null;

		return {
			id: spec.id,
			name: spec.name,
			tagline: spec.tagline,
			category: spec.category,
			detected,
			configured,
			activeTokenId: tokenByClient.get(spec.id) ?? null,
			configPath: cfgPath,
			supportsOneClickInstall: Boolean(cfgPath && spec.rootKey),
			supportsOAuthDiscovery: spec.supportsOAuthDiscovery,
			supportsDeepLink: spec.supportsDeepLink,
			deepLinkUrl: spec.supportsDeepLink ? buildCursorDeepLink(mcpUrl) : null,
			cliCommand,
			restartHint: spec.restartHint,
			mcpUrl
		};
	});
}

export interface InstallConnectorResult {
	ok: boolean;
	connectorId: AgentConnectorId;
	connectorName: string;
	configPath?: string;
	backupPath?: string | null;
	tokenId?: string;
	deepLinkUrl?: string | null;
	cliCommand?: string | null;
	restartHint?: string;
	error?: string;
}

/**
 * 1-Click Local Agent Installer:
 *  - Mints a fresh revocable SQLite-tracked OAuth token (`smso_...`) scoped to the agent
 *  - Creates a `.bak` backup of the agent's existing config JSON if present
 *  - Atomically merges ONLY `showrunner-media-studio`, preserving every other entry
 */
export function installLocalAgentConnector(
	connectorId: AgentConnectorId,
	origin: string,
	options: {
		scopes?: readonly AgentOAuthScope[];
		customHomeDir?: string;
	} = {}
): InstallConnectorResult {
	const spec = CONNECTOR_SPECS.find((s) => s.id === connectorId);
	if (!spec) {
		return {
			ok: false,
			connectorId,
			connectorName: connectorId,
			error: `Unknown agent connector: ${connectorId}`
		};
	}

	const home = options.customHomeDir ?? homedir();
	const cfgPath = spec.configPath(home);
	const mcpUrl = `${origin.replace(/\/+$/u, '')}/api/mcp`;

	if (!cfgPath || !spec.rootKey) {
		return {
			ok: false,
			connectorId,
			connectorName: spec.name,
			error: `${spec.name} connects directly via OAuth 2.1 discovery URL (${mcpUrl}).`
		};
	}

	let resolvedCfgPath = cfgPath;
	let existing: Record<string, unknown> = {};
	let existingRawText: string | null = null;
	let backupPath: string | null = null;

	if (existsSync(cfgPath)) {
		try {
			if (lstatSync(cfgPath).isSymbolicLink()) {
				resolvedCfgPath = realpathSync(cfgPath);
			}
		} catch {
			resolvedCfgPath = cfgPath;
		}
		try {
			existingRawText = readFileSync(resolvedCfgPath, 'utf8');
			if (spec.rootKey !== 'toml_mcp_servers') {
				const raw = existingRawText.trim();
				if (raw) {
					const parsed = JSON.parse(raw);
					if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
						return {
							ok: false,
							connectorId,
							connectorName: spec.name,
							configPath: cfgPath,
							error: `Existing config file ${cfgPath} is not a JSON object; refusing to overwrite.`
						};
					}
					existing = parsed as Record<string, unknown>;
				}
			}
		} catch (err) {
			return {
				ok: false,
				connectorId,
				connectorName: spec.name,
				configPath: cfgPath,
				error: `Existing config file ${cfgPath} contains invalid JSON; fix it before auto-installing (${err instanceof Error ? err.message : String(err)}).`
			};
		}
	}

	// Mint the new token WITHOUT revoking prior tokens yet — only rotate after disk write succeeds.
	const minted = mintLocalConnectorToken({
		clientId: spec.id,
		clientName: spec.name,
		scopes: options.scopes && options.scopes.length > 0 ? options.scopes : DEFAULT_OAUTH_SCOPES,
		revokeExisting: false
	});

	let outputText: string;
	if (spec.rootKey === 'toml_mcp_servers') {
		outputText = upsertCodexTomlConfig(existingRawText ?? '', mcpUrl, minted.access_token);
	} else {
		const existingSection =
			existing[spec.rootKey] &&
			typeof existing[spec.rootKey] === 'object' &&
			!Array.isArray(existing[spec.rootKey])
				? ({ ...(existing[spec.rootKey] as Record<string, unknown>) } as Record<string, unknown>)
				: {};

		existingSection[SERVER_KEY] = buildServerEntry(spec.entryFormat, mcpUrl, minted.access_token);

		const merged: Record<string, unknown> = {
			...existing,
			[spec.rootKey]: existingSection
		};
		outputText = `${JSON.stringify(merged, null, 2)}\n`;
	}

	try {
		mkdirSync(dirname(resolvedCfgPath), { recursive: true, mode: 0o700 });
		if (existingRawText !== null) {
			backupPath = `${resolvedCfgPath}.showrunner.bak`;
			try {
				const bakTmp = `${backupPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
				writeFileSync(bakTmp, existingRawText, { mode: 0o600 });
				chmodSync(bakTmp, 0o600);
				renameSync(bakTmp, backupPath);
			} catch {
				backupPath = null;
			}
		}
		const tmp = `${resolvedCfgPath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
		writeFileSync(tmp, outputText, { mode: 0o600 });
		chmodSync(tmp, 0o600);
		renameSync(tmp, resolvedCfgPath);
	} catch (err) {
		// Roll back the newly minted orphan token; previous working connector remains intact.
		revokeOAuthToken({ tokenId: minted.tokenId });
		return {
			ok: false,
			connectorId,
			connectorName: spec.name,
			configPath: cfgPath,
			error: `Failed to write ${cfgPath}: ${err instanceof Error ? err.message : String(err)}`
		};
	}

	// Disk write succeeded — cleanly revoke any prior local_installer tokens for this client.
	revokePriorLocalConnectorTokens(spec.id, minted.tokenId);

	return {
		ok: true,
		connectorId: spec.id,
		connectorName: spec.name,
		configPath: cfgPath,
		backupPath,
		tokenId: minted.tokenId,
		// Deep link stays tokenless so Cursor uses OAuth 2.1 discovery and raw tokens never leak in API JSON.
		deepLinkUrl: spec.supportsDeepLink ? buildCursorDeepLink(mcpUrl) : null,
		cliCommand:
			spec.id === 'claude-code'
				? `claude mcp add --transport http ${SERVER_KEY} ${mcpUrl}`
				: spec.id === 'gemini-cli'
					? `gemini mcp add --transport http ${SERVER_KEY} ${mcpUrl}`
					: spec.id === 'openai-codex'
						? `codex mcp add ${SERVER_KEY} --url ${mcpUrl}`
						: null,
		restartHint: spec.restartHint
	};
}
