// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import {
	getAgentBackendPublicView,
	saveAgentBackendConfig,
	testAgentBackendConnection
} from '$lib/server/agent-os/agent-backend';
import { requireLocalControlPlane } from '../../_control-plane';

const putSchema = z.object({
	provider: z.enum(['gemini', 'openrouter', 'local', 'external']).optional(),
	geminiModel: z.string().trim().min(1).max(120).optional(),
	openrouterModel: z.string().trim().min(1).max(160).optional(),
	geminiApiKey: z.string().trim().max(256).optional(),
	openrouterApiKey: z.string().trim().max(256).optional(),
	clearGeminiApiKey: z.boolean().optional(),
	clearOpenrouterApiKey: z.boolean().optional(),
	temperature: z.number().min(0).max(1).optional(),
	maxToolSteps: z.number().int().min(1).max(10).optional()
});

function buildRuntimeEnv(event: Parameters<RequestHandler>[0]): Record<string, unknown> {
	return { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
}

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	return json({
		ok: true,
		backend: getAgentBackendPublicView(buildRuntimeEnv(event))
	});
};

export const PUT: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const raw = await event.request.json().catch(() => null);
	const parsed = putSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{
				ok: false,
				error: 'agent_os_backend_invalid',
				message: 'Invalid Agent OS backend configuration.'
			},
			{ status: 400 }
		);
	}

	saveAgentBackendConfig(parsed.data);
	return json({
		ok: true,
		backend: getAgentBackendPublicView(buildRuntimeEnv(event))
	});
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const result = await testAgentBackendConnection(buildRuntimeEnv(event));
	return json({
		ok: result.ok,
		test: result,
		backend: getAgentBackendPublicView(buildRuntimeEnv(event))
	});
};
