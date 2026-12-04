// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Live Streamable HTTP MCP Endpoint (JSON-RPC 2.0).
// Lets external agents (Antigravity, Claude Code, Cursor, Kilo, custom MCP clients)
// and internal roadmap agents control ALL 7 Showrunner Media Studio stations,
// read real-time operator telemetry/cursor/chat signals, and co-drive the live
// desktop UI with uniform OAEI L1/L2/L3 cryptographic receipts.

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { invokeStudioAction, listStudioMcpTools } from '$lib/server/agent-os/action-registry';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { requireLocalControlPlane } from '../local/_control-plane';

const MCP_PROTOCOL_VERSION = '2025-03-26';

interface JsonRpcRequest {
	jsonrpc?: string;
	id?: string | number | null;
	method?: string;
	params?: Record<string, unknown>;
}

function rpcResult(id: string | number | null | undefined, result: unknown): Response {
	return json(
		{
			jsonrpc: '2.0',
			id: id ?? null,
			result
		},
		{
			headers: {
				'mcp-protocol-version': MCP_PROTOCOL_VERSION
			}
		}
	);
}

function rpcError(
	id: string | number | null | undefined,
	code: number,
	message: string,
	status = 200
): Response {
	return json(
		{
			jsonrpc: '2.0',
			id: id ?? null,
			error: { code, message }
		},
		{ status }
	);
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const tools = listStudioMcpTools();
	const hub = getAgentOsHub();
	return json({
		ok: true,
		name: 'showrunner-media-studio',
		version: '1.0.0',
		protocolVersion: MCP_PROTOCOL_VERSION,
		transport: 'streamable-http',
		toolCount: tools.length,
		drivingState: hub.getDrivingState(),
		agents: hub.getSnapshot().agents
	});
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const body = (await event.request.json().catch(() => null)) as JsonRpcRequest | null;
	if (!body || typeof body !== 'object' || typeof body.method !== 'string') {
		return rpcError(null, -32600, 'Invalid JSON-RPC 2.0 MCP request', 400);
	}

	const agentId =
		event.request.headers.get('x-agent-id')?.trim() ||
		(typeof body.params?.clientInfo === 'object' &&
		body.params.clientInfo !== null &&
		typeof (body.params.clientInfo as Record<string, unknown>).name === 'string'
			? String((body.params.clientInfo as Record<string, unknown>).name)
			: 'external-mcp-agent');
	const agentLabel = event.request.headers.get('x-agent-label')?.trim() || agentId;

	const hub = getAgentOsHub();
	const runtimeEnv = { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<
		string,
		unknown
	>;

	switch (body.method) {
		case 'initialize': {
			hub.touchAgent({
				agentId,
				label: agentLabel,
				transport: 'http-mcp',
				status: 'idle',
				currentAction: null
			});
			return rpcResult(body.id, {
				protocolVersion: MCP_PROTOCOL_VERSION,
				capabilities: {
					tools: { listChanged: false },
					resources: { subscribe: false, listChanged: false }
				},
				serverInfo: {
					name: 'showrunner-media-studio-agent-os',
					version: '1.0.0'
				},
				instructions:
					'Showrunner Media Studio Live Agent OS. Call studio_codrive_get_state to read real-time operator telemetry (station, selected clip, player timecode, cursor location, hovered target, and live chat), studio_codrive_wait_signal to react to live operator signals, and studio_codrive_* / showrunner_* / branding_* / signal_* tools to co-drive.'
			});
		}

		case 'notifications/initialized':
			return new Response(null, { status: 202 });

		case 'ping':
			hub.touchAgent({ agentId, label: agentLabel, transport: 'http-mcp' });
			return rpcResult(body.id, { ok: true, at: new Date().toISOString() });

		case 'tools/list':
			hub.touchAgent({ agentId, label: agentLabel, transport: 'http-mcp' });
			return rpcResult(body.id, { tools: listStudioMcpTools() });

		case 'resources/list':
			return rpcResult(body.id, {
				resources: [
					{
						uri: 'studio://codrive/state',
						name: 'Live Operator Telemetry & Co-Drive State',
						description:
							'Current station, selected video/clip, player timecode, cursor coordinates, hovered element, recent gestures, driving mode, and Co-Drive chat.',
						mimeType: 'application/json'
					},
					{
						uri: 'studio://codrive/receipts',
						name: 'Recent OAEI Action Receipts',
						description: 'Durable L1/L2/L3 receipts for recent agent actions.',
						mimeType: 'application/json'
					}
				]
			});

		case 'resources/read': {
			const uri = typeof body.params?.uri === 'string' ? body.params.uri : '';
			const snap = hub.getSnapshot();
			if (uri === 'studio://codrive/state') {
				return rpcResult(body.id, {
					contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(snap, null, 2) }]
				});
			}
			if (uri === 'studio://codrive/receipts') {
				return rpcResult(body.id, {
					contents: [
						{
							uri,
							mimeType: 'application/json',
							text: JSON.stringify(snap.recentReceipts, null, 2)
						}
					]
				});
			}
			return rpcError(body.id, -32602, `Unknown resource URI: ${uri}`);
		}

		case 'tools/call': {
			const toolName = typeof body.params?.name === 'string' ? body.params.name : '';
			const toolArgs = body.params?.arguments ?? {};
			if (!toolName) {
				return rpcError(body.id, -32602, 'tools/call requires params.name');
			}
			const outcome = await invokeStudioAction(toolName, toolArgs, {
				agentId,
				agentLabel,
				transport: 'http-mcp',
				runtimeEnv,
				hub
			});
			return rpcResult(body.id, {
				isError: !outcome.ok,
				structuredContent: outcome,
				content: [
					{
						type: 'text',
						text: JSON.stringify(outcome, null, 2)
					}
				]
			});
		}

		default:
			return rpcError(body.id, -32601, `Method not found: ${body.method}`);
	}
};
