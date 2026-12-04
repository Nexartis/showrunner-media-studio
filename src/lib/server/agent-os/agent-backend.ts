// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Configurable Agent OS LLM Backend (Google Gemini + OpenRouter + Local Director
// + External MCP). Persists per-machine API keys securely (mode 0600) and drives
// multi-turn tool calling directly over the Unified Studio Action Registry so
// internal Co-Drive agents and external MCP agents share one OAEI control plane.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
	invokeStudioAction,
	listStudioMcpTools,
	type AgentCallContext
} from './action-registry';
import { agentOsDataDir, getAgentOsHub, type AgentOsSessionHub } from './session-hub';
import type { AgentChatEntry, OaeiReceiptEnvelope } from './types';

export type AgentBackendProvider = 'gemini' | 'openrouter' | 'local' | 'external';

export interface AgentBackendModelOption {
	id: string;
	label: string;
	note: string;
}

export const GEMINI_MODELS: readonly AgentBackendModelOption[] = [
	{
		id: 'gemini-2.5-flash',
		label: 'Gemini 2.5 Flash',
		note: 'Recommended — fast tool calling & live co-driving'
	},
	{
		id: 'gemini-2.5-pro',
		label: 'Gemini 2.5 Pro',
		note: 'Deep multi-step reasoning & research'
	},
	{
		id: 'gemini-2.0-flash',
		label: 'Gemini 2.0 Flash',
		note: 'Ultra-low-latency classic Flash'
	}
];

export const OPENROUTER_MODELS: readonly AgentBackendModelOption[] = [
	{
		id: 'google/gemini-2.5-flash',
		label: 'Google: Gemini 2.5 Flash',
		note: 'Fast co-driving via OpenRouter'
	},
	{
		id: 'google/gemini-2.5-pro',
		label: 'Google: Gemini 2.5 Pro',
		note: 'Deep reasoning via OpenRouter'
	},
	{
		id: 'anthropic/claude-sonnet-4',
		label: 'Anthropic: Claude Sonnet 4',
		note: 'Strong tool calling & editorial polish'
	},
	{
		id: 'openai/gpt-4.1-mini',
		label: 'OpenAI: GPT-4.1 Mini',
		note: 'Fast structured tool calls'
	},
	{
		id: 'openai/gpt-4.1',
		label: 'OpenAI: GPT-4.1',
		note: 'Flagship OpenAI via OpenRouter'
	}
];

interface StoredAgentBackendConfig {
	provider: AgentBackendProvider;
	geminiModel: string;
	openrouterModel: string;
	geminiApiKey?: string;
	openrouterApiKey?: string;
	temperature: number;
	maxToolSteps: number;
	updatedAt: string;
}

export interface AgentBackendPublicView {
	provider: AgentBackendProvider;
	activeModel: string;
	ready: boolean;
	statusNote: string;
	geminiModel: string;
	openrouterModel: string;
	hasGeminiKey: boolean;
	geminiKeySource: 'stored' | 'env' | 'none';
	geminiKeyPreview: string | null;
	hasOpenrouterKey: boolean;
	openrouterKeySource: 'stored' | 'env' | 'none';
	openrouterKeyPreview: string | null;
	temperature: number;
	maxToolSteps: number;
	updatedAt: string | null;
	geminiModels: readonly AgentBackendModelOption[];
	openrouterModels: readonly AgentBackendModelOption[];
}

export interface AgentBackendPatch {
	provider?: AgentBackendProvider;
	geminiModel?: string;
	openrouterModel?: string;
	geminiApiKey?: string;
	openrouterApiKey?: string;
	clearGeminiApiKey?: boolean;
	clearOpenrouterApiKey?: boolean;
	temperature?: number;
	maxToolSteps?: number;
}

const DEFAULT_CONFIG: StoredAgentBackendConfig = {
	provider: 'local',
	geminiModel: 'gemini-2.5-flash',
	openrouterModel: 'google/gemini-2.5-flash',
	temperature: 0.2,
	maxToolSteps: 5,
	updatedAt: ''
};

function configPath(customDir?: string): string {
	return join(customDir ?? agentOsDataDir(), 'agent-os-backend.json');
}

function maskKey(raw: string | null | undefined): string | null {
	if (!raw) return null;
	const trimmed = raw.trim();
	if (trimmed.length < 8) return '••••';
	return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
}

function resolveEnvKey(
	provider: 'gemini' | 'openrouter',
	runtimeEnv: Record<string, unknown>
): string {
	if (provider === 'gemini') {
		const candidates = [
			runtimeEnv.GEMINI_API_KEY,
			runtimeEnv.GOOGLE_API_KEY,
			runtimeEnv.GOOGLE_GENERATIVE_AI_API_KEY,
			process.env.GEMINI_API_KEY,
			process.env.GOOGLE_API_KEY,
			process.env.GOOGLE_GENERATIVE_AI_API_KEY
		];
		for (const c of candidates) {
			if (typeof c === 'string' && c.trim().length > 0) return c.trim();
		}
		return '';
	}
	const candidates = [runtimeEnv.OPENROUTER_API_KEY, process.env.OPENROUTER_API_KEY];
	for (const c of candidates) {
		if (typeof c === 'string' && c.trim().length > 0) return c.trim();
	}
	return '';
}

export function readStoredAgentBackendConfig(customDir?: string): StoredAgentBackendConfig {
	const file = configPath(customDir);
	try {
		if (existsSync(file)) {
			const parsed = JSON.parse(readFileSync(file, 'utf8')) as Partial<StoredAgentBackendConfig>;
			const provider: AgentBackendProvider =
				parsed.provider === 'gemini' ||
				parsed.provider === 'openrouter' ||
				parsed.provider === 'local' ||
				parsed.provider === 'external'
					? parsed.provider
					: DEFAULT_CONFIG.provider;
			return {
				provider,
				geminiModel:
					typeof parsed.geminiModel === 'string' && parsed.geminiModel.trim()
						? parsed.geminiModel.trim()
						: DEFAULT_CONFIG.geminiModel,
				openrouterModel:
					typeof parsed.openrouterModel === 'string' && parsed.openrouterModel.trim()
						? parsed.openrouterModel.trim()
						: DEFAULT_CONFIG.openrouterModel,
				...(typeof parsed.geminiApiKey === 'string' && parsed.geminiApiKey.trim()
					? { geminiApiKey: parsed.geminiApiKey.trim() }
					: {}),
				...(typeof parsed.openrouterApiKey === 'string' && parsed.openrouterApiKey.trim()
					? { openrouterApiKey: parsed.openrouterApiKey.trim() }
					: {}),
				temperature:
					typeof parsed.temperature === 'number' && Number.isFinite(parsed.temperature)
						? Math.min(1, Math.max(0, parsed.temperature))
						: DEFAULT_CONFIG.temperature,
				maxToolSteps:
					typeof parsed.maxToolSteps === 'number' && Number.isFinite(parsed.maxToolSteps)
						? Math.min(10, Math.max(1, Math.round(parsed.maxToolSteps)))
						: DEFAULT_CONFIG.maxToolSteps,
				updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : ''
			};
		}
	} catch {
		// Fall back to default config on unreadable JSON
	}

	// Auto-select Gemini or OpenRouter on first run if an env key is already present
	const envGemini = resolveEnvKey('gemini', {});
	if (envGemini) {
		return { ...DEFAULT_CONFIG, provider: 'gemini' };
	}
	const envOpenRouter = resolveEnvKey('openrouter', {});
	if (envOpenRouter) {
		return { ...DEFAULT_CONFIG, provider: 'openrouter' };
	}
	return { ...DEFAULT_CONFIG };
}

export function saveAgentBackendConfig(
	patch: AgentBackendPatch,
	customDir?: string
): StoredAgentBackendConfig {
	const current = readStoredAgentBackendConfig(customDir);
	const next: StoredAgentBackendConfig = {
		...current,
		...(patch.provider ? { provider: patch.provider } : {}),
		...(patch.geminiModel?.trim() ? { geminiModel: patch.geminiModel.trim() } : {}),
		...(patch.openrouterModel?.trim() ? { openrouterModel: patch.openrouterModel.trim() } : {}),
		...(patch.temperature !== undefined
			? { temperature: Math.min(1, Math.max(0, Number(patch.temperature))) }
			: {}),
		...(patch.maxToolSteps !== undefined
			? { maxToolSteps: Math.min(10, Math.max(1, Math.round(Number(patch.maxToolSteps)))) }
			: {}),
		updatedAt: new Date().toISOString()
	};

	if (patch.clearGeminiApiKey) {
		delete next.geminiApiKey;
	} else if (patch.geminiApiKey?.trim()) {
		next.geminiApiKey = patch.geminiApiKey.trim();
	}

	if (patch.clearOpenrouterApiKey) {
		delete next.openrouterApiKey;
	} else if (patch.openrouterApiKey?.trim()) {
		next.openrouterApiKey = patch.openrouterApiKey.trim();
	}

	const file = configPath(customDir);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
	return next;
}

export function resolveEffectiveKey(
	provider: 'gemini' | 'openrouter',
	runtimeEnv: Record<string, unknown> = {},
	customDir?: string
): { key: string; source: 'stored' | 'env' | 'none' } {
	const stored = readStoredAgentBackendConfig(customDir);
	const storedKey = provider === 'gemini' ? stored.geminiApiKey : stored.openrouterApiKey;
	if (storedKey?.trim()) {
		return { key: storedKey.trim(), source: 'stored' };
	}
	const envKey = resolveEnvKey(provider, runtimeEnv);
	if (envKey) {
		return { key: envKey, source: 'env' };
	}
	return { key: '', source: 'none' };
}

export function getAgentBackendPublicView(
	runtimeEnv: Record<string, unknown> = {},
	customDir?: string
): AgentBackendPublicView {
	const cfg = readStoredAgentBackendConfig(customDir);
	const geminiKey = resolveEffectiveKey('gemini', runtimeEnv, customDir);
	const openrouterKey = resolveEffectiveKey('openrouter', runtimeEnv, customDir);

	let activeModel = 'rule-director';
	let ready = true;
	let statusNote = 'Local Director ready (instant commands · add Gemini or OpenRouter key for full LLM reasoning).';

	if (cfg.provider === 'gemini') {
		activeModel = cfg.geminiModel;
		ready = Boolean(geminiKey.key);
		statusNote = ready
			? `Google Gemini (${cfg.geminiModel}) ready via ${geminiKey.source === 'stored' ? 'saved key' : 'environment key'}.`
			: 'Google Gemini selected — add a Gemini API key in Settings or Co-Drive Config to activate.';
	} else if (cfg.provider === 'openrouter') {
		activeModel = cfg.openrouterModel;
		ready = Boolean(openrouterKey.key);
		statusNote = ready
			? `OpenRouter (${cfg.openrouterModel}) ready via ${openrouterKey.source === 'stored' ? 'saved key' : 'environment key'}.`
			: 'OpenRouter selected — add an OpenRouter API key in Settings or Co-Drive Config to activate.';
	} else if (cfg.provider === 'external') {
		activeModel = 'external-mcp';
		ready = true;
		statusNote = 'External MCP mode — messages queue for Antigravity / Claude / Cursor attached to /api/mcp.';
	}

	return {
		provider: cfg.provider,
		activeModel,
		ready,
		statusNote,
		geminiModel: cfg.geminiModel,
		openrouterModel: cfg.openrouterModel,
		hasGeminiKey: Boolean(geminiKey.key),
		geminiKeySource: geminiKey.source,
		geminiKeyPreview: maskKey(geminiKey.key),
		hasOpenrouterKey: Boolean(openrouterKey.key),
		openrouterKeySource: openrouterKey.source,
		openrouterKeyPreview: maskKey(openrouterKey.key),
		temperature: cfg.temperature,
		maxToolSteps: cfg.maxToolSteps,
		updatedAt: cfg.updatedAt || null,
		geminiModels: GEMINI_MODELS,
		openrouterModels: OPENROUTER_MODELS
	};
}

/**
 * Convert Zod JSON Schema (Draft 2020-12) into a strict Gemini-compatible
 * FunctionDeclaration parameter schema (drops `$schema`, `additionalProperties`,
 * `default`, `exclusiveMinimum`, etc.).
 */
export function sanitizeSchemaForGemini(raw: unknown): Record<string, unknown> {
	if (!raw || typeof raw !== 'object') return { type: 'OBJECT', properties: {} };
	const obj = raw as Record<string, unknown>;
	const rawType = typeof obj.type === 'string' ? obj.type.toUpperCase() : 'OBJECT';
	const typeMap: Record<string, string> = {
		OBJECT: 'OBJECT',
		STRING: 'STRING',
		NUMBER: 'NUMBER',
		INTEGER: 'INTEGER',
		BOOLEAN: 'BOOLEAN',
		ARRAY: 'ARRAY'
	};
	const type = typeMap[rawType] ?? 'STRING';
	const out: Record<string, unknown> = { type };
	if (typeof obj.description === 'string' && obj.description.trim()) {
		out.description = obj.description.trim().slice(0, 400);
	}
	if (Array.isArray(obj.enum) && obj.enum.length > 0 && type === 'STRING') {
		out.enum = obj.enum.map((v) => String(v));
	}
	if (type === 'ARRAY' && obj.items) {
		out.items = sanitizeSchemaForGemini(obj.items);
	}
	if (type === 'OBJECT') {
		const props: Record<string, unknown> = {};
		if (obj.properties && typeof obj.properties === 'object') {
			for (const [k, v] of Object.entries(obj.properties as Record<string, unknown>)) {
				props[k] = sanitizeSchemaForGemini(v);
			}
		}
		out.properties = props;
		if (Array.isArray(obj.required)) {
			const req = obj.required.filter((r): r is string => typeof r === 'string' && r in props);
			if (req.length > 0) out.required = req;
		}
	}
	return out;
}

function buildSystemInstruction(hub: AgentOsSessionHub): string {
	const snap = hub.getSnapshot();
	const t = snap.telemetry;
	const telemetryLines = [
		`Active station: ${t.station}${t.subTab ? ` (tab: ${t.subTab})` : ''}`,
		`Driving mode: ${snap.drivingMode}${snap.wheelHeldByOperator ? ` (HUMAN HOLDS WHEEL: ${snap.wheelHeldReason ?? 'paused'})` : ''}`,
		t.selectedTitle
			? `Selected clip: "${t.selectedTitle}" by ${t.selectedArtist ?? 'Unknown'} | handle: ${t.selectedHandle || '(missing)'} | sha: ${t.selectedItemId ?? 'n/a'}`
			: 'Selected clip: none',
		t.player
			? `Video monitor: ${t.player.variant} variant @ ${t.player.currentTime.toFixed(1)}s / ${t.player.duration.toFixed(1)}s (${t.player.isPlaying ? 'playing' : 'paused'})`
			: 'Video monitor: inactive',
		t.pointer
			? `Operator cursor: (${t.pointer.xPct.toFixed(0)}%, ${t.pointer.yPct.toFixed(0)}%)${t.pointer.hoveredTarget ? ` hovering "${t.pointer.hoveredTarget}" (${t.pointer.dwellMs}ms dwell)` : ''}${t.pointer.hoveredLabel ? ` [${t.pointer.hoveredLabel}]` : ''}`
			: 'Operator cursor: idle',
		t.openDrawers.length > 0 ? `Open drawers: ${t.openDrawers.join(', ')}` : 'Open drawers: none'
	];

	return [
		'You are the Showrunner Media Studio Co-Drive Agent operating over the uniform OAEI MCP tool plane.',
		'You can see live operator telemetry (station, selected video, player timecode, cursor coordinates, and hovered UI controls) and execute real Studio tools to help curate, attribute, research, review, and re-brand music videos rapidly.',
		'',
		'Live Studio Context:',
		...telemetryLines.map((l) => `- ${l}`),
		'',
		'Co-Driving Rules:',
		'- Call real Studio tools directly instead of guessing inventory, handles, downloads, or QC results.',
		'- When navigating or pointing out a UI element to the operator, you may call `studio_codrive_point` or `studio_codrive_navigate` / `studio_codrive_player`.',
		'- Never claim an action succeeded unless its tool returned `ok: true`. If a tool returns `awaiting_approval`, tell the operator a 1-click Approval card is ready in the Co-Drive rail.',
		'- Keep responses concise, crisp, and operator-focused.'
	].join('\n');
}

function buildConversationHistory(hub: AgentOsSessionHub): Array<{ role: 'user' | 'assistant'; text: string }> {
	const snap = hub.getSnapshot();
	return snap.recentChat
		.filter((c) => c.sender === 'operator' || c.sender === 'agent')
		.slice(-10)
		.map((c) => ({
			role: c.sender === 'operator' ? 'user' : 'assistant',
			text: c.text
		}));
}

export interface LlmCoDriveTurnResult {
	handled: boolean;
	replyText?: string;
	agentId: string;
	agentLabel: string;
	lastReceipt?: OaeiReceiptEnvelope;
	toolCallsCount: number;
	errorMessage?: string;
}

export async function runGeminiCoDriveTurn(options: {
	userMessage: string;
	apiKey: string;
	model: string;
	temperature: number;
	maxToolSteps: number;
	runtimeEnv: Record<string, unknown>;
	hub: AgentOsSessionHub;
	fetchFn?: typeof fetch;
}): Promise<LlmCoDriveTurnResult> {
	const fetchImpl = options.fetchFn ?? fetch;
	const agentId = 'internal-gemini';
	const agentLabel = `Gemini (${options.model})`;
	const ctx: AgentCallContext = {
		agentId,
		agentLabel,
		transport: 'internal-director',
		runtimeEnv: options.runtimeEnv,
		hub: options.hub
	};

	const mcpTools = listStudioMcpTools().filter(
		(t) => t.name !== 'studio_codrive_wait_signal' && t.name !== 'studio_codrive_say'
	);
	const functionDeclarations = mcpTools.map((t) => ({
		name: t.name,
		description: t.description.slice(0, 500),
		parameters: sanitizeSchemaForGemini(t.inputSchema)
	}));

	const history = buildConversationHistory(options.hub);
	const contents: Array<{ role: 'user' | 'model'; parts: Array<Record<string, unknown>> }> = history.map(
		(h) => ({
			role: h.role === 'user' ? 'user' : 'model',
			parts: [{ text: h.text }]
		})
	);
	// Ensure latest operator message is at the tail if not already appended
	const lastMsg = contents[contents.length - 1];
	if (!lastMsg || lastMsg.role !== 'user' || lastMsg.parts[0]?.text !== options.userMessage) {
		contents.push({ role: 'user', parts: [{ text: options.userMessage }] });
	}

	const systemInstruction = { parts: [{ text: buildSystemInstruction(options.hub) }] };
	let lastReceipt: OaeiReceiptEnvelope | undefined;
	let toolCallsCount = 0;

	options.hub.touchAgent({
		agentId,
		label: agentLabel,
		transport: 'internal-director',
		status: 'thinking',
		currentAction: 'Reasoning with Gemini'
	});

	try {
		for (let step = 0; step < options.maxToolSteps; step++) {
			const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
				options.model
			)}:generateContent?key=${encodeURIComponent(options.apiKey)}`;

			const res = await fetchImpl(endpoint, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					systemInstruction,
					contents,
					tools: [{ functionDeclarations }],
					generationConfig: {
						temperature: options.temperature,
						maxOutputTokens: 1024
					}
				})
			});

			const payload = (await res.json().catch(() => null)) as {
				error?: { message?: string; status?: string };
				candidates?: Array<{
					content?: {
						role?: string;
						parts?: Array<{
							text?: string;
							functionCall?: { name: string; args?: Record<string, unknown> };
						}>;
					};
				}>;
			} | null;

			if (!res.ok) {
				const errMsg = payload?.error?.message || `Gemini API HTTP ${res.status}`;
				return {
					handled: true,
					agentId,
					agentLabel,
					toolCallsCount,
					lastReceipt,
					errorMessage: `Google Gemini error: ${errMsg}`
				};
			}

			const parts = payload?.candidates?.[0]?.content?.parts ?? [];
			const fnCalls = parts.filter(
				(p): p is { functionCall: { name: string; args?: Record<string, unknown> } } =>
					Boolean(p.functionCall?.name)
			);
			const textReply = parts
				.map((p) => p.text ?? '')
				.join('')
				.trim();

			if (fnCalls.length === 0) {
				return {
					handled: true,
					agentId,
					agentLabel,
					replyText: textReply || 'Done.',
					toolCallsCount,
					lastReceipt
				};
			}

			// Record model function-call turn
			contents.push({
				role: 'model',
				parts: parts as Array<Record<string, unknown>>
			});

			const responseParts: Array<Record<string, unknown>> = [];
			let pendingApprovalSummary: string | null = null;

			for (const call of fnCalls) {
				toolCallsCount += 1;
				const outcome = await invokeStudioAction(call.functionCall.name, call.functionCall.args ?? {}, ctx);
				lastReceipt = outcome.receipt;
				if (outcome.awaitingApproval) {
					pendingApprovalSummary = `Approval card ready: **${outcome.awaitingApproval.title}** — click **Approve & Run** above to execute.`;
				}
				responseParts.push({
					functionResponse: {
						name: call.functionCall.name,
						response: {
							ok: outcome.ok,
							layer1: outcome.receipt.layer1,
							...(outcome.awaitingApproval ? { awaitingApproval: outcome.awaitingApproval } : {}),
							...(outcome.result ? { result: outcome.result } : {}),
							...(outcome.error ? { error: outcome.error } : {})
						}
					}
				});
			}

			if (pendingApprovalSummary) {
				return {
					handled: true,
					agentId,
					agentLabel,
					replyText: textReply ? `${textReply}\n\n${pendingApprovalSummary}` : pendingApprovalSummary,
					toolCallsCount,
					lastReceipt
				};
			}

			contents.push({ role: 'user', parts: responseParts });
		}

		return {
			handled: true,
			agentId,
			agentLabel,
			replyText: lastReceipt?.layer1 || 'Completed tool actions.',
			toolCallsCount,
			lastReceipt
		};
	} finally {
		options.hub.touchAgent({
			agentId,
			label: agentLabel,
			transport: 'internal-director',
			status: 'idle',
			currentAction: null
		});
	}
}

export async function runOpenRouterCoDriveTurn(options: {
	userMessage: string;
	apiKey: string;
	model: string;
	temperature: number;
	maxToolSteps: number;
	runtimeEnv: Record<string, unknown>;
	hub: AgentOsSessionHub;
	fetchFn?: typeof fetch;
}): Promise<LlmCoDriveTurnResult> {
	const fetchImpl = options.fetchFn ?? fetch;
	const agentId = 'internal-openrouter';
	const shortModel = options.model.split('/').pop() || options.model;
	const agentLabel = `OpenRouter (${shortModel})`;
	const ctx: AgentCallContext = {
		agentId,
		agentLabel,
		transport: 'internal-director',
		runtimeEnv: options.runtimeEnv,
		hub: options.hub
	};

	const mcpTools = listStudioMcpTools().filter(
		(t) => t.name !== 'studio_codrive_wait_signal' && t.name !== 'studio_codrive_say'
	);
	const tools = mcpTools.map((t) => ({
		type: 'function',
		function: {
			name: t.name,
			description: t.description.slice(0, 500),
			parameters: t.inputSchema
		}
	}));

	const history = buildConversationHistory(options.hub);
	const messages: Array<Record<string, unknown>> = [
		{ role: 'system', content: buildSystemInstruction(options.hub) },
		...history.map((h) => ({ role: h.role, content: h.text }))
	];
	const lastMsg = messages[messages.length - 1];
	if (!lastMsg || lastMsg.role !== 'user' || lastMsg.content !== options.userMessage) {
		messages.push({ role: 'user', content: options.userMessage });
	}

	let lastReceipt: OaeiReceiptEnvelope | undefined;
	let toolCallsCount = 0;

	options.hub.touchAgent({
		agentId,
		label: agentLabel,
		transport: 'internal-director',
		status: 'thinking',
		currentAction: `Reasoning via ${shortModel}`
	});

	try {
		for (let step = 0; step < options.maxToolSteps; step++) {
			const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					authorization: `Bearer ${options.apiKey}`,
					'http-referer': 'https://musicvideoshow.ai',
					'x-title': 'Showrunner Media Studio Agent OS'
				},
				body: JSON.stringify({
					model: options.model,
					messages,
					tools,
					tool_choice: 'auto',
					temperature: options.temperature,
					max_tokens: 1024
				})
			});

			const payload = (await res.json().catch(() => null)) as {
				error?: { message?: string };
				choices?: Array<{
					message?: {
						role?: string;
						content?: string | null;
						tool_calls?: Array<{
							id: string;
							type: 'function';
							function: { name: string; arguments?: string };
						}>;
					};
				}>;
			} | null;

			if (!res.ok) {
				const errMsg = payload?.error?.message || `OpenRouter API HTTP ${res.status}`;
				return {
					handled: true,
					agentId,
					agentLabel,
					toolCallsCount,
					lastReceipt,
					errorMessage: `OpenRouter error: ${errMsg}`
				};
			}

			const assistantMsg = payload?.choices?.[0]?.message;
			const toolCalls = assistantMsg?.tool_calls ?? [];
			const textReply = (assistantMsg?.content ?? '').trim();

			if (toolCalls.length === 0) {
				return {
					handled: true,
					agentId,
					agentLabel,
					replyText: textReply || 'Done.',
					toolCallsCount,
					lastReceipt
				};
			}

			messages.push({
				role: 'assistant',
				content: assistantMsg?.content ?? '',
				tool_calls: toolCalls
			});

			let pendingApprovalSummary: string | null = null;
			for (const call of toolCalls) {
				toolCallsCount += 1;
				let parsedArgs: Record<string, unknown> = {};
				if (call.function.arguments) {
					try {
						parsedArgs = JSON.parse(call.function.arguments) as Record<string, unknown>;
					} catch {
						parsedArgs = {};
					}
				}
				const outcome = await invokeStudioAction(call.function.name, parsedArgs, ctx);
				lastReceipt = outcome.receipt;
				if (outcome.awaitingApproval) {
					pendingApprovalSummary = `Approval card ready: **${outcome.awaitingApproval.title}** — click **Approve & Run** above to execute.`;
				}
				messages.push({
					role: 'tool',
					tool_call_id: call.id,
					content: JSON.stringify({
						ok: outcome.ok,
						layer1: outcome.receipt.layer1,
						...(outcome.awaitingApproval ? { awaitingApproval: outcome.awaitingApproval } : {}),
						...(outcome.result ? { result: outcome.result } : {}),
						...(outcome.error ? { error: outcome.error } : {})
					})
				});
			}

			if (pendingApprovalSummary) {
				return {
					handled: true,
					agentId,
					agentLabel,
					replyText: textReply ? `${textReply}\n\n${pendingApprovalSummary}` : pendingApprovalSummary,
					toolCallsCount,
					lastReceipt
				};
			}
		}

		return {
			handled: true,
			agentId,
			agentLabel,
			replyText: lastReceipt?.layer1 || 'Completed tool actions.',
			toolCallsCount,
			lastReceipt
		};
	} finally {
		options.hub.touchAgent({
			agentId,
			label: agentLabel,
			transport: 'internal-director',
			status: 'idle',
			currentAction: null
		});
	}
}

export async function testAgentBackendConnection(
	runtimeEnv: Record<string, unknown> = {},
	customDir?: string,
	fetchFn?: typeof fetch
): Promise<{
	ok: boolean;
	provider: AgentBackendProvider;
	model: string;
	latencyMs: number;
	replyPreview?: string;
	error?: string;
}> {
	const cfg = readStoredAgentBackendConfig(customDir);
	const startedAt = Date.now();
	const fetchImpl = fetchFn ?? fetch;

	if (cfg.provider === 'local') {
		return {
			ok: true,
			provider: 'local',
			model: 'rule-director',
			latencyMs: 1,
			replyPreview: 'Local rule-based Director active (zero external API required).'
		};
	}
	if (cfg.provider === 'external') {
		return {
			ok: true,
			provider: 'external',
			model: 'external-mcp',
			latencyMs: 1,
			replyPreview: 'External MCP mode active — attach any client to /api/mcp.'
		};
	}
	if (cfg.provider === 'gemini') {
		const { key } = resolveEffectiveKey('gemini', runtimeEnv, customDir);
		if (!key) {
			return {
				ok: false,
				provider: 'gemini',
				model: cfg.geminiModel,
				latencyMs: Date.now() - startedAt,
				error: 'No Google Gemini API key configured.'
			};
		}
		const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(
			cfg.geminiModel
		)}:generateContent?key=${encodeURIComponent(key)}`;
		try {
			const res = await fetchImpl(endpoint, {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					contents: [{ role: 'user', parts: [{ text: 'Reply with OK in two words max.' }] }],
					generationConfig: { maxOutputTokens: 16, temperature: 0 }
				})
			});
			const body = (await res.json().catch(() => null)) as {
				error?: { message?: string };
				candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
			} | null;
			if (!res.ok) {
				return {
					ok: false,
					provider: 'gemini',
					model: cfg.geminiModel,
					latencyMs: Date.now() - startedAt,
					error: body?.error?.message || `Gemini HTTP ${res.status}`
				};
			}
			const reply = body?.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || 'OK';
			return {
				ok: true,
				provider: 'gemini',
				model: cfg.geminiModel,
				latencyMs: Date.now() - startedAt,
				replyPreview: reply
			};
		} catch (err) {
			return {
				ok: false,
				provider: 'gemini',
				model: cfg.geminiModel,
				latencyMs: Date.now() - startedAt,
				error: err instanceof Error ? err.message : String(err)
			};
		}
	}

	// OpenRouter
	const { key } = resolveEffectiveKey('openrouter', runtimeEnv, customDir);
	if (!key) {
		return {
			ok: false,
			provider: 'openrouter',
			model: cfg.openrouterModel,
			latencyMs: Date.now() - startedAt,
			error: 'No OpenRouter API key configured.'
		};
	}
	try {
		const res = await fetchImpl('https://openrouter.ai/api/v1/chat/completions', {
			method: 'POST',
			headers: {
				'content-type': 'application/json',
				authorization: `Bearer ${key}`,
				'http-referer': 'https://musicvideoshow.ai',
				'x-title': 'Showrunner Media Studio Agent OS'
			},
			body: JSON.stringify({
				model: cfg.openrouterModel,
				messages: [{ role: 'user', content: 'Reply with OK in two words max.' }],
				max_tokens: 16,
				temperature: 0
			})
		});
		const body = (await res.json().catch(() => null)) as {
			error?: { message?: string };
			choices?: Array<{ message?: { content?: string } }>;
		} | null;
		if (!res.ok) {
			return {
				ok: false,
				provider: 'openrouter',
				model: cfg.openrouterModel,
				latencyMs: Date.now() - startedAt,
				error: body?.error?.message || `OpenRouter HTTP ${res.status}`
			};
		}
		const reply = body?.choices?.[0]?.message?.content?.trim() || 'OK';
		return {
			ok: true,
			provider: 'openrouter',
			model: cfg.openrouterModel,
			latencyMs: Date.now() - startedAt,
			replyPreview: reply
		};
	} catch (err) {
		return {
			ok: false,
			provider: 'openrouter',
			model: cfg.openrouterModel,
			latencyMs: Date.now() - startedAt,
			error: err instanceof Error ? err.message : String(err)
		};
	}
}

export async function dispatchConfiguredAgentBackend(
	rawMessage: string,
	runtimeEnv: Record<string, unknown>,
	hub: AgentOsSessionHub = getAgentOsHub()
): Promise<AgentChatEntry | null> {
	const cfg = readStoredAgentBackendConfig();

	if (cfg.provider === 'external') {
		return hub.appendChat({
			sender: 'system',
			text: 'Queued for connected external MCP agent (/api/mcp). Switch backend to Google Gemini, OpenRouter, or Local Director in Co-Drive Config for instant in-app replies.'
		});
	}

	if (cfg.provider === 'gemini') {
		const { key } = resolveEffectiveKey('gemini', runtimeEnv);
		if (!key) return null; // Fall back gracefully to local Director + setup hint
		const res = await runGeminiCoDriveTurn({
			userMessage: rawMessage,
			apiKey: key,
			model: cfg.geminiModel,
			temperature: cfg.temperature,
			maxToolSteps: cfg.maxToolSteps,
			runtimeEnv,
			hub
		});
		if (res.errorMessage) {
			return hub.appendChat({
				sender: 'system',
				text: res.errorMessage,
				...(res.lastReceipt ? { receipt: res.lastReceipt } : {})
			});
		}
		return hub.appendChat({
			sender: 'agent',
			agentId: res.agentId,
			agentLabel: res.agentLabel,
			text: res.replyText || 'Done.',
			...(res.lastReceipt ? { receipt: res.lastReceipt } : {})
		});
	}

	if (cfg.provider === 'openrouter') {
		const { key } = resolveEffectiveKey('openrouter', runtimeEnv);
		if (!key) return null; // Fall back gracefully to local Director + setup hint
		const res = await runOpenRouterCoDriveTurn({
			userMessage: rawMessage,
			apiKey: key,
			model: cfg.openrouterModel,
			temperature: cfg.temperature,
			maxToolSteps: cfg.maxToolSteps,
			runtimeEnv,
			hub
		});
		if (res.errorMessage) {
			return hub.appendChat({
				sender: 'system',
				text: res.errorMessage,
				...(res.lastReceipt ? { receipt: res.lastReceipt } : {})
			});
		}
		return hub.appendChat({
			sender: 'agent',
			agentId: res.agentId,
			agentLabel: res.agentLabel,
			text: res.replyText || 'Done.',
			...(res.lastReceipt ? { receipt: res.lastReceipt } : {})
		});
	}

	return null;
}
