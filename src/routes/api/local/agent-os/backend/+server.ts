// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import {
	getAgentBackendPublicView,
	saveAgentBackendConfig,
	testAgentBackendConnection,
	toBackendUpdatedEventData
} from '$lib/server/agent-os/agent-backend';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { RequestBodyError, readBoundedJson } from '$lib/server/local-request-guard';
import { localApiError, requireLocalControlPlane } from '../../_control-plane';

const MAX_BACKEND_BYTES = 64 * 1024;
const NO_STORE = { 'cache-control': 'no-store' } as const;

const putSchema = z.object({
	provider: z
		.enum([
			'gemini',
			'openrouter',
			'anthropic',
			'openai',
			'fireworks',
			'xai',
			'groq',
			'mistral',
			'deepseek',
			'ollama',
			'local',
			'external'
		])
		.optional(),
	geminiModel: z.string().trim().min(1).max(120).optional(),
	openrouterModel: z.string().trim().min(1).max(160).optional(),
	anthropicModel: z.string().trim().min(1).max(120).optional(),
	openaiModel: z.string().trim().min(1).max(120).optional(),
	fireworksModel: z.string().trim().min(1).max(200).optional(),
	xaiModel: z.string().trim().min(1).max(120).optional(),
	groqModel: z.string().trim().min(1).max(160).optional(),
	mistralModel: z.string().trim().min(1).max(120).optional(),
	deepseekModel: z.string().trim().min(1).max(120).optional(),
	ollamaModel: z.string().trim().min(1).max(160).optional(),
	ollamaBaseUrl: z.string().trim().min(1).max(200).optional(),
	geminiApiKey: z.string().trim().max(256).optional(),
	openrouterApiKey: z.string().trim().max(256).optional(),
	anthropicApiKey: z.string().trim().max(256).optional(),
	openaiApiKey: z.string().trim().max(256).optional(),
	fireworksApiKey: z.string().trim().max(256).optional(),
	xaiApiKey: z.string().trim().max(256).optional(),
	groqApiKey: z.string().trim().max(256).optional(),
	mistralApiKey: z.string().trim().max(256).optional(),
	deepseekApiKey: z.string().trim().max(256).optional(),
	clearGeminiApiKey: z.boolean().optional(),
	clearOpenrouterApiKey: z.boolean().optional(),
	clearAnthropicApiKey: z.boolean().optional(),
	clearOpenaiApiKey: z.boolean().optional(),
	clearFireworksApiKey: z.boolean().optional(),
	clearXaiApiKey: z.boolean().optional(),
	clearGroqApiKey: z.boolean().optional(),
	clearMistralApiKey: z.boolean().optional(),
	clearDeepseekApiKey: z.boolean().optional(),
	temperature: z.number().min(0).max(1).optional(),
	maxToolSteps: z.number().int().min(1).max(10).optional()
});

function buildRuntimeEnv(event: Parameters<RequestHandler>[0]): Record<string, unknown> {
	return { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	return json(
		{
			ok: true,
			backend: getAgentBackendPublicView(buildRuntimeEnv(event))
		},
		{ headers: NO_STORE }
	);
};

export const PUT: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let raw: unknown;
	try {
		raw = await readBoundedJson(event.request, MAX_BACKEND_BYTES);
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return localApiError(err.errorClass, err.status, err.message);
		}
		raw = null;
	}

	const parsed = putSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'agent_os_backend_invalid',
				message: 'Invalid Agent OS backend configuration.'
			},
			{ status: 400, headers: NO_STORE }
		);
	}

	const runtimeEnv = buildRuntimeEnv(event);
	saveAgentBackendConfig(parsed.data, undefined, runtimeEnv);
	const backend = getAgentBackendPublicView(runtimeEnv);
	getAgentOsHub().notifyBackendUpdated(toBackendUpdatedEventData(backend));

	return json(
		{
			ok: true,
			backend
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const runtimeEnv = buildRuntimeEnv(event);
	const result = await testAgentBackendConnection(runtimeEnv);
	return json(
		{
			ok: result.ok,
			test: result,
			backend: getAgentBackendPublicView(runtimeEnv)
		},
		{ headers: NO_STORE }
	);
};
