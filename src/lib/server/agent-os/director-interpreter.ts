// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Internal Co-Drive Director Interpreter.
// Uses live operator telemetry (active station, selected video/artist, hovered
// target, player timecode, activeCompId) to execute real tools from the Unified
// Studio Action Registry directly when the operator chats in the app-wide
// Co-Drive rail. Any connected external MCP agent also receives the exact same
// operator chat message in real time via `studio_codrive_wait_signal`.

import { invokeStudioAction, type AgentCallContext } from './action-registry';
import { dispatchConfiguredAgentBackend, getAgentBackendPublicView } from './agent-backend';
import { getAgentOsHub } from './session-hub';
import type { AgentChatEntry, OaeiReceiptEnvelope } from './types';

export interface CoDriveMessageOptions {
	excludeChatId?: string;
	maxToolStepsOverride?: number;
}

export interface CoDriveMessageResult {
	entry: AgentChatEntry | null;
	busy?: boolean;
	activeTurnId?: string;
	aborted?: boolean;
}

function extractCompId(msg: string, telemetryCompId?: string | null): string | undefined {
	const match = msg.match(/\b(comp-\d{2})\b/i);
	if (match) return match[1].toLowerCase();
	if (telemetryCompId && /^comp-\d{2}$/u.test(telemetryCompId)) {
		return telemetryCompId;
	}
	return undefined;
}

function extractConceptBrief(msg: string): string {
	const cleaned = msg
		.replace(/\b(?:use|run|call)\s+compiler_(?:draft_from_concept|refine_concept_v4)\b/gi, '')
		.replace(/^\s*(?:to|for|with|on|:|-)+\s*/i, '')
		.trim();
	return cleaned.length >= 4
		? cleaned.slice(0, 800)
		: 'Curate a cohesive broadcast showcase from unplayed and rested local & remote gems.';
}

async function resolveActiveCompId(
	msg: string,
	telemetryCompId: string | null,
	ctx: AgentCallContext
): Promise<string | undefined> {
	const direct = extractCompId(msg, telemetryCompId);
	if (direct) return direct;
	const inspected = await invokeStudioAction('compiler_inspect_show', {}, ctx);
	if (!inspected.ok || !inspected.result) return undefined;
	const data = inspected.result as Record<string, unknown>;
	if (typeof data.activeCompId === 'string' && /^comp-\d{2}$/u.test(data.activeCompId)) {
		return data.activeCompId;
	}
	const comps = Array.isArray(data.compilations) ? data.compilations : [];
	for (const comp of comps) {
		if (comp && typeof comp === 'object') {
			const id = (comp as { id?: unknown; compId?: unknown }).id ?? (comp as { compId?: unknown }).compId;
			if (typeof id === 'string' && /^comp-\d{2}$/u.test(id)) return id;
		}
	}
	return undefined;
}

function replyFromAction(
	hub: ReturnType<typeof getAgentOsHub>,
	ctx: AgentCallContext,
	res: {
		ok: boolean;
		receipt: OaeiReceiptEnvelope;
		error?: { message?: string };
		awaitingApproval?: unknown;
	},
	fallbackSuccess?: string,
	fallbackError = 'Action failed.'
): CoDriveMessageResult {
	if (res.awaitingApproval) {
		return { entry: null }; // Approval card was already posted to chat by action-registry
	}
	const entry = hub.appendChat({
		sender: 'agent',
		agentId: ctx.agentId,
		agentLabel: ctx.agentLabel,
		text: res.ok
			? fallbackSuccess || res.receipt.layer1
			: res.error?.message || fallbackError,
		receipt: res.receipt
	});
	return { entry };
}

export async function handleOperatorCoDriveMessage(
	rawMessage: string,
	runtimeEnv: Record<string, unknown> = { ...process.env },
	options?: CoDriveMessageOptions
): Promise<CoDriveMessageResult> {
	const hub = getAgentOsHub();

	// 0. If a real LLM backend (Google Gemini or OpenRouter) or External MCP mode is active,
	// route through it first with full tool-calling access to the scoped Studio MCP tools.
	const dispatch = await dispatchConfiguredAgentBackend(rawMessage, runtimeEnv, hub, options);
	if (dispatch.busy) {
		return { entry: null, busy: true, activeTurnId: dispatch.activeTurnId };
	}
	if (dispatch.aborted) {
		return { entry: null, aborted: true };
	}
	if (dispatch.handled) {
		return { entry: dispatch.entry };
	}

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
	const activeCompId = snap.telemetry.activeCompId;

	// 1. Live awareness check ("what do you see", "where am i", "telemetry")
	if (/\b(what do you see|where am i|what am i looking at|my cursor|telemetry)\b/.test(lower)) {
		const res = await invokeStudioAction('studio_codrive_get_state', { includeHistory: false }, ctx);
		const t = snap.telemetry;
		const ptr = t.pointer
			? `Cursor at (${t.pointer.xPct.toFixed(0)}%, ${t.pointer.yPct.toFixed(0)}%)${t.pointer.hoveredTarget ? ` on **${t.pointer.hoveredTarget}** (${t.pointer.dwellMs}ms dwell)` : ''}.`
			: 'Cursor idle.';
		const player = t.player
			? ` Preview: ${t.player.variant} at ${t.player.currentTime.toFixed(1)}s / ${t.player.duration.toFixed(1)}s (${t.player.isPlaying ? 'playing' : 'paused'}).`
			: '';
		const compHint = t.activeCompId ? ` · Show **${t.activeCompId}**` : '';
		return {
			entry: hub.appendChat({
				sender: 'agent',
				agentId: ctx.agentId,
				agentLabel: ctx.agentLabel,
				text: `Watching **${t.station}**${compHint}${activeTitle ? ` · "${activeTitle}" (${activeArtist ?? 'Unknown'})` : ''}. ${ptr}${player} Mode: **${snap.drivingMode}**.`,
				receipt: res.receipt
			})
		};
	}

	// 2. Player transport co-driving ("outro", "intro", "play", "pause", "branded", "original")
	if (
		/^(?:check|jump(?:\s+to)?|go\s+to|show)\s+(?:the\s+)?(?:outro|closing(?:\s+label)?|end\s+label)$/i.test(
			lower
		) ||
		/^(?:outro|check outro)$/i.test(lower)
	) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'outro' }, ctx);
		return replyFromAction(
			hub,
			ctx,
			res,
			'Jumped preview to **Outro (-5.5s)** so we can inspect the closing lower-third.',
			'Could not jump to outro.'
		);
	}
	if (
		/^(?:check|jump(?:\s+to)?|go\s+to|show)\s+(?:the\s+)?(?:intro|opening(?:\s+label)?|start of (?:the )?(?:video|clip))$/i.test(
			lower
		) ||
		/^(?:intro|check intro)$/i.test(lower)
	) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'intro' }, ctx);
		return replyFromAction(
			hub,
			ctx,
			res,
			'Jumped preview to **Intro (0:00)**.',
			'Could not jump to intro.'
		);
	}
	if (/^(play|resume video)$/i.test(lower) || /\bplay video\b/.test(lower)) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'play' }, ctx);
		return replyFromAction(hub, ctx, res, 'Started video playback.', 'Could not play.');
	}
	if (/^(pause|stop video)$/i.test(lower) || /\bpause video\b/.test(lower)) {
		const res = await invokeStudioAction('studio_codrive_player', { action: 'pause' }, ctx);
		return replyFromAction(hub, ctx, res, 'Paused video playback.', 'Could not pause.');
	}
	if (/\bshow\s+(original|raw)\b/.test(lower)) {
		const res = await invokeStudioAction(
			'studio_codrive_player',
			{ action: 'variant', variant: 'original' },
			ctx
		);
		return replyFromAction(
			hub,
			ctx,
			res,
			'Switched monitor to **Original** source.',
			'Could not switch.'
		);
	}
	if (/\bshow\s+branded\b/.test(lower)) {
		const res = await invokeStudioAction(
			'studio_codrive_player',
			{ action: 'variant', variant: 'branded' },
			ctx
		);
		return replyFromAction(
			hub,
			ctx,
			res,
			'Switched monitor to **Branded** output.',
			'Could not switch.'
		);
	}

	// 3. SIGNAL Station Quick Actions (matched before generic navigation)
	if (/\b(flipper|open flipper|switch signal to flipper)\b/.test(lower)) {
		const spreadMatch = lower.match(/\bspread\s+(\d+)\b/);
		const res = await invokeStudioAction(
			'signal_flipper_navigate',
			{
				tab: 'flipper',
				...(spreadMatch ? { spreadIndex: Math.max(0, Number(spreadMatch[1]) - 1) } : {})
			},
			ctx
		);
		return replyFromAction(
			hub,
			ctx,
			res,
			undefined,
			'Could not navigate SIGNAL Flipper.'
		);
	}

	if (/\b(sync\s+(?:verified\s+)?signal\s+handles|sync handles.*brand|handles\s*(?:->|→|to)\s*brand)\b/.test(lower)) {
		const res = await invokeStudioAction('signal_sync_handles_to_branding', {}, ctx);
		return replyFromAction(
			hub,
			ctx,
			res,
			undefined,
			'Could not sync SIGNAL handles to Brand Review.'
		);
	}

	if (/\b(entity ontology|ontology graph|entity graph|signal_entity_graph)\b/.test(lower)) {
		const res = await invokeStudioAction('signal_entity_graph', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not load SIGNAL ontology graph.');
	}

	if (/\b(system health|studio status|storage status|disk usage|mcp status)\b/.test(lower)) {
		const res = await invokeStudioAction('settings_system_status', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not inspect studio system status.');
	}

	if (/\b(signal health|adapter health|signal adapters|check signal health|host diagnostics|diagnostics)\b/.test(lower)) {
		const res = await invokeStudioAction('signal_health', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not inspect SIGNAL adapter health.');
	}

	if (/\b(signal overview|assemble show issue|unverified cast|signal_overview)\b/.test(lower)) {
		const res = await invokeStudioAction('signal_overview', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not load SIGNAL overview.');
	}

	const signalSearchMatch = msg.match(
		/\b(?:search signal|signal search|search corpus|signal corpus|find in signal)\s*(?:for\s+)?(.+)/i
	);
	if (signalSearchMatch && signalSearchMatch[1]?.trim()) {
		const res = await invokeStudioAction(
			'signal_search',
			{ query: signalSearchMatch[1].trim().slice(0, 200) },
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'SIGNAL search failed.');
	}

	// 4. Concept Architect & Station Navigation
	if (/\b(open|show|launch)\s+(?:the\s+)?concept\s+architect\b/.test(lower)) {
		const res = await invokeStudioAction(
			'studio_codrive_navigate',
			{ station: 'compiler', drawer: 'concept_architect' },
			ctx
		);
		return replyFromAction(
			hub,
			ctx,
			res,
			'Opened **Concept Architect** in Show Compiler.',
			'Navigation refused.'
		);
	}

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
			return replyFromAction(
				hub,
				ctx,
				res,
				'Opened **Creator Attribution Directory**.',
				'Navigation refused.'
			);
		}
		if (raw === 'autopilot') {
			const res = await invokeStudioAction(
				'studio_codrive_navigate',
				{ station: 'branding', drawer: 'autopilot' },
				ctx
			);
			return replyFromAction(hub, ctx, res, 'Opened **Auto-Pilot** drawer.', 'Navigation refused.');
		}
		const stationMap: Record<string, 'inbox' | 'branding' | 'compiler' | 'master' | 'signal' | 'settings'> = {
			inbox: 'inbox',
			branding: 'branding',
			'brand & label': 'branding',
			library: 'compiler',
			compiler: 'compiler',
			'show compiler': 'compiler',
			master: 'master',
			signal: 'signal',
			research: 'signal',
			settings: 'settings'
		};
		const station = stationMap[raw.replace(/\s+/g, ' ')] ?? 'branding';
		const res = await invokeStudioAction('studio_codrive_navigate', { station }, ctx);
		return replyFromAction(hub, ctx, res, `Switched to **${station}**.`, 'Navigation refused.');
	}

	// 5. Show Compiler & Master Station Quick Actions
	if (/\b(compiler_refine_concept_v4|refine concept|concept v4|v4\s+(?:show|draft|concept)|draft\s+(?:a\s+)?v4\b|3-round|polish concept)\b/i.test(lower)) {
		const compId = extractCompId(msg, activeCompId);
		const res = await invokeStudioAction(
			'compiler_refine_concept_v4',
			{
				mode: 'preview',
				...(compId ? { compId } : {}),
				concept: extractConceptBrief(msg)
			},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Concept V4 refinement failed.');
	}

	if (/\b(compiler_draft_from_concept|draft from concept|propose a themed compilation|draft compilation)\b/.test(lower)) {
		const res = await invokeStudioAction(
			'compiler_draft_from_concept',
			{
				mode: 'preview',
				concept: extractConceptBrief(msg)
			},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Concept draft failed.');
	}

	if (/\b(compiler_contextual_catalog|search all sources|contextual catalog|remote sources)\b/.test(lower)) {
		const qMatch = msg.match(/\bfor\s+(.+)/i);
		const res = await invokeStudioAction(
			'compiler_contextual_catalog',
			{
				...(qMatch?.[1]?.trim() ? { q: qMatch[1].trim().slice(0, 200) } : {})
			},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Contextual catalog query failed.');
	}

	if (/\b(compiler_programming_analytics|analyze show flow|programming analytics|pacing improvements|show flow)\b/.test(lower)) {
		const compId = extractCompId(msg, activeCompId);
		const res = await invokeStudioAction(
			'compiler_programming_analytics',
			compId ? { compId } : {},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Programming analytics failed.');
	}

	if (/\b(compiler_suggest_transitions|suggest transitions|boundary fades|recommend transitions)\b/.test(lower)) {
		const compId = await resolveActiveCompId(msg, activeCompId, ctx);
		if (!compId) {
			return {
				entry: hub.appendChat({
					sender: 'agent',
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					text: 'No active compilation found yet. Open a compilation in **Show Compiler** (or specify `comp-01`) to suggest transitions.'
				})
			};
		}
		const res = await invokeStudioAction('compiler_suggest_transitions', { compId }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Transition suggestion failed.');
	}

	if (/\b(compiler_broadcast_history|broadcast history|play history|rested gems|unplayed gems|greatest hits)\b/.test(lower)) {
		const res = await invokeStudioAction('compiler_broadcast_history', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Broadcast history lookup failed.');
	}

	if (/\b(compiler_broadcast_status|broadcast status|broadcast readiness|ready for broadcast|master status|final review status)\b/.test(lower)) {
		const compId = extractCompId(msg, activeCompId);
		const res = await invokeStudioAction(
			'compiler_broadcast_status',
			compId ? { compId, pollRemoteHls: false } : { pollRemoteHls: false },
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Broadcast status check failed.');
	}

	if (/\b(compiler_night_overview|night overview|tonight'?s lineup|shows tonight|tonight'?s shows)\b/.test(lower)) {
		const res = await invokeStudioAction('compiler_night_overview', { pollRemoteHls: false }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Night overview failed.');
	}

	if (/\b(compiler_inspect_show|inspect show|active show|show lineup|check lineup)\b/.test(lower)) {
		const compId = extractCompId(msg, activeCompId);
		const res = await invokeStudioAction(
			'compiler_inspect_show',
			compId ? { compId } : {},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Show inspection failed.');
	}

	// 6. Inbox / Showrunner Station Quick Actions
	if (/\b(showrunner_status|showrunner status|inbox status|connected sources|check showrunner)\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_status', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not inspect Showrunner status.');
	}

	if (/\b(showrunner_list_submissions|list submissions|inbox submissions|show submissions|pending submissions|submissions queue)\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_list_submissions', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not list Showrunner submissions.');
	}

	if (/\b(showrunner_downloads_status|downloads? status|download queue|check downloads|active downloads)\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_downloads_status', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not inspect download queue.');
	}

	if (/\b(pause|stop)\s+autopilot\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_autopilot_control', { action: 'pause' }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not pause autopilot.');
	}

	if (/\b(start|resume|enable)\s+autopilot\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_autopilot_control', { action: 'resume' }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not resume autopilot.');
	}

	if (/\b(poll|sync)\s+(showrunner|inbox|downloads)\b/.test(lower)) {
		const res = await invokeStudioAction('showrunner_autopilot_control', { action: 'poll_now' }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Poll failed.');
	}

	// 7. Brand & Label Station Quick Actions & Contextual "Point & Fix"
	if (/\b(find|research)\s+(?:this\s+)?(?:creator|artist|handle)\b/.test(lower)) {
		if (!activeArtist) {
			return {
				entry: hub.appendChat({
					sender: 'agent',
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					text: 'Select a clip in Brand & Label first so I know which creator handle to research.'
				})
			};
		}
		const res = await invokeStudioAction(
			'signal_run_topic_research',
			{ subject: activeArtist, featuredWork: activeTitle ?? undefined },
			ctx
		);
		return replyFromAction(
			hub,
			ctx,
			res,
			undefined,
			`Research failed for ${activeArtist}.`
		);
	}

	if (/\b(branding_list_reviews|list reviews|branding queue|review queue|branding status|needs review)\b/.test(lower)) {
		const filter = /\b(needs review|review)\b/.test(lower)
			? 'review'
			: /\bflagged\b/.test(lower)
				? 'flagged'
				: /\bunbranded\b/.test(lower)
					? 'unbranded'
					: 'all';
		const res = await invokeStudioAction('branding_list_reviews', { filter }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not list Brand & Label reviews.');
	}

	if (/\b(branding_validate_signal|validate signal|validate handles|cross-check signal|verify with signal)\b/.test(lower)) {
		const res = await invokeStudioAction(
			'branding_validate_signal',
			activeSha && /^[a-f0-9]{64}$/.test(activeSha) && /\bthis\b/.test(lower)
				? { sourceShas: [activeSha] }
				: {},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'SIGNAL validation failed.');
	}

	if (/\b(branding_job_status|rebrand status|job status|branding jobs|render jobs|check rebrand)\b/.test(lower)) {
		const res = await invokeStudioAction('branding_job_status', {}, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not inspect re-brand jobs.');
	}

	if (/\b(run|check)\s+qc\b|\banalyze\b/.test(lower)) {
		const res = await invokeStudioAction(
			'branding_analyze_qc',
			activeSha && /^[a-f0-9]{64}$/.test(activeSha) ? { sourceShas: [activeSha] } : {},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'QC analysis failed.');
	}

	if (/\b(re-?brand|re-?render)\b/.test(lower)) {
		const res = await invokeStudioAction(
			'branding_start_rebrand',
			activeSha && /^[a-f0-9]{64}$/.test(activeSha) && /\bthis\b/.test(lower)
				? { sourceShas: [activeSha] }
				: {},
			ctx
		);
		return replyFromAction(hub, ctx, res, undefined, 'Re-brand refused.');
	}

	if (/\b(missing handles?|unattributed)\b/.test(lower)) {
		const res = await invokeStudioAction('branding_creators_list', { missingOnly: true }, ctx);
		return replyFromAction(hub, ctx, res, undefined, 'Could not inspect creators.');
	}

	// Helpful, friendly response when no AI model or external agent is connected yet
	const backend = getAgentBackendPublicView(runtimeEnv);
	const res = await invokeStudioAction('studio_codrive_get_state', { includeHistory: false }, ctx);
	const providerNames: Record<string, string> = {
		gemini: 'Google Gemini',
		openrouter: 'OpenRouter',
		openai: 'OpenAI',
		anthropic: 'Claude',
		fireworks: 'Fireworks AI',
		xai: 'xAI Grok',
		groq: 'Groq',
		mistral: 'Mistral AI',
		deepseek: 'DeepSeek',
		ollama: 'Ollama'
	};
	const selectedName = providerNames[backend.provider];
	const backendHint =
		selectedName && !backend.ready
			? `**${selectedName}** needs to finish connecting — click **Connect AI** above to sign in with 1 click or add your key.`
			: `Click **Connect AI** above to sign in with **OpenRouter (1-Click)**, link **Claude / Cursor / Gemini CLI / Codex**, or pick **Google Gemini, OpenAI, or Fireworks**.`;
	return {
		entry: hub.appendChat({
			sender: 'agent',
			agentId: ctx.agentId,
			agentLabel: 'Co-Drive',
			text: `No AI assistant is connected yet${activeTitle ? ` while viewing "${activeTitle}"` : ''}. ${backendHint} You can also tap any quick action below right away.`,
			receipt: res.receipt
		})
	};
}
