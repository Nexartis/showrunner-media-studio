#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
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

const liveUrl = (process.env.MEDIA_STUDIO_LIVE_URL || 'http://127.0.0.1:5191/api/mcp').trim();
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
	const candidates = [
		process.env.MEDIA_STUDIO_AGENT_OS_DIR &&
			path.join(process.env.MEDIA_STUDIO_AGENT_OS_DIR, 'agent-os-token'),
		process.env.MEDIA_STUDIO_DATA_DIR &&
			path.join(process.env.MEDIA_STUDIO_DATA_DIR, 'agent-os-token'),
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
		path.join(os.homedir(), '.local', 'share', 'showrunner-media-studio', 'agent-os-token'),
		path.join(process.cwd(), '.showrunner-studio', 'agent-os-token')
	].filter(Boolean);
	for (const candidate of candidates) {
		try {
			if (fs.existsSync(candidate)) {
				const raw = fs.readFileSync(candidate, 'utf8').trim();
				if (raw.length >= 24) return raw;
			}
		} catch {
			// continue searching
		}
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
