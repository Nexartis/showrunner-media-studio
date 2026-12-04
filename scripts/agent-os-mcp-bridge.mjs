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

function resolveToken() {
	if (process.env.MEDIA_STUDIO_MCP_TOKEN) return process.env.MEDIA_STUDIO_MCP_TOKEN.trim();
	const candidates = [
		process.env.MEDIA_STUDIO_DATA_DIR && path.join(process.env.MEDIA_STUDIO_DATA_DIR, 'agent-os-token'),
		path.join(os.homedir(), 'Library', 'Application Support', 'Showrunner Media Studio', 'agent-os-token'),
		path.join(os.homedir(), 'Library', 'Application Support', 'showrunner-media-studio', 'agent-os-token'),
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

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on('line', async (line) => {
	const trimmed = line.trim();
	if (!trimmed) return;
	let parsed;
	try {
		parsed = JSON.parse(trimmed);
	} catch {
		return;
	}
	const token = resolveToken();
	if (!token) {
		if (parsed.id !== undefined) {
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: '2.0',
					id: parsed.id,
					error: {
						code: -32001,
						message:
							'agent_os_token_missing: launch Showrunner Media Studio first or set MEDIA_STUDIO_MCP_TOKEN'
					}
				})}\n`
			);
		}
		return;
	}

	try {
		const res = await fetch(liveUrl, {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				accept: 'application/json',
				authorization: `Bearer ${token}`,
				'x-agent-id': agentId,
				'x-agent-label': agentLabel
			},
			body: trimmed
		});
		const text = await res.text();
		if (text.trim() && parsed.id !== undefined) {
			process.stdout.write(`${text.trim()}\n`);
		}
	} catch (err) {
		if (parsed.id !== undefined) {
			process.stdout.write(
				`${JSON.stringify({
					jsonrpc: '2.0',
					id: parsed.id,
					error: {
						code: -32002,
						message: `agent_os_live_unreachable: ${err instanceof Error ? err.message : String(err)}`
					}
				})}\n`
			);
		}
	}
});
