// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { invokeStudioAction } from '$lib/server/agent-os/action-registry';
import { handleOperatorCoDriveMessage } from '$lib/server/agent-os/director-interpreter';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import { requireLocalControlPlane } from '../../_control-plane';

const postSchema = z.discriminatedUnion('kind', [
	z.object({
		kind: z.literal('message'),
		text: z.string().trim().min(1).max(4000)
	}),
	z.object({
		kind: z.literal('chat'),
		text: z.string().trim().min(1).max(4000)
	}),
	z.object({
		kind: z.literal('prompt_response'),
		promptId: z.string().trim().min(1).max(80),
		optionId: z.string().trim().min(1).max(80),
		note: z.string().max(1000).optional()
	})
]);

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const snap = getAgentOsHub().getSnapshot();
	return json({
		ok: true,
		chat: snap.recentChat,
		pendingPrompts: snap.pendingPrompts,
		receipts: snap.recentReceipts
	});
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	const raw = await event.request.json().catch(() => null);
	const parsed = postSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{ ok: false, error: 'agent_os_chat_invalid', message: 'Invalid Co-Drive chat request.' },
			{ status: 400 }
		);
	}

	const hub = getAgentOsHub();
	const runtimeEnv = { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<
		string,
		unknown
	>;

	if (parsed.data.kind === 'message' || parsed.data.kind === 'chat') {
		const operatorEntry = hub.appendChat({
			sender: 'operator',
			text: parsed.data.text
		});
		const replyEntry = await handleOperatorCoDriveMessage(parsed.data.text, runtimeEnv);
		return json({
			ok: true,
			entry: operatorEntry,
			reply: replyEntry
		});
	}

	// Operator responded to an interactive choice or approval card (strictly single-use transition)
	const { card: resolved, transitioned } = hub.resolvePromptTransition(
		parsed.data.promptId,
		parsed.data.optionId,
		parsed.data.note
	);
	if (!resolved) {
		return json(
			{ ok: false, error: 'prompt_not_found', message: 'Prompt card not found.' },
			{ status: 404 }
		);
	}
	if (!transitioned) {
		return json(
			{
				ok: false,
				error: 'prompt_already_resolved',
				message: 'This prompt card has already been resolved.',
				prompt: resolved
			},
			{ status: 409 }
		);
	}

	let executionResult = null;
	if (
		resolved.kind === 'approval' &&
		resolved.selectedOptionId === 'approve' &&
		resolved.actionName
	) {
		const transport =
			resolved.transport ??
			(resolved.agentId.startsWith('internal-') ? 'internal-director' : 'http-mcp');
		const res = await invokeStudioAction(resolved.actionName, resolved.actionArgs ?? {}, {
			agentId: resolved.agentId,
			agentLabel: resolved.agentLabel,
			transport,
			runtimeEnv,
			hub,
			approvedPromptId: resolved.promptId
		});
		executionResult = res;
		hub.appendChat({
			sender: 'agent',
			agentId: resolved.agentId,
			agentLabel: resolved.agentLabel,
			text: res.ok
				? `Approved & completed: ${res.receipt.layer1}`
				: `Approved action failed: ${res.error?.message ?? 'unknown error'}`,
			receipt: res.receipt
		});
	} else if (resolved.kind === 'approval' && resolved.selectedOptionId === 'reject') {
		hub.appendChat({
			sender: 'system',
			text: `Skipped "${resolved.title}".`
		});
	}

	return json({
		ok: true,
		prompt: resolved,
		execution: executionResult
	});
};
