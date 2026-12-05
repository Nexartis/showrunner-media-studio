// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Unified Studio Agent OS Action Registry.
// One Zod-validated tool surface shared by:
//  - External Streamable HTTP MCP clients (`POST /api/mcp`)
//  - External stdio MCP live-attach bridge (`mcp/server.ts`)
//  - Internal Director & future roadmap agents (`/api/local/agent-os/chat`)
// Every invocation enforces shared-wheel authority (`observe | codrive | autopilot`),
// respects instant human "Take the Wheel" yield, drives live agent presence +
// virtual spotlight cursors, and mints durable OAEI L1/L2/L3 receipts.

import { join, resolve } from 'node:path';
import { coinReceiptId } from '@nexartis/receipts';
import {
	approveArticle,
	createOrFindTopic,
	decideEntityMergeProposal,
	deepenTopicFrontier,
	generateDraftsForTask,
	getEntityKnowledgeCard,
	hybridSearchChunks,
	listIssues,
	listOntologyGraph,
	listSignalDocs,
	listTopicFrontier,
	listTopics,
	probeSignalAdapters,
	publishIssue,
	rewriteArticleSelection,
	runTopicResearch,
	searchSignalCorpus,
	selectDraft,
	updateIssueEdition
} from '@nexartis/signal-core';
import { z } from 'zod';
import {
	analyzeBrandingReviews,
	listBrandingReviews,
	listRebrandJobs,
	projectBrandingReviewList,
	projectBrandingReviewRecord,
	projectRebrandJob,
	saveBrandingReview,
	startRebrandJob,
	validateBrandingReviews
} from '../branding-service';
import { BRANDING_DECISIONS } from '../branding-reviews';
import {
	listCreatorAttributions,
	normalizeAttributionHandle,
	normalizeCreatorKey,
	syncAttributionsFromSignalDb,
	upsertCreatorAttribution
} from '../creator-attributions';
import {
	readStoredDesktopSession,
	resolveConfiguredSources,
	toPublicDesktopSession
} from '../local-showrunner-session';
import { fetchUnifiedMultiSourceCatalog } from '../multi-source-catalog';
import { clearResearchValidationCache, resolveExaApiKey } from '../research-validation';
import { getShowrunnerAutopilot } from '../showrunner-autopilot';
import { getShowrunnerDownloadManager } from '../showrunner-downloads';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '../signal-runtime';
import { resolveArtifactRoot } from '../media-boundary';
import { getOrCreateShowCompilerEngine } from '../show-compiler/engine';
import {
	BROADCAST_TRANSITION_TEMPLATE_IDS,
	getTransitionTemplate
} from '../../show-compiler/transition-templates';
import { getAgentOsHub, type AgentOsSessionHub } from './session-hub';
import type { AuthorityTier, OaeiReceiptEnvelope } from './types';

export interface AgentCallContext {
	agentId: string;
	agentLabel: string;
	transport: 'http-mcp' | 'stdio-mcp' | 'internal-director';
	runtimeEnv?: Record<string, unknown>;
	hub?: AgentOsSessionHub;
	/** Optional promptId previously approved by the operator to authorize an operator_confirm action. */
	approvedPromptId?: string;
}

export interface AgentToolInvocationResult {
	ok: boolean;
	receipt: OaeiReceiptEnvelope;
	result?: Record<string, unknown>;
	error?: { code: string; message: string };
	awaitingApproval?: {
		promptId: string;
		title: string;
		question: string;
	};
}

export interface StudioActionDefinition {
	name: string;
	family: 'codrive' | 'showrunner' | 'branding' | 'signal' | 'compiler';
	description: string;
	authorityTier: AuthorityTier;
	/** True when the tool drives the live desktop UI (paused while operator holds the wheel). */
	drivesUi?: boolean;
	inputSchema: Record<string, unknown>;
	invoke(args: unknown, ctx: AgentCallContext): Promise<AgentToolInvocationResult>;
}

function makeAction<Schema extends z.ZodType>(spec: {
	name: string;
	family: StudioActionDefinition['family'];
	description: string;
	authorityTier: AuthorityTier;
	drivesUi?: boolean;
	spotlightTarget?: (args: z.output<Schema>) => { target?: string; caption: string } | null;
	approvalPrompt?: (args: z.output<Schema>) => { title: string; question: string };
	schema: Schema;
	execute: (
		args: z.output<Schema>,
		ctx: Required<Pick<AgentCallContext, 'agentId' | 'agentLabel' | 'transport'>> & {
			runtimeEnv: Record<string, unknown>;
			hub: AgentOsSessionHub;
		}
	) => Promise<{ layer1: string; data: Record<string, unknown> }>;
}): StudioActionDefinition {
	const jsonSchema = z.toJSONSchema(spec.schema) as Record<string, unknown>;

	return {
		name: spec.name,
		family: spec.family,
		description: spec.description,
		authorityTier: spec.authorityTier,
		drivesUi: spec.drivesUi,
		inputSchema: jsonSchema,
		async invoke(rawArgs, ctx): Promise<AgentToolInvocationResult> {
			const hub = ctx.hub ?? getAgentOsHub();
			const runtimeEnv = ctx.runtimeEnv ?? { ...process.env };
			const startedAt = Date.now();
			const receiptId = coinReceiptId();
			const timestamp = new Date().toISOString();
			const drivingState = hub.getDrivingState();

			hub.touchAgent({
				agentId: ctx.agentId,
				label: ctx.agentLabel,
				transport: ctx.transport,
				status: spec.authorityTier === 'read' ? 'thinking' : 'driving',
				currentAction: spec.name
			});

			const makeReceipt = (
				status: OaeiReceiptEnvelope['status'],
				layer1: string,
				argsObj: Record<string, unknown>,
				resultSummary?: Record<string, unknown>,
				errorClass?: string
			): OaeiReceiptEnvelope => {
				const executionLatencyMs = Date.now() - startedAt;
				const envelope: OaeiReceiptEnvelope = {
					receiptId,
					timestamp,
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					transport: ctx.transport,
					tool: spec.name,
					authorityTier: spec.authorityTier,
					drivingMode: drivingState.drivingMode,
					status,
					executionLatencyMs,
					layer1,
					layer2: {
						action: spec.name,
						args: argsObj,
						...(resultSummary ? { resultSummary } : {})
					},
					layer3: {
						receiptId,
						timestamp,
						agentId: ctx.agentId,
						authorityTier: spec.authorityTier,
						drivingMode: drivingState.drivingMode,
						executionLatencyMs,
						...(errorClass ? { errorClass } : {})
					}
				};
				hub.recordReceipt(envelope);
				return envelope;
			};

			const parsed = await spec.schema.safeParseAsync(rawArgs ?? {});
			if (!parsed.success) {
				const msg = `Input validation error: ${z.prettifyError(parsed.error)}`;
				const receipt = makeReceipt(
					'refused',
					`Invalid input for ${spec.name}.`,
					typeof rawArgs === 'object' && rawArgs !== null ? (rawArgs as Record<string, unknown>) : {},
					undefined,
					'invalid_request'
				);
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: false, receipt, error: { code: 'invalid_request', message: msg } };
			}

			const argsObj =
				typeof parsed.data === 'object' && parsed.data !== null
					? (parsed.data as Record<string, unknown>)
					: {};

			// Authority Check 1: Observe mode forbids any mutating or UI-driving actions
			if (
				drivingState.drivingMode === 'observe' &&
				(spec.authorityTier !== 'read' || spec.drivesUi)
			) {
				const msg = `Studio is in Observe mode; ${spec.name} requires Co-Drive or Autopilot mode.`;
				const receipt = makeReceipt('refused', msg, argsObj, undefined, 'observe_mode_read_only');
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: false, receipt, error: { code: 'observe_mode_read_only', message: msg } };
			}

			// Authority Check 2: Human Priority Law — if operator holds the wheel, block all
			// non-read mutations AND all UI-driving commands until the operator resumes Co-Drive.
			if (drivingState.wheelHeldByOperator && (spec.authorityTier !== 'read' || spec.drivesUi)) {
				const msg =
					drivingState.wheelHeldReason ||
					'Operator currently holds the wheel; wait for operator to resume Co-Drive.';
				const receipt = makeReceipt('refused', msg, argsObj, undefined, 'operator_holds_wheel');
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'waiting_for_operator',
					currentAction: null
				});
				return { ok: false, receipt, error: { code: 'operator_holds_wheel', message: msg } };
			}

			// Authority Check 3: High-impact actions in Co-Drive mode require single-use,
			// argument-bound, agent-bound 1-click OAEI approval.
			if (spec.authorityTier === 'operator_confirm' && drivingState.drivingMode === 'codrive') {
				const isApproved = ctx.approvedPromptId
					? hub.consumeApprovedPrompt(ctx.approvedPromptId, spec.name, argsObj, ctx.agentId)
					: false;
				if (!isApproved) {
					const promptMeta = spec.approvalPrompt?.(parsed.data) ?? {
						title: `Approve ${spec.name}`,
						question: `${ctx.agentLabel} wants to run ${spec.name}. Approve to proceed?`
					};
					const card = hub.createPrompt({
						kind: 'approval',
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						transport: ctx.transport,
						title: promptMeta.title,
						question: promptMeta.question,
						actionName: spec.name,
						actionArgs: argsObj,
						options: [
							{
								id: 'approve',
								label: 'Approve & Run',
								description: 'Execute this action now',
								tone: 'primary'
							},
							{
								id: 'reject',
								label: 'Skip',
								description: 'Cancel this request',
								tone: 'danger'
							}
						]
					});
					const receipt = makeReceipt(
						'awaiting_approval',
						`Awaiting operator approval (${card.promptId}) for ${spec.name}.`,
						argsObj,
						{ promptId: card.promptId }
					);
					hub.touchAgent({
						agentId: ctx.agentId,
						label: ctx.agentLabel,
						transport: ctx.transport,
						status: 'waiting_for_operator',
						currentAction: `Waiting: ${promptMeta.title}`
					});
					return {
						ok: true,
						receipt,
						awaitingApproval: {
							promptId: card.promptId,
							title: card.title,
							question: card.question
						},
						result: {
							status: 'awaiting_approval',
							promptId: card.promptId,
							message: 'Approval card pushed to the operator Co-Drive rail.'
						}
					};
				}
			}

			// Optional visual spotlight cue before executing
			const spot = spec.spotlightTarget?.(parsed.data);
			if (spot) {
				hub.setAgentCursor({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					target: spot.target ?? null,
					caption: spot.caption,
					ttlMs: 6_500
				});
			}

			try {
				const outcome = await spec.execute(parsed.data, {
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					transport: ctx.transport,
					runtimeEnv,
					hub
				});
				const receipt = makeReceipt('succeeded', outcome.layer1, argsObj, {
					keys: Object.keys(outcome.data)
				});
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: true, receipt, result: outcome.data };
			} catch (err) {
				const message = err instanceof Error ? err.message : String(err);
				const receipt = makeReceipt(
					'refused',
					`${spec.name} failed: ${message}`,
					argsObj,
					undefined,
					'action_execution_failed'
				);
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: false, receipt, error: { code: 'action_execution_failed', message } };
			}
		}
	};
}

export function buildStudioActionRegistry(): StudioActionDefinition[] {
	return [
		// ────────────────────────────────────────────────────────────────────────
		// 1. CO-DRIVING, LIVE TELEMETRY & OPERATOR INTERACTION
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'studio_codrive_get_state',
			family: 'codrive',
			description:
				'Read live operator telemetry (active station, selected video/item, player timecode, normalized cursor coordinates, hovered UI target + dwellMs, recent operator gestures, unread Co-Drive chat messages, connected agents, and current driving mode).',
			authorityTier: 'read',
			schema: z.object({
				includeHistory: z.boolean().default(true)
			}),
			async execute(args, { hub }) {
				const snap = hub.getSnapshot();
				const ptr = snap.telemetry.pointer;
				const summary = `Station: ${snap.telemetry.station}${snap.telemetry.selectedTitle ? ` · "${snap.telemetry.selectedTitle}"` : ''}${ptr?.hoveredTarget ? ` · hovering ${ptr.hoveredTarget} (${ptr.dwellMs}ms)` : ''} · mode=${snap.drivingMode}`;
				return {
					layer1: summary,
					data: args.includeHistory
						? (snap as unknown as Record<string, unknown>)
						: {
								seq: snap.seq,
								drivingMode: snap.drivingMode,
								wheelHeldByOperator: snap.wheelHeldByOperator,
								telemetry: snap.telemetry,
								agents: snap.agents,
								pendingPrompts: snap.pendingPrompts
							}
				};
			}
		}),

		makeAction({
			name: 'studio_codrive_wait_signal',
			family: 'codrive',
			description:
				'Wait reactively (long-poll) for the next live signal from the operator (chat message, click, prompt/approval response, clip selection, seek, or take-wheel override).',
			authorityTier: 'read',
			schema: z.object({
				afterSeq: z.number().int().nonnegative().optional(),
				timeoutMs: z.number().int().min(250).max(25_000).default(12_000),
				kinds: z.array(z.string()).optional()
			}),
			async execute(args, { hub }) {
				const waited = await hub.waitForSignal({
					afterSeq: args.afterSeq,
					timeoutMs: args.timeoutMs,
					kinds: args.kinds
				});
				return {
					layer1: waited.timedOut
						? `No new operator signals within ${args.timeoutMs}ms (seq=${waited.seq}).`
						: `Received ${waited.events.length} live operator signal(s) up to seq=${waited.seq}.`,
					data: waited as unknown as Record<string, unknown>
				};
			}
		}),

		makeAction({
			name: 'studio_codrive_navigate',
			family: 'codrive',
			description:
				'Navigate the live desktop UI to a station, optional sub-tab, select a specific video/item by SHA or ID, apply a queue filter, or open an inline drawer (creators, autopilot, signal).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: args.station ? `station-${args.station}` : undefined,
				caption: args.drawer
					? `Opening ${args.drawer} drawer`
					: args.selectItemId
						? `Focusing item in ${args.station ?? 'current station'}`
						: `Switching to ${args.station ?? 'workspace'}`
			}),
			schema: z.object({
				station: z
					.enum(['inbox', 'branding', 'compiler', 'master', 'signal', 'settings'])
					.optional(),
				subTab: z.string().max(64).optional(),
				selectItemId: z.string().max(200).optional(),
				filter: z.string().max(64).optional(),
				search: z.string().max(200).optional(),
				drawer: z.enum(['creators', 'autopilot', 'signal', 'none']).optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const commands: unknown[] = [];
				if (args.station) {
					commands.push(
						hub.dispatchUiCommand({
							agentId,
							agentLabel,
							type: 'navigate_station',
							payload: { station: args.station, ...(args.subTab ? { subTab: args.subTab } : {}) }
						})
					);
				}
				if (args.filter !== undefined || args.search !== undefined) {
					commands.push(
						hub.dispatchUiCommand({
							agentId,
							agentLabel,
							type: 'set_filter',
							payload: {
								...(args.filter !== undefined ? { filter: args.filter } : {}),
								...(args.search !== undefined ? { search: args.search } : {})
							}
						})
					);
				}
				if (args.selectItemId) {
					commands.push(
						hub.dispatchUiCommand({
							agentId,
							agentLabel,
							type: 'select_item',
							payload: { itemId: args.selectItemId }
						})
					);
				}
				if (args.drawer === 'none') {
					commands.push(
						hub.dispatchUiCommand({ agentId, agentLabel, type: 'close_drawers', payload: {} })
					);
				} else if (args.drawer) {
					commands.push(
						hub.dispatchUiCommand({
							agentId,
							agentLabel,
							type: 'open_drawer',
							payload: { drawer: args.drawer }
						})
					);
				}
				return {
					layer1: `Dispatched ${commands.length} live UI navigation command(s)${args.station ? ` (${args.station})` : ''}.`,
					data: { commands }
				};
			}
		}),

		makeAction({
			name: 'studio_codrive_player',
			family: 'codrive',
			description:
				'Control the live video preview player in Brand & Label (play, pause, jump to Intro 0:00, jump to Outro -5.5s, seek exact seconds, or toggle Branded/Original variant).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'branding-video-monitor',
				caption:
					args.action === 'intro'
						? 'Inspecting opening lower-third (0:00)'
						: args.action === 'outro'
							? 'Inspecting closing lower-third (-5.5s)'
							: args.action === 'seek'
								? `Seeking preview to ${args.seconds ?? 0}s`
								: `Player: ${args.action}`
			}),
			schema: z.object({
				action: z.enum(['play', 'pause', 'intro', 'outro', 'seek', 'variant']),
				seconds: z.number().finite().min(-3600).max(14400).optional(),
				variant: z.enum(['branded', 'original']).optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const cmd = hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'player_control',
					payload: {
						action: args.action,
						...(args.seconds !== undefined ? { seconds: args.seconds } : {}),
						...(args.variant ? { variant: args.variant } : {})
					}
				});
				return {
					layer1: `Sent player command: ${args.action}${args.seconds !== undefined ? ` (${args.seconds}s)` : ''}${args.variant ? ` (${args.variant})` : ''}.`,
					data: { command: cmd }
				};
			}
		}),

		makeAction({
			name: 'studio_codrive_point',
			family: 'codrive',
			description:
				'Move the non-blocking virtual Agent Spotlight Cursor to highlight a semantic UI target (`data-oaei-target`) or viewport coordinates `(xPct, yPct)` with a caption for the operator.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			schema: z.object({
				target: z.string().max(120).optional(),
				xPct: z.number().min(0).max(100).optional(),
				yPct: z.number().min(0).max(100).optional(),
				caption: z.string().trim().min(1).max(140),
				ttlMs: z.number().int().min(1500).max(30_000).default(8_000)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const cursor = hub.setAgentCursor({
					agentId,
					agentLabel,
					target: args.target ?? null,
					xPct: args.xPct,
					yPct: args.yPct,
					caption: args.caption,
					ttlMs: args.ttlMs
				});
				return {
					layer1: `Highlighted ${args.target ?? `(${cursor.xPct}%, ${cursor.yPct}%)`}: "${args.caption}".`,
					data: { cursor }
				};
			}
		}),

		makeAction({
			name: 'studio_codrive_say',
			family: 'codrive',
			description:
				'Post a live message directly into the operator Co-Drive chat rail so the human sees real-time progress, findings, or recommendations.',
			authorityTier: 'read',
			schema: z.object({
				message: z.string().trim().min(1).max(2000)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const entry = hub.appendChat({
					sender: 'agent',
					agentId,
					agentLabel,
					text: args.message
				});
				return {
					layer1: `Posted Co-Drive message (${entry.id}).`,
					data: { chatEntry: entry }
				};
			}
		}),

		makeAction({
			name: 'studio_codrive_ask',
			family: 'codrive',
			description:
				'Present an interactive OAEI choice card to the operator in the Co-Drive rail and optionally wait for their click/selection.',
			authorityTier: 'read',
			schema: z.object({
				title: z.string().trim().min(1).max(120),
				question: z.string().trim().min(1).max(500),
				options: z
					.array(
						z.object({
							id: z.string().trim().min(1).max(64),
							label: z.string().trim().min(1).max(80),
							description: z.string().max(160).optional(),
							tone: z.enum(['primary', 'danger', 'neutral']).optional()
						})
					)
					.min(1)
					.max(6),
				waitForResponse: z.boolean().default(false),
				timeoutMs: z.number().int().min(500).max(25_000).default(15_000)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const card = hub.createPrompt({
					kind: 'choice',
					agentId,
					agentLabel,
					title: args.title,
					question: args.question,
					options: args.options
				});
				if (args.waitForResponse) {
					const resolved = await hub.waitForPrompt(card.promptId, args.timeoutMs);
					return {
						layer1:
							resolved?.status === 'resolved'
								? `Operator selected "${resolved.selectedOptionId}" on "${card.title}".`
								: `Prompt "${card.title}" still pending after ${args.timeoutMs}ms.`,
						data: { prompt: resolved ?? card }
					};
				}
				return {
					layer1: `Presented choice card "${card.title}" (${card.promptId}) in Co-Drive rail.`,
					data: { prompt: card }
				};
			}
		}),

		// ────────────────────────────────────────────────────────────────────────
		// 2. INBOX, MULTI-SOURCE SHOWRUNNER & AUTO-PILOT
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'showrunner_status',
			family: 'showrunner',
			description:
				'Inspect connected Showrunner identity, configured multi-source feeds (Showrunners + OCMECO tag feeds), live Auto-Pilot state, and download queue summary.',
			authorityTier: 'read',
			schema: z.object({}),
			async execute() {
				const session = readStoredDesktopSession();
				const sources = session ? resolveConfiguredSources(session) : [];
				const autopilot = getShowrunnerAutopilot().getSnapshot();
				const downloads = getShowrunnerDownloadManager().getSnapshot();
				return {
					layer1: `${session ? `Connected to ${session.showrunnerName}` : 'Disconnected'} · ${sources.length} source(s) · Auto-Pilot ${autopilot.state} · ${downloads.summary.activeCount} active download(s).`,
					data: {
						session: session ? toPublicDesktopSession(session) : null,
						sources,
						autopilot,
						downloadsSummary: downloads.summary
					}
				};
			}
		}),

		makeAction({
			name: 'showrunner_list_submissions',
			family: 'showrunner',
			description:
				'Fetch live unified creator submissions across all configured Showrunner sources and OCMECO tag feeds.',
			authorityTier: 'read',
			schema: z.object({
				status: z.string().max(40).optional(),
				query: z.string().max(200).optional(),
				limit: z.number().int().min(1).max(100).default(30)
			}),
			async execute(args) {
				const session = readStoredDesktopSession();
				if (!session) {
					throw new Error('No Showrunner session connected. Sign in from Inbox & Sync first.');
				}
				const catalog = await fetchUnifiedMultiSourceCatalog();
				if (catalog.source !== 'live') {
					throw new Error(catalog.message || catalog.code || 'Showrunner sources unreachable.');
				}
				const needle = args.query?.trim().toLowerCase() ?? '';
				const filtered = catalog.items.filter((item) => {
					if (args.status && args.status !== 'all' && item.status !== args.status) return false;
					if (!needle) return true;
					return `${item.title} ${item.creatorName} ${item.creatorEmail ?? ''} ${item.sourceName ?? ''}`
						.toLowerCase()
						.includes(needle);
				});
				return {
					layer1: `Found ${filtered.length} matching submission(s) across ${catalog.sourcesSummary.length} live source(s).`,
					data: {
						totalMatched: filtered.length,
						totalCatalog: catalog.items.length,
						sources: catalog.sourcesSummary,
						items: filtered.slice(0, args.limit)
					}
				};
			}
		}),

		makeAction({
			name: 'showrunner_downloads_status',
			family: 'showrunner',
			description: 'Inspect live video download queue progress, active transfers, and completed files.',
			authorityTier: 'read',
			schema: z.object({
				includeCompleted: z.boolean().default(false)
			}),
			async execute(args) {
				const snap = getShowrunnerDownloadManager().getSnapshot();
				const jobs = args.includeCompleted
					? snap.jobs
					: snap.jobs.filter((j) => j.status !== 'completed');
				return {
					layer1: `Downloads: ${snap.summary.activeCount} active, ${snap.summary.queuedCount} queued, ${snap.summary.completedCount} completed, ${snap.summary.failedCount} failed.`,
					data: { summary: snap.summary, jobs }
				};
			}
		}),

		makeAction({
			name: 'showrunner_autopilot_control',
			family: 'showrunner',
			description: 'Trigger an immediate Showrunner Auto-Pilot poll, pause/resume, or update Auto-Pilot settings.',
			authorityTier: 'codrive_safe',
			spotlightTarget: () => ({ target: 'autopilot-pill', caption: 'Updating Auto-Pilot' }),
			schema: z.object({
				action: z.enum(['poll_now', 'pause', 'resume', 'update']),
				config: z
					.object({
						intervalMinutes: z.number().int().min(1).max(120).optional(),
						lookbackDays: z.number().int().min(1).max(90).optional(),
						autoDownload: z.boolean().optional(),
						autoAnalyzeQc: z.boolean().optional(),
						autoResearch: z.boolean().optional(),
						autoBrand: z.boolean().optional()
					})
					.optional()
			}),
			async execute(args) {
				const pilot = getShowrunnerAutopilot();
				const snap =
					args.action === 'poll_now'
						? await pilot.pollNow('manual')
						: args.action === 'pause'
							? pilot.updateConfig({ enabled: false })
							: args.action === 'resume'
								? pilot.updateConfig({ enabled: true })
								: pilot.updateConfig(args.config ?? {});
				return {
					layer1: `Auto-Pilot ${args.action}: state=${snap.state}.`,
					data: { autopilot: snap }
				};
			}
		}),

		// ────────────────────────────────────────────────────────────────────────
		// 3. BRAND & LABEL + CREATOR ATTRIBUTION DIRECTORY
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'branding_list_reviews',
			family: 'branding',
			description:
				'List incoming videos on disk with their current Brand & Label metadata, QC status, SIGNAL validation status, attribution handles, and branded render paths.',
			authorityTier: 'read',
			schema: z.object({
				filter: z
					.enum(['all', 'no_handle', 'branded', 'unbranded', 'review', 'approved', 'flagged'])
					.default('all'),
				query: z.string().max(200).optional(),
				limit: z.number().int().min(1).max(150).default(80)
			}),
			async execute(args, { runtimeEnv }) {
				const list = projectBrandingReviewList(listBrandingReviews(runtimeEnv));
				const needle = args.query?.trim().toLowerCase() ?? '';
				const items = list.items.filter((it) => {
					if (it.isTest) return false;
					if (args.filter === 'no_handle' && it.label.handle.trim()) return false;
					if (args.filter === 'branded' && !it.brandedPath) return false;
					if (args.filter === 'unbranded' && it.brandedPath) return false;
					if (
						args.filter === 'review' &&
						!['pending', 'needs_correction', 'held'].includes(it.decision)
					) {
						return false;
					}
					if (args.filter === 'approved' && it.decision !== 'approved') return false;
					if (
						args.filter === 'flagged' &&
						!(
							it.contextFlags?.length ||
							it.probeError ||
							it.analysis?.safetyStatus === 'needs_review' ||
							it.analysis?.safetyStatus === 'blocked'
						)
					) {
						return false;
					}
					if (!needle) return true;
					return `${it.label.title} ${it.label.artist} ${it.label.handle} ${it.fileName}`
						.toLowerCase()
						.includes(needle);
				});
				return {
					layer1: `Loaded ${items.length} video(s) (summary: ${list.summary.approved}/${list.summary.total} approved).`,
					data: {
						summary: list.summary,
						matchedCount: items.length,
						items: items.slice(0, args.limit).map((i) => ({
							sourceSha256: i.sourceSha256,
							filePath: i.filePath,
							fileName: i.fileName,
							title: i.label.title,
							artist: i.label.artist,
							handle: i.label.handle,
							platform: i.label.platform,
							decision: i.decision,
							researchStatus: i.researchStatus,
							branded: Boolean(i.brandedPath),
							safetyStatus: i.analysis?.safetyStatus ?? 'pending',
							contextFlags: i.contextFlags,
							durationSeconds: i.durationSeconds,
							updatedAt: i.updatedAt
						}))
					}
				};
			}
		}),

		makeAction({
			name: 'branding_save_label',
			family: 'branding',
			description:
				'Save a standardized title, artist, social handle (`X: @...`, `YT: @...`, `IG: @...`, `TikTok: @...`, `Suno: @...`, `Udio: @...`), and review decision for a video, automatically updating the creator attribution registry and refreshing the UI.',
			authorityTier: 'codrive_safe',
			spotlightTarget: () => ({ target: 'branding-editor', caption: 'Updating broadcast label' }),
			schema: z.object({
				sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
				title: z.string().trim().min(1).max(200).optional(),
				artist: z.string().trim().min(1).max(200).optional(),
				handle: z.string().max(160).optional(),
				decision: z.enum(BRANDING_DECISIONS).optional(),
				note: z.string().max(2000).optional()
			}),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				const list = listBrandingReviews(runtimeEnv);
				const current = list.items.find((i) => i.sourceSha256 === args.sourceSha256);
				if (!current) throw new Error(`Video ${args.sourceSha256} not found in intake.`);

				let normalizedHandle = current.label.handle;
				let platform = current.label.platform || 'X';
				if (args.handle !== undefined) {
					if (args.handle.trim() === '') {
						normalizedHandle = '';
					} else {
						const norm = normalizeAttributionHandle(args.handle, platform);
						if (!norm) throw new Error(`Invalid attribution handle: ${args.handle}`);
						normalizedHandle = norm.handle;
						platform = norm.platform;
					}
				}

				const saved = saveBrandingReview(runtimeEnv, {
					sourceSha256: current.sourceSha256,
					sourcePath: current.filePath,
					title: args.title ?? current.label.title,
					artist: args.artist ?? current.label.artist,
					handle: normalizedHandle,
					platform,
					template: current.label.template || 'collection-standard',
					decision: args.decision ?? current.decision,
					note: args.note ?? current.note,
					reviewerName: agentLabel,
					expectedUpdatedAt: current.updatedAt
				});

				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding', selectItemId: current.sourceSha256 }
				});

				return {
					layer1: `Saved label for "${saved.title}" (${saved.artist} · ${saved.handle || 'no handle'} · ${saved.decision}).`,
					data: { saved: projectBrandingReviewRecord(saved) }
				};
			}
		}),

		makeAction({
			name: 'branding_analyze_qc',
			family: 'branding',
			description: 'Run local ONNX safety + technical ffprobe QC analysis on one or more intake videos.',
			authorityTier: 'codrive_safe',
			spotlightTarget: () => ({ target: 'branding-analyze-btn', caption: 'Running local QC scan' }),
			schema: z
				.object({
					sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).optional(),
					refresh: z.boolean().default(false)
				})
				.strict(),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				const res = await analyzeBrandingReviews(runtimeEnv, args.sourceShas, args.refresh);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});
				return {
					layer1: `QC analysis finished: ${res.analyzedCount} fresh, ${res.cachedCount} cached, ${res.warnings.length} warning(s).`,
					data: {
						analyzedCount: res.analyzedCount,
						cachedCount: res.cachedCount,
						warnings: res.warnings
					}
				};
			}
		}),

		makeAction({
			name: 'branding_validate_signal',
			family: 'branding',
			description: 'Validate one or more video labels against the embedded SIGNAL research corpus.',
			authorityTier: 'codrive_safe',
			schema: z
				.object({
					sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).optional()
				})
				.strict(),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				const list = await validateBrandingReviews(runtimeEnv, args.sourceShas);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});
				return {
					layer1: `SIGNAL validation refreshed (${list.summary.verified} verified, ${list.summary.needsReview} needs review).`,
					data: { summary: list.summary }
				};
			}
		}),

		makeAction({
			name: 'branding_start_rebrand',
			family: 'branding',
			description:
				'Start a native FFmpeg collection-standard re-brand job for specific video SHAs or all approved videos. Requires 1-click operator approval in Co-Drive mode.',
			authorityTier: 'operator_confirm',
			spotlightTarget: () => ({ target: 'branding-rebrand-btn', caption: 'Starting FFmpeg re-brand' }),
			approvalPrompt: (args) => ({
				title: 'Start FFmpeg Re-Brand Batch',
				question: args.sourceShas?.length
					? `Re-brand ${args.sourceShas.length} video(s) with collection-standard lower-thirds?`
					: 'Re-brand all approved videos with collection-standard lower-thirds?'
			}),
			schema: z
				.object({
					sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).optional(),
					includeNeedsCorrection: z.boolean().default(false)
				})
				.strict(),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				const job = startRebrandJob(runtimeEnv, args.sourceShas, {
					includeNeedsCorrection: args.includeNeedsCorrection
				});
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding', jobId: job.id }
				});
				return {
					layer1: `Started re-brand job ${job.id} (${job.itemCount} video(s)).`,
					data: { job: projectRebrandJob(job) }
				};
			}
		}),

		makeAction({
			name: 'branding_job_status',
			family: 'branding',
			description: 'List active and recent FFmpeg branding render jobs and their progress.',
			authorityTier: 'read',
			schema: z.object({
				limit: z.number().int().min(1).max(20).default(6)
			}),
			async execute(args) {
				const jobs = listRebrandJobs().slice(0, args.limit).map(projectRebrandJob);
				const running = jobs.filter((j) => j.status === 'running').length;
				return {
					layer1: `${running} active re-brand job(s) · ${jobs.length} recent job(s) listed.`,
					data: { jobs }
				};
			}
		}),

		makeAction({
			name: 'branding_creators_list',
			family: 'branding',
			description:
				'List the persistent Creator Attribution Directory showing every creator, their canonical verified handle, video count, and any videos missing handles.',
			authorityTier: 'read',
			schema: z.object({
				missingOnly: z.boolean().default(false),
				query: z.string().max(120).optional()
			}),
			async execute(args, { runtimeEnv }) {
				const list = listBrandingReviews(runtimeEnv);
				const stored = new Map(listCreatorAttributions().map((r) => [r.creatorKey, r]));
				const grouped = new Map<
					string,
					{
						creatorKey: string;
						displayName: string;
						primaryHandle: string;
						videoCount: number;
						missingHandleCount: number;
						sampleTitles: string[];
					}
				>();
				for (const it of list.items) {
					if (it.isTest) continue;
					const key = normalizeCreatorKey(it.label.artist);
					if (!key) continue;
					const existing = grouped.get(key) ?? {
						creatorKey: key,
						displayName: it.label.artist,
						primaryHandle: stored.get(key)?.primaryHandle ?? it.label.handle,
						videoCount: 0,
						missingHandleCount: 0,
						sampleTitles: []
					};
					existing.videoCount += 1;
					if (!it.label.handle.trim()) existing.missingHandleCount += 1;
					if (existing.sampleTitles.length < 4) existing.sampleTitles.push(it.label.title);
					grouped.set(key, existing);
				}
				const needle = args.query?.trim().toLowerCase() ?? '';
				const creators = [...grouped.values()]
					.filter((c) => {
						if (args.missingOnly && c.missingHandleCount === 0 && c.primaryHandle) return false;
						if (!needle) return true;
						return `${c.displayName} ${c.primaryHandle} ${c.sampleTitles.join(' ')}`
							.toLowerCase()
							.includes(needle);
					})
					.sort((a, b) => b.missingHandleCount - a.missingHandleCount || b.videoCount - a.videoCount);
				return {
					layer1: `${creators.length} creator(s) listed (${creators.filter((c) => !c.primaryHandle).length} missing handles).`,
					data: { creators }
				};
			}
		}),

		makeAction({
			name: 'branding_creators_save_and_cascade',
			family: 'branding',
			description:
				'Save a verified social handle (or full profile URL) for a creator in SQLite and cascade it across every matching video on disk.',
			authorityTier: 'codrive_safe',
			spotlightTarget: () => ({ target: 'handles-pill', caption: 'Cascading creator handle' }),
			schema: z.object({
				displayName: z.string().trim().min(1).max(160),
				handle: z.string().trim().min(1).max(240),
				platform: z.enum(['X', 'YT', 'IG', 'TikTok', 'Suno', 'Udio']).optional(),
				sourceUrl: z.string().max(400).optional(),
				cascade: z.boolean().default(true)
			}),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				const norm = normalizeAttributionHandle(args.handle, args.platform ?? 'X');
				if (!norm) throw new Error(`Could not normalize handle: ${args.handle}`);
				const saved = upsertCreatorAttribution({
					displayName: args.displayName,
					handle: norm.handle,
					platform: norm.platform,
					sourceUrl: args.sourceUrl,
					verificationSource: 'curator',
					overwriteCurator: true
				});
				let updatedCount = 0;
				if (args.cascade) {
					const targetKey = normalizeCreatorKey(args.displayName);
					const list = listBrandingReviews(runtimeEnv);
					const seen = new Set<string>();
					for (const it of list.items) {
						if (seen.has(it.sourceSha256)) continue;
						seen.add(it.sourceSha256);
						if (it.isTest || it.probeError || it.decision === 'held') continue;
						if (normalizeCreatorKey(it.label.artist) !== targetKey) continue;
						const nextDecision =
							it.decision === 'needs_correction' &&
							['verified', 'needs_review'].includes(it.researchStatus)
								? 'approved'
								: it.decision;
						try {
							saveBrandingReview(runtimeEnv, {
								sourceSha256: it.sourceSha256,
								sourcePath: it.filePath,
								title: it.label.title,
								artist: it.label.artist,
								handle: norm.handle,
								platform: norm.platform,
								template: it.label.template || 'collection-standard',
								decision: nextDecision,
								note: it.note,
								reviewerName: agentLabel,
								expectedUpdatedAt: it.updatedAt
							});
							updatedCount += 1;
						} catch {
							// Skip concurrent CAS conflict
						}
					}
				}
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});
				return {
					layer1: `Saved ${args.displayName} → ${norm.handle} and cascaded across ${updatedCount} video(s).`,
					data: { attribution: saved, updatedCount }
				};
			}
		}),

		// ────────────────────────────────────────────────────────────────────────
		// 4. EMBEDDED SIGNAL RESEARCH MONSTER, ONTOLOGY & MAGAZINE FLIPPER
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'signal_health',
			family: 'signal',
			description:
				'Check embedded SIGNAL adapter health (Exa, Jina, yt-dlp, LLM, Hybrid Vectors) and ontology graph counts.',
			authorityTier: 'read',
			schema: z.object({}),
			async execute() {
				const [rt, env] = await Promise.all([
					getEmbeddedSignalRuntime(),
					resolveSignalProviderEnv()
				]);
				const [adapters, graph] = await Promise.all([
					probeSignalAdapters(env),
					listOntologyGraph(rt.db, { limit: 100 })
				]);
				return {
					layer1: `SIGNAL adapters checked (${adapters.filter((a) => a.status === 'ready').length} keyed ready) · ${graph.entities.length} entities · ${graph.relationships.length} ontology links.`,
					data: { adapters, entityCount: graph.entities.length, relationshipCount: graph.relationships.length }
				};
			}
		}),

		makeAction({
			name: 'signal_overview',
			family: 'signal',
			description:
				'Inspect embedded SIGNAL Research Monster dossiers, open research topics, ontology counts, and SIGNAL Magazine issues.',
			authorityTier: 'read',
			schema: z.object({}),
			async execute() {
				const rt = await getEmbeddedSignalRuntime();
				const [docs, topics, issues, graph] = await Promise.all([
					listSignalDocs(rt.db, { limit: 60 }),
					listTopics(rt.db, { limit: 60 }),
					listIssues(rt.db),
					listOntologyGraph(rt.db, { limit: 100 })
				]);
				return {
					layer1: `SIGNAL Embedded: ${docs.length} dossiers · ${topics.length} topics · ${graph.entities.length} entities · ${issues.length} magazine issue(s).`,
					data: {
						docCount: docs.length,
						topicCount: topics.length,
						entityCount: graph.entities.length,
						relationshipCount: graph.relationships.length,
						pendingMerges: graph.proposals.filter((p) => p.status === 'pending').length,
						issues,
						recentDocs: docs.slice(0, 15).map((d) => ({
							slug: d.slug,
							title: d.title,
							researchStatus: d.researchStatus,
							claimCount: d.claimCount
						}))
					}
				};
			}
		}),

		makeAction({
			name: 'signal_search',
			family: 'signal',
			description: 'Hybrid search (FTS5 + local packed Float32 vectors + RRF) across SIGNAL dossiers and captures.',
			authorityTier: 'read',
			schema: z.object({
				query: z.string().trim().min(1).max(200),
				limit: z.number().int().min(1).max(25).default(10)
			}),
			async execute(args) {
				const rt = await getEmbeddedSignalRuntime();
				const [hits, hybridHits] = await Promise.all([
					searchSignalCorpus(rt.db, { query: args.query, limit: args.limit }),
					hybridSearchChunks(rt.db, args.query, { limit: args.limit })
				]);
				return {
					layer1: `SIGNAL hybrid search for "${args.query}" returned ${hits.length} dossier hit(s) and ${hybridHits.length} vector chunk(s).`,
					data: { hits, hybridHits }
				};
			}
		}),

		makeAction({
			name: 'signal_run_topic_research',
			family: 'signal',
			description:
				'Run recursive SIGNAL Research Monster (depth 1..3) for a creator/track, harvest media, project entities & ontology links, and sync social handles.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'signal-monster-wire',
				caption: `Researching ${args.subject}`
			}),
			schema: z.object({
				subject: z.string().trim().min(1).max(160),
				featuredWork: z.string().max(200).optional(),
				depth: z.enum(['standard', 'deep', 'exhaustive']).default('deep'),
				compId: z.string().max(40).optional(),
				showTitle: z.string().max(180).optional()
			}),
			async execute(args, { agentId, hub, agentLabel }) {
				const [rt, providerEnv] = await Promise.all([
					getEmbeddedSignalRuntime(),
					resolveSignalProviderEnv()
				]);
				const { topic } = await createOrFindTopic(rt.db, {
					subject: args.subject,
					topicKind: 'creator',
					featuredWork: args.featuredWork
				});
				const detail = await runTopicResearch(rt.db, topic.id, {
					workspaceRoot: rt.workspaceRoot,
					providerEnv,
					exaApiKey: providerEnv.exaApiKey ?? resolveExaApiKey(),
					depth: args.depth,
					compId: args.compId ?? null,
					showTitle: args.showTitle ?? null,
					actor: agentId
				});
				await syncAttributionsFromSignalDb().catch(() => {});
				clearResearchValidationCache();
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Compiled SIGNAL dossier for ${args.subject} (${detail.sources.length} source(s), ${detail.extractedHandles.length} handle(s), depth=${args.depth}).`,
					data: {
						topicId: detail.id,
						slug: detail.sourceDocSlug,
						extractedHandles: detail.extractedHandles,
						claimCount: detail.claims.length,
						sourceCount: detail.sources.length
					}
				};
			}
		}),

		makeAction({
			name: 'signal_research_deepen',
			family: 'signal',
			description:
				'Recursively crawl queued depth-2/depth-3 frontier URLs for a research topic, harvest media, and update the ontology graph.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-frontier-queue', caption: 'Deepening research frontier' }),
			schema: z.object({
				topicId: z.string().trim().min(1).max(80),
				maxUrls: z.number().int().min(1).max(8).default(4)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const [rt, providerEnv] = await Promise.all([
					getEmbeddedSignalRuntime(),
					resolveSignalProviderEnv()
				]);
				const res = await deepenTopicFrontier(rt.db, args.topicId, {
					workspaceRoot: rt.workspaceRoot,
					providerEnv,
					exaApiKey: providerEnv.exaApiKey ?? resolveExaApiKey(),
					maxUrls: args.maxUrls
				});
				const frontier = await listTopicFrontier(rt.db, args.topicId);
				clearResearchValidationCache();
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Deepened frontier for ${args.topicId}: fetched ${res.fetched} page(s), queued ${res.queuedNext} next-hop URL(s).`,
					data: { fetched: res.fetched, failed: res.failed, queuedNext: res.queuedNext, frontier }
				};
			}
		}),

		makeAction({
			name: 'signal_entity_graph',
			family: 'signal',
			description: 'Inspect the canonical SIGNAL Entity & Ontology Knowledge Graph (creators, works, AI tools, shows, relationships, merge proposals).',
			authorityTier: 'read',
			spotlightTarget: () => ({ target: 'signal-ontology-graph', caption: 'Inspecting entity ontology' }),
			schema: z.object({
				entityType: z.enum(['creator', 'work', 'tool', 'network', 'genre', 'event', 'sponsor', 'show']).optional(),
				limit: z.number().int().min(5).max(150).default(60)
			}),
			async execute(args) {
				const rt = await getEmbeddedSignalRuntime();
				const graph = await listOntologyGraph(rt.db, {
					entityType: args.entityType ?? null,
					limit: args.limit
				});
				return {
					layer1: `Ontology graph: ${graph.entities.length} entities · ${graph.relationships.length} relationships · ${graph.proposals.filter((p) => p.status === 'pending').length} pending merge proposal(s).`,
					data: graph
				};
			}
		}),

		makeAction({
			name: 'signal_entity_card',
			family: 'signal',
			description: 'Inspect a full Entity Knowledge Card (aliases, relationships, claims, show appearances, conflicts, media).',
			authorityTier: 'read',
			schema: z.object({
				entityId: z.string().trim().min(1).max(160)
			}),
			async execute(args) {
				const rt = await getEmbeddedSignalRuntime();
				const card = await getEntityKnowledgeCard(rt.db, args.entityId);
				if (!card) throw new Error(`Entity ${args.entityId} not found.`);
				return {
					layer1: `Entity Card "${card.entity.canonicalName}" (${card.entity.entityType}): ${card.relationships.length} links · ${card.claims.length} claims · ${card.appearances.length} issue appearance(s).`,
					data: { card }
				};
			}
		}),

		makeAction({
			name: 'signal_entity_merge_decide',
			family: 'signal',
			description: 'Approve, reject, or reverse (unmerge) an entity merge proposal in the SIGNAL ontology graph (operator confirmed).',
			authorityTier: 'operator_confirm',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-entity-merge-card', caption: 'Entity merge decision' }),
			schema: z.object({
				proposalId: z.string().trim().min(1).max(80),
				decision: z.enum(['approve', 'reject', 'reverse'])
			}),
			async execute(args, { agentId, hub, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				const res = await decideEntityMergeProposal(rt.db, args.proposalId, args.decision, agentId);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Entity merge proposal ${args.proposalId}: ${res.status}.`,
					data: res
				};
			}
		}),

		makeAction({
			name: 'signal_sync_handles_to_branding',
			family: 'signal',
			description: 'Sync verified SIGNAL creator social handles into the Creator Attribution Registry and Brand & Label queue.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-verify-sync-branding-btn', caption: 'Syncing verified handles to Brand Review' }),
			schema: z.object({}),
			async execute(_args, { hub, agentId, agentLabel }) {
				const res = await syncAttributionsFromSignalDb();
				clearResearchValidationCache();
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});
				return {
					layer1: `Synced SIGNAL verified handles into Brand & Label (${res.syncedCreators.length} updated across ${res.scannedDocs} dossier(s)).`,
					data: res
				};
			}
		}),

		makeAction({
			name: 'signal_generate_draft',
			family: 'signal',
			description: 'Generate 3 editorial article draft variants (creator-first, work-first, digest) for a SIGNAL Magazine task.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-draft-angles-tray', caption: 'Generating 3 editorial angles' }),
			schema: z.object({
				taskId: z.string().trim().min(1).max(80)
			}),
			async execute(args) {
				const rt = await getEmbeddedSignalRuntime();
				const drafts = await generateDraftsForTask(rt.db, args.taskId);
				return {
					layer1: `Generated ${drafts.length} editorial draft variant(s) for task ${args.taskId}.`,
					data: { count: drafts.length, drafts }
				};
			}
		}),

		makeAction({
			name: 'signal_select_draft',
			family: 'signal',
			description: 'Promote a generated SIGNAL draft variant into the active article canvas for a task.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-editorial-canvas', caption: 'Promoting draft to spread canvas' }),
			schema: z.object({
				draftId: z.string().trim().min(1).max(80)
			}),
			async execute(args, { agentId, hub, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				const article = await selectDraft(rt.db, args.draftId, agentId);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Promoted draft ${args.draftId} into spread article "${article.title}".`,
					data: { article }
				};
			}
		}),

		makeAction({
			name: 'signal_article_rewrite',
			family: 'signal',
			description: 'Rewrite a passage in crisp SIGNAL editorial voice (tighten, remove_hype, ground_citation, punch_dek).',
			authorityTier: 'codrive_safe',
			schema: z.object({
				text: z.string().trim().min(1).max(6000),
				preset: z.enum(['tighten', 'remove_hype', 'ground_citation', 'punch_dek']).default('tighten')
			}),
			async execute(args) {
				const env = await resolveSignalProviderEnv();
				const res = await rewriteArticleSelection(env, { text: args.text, preset: args.preset });
				return {
					layer1: `Rewrote passage (${args.preset}) via ${res.model}.`,
					data: res
				};
			}
		}),

		makeAction({
			name: 'signal_reorder_spreads',
			family: 'signal',
			description: 'Reorder spreads and assign sections/templates in a SIGNAL Magazine issue.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-spread-sequencer', caption: 'Updating spread sequence' }),
			schema: z.object({
				issueNumber: z.number().int().min(1),
				spreads: z.array(
					z.object({
						taskId: z.string().min(1),
						editorialSection: z.string().optional(),
						spreadTemplate: z.string().optional(),
						sortOrder: z.number().int().min(0)
					})
				)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				const ws = await updateIssueEdition(rt.db, args.issueNumber, { spreads: args.spreads });
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Updated ${args.spreads.length} spread(s) in Issue #${args.issueNumber}.`,
					data: { issueNumber: args.issueNumber, spreadCount: ws?.tasks.length ?? 0 }
				};
			}
		}),

		makeAction({
			name: 'signal_approve_article',
			family: 'signal',
			description: 'Run Voice & Citation gates and approve a SIGNAL article for publication (operator confirmed).',
			authorityTier: 'operator_confirm',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-article-approve-btn', caption: 'Approving SIGNAL spread' }),
			schema: z.object({
				articleId: z.string().trim().min(1).max(80)
			}),
			async execute(args, { agentId, hub, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				const article = await approveArticle(rt.db, args.articleId, agentId);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Approved SIGNAL article "${article.title}".`,
					data: { article }
				};
			}
		}),

		makeAction({
			name: 'signal_publish_issue',
			family: 'signal',
			description: 'Publish an approved SIGNAL Magazine issue to interactive Flipper HTML, Markdown, and OCME manifest (operator confirmed).',
			authorityTier: 'operator_confirm',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-publish-btn', caption: 'Publishing SIGNAL Flipper edition' }),
			schema: z.object({
				issueNumber: z.number().int().min(1)
			}),
			async execute(args, { agentId, hub, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				const pub = await publishIssue(rt.db, args.issueNumber, {
					workspaceRoot: rt.workspaceRoot,
					actor: agentId
				});
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Published SIGNAL Issue ${pub.label} (${pub.articleCount} spreads) -> ${pub.htmlPath}`,
					data: { publication: pub }
				};
			}
		}),

		makeAction({
			name: 'signal_flipper_navigate',
			family: 'signal',
			description: 'Navigate the live Research & SIGNAL station between Research & Ontology, Edition Composer, and Interactive Flipper spreads.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'signal-flipper-stage', caption: 'Navigating SIGNAL Flipper' }),
			schema: z.object({
				tab: z.enum(['research', 'composer', 'flipper']).default('flipper'),
				spreadIndex: z.number().int().min(0).optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'navigate_station',
					payload: { station: 'signal', tab: args.tab }
				});
				if (args.spreadIndex !== undefined) {
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'select_item',
						payload: { station: 'signal', spreadIndex: args.spreadIndex }
					});
				}
				return {
					layer1: `Switched Research & SIGNAL to ${args.tab}${args.spreadIndex !== undefined ? ` (spread #${args.spreadIndex + 1})` : ''}.`,
					data: args
				};
			}
		}),

		// ─── Show Compiler, Broadcast History & Transition Pacing Tools ───────────
		makeAction({
			name: 'compiler_inspect_show',
			family: 'compiler',
			description:
				'Inspect saved Show Compiler compilations, running order cues, runtime, delivery readiness, and active transition templates.',
			authorityTier: 'read',
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u).optional()
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const call = async (subPath: string) => {
					const res = await engine.handle(
						new Request(`http://127.0.0.1/api/local/show-compiler/${subPath}`, {
							headers: { origin: 'http://127.0.0.1' }
						}),
						subPath
					);
					return (await res.json()) as Record<string, any>;
				};
				const [state, plan] = await Promise.all([call('state'), call('plan')]);
				const comps = Array.isArray(state.comps) ? state.comps : [];
				if (args.compId) {
					const comp = comps.find((c: any) => c.id === args.compId);
					const planEntry = (plan.comps ?? []).find((p: any) => p.compId === args.compId);
					return {
						layer1: comp
							? `Inspected ${comp.id} ("${comp.title}"): ${(comp.items ?? comp.clipIds ?? []).length} cues, revision ${state.revision}.`
							: `Compilation ${args.compId} not found.`,
						data: { revision: state.revision, compilation: comp ?? null, plan: planEntry ?? null }
					};
				}
				return {
					layer1: `Show Compiler has ${comps.length} compilation(s) at revision ${state.revision}.`,
					data: {
						revision: state.revision,
						compilations: comps.map((c: any) => ({
							id: c.id,
							title: c.title,
							cueCount: (c.items ?? c.clipIds ?? []).length,
							defaultTransitionTemplate: c.defaultTransitionTemplate ?? 'standard_broadcast'
						}))
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_broadcast_history',
			family: 'compiler',
			description:
				'Fetch and query prior broadcast datasets from musicvideoshow.ai, OCME Registry airings, and musicvideochannel.ai schedules to find Greatest Hits (most played), Unplayed Gems (never aired), Rested Classics, Favorites, Seasonal matches, and Past Episodes.',
			authorityTier: 'read',
			schema: z.object({
				refresh: z.boolean().optional().default(false),
				season: z
					.enum(['christmas', 'holiday', 'winter', 'new_year', 'halloween', 'summer', 'valentine', 'spring', 'autumn'])
					.optional(),
				restedMinDays: z.number().int().min(7).max(365).optional().default(45),
				limit: z.number().int().min(5).max(100).optional().default(20)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const qs = new URLSearchParams();
				if (args.refresh) qs.set('refresh', '1');
				if (args.season) qs.set('season', args.season);
				qs.set('restedMinDays', String(args.restedMinDays));
				qs.set('limit', String(args.limit));
				const res = await engine.handle(
					new Request(`http://127.0.0.1/api/local/show-compiler/broadcast-history?${qs.toString()}`, {
						headers: { origin: 'http://127.0.0.1' }
					}),
					'broadcast-history'
				);
				const data = (await res.json()) as Record<string, any>;
				const totals = data.totals ?? {};
				return {
					layer1: `Broadcast history (${data.source}): ${totals.episodes ?? 0} prior episodes, ${totals.totalVerifiedAirings ?? 0} airings, ${totals.localUnplayedGems ?? 0} local unplayed gems, ${(data.greatestHits ?? []).length} greatest hits.`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_search_catalog',
			family: 'compiler',
			description:
				'Contextual search over the Show Compiler media catalog by text, kind (clip/bumper), genre, mood, theme, season, energy band, BPM range, ending cadence, airing history (neverAired/minAirings/favoritesOnly), and sort order.',
			authorityTier: 'read',
			schema: z.object({
				query: z.string().max(240).optional(),
				kind: z.enum(['clip', 'bumper']).optional(),
				genre: z.string().max(100).optional(),
				mood: z.string().max(60).optional(),
				theme: z.string().max(60).optional(),
				season: z.string().max(60).optional(),
				energyBand: z.enum(['chill', 'mid', 'upbeat', 'high']).optional(),
				endingCadence: z.enum(['dramatic_tail', 'hard_stop', 'soft_fade', 'ambient_hold']).optional(),
				bpmMin: z.number().min(40).max(240).optional(),
				bpmMax: z.number().min(40).max(240).optional(),
				neverAired: z.boolean().optional(),
				minAirings: z.number().int().min(0).optional(),
				favoritesOnly: z.boolean().optional(),
				sortBy: z.enum(['title', 'most_played', 'least_played', 'bpm', 'energy']).optional().default('title'),
				limit: z.number().int().min(1).max(100).optional().default(30)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const res = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/catalog', {
						headers: { origin: 'http://127.0.0.1' }
					}),
					'catalog'
				);
				const catalog = (await res.json()) as { items?: Array<Record<string, any>> };
				let items = Array.isArray(catalog.items) ? [...catalog.items] : [];
				const q = (args.query ?? '').trim().toLowerCase();
				if (q) {
					const terms = q.split(/\s+/u).filter(Boolean);
					items = items.filter((it) => {
						const hay = [
							it.title,
							it.name,
							it.artist,
							it.creatorName,
							it.genre,
							it.description,
							...(it.tags ?? []),
							...(it.moods ?? []),
							...(it.themes ?? []),
							...(it.seasonalTags ?? [])
						]
							.filter(Boolean)
							.join(' ')
							.toLowerCase();
						return terms.every((t) => hay.includes(t));
					});
				}
				if (args.kind) items = items.filter((it) => it.kind === args.kind);
				if (args.genre) {
					const g = args.genre.toLowerCase();
					items = items.filter((it) => String(it.genre ?? '').toLowerCase().includes(g));
				}
				if (args.mood) items = items.filter((it) => (it.moods ?? []).includes(args.mood!.toLowerCase()));
				if (args.theme) items = items.filter((it) => (it.themes ?? []).includes(args.theme!.toLowerCase()));
				if (args.season) items = items.filter((it) => (it.seasonalTags ?? []).includes(args.season!.toLowerCase()));
				if (args.energyBand) items = items.filter((it) => it.energyBand === args.energyBand);
				if (args.endingCadence) items = items.filter((it) => it.endingCadence === args.endingCadence);
				if (args.bpmMin !== undefined) items = items.filter((it) => typeof it.bpm === 'number' && it.bpm >= args.bpmMin!);
				if (args.bpmMax !== undefined) items = items.filter((it) => typeof it.bpm === 'number' && it.bpm <= args.bpmMax!);
				if (args.neverAired === true) items = items.filter((it) => it.neverAired === true);
				if (args.neverAired === false) items = items.filter((it) => it.neverAired === false);
				if (args.minAirings !== undefined) items = items.filter((it) => (it.airingCount ?? 0) >= args.minAirings!);
				if (args.favoritesOnly) items = items.filter((it) => it.isFavorite === true);

				items.sort((a, b) => {
					if (args.sortBy === 'most_played') return (b.airingCount ?? 0) - (a.airingCount ?? 0) || (b.playlistAppearances ?? 0) - (a.playlistAppearances ?? 0);
					if (args.sortBy === 'least_played') return (a.airingCount ?? 0) - (b.airingCount ?? 0) || (a.playlistAppearances ?? 0) - (b.playlistAppearances ?? 0);
					if (args.sortBy === 'bpm') return (b.bpm ?? 0) - (a.bpm ?? 0);
					if (args.sortBy === 'energy') return (b.energy ?? 0) - (a.energy ?? 0);
					return String(a.title ?? a.name ?? '').localeCompare(String(b.title ?? b.name ?? ''));
				});

				const matches = items.slice(0, args.limit).map((it) => ({
					id: it.id,
					title: it.title ?? it.name,
					creatorName: it.creatorName ?? it.artist,
					kind: it.kind,
					durationSeconds: it.durationSeconds,
					genre: it.genre,
					bpm: it.bpm ?? null,
					energyBand: it.energyBand ?? null,
					endingCadence: it.endingCadence ?? null,
					recommendedExitTemplate: it.recommendedExitTemplate ?? null,
					airingCount: it.airingCount ?? null,
					neverAired: it.neverAired ?? null,
					isFavorite: it.isFavorite ?? false,
					seasonalTags: it.seasonalTags ?? [],
					moods: it.moods ?? []
				}));
				return {
					layer1: `Found ${items.length} matching catalog item(s) (showing ${matches.length}).`,
					data: { total: items.length, items: matches }
				};
			}
		}),

		makeAction({
			name: 'compiler_analyze_clips',
			family: 'compiler',
			description:
				'Analyze local compilation or catalog videos with FFmpeg to measure EBU R128 loudness, BPM, energy band, silence/black boundary tails, and opening/ending cadence for contextual search and smart transitions.',
			authorityTier: 'codrive_safe',
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u).optional(),
				ids: z.array(z.string().min(1)).max(40).optional(),
				limit: z.number().int().min(1).max(40).optional().default(16),
				force: z.boolean().optional().default(false)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const res = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/analyze-intelligence', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
						body: JSON.stringify(args)
					}),
					'analyze-intelligence'
				);
				const data = (await res.json()) as Record<string, any>;
				return {
					layer1: `Analyzed ${data.analyzedCount ?? 0} video(s) (${data.failedCount ?? 0} failed) for loudness, BPM, energy, and ending cadence.`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_suggest_transitions',
			family: 'compiler',
			description:
				'Inspect adjacent clip endings, openings, energy shifts, and bumper roles in a compilation to recommend consistent broadcast transition templates (e.g., Dramatic Breath for dramatic endings, Tight Bumper Snap, Gentle Linger hold-frame, Clean Hard Cut) with clear rationales to suggest to the operator in chat.',
			authorityTier: 'read',
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const res = await engine.handle(
					new Request(
						`http://127.0.0.1/api/local/show-compiler/transition-suggestions?compId=${encodeURIComponent(args.compId)}`,
						{ headers: { origin: 'http://127.0.0.1' } }
					),
					'transition-suggestions'
				);
				const data = (await res.json()) as Record<string, any>;
				return {
					layer1: String(data.summary ?? `Computed transition suggestions for ${args.compId}.`),
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_apply_transitions',
			family: 'compiler',
			description:
				'Apply a show-level default transition template, specific per-boundary transition templates, or all recommended pacing suggestions to a saved Show Compiler compilation.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u),
				defaultTransitionTemplate: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS).optional(),
				applyAllSuggested: z.boolean().optional().default(false),
				boundaries: z
					.array(
						z.object({
							index: z.number().int().nonnegative(),
							templateId: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS),
							pauseSeconds: z.number().min(0).max(8).optional(),
							fadeOutSeconds: z.number().min(0).max(6).optional(),
							holdLastFrameSeconds: z.number().min(0).max(4).optional(),
							fadeInSeconds: z.number().min(0).max(6).optional(),
							rationale: z.string().max(400).optional()
						})
					)
					.optional()
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const stateRes = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/state', {
						headers: { origin: 'http://127.0.0.1' }
					}),
					'state'
				);
				const state = (await stateRes.json()) as { revision: number; comps: Array<Record<string, any>> };
				const comp = (state.comps ?? []).find((c) => c.id === args.compId);
				if (!comp) throw new Error(`Compilation ${args.compId} not found.`);
				const items: Array<Record<string, any>> = Array.isArray(comp.items)
					? comp.items.map((it: any) => ({ ...it }))
					: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));

				let appliedCount = 0;
				if (args.applyAllSuggested) {
					const sugRes = await engine.handle(
						new Request(
							`http://127.0.0.1/api/local/show-compiler/transition-suggestions?compId=${encodeURIComponent(args.compId)}`,
							{ headers: { origin: 'http://127.0.0.1' } }
						),
						'transition-suggestions'
					);
					const sugData = (await sugRes.json()) as { suggestions?: Array<{ index: number; suggested: any }> };
					for (const s of sugData.suggestions ?? []) {
						if (items[s.index]) {
							items[s.index] = { ...items[s.index], transitionToNext: { ...s.suggested, source: 'agent' } };
							appliedCount += 1;
						}
					}
				}
				for (const boundary of args.boundaries ?? []) {
					if (!items[boundary.index]) continue;
					const tpl = getTransitionTemplate(boundary.templateId);
					items[boundary.index] = {
						...items[boundary.index],
						transitionToNext: {
							templateId: tpl.id,
							fadeOutSeconds: boundary.fadeOutSeconds ?? tpl.fadeOutSeconds,
							holdLastFrameSeconds: boundary.holdLastFrameSeconds ?? tpl.holdLastFrameSeconds,
							pauseSeconds: boundary.pauseSeconds ?? tpl.pauseSeconds,
							fadeInSeconds: boundary.fadeInSeconds ?? tpl.fadeInSeconds,
							audioCurve: tpl.audioCurve,
							...(boundary.rationale ? { rationale: boundary.rationale } : {}),
							source: 'agent'
						}
					};
					appliedCount += 1;
				}
				const updatedComp = {
					...comp,
					items,
					...(args.defaultTransitionTemplate
						? { defaultTransitionTemplate: args.defaultTransitionTemplate }
						: {})
				};
				const saveRes = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/state', {
						method: 'PUT',
						headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
						body: JSON.stringify({
							revision: state.revision,
							comps: state.comps.map((c) => (c.id === args.compId ? updatedComp : c))
						})
					}),
					'state'
				);
				const saved = (await saveRes.json()) as Record<string, any>;
				if (!saveRes.ok) {
					throw new Error(String(saved.message ?? saved.error ?? 'Failed to save transition changes.'));
				}
				return {
					layer1: `Saved ${appliedCount} boundary transition update(s) on ${args.compId} (revision ${saved.revision}).`,
					data: { compId: args.compId, appliedCount, revision: saved.revision, defaultTransitionTemplate: updatedComp.defaultTransitionTemplate ?? 'standard_broadcast' }
				};
			}
		}),

		makeAction({
			name: 'compiler_night_overview',
			family: 'compiler',
			description:
				'Inspect the entire set of compilations in tonight’s Show Compiler lineup: broadcast order, titles, runtimes vs target minutes, clip/bumper counts, premiere coverage, energy/BPM arc, cross-show duplicates, delivery readiness, and end-to-end broadcast publish status.',
			authorityTier: 'read',
			schema: z.object({
				pollRemoteHls: z.boolean().optional().default(false)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const req = (p: string) =>
					engine
						.handle(new Request(`http://127.0.0.1/api/local/show-compiler/${p}`, { headers: { origin: 'http://127.0.0.1' } }), p)
						.then((r) => r.json());
				const [state, plan, catalog, broadcast] = await Promise.all([
					req('state'),
					req('plan'),
					req('catalog'),
					req(`broadcast/status${args.pollRemoteHls ? '?poll=1' : ''}`)
				]);
				const byId = new Map<string, any>((catalog.items ?? []).map((it: any) => [String(it.id), it]));
				const planById = new Map<string, any>((plan.comps ?? []).map((p: any) => [String(p.compId), p]));
				const pubRecords = (broadcast?.records ?? {}) as Record<string, any>;
				const usedClipIds = new Set<string>();
				const duplicateClipIds = new Set<string>();
				const shows = (state.comps ?? []).map((comp: any, idx: number) => {
					const items: Array<{ id: string; kind: string; role?: string }> = Array.isArray(comp.items)
						? comp.items
						: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));
					const clips = items.filter((i) => i.kind === 'clip');
					const bumpers = items.filter((i) => i.kind === 'bumper');
					const energies: number[] = [];
					const bpms: number[] = [];
					let premiereCount = 0;
					for (const c of clips) {
						if (usedClipIds.has(c.id)) duplicateClipIds.add(c.id);
						usedClipIds.add(c.id);
						const meta = byId.get(c.id);
						if (typeof meta?.energy === 'number') energies.push(meta.energy);
						if (typeof meta?.bpm === 'number') bpms.push(meta.bpm);
						if (
							meta?.isPremiere ||
							c.role === 'premiere' ||
							(Array.isArray(meta?.tags) && meta.tags.some((t: string) => /premiere/iu.test(t))) ||
							String(meta?.genre ?? '').toLowerCase() === 'premiere'
						) {
							premiereCount += 1;
						}
					}
					const p = planById.get(comp.id);
					const pub = pubRecords[comp.id] ?? null;
					const runtimeSeconds = p?.runtimeSeconds ?? items.reduce((s, i) => s + (byId.get(i.id)?.durationSeconds ?? 0), 0);
					return {
						order: idx + 1,
						compId: comp.id,
						title: comp.title || comp.name,
						targetMinutes: comp.targetMinutes ?? 30,
						runtimeSeconds: Math.round(runtimeSeconds),
						clipCount: clips.length,
						bumperCount: bumpers.length,
						premiereCount,
						avgEnergy: energies.length ? Math.round((energies.reduce((a, b) => a + b, 0) / energies.length) * 100) / 100 : null,
						avgBpm: bpms.length ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : null,
						rendered: Boolean(p?.matchesRender),
						mastered: Boolean(p?.broadcastMaster?.profileCurrent),
						deliveryReady: Boolean(p?.deliveryReadiness?.ok),
						deliveryIssues: (p?.deliveryReadiness?.issues ?? []).length,
						broadcastPhase: pub?.phase ?? 'idle',
						hlsStatus: pub?.hlsStatus ?? null,
						channelAttachStatus: pub?.channelAttachStatus ?? 'none'
					};
				});
				const totalCatalogClips = (catalog.items ?? []).filter((i: any) => i.kind === 'clip').length;
				const totalRuntimeSeconds = shows.reduce((s: number, c: any) => s + c.runtimeSeconds, 0);
				return {
					layer1: `Night lineup: ${shows.length} show(s), ${(totalRuntimeSeconds / 60).toFixed(1)} min total, ${usedClipIds.size}/${totalCatalogClips} catalog clips scheduled, ${duplicateClipIds.size} cross-show duplicate(s).`,
					data: {
						revision: state.revision,
						showCount: shows.length,
						totalRuntimeSeconds,
						scheduledUniqueClips: usedClipIds.size,
						totalCatalogClips,
						duplicateClipIds: [...duplicateClipIds],
						programmingOk: Boolean(plan?.programming?.ok),
						advisoryOnly: true,
						shows
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_programming_analytics',
			family: 'compiler',
			description:
				'Run the non-blocking Programming Intelligence & Compilation Analytics Service across the active show or entire night lineup: returns live energy/BPM curves, loudness profile, freshness/premiere ratios, mood/genre/theme diversity, artist spacing, cross-show overlaps, and curator-kept advisory choices. Never blocks curator workflows.',
			authorityTier: 'read',
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u).optional()
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const qs = args.compId ? `?compId=${encodeURIComponent(args.compId)}` : '';
				const res = await engine.handle(
					new Request(`http://127.0.0.1/api/local/show-compiler/analytics${qs}`, {
						headers: { origin: 'http://127.0.0.1' }
					}),
					'analytics'
				);
				const data = (await res.json()) as Record<string, any>;
				if (!res.ok) throw new Error(String(data.message ?? data.error ?? 'Analytics unavailable.'));
				return {
					layer1: String(data.summary ?? 'Programming analytics computed (advisory only).'),
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_manage_lineup',
			family: 'compiler',
			description:
				'Manage a multi-compilation night lineup in Co-Drive: create a compilation, rename/set targetMinutes, reorder compilations across the night, move a clip/cue between compilations, or delete an unused draft compilation.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			schema: z.object({
				operation: z.enum(['create', 'reorder', 'move_cue', 'delete', 'set_target']),
				title: z.string().min(1).max(200).optional(),
				targetMinutes: z.number().int().min(5).max(180).optional(),
				compId: z.string().regex(/^comp-\d{2}$/u).optional(),
				order: z.array(z.string().regex(/^comp-\d{2}$/u)).optional(),
				fromCompId: z.string().regex(/^comp-\d{2}$/u).optional(),
				fromIndex: z.number().int().nonnegative().optional(),
				toCompId: z.string().regex(/^comp-\d{2}$/u).optional(),
				toIndex: z.number().int().nonnegative().optional()
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const stateRes = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/state', { headers: { origin: 'http://127.0.0.1' } }),
					'state'
				);
				const state = (await stateRes.json()) as { revision: number; comps: Array<Record<string, any>> };

				let res: Response;
				if (args.operation === 'create') {
					if (!args.title) throw new Error('title is required to create a compilation.');
					res = await engine.handle(
						new Request('http://127.0.0.1/api/local/show-compiler/compilations', {
							method: 'POST',
							headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
							body: JSON.stringify({
								title: args.title,
								revision: state.revision,
								...(args.targetMinutes ? { targetMinutes: args.targetMinutes } : {})
							})
						}),
						'compilations'
					);
				} else if (args.operation === 'delete') {
					if (!args.compId) throw new Error('compId is required to delete a compilation.');
					res = await engine.handle(
						new Request(
							`http://127.0.0.1/api/local/show-compiler/compilations?compId=${encodeURIComponent(args.compId)}&revision=${state.revision}`,
							{ method: 'DELETE', headers: { origin: 'http://127.0.0.1' } }
						),
						'compilations'
					);
				} else if (args.operation === 'reorder') {
					if (!args.order?.length) throw new Error('order array is required.');
					res = await engine.handle(
						new Request('http://127.0.0.1/api/local/show-compiler/compilations/reorder', {
							method: 'POST',
							headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
							body: JSON.stringify({ revision: state.revision, order: args.order })
						}),
						'compilations/reorder'
					);
				} else if (args.operation === 'move_cue') {
					res = await engine.handle(
						new Request('http://127.0.0.1/api/local/show-compiler/compilations/move-cue', {
							method: 'POST',
							headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
							body: JSON.stringify({
								revision: state.revision,
								fromCompId: args.fromCompId,
								fromIndex: args.fromIndex,
								toCompId: args.toCompId,
								...(args.toIndex !== undefined ? { toIndex: args.toIndex } : {})
							})
						}),
						'compilations/move-cue'
					);
				} else {
					if (!args.compId || !args.targetMinutes) throw new Error('compId and targetMinutes are required.');
					res = await engine.handle(
						new Request('http://127.0.0.1/api/local/show-compiler/state', {
							method: 'PUT',
							headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
							body: JSON.stringify({
								revision: state.revision,
								comps: state.comps.map((c) =>
									c.id === args.compId ? { ...c, targetMinutes: args.targetMinutes } : c
								)
							})
						}),
						'state'
					);
				}
				const data = (await res.json()) as Record<string, any>;
				if (!res.ok) throw new Error(String(data.message ?? data.error ?? 'Lineup operation failed.'));
				return {
					layer1: `Completed lineup ${args.operation} (revision ${data.revision ?? state.revision}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_broadcast_status',
			family: 'compiler',
			description:
				'Check live end-to-end broadcast readiness, available broadcaster channels, Showrunner playlist registration, RIC wheel upload, HLS encoding percentage, and channel attachment status.',
			authorityTier: 'read',
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u).optional(),
				pollRemoteHls: z.boolean().optional().default(true)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const qs = new URLSearchParams();
				if (args.compId) qs.set('compId', args.compId);
				if (args.pollRemoteHls) qs.set('poll', '1');
				const [statusRes, chRes] = await Promise.all([
					engine.handle(
						new Request(`http://127.0.0.1/api/local/show-compiler/broadcast/status?${qs.toString()}`, {
							headers: { origin: 'http://127.0.0.1' }
						}),
						'broadcast/status'
					),
					engine.handle(
						new Request('http://127.0.0.1/api/local/show-compiler/broadcast/channels', {
							headers: { origin: 'http://127.0.0.1' }
						}),
						'broadcast/channels'
					)
				]);
				const statusData = (await statusRes.json()) as Record<string, any>;
				const chData = (await chRes.json()) as Record<string, any>;
				const count = Object.keys(statusData.records ?? {}).length;
				return {
					layer1: `Broadcast pipeline: ${count} published/active wheel(s), ${(chData.channels ?? []).length} broadcaster channel(s) available.`,
					data: { records: statusData.records ?? {}, channels: chData.channels ?? [], defaultChannelId: chData.defaultChannelId ?? null }
				};
			}
		}),

		makeAction({
			name: 'compiler_contextual_catalog',
			family: 'compiler',
			description:
				'Query or refresh the unified Local Contextual Catalog Store spanning local ready clips, local Brand & Label intake, all connected Showrunners and ocmeco.org, historical play records, SIGNAL dossiers, and audio/video intelligence.',
			authorityTier: 'read',
			schema: z.object({
				q: z.string().max(240).optional().describe('Concept, title, creator, theme, or narrative query'),
				refresh: z.boolean().optional().default(false).describe('Force live resync across all sources'),
				availability: z
					.enum(['all', 'local_ready', 'local_pending_approval', 'remote_downloadable', 'remote_grant_required', 'playable_or_pullable'])
					.optional()
					.default('all'),
				format: z
					.enum(['all', 'narrative_or_film', 'short_film', 'narrative', 'music_video', 'visualizer', 'trailer', 'bumper', 'documentary', 'spoken_word'])
					.optional()
					.default('all'),
				theme: z.string().max(48).optional(),
				mood: z.string().max(48).optional(),
				season: z.string().max(48).optional(),
				energyBand: z.enum(['all', 'chill', 'mid', 'upbeat', 'high']).optional().default('all'),
				neverAiredOnly: z.boolean().optional().default(false),
				restedMinDays: z.number().int().min(1).max(365).optional(),
				limit: z.number().int().min(1).max(100).optional().default(25)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const qs = new URLSearchParams();
				if (args.q) qs.set('q', args.q);
				if (args.refresh) qs.set('refresh', '1');
				if (args.availability) qs.set('availability', args.availability);
				if (args.format) qs.set('format', args.format);
				if (args.theme) qs.set('theme', args.theme);
				if (args.mood) qs.set('mood', args.mood);
				if (args.season) qs.set('season', args.season);
				if (args.energyBand) qs.set('energyBand', args.energyBand);
				if (args.neverAiredOnly) qs.set('neverAiredOnly', '1');
				if (args.restedMinDays !== undefined) qs.set('restedMinDays', String(args.restedMinDays));
				qs.set('limit', String(args.limit ?? 25));

				const res = await engine.handle(
					new Request(`http://127.0.0.1/api/local/show-compiler/contextual-catalog?${qs.toString()}`, {
						headers: { origin: 'http://127.0.0.1' }
					}),
					'contextual-catalog'
				);
				const data = (await res.json()) as Record<string, any>;
				const t = data.totals ?? {};
				return {
					layer1: `Contextual catalog: ${data.matchCount ?? 0} match(es) across ${t.total ?? 0} unified items (${t.localReady ?? 0} local ready, ${t.remoteDownloadable ?? 0} remote downloadable, ${t.narrativeOrFilm ?? 0} narrative/film).`,
					data: {
						syncedAt: data.syncedAt,
						totals: t,
						sources: data.sources ?? [],
						matches: (data.matches ?? []).map((m: any) => ({
							score: m.score,
							reasons: m.reasons,
							localCatalogId: m.item?.localCatalogId,
							contentDid: m.item?.contentDid,
							title: m.item?.title,
							creatorName: m.item?.creatorName,
							availability: m.item?.availability,
							format: m.item?.format,
							durationSeconds: m.item?.durationSeconds,
							energyBand: m.item?.energyBand,
							bpm: m.item?.bpm,
							neverAired: m.item?.neverAired,
							airingCount: m.item?.airingCount,
							daysSinceLastAired: m.item?.daysSinceLastAired,
							themes: m.item?.themes,
							moods: m.item?.moods,
							primarySourceName: m.item?.primarySourceName
						}))
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_draft_from_concept',
			family: 'compiler',
			description:
				'Analyze the unified contextual catalog and broadcast play history to preview or materialize a concept-driven compilation draft (with pacing arc, per-track curatorial rationale, companion deduplication, and remote gem recommendations).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({
				target: 'compiler-concept-architect',
				caption: 'Concept Architect'
			}),
			schema: z.object({
				mode: z.enum(['preview', 'create', 'apply']).optional().default('preview'),
				compId: z.string().regex(/^comp-\d{2}$/u).optional().describe('Required when mode is apply'),
				title: z.string().max(180).optional(),
				concept: z.string().min(4).max(1000).describe('Creative brief, mood, narrative angle, or show theme'),
				role: z.string().max(120).optional(),
				arcStyle: z
					.enum([
						'movie_night_preshow',
						'narrative_feature_companion',
						'midnight_afterglow',
						'premiere_showcase',
						'high_voltage_peak',
						'balanced_journey',
						'custom'
					])
					.optional()
					.default('balanced_journey'),
				companionGroup: z.string().max(140).optional(),
				targetMinutes: z.number().int().min(10).max(120).optional().default(30),
				preferFresh: z.boolean().optional().default(true),
				restedMinDays: z.number().int().min(7).max(365).optional().default(30),
				includeRemoteCandidates: z.boolean().optional().default(true),
				maxPerArtist: z.number().int().min(1).max(3).optional().default(1),
				excludeCompIds: z.array(z.string().regex(/^comp-\d{2}$/u)).optional(),
				preferredThemes: z.array(z.string().max(48)).optional(),
				preferredMoods: z.array(z.string().max(48)).optional(),
				refreshCatalog: z.boolean().optional().default(false)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const res = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/concept-draft', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
						body: JSON.stringify({ ...args, draftedBy: 'Agent Co-Drive' })
					}),
					'concept-draft'
				);
				const data = (await res.json()) as Record<string, any>;
				if (!data.ok) {
					throw new Error(data.error || 'concept_draft_failed');
				}
				const prop = data.proposal;
				if (args.mode === 'create' || args.mode === 'apply') {
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'refresh_station',
						payload: { station: 'compiler' }
					});
					if (data.compilation?.id) {
						ctx.hub.dispatchUiCommand({
							agentId: ctx.agentId,
							agentLabel: ctx.agentLabel,
							type: 'select_item',
							payload: { station: 'compiler', itemId: data.compilation.id }
						});
					}
				}
				return {
					layer1:
						args.mode === 'preview'
							? `Previewed "${prop?.title}": ${prop?.stats?.trackCount ?? 0} tracks (${prop?.estimatedMinutes ?? 0}m), ${prop?.stats?.neverAiredCount ?? 0} fresh, ${prop?.remoteRecommendations?.length ?? 0} remote gem(s).`
							: `${args.mode === 'create' ? 'Created' : 'Updated'} ${data.compilation?.id} ("${prop?.title}") with ${prop?.stats?.trackCount ?? 0} tracks (${prop?.estimatedMinutes ?? 0}m) at rev ${data.revision}.`,
					data: {
						mode: data.mode,
						revision: data.revision ?? null,
						compId: data.compilation?.id ?? null,
						title: prop?.title,
						estimatedMinutes: prop?.estimatedMinutes,
						stats: prop?.stats,
						slots: prop?.slots ?? [],
						remoteRecommendations: prop?.remoteRecommendations ?? []
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_refine_concept_v4',
			family: 'compiler',
			description:
				'Run the automated 3-round deep video analysis & fresh-content critique workflow (Seed V1 -> Round 1 V2 -> Round 2 V3 -> Round 3 Version 4 operator first draft). Evaluates brand-new untouched challengers on every round, extracts FFmpeg v2 visual cinematography, and cumulatively enriches the local metadata library.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({
				target: 'compiler-concept-architect',
				caption: 'Concept Architect · 3-Round V4'
			}),
			schema: z.object({
				mode: z.enum(['preview', 'create', 'apply']).optional().default('preview'),
				compId: z
					.string()
					.regex(/^comp-\d{2}$/u)
					.optional()
					.describe('Existing compilation ID to polish to V4 (required for mode=apply)'),
				title: z.string().max(180).optional(),
				concept: z
					.string()
					.min(4)
					.max(1000)
					.optional()
					.describe('Creative brief (optional when polishing an existing compId that already has a brief)'),
				role: z.string().max(120).optional(),
				arcStyle: z
					.enum([
						'movie_night_preshow',
						'narrative_feature_companion',
						'midnight_afterglow',
						'premiere_showcase',
						'high_voltage_peak',
						'balanced_journey',
						'custom'
					])
					.optional(),
				companionGroup: z.string().max(140).optional(),
				targetMinutes: z.number().int().min(10).max(120).optional(),
				preferFresh: z.boolean().optional().default(true),
				restedMinDays: z.number().int().min(7).max(365).optional().default(30),
				maxPerArtist: z.number().int().min(1).max(3).optional().default(1),
				excludeCompIds: z.array(z.string().regex(/^comp-\d{2}$/u)).optional(),
				challengersPerRound: z.number().int().min(3).max(12).optional().default(7),
				maxAnalyzePerRound: z.number().int().min(2).max(20).optional().default(10)
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const res = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/concept-refine', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
						body: JSON.stringify({ ...args, draftedBy: 'Agent Co-Drive · 3-Round V4' })
					}),
					'concept-refine'
				);
				const data = (await res.json()) as Record<string, any>;
				if (!data.ok) {
					throw new Error(data.error || 'concept_refine_failed');
				}
				const prop = data.proposal;
				const trace = data.refinementTrace;
				if (args.mode === 'create' || args.mode === 'apply') {
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'refresh_station',
						payload: { station: 'compiler' }
					});
					if (data.compilation?.id) {
						ctx.hub.dispatchUiCommand({
							agentId: ctx.agentId,
							agentLabel: ctx.agentLabel,
							type: 'select_item',
							payload: { station: 'compiler', itemId: data.compilation.id }
						});
					}
				}
				return {
					layer1: `Completed 3 review rounds → Version 4 for "${prop?.title}": score ${trace?.initialScore ?? 0} → ${trace?.finalScore ?? 0}/100, ${trace?.totalNewChallengersEvaluated ?? 0} fresh challengers evaluated, ${trace?.totalClipsAnalyzed ?? 0} clips deep-analyzed (v2 visual), ${prop?.stats?.trackCount ?? 0} tracks (${prop?.estimatedMinutes ?? 0}m).`,
					data: {
						mode: data.mode,
						revision: data.revision ?? null,
						compId: data.compilation?.id ?? null,
						title: prop?.title,
						estimatedMinutes: prop?.estimatedMinutes,
						stats: prop?.stats,
						refinementTrace: trace,
						enrichedLibraryStats: data.enrichedLibraryStats,
						slots: prop?.slots ?? [],
						remoteRecommendations: prop?.remoteRecommendations ?? []
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_pull_remote_clips',
			family: 'compiler',
			description:
				'Queue remote-only contextual catalog videos (by contentDids or from a drafted compilation remotePending list) for local download via ShowrunnerDownloadManager.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2}$/u).optional(),
				contentDids: z.array(z.string().min(4).max(240)).optional()
			}),
			async execute(args, ctx) {
				const out =
					typeof ctx.runtimeEnv.DJ_SETS_OUT === 'string' && ctx.runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(ctx.runtimeEnv.DJ_SETS_OUT.trim())
						: join(resolveArtifactRoot(ctx.runtimeEnv), 'dj-sets-drafts-v2');
				const engine = getOrCreateShowCompilerEngine({
					out,
					repoRoot: process.cwd(),
					baseApiPath: '/api/local/show-compiler'
				});
				const res = await engine.handle(
					new Request('http://127.0.0.1/api/local/show-compiler/pull-remote', {
						method: 'POST',
						headers: { 'content-type': 'application/json', origin: 'http://127.0.0.1' },
						body: JSON.stringify(args)
					}),
					'pull-remote'
				);
				const data = (await res.json()) as Record<string, any>;
				return {
					layer1: `Queued ${data.added ?? 0} remote clip(s) for local download (${data.skipped ?? 0} already present/queued).`,
					data
				};
			}
		})
	];
}

let cachedRegistry: Map<string, StudioActionDefinition> | null = null;

export function getStudioActionRegistry(): Map<string, StudioActionDefinition> {
	if (!cachedRegistry) {
		cachedRegistry = new Map(buildStudioActionRegistry().map((a) => [a.name, a]));
	}
	return cachedRegistry;
}

export function listStudioMcpTools(): Array<{
	name: string;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}> {
	return [...getStudioActionRegistry().values()].map((a) => ({
		name: a.name,
		description: `[${a.family} · ${a.authorityTier}] ${a.description}`,
		inputSchema: a.inputSchema,
		annotations: {
			readOnlyHint: a.authorityTier === 'read',
			destructiveHint: a.authorityTier === 'operator_confirm'
		}
	}));
}

export async function invokeStudioAction(
	name: string,
	args: unknown,
	ctx: AgentCallContext
): Promise<AgentToolInvocationResult> {
	const action = getStudioActionRegistry().get(name);
	if (!action) {
		const hub = ctx.hub ?? getAgentOsHub();
		const receiptId = coinReceiptId();
		const timestamp = new Date().toISOString();
		const driving = hub.getDrivingState();
		const receipt: OaeiReceiptEnvelope = {
			receiptId,
			timestamp,
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			transport: ctx.transport,
			tool: name,
			authorityTier: 'read',
			drivingMode: driving.drivingMode,
			status: 'refused',
			executionLatencyMs: 0,
			layer1: `Unknown studio action: ${name}`,
			layer2: { action: name, args: {} },
			layer3: {
				receiptId,
				timestamp,
				agentId: ctx.agentId,
				authorityTier: 'read',
				drivingMode: driving.drivingMode,
				executionLatencyMs: 0,
				errorClass: 'tool_not_found'
			}
		};
		hub.recordReceipt(receipt);
		return {
			ok: false,
			receipt,
			error: { code: 'tool_not_found', message: `Studio action not found: ${name}` }
		};
	}
	return action.invoke(args, ctx);
}
