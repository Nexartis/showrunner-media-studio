// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Internal Co-Drive Director Interpreter.
// Uses live operator telemetry (active station, selected video/artist, hovered
// target, player timecode) to execute real tools from the Unified Studio Action
// Registry directly when the operator chats in the app-wide Co-Drive rail.
// Any connected external MCP agent also receives the exact same operator chat
// message in real time via `studio_codrive_wait_signal`.

import { invokeStudioAction, type AgentCallContext } from './action-registry';
import { dispatchConfiguredAgentBackend, getAgentBackendPublicView } from './agent-backend';
import { getAgentOsHub } from './session-hub';
import type { AgentChatEntry } from './types';

export async function handleOperatorCoDriveMessage(
	rawMessage: string,
	runtimeEnv: Record<string, unknown> = { ...process.env }
): Promise<AgentChatEntry | null> {
	const hub = getAgentOsHub();
	// 0. If a real LLM backend (Google Gemini or OpenRouter) or External MCP mode is active,
	// route through it first with full tool-calling access to all 23 unified Studio MCP tools!
	const llmReply = await dispatchConfiguredAgentBackend(rawMessage, runtimeEnv, hub);
	if (llmReply) return llmReply;

	const snap = hub.getSnapshot();
	const msg = rawMessage.trim();
	const lower = msg.toLowerCase();
	const ctx: AgentCallContext = {
		agentId: 'internal-director',
		agentLabel: 'Director',
		transport: 'internal-director',
		runtimeEnv,
		hub
	};

	const activeSha = snap.telemetry.selectedItemId;
	const activeTitle = snap.telemetry.selectedTitle;
	const activeArtist = snap.telemetry.selectedArtist;

	// 1. Live awareness check ("what do you see", "where am i", "status")
	if (/\b(what do you see|where am i|what am i looking at|my cursor|telemetry)\b/.test(lower)) {
		const res = await invokeStudioAction('studio_codrive_get_state', { includeHistory: false }, ctx);
		const t = snap.telemetry;
		const ptr = t.pointer
			? `Cursor at (${t.pointer.xPct.toFixed(0)}%, ${t.pointer.yPct.toFixed(0)}%)${t.pointer.hoveredTarget ? ` on **${t.pointer.hoveredTarget}** (${t.pointer.dwellMs}ms dwell)` : ''}.`
			: 'Cursor idle.';
		const player = t.player
			? ` Preview: ${t.player.variant} at ${t.player.currentTime.toFixed(1)}s / ${t.player.duration.toFixed(1)}s (${t.player.isPlaying ? 'playing' : 'paused'}).`
			: '';
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: `Watching **${t.station}**${activeTitle ? ` · "${activeTitle}" (${activeArtist ?? 'Unknown'})` : ''}. ${ptr}${player} Mode: **${snap.drivingMode}**.`,
			receipt: res.receipt
		});
	}

	// 2. Player transport co-driving ("outro", "intro", "play", "pause", "branded", "original")
	if (
		/^(?:check|jump(?:\s+to)?|go\s+to|show)\s+(?:the\s+)?(?:outro|closing(?:\s+label)?|end\s+label)$/i.test(
			lower
		) ||
		/^(?:outro|check outro)$/i.test(lower)
	) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'outro' }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok
				? 'Jumped preview to **Outro (-5.5s)** so we can inspect the closing lower-third.'
				: res.error?.message || 'Could not jump to outro.',
			receipt: res.receipt
		});
	}
	if (
		/^(?:check|jump(?:\s+to)?|go\s+to|show)\s+(?:the\s+)?(?:intro|opening(?:\s+label)?|start of (?:the )?(?:video|clip))$/i.test(
			lower
		) ||
		/^(?:intro|check intro)$/i.test(lower)
	) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'intro' }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? 'Jumped preview to **Intro (0:00)**.' : res.error?.message || 'Could not jump to intro.',
			receipt: res.receipt
		});
	}
	if (/^(play|resume video)$/i.test(lower) || /\bplay video\b/.test(lower)) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'play' }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? 'Started video playback.' : res.error?.message || 'Could not play.',
			receipt: res.receipt
		});
	}
	if (/^(pause|stop video)$/i.test(lower) || /\bpause video\b/.test(lower)) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'pause' }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? 'Paused video playback.' : res.error?.message || 'Could not pause.',
			receipt: res.receipt
		});
	}
	if (/\bshow\s+(original|raw)\b/.test(lower)) {
		const res = await invokeStudioAction(
			'studio_codrive_player',
			{ action: 'variant', variant: 'original' },
			ctx
		);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? 'Switched monitor to **Original** source.' : res.error?.message || 'Could not switch.',
			receipt: res.receipt
		});
	}
	if (/\bshow\s+branded\b/.test(lower)) {
		const res = await invokeStudioAction(
			'studio_codrive_player',
			{ action: 'variant', variant: 'branded' },
			ctx
		);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? 'Switched monitor to **Branded** output.' : res.error?.message || 'Could not switch.',
			receipt: res.receipt
		});
	}

	// 3. Station & Drawer Navigation
	const navMatch = lower.match(
		/\b(?:go to|open|switch to|show)\s+(inbox|branding|brand\s*&\s*label|library|compiler|show compiler|master|signal|research|settings|handles|creator directory|creators|autopilot)\b/
	);
	if (navMatch) {
		const raw = navMatch[1];
		if (raw === 'handles' || raw === 'creator directory' || raw === 'creators') {
			const res = await invokeStudioAction(
				'studio_codrive_navigate',
				{ station: 'branding', drawer: 'creators' },
				ctx
			);
			return hub.appendChat({
				sender: 'agent',
				agentId: ctx.agentId,
				agentLabel: ctx.agentLabel,
				text: res.ok ? 'Opened **Creator Attribution Directory**.' : res.error?.message || 'Navigation refused.',
				receipt: res.receipt
			});
		}
		if (raw === 'autopilot') {
			const res = await invokeStudioAction(
				'studio_codrive_navigate',
				{ station: 'branding', drawer: 'autopilot' },
				ctx
			);
			return hub.appendChat({
				sender: 'agent',
				agentId: ctx.agentId,
				agentLabel: ctx.agentLabel,
				text: res.ok ? 'Opened **Auto-Pilot** drawer.' : res.error?.message || 'Navigation refused.',
				receipt: res.receipt
			});
		}
		const stationMap: Record<string, 'inbox' | 'branding' | 'library' | 'compiler' | 'master' | 'signal' | 'settings'> = {
			inbox: 'inbox',
			branding: 'branding',
			'brand & label': 'branding',
			library: 'library',
			compiler: 'compiler',
			'show compiler': 'compiler',
			master: 'master',
			signal: 'signal',
			research: 'signal',
			settings: 'settings'
		};
		const station = stationMap[raw.replace(/\s+/g, ' ')] ?? 'branding';
		const res = await invokeStudioAction('studio_codrive_navigate', { station }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? `Switched to **${station}**.` : res.error?.message || 'Navigation refused.',
			receipt: res.receipt
		});
	}

	// 4. Contextual "Point & Fix" actions on the currently selected clip
	if (/\b(find|research)\s+(?:this\s+)?(?:creator|artist|handle)\b/.test(lower) && activeArtist) {
		const res = await invokeStudioAction(
			'signal_run_topic_research',
			{ subject: activeArtist, featuredWork: activeTitle ?? undefined },
			ctx
		);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok
				? res.receipt.layer1
				: res.error?.message || `Research failed for ${activeArtist}.`,
			receipt: res.receipt
		});
	}

	if (/\b(run|check)\s+qc\b|\banalyze\b/.test(lower)) {
		const res = await invokeStudioAction(
			'branding_analyze_qc',
			activeSha && /^[a-f0-9]{64}$/.test(activeSha) ? { sourceShas: [activeSha] } : {},
			ctx
		);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? res.receipt.layer1 : res.error?.message || 'QC analysis failed.',
			receipt: res.receipt
		});
	}

	if (/\b(re-?brand|re-?render)\b/.test(lower)) {
		const res = await invokeStudioAction(
			'branding_start_rebrand',
			activeSha && /^[a-f0-9]{64}$/.test(activeSha) && /\bthis\b/.test(lower)
				? { sourceShas: [activeSha] }
				: {},
			ctx
		);
		if (res.awaitingApproval) {
			return null; // Approval card was already posted to chat by action-registry
		}
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? res.receipt.layer1 : res.error?.message || 'Re-brand refused.',
			receipt: res.receipt
		});
	}

	if (/\b(poll|sync)\s+(showrunner|inbox|downloads)\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_autopilot_control', { action: 'poll_now' }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? res.receipt.layer1 : res.error?.message || 'Poll failed.',
			receipt: res.receipt
		});
	}

	if (/\b(missing handles?|unattributed)\b/.test(lower)) {
		const res = await invokeStudioAction('branding_creators_list', { missingOnly: true }, ctx);
		return hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			text: res.ok ? res.receipt.layer1 : res.error?.message || 'Could not inspect creators.',
			receipt: res.receipt
		});
	}

	// Helpful contextual response when running in Local Director mode (or LLM selected without API key)
	const backend = getAgentBackendPublicView(runtimeEnv);
	const res = await invokeStudioAction('studio_codrive_get_state', { includeHistory: false }, ctx);
	const backendHint =
		backend.provider === 'gemini' || backend.provider === 'openrouter'
			? `**${backend.provider === 'gemini' ? 'Google Gemini' : 'OpenRouter'}** is selected but needs an API key — click **Backend** above to paste your key.`
			: `For full conversational co-driving, click **Backend** above to connect **Google Gemini** or **OpenRouter**.`;
	return hub.appendChat({
		sender: 'agent',
		agentId: ctx.agentId,
		agentLabel: ctx.agentLabel,
		text: `Watching **${snap.telemetry.station}**${activeTitle ? ` ("${activeTitle}")` : ''}. Quick commands work immediately (**"what do you see"**, **"check outro"**, **"open creator directory"**, **"missing handles"**, **"run qc"**, **"re-brand this"**). ${backendHint}`,
		receipt: res.receipt
	});
}
