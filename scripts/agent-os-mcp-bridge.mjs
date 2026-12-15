#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Lightweight stdio-to-Streamable-HTTP MCP bridge for external stdio-only MCP
// clients (Claude Desktop, Cursor stdio, CLI harnesses). Reads the per-machine
// loopback bearer token automatically and forwards JSON-RPC 2.0 frames to the
// live running Showrunner Media Studio desktop app (`/api/mcp`).

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';

function isSafeLoopbackMcpUrl(rawUrl) {
	try {
		const parsed = new URL(String(rawUrl || '').trim());
		if (parsed.protocol !== 'http:') return false;
		if (parsed.username || parsed.password) return false;
		const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
		return host === '127.0.0.1' || host === 'localhost' || host === '::1';
	} catch {
		return false;
	}
}

function readOwnerPrivateFileText(filePath, options = {}) {
	const requireMode0600 = options.requireMode0600 === true;
	const maxBytes = options.maxBytes ?? 64 * 1024;
	let fd;
	try {
		const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0);
		fd = fs.openSync(filePath, flags);
		const st = fs.fstatSync(fd);
		if (!st.isFile() || st.size <= 0 || st.size > maxBytes) return null;
		if (process.platform !== 'win32') {
			const uid = typeof process.getuid === 'function' ? process.getuid() : null;
			if (uid !== null && st.uid !== uid) return null;
			if (requireMode0600 && (st.mode & 0o077) !== 0) return null;
		}
		return fs.readFileSync(fd, 'utf8');
	} catch {
		return null;
	} finally {
		if (fd !== undefined) {
			try {
				fs.closeSync(fd);
			} catch {
				// ignore close error
			}
		}
	}
}

function isTrustedTokenPath(candidatePath, trustedRoots) {
	if (typeof candidatePath !== 'string' || !candidatePath.trim()) return false;
	const resolved = path.resolve(candidatePath.trim());
	if (path.basename(resolved) !== 'agent-os-token') return false;
	return trustedRoots.some((root) => {
		const base = path.resolve(root);
		const rel = path.relative(base, resolved);
		return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
	});
}

function getDataHome() {
	const xdgData = process.env.XDG_DATA_HOME?.trim();
	return xdgData && xdgData.length > 0 ? xdgData : path.join(os.homedir(), '.local', 'share');
}

function readDesktopLock() {
	const dataHome = getDataHome();
	const lockCandidates = [
		path.join(dataHome, 'showrunner-mediastudio', 'data', 'media-studio-desktop.lock.json'),
		path.join(os.homedir(), 'Library', 'Application Support', 'Showrunner Media Studio', 'media-studio-desktop.lock.json'),
		path.join(process.cwd(), '.ozzydev', 'media-studio-desktop.lock.json')
	];
	for (const candidate of lockCandidates) {
		try {
			const raw = readOwnerPrivateFileText(candidate, { requireMode0600: true, maxBytes: 16 * 1024 });
			if (!raw) continue;
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === 'object') return parsed;
		} catch {
			// Ignore invalid lockfiles
		}
	}
	return null;
}

const desktopLock = readDesktopLock();
const lockMcpCandidate =
	desktopLock?.mcpUrl ||
	(desktopLock?.runtimeOrigin ? `${String(desktopLock.runtimeOrigin).replace(/\/+$/u, '')}/api/mcp` : '');
const liveUrl = (
	process.env.MEDIA_STUDIO_LIVE_URL ||
	(isSafeLoopbackMcpUrl(lockMcpCandidate) ? lockMcpCandidate : '') ||
	'http://127.0.0.1:5191/api/mcp'
).trim();
const agentId = (process.env.MEDIA_STUDIO_AGENT_ID || 'stdio-bridge').trim();
const agentLabel = (process.env.MEDIA_STUDIO_AGENT_LABEL || 'External MCP (stdio)').trim();
const FETCH_TIMEOUT_MS = 300_000;

function resolveToken() {
	if (process.env.MEDIA_STUDIO_AGENT_OS_TOKEN?.trim()) {
		return process.env.MEDIA_STUDIO_AGENT_OS_TOKEN.trim();
	}
	if (process.env.MEDIA_STUDIO_MCP_TOKEN?.trim()) {
		return process.env.MEDIA_STUDIO_MCP_TOKEN.trim();
	}
	const dataHome = getDataHome();
	const trustedTokenRoots = [
		process.env.MEDIA_STUDIO_AGENT_OS_DIR,
		process.env.MEDIA_STUDIO_DATA_DIR,
		path.join(dataHome, 'showrunner-mediastudio'),
		path.join(dataHome, 'showrunner-media-studio'),
		path.join(os.homedir(), 'Library', 'Application Support', 'Showrunner Media Studio'),
		path.join(os.homedir(), 'Library', 'Application Support', 'showrunner-media-studio'),
		path.join(process.cwd(), '.media-studio'),
		path.join(process.cwd(), '.showrunner-studio')
	].filter(Boolean);
	const validLockTokenPath =
		desktopLock?.tokenPath && isTrustedTokenPath(desktopLock.tokenPath, trustedTokenRoots)
			? path.resolve(desktopLock.tokenPath)
			: null;
	const candidates = [
		process.env.MEDIA_STUDIO_AGENT_OS_DIR &&
			path.join(process.env.MEDIA_STUDIO_AGENT_OS_DIR, 'agent-os-token'),
		process.env.MEDIA_STUDIO_DATA_DIR &&
			path.join(process.env.MEDIA_STUDIO_DATA_DIR, 'agent-os-token'),
		validLockTokenPath,
		path.join(dataHome, 'showrunner-mediastudio', 'data', 'agent-os-token'),
		path.join(process.cwd(), '.media-studio', 'agent-os-token'),
		path.join(
			os.homedir(),
			'Library',
			'Application Support',
			'Showrunner Media Studio',
			'agent-os-token'
		),
		path.join(os.homedir(), '.showrunner-studio', 'agent-os-token'),
		path.join(
			os.homedir(),
			'Library',
			'Application Support',
			'showrunner-media-studio',
			'agent-os-token'
		),
		path.join(dataHome, 'showrunner-media-studio', 'agent-os-token'),
		path.join(process.cwd(), '.showrunner-studio', 'agent-os-token')
	].filter(Boolean);
	for (const candidate of candidates) {
		const raw = readOwnerPrivateFileText(candidate, { requireMode0600: true, maxBytes: 4096 });
		if (raw && raw.trim().length >= 24) return raw.trim();
	}
	return '';
}

function writeRpcError(id, code, message) {
	if (id === undefined) return;
	process.stdout.write(
		`${JSON.stringify({
			jsonrpc: '2.0',
			id,
			error: { code, message }
		})}\n`
	);
}

function summarizeNonJsonBody(raw) {
	return raw.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240);
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
	let parsed;
	try {
		const trimmed = line.trim();
		if (!trimmed) return;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			return;
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;

		const token = resolveToken();
		if (!token) {
			writeRpcError(
				parsed.id,
				-32001,
				'agent_os_token_missing: launch Showrunner Media Studio first or set MEDIA_STUDIO_AGENT_OS_TOKEN'
			);
			return;
		}

		try {
			const res = await fetch(liveUrl, {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					accept: 'application/json',
					authorization: `Bearer ${token}`,
					'x-agent-os-transport': 'stdio-mcp',
					'x-agent-id': agentId,
					'x-agent-label': agentLabel
				},
				signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
				body: trimmed
			});
			const text = await res.text();
			if (parsed.id === undefined) return;

			let jsonBody = null;
			if (text.trim()) {
				try {
					jsonBody = JSON.parse(text);
				} catch {
					jsonBody = null;
				}
			}

			const isValidRpcFrame =
				jsonBody &&
				typeof jsonBody === 'object' &&
				jsonBody.jsonrpc === '2.0' &&
				('result' in jsonBody || 'error' in jsonBody);

			if (!res.ok) {
				if (isValidRpcFrame) {
					const frame = { ...jsonBody, id: jsonBody.id ?? parsed.id };
					process.stdout.write(`${JSON.stringify(frame)}\n`);
				} else {
					const detail = summarizeNonJsonBody(text) || res.statusText || 'Upstream HTTP error';
					writeRpcError(parsed.id, -32000, `HTTP ${res.status}: ${detail}`);
				}
				return;
			}

			if (!text.trim()) {
				writeRpcError(parsed.id, -32000, 'Empty response from /api/mcp');
				return;
			}

			if (isValidRpcFrame) {
				process.stdout.write(`${JSON.stringify(jsonBody)}\n`);
			} else {
				const detail = summarizeNonJsonBody(text) || 'Non-JSON-RPC response from /api/mcp';
				writeRpcError(parsed.id, -32000, `Invalid MCP response: ${detail}`);
			}
		} catch (err) {
			writeRpcError(
				parsed.id,
				-32002,
				`agent_os_live_unreachable: ${err instanceof Error ? err.message : String(err)}`
			);
		}
	} catch (err) {
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.id !== undefined) {
			writeRpcError(
				parsed.id,
				-32000,
				`agent_os_bridge_error: ${err instanceof Error ? err.message : String(err)}`
			);
		}
	}
});
