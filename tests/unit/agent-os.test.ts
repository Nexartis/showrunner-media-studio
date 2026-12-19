// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AgentOsSessionHub } from '$lib/server/agent-os/session-hub';
import {
	invokeStudioAction,
	listStudioMcpTools
} from '$lib/server/agent-os/action-registry';
import {
	getAgentBackendPublicView,
	normalizeChatHistory,
	runGeminiCoDriveTurn,
	runOpenRouterCoDriveTurn,
	sanitizeSchemaForGemini,
	saveAgentBackendConfig
} from '$lib/server/agent-os/agent-backend';

const tempDirs: string[] = [];
const hubs: AgentOsSessionHub[] = [];

function createTempHub(): AgentOsSessionHub {
	const dir = mkdtempSync(join(tmpdir(), 'agent-os-test-'));
	tempDirs.push(dir);
	const hub = new AgentOsSessionHub(join(dir, 'agent-os.db'));
	hubs.push(hub);
	return hub;
}

afterEach(() => {
	while (hubs.length > 0) hubs.pop()?.close();
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('Agent OS Co-Driving Session Hub & Unified Action Registry', () => {
	it('exposes the full uniform MCP tool catalog with valid JSON schemas across all families', () => {
		const tools = listStudioMcpTools();
		expect(tools.length).toBeGreaterThanOrEqual(22);
		const names = new Set(tools.map((t) => t.name));
		for (const expected of [
			'studio_codrive_get_state',
			'studio_codrive_wait_signal',
			'studio_codrive_navigate',
			'studio_codrive_player',
			'studio_codrive_point',
			'studio_codrive_say',
			'studio_codrive_ask',
			'showrunner_status',
			'branding_list_reviews',
			'branding_save_label',
			'branding_start_rebrand',
			'branding_creators_save_and_cascade',
			'signal_overview'
		]) {
			expect(names.has(expected)).toBe(true);
		}
		for (const tool of tools) {
			expect(tool.inputSchema).toMatchObject({ type: 'object' });
		}
	});

	it('ingests operator pointer + hover dwell telemetry and wakes waitForSignal() reactively', async () => {
		const hub = createTempHub();
		const baselineSeq = hub.getSnapshot().seq;

		const waitPromise = hub.waitForSignal({ afterSeq: baselineSeq, timeoutMs: 3000 });
		setTimeout(() => {
			hub.ingestTelemetry({
				station: 'branding',
				selectedTitle: 'Neon Skyline',
				pointer: {
					xPct: 42.5,
					yPct: 68.1,
					viewportWidth: 1440,
					viewportHeight: 900,
					hoveredTarget: 'branding-video-monitor',
					hoveredItemId: 'sha-neon-1',
					hoveredLabel: 'Branded video preview',
					dwellMs: 1250
				},
				gestures: [
					{
						kind: 'click',
						station: 'branding',
						target: 'branding-video-monitor',
						itemId: 'sha-neon-1',
						label: 'Branded video preview'
					}
				]
			});
		}, 25);

		const signal = await waitPromise;
		expect(signal.timedOut).toBe(false);
		expect(signal.telemetry.station).toBe('branding');
		expect(signal.telemetry.selectedTitle).toBe('Neon Skyline');
		expect(signal.telemetry.pointer?.hoveredTarget).toBe('branding-video-monitor');
		expect(signal.telemetry.pointer?.dwellMs).toBe(1250);
		expect(signal.events[0]?.kind).toBe('click');
	});

	it('enforces Observe mode refusal, Take the Wheel human override, and automatic yield when operator clicks while agent is driving', async () => {
		const hub = createTempHub();
		const ctx = {
			agentId: 'ext-antigravity',
			agentLabel: 'Antigravity',
			transport: 'http-mcp' as const,
			hub
		};

		// Observe mode blocks UI driving actions with a loud OAEI receipt
		hub.setDrivingMode('observe', 'operator');
		const blocked = await invokeStudioAction(
			'studio_codrive_navigate',
			{ station: 'branding' },
			ctx
		);
		expect(blocked.ok).toBe(false);
		expect(blocked.error?.code).toBe('observe_mode_read_only');
		expect(blocked.receipt.status).toBe('refused');
		expect(blocked.receipt.receiptId).toMatch(/^rc-/);

		// Co-Drive mode allows codrive_safe UI navigation and emits a ui_command + receipt
		hub.setDrivingMode('codrive', 'operator');
		const allowed = await invokeStudioAction(
			'studio_codrive_navigate',
			{ station: 'branding' },
			ctx
		);
		expect(allowed.ok).toBe(true);
		expect(allowed.receipt.status).toBe('succeeded');

		// Take Wheel pauses agent control immediately
		hub.takeWheel('Operator inspecting lower-third');
		const whileHeld = await invokeStudioAction(
			'studio_codrive_player',
			{ action: 'outro' },
			ctx
		);
		expect(whileHeld.ok).toBe(false);
		expect(whileHeld.error?.code).toBe('operator_holds_wheel');

		// Resume restores co-driving, then an active operator click while agent is driving auto-yields
		hub.resumeAgent();
		hub.touchAgent({
			agentId: 'ext-antigravity',
			label: 'Antigravity',
			transport: 'http-mcp',
			status: 'driving',
			currentAction: 'Scrubbing'
		});
		hub.ingestTelemetry({
			gestures: [
				{
					kind: 'click',
					station: 'branding',
					target: 'branding-editor',
					label: 'Edit title'
				}
			]
		});
		expect(hub.getDrivingState().wheelHeldByOperator).toBe(true);
	});

	it('gates operator_confirm tools behind a single-use argument-bound OAEI approval card in Co-Drive mode', async () => {
		const hub = createTempHub();
		hub.setDrivingMode('codrive', 'operator');

		// Strict schema refuses misspelled filter keys instead of escalating to all-videos batch!
		const badArgs = await invokeStudioAction(
			'branding_start_rebrand',
			{ sourceSha256s: ['a'.repeat(64)] },
			{
				agentId: 'ext-antigravity',
				agentLabel: 'Antigravity',
				transport: 'http-mcp',
				hub
			}
		);
		expect(badArgs.ok).toBe(false);
		expect(badArgs.error?.code).toBe('invalid_request');

		const validSha = 'a'.repeat(64);
		const res = await invokeStudioAction(
			'branding_start_rebrand',
			{ sourceShas: [validSha] },
			{
				agentId: 'ext-antigravity',
				agentLabel: 'Antigravity',
				transport: 'http-mcp',
				hub
			}
		);
		expect(res.ok).toBe(true);
		expect(res.awaitingApproval?.promptId).toMatch(/^prm_/);
		expect(res.receipt.status).toBe('awaiting_approval');
		const pending = hub.getSnapshot().pendingPrompts;
		expect(pending.length).toBe(1);
		expect(pending[0]?.kind).toBe('approval');
		expect(pending[0]?.status).toBe('pending');

		const firstResolve = hub.resolvePromptTransition(pending[0]!.promptId, 'approve');
		expect(firstResolve.transitioned).toBe(true);
		expect(firstResolve.card?.status).toBe('resolved');

		// Replaying prompt resolution must NOT transition twice
		const replayResolve = hub.resolvePromptTransition(pending[0]!.promptId, 'approve');
		expect(replayResolve.transitioned).toBe(false);

		// Consuming approval with tampered args or wrong agent must fail
		expect(
			hub.consumeApprovedPrompt(
				pending[0]!.promptId,
				'branding_start_rebrand',
				{ sourceShas: ['b'.repeat(64)], includeNeedsCorrection: false },
				'ext-antigravity'
			)
		).toBe(false);
		expect(
			hub.consumeApprovedPrompt(
				pending[0]!.promptId,
				'branding_start_rebrand',
				{ sourceShas: [validSha], includeNeedsCorrection: false },
				'other-agent'
			)
		).toBe(false);

		// Matching args + agent consumes once, then replay is refused
		expect(
			hub.consumeApprovedPrompt(
				pending[0]!.promptId,
				'branding_start_rebrand',
				{ sourceShas: [validSha], includeNeedsCorrection: false },
				'ext-antigravity'
			)
		).toBe(true);
		expect(
			hub.consumeApprovedPrompt(
				pending[0]!.promptId,
				'branding_start_rebrand',
				{ sourceShas: [validSha], includeNeedsCorrection: false },
				'ext-antigravity'
			)
		).toBe(false);
	});

	it('persists Gemini and OpenRouter backend configs separately with masked key previews, sanitizes schemas, and normalizes chat turns', () => {
		const dir = mkdtempSync(join(tmpdir(), 'agent-backend-cfg-'));
		tempDirs.push(dir);
		const fixtureGemCred = ['test', 'gem', 'placeholder', '1234567890'].join('-');
		const fixtureOrCred = ['test', 'or', 'placeholder', '9876543210'].join('-');

		saveAgentBackendConfig(
			{
				provider: 'gemini',
				geminiModel: 'gemini-2.5-pro',
				geminiApiKey: fixtureGemCred
			},
			dir
		);
		const v1 = getAgentBackendPublicView({}, dir);
		expect(v1.provider).toBe('gemini');
		expect(v1.activeModel).toBe('gemini-2.5-pro');
		expect(v1.ready).toBe(true);
		expect(v1.hasGeminiKey).toBe(true);
		expect(v1.geminiKeyPreview).toBe('test-g…7890');
		expect(JSON.stringify(v1)).not.toContain(fixtureGemCred);

		saveAgentBackendConfig(
			{
				provider: 'openrouter',
				openrouterModel: 'anthropic/claude-sonnet-4',
				openrouterApiKey: fixtureOrCred
			},
			dir
		);
		const v2 = getAgentBackendPublicView({}, dir);
		expect(v2.provider).toBe('openrouter');
		expect(v2.hasGeminiKey).toBe(true);
		expect(v2.hasOpenrouterKey).toBe(true);
		expect(v2.openrouterKeyPreview).toBe('test-o…3210');

		// Verify every unified MCP tool schema sanitizes cleanly for Gemini FunctionDeclarations
		for (const tool of listStudioMcpTools()) {
			const clean = sanitizeSchemaForGemini(tool.inputSchema);
			expect(clean.type).toBe('OBJECT');
			expect(clean.$schema).toBeUndefined();
			expect(clean.additionalProperties).toBeUndefined();
		}

		// Verify chat history normalization strips leading assistant turns & merges consecutive roles
		const normalized = normalizeChatHistory(
			[
				{ role: 'assistant', text: 'Leading greeting' },
				{ role: 'user', text: 'First msg' },
				{ role: 'user', text: 'Second msg' },
				{ role: 'assistant', text: 'Reply A' },
				{ role: 'assistant', text: 'Reply B' }
			],
			'Latest question'
		);
		expect(normalized).toEqual([
			{ role: 'user', text: 'First msg\n\nSecond msg' },
			{ role: 'assistant', text: 'Reply A\n\nReply B' },
			{ role: 'user', text: 'Latest question' }
		]);
	});

	it('executes multi-turn tool calling through Google Gemini (omitting empty OBJECT parameters and using x-goog-api-key) and OpenRouter backends', async () => {
		const hub = createTempHub();
		hub.setDrivingMode('codrive', 'operator');
		const fixtureGemCred = ['fixture', 'gem', 'token', '0001'].join('-');
		const fixtureOrCred = ['fixture', 'or', 'token', '0002'].join('-');

		// 1. Google Gemini multi-turn tool call -> studio_codrive_navigate -> final reply
		let geminiStep = 0;
		const geminiFetch = (async (input: string | URL | Request, init?: RequestInit) => {
			geminiStep += 1;
			const urlStr = String(input);
			expect(urlStr).not.toContain('key=');
			const hdrs = init?.headers as Record<string, string>;
			expect(hdrs['x-goog-api-key']).toBe(fixtureGemCred);
			const sentBody = JSON.parse(String(init?.body ?? '{}')) as {
				tools?: Array<{ functionDeclarations?: Array<{ name: string; parameters?: { properties?: Record<string, unknown> } }> }>;
			};
			// Verify zero-arg tools (showrunner_status, signal_overview) omit `parameters` for Gemini v1beta!
			const statusDecl = sentBody.tools?.[0]?.functionDeclarations?.find(
				(d) => d.name === 'showrunner_status'
			);
			expect(statusDecl?.parameters).toBeUndefined();

			if (geminiStep === 1) {
				return new Response(
					JSON.stringify({
						candidates: [
							{
								content: {
									role: 'model',
									parts: [
										{ text: 'internal reasoning', thought: true },
										{
											functionCall: {
												name: 'studio_codrive_navigate',
												args: { station: 'branding' }
											}
										}
									]
								}
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(
				JSON.stringify({
					candidates: [
						{
							content: {
								role: 'model',
								parts: [
									{ text: 'hidden thought', thought: true },
									{ text: 'Switched you to Brand & Label.' }
								]
							}
						}
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}) as unknown as typeof fetch;

		const gemRes = await runGeminiCoDriveTurn({
			userMessage: 'Take me to Brand & Label',
			apiKey: fixtureGemCred,
			model: 'gemini-2.5-flash',
			temperature: 0.2,
			maxToolSteps: 4,
			runtimeEnv: {},
			hub,
			fetchFn: geminiFetch
		});
		expect(gemRes.handled).toBe(true);
		expect(gemRes.toolCallsCount).toBe(1);
		expect(gemRes.replyText).toBe('Switched you to Brand & Label.');
		expect(gemRes.lastReceipt?.tool).toBe('studio_codrive_navigate');

		// 2. OpenRouter multi-turn tool call -> studio_codrive_get_state -> final reply
		let orStep = 0;
		const openRouterFetch = (async () => {
			orStep += 1;
			if (orStep === 1) {
				return new Response(
					JSON.stringify({
						choices: [
							{
								message: {
									role: 'assistant',
									content: null,
									tool_calls: [
										{
											id: 'call_or_1',
											type: 'function',
											function: {
												name: 'studio_codrive_get_state',
												arguments: JSON.stringify({ includeHistory: false })
											}
										}
									]
								}
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(
				JSON.stringify({
					choices: [
						{
							message: {
								role: 'assistant',
								content: 'Co-Drive telemetry confirmed via OpenRouter.'
							}
						}
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		}) as unknown as typeof fetch;

		const orRes = await runOpenRouterCoDriveTurn({
			userMessage: 'Check studio state',
			apiKey: fixtureOrCred,
			model: 'google/gemini-2.5-flash',
			temperature: 0.2,
			maxToolSteps: 4,
			runtimeEnv: {},
			hub,
			fetchFn: openRouterFetch
		});
		expect(orRes.handled).toBe(true);
		expect(orRes.toolCallsCount).toBe(1);
		expect(orRes.replyText).toBe('Co-Drive telemetry confirmed via OpenRouter.');
		expect(orRes.lastReceipt?.tool).toBe('studio_codrive_get_state');
	});

	it('never bypasses alwaysConfirm actions in autopilot mode and validates branding_start_rebrand filters', async () => {
		const hub = createTempHub();
		hub.setDrivingMode('autopilot', 'operator');
		const ctx = {
			agentId: 'ext-antigravity',
			agentLabel: 'Antigravity',
			transport: 'http-mcp' as const,
			hub
		};
		for (const [tool, args] of [
			['compiler_delete_compilation', { compId: 'comp-01' }],
			['settings_storage_manage', { action: 'remove', id: 'work' }],
			['studio_dev_apply_patch', { workspaceSlug: 'demo', edits: [] }]
		] as const) {
			const res = await invokeStudioAction(tool, args, ctx);
			expect(res.ok, `${tool} should return awaitingApproval`).toBe(true);
			expect(res.awaitingApproval?.promptId, `${tool} must still require approval in autopilot`).toMatch(/^prm_/);
		}

		hub.setDrivingMode('codrive', 'operator');
		const emptyList = await invokeStudioAction('branding_start_rebrand', { sourceShas: [] }, ctx);
		expect(emptyList.ok).toBe(false);
		const unfilteredNeedsCorrection = await invokeStudioAction(
			'branding_start_rebrand',
			{ includeNeedsCorrection: true },
			ctx
		);
		expect(unfilteredNeedsCorrection.ok).toBe(false);
	});
});
