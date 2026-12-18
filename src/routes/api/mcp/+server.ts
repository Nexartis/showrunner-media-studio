// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Live Streamable HTTP MCP Endpoint (JSON-RPC 2.0).
// Lets external agents (Antigravity, Claude Code, Cursor, Kilo, custom MCP clients)
// and internal roadmap agents control ALL Showrunner Media Studio stations,
// read real-time operator telemetry/cursor/chat signals, and co-drive the live
// desktop UI with uniform OAEI L1/L2/L3 cryptographic receipts.

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import {
	invokeStudioAction,
	listStudioMcpTools,
	type AgentCallContext
} from '$lib/server/agent-os/action-registry';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import {
	scopeAllowsAuthorityTier,
	verifyAnyAgentOsToken,
	type VerifiedAgentToken
} from '$lib/server/agent-os/oauth-store';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { requireLocalControlPlane } from '../local/_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function authenticateMcpRequest(
	request: Request,
	origin: string
): { ok: true; auth: VerifiedAgentToken } | { ok: false; response: Response } {
	const authHeader = request.headers.get('authorization') ?? '';
	const bearer = authHeader.toLowerCase().startsWith('bearer ')
		? authHeader.slice(7).trim()
		: request.headers.get('x-agent-os-token')?.trim();
	const verified = verifyAnyAgentOsToken(bearer);
	if (!verified.ok) {
		const resourceMetadataUrl = `${origin.replace(/\/+$/u, '')}/.well-known/oauth-protected-resource/api/mcp`;
		return {
			ok: false,
			response: json(
				{
					jsonrpc: '2.0',
					id: null,
					error: {
						code: -32001,
						message:
							'Unauthorized: valid Agent OS OAuth 2.1 or machine Bearer token required. Discover OAuth metadata via WWW-Authenticate.'
					}
				},
				{
					status: 401,
					headers: {
						...NO_STORE,
						'www-authenticate': `Bearer realm="showrunner-media-studio", resource_metadata="${resourceMetadataUrl}", scope="studio:read studio:codrive studio:confirm"`
					}
				}
			)
		};
	}
	return { ok: true, auth: verified };
}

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
				'mcp-protocol-version': MCP_PROTOCOL_VERSION,
				...NO_STORE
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
		{ status, headers: NO_STORE }
	);
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const authCheck = authenticateMcpRequest(event.request, event.url.origin);
	if (!authCheck.ok) return authCheck.response;
	if (!scopeAllowsAuthorityTier(authCheck.auth.scopes, 'read')) {
		return rpcError(null, -32003, 'Forbidden: OAuth token lacks required scope "studio:read".', 403);
	}
	const accept = (event.request.headers.get('accept') ?? '').toLowerCase();
	if (accept.includes('text/event-stream') && !accept.includes('application/json')) {
		return new Response('SSE stream not offered on /api/mcp; use POST JSON-RPC 2.0', {
			status: 405,
			headers: { allow: 'POST, GET', ...NO_STORE }
		});
	}
	const tools = listStudioMcpTools();
	const hub = getAgentOsHub();
	return json(
		{
			ok: true,
			name: 'showrunner-media-studio',
			version: '1.1.0',
			protocolVersion: MCP_PROTOCOL_VERSION,
			transport: 'streamable-http',
			toolCount: tools.length,
			drivingState: hub.getDrivingState(),
			agents: hub.getSnapshot().agents
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const authCheck = authenticateMcpRequest(event.request, event.url.origin);
	if (!authCheck.ok) return authCheck.response;
	const tokenAuth = authCheck.auth;

	let body: JsonRpcRequest | null;
	try {
		body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as JsonRpcRequest | null;
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return rpcError(null, -32600, err.message, err.status);
		}
		body = null;
	}

	if (!body || typeof body !== 'object' || typeof body.method !== 'string') {
		return rpcError(null, -32600, 'Invalid JSON-RPC 2.0 MCP request', 400);
	}

	const transportHeader = (event.request.headers.get('x-agent-os-transport') ?? '')
		.trim()
		.toLowerCase();
	const transport: 'http-mcp' | 'stdio-mcp' =
		transportHeader === 'stdio-mcp' ? 'stdio-mcp' : 'http-mcp';

	const clientInfoName =
		typeof body.params?.clientInfo === 'object' &&
		body.params.clientInfo !== null &&
		typeof (body.params.clientInfo as Record<string, unknown>).name === 'string'
			? String((body.params.clientInfo as Record<string, unknown>).name)
			: null;
	const rawAgentId =
		tokenAuth.agentId ||
		event.request.headers.get('x-agent-id')?.trim() ||
		clientInfoName ||
		'external-mcp-agent';
	const agentId = rawAgentId.slice(0, 64);
	const agentLabel = (
		tokenAuth.agentLabel ||
		event.request.headers.get('x-agent-label')?.trim() ||
		clientInfoName ||
		agentId
	).slice(0, 80);

	// Standard MCP Streamable HTTP: JSON-RPC notifications (no id) return 202 Accepted
	if (body.id === undefined && body.method.startsWith('notifications/')) {
		return new Response(null, { status: 202, headers: NO_STORE });
	}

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
				transport,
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
					version: '1.1.0'
				},
				instructions:
					'Showrunner Media Studio Live Agent OS. Call studio_codrive_get_state to read real-time operator telemetry (station, selected clip, player timecode, cursor location, hovered target, and live chat), studio_codrive_wait_signal to react to live operator signals, and studio_codrive_* / showrunner_* / branding_* / signal_* / compiler_* / master_* / settings_* / workflow_* tools to co-drive.'
			});
		}

		case 'notifications/initialized':
			if (body.id !== undefined) {
				return rpcResult(body.id, {});
			}
			return new Response(null, { status: 202, headers: NO_STORE });

		case 'ping':
			hub.touchAgent({ agentId, label: agentLabel, transport });
			// Strict MCP clients validate ping as EmptyResult. Activity stays in the hub.
			return rpcResult(body.id, {});

		case 'tools/list':
			hub.touchAgent({ agentId, label: agentLabel, transport });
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
			if (!scopeAllowsAuthorityTier(tokenAuth.scopes, 'read')) {
				return rpcError(
					body.id,
					-32003,
					'Forbidden: OAuth token lacks required scope "studio:read".',
					403
				);
			}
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
			const rawToolArgs = body.params?.arguments ?? {};
			if (!toolName) {
				return rpcError(body.id, -32602, 'tools/call requires params.name');
			}

			let approvedPromptId = event.request.headers.get('x-agent-os-approved-prompt')?.trim() || undefined;
			let cleanedToolArgs: unknown = rawToolArgs;
			if (rawToolArgs && typeof rawToolArgs === 'object' && !Array.isArray(rawToolArgs)) {
				const copy = { ...(rawToolArgs as Record<string, unknown>) };
				if (typeof copy._approvedPromptId === 'string' && copy._approvedPromptId.trim()) {
					approvedPromptId = copy._approvedPromptId.trim();
				}
				if ('_approvedPromptId' in copy) {
					delete copy._approvedPromptId;
				}
				cleanedToolArgs = copy;
			}

			const callCtx: AgentCallContext & { signal?: AbortSignal } = {
				agentId,
				agentLabel,
				transport,
				runtimeEnv,
				hub,
				grantedScopes: tokenAuth.scopes,
				...(approvedPromptId ? { approvedPromptId } : {}),
				signal: event.request.signal
			};

			const outcome = await invokeStudioAction(toolName, cleanedToolArgs, callCtx);

			if (outcome.awaitingApproval) {
				const approvalPayload = {
					ok: true,
					status: 'awaiting_approval',
					awaitingApproval: true,
					promptId: outcome.awaitingApproval.promptId,
					title: outcome.awaitingApproval.title,
					question: outcome.awaitingApproval.question,
					message: `Action "${toolName}" paused for human confirmation in the Studio Co-Drive rail (promptId: ${outcome.awaitingApproval.promptId}). Clicking Approve & Run in the desktop Co-Drive rail automatically executes the action and records its receipt; wait via studio_codrive_wait_signal or inspect studio_codrive_get_state for the result rather than re-invoking blindly.`,
					receipt: outcome.receipt
				};
				return rpcResult(body.id, {
					isError: false,
					structuredContent: approvalPayload,
					content: [
						{
							type: 'text',
							text: JSON.stringify(approvalPayload, null, 2)
						}
					]
				});
			}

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
