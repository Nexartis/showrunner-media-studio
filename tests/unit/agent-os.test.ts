// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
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

	it('gates operator_confirm tools behind a 1-click OAEI approval card in Co-Drive mode', async () => {
		const hub = createTempHub();
		hub.setDrivingMode('codrive', 'operator');

		const res = await invokeStudioAction(
			'branding_start_rebrand',
			{ sourceSha256s: ['sha-test-1'] },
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

		const resolved = hub.resolvePrompt(pending[0]!.promptId, 'reject');
		expect(resolved?.status).toBe('resolved');
		expect(resolved?.selectedOptionId).toBe('reject');
		expect(hub.getSnapshot().pendingPrompts.length).toBe(0);
	});
});
