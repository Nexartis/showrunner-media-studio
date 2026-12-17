// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { json } from '@sveltejs/kit';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { invokeStudioAction } from '$lib/server/agent-os/action-registry';
import { getAgentBackendPublicView } from '$lib/server/agent-os/agent-backend';
import { handleOperatorCoDriveMessage } from '$lib/server/agent-os/director-interpreter';
import { getAgentOsHub } from '$lib/server/agent-os/session-hub';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { localApiError, requireLocalControlPlane } from '../../_control-plane';

const NO_STORE = { 'cache-control': 'no-store' } as const;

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
		kind: z.literal('abort'),
		agentId: z.string().trim().min(1).max(64).optional(),
		reason: z.string().trim().max(160).optional()
	}),
	z.object({
		kind: z.literal('clear_history'),
		keepPendingPrompts: z.boolean().optional(),
		clearReceipts: z.boolean().optional()
	}),
	z.object({
		kind: z.literal('clear'),
		keepPendingPrompts: z.boolean().optional(),
		clearReceipts: z.boolean().optional()
	}),
	z.object({
		kind: z.literal('prompt_response'),
		promptId: z.string().trim().min(1).max(80),
		optionId: z.string().trim().min(1).max(80),
		note: z.string().max(1000).optional(),
		continueTurn: z.boolean().optional()
	})
]);

export const GET: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;
	const snap = getAgentOsHub().getSnapshot();
	return json(
		{
			ok: true,
			chat: snap.recentChat,
			pendingPrompts: snap.pendingPrompts,
			receipts: snap.recentReceipts,
			activeTurns: snap.activeTurns
		},
		{ headers: NO_STORE }
	);
};

export const POST: RequestHandler = async (event) => {
	const ctx = requireLocalControlPlane(event);
	if (ctx instanceof Response) return ctx;

	let raw: unknown;
	try {
		raw = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
	} catch (err) {
		if (err instanceof RequestBodyError) {
			return localApiError(err.errorClass, err.status, err.message);
		}
		raw = null;
	}

	const parsed = postSchema.safeParse(raw);
	if (!parsed.success) {
		return json(
			{ ok: false, error: 'agent_os_chat_invalid', message: 'Invalid Co-Drive chat request.' },
			{ status: 400, headers: NO_STORE }
		);
	}

	const hub = getAgentOsHub();
	const runtimeEnv = { ...process.env, ...env, ...(event.platform?.env ?? {}) } as Record<
		string,
		unknown
	>;

	if (parsed.data.kind === 'abort') {
		const aborted = hub.abortTurn(
			parsed.data.agentId ? { agentId: parsed.data.agentId } : { allInternal: true },
			parsed.data.reason || 'Stopped by operator'
		);
		return json(
			{
				ok: true,
				abortedCount: aborted.abortedCount,
				abortedTurnIds: aborted.abortedTurnIds
			},
			{ headers: NO_STORE }
		);
	}

	if (parsed.data.kind === 'clear_history' || parsed.data.kind === 'clear') {
		const aborted = hub.abortTurn({ allInternal: true }, 'Chat history cleared');
		const cleared = hub.clearHistory({
			keepPendingPrompts: parsed.data.keepPendingPrompts,
			clearReceipts: parsed.data.clearReceipts
		});
		return json(
			{
				ok: true,
				clearedChatCount: cleared.clearedChatCount,
				cancelledPromptCount: cleared.cancelledPromptCount,
				abortedTurnIds: aborted.abortedTurnIds
			},
			{ headers: NO_STORE }
		);
	}

	if (parsed.data.kind === 'message' || parsed.data.kind === 'chat') {
		if (hub.isTurnActive('internal')) {
			return json(
				{
					ok: false,
					error: 'agent_turn_busy',
					message: 'An Agent OS turn is already running. Stop it or wait for it to finish.'
				},
				{ status: 409, headers: NO_STORE }
			);
		}
		const operatorEntry = hub.appendChat({
			sender: 'operator',
			text: parsed.data.text
		});
		const result = await handleOperatorCoDriveMessage(parsed.data.text, runtimeEnv, {
			excludeChatId: operatorEntry.id
		});
		if (result.busy) {
			return json(
				{
					ok: false,
					error: 'agent_turn_busy',
					activeTurnId: result.activeTurnId,
					message: 'An Agent OS turn is already running. Stop it or wait for it to finish.'
				},
				{ status: 409, headers: NO_STORE }
			);
		}
		return json(
			{
				ok: true,
				entry: operatorEntry,
				reply: result.entry,
				...(result.invokeId ? { invokeId: result.invokeId } : {}),
				...(result.aborted ? { aborted: true } : {})
			},
			{ headers: NO_STORE }
		);
	}

	// Operator responded to an interactive choice or approval card (strictly single-use transition)
	const { card: resolved, transitioned, errorCode } = hub.resolvePromptTransition(
		parsed.data.promptId,
		parsed.data.optionId,
		parsed.data.note
	);
	if (!resolved || errorCode === 'prompt_not_found') {
		return json(
			{ ok: false, error: 'prompt_not_found', message: 'Prompt card not found.' },
			{ status: 404, headers: NO_STORE }
		);
	}
	if (!transitioned && errorCode === 'invalid_prompt_option') {
		return json(
			{
				ok: false,
				error: 'invalid_prompt_option',
				message: `Option "${parsed.data.optionId}" is not valid for this prompt card.`,
				prompt: resolved
			},
			{ status: 400, headers: NO_STORE }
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
			{ status: 409, headers: NO_STORE }
		);
	}

	let executionResult = null;
	let continuationReply = null;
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
		const completionEntry = hub.appendChat({
			sender: 'agent',
			agentId: resolved.agentId,
			agentLabel: resolved.agentLabel,
			text: res.ok
				? `Approved & completed: ${res.receipt.layer1}`
				: `Approved action failed: ${res.error?.message ?? 'unknown error'}`,
			receipt: res.receipt
		});

		if (parsed.data.continueTurn && !hub.isTurnActive('internal')) {
			const backend = getAgentBackendPublicView(runtimeEnv);
			if ((backend.provider === 'gemini' || backend.provider === 'openrouter') && backend.ready) {
				try {
					const summaryPrompt = res.ok
						? `The operator approved "${resolved.title}" (${resolved.actionName}) and it succeeded: ${res.receipt.layer1}. Provide a brief 1-2 sentence follow-up summary and next step if relevant.`
						: `The operator approved "${resolved.title}" (${resolved.actionName}) but it failed: ${res.error?.message ?? 'unknown error'}. Briefly explain what happened and suggest a fix.`;
					const cont = await handleOperatorCoDriveMessage(summaryPrompt, runtimeEnv, {
						excludeChatId: completionEntry.id,
						maxToolStepsOverride: 1
					});
					if (!cont.busy && !cont.aborted) {
						continuationReply = cont.entry;
					}
				} catch {
					// Optional continuation summary is best-effort and never fails the approval response
				}
			}
		}
	} else if (resolved.kind === 'approval' && resolved.selectedOptionId === 'reject') {
		hub.appendChat({
			sender: 'system',
			text: `Skipped "${resolved.title}".`
		});
	}

	return json(
		{
			ok: true,
			prompt: resolved,
			execution: executionResult,
			...(continuationReply ? { continuation: continuationReply } : {})
		},
		{ headers: NO_STORE }
	);
};
