// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { coinReceiptId } from '@nexartis/receipts';
import { z } from 'zod';
import type { RequestHandler } from './$types';
import { refusalBody } from '$lib/server/api-response';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { requireLocalControlPlane } from '../../local/_control-plane';

const agentChatSchema = z.object({
	message: z.string().trim().min(1).max(4000),
	sessionId: z.string().max(200).optional(),
	state: z.record(z.string(), z.unknown()).optional()
});

interface AgentChatRequest {
	message: string;
	sessionId?: string;
	state?: {
		activeSmartMode?: string;
		stationBugPosition?: string;
		stationBugColor?: string;
		showVignette?: boolean;
		showSafeAreas?: boolean;
		showVerticalGuide?: boolean;
		autoDucking?: boolean;
		duckingAmountDb?: number;
		clipCount?: number;
		totalDuration?: number;
	};
}

interface AgentAction {
	type:
		| 'list_compilation_drafts'
		| 'load_compilation_draft'
		| 'save_compilation_draft'
		| 'request_export_review'
		| 'apply_smart_mix'
		| 'shuffle_clips'
		| 'auto_choreograph'
		| 'set_transition'
		| 'update_branding'
		| 'toggle_vignette'
		| 'toggle_safe_areas'
		| 'toggle_vertical_guide'
		| 'set_audio_ducking'
		| 'set_loudness_normalize'
		| 'render_master'
		| 'select_clip'
		| 'playback_play'
		| 'playback_pause'
		| 'playback_seek'
		| 'showrunner_one_click_package'
		| 'showrunner_team_distribute'
		| 'showrunner_download_approved'
		| 'showrunner_compute_splitsheet'
		| 'navigate_station'
		| 'set_aspect_ratio'
		| 'toggle_premiere_badge'
		| 'open_programming_audit'
		| 'open_create_compilation'
		| 'open_render_dialog'
		| 'open_render_queue'
		| 'open_publish_handoff'
		| 'refresh_show_compiler'
		| 'switch_compiler_subview';
	payload?: Record<string, unknown>;
}

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;

	const startedAt = Date.now();
	let raw: unknown;
	try {
		raw = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return new Response(JSON.stringify(refusalBody(error.errorClass, error.message)), {
				status: error.status,
				headers: { 'content-type': 'application/json' }
			});
		}
		return new Response(
			JSON.stringify(refusalBody('chat_request_invalid', 'A chat request needs a message string.')),
			{ status: 400, headers: { 'content-type': 'application/json' } }
		);
	}
	const parsed = agentChatSchema.safeParse(raw);
	if (!parsed.success) {
		return new Response(
			JSON.stringify(refusalBody('chat_request_invalid', 'A chat request needs a message string.')),
			{ status: 400, headers: { 'content-type': 'application/json' } }
		);
	}
	const body = parsed.data as AgentChatRequest;
	try {
		const message = body.message.trim().toLowerCase();
		const receiptId = coinReceiptId();
		const timestamp = new Date().toISOString();
		// Measured for this request — never a constant. The operator reads it as evidence.
		const executionLatencyMs = Date.now() - startedAt;

		let reply = '';
		let action: AgentAction | null = null;
		let toolCall: {
			name: string;
			args: Record<string, unknown>;
			status: 'completed' | 'running';
		} | null = null;
		let picker: {
			question: string;
			options: Array<{ id: string; label: string; description: string }>;
		} | null = null;

		// 1. Showrunner 1-Click Operations & High-Level Package Directives
		const readOnly =
			/\b(?:do not|don't|dont|never|without|must not)\b|\bno\s+(?:render|export|publish|changes?)\b|\b(?:capabilities|capability|explain|describe)\b|^(?:what|how|can|could|would|is|are)\b/.test(
				message
			);
		if (readOnly) {
			reply =
				'Read-only response: no editing, rendering, export, approval or publication was requested. Saved weekly drafts can be listed, loaded and saved; credits and source holds remain visible. Final export is operator-owned.';
		} else if (/\b(?:list|show)\b.*\bdrafts?\b/.test(message)) {
			action = { type: 'list_compilation_drafts' };
			reply = 'Requested the saved draft list. The canvas will report the result.';
		} else if (/\b(?:load|open)\b.*\bdraft\b/.test(message)) {
			const number = message.match(/\bdraft\s+(\d+)\b/);
			action = {
				type: 'load_compilation_draft',
				payload: { draftIndex: Math.max(0, Number(number?.[1] ?? 1) - 1) }
			};
			reply = 'Requested a saved weekly draft. Unsaved edits require confirmation before loading.';
		} else if (/\bsave\b.*\bdraft\b/.test(message)) {
			action = { type: 'save_compilation_draft' };
			reply =
				'Requested a revision-checked draft save. The canvas will report success or a conflict; this is not approval or export.';
		} else if (/\b(?:programming\s+audit|run\s+audit|open\s+audit|\baudit\b)\b/.test(message)) {
			action = { type: 'open_programming_audit' };
			toolCall = { name: 'dj_sets_programming_audit', args: {}, status: 'completed' };
			reply = 'Requested the Programming Audit panel for the current running order.';
		} else if (/\b(?:render\s+queue|show\s+jobs|render\s+jobs)\b/.test(message)) {
			action = { type: 'open_render_queue' };
			toolCall = { name: 'dj_sets_render_queue_list', args: {}, status: 'completed' };
			reply = 'Requested the durable render queue view.';
		} else if (/\b(?:track\s+list|publish\s+handoff|showrunner\s+playlist|handoff)\b/.test(message)) {
			action = { type: 'open_publish_handoff' };
			toolCall = { name: 'dj_sets_export_showrunner_playlist', args: { handoff: true }, status: 'completed' };
			reply = 'Requested the Showrunner Track List and Publish Handoff modal.';
		} else if (/\b(?:new|create)\s+compilation\b/.test(message)) {
			action = { type: 'open_create_compilation' };
			toolCall = { name: 'dj_sets_create_compilation', args: {}, status: 'completed' };
			reply = 'Requested the New Compilation dialog. Operator confirmation is required to create a show.';
		} else if (/\b(?:multi-track|multitrack|\bnle\b)\b/.test(message)) {
			action = { type: 'switch_compiler_subview', payload: { subView: 'nle' } };
			toolCall = { name: 'switch_compiler_subview', args: { subView: 'nle' }, status: 'completed' };
			reply = 'Requested switching Show Compiler to the Multi-Track NLE view.';
		} else if (/\b(?:bumper\s+studio|fill-in|ai\s+bumper)\b/.test(message)) {
			action = { type: 'switch_compiler_subview', payload: { subView: 'bumper' } };
			toolCall = { name: 'switch_compiler_subview', args: { subView: 'bumper' }, status: 'completed' };
			reply = 'Requested switching Show Compiler to the AI Bumper & Fill-In view.';
		} else if (/\b(?:open|go\s+to|switch\s+to)\b.*\b(?:master|deliver|delivery)\b|\bmaster\s*&\s*deliver\b/.test(message)) {
			action = { type: 'navigate_station', payload: { station: 'master' } };
			toolCall = { name: 'station_navigate', args: { station: 'master' }, status: 'completed' };
			reply = 'Requested navigating to the Master & Deliver station.';
		} else if (/\b(?:running\s+order|show\s+compiler)\b/.test(message)) {
			action = { type: 'navigate_station', payload: { station: 'compiler' } };
			toolCall = { name: 'station_navigate', args: { station: 'compiler' }, status: 'completed' };
			reply = 'Requested navigating to the Show Compiler station.';
		} else if (/\b(?:open|go\s+to|switch\s+to)\b.*\b(?:inbox|submissions)\b/.test(message)) {
			action = { type: 'navigate_station', payload: { station: 'inbox' } };
			toolCall = { name: 'station_navigate', args: { station: 'inbox' }, status: 'completed' };
			reply = 'Requested navigating to the Inbox & Sync station.';
		} else if (/\b(?:open|go\s+to|switch\s+to)\b.*\b(?:library|curation)\b/.test(message)) {
			action = { type: 'navigate_station', payload: { station: 'compiler' } };
			toolCall = { name: 'station_navigate', args: { station: 'compiler' }, status: 'completed' };
			reply = 'Requested navigating to the Show Compiler library & running order station.';
		} else if (/\b(?:refresh|reload)\b.*\b(?:compiler|order|state)\b/.test(message)) {
			action = { type: 'refresh_show_compiler' };
			toolCall = { name: 'dj_sets_inspect', args: {}, status: 'completed' };
			reply = 'Requested refreshing Show Compiler state from disk.';
		} else if (/\b(?:render|export|master|package|publish)\b|1-click|one click/.test(message)) {
			action = { type: 'request_export_review' };
			reply =
				'No render or export started. Final export requires explicit operator review and resolved holds.';
		} else if (
			message.includes('package') ||
			message.includes('1-click') ||
			message.includes('one click') ||
			message.includes('publish ric')
		) {
			const mode = message.includes('teaser')
				? 'fast-teaser'
				: message.includes('ambient')
					? 'ambient-flow'
					: message.includes('showcase')
						? 'premiere-showcase'
						: 'broadcast-prime';
			action = { type: 'showrunner_one_click_package', payload: { smartMixMode: mode } };
			toolCall = {
				name: 'showrunner_one_click_package',
				args: {
					smartMixMode: mode,
					encoder: 'mac-hardware-h264',
					loudnessNormalize: true,
					splitSheetMode: 'pro-rata-duration',
					autoPublishRic: false
				},
				status: 'completed'
			};
			reply = `Triggered **Showrunner 1-Click Master Assembly** (Mode: **${mode}**). Render and split sheet only. Registry publish is refused until a roundtrip is bound — no DID and no publication receipt.`;
		} else if (
			message.includes('distribute') ||
			message.includes('assign team') ||
			message.includes('workload')
		) {
			action = { type: 'showrunner_team_distribute' };
			toolCall = {
				name: 'showrunner_team_manage',
				args: { action: 'auto_distribute', balanceLoad: true },
				status: 'completed'
			};
			reply = `Requested preview workload distribution across active team members. The workspace must report the actual assignment result.`;
		} else if (message.includes('download approved') || message.includes('batch download')) {
			action = { type: 'showrunner_download_approved' };
			toolCall = {
				name: 'showrunner_download_batch',
				args: { kind: 'original', includeMetadataText: true },
				status: 'completed'
			};
			reply = `Added approved records to the preview download queue. No transfer is configured, so no bytes were fetched and no SHA-256 custody or metadata package exists.`;
		} else if (
			message.includes('rebalance') ||
			message.includes('compute split') ||
			message.includes('calculate split') ||
			(message.includes('split') && !message.includes('sheet')) ||
			message.includes('royalty')
		) {
			action = { type: 'showrunner_compute_splitsheet' };
			toolCall = {
				name: 'showrunner_splitsheet_compute',
				args: { mode: 'pro-rata', showrunnerFeePercent: 10 },
				status: 'completed'
			};
			reply = `Computed split allocations only. Media Studio performs no payout or playout routing and mints no DIDs; creators without bound identity evidence stay unbound.`;
		}

		// 2. Smart Mix Presets
		else if (message.includes('prime') || message.includes('broadcast')) {
			action = { type: 'apply_smart_mix', payload: { mode: 'broadcast-prime' } };
			toolCall = {
				name: 'apply_smart_mix',
				args: { mode: 'broadcast-prime', cutLength: '8.0s', bug: 'coral', ducking: '-14dB' },
				status: 'completed'
			};
			reply = `Applied **Broadcast Prime** 1-Button Mix. All 5 segments set to 8.0s with alternating circlecrop/dissolve transitions, coral station bug top-right, and -14dB voiceover ducking.`;
		} else if (
			message.includes('teaser') ||
			message.includes('fast-cut') ||
			(message.includes('fast') && message.includes('cut'))
		) {
			action = { type: 'apply_smart_mix', payload: { mode: 'fast-teaser' } };
			toolCall = {
				name: 'apply_smart_mix',
				args: { mode: 'fast-teaser', cutLength: '5.5s', accents: '#38bdf8' },
				status: 'completed'
			};
			reply = `Applied **Fast-Cut Teaser** mode. Paced to 5.5s high-energy cuts with wipeleft/smoothleft transitions and electric cyan social identifiers.`;
		} else if (
			message.includes('ambient') ||
			message.includes('chill') ||
			message.includes('flow')
		) {
			action = { type: 'apply_smart_mix', payload: { mode: 'ambient-flow' } };
			toolCall = {
				name: 'apply_smart_mix',
				args: { mode: 'ambient-flow', cutLength: '12.0s', vignette: true },
				status: 'completed'
			};
			reply = `Configured **Ambient Deep Flow**. Set 12.0s extended cuts with soft dissolves, bottom vignette enabled for text contrast, and monochrome white station bug.`;
		} else if (message.includes('premiere badge')) {
			action = { type: 'toggle_premiere_badge' };
			toolCall = { name: 'toggle_premiere_badge', args: {}, status: 'completed' };
			reply = `Toggled World Premiere gold badge overlay for the selected clip.`;
		} else if (message.includes('premiere') || message.includes('showcase')) {
			action = { type: 'apply_smart_mix', payload: { mode: 'premiere-showcase' } };
			toolCall = {
				name: 'apply_smart_mix',
				args: { mode: 'premiere-showcase', goldBadges: true, position: 'top-left' },
				status: 'completed'
			};
			reply = `Activated **Premiere Showcase** mode. Highlighting all creator DIDs with World Premiere gold badges and top-left station branding.`;
		}

		// 2. Audio DSP: Ducking & Loudness Normalization
		else if (message.includes('duck')) {
			const dbMatch = message.match(/-?(\d+)/);
			const dbValue = dbMatch ? -Math.abs(parseInt(dbMatch[1], 10)) : -16;
			action = {
				type: 'set_audio_ducking',
				payload: { autoDucking: true, duckingAmountDb: dbValue }
			};
			toolCall = {
				name: 'configure_audio_ducking',
				args: { autoDucking: true, duckingAmountDb: dbValue, threshold: 0.03, ratio: 8 },
				status: 'completed'
			};
			reply = `Configured **A2 Sidechain Voiceover Ducking** to **${dbValue}dB** attenuation. Video bed music will automatically duck when speech is active.`;
		} else if (
			message.includes('loudness') ||
			message.includes('normalize') ||
			message.includes('r128') ||
			message.includes('lufs')
		) {
			const enabled = !message.includes('off') && !message.includes('disable');
			action = { type: 'set_loudness_normalize', payload: { enabled } };
			toolCall = {
				name: 'set_ebu_r128_loudness',
				args: { enabled, targetLufs: -14, maxTruePeak: -2.0 },
				status: 'completed'
			};
			reply = enabled
				? `Enabled **EBU R128 Broadcast Loudness Normalization** (-14 LUFS target, -2 dBTP true peak).`
				: `Disabled EBU R128 Loudness Normalization.`;
		}

		// 3. Shuffle & Sequence Ordering
		else if (message.includes('shuffle') || message.includes('random')) {
			action = { type: 'shuffle_clips' };
			toolCall = {
				name: 'shuffle_sequence',
				args: { method: 'tempo_balanced_permutation' },
				status: 'completed'
			};
			reply = `Shuffled compilation sequence. Preserved cut-point transitions and re-anchored cumulative playback timeline.`;
		}

		// 4. Transitions
		else if (
			message.includes('circlecrop') ||
			message.includes('circleclose') ||
			message.includes('circleopen') ||
			message.includes('dissolve') ||
			message.includes('smoothleft') ||
			message.includes('smoothright') ||
			message.includes('radial') ||
			message.includes('fade') ||
			message.includes('wipeleft') ||
			message.includes('pixelize')
		) {
			let tType = 'dissolve';
			for (const t of [
				'circlecrop',
				'circleclose',
				'circleopen',
				'dissolve',
				'smoothleft',
				'smoothright',
				'radial',
				'fade',
				'wipeleft',
				'pixelize'
			]) {
				if (message.includes(t)) {
					tType = t;
					break;
				}
			}
			action = {
				type: 'set_transition',
				payload: { transitionType: tType, durationSeconds: 0.75 }
			};
			toolCall = {
				name: 'set_global_transition',
				args: { type: tType, durationSeconds: 0.75 },
				status: 'completed'
			};
			reply = `Set all cut transitions to **${tType}** (0.75s overlap duration).`;
		} else if (message.includes('choreograph') || message.includes('transition')) {
			action = { type: 'auto_choreograph' };
			toolCall = {
				name: 'auto_choreograph_transitions',
				args: { palette: ['circlecrop', 'dissolve', 'smoothleft', 'radial', 'fade'] },
				status: 'completed'
			};
			reply = `Auto-choreographed 5 dynamic broadcast transitions across cut boundaries so no style repeats consecutively.`;
		}

		// 5. Branding, Bug & Guides
		else if (message.includes('bug') || message.includes('logo')) {
			const pos = message.includes('left')
				? 'top-left'
				: message.includes('bottom-right')
					? 'bottom-right'
					: message.includes('bottom-left')
						? 'bottom-left'
						: 'top-right';
			const col = message.includes('white') ? 'white' : 'coral';
			action = { type: 'update_branding', payload: { position: pos, color: col } };
			toolCall = {
				name: 'configure_station_branding',
				args: { position: pos, color: col, asset: 'ai-logo-coral.png' },
				status: 'completed'
			};
			reply = `Updated station bug branding to **${pos}** with **${col}** color profile.`;
		} else if (message.includes('vignette')) {
			action = { type: 'toggle_vignette' };
			toolCall = {
				name: 'toggle_bottom_vignette',
				args: { featheredHeight: '45%' },
				status: 'completed'
			};
			reply = `Toggled feathered bottom vignette layer to guarantee typography readability over bright footage.`;
		} else if (message.includes('aspect') || message.includes('reframe')) {
			const aspect =
				message.includes('vertical') || message.includes('9:16') || message.includes('shorts')
					? '9:16'
					: '16:9';
			action = { type: 'set_aspect_ratio', payload: { aspect } };
			toolCall = { name: 'set_aspect_ratio', args: { aspect }, status: 'completed' };
			reply = `Configured canvas re-framing for **${aspect}** (${aspect === '9:16' ? 'TikTok / Reels / Shorts Vertical Safe' : '16:9 Broadcast Master'}).`;
		} else if (
			message.includes('shorts') ||
			message.includes('9:16') ||
			message.includes('vertical')
		) {
			action = { type: 'toggle_vertical_guide' };
			toolCall = {
				name: 'toggle_9_16_crop_overlay',
				args: { aspect: '9:16', centerLocked: true },
				status: 'completed'
			};
			reply = `Toggled **9:16 Vertical Shorts** safe crop preview overlay.`;
		} else if (message.includes('safe') || message.includes('guide')) {
			action = { type: 'toggle_safe_areas' };
			toolCall = {
				name: 'toggle_smpte_guides',
				args: { actionSafe: '90%', titleSafe: '80%' },
				status: 'completed'
			};
			reply = `Toggled SMPTE broadcast safe area guides on the monitor canvas.`;
		}

		// 6. Clip Selection
		else if (message.includes('select') && (message.includes('clip') || message.match(/\d/))) {
			const match = message.match(/\d+/);
			const clipNum = match ? parseInt(match[0], 10) : 1;
			const clipIdx = Math.max(0, clipNum - 1);
			action = { type: 'select_clip', payload: { clipIndex: clipIdx } };
			toolCall = {
				name: 'select_timeline_clip',
				args: { clipIndex: clipIdx, clipNumber: clipNum },
				status: 'completed'
			};
			reply = `Selected **Clip ${clipNum}** on the timeline canvas. Inspector tabs updated to inspect clip typography and trim timing.`;
		}

		// 7. Playback Transport
		else if (
			message === 'play' ||
			message.includes('start playback') ||
			message.includes('resume')
		) {
			action = { type: 'playback_play' };
			toolCall = { name: 'transport_play', args: {}, status: 'completed' };
			reply = `Starting playback from current playhead position.`;
		} else if (message === 'pause' || message === 'stop' || message.includes('pause playback')) {
			action = { type: 'playback_pause' };
			toolCall = { name: 'transport_pause', args: {}, status: 'completed' };
			reply = `Paused playback.`;
		} else if (
			message.includes('rewind') ||
			message.includes('jump start') ||
			message.includes('beginning')
		) {
			action = { type: 'playback_seek', payload: { time: 0 } };
			toolCall = { name: 'transport_seek', args: { timeSeconds: 0 }, status: 'completed' };
			reply = `Rewound playhead to **00:00.00**.`;
		}

		// 8. Station Navigation Directives
		else if (message.includes('branding') || message.includes('label')) {
			action = { type: 'navigate_station', payload: { station: 'branding' } };
			toolCall = { name: 'station_navigate', args: { station: 'branding' }, status: 'completed' };
			reply = `Opening **Branding Review** for incoming labels and SIGNAL validation.`;
		} else if (message.includes('settings') || message.includes('preference')) {
			action = { type: 'navigate_station', payload: { station: 'settings' } };
			toolCall = { name: 'station_navigate', args: { station: 'settings' }, status: 'completed' };
			reply = `Opening **Operator Preferences & macOS Settings** station.`;
		} else if (message.includes('review') && message.includes('queue')) {
			action = { type: 'navigate_station', payload: { station: 'review' } };
			toolCall = { name: 'station_navigate', args: { station: 'review' }, status: 'completed' };
			reply = `Navigating to **Review Queue** station for rights and quality review.`;
		} else if (message.includes('intake') || message.includes('ingest') || message.includes('qc')) {
			action = { type: 'navigate_station', payload: { station: 'intake' } };
			toolCall = { name: 'station_navigate', args: { station: 'intake' }, status: 'completed' };
			reply = `Navigating to **Media Intake & Technical ffprobe QC** station.`;
		} else if (message.includes('split') && message.includes('sheet')) {
			action = {
				type: 'navigate_station',
				payload: { station: 'command', tab: 'splitsheets' }
			};
			toolCall = {
				name: 'station_navigate',
				args: { station: 'command', tab: 'splitsheets' },
				status: 'completed'
			};
			reply = `Opening **Command → Split Sheets**. Media Studio shows split allocations only; no payout, playout routing, or DID minting.`;
		} else if (
			message.includes('studio') ||
			message.includes('clip studio') ||
			message.includes('generator')
		) {
			action = { type: 'navigate_station', payload: { station: 'studio' } };
			toolCall = { name: 'station_navigate', args: { station: 'studio' }, status: 'completed' };
			reply = `Navigating to **Clip Production Studio & AI Generator** station.`;
		} else if (
			message.includes('command') ||
			message.includes('portal') ||
			message.includes('submissions')
		) {
			action = { type: 'navigate_station', payload: { station: 'command' } };
			toolCall = { name: 'station_navigate', args: { station: 'command' }, status: 'completed' };
			reply = `Navigating to **Showrunner Command Hub & Submissions** station.`;
		} else if (
			message.includes('compilation') ||
			message.includes('timeline') ||
			message.includes('nle')
		) {
			action = { type: 'navigate_station', payload: { station: 'compilation' } };
			toolCall = {
				name: 'station_navigate',
				args: { station: 'compilation' },
				status: 'completed'
			};
			reply = `Navigating to **Compilation NLE Workstation** station.`;
		} else if (message.includes('team') || message.includes('producer')) {
			action = {
				type: 'navigate_station',
				payload: { station: 'command', tab: 'team' }
			};
			toolCall = {
				name: 'station_navigate',
				args: { station: 'command', tab: 'team' },
				status: 'completed'
			};
			reply = `Opening **Command → Team & Assignments**.`;
		} else if (message.includes('download')) {
			action = { type: 'navigate_station', payload: { station: 'downloads' } };
			toolCall = { name: 'station_navigate', args: { station: 'downloads' }, status: 'completed' };
			reply = `Opening the **Download queue** station. Showrunner transfer is not configured, so entries stay preview-only.`;
		}

		// 9. Render Master Compilation
		else if (
			message.includes('render') ||
			message.includes('export') ||
			message.includes('master')
		) {
			const encoder = message.includes('prores') ? 'prores' : 'mac-hardware-h264';
			action = { type: 'render_master', payload: { encoder } };
			toolCall = {
				name: 'media_compilation_render',
				args: {
					encoder,
					format: '1920x1080p24',
					hardware: encoder === 'prores' ? 'ProRes 422 HQ (VideoToolbox)' : 'H.264 (VideoToolbox)',
					loudnessNormalize: true
				},
				status: 'running'
			};
			reply = `Initiating native hardware compilation render via **Apple Silicon VideoToolbox** (${encoder === 'prores' ? 'ProRes 422 HQ Broadcast Master' : 'Hardware H.264 1080p24'}). Compiling multi-input filter complex with transitions and EBU R128 audio ducking.`;
		}

		// 12. Help / Interactive Chooser
		else {
			reply = `I am your **AI Master Director & Flow Co-Pilot**. I have full direct control over the compilation canvas:\n\n- **1-Button Smart Mix**: Ask for *Broadcast Prime*, *Fast Teaser*, *Ambient Flow*, or *Premiere Showcase*.\n- **Showrunner Flows**: Say *"1-Click package"*, *"Auto-distribute workload"*, *"Download approved"*, or *"Check split sheets"*.\n- **Transitions**: Say *"Auto choreograph transitions"*, *"Set circlecrop"*, or *"Set dissolve"*.\n- **Audio DSP**: Say *"Duck -16dB"* or *"Normalize loudness"*.\n- **Sequence**: Say *"Shuffle clips"*, *"Select clip 2"*, or *"Move clip right"*.\n- **Canvas Guides**: Say *"Toggle safe areas"*, *"Toggle 9:16 shorts"*, or *"Move bug to left"*.\n- **Stations**: Say *"Open branding review"*, *"Open settings"*, *"Open intake"*, or *"Open review queue"*.\n- **Render**: Say *"Render master compilation"* or *"Export ProRes"* to trigger Apple Silicon VideoToolbox export.`;
			picker = {
				question: 'What direction would you like to take this reel?',
				options: [
					{
						id: 'opt-prime',
						label: '📻 Broadcast Prime',
						description: '8s cuts, dynamic circlecrop/dissolve, coral logo'
					},
					{
						id: 'opt-one-click',
						label: '🚀 1-Click Package',
						description: 'Auto-mix, VideoToolbox render, split sheets & RIC publish'
					},
					{
						id: 'opt-duck',
						label: '🦆 Ducking -16dB',
						description: 'Set A2 sidechain speech attenuation'
					},
					{
						id: 'opt-render',
						label: '⚡ Render Master Now',
						description: 'Compile 1080p24 master via VideoToolbox hardware'
					}
				]
			};
		}

		// This endpoint proposes canvas operations. It never executes a tool and
		// cannot mint a signed receipt or report an operation as completed.
		if (toolCall) {
			reply = `Requested canvas operation: ${toolCall.name}. The canvas must report its actual result; no server-side tool execution, approval or publication occurred.`;
		}
		const layer1 = reply;
		const layer2 = {
			action: action?.type || 'informational',
			payload: action?.payload || {},
			tool: toolCall?.name || 'none',
			stateSnapshot: body.state || {}
		};
		const layer3 = {
			requestId: receiptId,
			timestamp,
			agentId: 'kym:agent:aimvs-showrunner-director:v1',
			// Nothing in this route attests the agent, so it must not claim a tier.
			// A trust tier is evidence; advertising one that was never issued makes
			// the product's provenance claim unfalsifiable.
			trustTier: 'unattested',
			executionLatencyMs
		};

		return new Response(
			JSON.stringify({
				ok: true,
				reply,
				action,
				toolCall: toolCall ? { ...toolCall, status: 'proposed' } : null,
				picker,
				requestId: receiptId,
				timestamp,
				layer1,
				layer2,
				layer3,
				kymIdentity: {
					agentId: 'kym:agent:aimvs-showrunner-director:v1',
					role: 'showrunner_master_director',
					trustTier: 'unattested',
					authorityScope: ['canvas-operation-proposals']
				},
				doors: {
					inbox: '/?station=inbox',
					branding: '/?station=branding',
					compiler: '/?station=compiler',
					master: '/?station=master',
					signal: '/?station=signal',
					settings: '/?station=settings',
					showrunnerPortal: '/?station=inbox&tab=submissions',
					compilationWorkstation: '/?station=compiler'
				}
			}),
			{
				status: 200,
				headers: {
					'content-type': 'application/json',
					'x-kym-agent-id': 'kym:agent:aimvs-showrunner-director:v1',
					'x-kym-agent-role': 'showrunner_master_director'
				}
			}
		);
	} catch {
		return new Response(
			JSON.stringify(refusalBody('chat_failed', 'The chat request could not be processed.')),
			{
				status: 500,
				headers: { 'content-type': 'application/json' }
			}
		);
	}
};
