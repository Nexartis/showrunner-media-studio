// SPDX-License-Identifier: MIT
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

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, statSync } from 'node:fs';
import { copyFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { areWebvhDidsEquivalent } from '../../did/ocme-did';
import { coinReceiptId } from '../../platform/contracts/receipts';
import {
	approveArticle,
	createOrFindTopic,
	decideEntityMergeProposal,
	deepenTopicFrontier,
	generateDraftsForTask,
	getArticleDetail,
	getEntityKnowledgeCard,
	getIssueWorkspace,
	hybridSearchChunks,
	listIssues,
	listOntologyGraph,
	listSignalDocs,
	listTopicFrontier,
	listTopics,
	probeSignalAdapters,
	publishIssue,
	reopenArticle,
	reviewArticleQuality,
	rewriteArticleSelection,
	runTopicResearch,
	saveArticleRevision,
	searchSignalCorpus,
	selectDraft,
	submitArticleForReview,
	syncShowToIssue,
	updateIssueEdition,
	type ShowLineupTrack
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
import { BRANDING_CONTENT_TAGS, BRANDING_CONTEXT_FLAGS, BRANDING_DECISIONS } from '../branding-reviews';
import {
	listCreatorAttributions,
	normalizeAttributionHandle,
	normalizeCreatorKey,
	syncAttributionsFromSignalDb,
	upsertCreatorAttribution
} from '../creator-attributions';
import {
	cascadeHandleToCreatorVideos,
	researchCreatorHandle,
	syncAllCreatorAttributions
} from '../creator-handle-workflows';
import {
	detectCubiBridgeAvailability,
	discoverAccessibleShowrunners,
	importCubiBridgeSession,
	listDesktopShowrunners,
	readStoredDesktopSession,
	removeDesktopContentSource,
	resolveConfiguredSources,
	selectDesktopShowrunner,
	toPublicDesktopSession,
	upsertDesktopContentSource
} from '../local-showrunner-session';
import { fetchUnifiedMultiSourceCatalog } from '../multi-source-catalog';
import { createProviderSettingsService } from '../provider-settings';
import { clearResearchValidationCache, resolveExaApiKey } from '../research-validation';
import { ClassifiedError, isClassifiedError } from '../resilience';
import { getShowrunnerAutopilot } from '../showrunner-autopilot';
import { getShowrunnerBrandedUploadManager } from '../showrunner-branded-upload';
import {
	getShowrunnerDownloadManager,
	type EnqueueDownloadInput
} from '../showrunner-downloads';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from '../signal-runtime';
import { createDesktopSignalEmbedder } from '../catalog-intelligence/knowledge-graph-bridge';
import { workingStorageStatus } from '../working-storage';
import {
	addOrUpdateStorageLocation,
	discoverMountedVolumesAsync,
	listStorageLocationStatusesAsync,
	readMountTableAsync,
	reconnectNasStorageLocation,
	removeStorageLocationById,
	STORAGE_ROLE_CATALOG,
	updateStorageLocationById,
	type StorageKind,
	type StorageRole
} from '../storage-locations';
import { resolveArtifactRoot } from '../media-boundary';
import { formatDraftFreshness } from '../../show-compiler/draft-freshness';
import { getOrCreateShowCompilerEngine } from '../show-compiler/engine';
import { invalidateExternalDriveCache } from '../show-compiler/external-drive';
import {
	BROADCAST_TRANSITION_TEMPLATE_IDS,
	TRANSITION_DIP_COLORS,
	TRANSITION_EDGE_EFFECTS,
	VISUAL_TRANSITION_EFFECT_IDS,
	getTransitionTemplate
} from '../../show-compiler/transition-templates';
import { getAgentOsHub, type AgentOsSessionHub } from './session-hub';
import { requiredScopeForTier, scopeAllowsAuthorityTier } from './oauth-store';
import {
	applySelfDevPatch,
	checkoutSelfDevWorkspace,
	commitSelfDevWorkspace,
	diffSelfDevWorkspace,
	getSelfDevStatus,
	launchSelfUpdateInstall,
	launchSelfUpdateRollback,
	openSelfDevPullRequest,
	readSelfDevFile,
	searchSelfDevCode,
	verifySelfDevWorkspace
} from './self-evolution';
import type { AuthorityTier, OaeiReceiptEnvelope } from './types';

export interface AgentCallContext {
	agentId: string;
	agentLabel: string;
	transport: 'http-mcp' | 'stdio-mcp' | 'internal-director';
	runtimeEnv?: Record<string, unknown>;
	hub?: AgentOsSessionHub;
	/** Optional OAuth 2.1 granted scopes enforced against the action's authorityTier. */
	grantedScopes?: readonly string[];
	/** Optional promptId previously approved by the operator to authorize an operator_confirm action. */
	approvedPromptId?: string;
	/** Optional AbortSignal (e.g. operator Take the Wheel / Stop button). */
	signal?: AbortSignal;
	/** Optional active turnId managed by the caller for live turn_state step reporting. */
	turnId?: string;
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
	family:
		| 'codrive'
		| 'showrunner'
		| 'branding'
		| 'compiler'
		| 'master'
		| 'signal'
		| 'settings'
		| 'workflow'
		| 'self_dev';
	description: string;
	authorityTier: AuthorityTier;
	/** True when the tool drives the live desktop UI (paused while operator holds the wheel). */
	drivesUi?: boolean;
	inputSchema: Record<string, unknown>;
	invoke(args: unknown, ctx: AgentCallContext): Promise<AgentToolInvocationResult>;
}

const DEFAULT_ACTION_TIMEOUT_MS = 30_000;

const correctionsRevision = z
	.number()
	.int()
	.nonnegative()
	.describe(
		'The corrections revision returned by compiler_corrections_manage get, not the running order revision.'
	);
const correctionFields = z.strictObject({
	creatorName: z.string().max(300).optional(),
	creatorDid: z.string().max(300).optional(),
	contentDid: z.string().max(300).optional(),
	label: z.string().max(200).optional(),
	artist: z.string().max(300).optional(),
	genre: z.string().max(120).optional(),
	brandingLabel: z.string().max(200).optional(),
	brandingCatalog: z.string().max(80).optional(),
	brandingStation: z.string().max(120).optional(),
	brandingCredits: z.string().max(500).optional(),
	isrc: z.string().max(32).optional(),
	key: z.string().max(32).optional(),
	bpm: z.number().min(20).max(400).optional(),
	tags: z.array(z.string().max(64)).max(32).optional(),
	flaggedForReview: z.boolean().optional(),
	note: z.string().max(2000).optional()
});
const nonemptyCorrection = (patch: Record<string, unknown>) =>
	Object.values(patch).some((value) => value !== undefined);
const pointCorrection = correctionFields
	.pick({
		creatorName: true,
		creatorDid: true,
		contentDid: true,
		label: true,
		artist: true,
		genre: true,
		brandingLabel: true,
		note: true
	})
	.refine(nonemptyCorrection, 'Supply at least one correction field.');

function saveAgentCorrection(
	ctx: { runtimeEnv: Record<string, unknown> },
	itemId: string,
	expectedRevision: number,
	patch: z.output<typeof correctionFields> | null
) {
	return callCompilerEngine(ctx, 'corrections', {
		method: 'PUT',
		body: JSON.stringify({ revision: expectedRevision, entries: { [itemId]: patch } })
	});
}

function resolveCompilerOutDir(runtimeEnv: Record<string, unknown>): string {
	return typeof runtimeEnv.DJ_SETS_OUT === 'string' && runtimeEnv.DJ_SETS_OUT.trim()
		? resolve(runtimeEnv.DJ_SETS_OUT.trim())
		: join(resolveArtifactRoot(runtimeEnv), 'dj-sets-drafts-v2');
}

async function callCompilerEngine<T extends Record<string, any> = Record<string, any>>(
	ctx: { runtimeEnv: Record<string, unknown> },
	subPath: string,
	init?: RequestInit
): Promise<T> {
	const out = resolveCompilerOutDir(ctx.runtimeEnv);
	const engine = getOrCreateShowCompilerEngine({
		out,
		repoRoot: process.cwd(),
		baseApiPath: '/api/local/show-compiler'
	});
	const cleanPath = subPath.replace(/^\/+/u, '');
	const pathOnly = cleanPath.split('?')[0];
	const headers = new Headers(init?.headers);
	if (!headers.has('origin')) headers.set('origin', 'http://127.0.0.1');
	if (init?.body !== undefined && !headers.has('content-type')) {
		headers.set('content-type', 'application/json');
	}
	const res = await engine.handle(
		new Request(`http://127.0.0.1/api/local/show-compiler/${cleanPath}`, {
			...init,
			headers
		}),
		pathOnly
	);
	let data: Record<string, any> | null;
	try {
		data = (await res.json()) as Record<string, any>;
	} catch {
		data = null;
	}
	if (!res.ok || data?.ok === false) {
		if (res.status === 409 && data?.error === 'corrections_revision_mismatch') {
			throw new ClassifiedError({
				disposition: 'permanent',
				code: 'corrections_revision_mismatch',
				httpStatus: 409,
				message:
					'Corrections changed. Use compiler_corrections_manage get, review the latest values and resubmit with the new expectedRevision.'
			});
		}
		const err = new Error(
			String(data?.message ?? data?.error ?? `Show Compiler HTTP ${res.status} on ${subPath}`)
		) as Error & { status?: number; code?: string; data?: Record<string, any> | null };
		err.status = res.status;
		if (typeof data?.error === 'string') err.code = data.error;
		err.data = data;
		throw err;
	}
	return (data ?? {}) as T;
}

async function formatCompDisplayLabel(
	ctx: { runtimeEnv: Record<string, unknown> },
	compId: string
): Promise<string> {
	try {
		const state = await callCompilerEngine<{
			comps?: Array<{ id?: string; title?: string; name?: string }>;
		}>(ctx, 'state');
		const match = (state.comps ?? []).find((c) => c?.id === compId);
		const title =
			(typeof match?.title === 'string' && match.title.trim()) ||
			(typeof match?.name === 'string' && match.name.trim()) ||
			'';
		return title ? `"${title}" (${compId})` : compId;
	} catch {
		return compId;
	}
}

function makeAction<Schema extends z.ZodType>(spec: {
	name: string;
	family: StudioActionDefinition['family'];
	description: string;
	authorityTier: AuthorityTier;
	/** Require operator confirmation even in autopilot mode (never bypassed while not observing). */
	alwaysConfirm?: boolean;
	drivesUi?: boolean;
	timeoutMs?: number;
	spotlightTarget?: (
		args: z.output<Schema>
	) => { target?: string; itemId?: string; caption: string } | null;
	approvalPrompt?: (
		args: z.output<Schema>,
		ctx: { runtimeEnv: Record<string, unknown> }
	) => { title: string; question: string } | Promise<{ title: string; question: string }>;
	schema: Schema;
	execute: (
		args: z.output<Schema>,
		ctx: Required<Pick<AgentCallContext, 'agentId' | 'agentLabel' | 'transport'>> & {
			runtimeEnv: Record<string, unknown>;
			hub: AgentOsSessionHub;
			signal: AbortSignal;
		}
	) => Promise<{ layer1: string; data: Record<string, unknown> }>;
}): StudioActionDefinition {
	const jsonSchema = z.toJSONSchema(spec.schema, { io: 'input' }) as Record<string, unknown>;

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

			// Authority Check 3: High-impact actions require single-use, argument-bound,
			// agent-bound 1-click OAEI approval in Co-Drive mode, and never bypass when `alwaysConfirm` is set.
			if (
				spec.authorityTier === 'operator_confirm' &&
				(drivingState.drivingMode === 'codrive' ||
					(spec.alwaysConfirm === true && drivingState.drivingMode !== 'observe'))
			) {
				if (ctx.approvedPromptId) {
					const isApproved = hub.consumeApprovedPrompt(
						ctx.approvedPromptId,
						spec.name,
						argsObj,
						ctx.agentId
					);
					if (!isApproved) {
						const msg =
							'Approval prompt is invalid, expired, rejected, mismatched, or already consumed.';
						const receipt = makeReceipt(
							'refused',
							msg,
							argsObj,
							{ promptId: ctx.approvedPromptId },
							'approval_invalid_or_consumed'
						);
						hub.touchAgent({
							agentId: ctx.agentId,
							label: ctx.agentLabel,
							transport: ctx.transport,
							status: 'idle',
							currentAction: null
						});
						return {
							ok: false,
							receipt,
							error: { code: 'approval_invalid_or_consumed', message: msg }
						};
					}
				} else {
					const promptMeta = (await spec.approvalPrompt?.(parsed.data, { runtimeEnv })) ?? {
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
					if (ctx.turnId) {
						const approvalStepId = hub.recordTurnStepStart(ctx.turnId, {
							tool: spec.name,
							label: `Awaiting approval: ${promptMeta.title}`
						});
						hub.recordTurnStepEnd(ctx.turnId, approvalStepId, {
							status: 'awaiting_approval',
							summary: `Awaiting operator approval (${card.promptId}) for ${spec.name}.`,
							receiptId,
							durationMs: receipt.executionLatencyMs
						});
					}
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

			// Abort pre-check before touching agent as driving or executing
			if (ctx.signal?.aborted) {
				const reason = ctx.signal.reason;
				const message =
					reason instanceof Error
						? reason.message
						: typeof reason === 'string' && reason.trim()
							? reason
							: 'Turn aborted by operator.';
				const receipt = makeReceipt(
					'refused',
					`${spec.name} aborted: ${message}`,
					argsObj,
					undefined,
					'turn_aborted'
				);
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: false, receipt, error: { code: 'turn_aborted', message } };
			}

			hub.touchAgent({
				agentId: ctx.agentId,
				label: ctx.agentLabel,
				transport: ctx.transport,
				status: spec.drivesUi || spec.authorityTier !== 'read' ? 'driving' : 'thinking',
				currentAction: spec.name
			});

			// Optional visual spotlight cue before executing (never on read-only tools)
			const spot =
				spec.authorityTier !== 'read' ? (spec.spotlightTarget?.(parsed.data) ?? null) : null;
			if (spot) {
				hub.setAgentCursor({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					target: spot.target ?? null,
					itemId: spot.itemId ?? null,
					caption: spot.caption,
					ttlMs: 6_500
				});
			}

			// Live turn_state reporting (caller turn or lightweight synthetic MCP turn)
			const stepLabel = spot?.caption ?? spec.name;
			let activeTurnId: string | null = ctx.turnId ?? null;
			let syntheticRelease:
				| ((
						finalPhase: 'completed' | 'aborted' | 'error' | 'awaiting_approval',
						finalStatusText: string
				  ) => void)
				| null = null;
			if (
				!activeTurnId &&
				ctx.transport !== 'internal-director' &&
				spec.name !== 'studio_codrive_wait_signal' &&
				spec.name !== 'studio_codrive_get_state'
			) {
				const synthetic = hub.beginTurn({
					mutexKey: `mcp:${ctx.agentId}:${receiptId}`,
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					transport: ctx.transport,
					maxSteps: 1,
					statusText: stepLabel,
					abortable: false
				});
				if (synthetic.ok) {
					activeTurnId = synthetic.turnId;
					syntheticRelease = synthetic.release;
				}
			}
			const stepId = activeTurnId
				? hub.recordTurnStepStart(activeTurnId, { tool: spec.name, label: stepLabel })
				: null;

			const timeoutMs = spec.timeoutMs ?? DEFAULT_ACTION_TIMEOUT_MS;
			const execController = new AbortController();
			let timedOut = false;
			let onParentAbort: (() => void) | null = null;

			const raceAbort = new Promise<never>((_resolve, reject) => {
				execController.signal.addEventListener(
					'abort',
					() => {
						const reason = execController.signal.reason;
						reject(
							reason instanceof Error
								? reason
								: new Error(
										timedOut
											? `Tool ${spec.name} timed out after ${timeoutMs}ms.`
											: 'Turn aborted by operator.'
									)
						);
					},
					{ once: true }
				);
			});
			raceAbort.catch(() => {});

			if (ctx.signal) {
				onParentAbort = () => {
					execController.abort(ctx.signal?.reason ?? new Error('Turn aborted by operator.'));
				};
				if (ctx.signal.aborted) {
					onParentAbort();
				} else {
					ctx.signal.addEventListener('abort', onParentAbort, { once: true });
				}
			}

			const timeoutHandle = setTimeout(() => {
				timedOut = true;
				execController.abort(new Error(`Tool ${spec.name} timed out after ${timeoutMs}ms.`));
			}, timeoutMs);
			timeoutHandle.unref?.();

			try {
				const execPromise = spec.execute(parsed.data, {
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					transport: ctx.transport,
					runtimeEnv,
					hub,
					signal: execController.signal
				});
				execPromise.catch(() => {});
				const outcome = await Promise.race([execPromise, raceAbort]);
				const receipt = makeReceipt('succeeded', outcome.layer1, argsObj, {
					keys: Object.keys(outcome.data)
				});
				if (activeTurnId) {
					hub.recordTurnStepEnd(activeTurnId, stepId, {
						status: 'succeeded',
						summary: outcome.layer1,
						receiptId,
						durationMs: receipt.executionLatencyMs
					});
				}
				syntheticRelease?.('completed', outcome.layer1);
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: true, receipt, result: outcome.data };
			} catch (err) {
				const isAborted =
					!timedOut &&
					(Boolean(ctx.signal?.aborted) ||
						(err instanceof Error && err.name === 'AbortError') ||
						(typeof err === 'object' &&
							err !== null &&
							'code' in err &&
							(err as { code?: unknown }).code === 'turn_aborted'));
				const errorCode = timedOut
					? 'tool_timeout'
					: isAborted
						? 'turn_aborted'
						: isClassifiedError(err) && err.code
							? err.code
							: 'action_execution_failed';
				const message = timedOut
					? `Tool ${spec.name} timed out after ${timeoutMs}ms.`
					: err instanceof Error
						? err.message
						: String(err);
				const receipt = makeReceipt(
					'refused',
					`${spec.name} failed: ${message}`,
					argsObj,
					undefined,
					errorCode
				);
				if (activeTurnId) {
					hub.recordTurnStepEnd(activeTurnId, stepId, {
						status: isAborted ? 'aborted' : 'failed',
						summary: message,
						receiptId,
						durationMs: receipt.executionLatencyMs
					});
				}
				syntheticRelease?.(isAborted ? 'aborted' : 'error', message);
				hub.touchAgent({
					agentId: ctx.agentId,
					label: ctx.agentLabel,
					transport: ctx.transport,
					status: 'idle',
					currentAction: null
				});
				return { ok: false, receipt, error: { code: errorCode, message } };
			} finally {
				if (timeoutHandle) clearTimeout(timeoutHandle);
				if (ctx.signal && onParentAbort) {
					ctx.signal.removeEventListener('abort', onParentAbort);
				}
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
			timeoutMs: 35_000,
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
				'Navigate the live desktop UI to a station, optional sub-tab, select a specific video/item by SHA or ID, apply a queue filter, or open an inline drawer (creators, autopilot, signal, concept_architect, insights, metadata, sources, manual_topic, angles, none).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: args.station ? `station-${args.station}` : undefined,
				itemId: args.selectItemId,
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
				drawer: z
					.enum([
						'creators',
						'autopilot',
						'signal',
						'concept_architect',
						'insights',
						'metadata',
						'sources',
						'manual_topic',
						'angles',
						'none'
					])
					.optional()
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
								...(args.station ? { station: args.station } : {}),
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
							payload: {
								...(args.station ? { station: args.station } : {}),
								itemId: args.selectItemId
							}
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
							payload: {
								...(args.station ? { station: args.station } : {}),
								...(args.selectItemId ? { itemId: args.selectItemId } : {}),
								drawer: args.drawer
							}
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
				'Move the non-blocking virtual Agent Spotlight Cursor to highlight a semantic UI target (`data-oaei-target`), specific item (`data-oaei-item-id`), or viewport coordinates `(xPct, yPct)` with a caption for the operator.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			schema: z.object({
				target: z.string().max(120).optional(),
				itemId: z.string().max(200).optional(),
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
					itemId: args.itemId ?? null,
					xPct: args.xPct,
					yPct: args.yPct,
					caption: args.caption,
					ttlMs: args.ttlMs
				});
				return {
					layer1: `Highlighted ${args.target ?? args.itemId ?? `(${cursor.xPct}%, ${cursor.yPct}%)`}: "${args.caption}".`,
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
			timeoutMs: 35_000,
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
			async execute(args, { hub, agentId, agentLabel, transport }) {
				const card = hub.createPrompt({
					kind: 'choice',
					agentId,
					agentLabel,
					transport,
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
			name: 'showrunner_downloads_manage',
			family: 'showrunner',
			description:
				'Manage the local Showrunner download queue: enqueue submissions by contentDid, retry failed transfers, cancel active/queued downloads, or clear completed entries.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'station-inbox', caption: 'Managing Showrunner downloads' }),
			schema: z.object({
				action: z.enum(['enqueue', 'retry', 'cancel', 'clear_finished']),
				id: z.string().trim().min(1).max(160).optional(),
				items: z
					.array(
						z.object({
							contentDid: z.string().trim().min(1).max(240),
							mediaDid: z.string().max(240).optional(),
							title: z.string().max(240).optional(),
							creatorName: z.string().max(200).optional(),
							creatorEmail: z.string().max(200).optional(),
							creatorDid: z.string().max(240).optional(),
							description: z.string().max(4000).optional(),
							keywords: z.array(z.string().max(256)).max(256).optional(),
							genre: z.string().max(120).optional(),
							sourceType: z.enum(['showrunner', 'ocmeco']).optional().default('showrunner'),
							sourceBaseUrl: z.string().max(400).optional(),
							sourceName: z.string().max(160).optional(),
							kind: z.enum(['original', 'branded']).optional().default('original')
						})
					)
					.max(100)
					.optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const manager = getShowrunnerDownloadManager();
				let data: Record<string, unknown>;
				let layer1: string;
				if (args.action === 'enqueue') {
					const rawItems = args.items ?? [];
					if (rawItems.length === 0) {
						throw new Error('Provide at least one submission with a contentDid to enqueue.');
					}
					const enqueueItems: EnqueueDownloadInput[] = rawItems.map((entry) => ({
						contentDid: entry.contentDid,
						mediaDid: entry.mediaDid,
						title: entry.title ?? '',
						creatorName: entry.creatorName,
						creatorEmail: entry.creatorEmail,
						creatorDid: entry.creatorDid,
						description: entry.description,
						keywords: entry.keywords,
						genre: entry.genre,
						sourceType: entry.sourceType,
						sourceBaseUrl: entry.sourceBaseUrl,
						sourceName: entry.sourceName,
						kind: entry.kind
					}));
					const result = manager.enqueue(enqueueItems);
					if (!result.ok) {
						throw new Error(
							result.message ?? result.code ?? 'Connect your Showrunner before starting downloads.'
						);
					}
					data = {
						added: result.added,
						skipped: result.skipped,
						...result.snapshot
					};
					layer1 = `Enqueued ${result.added} download(s) (${result.skipped} skipped).`;
				} else if (args.action === 'retry') {
					const snap = manager.retry(args.id);
					data = snap as unknown as Record<string, unknown>;
					layer1 = `Retried download(s)${args.id ? ` (${args.id})` : ''}: ${snap.summary.activeCount} active, ${snap.summary.queuedCount} queued.`;
				} else if (args.action === 'cancel') {
					const snap = manager.cancel(args.id);
					data = snap as unknown as Record<string, unknown>;
					layer1 = `Cancelled download(s)${args.id ? ` (${args.id})` : ''}.`;
				} else {
					const snap = manager.clearFinished();
					data = snap as unknown as Record<string, unknown>;
					layer1 = `Cleared finished downloads (${snap.jobs.length} job(s) remaining).`;
				}
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'inbox' }
				});
				return { layer1, data };
			}
		}),

		makeAction({
			name: 'showrunner_select',
			family: 'showrunner',
			description:
				'Switch the active primary Showrunner workspace by showrunnerSlug, showrunnerDid, or baseUrl without re-authenticating.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'station-inbox', caption: 'Switching active Showrunner' }),
			schema: z.object({
				showrunnerSlug: z.string().max(120).optional(),
				showrunnerDid: z.string().max(240).optional(),
				baseUrl: z.string().max(400).optional(),
				siteDid: z.string().max(240).optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const session = readStoredDesktopSession();
				if (!session) {
					throw new Error('No Showrunner session connected. Sign in or run showrunner_import_cubi_bridge first.');
				}
				let targetBaseUrl = args.baseUrl?.trim() || '';
				let targetDid = args.showrunnerDid?.trim() || null;
				let targetSlug = args.showrunnerSlug?.trim() || null;
				let targetName: string | null = null;
				let targetSiteDid = args.siteDid?.trim() || null;
				let targetSiteSlug: string | null = null;
				let targetSiteLabel: string | null = null;

				if (!targetBaseUrl && (targetSlug || targetDid)) {
					const dir = await listDesktopShowrunners({ session });
					if (dir.ok) {
						const match = dir.showrunners.find(
							(sr) =>
								(targetDid && sr.did === targetDid) ||
								(targetSlug && sr.slug.toLowerCase() === targetSlug.toLowerCase())
						);
						const readySite = match?.sites.find((s) => s.addressState === 'ready' && s.siteOrigin);
						if (match && readySite?.siteOrigin) {
							targetBaseUrl = readySite.siteOrigin;
							targetDid = match.did;
							targetSlug = match.slug;
							targetName = match.name || readySite.name || match.slug;
							targetSiteDid = readySite.siteDid;
							targetSiteSlug = readySite.siteSlug;
							targetSiteLabel = readySite.domain || readySite.siteSlug;
						}
					}
					if (!targetBaseUrl) {
						const configured = resolveConfiguredSources(session).find(
							(s) =>
								s.type === 'showrunner' &&
								((targetDid &&
									(s.showrunnerDid === targetDid ||
										areWebvhDidsEquivalent(s.showrunnerDid, targetDid))) ||
									(targetSlug && s.slug.toLowerCase() === targetSlug.toLowerCase()))
						);
						if (configured) {
							targetBaseUrl = configured.baseUrl;
							targetDid = configured.showrunnerDid;
							targetSlug = configured.slug;
							targetName = configured.name;
						}
					}
				}
				if (!targetBaseUrl) {
					throw new Error('Provide baseUrl, showrunnerSlug, or showrunnerDid matching an accessible Showrunner.');
				}

				const result = await selectDesktopShowrunner({
					showrunnerBaseUrl: targetBaseUrl,
					showrunnerDid: targetDid,
					showrunnerSlug: targetSlug,
					showrunnerName: targetName,
					siteDid: targetSiteDid,
					siteSlug: targetSiteSlug,
					siteLabel: targetSiteLabel
				});
				if (!result.ok) {
					throw new Error(result.message || result.code || 'Showrunner selection failed.');
				}
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'inbox' }
				});
				return {
					layer1: `Switched active Showrunner to ${result.session.showrunnerName || result.session.showrunnerBaseUrl}.`,
					data: { ok: true, session: result.session }
				};
			}
		}),

		makeAction({
			name: 'showrunner_import_cubi_bridge',
			family: 'showrunner',
			description:
				'Explicitly import an owner-private ~/.config/nexartis-cubi-bridge session into Showrunner Media Studio without auto-enabling sources.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			schema: z.object({
				plane: z.enum(['prod', 'dev']).optional().default('prod'),
				overwrite: z.boolean().optional().default(false)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const availability = detectCubiBridgeAvailability();
				const result = await importCubiBridgeSession({
					plane: args.plane,
					overwrite: args.overwrite
				});
				if (!result.ok) {
					throw new Error(result.message || result.code || 'Cubi Bridge import failed.');
				}
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'inbox' }
				});
				return {
					layer1: `Imported ${args.plane} Cubi Bridge session for ${result.session.email || 'operator'}.`,
					data: { ok: true, session: result.session, availability }
				};
			}
		}),

		makeAction({
			name: 'showrunner_sources_manage',
			family: 'showrunner',
			description:
				'List, auto-discover accessible Showrunners, upsert a Showrunner or OCMECO tag content source, or remove a configured multi-source feed.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({ target: 'station-inbox', caption: 'Managing Showrunner sources' }),
			schema: z.object({
				action: z.enum(['list', 'discover', 'upsert', 'remove']),
				autoEnableAccessible: z.boolean().optional().default(false),
				id: z.string().max(160).optional(),
				type: z.enum(['showrunner', 'ocmeco']).optional().default('showrunner'),
				name: z.string().max(160).optional(),
				baseUrl: z.string().max(400).optional(),
				slug: z.string().max(120).optional(),
				showrunnerDid: z.string().max(240).optional(),
				enabled: z.boolean().optional(),
				autoDownload: z.boolean().optional(),
				tags: z.array(z.string().max(64)).max(32).optional(),
				includeAllOriginUploads: z.boolean().optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				if (args.action === 'list') {
					const session = readStoredDesktopSession();
					const sources = session ? resolveConfiguredSources(session) : [];
					return {
						layer1: `${sources.length} configured source(s)${session ? ` on ${session.showrunnerName}` : ''}.`,
						data: { session: session ? toPublicDesktopSession(session) : null, sources }
					};
				}
				if (args.action === 'discover') {
					const result = await discoverAccessibleShowrunners({
						autoEnableAccessible: args.autoEnableAccessible
					});
					if (!result.ok) {
						throw new Error(result.message || result.code || 'Source discovery failed.');
					}
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'refresh_station',
						payload: { station: 'inbox' }
					});
					return {
						layer1: `Discovered ${result.discovered.length} accessible Showrunner source(s) (${result.session.sources.length} total configured).`,
						data: result as unknown as Record<string, unknown>
					};
				}
				if (args.action === 'upsert') {
					if (!args.baseUrl?.trim()) {
						throw new Error('baseUrl is required to upsert a content source.');
					}
					const result = upsertDesktopContentSource({
						id: args.id,
						type: args.type,
						name: args.name,
						baseUrl: args.baseUrl,
						slug: args.slug,
						showrunnerDid: args.showrunnerDid,
						enabled: args.enabled,
						autoDownload: args.autoDownload,
						tags: args.tags,
						includeAllOriginUploads: args.includeAllOriginUploads
					});
					if (!result.ok) {
						throw new Error(result.message || result.code || 'Failed to save content source.');
					}
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'refresh_station',
						payload: { station: 'inbox' }
					});
					return {
						layer1: `Saved content source "${result.source.name}" (${result.source.type}).`,
						data: result as unknown as Record<string, unknown>
					};
				}
				if (!args.id?.trim()) {
					throw new Error('id is required to remove a content source.');
				}
				const result = removeDesktopContentSource(args.id.trim());
				if (!result.ok) {
					throw new Error(result.message || result.code || 'Failed to remove content source.');
				}
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'inbox' }
				});
				return {
					layer1: `Removed content source ${args.id} (${result.session.sources.length} remaining).`,
					data: result as unknown as Record<string, unknown>
				};
			}
		}),

		makeAction({
			name: 'showrunner_autopilot_control',
			family: 'showrunner',
			description: 'Trigger an immediate Showrunner Auto-Pilot poll, pause/resume, or update Auto-Pilot settings.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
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
						autoBrand: z.boolean().optional(),
						autoUploadBranded: z.boolean().optional(),
						autoDeletePublishedWheels: z.boolean().optional(),
						localBrandedCacheLimitGb: z.number().min(1).max(2000).optional(),
						defaultPreset: z.enum(['collection-standard', 'music-video']).optional()
					})
					.optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const pilot = getShowrunnerAutopilot();
				const drivingMode = hub.getDrivingState().drivingMode;
				if (args.action === 'update' && drivingMode === 'codrive' && args.config) {
					const restrictedFields = [
						'autoBrand',
						'autoUploadBranded',
						'autoDeletePublishedWheels',
						'localBrandedCacheLimitGb'
					] as const;
					const touched = restrictedFields.filter((field) => args.config?.[field] !== undefined);
					if (touched.length > 0) {
						throw new ClassifiedError({
							disposition: 'permanent',
							code: 'operator_confirmation_required',
							message: `Use operator-confirmed Settings or Autopilot mode to change unattended re-branding, remote upload, or disk deletion policies (${touched.join(', ')}).`
						});
					}
				}
				const snap =
					args.action === 'poll_now'
						? await pilot.pollNow(
								'manual',
								drivingMode === 'codrive' ? { safeCodriveOnly: true } : undefined
							)
						: args.action === 'pause'
							? pilot.updateConfig({ enabled: false })
							: args.action === 'resume'
								? pilot.updateConfig({ enabled: true })
								: pilot.updateConfig(args.config ?? {});
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'inbox' }
				});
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
				const excluded = list.excluded ?? { audioOnly: 0, previewOnly: 0 };
				const excludedParts: string[] = [];
				if (excluded.previewOnly > 0) excludedParts.push(`${excluded.previewOnly} preview-only`);
				if (excluded.audioOnly > 0) excludedParts.push(`${excluded.audioOnly} audio-only`);
				const excludedNote = excludedParts.length ? `; excluded ${excludedParts.join(', ')}` : '';
				return {
					layer1: `Loaded ${items.length} video(s) (summary: ${list.summary.approved}/${list.summary.total} approved${excludedNote}).`,
					data: {
						summary: list.summary,
						excluded,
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
				'Save a standardized title, artist, social handle (`X: @...`, `YT: @...`, `IG: @...`, `TikTok: @...`, `Suno: @...`, `Udio: @...`), template, premiere flag, and review decision for a video, automatically updating the creator attribution registry and refreshing the UI.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'branding-editor',
				itemId: args.sourceSha256,
				caption: 'Updating clip label'
			}),
			schema: z.object({
				sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
				title: z.string().trim().min(1).max(200).optional(),
				artist: z.string().trim().min(1).max(200).optional(),
				handle: z.string().max(160).optional(),
				template: z.enum(['collection-standard', 'short-episodic', 'music-video', 'bumper']).optional(),
				isPremiere: z.boolean().optional(),
				contentTags: z.array(z.enum(BRANDING_CONTENT_TAGS)).optional(),
				dismissedFlags: z.array(z.enum(BRANDING_CONTEXT_FLAGS)).optional(),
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

				const nextTitle = args.title ?? current.label.title;
				const nextArtist = args.artist ?? current.label.artist;
				const nextTemplate = args.template ?? current.label.template ?? 'collection-standard';
				const nextTags = args.contentTags ?? current.contentTags;
				const renderKeyChanged =
					nextTitle.trim() !== current.label.title.trim() ||
					nextArtist.trim() !== current.label.artist.trim() ||
					normalizedHandle !== current.label.handle ||
					platform !== (current.label.platform || 'X') ||
					nextTemplate !== (current.label.template ?? 'collection-standard') ||
					JSON.stringify([...nextTags].sort()) !== JSON.stringify([...current.contentTags].sort());

				const effectiveDecision =
					renderKeyChanged && (args.decision === undefined || args.decision === 'approved') && current.decision === 'approved'
						? 'pending'
						: (args.decision ?? current.decision);
				const saved = saveBrandingReview(runtimeEnv, {
					sourceSha256: current.sourceSha256,
					sourcePath: current.filePath,
					title: nextTitle,
					artist: nextArtist,
					handle: normalizedHandle,
					platform,
					template: nextTemplate,
					...(args.isPremiere !== undefined ? { isPremiere: args.isPremiere } : {}),
					...(args.contentTags !== undefined ? { contentTags: args.contentTags } : {}),
					...(args.dismissedFlags !== undefined ? { dismissedFlags: args.dismissedFlags } : {}),
					...(effectiveDecision === 'approved' && !renderKeyChanged && current.renderId
						? { reviewedRender: current.renderId }
						: {}),
					decision: effectiveDecision,
					note: args.note ?? current.note,
					reviewerName: agentLabel,
					expectedUpdatedAt: current.updatedAt
				});

				if (saved.decision === 'approved' && saved.approvedRender) {
					getShowrunnerAutopilot().scheduleBrandedUploadSync();
				}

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
			drivesUi: true,
			timeoutMs: 300_000,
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
			drivesUi: true,
			timeoutMs: 120_000,
			spotlightTarget: () => ({ target: 'signal-pill', caption: 'Validating labels against SIGNAL' }),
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
			drivesUi: true,
			spotlightTarget: () => ({ target: 'branding-rebrand-btn', caption: 'Starting FFmpeg re-brand' }),
			approvalPrompt: (args) => ({
				title: 'Start FFmpeg Re-Brand Batch',
				question: args.sourceShas?.length
					? `Re-brand ${args.sourceShas.length} video(s)${args.includeNeedsCorrection ? ' (including needs-correction)' : ''} with collection-standard lower-thirds?`
					: 'Re-brand all approved videos with collection-standard lower-thirds?'
			}),
			schema: z
				.object({
					sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).min(1).optional(),
					includeNeedsCorrection: z.boolean().default(false)
				})
				.strict()
				.refine((v) => !v.includeNeedsCorrection || v.sourceShas !== undefined, {
					message: 'includeNeedsCorrection requires an explicit sourceShas list.'
				}),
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
			drivesUi: true,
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

		makeAction({
			name: 'branding_creators_research_and_sync',
			family: 'branding',
			description:
				'Research a creator’s verified social attribution handles via SIGNAL + Exa (`research`) or run a full multi-source attribution sync across SIGNAL dossiers, Showrunner submissions, and local intake videos (`sync_all`).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
			spotlightTarget: (args) => ({
				target: 'handles-pill',
				caption:
					args.action === 'research' && args.artist
						? `Researching handle for ${args.artist}`
						: 'Syncing all creator attributions'
			}),
			schema: z.object({
				action: z.enum(['research', 'sync_all']),
				artist: z.string().trim().min(1).max(160).optional(),
				featuredWork: z.string().max(200).optional(),
				cascade: z.boolean().optional().default(true)
			}),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				if (args.action === 'research') {
					if (!args.artist?.trim()) {
						throw new Error('artist is required when action is "research".');
					}
					const res = await researchCreatorHandle(args.artist, args.featuredWork ?? '');
					let cascadedShas: string[] = [];
					if (args.cascade && res.candidates.length > 0) {
						const top = res.candidates[0];
						const cascaded = cascadeHandleToCreatorVideos(
							runtimeEnv,
							args.artist,
							top.handle,
							top.platform,
							false
						);
						cascadedShas = cascaded.updatedShas;
					}
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'refresh_station',
						payload: { station: 'branding' }
					});
					return {
						layer1:
							res.candidates.length > 0
								? `Found ${res.candidates.length} handle candidate(s) for ${res.artist} (top: ${res.candidates[0].handle}); cascaded to ${cascadedShas.length} video(s).`
								: `Researched ${res.artist} (${res.sources.length} source(s)), no social handle extracted.`,
						data: { ...res, cascadedShas }
					};
				}
				const synced = await syncAllCreatorAttributions(runtimeEnv);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});
				return {
					layer1: `Synced creator attributions (${synced.syncedFromSignal.length} SIGNAL, ${synced.syncedFromSubmissions.length} submissions) and updated ${synced.updatedVideosCount} video(s).`,
					data: synced as unknown as Record<string, unknown>
				};
			}
		}),

		makeAction({
			name: 'branding_library_sync_status',
			family: 'branding',
			description:
				'Inspect sync status between local approved branded videos and the connected Showrunner Branded Library, plus active/last upload job progress.',
			authorityTier: 'read',
			schema: z.object({
				live: z.boolean().optional().default(true)
			}),
			async execute(args, { runtimeEnv }) {
				const manager = getShowrunnerBrandedUploadManager();
				if (!args.live) {
					const activeJob = manager.getActiveJob();
					const lastJob = manager.getLastJob();
					return {
						layer1: activeJob
							? `Branded upload job ${activeJob.id} is ${activeJob.status} (${activeJob.counts.uploaded}/${activeJob.counts.total}).`
							: lastJob
								? `No active upload; last job ${lastJob.id} finished (${lastJob.status}).`
								: 'No active or recent branded upload jobs.',
						data: { activeJob, lastJob }
					};
				}
				const summary = await manager.inspectSyncSummary(runtimeEnv);
				return {
					layer1: `Branded library sync: ${summary.syncedCount}/${summary.totalApprovedBranded} synced, ${summary.pendingUploadCount} pending upload.`,
					data: {
						summary,
						activeJob: manager.getActiveJob(),
						lastJob: manager.getLastJob()
					}
				};
			}
		}),

		makeAction({
			name: 'branding_upload_to_showrunner',
			family: 'branding',
			description:
				'Start uploading approved branded videos to the connected Showrunner Branded Library, or cancel an in-flight upload job (operator confirmed).',
			authorityTier: 'operator_confirm',
			drivesUi: true,
			spotlightTarget: () => ({
				target: 'station-branding',
				caption: 'Uploading branded library to Showrunner'
			}),
			approvalPrompt: (args) => ({
				title:
					args.action === 'cancel'
						? 'Cancel Branded Library Upload'
						: 'Upload Branded Videos to Showrunner',
				question:
					args.action === 'cancel'
						? 'Cancel the active Showrunner branded library upload job?'
						: args.sourceShas?.length
							? `Upload ${args.sourceShas.length} branded video(s) to the connected Showrunner library?`
							: 'Upload all approved branded videos to the connected Showrunner library?'
			}),
			schema: z
				.object({
					action: z.enum(['start', 'cancel']).default('start'),
					sourceShas: z.array(z.string().regex(/^[a-f0-9]{64}$/u)).max(500).optional(),
					autoApprove: z.boolean().optional().default(true),
					compId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
					trigger: z.enum(['manual', 'broadcast-delivery']).optional().default('manual')
				})
				.strict(),
			async execute(args, { runtimeEnv, hub, agentId, agentLabel }) {
				const manager = getShowrunnerBrandedUploadManager();
				if (args.action === 'cancel') {
					const cancelled = manager.cancel();
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'refresh_station',
						payload: { station: 'branding' }
					});
					return {
						layer1: cancelled
							? 'Cancelled active Showrunner branded library upload job.'
							: 'No active branded library upload job to cancel.',
						data: { cancelled }
					};
				}
				const job = await manager.startUpload({
					runtime: runtimeEnv,
					sourceShas: args.sourceShas,
					autoApprove: args.autoApprove,
					compId: args.compId ?? null,
					trigger: args.trigger
				});
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});
				return {
					layer1: `Started Showrunner branded upload job ${job.id} (${job.counts.total} video(s)).`,
					data: { job }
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
				const embedder = createDesktopSignalEmbedder();
				const [hits, hybridHits] = await Promise.all([
					searchSignalCorpus(rt.db, { query: args.query, limit: args.limit }),
					hybridSearchChunks(rt.db, args.query, { limit: args.limit, embedder })
				]);
				return {
					layer1: `SIGNAL hybrid search for "${args.query}" returned ${hits.length} dossier hit(s) and ${hybridHits.length} neural vector chunk(s).`,
					data: { hits, hybridHits }
				};
			}
		}),

		makeAction({
			name: 'studio_sync_knowledge_graph',
			family: 'signal',
			description:
				'Build or refresh the unified Catalog + SIGNAL Multimodal Knowledge Graph: computes local ONNX multilingual text embeddings (384-dim), CLIP visual keyframe embeddings (512-dim), sonic/pacing DSP vectors (16-dim), top-K similarity edges, upgrades SIGNAL chunks to neural vectors, and projects catalog works/creators/tools/shows into SIGNAL ontology.',
			authorityTier: 'codrive_safe',
			timeoutMs: 900_000,
			schema: z.object({
				includeTextEmbeddings: z.boolean().optional().default(true),
				includeVisualEmbeddings: z.boolean().optional().default(true),
				includeSonicVectors: z.boolean().optional().default(true),
				recomputeSimilarityEdges: z.boolean().optional().default(true),
				projectToSignalOntology: z.boolean().optional().default(true),
				upgradeSignalChunks: z.boolean().optional().default(true),
				topKPerModality: z.number().int().min(2).max(15).optional().default(8),
				maxItems: z.number().int().min(1).max(2000).optional()
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine<Record<string, any>>(ctx, 'knowledge-graph/sync', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				return {
					layer1: `Unified Knowledge Graph synced (${data.textEmbedded ?? 0} text + ${data.visualEmbedded ?? 0} CLIP visual + ${data.sonicEmbedded ?? 0} sonic embedded, ${data.similarityEdgesWritten ?? 0} similarity edges, ${data.signalEntitiesProjected ?? 0} SIGNAL entities, ${data.signalRelationshipsLinked ?? 0} edges).`,
					data
				};
			}
		}),

		makeAction({
			name: 'signal_discover_research_gaps',
			family: 'signal',
			description:
				'Cross-reference Showrunner Media Studio Catalog Intelligence against SIGNAL Research to discover prolific or high-value creators missing SIGNAL dossiers, ranked by priority, and optionally queue the top N into SIGNAL research_topics.',
			authorityTier: 'codrive_safe',
			schema: z.object({
				onlyShowrunnerCloud: z.boolean().optional().default(true),
				minVideos: z.number().int().min(1).max(20).optional().default(1),
				limit: z.number().int().min(1).max(100).optional().default(25),
				queueTopN: z.number().int().min(0).max(25).optional().default(0)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine<Record<string, any>>(ctx, 'knowledge-graph/signal-gaps', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				return {
					layer1: `SIGNAL gap scan evaluated ${data.totalCreatorsEvaluated ?? 0} creator(s): ${data.unresearchedCount ?? 0} unresearched, ${data.researchedCount ?? 0} researched${data.queuedNowCount ? `, queued ${data.queuedNowCount} new SIGNAL topic(s)` : ''}.`,
					data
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
			timeoutMs: 300_000,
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
			timeoutMs: 300_000,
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
			approvalPrompt: (args) => ({
				title: `${args.decision === 'approve' ? 'Approve' : args.decision === 'reject' ? 'Reject' : 'Reverse'} Entity Merge`,
				question: `${args.decision.toUpperCase()} ontology merge proposal ${args.proposalId} in SIGNAL?`
			}),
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
			name: 'signal_sync_show_issue',
			family: 'signal',
			description:
				'Sync a Show Compiler compilation lineup into a linked SIGNAL Magazine issue, creating creator research topics & spread tasks and optionally running batch SIGNAL Research Monster runs.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
			spotlightTarget: (args) => ({
				target: 'signal-show-selector',
				itemId: args.compId,
				caption: `Syncing ${args.compId} to SIGNAL issue`
			}),
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u),
				broadcastDate: z.string().max(64).optional(),
				autoResearch: z.boolean().optional().default(true),
				depth: z.enum(['standard', 'deep', 'exhaustive']).optional().default('deep'),
				maxResearch: z.number().int().min(0).max(30).optional().default(6)
			}),
			async execute(args, ctx) {
				const [state, catalog, rt, providerEnv] = await Promise.all([
					callCompilerEngine<{ comps?: Array<Record<string, any>> }>(ctx, 'state'),
					callCompilerEngine<{ items?: Array<Record<string, any>> }>(ctx, 'catalog'),
					getEmbeddedSignalRuntime(),
					resolveSignalProviderEnv()
				]);
				const comp = (state.comps ?? []).find((c) => c.id === args.compId);
				if (!comp) throw new Error(`Compilation ${args.compId} not found in Show Compiler state.`);

				const catalogById = new Map<string, Record<string, any>>(
					(catalog.items ?? []).map((item) => [String(item.id), item])
				);
				const clipCues: Array<{ id: string; kind: string; role?: string }> =
					Array.isArray(comp.items) && comp.items.length > 0
						? comp.items.filter((i: any) => i.kind === 'clip')
						: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));

				const tracks: ShowLineupTrack[] = clipCues.map((cue, index) => {
					const cat = catalogById.get(cue.id);
					return {
						title: String(cat?.title ?? cat?.name ?? cue.id),
						artist: String(cat?.artist ?? cat?.creatorName ?? '').trim() || 'Independent Creator',
						handle: typeof cat?.handle === 'string' ? cat.handle : typeof cat?.brandingLabel === 'string' ? cat.brandingLabel : undefined,
						contentDid: typeof cat?.contentDid === 'string' ? cat.contentDid : undefined,
						sourceSha256:
							typeof cat?.originalSha256 === 'string'
								? cat.originalSha256
								: typeof cat?.sourceSha256 === 'string'
									? cat.sourceSha256
									: typeof cat?.sha256 === 'string'
										? cat.sha256
										: undefined,
						durationSeconds: typeof cat?.durationSeconds === 'number' ? cat.durationSeconds : undefined,
						genre: typeof cat?.genre === 'string' ? cat.genre : undefined,
						isPremiere: Boolean(cat?.isPremiere || cue.role === 'premiere' || cat?.neverAired),
						position: index
					};
				});

				const session = readStoredDesktopSession();
				const showTitle = String(comp.title || comp.name || args.compId);
				const synced = await syncShowToIssue(rt.db, {
					compId: args.compId,
					showTitle,
					broadcastDate: args.broadcastDate,
					showrunnerName: session?.showrunnerName || 'Showrunner',
					showrunnerBaseUrl: session?.showrunnerBaseUrl || undefined,
					tracks,
					actor: ctx.agentId
				});

				let researchedCount = 0;
				let remainingUnresearched = 0;
				if (args.autoResearch && args.maxResearch > 0) {
					const openTopics = (await listTopics(rt.db, { status: 'open', limit: 40 })).filter(
						(t) => !t.sourceDocSlug
					);
					const batch = openTopics.slice(0, args.maxResearch);
					remainingUnresearched = Math.max(0, openTopics.length - batch.length);
					for (const topic of batch) {
						if (ctx.signal.aborted) break;
						try {
							await runTopicResearch(rt.db, topic.id, {
								workspaceRoot: rt.workspaceRoot,
								providerEnv,
								exaApiKey: providerEnv.exaApiKey ?? resolveExaApiKey(),
								depth: args.depth,
								compId: args.compId,
								showTitle,
								showrunnerName: session?.showrunnerName || undefined,
								actor: ctx.agentId
							});
							researchedCount += 1;
						} catch {
							// Individual topic failure never blocks the show sync
						}
					}
				}
				clearResearchValidationCache();
				const freshWorkspace =
					(await getIssueWorkspace(rt.db, synced.workspace.issue.issueNumber)) ?? synced.workspace;
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return {
					layer1: `Synced ${args.compId} ("${showTitle}") to SIGNAL Issue #${freshWorkspace.issue.issueNumber}: ${synced.topicsCreated} topic(s) created, ${synced.tasksCreated} spread(s) created, ${researchedCount} researched.`,
					data: {
						issueNumber: freshWorkspace.issue.issueNumber,
						topicsCreated: synced.topicsCreated,
						tasksCreated: synced.tasksCreated,
						researchedCount,
						remainingUnresearched,
						workspace: freshWorkspace
					}
				};
			}
		}),

		makeAction({
			name: 'signal_issue_workspace',
			family: 'signal',
			description:
				'Inspect SIGNAL Magazine issues list, a full issue workspace (spreads, tasks, drafts, linked show), or a specific article detail.',
			authorityTier: 'read',
			schema: z.object({
				issueNumber: z.number().int().min(1).optional(),
				articleId: z.string().trim().min(1).max(80).optional()
			}),
			async execute(args) {
				const rt = await getEmbeddedSignalRuntime();
				if (args.articleId) {
					const article = await getArticleDetail(rt.db, args.articleId);
					if (!article) throw new Error(`SIGNAL article ${args.articleId} not found.`);
					return {
						layer1: `Loaded SIGNAL article "${article.title}" (${article.status}, rev ${article.revision}, ${article.wordCount} words).`,
						data: { article }
					};
				}
				if (args.issueNumber !== undefined) {
					const workspace = await getIssueWorkspace(rt.db, args.issueNumber);
					if (!workspace) throw new Error(`SIGNAL issue #${args.issueNumber} not found.`);
					return {
						layer1: `SIGNAL Issue #${workspace.issue.issueNumber} ("${workspace.issue.title}"): ${workspace.tasks.length} spread task(s), status=${workspace.issue.status}.`,
						data: { workspace }
					};
				}
				const issues = await listIssues(rt.db);
				return {
					layer1: `Loaded ${issues.length} SIGNAL Magazine issue(s).`,
					data: { issues }
				};
			}
		}),

		makeAction({
			name: 'signal_generate_draft',
			family: 'signal',
			description: 'Generate 3 editorial article draft variants (creator-first, work-first, digest) for a SIGNAL Magazine task.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
			spotlightTarget: () => ({ target: 'signal-draft-angles-tray', caption: 'Generating 3 editorial angles' }),
			schema: z.object({
				taskId: z.string().trim().min(1).max(80)
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				const drafts = await generateDraftsForTask(rt.db, args.taskId);
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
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
			name: 'signal_article_edit_and_gate',
			family: 'signal',
			description:
				'Save an editorial revision (`save`), run Voice & Citation quality gates (`quality`), submit for review (`submit`), or reopen an article (`reopen`) in SIGNAL Magazine.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'signal-editorial-canvas',
				itemId: args.articleId,
				caption: `SIGNAL editorial: ${args.action}`
			}),
			schema: z.object({
				articleId: z.string().trim().min(1).max(80),
				action: z.enum(['save', 'quality', 'submit', 'reopen']),
				title: z.string().trim().min(1).max(240).optional(),
				dek: z.string().max(600).optional(),
				body: z.string().max(40_000).optional(),
				note: z.string().max(500).optional()
			}),
			async execute(args, { agentId, hub, agentLabel }) {
				const rt = await getEmbeddedSignalRuntime();
				let data: Record<string, unknown>;
				let layer1: string;
				if (args.action === 'save') {
					const article = await saveArticleRevision(rt.db, args.articleId, {
						...(args.title !== undefined ? { title: args.title } : {}),
						...(args.dek !== undefined ? { dek: args.dek } : {}),
						...(args.body !== undefined ? { body: args.body } : {}),
						...(args.note !== undefined ? { note: args.note } : {}),
						actor: agentId
					});
					data = { article };
					layer1 = `Saved revision ${article.revision} of "${article.title}".`;
				} else if (args.action === 'quality') {
					const quality = await reviewArticleQuality(rt.db, args.articleId, agentId);
					data = { quality };
					layer1 = `Quality gate for ${args.articleId}: voice=${quality.voiceScore}, citation=${quality.citationScore}, ${quality.findings.length} finding(s).`;
				} else if (args.action === 'submit') {
					const article = await submitArticleForReview(rt.db, args.articleId, agentId);
					data = { article };
					layer1 = `Submitted "${article.title}" for editorial review.`;
				} else {
					const article = await reopenArticle(rt.db, args.articleId, agentId);
					data = { article };
					layer1 = `Reopened "${article.title}" for editing.`;
				}
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'signal' }
				});
				return { layer1, data };
			}
		}),

		makeAction({
			name: 'signal_article_rewrite',
			family: 'signal',
			description: 'Rewrite a passage in crisp SIGNAL editorial voice (tighten, remove_hype, ground_citation, punch_dek).',
			authorityTier: 'codrive_safe',
			timeoutMs: 120_000,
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
			spotlightTarget: (args) => ({
				target: 'signal-article-approve-btn',
				itemId: args.articleId,
				caption: 'Approving SIGNAL spread'
			}),
			approvalPrompt: (args) => ({
				title: 'Approve SIGNAL Article',
				question: `Run Voice & Citation gates and approve article ${args.articleId} for publication?`
			}),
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
			approvalPrompt: (args) => ({
				title: `Publish SIGNAL Issue #${args.issueNumber}`,
				question: `Publish approved SIGNAL Magazine Issue #${args.issueNumber} to interactive Flipper HTML, Markdown, and OCME manifest?`
			}),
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
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional()
			}),
			async execute(args, ctx) {
				const [state, plan] = await Promise.all([
					callCompilerEngine(ctx, 'state'),
					callCompilerEngine(ctx, 'plan')
				]);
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
				'Read Showrunner playlists, channel lineups and seasonal matches. Individual airings must be checked in Showrunner. A playlist appearance alone cannot establish play history.',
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
				const qs = new URLSearchParams();
				if (args.refresh) qs.set('refresh', '1');
				if (args.season) qs.set('season', args.season);
				qs.set('restedMinDays', String(args.restedMinDays));
				qs.set('limit', String(args.limit));
				const data = await callCompilerEngine(ctx, `broadcast-history?${qs.toString()}`);
				const totals = data.totals ?? {};
				return {
					layer1: data.source === 'offline'
						? 'Playlist inventory unavailable. Airing history unknown.'
						: `Playlist inventory (${data.source}) · ${totals.episodes ?? 0} shows. Check individual airings in Showrunner.`,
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
				onlyAvailableOnDisk: z.boolean().optional(),
				excludePremieres: z.boolean().optional(),
				excludeTags: z.array(z.string().max(60)).optional(),
				sortBy: z.enum(['title', 'most_played', 'least_played', 'bpm', 'energy', 'duration']).optional().default('title'),
				limit: z.number().int().min(1).max(150).optional().default(30)
			}),
			async execute(args, ctx) {
				const catalog = await callCompilerEngine<{ items?: Array<Record<string, any>> }>(
					ctx,
					'catalog'
				);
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
				if (args.neverAired === false) items = items.filter((it) => (it.airingCount ?? 0) > 0);
				if (args.minAirings !== undefined) items = items.filter((it) => it.airingCount != null && it.airingCount >= args.minAirings!);
				if (args.favoritesOnly) items = items.filter((it) => it.isFavorite === true);
				if (args.onlyAvailableOnDisk) {
					items = items.filter((it) => typeof it.path === 'string' && it.path.length > 0 && existsSync(it.path));
				}
				if (args.excludePremieres === true) {
					items = items.filter((it) => it.isPremiere !== true && !(it.tags ?? []).includes('premiere'));
				}
				if (args.excludeTags && args.excludeTags.length > 0) {
					const excluded = new Set(args.excludeTags.map((t) => t.trim().toLowerCase()).filter(Boolean));
					items = items.filter((it) => {
						const itemTags = [...(it.tags ?? []), ...(it.contentTags ?? [])].map((t: unknown) =>
							String(t).toLowerCase()
						);
						return !itemTags.some((t) => excluded.has(t));
					});
				}

				items.sort((a, b) => {
					if (args.sortBy === 'most_played' || args.sortBy === 'least_played') {
						if (a.airingCount == null || b.airingCount == null) {
							return Number(a.airingCount == null) - Number(b.airingCount == null);
						}
						return (a.airingCount - b.airingCount) * (args.sortBy === 'most_played' ? -1 : 1);
					}
					if (args.sortBy === 'bpm') return (b.bpm ?? 0) - (a.bpm ?? 0);
					if (args.sortBy === 'energy') return (b.energy ?? 0) - (a.energy ?? 0);
					if (args.sortBy === 'duration') return (a.durationSeconds ?? 0) - (b.durationSeconds ?? 0);
					return String(a.title ?? a.name ?? '').localeCompare(String(b.title ?? b.name ?? ''));
				});

				const matches = items.slice(0, args.limit).map((it) => ({
					id: it.id,
					title: it.title ?? it.name,
					creatorName: it.creatorName ?? it.artist,
					kind: it.kind,
					durationSeconds: it.durationSeconds,
					availableOnDisk: typeof it.path === 'string' && it.path.length > 0 && existsSync(it.path),
					genre: it.genre,
					bpm: it.bpm ?? null,
					energyBand: it.energyBand ?? null,
					endingCadence: it.endingCadence ?? null,
					recommendedExitTemplate: it.recommendedExitTemplate ?? null,
					visualTone: it.visualTone ?? null,
					visualPacing: it.visualPacing ?? null,
					dominantPalette: it.dominantPalette ?? null,
					airingCount: it.airingCount ?? null,
					neverAired: it.neverAired ?? null,
					isFavorite: it.isFavorite ?? false,
					seasonalTags: it.seasonalTags ?? [],
					moods: it.moods ?? [],
					themes: it.themes ?? []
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
			timeoutMs: 300_000,
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				ids: z.array(z.string().min(1)).max(40).optional(),
				limit: z.number().int().min(1).max(40).optional().default(16),
				force: z.boolean().optional().default(false)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(ctx, 'analyze-intelligence', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				const unavailableNote =
					typeof data.skippedUnavailableCount === 'number' && data.skippedUnavailableCount > 0
						? `, ${data.skippedUnavailableCount} offline/unmounted skipped`
						: '';
				return {
					layer1: `Analyzed ${data.analyzedCount ?? 0} video(s) (${data.skippedCachedCount ?? 0} already cached${unavailableNote}, ${data.remainingUncachedCount ?? 0} remaining, ${data.failedCount ?? 0} failed) for loudness, BPM, energy, visual cinematography, and ending cadence.`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_catalog_coverage',
			family: 'compiler',
			description:
				'Measure deep catalog coverage and intelligence readiness across all local, offline/unmounted, remote Showrunner, OCME, SIGNAL, and enriched metadata sources so Co-Drive agents can plan and track full-catalog analysis.',
			authorityTier: 'read',
			schema: z.object({}).strict(),
			async execute(_args, ctx) {
				const [catalog, contextual, enriched] = await Promise.all([
					callCompilerEngine<{ items?: Array<Record<string, any>> }>(ctx, 'catalog'),
					callCompilerEngine<Record<string, any>>(ctx, 'contextual-catalog?cachedOnly=1').catch(() => null),
					callCompilerEngine<Record<string, any>>(ctx, 'enriched-metadata').catch(() => null)
				]);
				const items = Array.isArray(catalog.items) ? catalog.items : [];
				let onDiskClips = 0;
				let onDiskBumpers = 0;
				let offlineClips = 0;
				let offlineBumpers = 0;
				let audioDspAnalyzed = 0;
				let visualV2Analyzed = 0;
				let pendingOnDiskClips = 0;
				let pendingOnDiskBumpers = 0;
				const byEnergyBand: Record<string, number> = {};
				const byVisualTone: Record<string, number> = {};
				const byMood: Record<string, number> = {};
				const byDominantPalette: Record<string, number> = {};

				for (const item of items) {
					const isBumper = item.kind === 'bumper';
					const onDisk = typeof item.path === 'string' && item.path.length > 0 && existsSync(item.path);
					if (onDisk) {
						if (isBumper) onDiskBumpers += 1;
						else onDiskClips += 1;
					} else {
						if (isBumper) offlineBumpers += 1;
						else offlineClips += 1;
					}
					const hasAudio = Boolean(item.intelligenceAnalyzedAt);
					const hasVisualV2 = Number(item.visualAnalysisVersion ?? 0) >= 2;
					if (hasAudio) audioDspAnalyzed += 1;
					if (hasVisualV2) visualV2Analyzed += 1;
					if (onDisk && !hasVisualV2) {
						if (isBumper) pendingOnDiskBumpers += 1;
						else pendingOnDiskClips += 1;
					}
					if (typeof item.energyBand === 'string' && item.energyBand) {
						byEnergyBand[item.energyBand] = (byEnergyBand[item.energyBand] ?? 0) + 1;
					}
					if (typeof item.visualTone === 'string' && item.visualTone) {
						byVisualTone[item.visualTone] = (byVisualTone[item.visualTone] ?? 0) + 1;
					}
					if (typeof item.dominantPalette === 'string' && item.dominantPalette) {
						byDominantPalette[item.dominantPalette] = (byDominantPalette[item.dominantPalette] ?? 0) + 1;
					}
					for (const mood of Array.isArray(item.moods) ? item.moods : []) {
						if (typeof mood === 'string' && mood) {
							byMood[mood] = (byMood[mood] ?? 0) + 1;
						}
					}
				}

				const summary = {
					localCatalogTotal: items.length,
					onDiskClips,
					onDiskBumpers,
					offlineClips,
					offlineBumpers,
					audioDspAnalyzed,
					visualV2Analyzed,
					pendingOnDiskClips,
					pendingOnDiskBumpers,
					enrichedLibraryEntries: Number(enriched?.totalEntries ?? enriched?.library?.totalEntries ?? 0),
					contextualTotals: contextual?.totals ?? null,
					contextualSources: Array.isArray(contextual?.sources) ? contextual.sources : [],
					facets: {
						byEnergyBand,
						byVisualTone,
						byDominantPalette,
						byMood
					}
				};
				return {
					layer1: `Catalog coverage: ${onDiskClips} on-disk clips (${pendingOnDiskClips} pending v2 visual), ${onDiskBumpers} on-disk bumpers, ${offlineClips + offlineBumpers} offline, ${visualV2Analyzed} v2-analyzed, ${summary.contextualTotals?.total ?? items.length} unified multi-source items.`,
					data: summary
				};
			}
		}),

		makeAction({
			name: 'compiler_deep_analyze_catalog',
			family: 'compiler',
			description:
				'Run the highest-quality Stream-Analyze-Evict deep catalog analysis pipeline (FFmpeg Audio DSP + Visual Cinematography v2 + 3x3 keyframe contact sheet + local Whisper small multilingual lyric/speech transcription + Director Dossier) persisted in the local SQLite catalog-intelligence.db knowledge store.',
			authorityTier: 'codrive_safe',
			timeoutMs: 3_600_000,
			schema: z.object({
				scope: z.enum(['showrunner_cloud', 'on_disk', 'all']).optional().default('showrunner_cloud'),
				sortOrder: z
					.enum(['chronological_asc', 'newest_first', 'shortest_first'])
					.optional()
					.describe('chronological_asc prioritizes musicvideoshow.ai oldest-to-newest historical catalog'),
				sourceFilter: z.string().max(120).optional().describe('Optional source substring filter, e.g. musicvideoshow.ai'),
				limit: z.number().int().min(1).max(300).optional().default(20),
				concurrency: z.number().int().min(1).max(4).optional().default(2),
				includeWhisper: z.boolean().optional().default(true),
				includeContactSheet: z.boolean().optional().default(true),
				syncSources: z.boolean().optional().default(false),
				force: z.boolean().optional().default(false),
				itemKeys: z.array(z.string().min(1).max(512)).max(100).optional(),
				excludeKeys: z.array(z.string().min(1).max(512)).max(300).optional()
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine<Record<string, any>>(ctx, 'deep-analyze-catalog', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				return {
					layer1: `Deep analyzed ${data.succeededCount ?? 0}/${data.processedCount ?? 0} ${args.scope} video(s) (${data.remainingCount ?? 0} remaining, ${data.failedCount ?? 0} failed${data.whisperModel ? `, Whisper=${data.whisperModel}` : ''}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_semantic_search',
			family: 'compiler',
			description:
				'Search the local SQLite FTS5 catalog-intelligence.db knowledge store across titles, descriptions, Whisper speech/lyric transcripts, SIGNAL dossiers, visual motifs, art styles, energy bands, ideal show slots, explicit advisories, language, and BPM.',
			authorityTier: 'read',
			schema: z.object({
				query: z.string().max(240).optional(),
				kind: z.enum(['clip', 'bumper']).optional(),
				sourceType: z.string().max(60).optional(),
				energyBand: z.enum(['chill', 'mid', 'upbeat', 'high']).optional(),
				visualTone: z.enum(['noir_dark', 'moody_twilight', 'balanced_cinema', 'vivid_bright']).optional(),
				visualPacing: z.enum(['contemplative', 'measured', 'kinetic', 'frenetic']).optional(),
				dominantPalette: z.string().max(60).optional(),
				mood: z.string().max(60).optional(),
				theme: z.string().max(60).optional(),
				season: z.string().max(60).optional(),
				idealShowSlot: z
					.enum([
						'cold_opener',
						'energy_spike',
						'midshow_breather',
						'story_centerpiece',
						'late_night_closer',
						'holiday_special',
						'premiere_showcase',
						'station_ident'
					])
					.optional(),
				explicitFlag: z.enum(['clean', 'mild', 'viewer_discretion']).optional(),
				language: z.string().max(16).optional(),
				neverAired: z.boolean().optional(),
				onlyWithTranscript: z.boolean().optional(),
				onlyWithVisualV2: z.boolean().optional(),
				onlyWithContactSheet: z.boolean().optional(),
				onlyShowrunnerCloud: z.boolean().optional(),
				bpmMin: z.number().min(40).max(240).optional(),
				bpmMax: z.number().min(40).max(240).optional(),
				durationMin: z.number().min(0).max(7200).optional(),
				durationMax: z.number().min(1).max(7200).optional(),
				limit: z.number().int().min(1).max(150).optional().default(30)
			}),
			async execute(args, ctx) {
				const qs = new URLSearchParams();
				if (args.query) qs.set('q', args.query);
				if (args.kind) qs.set('kind', args.kind);
				if (args.sourceType) qs.set('sourceType', args.sourceType);
				if (args.energyBand) qs.set('energyBand', args.energyBand);
				if (args.visualTone) qs.set('visualTone', args.visualTone);
				if (args.visualPacing) qs.set('visualPacing', args.visualPacing);
				if (args.dominantPalette) qs.set('dominantPalette', args.dominantPalette);
				if (args.mood) qs.set('mood', args.mood);
				if (args.theme) qs.set('theme', args.theme);
				if (args.season) qs.set('season', args.season);
				if (args.idealShowSlot) qs.set('idealShowSlot', args.idealShowSlot);
				if (args.explicitFlag) qs.set('explicitFlag', args.explicitFlag);
				if (args.language) qs.set('language', args.language);
				if (args.neverAired !== undefined) qs.set('neverAired', String(args.neverAired));
				if (args.onlyWithTranscript) qs.set('onlyWithTranscript', 'true');
				if (args.onlyWithVisualV2) qs.set('onlyWithVisualV2', 'true');
				if (args.onlyWithContactSheet) qs.set('onlyWithContactSheet', 'true');
				if (args.onlyShowrunnerCloud) qs.set('onlyShowrunnerCloud', 'true');
				if (args.bpmMin !== undefined) qs.set('bpmMin', String(args.bpmMin));
				if (args.bpmMax !== undefined) qs.set('bpmMax', String(args.bpmMax));
				if (args.durationMin !== undefined) qs.set('durationMin', String(args.durationMin));
				if (args.durationMax !== undefined) qs.set('durationMax', String(args.durationMax));
				qs.set('limit', String(args.limit));
				const data = await callCompilerEngine<{
					total?: number;
					items?: Array<Record<string, any>>;
					coverage?: Record<string, any>;
				}>(ctx, `semantic-search?${qs.toString()}`);
				return {
					layer1: `Semantic search matched ${data.total ?? 0} deep-indexed item(s) (showing ${(data.items ?? []).length}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_get_director_dossier',
			family: 'compiler',
			description:
				'Fetch the full deep Director Dossier for a catalog item (by itemKey, contentDid, sha256, or localCatalogId), including FFmpeg Visual v2 metrics, Whisper speech/lyric transcript, 3x3 keyframe contact sheet path, explicit advisory, and recommended FFmpeg xfade transition pairings.',
			authorityTier: 'read',
			schema: z.object({
				key: z.string().trim().min(1).max(512)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine<{ record?: Record<string, any> }>(
					ctx,
					`director-dossier?key=${encodeURIComponent(args.key)}`
				);
				const rec = data.record;
				return {
					layer1: rec
						? `Director Dossier for "${rec.title}" (${rec.artStyle ?? 'unclassified'}, ${rec.bpm ?? '?'} BPM, ${rec.transcriptWordCount ?? 0} transcript words).`
						: `No dossier found for ${args.key}.`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_knowledge_search',
			family: 'compiler',
			description:
				'4-way Multimodal Hybrid RRF + SIGNAL Knowledge Graph + Local Cross-Encoder Reranked search across ALL Catalog Videos, Whisper Lyrics, CLIP Keyframe Visuals, and SIGNAL Research Dossiers in one unified query.',
			authorityTier: 'read',
			schema: z.object({
				query: z.string().trim().min(1).max(300),
				limit: z.number().int().min(1).max(40).optional().default(12),
				includeVisualSearch: z.boolean().optional().default(true),
				includeSignalSearch: z.boolean().optional().default(true),
				rerank: z.boolean().optional().default(true),
				onlyShowrunnerCloud: z.boolean().optional().default(false),
				kind: z.enum(['clip', 'bumper']).optional(),
				energyBand: z.string().max(40).optional(),
				visualTone: z.string().max(40).optional(),
				dominantPalette: z.string().max(40).optional(),
				explicitFlag: z.enum(['clean', 'mild', 'viewer_discretion']).optional(),
				language: z.string().max(12).optional(),
				idealShowSlot: z
					.enum([
						'cold_open_hook',
						'energy_spike',
						'mid_show_breather',
						'story_centerpiece',
						'late_night_vibe',
						'finale_closer',
						'station_ident',
						'premiere_showcase'
					])
					.optional(),
				bpmMin: z.number().min(30).max(260).optional(),
				bpmMax: z.number().min(30).max(260).optional()
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine<Record<string, any>>(ctx, 'knowledge-graph/search', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				return {
					layer1: `Unified Knowledge Search for "${args.query}" returned ${(data.videoHits ?? []).length} ranked video hit(s), ${(data.signalDossierHits ?? []).length} SIGNAL dossier hit(s), and ${(data.connectedEntities ?? []).length} graph entit(ies) in ${data.elapsedMs ?? 0}ms.`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_find_related',
			family: 'compiler',
			description:
				'Traverse the unified Catalog + SIGNAL Knowledge Graph for any video or creator to find visually similar next clips (CLIP keyframes), semantic/lyrical twins, sonic/BPM DJ-flow matches, and 2-hop SIGNAL ontology neighbors & research dossiers.',
			authorityTier: 'read',
			schema: z.object({
				key: z.string().trim().min(1).max(512).optional(),
				creatorName: z.string().trim().min(1).max(200).optional(),
				limit: z.number().int().min(1).max(20).optional().default(8)
			}),
			async execute(args, ctx) {
				const qs = new URLSearchParams();
				if (args.key) qs.set('key', args.key);
				if (args.creatorName) qs.set('creatorName', args.creatorName);
				qs.set('limit', String(args.limit));
				const data = await callCompilerEngine<Record<string, any>>(
					ctx,
					`knowledge-graph/related?${qs.toString()}`
				);
				return {
					layer1: `Graph traversal found ${(data.visuallySimilarClips ?? []).length} visual twin(s), ${(data.semanticallyRelatedClips ?? []).length} semantic match(es), ${(data.sonicFlowMatches ?? []).length} sonic flow match(es), and ${(data.signalGraphNeighbors ?? []).length} SIGNAL graph edge(s).`,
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
				compId: z.string().regex(/^comp-\d{2,6}$/u)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(
					ctx,
					`transition-suggestions?compId=${encodeURIComponent(args.compId)}`
				);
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
			spotlightTarget: (args) => ({
				target: 'station-compiler',
				itemId: args.compId,
				caption: `Updating transitions on ${args.compId}`
			}),
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u),
				defaultTransitionTemplate: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS).optional(),
				applyAllSuggested: z.boolean().optional().default(false),
				applyAll: z
					.object({
						templateId: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS),
						pauseSeconds: z.number().min(0).max(8).optional(),
						fadeOutSeconds: z.number().min(0).max(6).optional(),
						holdLastFrameSeconds: z.number().min(0).max(4).optional(),
						fadeInSeconds: z.number().min(0).max(6).optional(),
						audioCurve: z.enum(['tri', 'exp', 'qsin', 'log']).optional(),
						visualEffect: z.enum(VISUAL_TRANSITION_EFFECT_IDS).optional(),
						effectDurationSeconds: z.number().min(0.2).max(3).optional(),
						dipColor: z.enum(TRANSITION_DIP_COLORS).optional(),
						edgeEffect: z.enum(TRANSITION_EDGE_EFFECTS).optional(),
						rationale: z.string().max(400).optional()
					})
					.optional(),
				boundaries: z
					.array(
						z.object({
							index: z.number().int().nonnegative(),
							templateId: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS),
							pauseSeconds: z.number().min(0).max(8).optional(),
							fadeOutSeconds: z.number().min(0).max(6).optional(),
							holdLastFrameSeconds: z.number().min(0).max(4).optional(),
							fadeInSeconds: z.number().min(0).max(6).optional(),
							audioCurve: z.enum(['tri', 'exp', 'qsin', 'log']).optional(),
							visualEffect: z.enum(VISUAL_TRANSITION_EFFECT_IDS).optional(),
							effectDurationSeconds: z.number().min(0.2).max(3).optional(),
							dipColor: z.enum(TRANSITION_DIP_COLORS).optional(),
							edgeEffect: z.enum(TRANSITION_EDGE_EFFECTS).optional(),
							rationale: z.string().max(400).optional()
						})
					)
					.optional()
			}),
			async execute(args, ctx) {
				const state = await callCompilerEngine<{
					revision: number;
					comps: Array<Record<string, any>>;
				}>(ctx, 'state');
				const comp = (state.comps ?? []).find((c) => c.id === args.compId);
				if (!comp) throw new Error(`Compilation ${args.compId} not found.`);
				const items: Array<Record<string, any>> = Array.isArray(comp.items)
					? comp.items.map((it: any) => ({ ...it }))
					: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));

				const buildSpec = (boundary: NonNullable<typeof args.applyAll>) => {
					const tpl = getTransitionTemplate(boundary.templateId);
					return {
						templateId: tpl.id,
						fadeOutSeconds: boundary.fadeOutSeconds ?? tpl.fadeOutSeconds,
						holdLastFrameSeconds: boundary.holdLastFrameSeconds ?? tpl.holdLastFrameSeconds,
						pauseSeconds: boundary.pauseSeconds ?? tpl.pauseSeconds,
						fadeInSeconds: boundary.fadeInSeconds ?? tpl.fadeInSeconds,
						audioCurve: boundary.audioCurve ?? tpl.audioCurve,
						...(boundary.visualEffect && boundary.visualEffect !== 'none'
							? { visualEffect: boundary.visualEffect }
							: {}),
						...(boundary.visualEffect && boundary.visualEffect !== 'none' && boundary.effectDurationSeconds !== undefined
							? { effectDurationSeconds: boundary.effectDurationSeconds }
							: {}),
						...(boundary.dipColor && boundary.dipColor !== 'black'
							? { dipColor: boundary.dipColor }
							: {}),
						...(boundary.edgeEffect && boundary.edgeEffect !== 'none'
							? { edgeEffect: boundary.edgeEffect }
							: {}),
						...(boundary.rationale ? { rationale: boundary.rationale } : {}),
						source: 'agent' as const
					};
				};

				let appliedCount = 0;
				if (args.applyAllSuggested) {
					const sugData = await callCompilerEngine<{
						suggestions?: Array<{ index: number; suggested: any }>;
					}>(ctx, `transition-suggestions?compId=${encodeURIComponent(args.compId)}`);
					for (const s of sugData.suggestions ?? []) {
						if (items[s.index]) {
							items[s.index] = { ...items[s.index], transitionToNext: { ...s.suggested, source: 'agent' } };
							appliedCount += 1;
						}
					}
				}
				if (args.applyAll) {
					const sharedSpec = buildSpec(args.applyAll);
					for (let i = 0; i < items.length - 1; i += 1) {
						items[i] = { ...items[i], transitionToNext: { ...sharedSpec } };
						appliedCount += 1;
					}
				}
				for (const boundary of args.boundaries ?? []) {
					if (!items[boundary.index]) continue;
					items[boundary.index] = {
						...items[boundary.index],
						transitionToNext: buildSpec(boundary)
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
				const saved = await callCompilerEngine(ctx, 'state', {
					method: 'PUT',
					body: JSON.stringify({
						revision: state.revision,
						updates: [{ before: comp, after: updatedComp }]
					})
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler', compId: args.compId }
				});
				return {
					layer1: `Saved ${appliedCount} boundary transition update(s) on ${args.compId} (revision ${saved.revision}).`,
					data: {
						compId: args.compId,
						appliedCount,
						revision: saved.revision,
						defaultTransitionTemplate: updatedComp.defaultTransitionTemplate ?? 'standard_broadcast'
					}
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
				const [state, plan, catalog, broadcast] = await Promise.all([
					callCompilerEngine(ctx, 'state'),
					callCompilerEngine(ctx, 'plan'),
					callCompilerEngine(ctx, 'catalog'),
					callCompilerEngine(ctx, `broadcast/status${args.pollRemoteHls ? '?poll=1' : ''}`)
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
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional()
			}),
			async execute(args, ctx) {
				const qs = args.compId ? `?compId=${encodeURIComponent(args.compId)}` : '';
				const data = await callCompilerEngine(ctx, `analytics${qs}`);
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
				'Manage a multi-compilation night lineup in Co-Drive: create a compilation, rename a compilation, set targetMinutes, reorder compilations across the night, or move a clip/cue between compilations. (To delete a compilation, use compiler_delete_compilation.)',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-compiler',
				itemId: args.compId ?? args.toCompId ?? args.fromCompId,
				caption: `Lineup: ${args.operation}`
			}),
			schema: z.object({
				operation: z.enum(['create', 'rename', 'reorder', 'move_cue', 'set_target']),
				title: z.string().trim().min(1).max(200).optional(),
				targetMinutes: z.number().int().min(5).max(180).optional(),
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				order: z.array(z.string().regex(/^comp-\d{2,6}$/u)).optional(),
				fromCompId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				fromIndex: z.number().int().nonnegative().optional(),
				toCompId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				toIndex: z.number().int().nonnegative().optional()
			}),
			async execute(args, ctx) {
				const state = await callCompilerEngine<{
					revision: number;
					comps: Array<Record<string, any>>;
				}>(ctx, 'state');

				let data: Record<string, any>;
				if (args.operation === 'create') {
					if (!args.title) throw new Error('title is required to create a compilation.');
					data = await callCompilerEngine(ctx, 'compilations', {
						method: 'POST',
						body: JSON.stringify({
							title: args.title,
							revision: state.revision,
							...(args.targetMinutes ? { targetMinutes: args.targetMinutes } : {})
						})
					});
				} else if (args.operation === 'reorder') {
					if (!args.order?.length) throw new Error('order array is required.');
					data = await callCompilerEngine(ctx, 'compilations/reorder', {
						method: 'POST',
						body: JSON.stringify({ revision: state.revision, order: args.order })
					});
				} else if (args.operation === 'move_cue') {
					data = await callCompilerEngine(ctx, 'compilations/move-cue', {
						method: 'POST',
						body: JSON.stringify({
							revision: state.revision,
							fromCompId: args.fromCompId,
							fromIndex: args.fromIndex,
							toCompId: args.toCompId,
							...(args.toIndex !== undefined ? { toIndex: args.toIndex } : {})
						})
					});
				} else if (args.operation === 'rename') {
					if (!args.compId || !args.title) {
						throw new Error('compId and title are required to rename a compilation.');
					}
					const targetComp = state.comps.find((c) => c.id === args.compId);
					if (!targetComp) {
						throw new Error(`Compilation ${args.compId} not found.`);
					}
					const updatedComp = {
						...targetComp,
						name: args.title,
						title: args.title,
						...(args.targetMinutes !== undefined ? { targetMinutes: args.targetMinutes } : {})
					};
					data = await callCompilerEngine(ctx, 'state', {
						method: 'PUT',
						body: JSON.stringify({
							revision: state.revision,
							updates: [{ before: targetComp, after: updatedComp }]
						})
					});
				} else {
					if (!args.compId || (args.targetMinutes === undefined && !args.title)) {
						throw new Error('compId and targetMinutes (or title) are required.');
					}
					const targetComp = state.comps.find((c) => c.id === args.compId);
					if (!targetComp) {
						throw new Error(`Compilation ${args.compId} not found.`);
					}
					const updatedComp = {
						...targetComp,
						...(args.targetMinutes !== undefined ? { targetMinutes: args.targetMinutes } : {}),
						...(args.title ? { name: args.title, title: args.title } : {})
					};
					data = await callCompilerEngine(ctx, 'state', {
						method: 'PUT',
						body: JSON.stringify({
							revision: state.revision,
							updates: [{ before: targetComp, after: updatedComp }]
						})
					});
				}

				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler' }
				});
				if (args.operation === 'create' && data.compilation?.id) {
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'select_item',
						payload: { station: 'compiler', itemId: data.compilation.id }
					});
				}
				return {
					layer1: `Completed lineup ${args.operation} (revision ${data.revision ?? state.revision}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_delete_compilation',
			family: 'compiler',
			description:
				'Permanently delete a Show Compiler compilation from the lineup (operator confirmed).',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-compiler',
				itemId: args.compId,
				caption: `Deleting ${args.compId}`
			}),
			approvalPrompt: async (args, ctx) => {
				const label = await formatCompDisplayLabel(ctx, args.compId);
				return {
					title: `Delete ${label}`,
					question: `Permanently delete compilation ${label} from the Show Compiler lineup?`
				};
			},
			schema: z
				.object({
					compId: z.string().regex(/^comp-\d{2,6}$/u)
				})
				.strict(),
			async execute(args, ctx) {
				const state = await callCompilerEngine<{ revision: number }>(ctx, 'state');
				const data = await callCompilerEngine(
					ctx,
					`compilations?compId=${encodeURIComponent(args.compId)}&revision=${state.revision}`,
					{ method: 'DELETE' }
				);
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler' }
				});
				return {
					layer1: `Deleted compilation ${args.compId} (revision ${data.revision ?? state.revision}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_clear_published_wheels',
			family: 'compiler',
			description:
				'Clear all Show Compiler compilations that are already verified live (`published_to_broadcaster`) in one atomic batch with a single operator confirmation.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			drivesUi: true,
			spotlightTarget: () => ({
				target: 'station-compiler',
				caption: 'Clearing published wheels from lineup'
			}),
			approvalPrompt: async (args, ctx) => {
				const state = await callCompilerEngine<{
					comps?: Array<{ id: string; title?: string; name?: string }>;
				}>(ctx, 'state');
				const status = await callCompilerEngine<{
					records?: Record<string, { phase?: string; title?: string }>;
				}>(ctx, 'broadcast/status?poll=0');
				const records = status.records ?? {};
				const published = (state.comps ?? []).filter((comp) => {
					if (args.compIds && args.compIds.length > 0 && !args.compIds.includes(comp.id)) {
						return false;
					}
					return records[comp.id]?.phase === 'published_to_broadcaster';
				});
				if (published.length === 0) {
					return {
						title: 'Clear published compilations',
						question: 'No live published compilations are currently eligible to clear.'
					};
				}
				const labels = published
					.map((c) => `${c.title || c.name || c.id} (${c.id})`)
					.join(', ');
				return {
					title: `Clear ${published.length} live compilation(s)`,
					question: `Remove ${published.length} already-live compilation(s) from the Show Compiler workspace: ${labels}? (They remain live on the channel and in broadcast history.)`
				};
			},
			schema: z
				.object({
					compIds: z.array(z.string().regex(/^comp-\d{2,6}$/u)).max(50).optional()
				})
				.strict(),
			async execute(args, ctx) {
				const status = await callCompilerEngine<{
					records?: Record<string, { phase?: string }>;
				}>(ctx, 'broadcast/status?poll=0');
				const records = status.records ?? {};
				const cleared: string[] = [];
				const skipped: Array<{ compId: string; reason: string }> = [];
				const state = await callCompilerEngine<{
					revision: number;
					comps?: Array<{ id: string; title?: string; name?: string }>;
				}>(ctx, 'state');
				const targets = (state.comps ?? []).filter((comp) => {
					if (args.compIds && args.compIds.length > 0 && !args.compIds.includes(comp.id)) {
						return false;
					}
					if (records[comp.id]?.phase !== 'published_to_broadcaster') {
						if (args.compIds && args.compIds.includes(comp.id)) {
							skipped.push({
								compId: comp.id,
								reason: `phase is ${records[comp.id]?.phase ?? 'unpublished'}, not published_to_broadcaster`
							});
						}
						return false;
					}
					return true;
				});
				let latestRevision = state.revision;
				for (const target of targets) {
					const del = await callCompilerEngine<{ revision?: number }>(
						ctx,
						`compilations?compId=${encodeURIComponent(target.id)}&revision=${latestRevision}`,
						{ method: 'DELETE' }
					);
					if (typeof del.revision === 'number') latestRevision = del.revision;
					cleared.push(target.id);
				}
				if (cleared.length > 0) {
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'refresh_station',
						payload: { station: 'compiler' }
					});
				}
				return {
					layer1:
						cleared.length > 0
							? `Cleared ${cleared.length} live published compilation(s) (${cleared.join(', ')}) at revision ${latestRevision}.`
							: 'No published_to_broadcaster compilations found to clear.',
					data: { cleared, skipped, revision: latestRevision }
				};
			}
		}),

		makeAction({
			name: 'studio_editorial_policy',
			family: 'settings',
			description:
				'Read or update persistent Show Compiler editorial curation rules (excludePremieres, noHolidayBumpers, bumperTheme, noDuplicateCreators, zeroPlaysOnly, recencyPriorityDays, notes).',
			authorityTier: 'codrive_safe',
			schema: z
				.object({
					action: z.enum(['get', 'update']).default('get'),
					excludePremieres: z.boolean().optional(),
					noHolidayBumpers: z.boolean().optional(),
					bumperTheme: z.enum(['standard', 'holiday', 'premiere', 'none']).optional(),
					noDuplicateCreators: z.boolean().optional(),
					zeroPlaysOnly: z.boolean().optional(),
					recencyPriorityDays: z.number().int().min(1).max(90).optional(),
					notes: z.string().max(1000).optional()
				})
				.strict(),
			async execute(args, ctx) {
				if (args.action === 'update') {
					const policy = ctx.hub.updateEditorialPolicy({
						...(args.excludePremieres !== undefined ? { excludePremieres: args.excludePremieres } : {}),
						...(args.noHolidayBumpers !== undefined ? { noHolidayBumpers: args.noHolidayBumpers } : {}),
						...(args.bumperTheme !== undefined ? { bumperTheme: args.bumperTheme } : {}),
						...(args.noDuplicateCreators !== undefined
							? { noDuplicateCreators: args.noDuplicateCreators }
							: {}),
						...(args.zeroPlaysOnly !== undefined ? { zeroPlaysOnly: args.zeroPlaysOnly } : {}),
						...(args.recencyPriorityDays !== undefined
							? { recencyPriorityDays: args.recencyPriorityDays }
							: {}),
						...(args.notes !== undefined ? { notes: args.notes } : {})
					});
					return {
						layer1: `Updated editorial policy (excludePremieres=${policy.excludePremieres}, noHolidayBumpers=${policy.noHolidayBumpers}, bumperTheme=${policy.bumperTheme}, zeroPlaysOnly=${policy.zeroPlaysOnly}).`,
						data: { policy }
					};
				}
				const policy = ctx.hub.getEditorialPolicy();
				return {
					layer1: `Active editorial policy: excludePremieres=${policy.excludePremieres}, noHolidayBumpers=${policy.noHolidayBumpers}, bumperTheme=${policy.bumperTheme}, noDuplicateCreators=${policy.noDuplicateCreators}, zeroPlaysOnly=${policy.zeroPlaysOnly}.`,
					data: { policy }
				};
			}
		}),

		makeAction({
			name: 'compiler_sync_local_catalog',
			family: 'compiler',
			description:
				'Sync newly approved/branded local intake videos into the Show Compiler catalog (`POST /sync-local`), and optionally refresh the unified Contextual Catalog Store (`POST /contextual-catalog/sync`).',
			authorityTier: 'codrive_safe',
			timeoutMs: 120_000,
			drivesUi: true,
			spotlightTarget: () => ({
				target: 'station-compiler',
				caption: 'Syncing local catalog to Show Compiler'
			}),
			schema: z.object({
				syncContextualStore: z.boolean().optional().default(false)
			}),
			async execute(args, ctx) {
				const localSync = await callCompilerEngine(ctx, 'sync-local', { method: 'POST' });
				const contextualSync = args.syncContextualStore
					? await callCompilerEngine(ctx, 'contextual-catalog/sync', { method: 'POST' })
					: null;
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler' }
				});
				return {
					layer1: `Synced local Show Compiler catalog (${localSync.synced ?? 0} synced, ${localSync.total ?? 0} total)${contextualSync ? ' + contextual store refreshed' : ''}.`,
					data: { localSync, ...(contextualSync ? { contextualSync } : {}) }
				};
			}
		}),

		makeAction({
			name: 'compiler_edit_running_order',
			family: 'compiler',
			description:
				'Edit a compilation’s running order directly: insert a clip/bumper, remove a cue by index or itemId, move a cue between positions, replace a cue at an index, set intro/end bumper bookends, or atomically author the full running order (`set_order`) with per-boundary transitions and concept metadata.',
			authorityTier: 'codrive_safe',
			timeoutMs: 120_000,
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-compiler',
				itemId: args.compId,
				caption: `Editing running order (${args.operation})`
			}),
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u),
				operation: z.enum(['insert', 'remove', 'move', 'replace', 'set_bookends', 'set_order']),
				itemId: z.string().min(1).max(1024).optional(),
				kind: z.enum(['clip', 'bumper']).optional(),
				role: z.enum(['intro', 'end', 'premiere']).optional(),
				index: z.number().int().nonnegative().optional(),
				fromIndex: z.number().int().nonnegative().optional(),
				toIndex: z.number().int().nonnegative().optional(),
				introBumperId: z.string().max(1024).nullable().optional(),
				endBumperId: z.string().max(1024).nullable().optional(),
				explicitStationCues: z.boolean().optional(),
				defaultTransitionTemplate: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS).optional(),
				concept: z
					.object({
						brief: z.string().min(1).max(1200),
						rationaleByClipId: z.record(z.string(), z.string().max(320)).optional()
					})
					.optional(),
				items: z
					.array(
						z.object({
							id: z.string().min(1).max(1024),
							kind: z.enum(['clip', 'bumper']).optional(),
							role: z.enum(['intro', 'end', 'premiere']).optional(),
							transitionToNext: z
								.object({
									templateId: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS),
									fadeOutSeconds: z.number().min(0).max(6).optional(),
									holdLastFrameSeconds: z.number().min(0).max(4).optional(),
									pauseSeconds: z.number().min(0).max(8).optional(),
									fadeInSeconds: z.number().min(0).max(6).optional(),
									audioCurve: z.enum(['tri', 'exp', 'qsin', 'log']).optional(),
									visualEffect: z.enum(VISUAL_TRANSITION_EFFECT_IDS).optional(),
									effectDurationSeconds: z.number().min(0.2).max(3).optional(),
									dipColor: z.enum(TRANSITION_DIP_COLORS).optional(),
									edgeEffect: z.enum(TRANSITION_EDGE_EFFECTS).optional(),
									rationale: z.string().max(400).optional()
								})
								.optional()
						})
					)
					.min(1)
					.max(80)
					.optional()
			}),
			async execute(args, ctx) {
				const [state, catalog] = await Promise.all([
					callCompilerEngine<{ revision: number; comps: Array<Record<string, any>> }>(ctx, 'state'),
					callCompilerEngine<{ items?: Array<Record<string, any>> }>(ctx, 'catalog')
				]);
				const comp = (state.comps ?? []).find((c) => c.id === args.compId);
				if (!comp) throw new Error(`Compilation ${args.compId} not found.`);

				const catalogKinds = new Map<string, 'clip' | 'bumper'>(
					(catalog.items ?? []).map((it) => [String(it.id), it.kind === 'bumper' ? 'bumper' : 'clip'])
				);
				const resolveKind = (id: string, explicit?: 'clip' | 'bumper'): 'clip' | 'bumper' => {
					const found = catalogKinds.get(id);
					if (explicit) return explicit;
					if (found) return found;
					throw new Error(`Catalog item ${id} not found; sync catalog or admit drive media first.`);
				};

				const items: Array<Record<string, any>> = Array.isArray(comp.items)
					? comp.items.map((it: any) => ({ ...it }))
					: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));
				let nextComp: Record<string, any> = { ...comp, items };

				if (args.operation === 'insert') {
					if (!args.itemId) throw new Error('itemId is required for insert.');
					const kind = resolveKind(args.itemId, args.kind);
					const entry: Record<string, any> = {
						id: args.itemId,
						kind,
						...(kind === 'bumper' && args.role ? { role: args.role } : {})
					};
					const pos = args.index !== undefined ? Math.min(items.length, Math.max(0, args.index)) : items.length;
					items.splice(pos, 0, entry);
				} else if (args.operation === 'remove') {
					if (args.index !== undefined) {
						if (args.index < 0 || args.index >= items.length) {
							throw new Error(`Index ${args.index} is out of bounds (0..${items.length - 1}).`);
						}
						items.splice(args.index, 1);
					} else if (args.itemId) {
						const foundIdx = items.findIndex((it) => it.id === args.itemId);
						if (foundIdx < 0) throw new Error(`Item ${args.itemId} not found in ${args.compId}.`);
						items.splice(foundIdx, 1);
					} else {
						throw new Error('Provide either index or itemId to remove a cue.');
					}
				} else if (args.operation === 'move') {
					if (args.fromIndex === undefined || args.toIndex === undefined) {
						throw new Error('fromIndex and toIndex are required for move.');
					}
					if (args.fromIndex < 0 || args.fromIndex >= items.length) {
						throw new Error(`fromIndex ${args.fromIndex} is out of bounds.`);
					}
					const [moved] = items.splice(args.fromIndex, 1);
					const dest = Math.min(items.length, Math.max(0, args.toIndex));
					items.splice(dest, 0, moved);
				} else if (args.operation === 'replace') {
					if (args.index === undefined || !args.itemId) {
						throw new Error('index and itemId are required for replace.');
					}
					if (args.index < 0 || args.index >= items.length) {
						throw new Error(`Index ${args.index} is out of bounds.`);
					}
					const kind = resolveKind(args.itemId, args.kind);
					const prev = items[args.index];
					items[args.index] = {
						id: args.itemId,
						kind,
						...(kind === 'bumper' && args.role ? { role: args.role } : {}),
						...(prev?.transitionToNext ? { transitionToNext: prev.transitionToNext } : {})
					};
				} else if (args.operation === 'set_order') {
					if (!args.items?.length) throw new Error('items array is required for set_order.');
					items.length = 0;
					for (const rawEntry of args.items) {
						const kind = resolveKind(rawEntry.id, rawEntry.kind);
						const tr = rawEntry.transitionToNext
							? (() => {
									const tpl = getTransitionTemplate(rawEntry.transitionToNext.templateId);
									return {
										templateId: tpl.id,
										fadeOutSeconds: rawEntry.transitionToNext.fadeOutSeconds ?? tpl.fadeOutSeconds,
										holdLastFrameSeconds:
											rawEntry.transitionToNext.holdLastFrameSeconds ?? tpl.holdLastFrameSeconds,
										pauseSeconds: rawEntry.transitionToNext.pauseSeconds ?? tpl.pauseSeconds,
										fadeInSeconds: rawEntry.transitionToNext.fadeInSeconds ?? tpl.fadeInSeconds,
										audioCurve: rawEntry.transitionToNext.audioCurve ?? tpl.audioCurve,
										...(rawEntry.transitionToNext.visualEffect &&
										rawEntry.transitionToNext.visualEffect !== 'none'
											? { visualEffect: rawEntry.transitionToNext.visualEffect }
											: {}),
										...(rawEntry.transitionToNext.visualEffect &&
										rawEntry.transitionToNext.visualEffect !== 'none' &&
										rawEntry.transitionToNext.effectDurationSeconds !== undefined
											? { effectDurationSeconds: rawEntry.transitionToNext.effectDurationSeconds }
											: {}),
										...(rawEntry.transitionToNext.dipColor && rawEntry.transitionToNext.dipColor !== 'black'
											? { dipColor: rawEntry.transitionToNext.dipColor }
											: {}),
										...(rawEntry.transitionToNext.edgeEffect && rawEntry.transitionToNext.edgeEffect !== 'none'
											? { edgeEffect: rawEntry.transitionToNext.edgeEffect }
											: {}),
										...(rawEntry.transitionToNext.rationale
											? { rationale: rawEntry.transitionToNext.rationale }
											: {}),
										source: 'agent' as const
									};
								})()
							: undefined;
						items.push({
							id: rawEntry.id,
							kind,
							...(kind === 'bumper' && rawEntry.role ? { role: rawEntry.role } : {}),
							...(tr ? { transitionToNext: tr } : {})
						});
					}
					nextComp = {
						...nextComp,
						items,
						clipIds: items.filter((it) => it.kind === 'clip').map((it) => String(it.id)),
						explicitStationCues:
							args.explicitStationCues ?? items.some((it) => it.kind === 'bumper'),
						...(args.defaultTransitionTemplate
							? { defaultTransitionTemplate: args.defaultTransitionTemplate }
							: {}),
						...(args.concept
							? {
									concept: {
										brief: args.concept.brief,
										...(args.concept.rationaleByClipId
											? { rationaleByClipId: args.concept.rationaleByClipId }
											: {}),
										updatedAt: new Date().toISOString()
									}
								}
							: {})
					};
				} else {
					// set_bookends
					const usesExplicit = comp.explicitStationCues === true || items.some((it) => Boolean(it.role));
					if (usesExplicit) {
						if (args.introBumperId !== undefined) {
							for (let i = items.length - 1; i >= 0; i -= 1) {
								if (items[i].role === 'intro') items.splice(i, 1);
							}
							const normalizedIntro = args.introBumperId?.trim() || null;
							if (normalizedIntro) {
								items.unshift({ id: normalizedIntro, kind: 'bumper', role: 'intro' });
							}
						}
						if (args.endBumperId !== undefined) {
							for (let i = items.length - 1; i >= 0; i -= 1) {
								if (items[i].role === 'end') items.splice(i, 1);
							}
							const normalizedEnd = args.endBumperId?.trim() || null;
							if (normalizedEnd) {
								items.push({ id: normalizedEnd, kind: 'bumper', role: 'end' });
							}
						}
					} else {
						nextComp = {
							...nextComp,
							bookends: {
								intro:
									args.introBumperId !== undefined
										? args.introBumperId?.trim() || null
										: (comp.bookends?.intro ?? null),
								end:
									args.endBumperId !== undefined
										? args.endBumperId?.trim() || null
										: (comp.bookends?.end ?? null)
							}
						};
					}
				}

				const saved = await callCompilerEngine(ctx, 'state', {
					method: 'PUT',
					body: JSON.stringify({
						revision: state.revision,
						updates: [{ before: comp, after: nextComp }]
					})
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler', compId: args.compId }
				});
				return {
					layer1: `Updated running order for ${args.compId} (${args.operation}; ${items.length} cue(s), revision ${saved.revision}).`,
					data: {
						compId: args.compId,
						operation: args.operation,
						cueCount: items.length,
						revision: saved.revision
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_advisory_disposition',
			family: 'compiler',
			description:
				'Mark a non-blocking programming advisory insight as intentionally kept by the curator (`keep: true`) or clear a previous disposition (`keep: false`).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-compiler',
				itemId: args.compId,
				caption: args.keep ? 'Keeping advisory choice' : 'Clearing advisory disposition'
			}),
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u),
				insightId: z.string().trim().min(1).max(240),
				keep: z.boolean().optional().default(true),
				reason: z.string().max(240).optional()
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(ctx, 'advisories/keep', {
					method: 'POST',
					body: JSON.stringify({
						compId: args.compId,
						insightId: args.insightId,
						keep: args.keep,
						...(args.reason ? { reason: args.reason } : {}),
						decidedBy: ctx.agentLabel
					})
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler', compId: args.compId }
				});
				return {
					layer1: `${args.keep ? 'Kept' : 'Cleared'} advisory "${args.insightId}" on ${args.compId} (revision ${data.revision}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_corrections_manage',
			family: 'compiler',
			description:
				'Read Show Compiler metadata with get. For set or clear pass itemId and expectedRevision from that read. Set requires a nonempty patch. On conflict read and reconcile before writing again.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: (args) =>
				args.action === 'get' ? { target: 'station-compiler', caption: 'Inspecting metadata corrections' } : null,
			schema: z
				.strictObject({
					action: z.enum(['get', 'set', 'clear']),
					itemId: z.string().trim().min(1).max(4096).optional(),
					expectedRevision: correctionsRevision.optional(),
					patch: correctionFields
						.refine(nonemptyCorrection, 'Supply at least one correction field.')
						.optional()
				})
				.refine(
					(value) =>
						value.action === 'get' || (value.itemId && value.expectedRevision !== undefined),
					{
						message: 'Set and clear require itemId and expectedRevision from get.'
					}
				)
				.refine((value) => (value.action === 'set') === (value.patch !== undefined), {
					message: 'Only set accepts and requires a patch.'
				}),
			async execute(args, ctx) {
				if (args.action === 'get') {
					const current = await callCompilerEngine<{
						revision: number;
						entries: Record<string, any>;
					}>(ctx, 'corrections');
					if (args.itemId) {
						const entry = current.entries?.[args.itemId] ?? null;
						return {
							layer1: entry
								? `Loaded metadata correction for ${args.itemId} (rev ${current.revision}).`
								: `No metadata correction recorded for ${args.itemId}.`,
							data: { revision: current.revision, itemId: args.itemId, entry }
						};
					}
					const count = Object.keys(current.entries ?? {}).length;
					return {
						layer1: `Loaded ${count} Show Compiler metadata correction(s) (rev ${current.revision}).`,
						data: current
					};
				}
				// The engine compares and writes atomically against the revision the agent actually saw.
				const saved = await saveAgentCorrection(
					ctx,
					args.itemId!,
					args.expectedRevision!,
					args.action === 'clear' ? null : args.patch!
				);
				ctx.hub.setAgentCursor({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					target: 'station-compiler',
					itemId: args.itemId,
					caption: 'Managing metadata corrections',
					ttlMs: 6_500
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler' }
				});
				return {
					layer1: `${args.action === 'clear' ? 'Cleared' : 'Saved'} metadata correction for ${args.itemId} (rev ${saved.revision}).`,
					data: saved
				};
			}
		}),

		makeAction({
			name: 'compiler_external_drive',
			family: 'compiler',
			description:
				'Browse videos on configured external USB drives / NAS media libraries (`list`) or probe and admit a drive video into the Show Compiler catalog (`admit`).',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			spotlightTarget: () => ({
				target: 'station-compiler',
				caption: 'External drive & NAS media'
			}),
			schema: z.object({
				action: z.enum(['list', 'admit']),
				q: z.string().max(300).optional(),
				folder: z.string().max(200).optional(),
				kind: z.enum(['clip', 'bumper']).optional(),
				volume: z.string().max(300).optional(),
				offset: z.number().int().min(0).optional().default(0),
				limit: z.number().int().min(1).max(150).optional().default(50),
				refresh: z.boolean().optional().default(false),
				path: z.string().min(1).max(4096).optional()
			}),
			async execute(args, ctx) {
				if (args.action === 'list') {
					const qs = new URLSearchParams();
					if (args.q) qs.set('q', args.q);
					if (args.folder) qs.set('folder', args.folder);
					if (args.kind) qs.set('kind', args.kind);
					if (args.volume) qs.set('volume', args.volume);
					qs.set('offset', String(args.offset));
					qs.set('limit', String(args.limit));
					if (args.refresh) qs.set('refresh', '1');
					const data = await callCompilerEngine(ctx, `external-drive?${qs.toString()}`);
					return {
						layer1: `External drives: ${(data.items ?? []).length} item(s) listed (total ${data.total ?? 0}).`,
						data
					};
				}
				if (!args.path?.trim()) {
					throw new Error('path is required to admit an external drive video.');
				}
				const data = await callCompilerEngine(ctx, 'external-drive/admit', {
					method: 'POST',
					body: JSON.stringify({ path: args.path.trim() })
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler' }
				});
				return {
					layer1: data.alreadyAdmitted
						? `Drive video already admitted as ${data.item?.id}.`
						: `Admitted external drive video as ${data.item?.id} ("${data.item?.title ?? ''}").`,
					data
				};
			}
		}),

		makeAction({
			name: 'compiler_enriched_metadata',
			family: 'compiler',
			description:
				'Inspect the cumulative local Enriched Video Metadata Library (v2 visual cinematography, audio loudness, BPM, energy, cadence, themes/moods).',
			authorityTier: 'read',
			schema: z.object({
				limit: z.number().int().min(1).max(200).optional().default(50)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(ctx, `enriched-metadata?limit=${args.limit}`);
				return {
					layer1: `Enriched metadata library: ${data.totalEntries ?? 0} total (${data.withVisualAnalysis ?? 0} with v2 visual analysis), returning ${(data.entries ?? []).length}.`,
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
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				pollRemoteHls: z.boolean().optional().default(true)
			}),
			async execute(args, ctx) {
				const qs = new URLSearchParams();
				if (args.compId) qs.set('compId', args.compId);
				if (args.pollRemoteHls) qs.set('poll', '1');
				const [statusData, chData] = await Promise.all([
					callCompilerEngine(ctx, `broadcast/status?${qs.toString()}`),
					callCompilerEngine(ctx, 'broadcast/channels').catch((err) => ({
						ok: false,
						channels: [],
						defaultChannelId: null,
						warning: err instanceof Error ? err.message : String(err)
					}))
				]);
				const count = Object.keys(statusData.records ?? {}).length;
				return {
					layer1: `Broadcast pipeline: ${count} published/active wheel(s), ${(chData.channels ?? []).length} broadcaster channel(s) available.`,
					data: {
						records: statusData.records ?? {},
						channels: chData.channels ?? [],
						defaultChannelId: chData.defaultChannelId ?? null
					}
				};
			}
		}),

		makeAction({
			name: 'compiler_contextual_catalog',
			family: 'compiler',
			description:
				'Query or refresh the unified Local Contextual Catalog Store spanning local ready clips, local Brand & Label intake, all connected Showrunners and ocmeco.org, historical play records, SIGNAL dossiers, and audio/video intelligence.',
			authorityTier: 'read',
			timeoutMs: 120_000,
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

				const data = await callCompilerEngine(ctx, `contextual-catalog?${qs.toString()}`);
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
			name: 'compiler_builder_pool',
			family: 'compiler',
			description:
				'Read, update, or evaluate the shared Compilation Builder Source Pool (live playability, Brand & Label approval, Whisper/Visual v2 deep-analysis coverage, safety/explicitness, upload date window, creator/mood/trailer exclusions, and required formats). Syncs live with the Studio Builder UI in Co-Drive mode.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 60_000,
			spotlightTarget: () => ({
				target: 'compiler-builder-studio',
				caption: 'Compilation Builder & Source Pool'
			}),
			schema: z.object({
				action: z.enum(['get', 'update', 'evaluate']).optional().default('evaluate'),
				persistConfig: z.boolean().optional().default(false),
				refreshCatalog: z.boolean().optional().default(false),
				onlyPlayableOnDisk: z.boolean().optional(),
				requireApproved: z.boolean().optional(),
				requireDeepAnalyzed: z.boolean().optional(),
				sourceIds: z.array(z.string().max(120)).max(24).optional(),
				uploadedAfter: z.string().max(48).nullable().optional(),
				uploadedBefore: z.string().max(48).nullable().optional(),
				explicitMax: z.enum(['clean', 'mild', 'all']).optional(),
				excludeTrailers: z.boolean().optional(),
				excludeMoods: z.array(z.string().max(48)).max(24).optional(),
				excludeTags: z.array(z.string().max(48)).max(24).optional(),
				excludeCreators: z.array(z.string().max(120)).max(40).optional(),
				requiredFormats: z.record(z.string(), z.number().int().min(1).max(12)).optional(),
				mustIncludeIds: z.array(z.string().max(240)).max(40).optional(),
				hideSourceLocations: z.boolean().optional(),
				excludeCompIds: z.union([z.literal('all_existing'), z.array(z.string().regex(/^comp-\d{2,6}$/u))]).optional(),
				includeRemoteCandidates: z.boolean().optional().default(true),
				limit: z.number().int().min(1).max(200).optional().default(60)
			}),
			async execute(args, ctx) {
				if (args.action === 'get') {
					const data = await callCompilerEngine<Record<string, any>>(ctx, 'builder-config');
					return {
						layer1: `Loaded shared Builder Pool config (onlyPlayableOnDisk=${data.config?.onlyPlayableOnDisk}, explicitMax=${data.config?.explicitMax}, excludeTrailers=${data.config?.excludeTrailers}).`,
						data
					};
				}
				if (args.action === 'update') {
					const data = await callCompilerEngine<Record<string, any>>(ctx, 'builder-config', {
						method: 'PUT',
						body: JSON.stringify(args)
					});
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'refresh_station',
						payload: { station: 'compiler' }
					});
					return {
						layer1: `Updated shared Builder Pool config (onlyPlayableOnDisk=${data.config?.onlyPlayableOnDisk}, explicitMax=${data.config?.explicitMax}, excludeCreators=${(data.config?.excludeCreators ?? []).join(', ') || 'none'}).`,
						data
					};
				}
				const data = await callCompilerEngine<Record<string, any>>(ctx, 'builder-pool', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				if (args.persistConfig) {
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'refresh_station',
						payload: { station: 'compiler' }
					});
				}
				const eligibleList = Array.isArray(data.eligible) ? data.eligible.slice(0, args.limit) : [];
				const remoteList = Array.isArray(data.remoteEligible) ? data.remoteEligible.slice(0, 25) : [];
				return {
					layer1: `Builder Pool: ${data.eligibleCount ?? 0} playable eligible (${data.deepCoverage?.deepAnalyzed ?? 0} deep-analyzed, ${data.deepCoverage?.withTranscript ?? 0} with Whisper transcript), ${data.remoteEligibleCount ?? 0} remote candidates; excluded: ${JSON.stringify(data.excludedCounts ?? {})}.`,
					data: {
						config: data.config,
						eligibleCount: data.eligibleCount,
						remoteEligibleCount: data.remoteEligibleCount,
						deepCoverage: data.deepCoverage,
						excludedCounts: data.excludedCounts,
						excludedSample: data.excludedSample,
						sourcesBreakdown: data.sourcesBreakdown,
						eligible: eligibleList.map((i: any) => ({
							key: i.key,
							localCatalogId: i.localCatalogId,
							contentDid: i.contentDid,
							title: i.title,
							creatorName: i.creatorName,
							format: i.format,
							durationSeconds: i.durationSeconds,
							uploadedAt: i.uploadedAt,
							deepAnalyzed: i.deepAnalyzed,
							hasTranscript: i.hasTranscript,
							explicitFlag: i.explicitFlag,
							energyBand: i.energyBand,
							bpm: i.bpm,
							moods: i.moods,
							themes: i.themes,
							seasons: i.seasons,
							custodyStatus: i.custody?.status ?? null
						})),
						remoteEligible: remoteList.map((i: any) => ({
							key: i.key,
							contentDid: i.contentDid,
							title: i.title,
							creatorName: i.creatorName,
							format: i.format,
							durationSeconds: i.durationSeconds,
							uploadedAt: i.uploadedAt,
							primarySourceName: i.primarySourceName,
							deepAnalyzed: i.deepAnalyzed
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
			timeoutMs: 120_000,
			spotlightTarget: () => ({
				target: 'compiler-concept-architect',
				caption: 'Concept Architect'
			}),
			schema: z.object({
				mode: z.enum(['preview', 'create', 'apply']).optional().default('preview'),
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional().describe('Required when mode is apply'),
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
				excludeCompIds: z.array(z.string().regex(/^comp-\d{2,6}$/u)).optional(),
				preferredThemes: z.array(z.string().max(48)).optional(),
				preferredMoods: z.array(z.string().max(48)).optional(),
				onlyPlayableOnDisk: z.boolean().optional(),
				requireApproved: z.boolean().optional(),
				requireDeepAnalyzed: z.boolean().optional(),
				sourceIds: z.array(z.string().max(120)).optional(),
				uploadedAfter: z.string().max(48).nullable().optional(),
				uploadedBefore: z.string().max(48).nullable().optional(),
				explicitMax: z.enum(['clean', 'mild', 'all']).optional(),
				excludeTrailers: z.boolean().optional(),
				excludeMoods: z.array(z.string().max(48)).optional(),
				excludeTags: z.array(z.string().max(48)).optional(),
				excludeCreators: z.array(z.string().max(120)).optional(),
				requiredFormats: z.record(z.string(), z.number().int().min(1).max(12)).optional(),
				mustIncludeIds: z.array(z.string().max(240)).optional(),
				refreshCatalog: z.boolean().optional().default(false)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(ctx, 'concept-draft', {
					method: 'POST',
					body: JSON.stringify({ ...args, draftedBy: 'Agent Co-Drive' })
				});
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
							? `Previewed "${prop?.title}": ${prop?.stats?.trackCount ?? 0} tracks (${prop?.estimatedMinutes ?? 0}m), ${formatDraftFreshness(prop?.slots ?? [])}, ${prop?.remoteRecommendations?.length ?? 0} remote gem(s).`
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
			timeoutMs: 300_000,
			spotlightTarget: () => ({
				target: 'compiler-concept-architect',
				caption: 'Concept Architect · 3-Round V4'
			}),
			schema: z.object({
				mode: z.enum(['preview', 'create', 'apply']).optional().default('preview'),
				compId: z
					.string()
					.regex(/^comp-\d{2,6}$/u)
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
				excludeCompIds: z.array(z.string().regex(/^comp-\d{2,6}$/u)).optional(),
				onlyPlayableOnDisk: z.boolean().optional(),
				requireApproved: z.boolean().optional(),
				requireDeepAnalyzed: z.boolean().optional(),
				sourceIds: z.array(z.string().max(120)).optional(),
				uploadedAfter: z.string().max(48).nullable().optional(),
				uploadedBefore: z.string().max(48).nullable().optional(),
				explicitMax: z.enum(['clean', 'mild', 'all']).optional(),
				excludeTrailers: z.boolean().optional(),
				excludeMoods: z.array(z.string().max(48)).optional(),
				excludeTags: z.array(z.string().max(48)).optional(),
				excludeCreators: z.array(z.string().max(120)).optional(),
				requiredFormats: z.record(z.string(), z.number().int().min(1).max(12)).optional(),
				mustIncludeIds: z.array(z.string().max(240)).optional(),
				challengersPerRound: z.number().int().min(3).max(12).optional().default(7),
				maxAnalyzePerRound: z.number().int().min(2).max(20).optional().default(10)
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(ctx, 'concept-refine', {
					method: 'POST',
					body: JSON.stringify({ ...args, draftedBy: 'Agent Co-Drive · 3-Round V4' })
				});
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
			spotlightTarget: (args) => ({
				target: 'station-compiler',
				itemId: args.compId,
				caption: 'Pulling remote clips to local intake'
			}),
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				contentDids: z.array(z.string().min(4).max(240)).optional()
			}),
			async execute(args, ctx) {
				const data = await callCompilerEngine(ctx, 'pull-remote', {
					method: 'POST',
					body: JSON.stringify(args)
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'compiler' }
				});
				return {
					layer1: `Queued ${data.added ?? 0} remote clip(s) for local download (${data.skipped ?? 0} already present/queued).`,
					data
				};
			}
		}),

		// ────────────────────────────────────────────────────────────────────────
		// 6. MASTER & DELIVER (PREFLIGHT, RENDER QUEUE, DELIVERY, BROADCAST)
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'master_plan_preflight',
			family: 'master',
			description:
				'Inspect broadcast render & mastering plan (`GET /plan`), optionally run a dry-run render preflight (`POST /render` with `dryRun: true`) and fetch the registered Showrunner playlist JSON (`GET /showrunner-playlist?format=json`).',
			authorityTier: 'read',
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u).optional(),
				includeDryRun: z.boolean().optional().default(false),
				includeShowrunnerPlaylist: z.boolean().optional().default(false),
				purpose: z.enum(['broadcast', 'review']).optional().default('broadcast'),
				audio: z.boolean().optional().default(true),
				video: z.boolean().optional().default(false),
				target: z.enum(['broadcast', 'publication']).optional().default('broadcast')
			}),
			async execute(args, ctx) {
				const plan = await callCompilerEngine<{
					revision?: number;
					programming?: Record<string, any>;
					comps?: Array<Record<string, any>>;
				}>(ctx, 'plan');
				const allComps = Array.isArray(plan.comps) ? plan.comps : [];
				const selectedComps = args.compId
					? allComps.filter((c) => c.compId === args.compId)
					: allComps;
				if (args.compId && selectedComps.length === 0) {
					throw new Error(`Compilation ${args.compId} not found in render plan.`);
				}
				const targetIds = selectedComps.map((c) => String(c.compId));

				let dryRun: Record<string, unknown> | undefined;
				if (args.includeDryRun && targetIds.length > 0) {
					try {
						dryRun = await callCompilerEngine(ctx, 'render', {
							method: 'POST',
							body: JSON.stringify({
								comps: targetIds,
								dryRun: true,
								purpose: args.purpose,
								audio: args.audio,
								video: args.video,
								target: args.target
							})
						});
					} catch (err) {
						dryRun = {
							ok: false,
							error: err instanceof Error ? err.message : String(err)
						};
					}
				}

				let showrunnerPlaylist: Record<string, unknown> | undefined;
				if (args.includeShowrunnerPlaylist && args.compId) {
					const compPlan = selectedComps[0];
					const digest = compPlan?.plan?.digest;
					const revision = plan.revision;
					if (typeof digest === 'string' && Number.isSafeInteger(revision)) {
						try {
							const qs = new URLSearchParams({
								compId: args.compId,
								revision: String(revision),
								digest,
								format: 'json'
							});
							showrunnerPlaylist = await callCompilerEngine(
								ctx,
								`showrunner-playlist?${qs.toString()}`
							);
						} catch (err) {
							showrunnerPlaylist = {
								ok: false,
								error: err instanceof Error ? err.message : String(err)
							};
						}
					} else {
						showrunnerPlaylist = {
							ok: false,
							error: 'Compilation has no valid plan digest yet.'
						};
					}
				}

				const enrichedComps = selectedComps.map((c) => {
					const p = c.plan;
					if (p && typeof p.totalFrames === 'number' && typeof p.fps === 'number' && p.fps > 0) {
						return {
							...c,
							plan: {
								...p,
								totalSeconds:
									typeof p.totalSeconds === 'number'
										? p.totalSeconds
										: Math.round((p.totalFrames / p.fps) * 100) / 100
							}
						};
					}
					return c;
				});
				const readyCount = enrichedComps.filter((c) => Boolean(c.deliveryReadiness?.ok)).length;
				const masteredCount = enrichedComps.filter((c) => Boolean(c.broadcastMaster?.profileCurrent)).length;
				return {
					layer1: `Master preflight (${enrichedComps.length} show(s), rev ${plan.revision ?? 0}): ${masteredCount} mastered, ${readyCount} delivery-ready.`,
					data: {
						revision: plan.revision ?? null,
						programming: plan.programming ?? null,
						comps: enrichedComps,
						...(dryRun ? { dryRun } : {}),
						...(showrunnerPlaylist ? { showrunnerPlaylist } : {})
					}
				};
			}
		}),

		makeAction({
			name: 'master_render_queue_status',
			family: 'master',
			description:
				'Inspect the FFmpeg compilation render & mastering queue (`GET /render-queue`) or detailed progress/logs for a specific render job (`GET /render-job?log=`).',
			authorityTier: 'read',
			schema: z.object({
				log: z.string().max(300).optional()
			}),
			async execute(args, ctx) {
				if (args.log?.trim()) {
					const data = await callCompilerEngine<{
						status?: string;
						detail?: string | null;
						progress?: {
							currentComp?: string | null;
							renderedComps?: string[];
							masteredComps?: string[];
							failedComps?: string[];
						};
					}>(ctx, `render-job?log=${encodeURIComponent(args.log.trim())}`);
					const prog = data.progress;
					const progSummary = prog
						? ` (rendered=${prog.renderedComps?.length ?? 0}, mastered=${prog.masteredComps?.length ?? 0}${prog.currentComp && data.status === 'running' ? `, current=${prog.currentComp}` : ''}${(prog.failedComps?.length ?? 0) > 0 ? `, failed=${prog.failedComps!.join(',')}` : ''})`
						: '';
					return {
						layer1: `Render job ${args.log}: status=${data.status ?? 'unknown'}${progSummary}.`,
						data
					};
				}
				const data = await callCompilerEngine<{ jobs?: Array<Record<string, any>> }>(
					ctx,
					'render-queue'
				);
				const jobs = Array.isArray(data.jobs) ? data.jobs : [];
				const running = jobs.filter((j) => j.status === 'running').length;
				return {
					layer1: `Render queue: ${running} running, ${jobs.length} total job(s).`,
					data: { runningCount: running, jobs }
				};
			}
		}),

		makeAction({
			name: 'master_start_render',
			family: 'master',
			description:
				'Start a native FFmpeg compilation render + mastering job (auto-resolves state revision & plan digests). Non-destructive; runs directly in Co-Drive and Autopilot modes.',
			authorityTier: 'codrive_safe',
			timeoutMs: 600_000,
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-master',
				itemId: args.comps[0],
				caption: `Starting ${args.purpose} render for ${args.comps.join(', ')}`
			}),
			approvalPrompt: async (args, ctx) => {
				const labels = await Promise.all(args.comps.map((id) => formatCompDisplayLabel(ctx, id)));
				return {
					title: `Start ${args.purpose === 'review' ? 'Review' : 'Broadcast'} Render`,
					question: `Start FFmpeg render${args.audio ? ' + audio mastering' : ''}${args.video ? ' + video re-encode' : ''} for ${labels.join(', ')}?`
				};
			},
			schema: z
				.object({
					comps: z.array(z.string().regex(/^comp-\d{2,6}$/u)).min(1).max(20),
					purpose: z.enum(['broadcast', 'review']).optional().default('broadcast'),
					audio: z.boolean().optional().default(true),
					video: z.boolean().optional().default(false),
					target: z.enum(['broadcast', 'publication']).optional().default('broadcast'),
					autoPublish: z.literal(false).default(false)
				})
				.strict(),
			async execute(args, ctx) {
				const collectPlanDigests = async () => {
					const [state, plan] = await Promise.all([
						callCompilerEngine<{ revision: number }>(ctx, 'state'),
						callCompilerEngine<{ comps?: Array<Record<string, any>> }>(ctx, 'plan')
					]);
					const planById = new Map<string, any>(
						(plan.comps ?? []).map((p) => [String(p.compId), p])
					);
					const expectedDigests: Record<string, string> = {};
					for (const compId of args.comps) {
						const digest = planById.get(compId)?.plan?.digest;
						if (typeof digest !== 'string' || !/^[a-f0-9]{64}$/u.test(digest)) {
							throw new Error(`No valid render plan digest available for ${compId}.`);
						}
						expectedDigests[compId] = digest;
					}
					return { revision: state.revision, expectedDigests };
				};
				const initial = await collectPlanDigests();
				const submitRender = (revision: number, expectedDigests: Record<string, string>) =>
					callCompilerEngine(ctx, 'render', {
						method: 'POST',
						body: JSON.stringify({
							comps: args.comps,
							revision,
							expectedDigests,
							purpose: args.purpose,
							audio: args.audio,
							video: args.video,
							target: args.target,
							autoPublish: false
						})
					});
				let data: Record<string, any>;
				try {
					data = await submitRender(initial.revision, initial.expectedDigests);
				} catch (error) {
					const typed = error as { status?: number; code?: string };
					if (typed.status === 409 && typed.code === 'render_plan_changed') {
						// Hydration can update a cached clip's sha256 without changing compilation order.
						// Retry once ONLY when state.revision is unchanged so concurrent operator edits still block.
						const refreshed = await collectPlanDigests();
						if (refreshed.revision === initial.revision) {
							data = await submitRender(refreshed.revision, refreshed.expectedDigests);
						} else {
							throw error;
						}
					} else {
						throw error;
					}
				}
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'master' }
				});
				return {
					layer1: data.started
						? `Started ${args.purpose} render for ${args.comps.join(', ')}${data.log ? ` (log: ${data.log})` : ''}.`
						: `Render already current for ${args.comps.join(', ')}.`,
					data
				};
			}
		}),

		makeAction({
			name: 'master_prepare_delivery_package',
			family: 'master',
			description:
				'Build the verified broadcast delivery package (playlist CSV, cues and custody manifest) for a mastered compilation. Non-destructive; runs directly in Co-Drive and Autopilot modes.',
			authorityTier: 'codrive_safe',
			timeoutMs: 600_000,
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-master',
				itemId: args.compId,
				caption: `Preparing delivery package for ${args.compId}`
			}),
			approvalPrompt: async (args, ctx) => {
				const label = await formatCompDisplayLabel(ctx, args.compId);
				return {
					title: `Prepare Delivery Package — ${label}`,
					question: `Prepare the broadcast delivery package for ${label}?`
				};
			},
			schema: z
				.object({
					compId: z.string().regex(/^comp-\d{2,6}$/u),
					syncBrandedLibrary: z.literal(false).default(false)
				})
				.strict(),
			async execute(args, ctx) {
				const [state, plan] = await Promise.all([
					callCompilerEngine<{ revision: number }>(ctx, 'state'),
					callCompilerEngine<{ comps?: Array<Record<string, any>> }>(ctx, 'plan')
				]);
				const planEntry = (plan.comps ?? []).find((p) => p.compId === args.compId);
				const expectedDigest = planEntry?.plan?.digest;
				if (typeof expectedDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(expectedDigest)) {
					throw new Error(`No valid plan digest available for ${args.compId}.`);
				}
				const data = await callCompilerEngine(ctx, 'delivery-package', {
					method: 'POST',
					body: JSON.stringify({
						compId: args.compId,
						revision: state.revision,
						expectedDigest,
						syncBrandedLibrary: args.syncBrandedLibrary
					})
				});
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'master', compId: args.compId }
				});
				return {
					layer1: `Prepared broadcast delivery package for ${args.compId} (rev ${state.revision}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'master_export_compilation',
			family: 'master',
			description:
				'Export one or more rendered/mastered Show Compiler MP4 compilations to a user folder (Desktop, Movies, Downloads, or Studio artifacts) with clean slugified filenames, and optionally open them in QuickTime Player on macOS.',
			authorityTier: 'codrive_safe',
			drivesUi: false,
			schema: z
				.object({
					comps: z.array(z.string().regex(/^comp-\d{2,6}$/u)).min(1).max(20),
					destinationDir: z.string().trim().min(1).max(512),
					preferMastered: z.boolean().optional().default(true),
					target: z.enum(['broadcast', 'publication']).optional().default('broadcast'),
					openInQuickTime: z.boolean().optional().default(false)
				})
				.strict(),
			async execute(args, ctx) {
				const home = homedir();
				const expandedDest = args.destinationDir.startsWith('~/')
					? join(home, args.destinationDir.slice(2))
					: args.destinationDir;
				const destDir = resolve(expandedDest);
				const artifactRoot = resolve(resolveArtifactRoot(ctx.runtimeEnv ?? {}));
				const canonicalizeExisting = (target: string): string => {
					const abs = resolve(target);
					let cursor = abs;
					for (;;) {
						try {
							return realpathSync(cursor);
						} catch {
							const parent = dirname(cursor);
							if (parent === cursor) return abs;
							cursor = parent;
						}
					}
				};
				const allowedRoots = [
					resolve(home, 'Desktop'),
					resolve(home, 'Movies'),
					resolve(home, 'Downloads'),
					artifactRoot
				].map((root) => {
					try {
						return realpathSync(root);
					} catch {
						return root;
					}
				});
				const isInsideAllowed = (candidate: string) =>
					allowedRoots.some((root) => candidate === root || candidate.startsWith(`${root}${sep}`));
				const lexicalAllowed = [
					resolve(home, 'Desktop'),
					resolve(home, 'Movies'),
					resolve(home, 'Downloads'),
					artifactRoot
				].some((root) => destDir === root || destDir.startsWith(`${root}${sep}`));
				const ancestorCanonical = canonicalizeExisting(destDir);
				if (!lexicalAllowed || !isInsideAllowed(ancestorCanonical)) {
					throw new Error(
						`Export destination must be inside Desktop, Movies, Downloads, or Studio artifacts (${destDir}).`
					);
				}
				mkdirSync(destDir, { recursive: true });
				const realDestDir = realpathSync(destDir);
				if (!isInsideAllowed(realDestDir)) {
					throw new Error(
						`Export destination symlink escapes allowed roots (${destDir}).`
					);
				}
				const state = await callCompilerEngine<{ comps?: Array<Record<string, any>> }>(ctx, 'state');
				const compById = new Map<string, Record<string, any>>(
					(state.comps ?? []).map((c) => [String(c.id), c])
				);
				const draftsRoot = join(artifactRoot, 'dj-sets-drafts-v2');
				const suffix = args.target === 'publication' ? 'mastered' : 'mastered-broadcast';
				const exported: Array<{
					compId: string;
					title: string;
					sourcePath: string;
					exportPath: string;
					bytes: number;
					mastered: boolean;
				}> = [];
				for (let i = 0; i < args.comps.length; i += 1) {
					const compId = args.comps[i];
					const comp = compById.get(compId);
					const title = String(comp?.title || comp?.name || compId);
					const compDir = join(draftsRoot, compId);
					const masterPath = join(compDir, `dj-sets-${compId}-${suffix}.mp4`);
					const draftPath = join(compDir, `dj-sets-${compId}-v2.mp4`);
					const sourcePath =
						args.preferMastered && existsSync(masterPath)
							? masterPath
							: existsSync(draftPath)
								? draftPath
								: null;
					if (!sourcePath) {
						throw new Error(`No rendered MP4 found for ${compId}. Run master_start_render first.`);
					}
					const slug = title
						.replace(/[^a-zA-Z0-9]+/gu, '-')
						.replace(/^-+|-+$/gu, '')
						.slice(0, 72);
					const fileName = `${String(i + 1).padStart(2, '0')}-${compId}-${slug || 'compilation'}.mp4`;
					const exportPath = join(realDestDir, fileName);
					await copyFile(sourcePath, exportPath);
					const info = statSync(exportPath);
					exported.push({
						compId,
						title,
						sourcePath,
						exportPath,
						bytes: info.size,
						mastered: sourcePath === masterPath
					});
				}
				let openedQuickTime = false;
				if (args.openInQuickTime && process.platform === 'darwin' && exported.length > 0) {
					const execFileAsync = promisify(execFile);
					await execFileAsync('open', [
						'-a',
						'QuickTime Player',
						...exported.map((entry) => entry.exportPath)
					]);
					openedQuickTime = true;
				}
				return {
					layer1: `Exported ${exported.length} compilation(s) to ${destDir}${openedQuickTime ? ' and opened in QuickTime Player' : ''}.`,
					data: { destinationDir: destDir, exported, openedQuickTime }
				};
			}
		}),

		makeAction({
			name: 'master_broadcast_publish',
			family: 'master',
			description:
				'Upload a mastered compilation to Showrunner for HLS encoding. Confirm channel attachment separately in Studio.',
			authorityTier: 'operator_confirm',
			timeoutMs: 600_000,
			drivesUi: true,
			spotlightTarget: (args) => ({
				target: 'station-master',
				itemId: args.compId,
				caption: `Uploading ${args.compId} to Showrunner`
			}),
			approvalPrompt: async (args, ctx) => {
				const label = await formatCompDisplayLabel(ctx, args.compId);
				return {
					title: `Upload ${label} to Showrunner`,
					question: `Upload mastered wheel ${label} and encode HLS? Choose a channel separately in Studio.`
				};
			},
			schema: z
				.object({
					action: z.literal('publish').default('publish'),
					compId: z.string().regex(/^comp-\d{2,6}$/u),
					description: z.string().max(1000).optional(),
					publishToBroadcaster: z.literal(false).default(false),
					syncBrandedLibrary: z.literal(false).default(false)
				})
				.strict(),
			async execute(args, ctx) {
				const [state, plan] = await Promise.all([
					callCompilerEngine<{ revision: number }>(ctx, 'state'),
					callCompilerEngine<{ comps?: Array<Record<string, any>> }>(ctx, 'plan')
				]);
				const expectedDigest = plan.comps?.find(p => p.compId === args.compId)?.plan?.digest;
				const data = await callCompilerEngine(ctx, 'broadcast/publish', {
					method: 'POST',
					body: JSON.stringify({
						compId: args.compId,
						revision: state.revision,
						expectedDigest,
						description: args.description,
						publishToBroadcaster: false,
						syncBrandedLibrary: false
					})
				});
				const layer1 = `Started Showrunner upload for ${args.compId}. Confirm a channel in Studio once HLS is ready.`;
				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'master', compId: args.compId }
				});
				return { layer1, data };
			}
		}),

		// ────────────────────────────────────────────────────────────────────────
		// 7. SETTINGS, STORAGE LOCATIONS, DISK HYGIENE & PROVIDERS
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'settings_system_status',
			family: 'settings',
			description:
				'Inspect configured storage locations, discovered mounted volumes (USB/NAS), local disk usage & hygiene stats, optional dry-run sweep preview, and configured AI/video/research provider status.',
			authorityTier: 'read',
			schema: z.object({
				includeDryRunSweep: z.boolean().optional().default(false)
			}),
			async execute(args, { runtimeEnv }) {
				const mounts = await readMountTableAsync();
				const providerService = createProviderSettingsService({
					root: join(process.cwd(), '.media-studio', 'provider-settings'),
					environment: runtimeEnv
				});
				const [locations, discoveredVolumes, providers] = await Promise.all([
					listStorageLocationStatusesAsync(mounts),
					discoverMountedVolumesAsync(mounts),
					providerService.view().catch(() => null)
				]);
				const autopilot = getShowrunnerAutopilot();
				const diskUsage = autopilot.getDiskUsage();
				const dryRunSweep = args.includeDryRunSweep ? autopilot.runDiskSweep(true) : undefined;
				const onlineCount = locations.filter((l) => l.online).length;
				const configuredProviders = (providers?.providers ?? []).filter((p) => p.configured).length;
				return {
					layer1: `System status: ${onlineCount}/${locations.length} storage location(s) online, ${discoveredVolumes.length} mounted volume(s), ${configuredProviders} configured provider(s).`,
					data: {
						locations,
						discoveredVolumes,
						rolesCatalog: STORAGE_ROLE_CATALOG,
						workingStorage: await workingStorageStatus(),
						diskUsage,
						...(dryRunSweep ? { dryRunSweep } : {}),
						providers
					}
				};
			}
		}),

		makeAction({
			name: 'settings_storage_manage',
			family: 'settings',
			description:
				'Add, update, remove, or reconnect a local/external/NAS storage location (`media_library` or `published_archive`), automatically invalidating the external drive cache. Operator confirmed.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			drivesUi: true,
			spotlightTarget: () => ({ target: 'station-settings', caption: 'Updating storage locations' }),
			approvalPrompt: (args) => ({
				title: `Storage Location: ${args.action}`,
				question: `${args.action[0].toUpperCase()}${args.action.slice(1)} storage location ${args.label || args.path || args.id || '(unspecified)'}?`
			}),
			schema: z.object({
				action: z.enum(['add', 'update', 'remove', 'reconnect']),
				id: z.string().max(160).optional(),
				label: z.string().max(160).optional(),
				path: z.string().max(4096).optional(),
				kind: z.enum(['local', 'external', 'nas']).optional(),
				smbUrl: z.string().max(500).nullable().optional(),
				roles: z.array(z.enum(['media_library', 'published_archive'])).optional(),
				enabled: z.boolean().optional(),
				maxScanDepth: z.number().int().min(1).max(10).optional()
			}),
			async execute(args, { hub, agentId, agentLabel }) {
				let layer1: string;
				let data: Record<string, unknown>;
				if (args.action === 'add') {
					if (!args.path?.trim()) throw new Error('path is required to add a storage location.');
					const res = addOrUpdateStorageLocation({
						id: args.id,
						label: args.label,
						path: args.path,
						kind: args.kind as StorageKind | undefined,
						smbUrl: args.smbUrl ?? null,
						roles: args.roles as StorageRole[] | undefined,
						enabled: args.enabled ?? true,
						maxScanDepth: args.maxScanDepth
					});
					if (!res.ok) throw new Error(res.error);
					layer1 = `Added storage location "${res.location.label}" (${res.location.path}).`;
					data = { location: res.location };
				} else if (args.action === 'update') {
					if (!args.id?.trim()) throw new Error('id is required to update a storage location.');
					const res = updateStorageLocationById(args.id.trim(), {
						...(args.label !== undefined ? { label: args.label } : {}),
						...(args.kind !== undefined ? { kind: args.kind as StorageKind } : {}),
						...(args.smbUrl !== undefined ? { smbUrl: args.smbUrl } : {}),
						...(args.roles !== undefined ? { roles: args.roles as StorageRole[] } : {}),
						...(args.enabled !== undefined ? { enabled: args.enabled } : {}),
						...(args.maxScanDepth !== undefined ? { maxScanDepth: args.maxScanDepth } : {})
					});
					if (!res.ok) throw new Error(res.error);
					layer1 = `Updated storage location "${res.location.label}".`;
					data = { location: res.location };
				} else if (args.action === 'remove') {
					if (!args.id?.trim()) throw new Error('id is required to remove a storage location.');
					const res = removeStorageLocationById(args.id.trim());
					if (res.error) throw new Error(res.error);
					layer1 = res.removed
						? `Removed storage location ${args.id}.`
						: `Storage location ${args.id} was not found.`;
					data = { removed: res.removed };
				} else {
					if (!args.id?.trim()) throw new Error('id is required to reconnect a NAS storage location.');
					const res = await reconnectNasStorageLocation(args.id.trim());
					if (!res.ok) throw new Error(res.message || 'NAS reconnect failed.');
					layer1 = res.message || `Reconnected NAS storage location ${args.id}.`;
					data = res as unknown as Record<string, unknown>;
				}
				invalidateExternalDriveCache();
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'settings' }
				});
				return { layer1, data };
			}
		}),

		makeAction({
			name: 'settings_disk_hygiene_sweep',
			family: 'settings',
			description:
				'Run the studio disk hygiene sweep to archive & prune eligible published broadcast wheels and trim local branded video cache (operator confirmed).',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			drivesUi: true,
			spotlightTarget: () => ({ target: 'station-settings', caption: 'Running disk hygiene sweep' }),
			approvalPrompt: (args) => ({
				title: args.dryRun ? 'Preview Disk Hygiene Sweep' : 'Run Disk Hygiene Sweep',
				question: args.dryRun
					? 'Run a non-destructive dry-run disk hygiene sweep preview?'
					: 'Archive & prune eligible published broadcast wheels and enforce local branded cache limits now?'
			}),
			schema: z
				.object({
					dryRun: z.boolean().optional().default(false)
				})
				.strict(),
			async execute(args, { hub, agentId, agentLabel }) {
				const autopilot = getShowrunnerAutopilot();
				const sweep = autopilot.runDiskSweep(args.dryRun);
				const diskUsage = autopilot.getDiskUsage();
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: { station: 'settings' }
				});
				const reclaimedMb = Math.round((sweep.freedBytes / (1024 * 1024)) * 10) / 10;
				return {
					layer1: `${args.dryRun ? 'Dry-run disk' : 'Disk'} hygiene sweep: ${reclaimedMb} MB ${args.dryRun ? 'reclaimable' : 'reclaimed'} (${sweep.publishedWheelsPruned.length} wheel(s), ${sweep.brandedCacheEvicted} branded clip(s)).`,
					data: { sweep, diskUsage }
				};
			}
		}),

		makeAction({
			name: 'settings_provider_test',
			family: 'settings',
			description:
				'Test live read-only credential connectivity for a configured video, AI, or research provider (fal, runway, kling, replicate, comfy, openrouter, anthropic, openai, exa, jina, voyage).',
			authorityTier: 'codrive_safe',
			schema: z.object({
				providerId: z.enum([
					'fal',
					'runway',
					'kling',
					'replicate',
					'comfy',
					'openrouter',
					'anthropic',
					'openai',
					'exa',
					'jina',
					'voyage'
				])
			}),
			async execute(args, { runtimeEnv }) {
				const svc = createProviderSettingsService({
					root: join(process.cwd(), '.media-studio', 'provider-settings'),
					environment: runtimeEnv
				});
				const view = await svc.test(args.providerId);
				const tested = view.providers.find((p) => p.id === args.providerId);
				return {
					layer1: `Provider ${args.providerId} test: ${tested?.status ?? 'unknown'}${tested?.message ? ` — ${tested.message}` : ''}.`,
					data: { provider: tested ?? null, revision: view.revision }
				};
			}
		}),

		// ────────────────────────────────────────────────────────────────────────
		// 8. END-TO-END WORKFLOW MACROS
		// ────────────────────────────────────────────────────────────────────────
		makeAction({
			name: 'studio_workflow_triage_uploads',
			family: 'workflow',
			description:
				'End-to-end incoming uploads triage macro: poll Showrunner, run local QC on unanalyzed clips, sync creator attribution handles, validate against SIGNAL, sync local Show Compiler catalog, refresh Branding UI, and return exact SHAs ready for approval/rebrand.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
			spotlightTarget: () => ({ target: 'station-branding', caption: 'Triaging incoming uploads' }),
			schema: z.object({
				pollShowrunner: z.boolean().optional().default(true),
				analyzeQc: z.boolean().optional().default(true),
				syncHandles: z.boolean().optional().default(true),
				validateSignal: z.boolean().optional().default(true),
				syncCompilerCatalog: z.boolean().optional().default(true)
			}),
			async execute(args, ctx) {
				const warnings: string[] = [];
				let polled = false;
				if (args.pollShowrunner) {
					try {
						const safeCodriveOnly = ctx.hub.getDrivingState().drivingMode === 'codrive';
						await getShowrunnerAutopilot().pollNow(
							'manual',
							safeCodriveOnly ? { safeCodriveOnly: true } : undefined
						);
						polled = true;
					} catch (err) {
						warnings.push(`pollNow: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				const initialList = listBrandingReviews(ctx.runtimeEnv);
				const unanalyzedShas = initialList.items
					.filter((it) => !it.isTest && !it.probeError && !it.analysis)
					.map((it) => it.sourceSha256);

				let qcResult: {
					analyzedCount: number;
					cachedCount: number;
					warnings: Array<{ fileName: string; message: string }>;
				} | null = null;
				if (args.analyzeQc && unanalyzedShas.length > 0 && !ctx.signal.aborted) {
					try {
						const res = await analyzeBrandingReviews(ctx.runtimeEnv, unanalyzedShas, false);
						qcResult = {
							analyzedCount: res.analyzedCount,
							cachedCount: res.cachedCount,
							warnings: res.warnings
						};
					} catch (err) {
						warnings.push(`analyzeQc: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				let handleSync: Awaited<ReturnType<typeof syncAllCreatorAttributions>> | null = null;
				if (args.syncHandles && !ctx.signal.aborted) {
					try {
						handleSync = await syncAllCreatorAttributions(ctx.runtimeEnv);
					} catch (err) {
						warnings.push(`syncHandles: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				let signalSummary: Record<string, unknown> | null = null;
				if (args.validateSignal && !ctx.signal.aborted) {
					try {
						const validated = await validateBrandingReviews(ctx.runtimeEnv);
						signalSummary = validated.summary as unknown as Record<string, unknown>;
					} catch (err) {
						warnings.push(`validateSignal: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				let compilerSync: Record<string, unknown> | null = null;
				if (args.syncCompilerCatalog && !ctx.signal.aborted) {
					try {
						compilerSync = await callCompilerEngine(ctx, 'sync-local', { method: 'POST' });
					} catch (err) {
						warnings.push(`syncCompilerCatalog: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				const finalList = listBrandingReviews(ctx.runtimeEnv);
				const realItems = finalList.items.filter((it) => !it.isTest);
				const flaggedShas: string[] = [];
				const missingHandleShas: string[] = [];
				const readyToApproveShas: string[] = [];
				const readyToRebrandShas: string[] = [];

				for (const it of realItems) {
					const isFlagged = Boolean(
						it.probeError ||
							it.contextFlags?.length ||
							it.analysis?.safetyStatus === 'needs_review' ||
							it.analysis?.safetyStatus === 'blocked'
					);
					if (isFlagged) flaggedShas.push(it.sourceSha256);
					if (!it.label.handle.trim()) missingHandleShas.push(it.sourceSha256);
					if (it.decision === 'approved' && !it.brandedPath) {
						readyToRebrandShas.push(it.sourceSha256);
					} else if (!isFlagged && it.label.handle.trim() && it.decision !== 'approved' && it.decision !== 'held') {
						readyToApproveShas.push(it.sourceSha256);
					}
				}

				ctx.hub.dispatchUiCommand({
					agentId: ctx.agentId,
					agentLabel: ctx.agentLabel,
					type: 'refresh_station',
					payload: { station: 'branding' }
				});

				return {
					layer1: `Triage complete: ${readyToApproveShas.length} ready to approve, ${readyToRebrandShas.length} ready to re-brand, ${missingHandleShas.length} missing handles, ${flaggedShas.length} flagged.`,
					data: {
						polled,
						qcResult,
						handleSync,
						signalSummary,
						compilerSync,
						summary: finalList.summary,
						readyToApproveShas,
						readyToRebrandShas,
						missingHandleShas,
						flaggedShas,
						warnings
					}
				};
			}
		}),

		makeAction({
			name: 'studio_workflow_point_and_fix',
			family: 'workflow',
			description:
				'Navigate, spotlight an item and optionally control playback or apply one fix. Submit brandingFix and compilerFix separately. For compilerFix pass expectedRevision from compiler_corrections_manage get and a nonempty patch.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
			schema: z
				.object({
					station: z.enum(['inbox', 'branding', 'compiler', 'master', 'signal', 'settings']),
					selectItemId: z.string().max(200).optional(),
					spotlightTarget: z.string().max(120).optional(),
					caption: z.string().trim().min(1).max(140),
					playerControl: z
						.object({
							action: z.enum(['play', 'pause', 'intro', 'outro', 'seek', 'variant']),
							seconds: z.number().finite().min(-3600).max(14400).optional(),
							variant: z.enum(['branded', 'original']).optional()
						})
						.optional(),
					brandingFix: z
						.object({
							sourceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
							title: z.string().trim().min(1).max(200).optional(),
							artist: z.string().trim().min(1).max(200).optional(),
							handle: z.string().max(160).optional(),
							template: z
								.enum(['collection-standard', 'short-episodic', 'music-video', 'bumper'])
								.optional(),
							isPremiere: z.boolean().optional(),
							decision: z.enum(BRANDING_DECISIONS).optional(),
							note: z.string().max(2000).optional()
						})
						.optional(),
					compilerFix: z
						.strictObject({
							itemId: z.string().trim().min(1).max(4096),
							expectedRevision: correctionsRevision,
							patch: pointCorrection
						})
						.optional()
				})
				.refine((args) => !(args.brandingFix && args.compilerFix), {
					message: 'Submit brandingFix and compilerFix separately. They use independent stores.'
				}),
			async execute(args, ctx) {
				const { hub, agentId, agentLabel } = ctx;
				// Fence the correction before navigation, selection, playback or cursor movement.
				const fix = args.compilerFix;
				const savedCompilerFix = fix
					? await saveAgentCorrection(ctx, fix.itemId, fix.expectedRevision, fix.patch)
					: null;
				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'navigate_station',
					payload: { station: args.station }
				});
				if (args.selectItemId) {
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'select_item',
						payload: { station: args.station, itemId: args.selectItemId }
					});
				}
				const cursor = hub.setAgentCursor({
					agentId,
					agentLabel,
					target: args.spotlightTarget ?? null,
					itemId: args.selectItemId ?? null,
					caption: args.caption,
					ttlMs: 8_000
				});
				if (args.playerControl) {
					hub.dispatchUiCommand({
						agentId,
						agentLabel,
						type: 'player_control',
						payload: {
							action: args.playerControl.action,
							...(args.playerControl.seconds !== undefined
								? { seconds: args.playerControl.seconds }
								: {}),
							...(args.playerControl.variant ? { variant: args.playerControl.variant } : {})
						}
					});
				}

				let savedBranding: Record<string, unknown> | null = null;
				if (args.brandingFix) {
					const bf = args.brandingFix;
					const list = listBrandingReviews(ctx.runtimeEnv);
					const current = list.items.find((i) => i.sourceSha256 === bf.sourceSha256);
					if (!current) throw new Error(`Video ${bf.sourceSha256} not found in intake.`);
					let normalizedHandle = current.label.handle;
					let platform = current.label.platform || 'X';
					if (bf.handle !== undefined) {
						if (bf.handle.trim() === '') {
							normalizedHandle = '';
						} else {
							const norm = normalizeAttributionHandle(bf.handle, platform);
							if (!norm) throw new Error(`Invalid attribution handle: ${bf.handle}`);
							normalizedHandle = norm.handle;
							platform = norm.platform;
						}
					}
					const saved = saveBrandingReview(ctx.runtimeEnv, {
						sourceSha256: current.sourceSha256,
						sourcePath: current.filePath,
						title: bf.title ?? current.label.title,
						artist: bf.artist ?? current.label.artist,
						handle: normalizedHandle,
						platform,
						template: bf.template ?? current.label.template ?? 'collection-standard',
						...(bf.isPremiere !== undefined ? { isPremiere: bf.isPremiere } : {}),
						decision: bf.decision ?? current.decision,
						note: bf.note ?? current.note,
						reviewerName: agentLabel,
						expectedUpdatedAt: current.updatedAt
					});
					savedBranding = projectBrandingReviewRecord(saved) as unknown as Record<string, unknown>;
				}

				hub.dispatchUiCommand({
					agentId,
					agentLabel,
					type: 'refresh_station',
					payload: {
						station: args.station,
						...(args.selectItemId ? { selectItemId: args.selectItemId } : {})
					}
				});

				return {
					layer1: `Point-and-fix on ${args.station}${args.selectItemId ? ` (${args.selectItemId})` : ''}: "${args.caption}"${savedBranding ? ' · branding updated' : ''}${savedCompilerFix ? ' · compiler correction saved' : ''}.`,
					data: {
						station: args.station,
						cursor,
						...(savedBranding ? { brandingFix: savedBranding } : {}),
						...(savedCompilerFix ? { compilerFix: savedCompilerFix } : {})
					}
				};
			}
		}),

		makeAction({
			name: 'studio_workflow_prep_broadcast',
			family: 'workflow',
			description:
				'End-to-end broadcast readiness macro: sync local catalog, analyze missing clips, compute (and optionally apply) transition suggestions, run plan/analytics/dry-run/channels/broadcast status/branded upload sync preflights, optionally navigate to Master & Deliver, and return a clean Go/No-Go checklist.',
			authorityTier: 'codrive_safe',
			drivesUi: true,
			timeoutMs: 120_000,
			spotlightTarget: (args) => ({
				target: 'station-master',
				itemId: args.compId,
				caption: `Preparing broadcast checklist for ${args.compId}`
			}),
			schema: z.object({
				compId: z.string().regex(/^comp-\d{2,6}$/u),
				syncLocal: z.boolean().optional().default(true),
				analyzeMissing: z.boolean().optional().default(true),
				applySuggestedTransitions: z.boolean().optional().default(false),
				navigateToMaster: z.boolean().optional().default(true)
			}),
			async execute(args, ctx) {
				const blockers: string[] = [];
				const advisories: string[] = [];
				const nextRecommendedActions: string[] = [];

				let localSync: Record<string, unknown> | null = null;
				if (args.syncLocal) {
					try {
						localSync = await callCompilerEngine(ctx, 'sync-local', { method: 'POST' });
					} catch (err) {
						advisories.push(`sync-local skipped: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				let analysis: Record<string, unknown> | null = null;
				if (args.analyzeMissing && !ctx.signal.aborted) {
					try {
						analysis = await callCompilerEngine(ctx, 'analyze-intelligence', {
							method: 'POST',
							body: JSON.stringify({ compId: args.compId, force: false })
						});
					} catch (err) {
						advisories.push(`analyze-intelligence: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				let transitionSuggestions: Record<string, any> | null = null;
				let appliedTransitionCount = 0;
				if (!ctx.signal.aborted) {
					try {
						transitionSuggestions = await callCompilerEngine(
							ctx,
							`transition-suggestions?compId=${encodeURIComponent(args.compId)}`
						);
						if (
							args.applySuggestedTransitions &&
							Array.isArray(transitionSuggestions?.suggestions) &&
							transitionSuggestions.suggestions.length > 0
						) {
							const state = await callCompilerEngine<{
								revision: number;
								comps: Array<Record<string, any>>;
							}>(ctx, 'state');
							const comp = (state.comps ?? []).find((c) => c.id === args.compId);
							if (comp) {
								const items: Array<Record<string, any>> = Array.isArray(comp.items)
									? comp.items.map((it: any) => ({ ...it }))
									: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));
								for (const s of transitionSuggestions.suggestions) {
									if (items[s.index]) {
										items[s.index] = {
											...items[s.index],
											transitionToNext: { ...s.suggested, source: 'agent' }
										};
										appliedTransitionCount += 1;
									}
								}
								await callCompilerEngine(ctx, 'state', {
									method: 'PUT',
									body: JSON.stringify({
										revision: state.revision,
										updates: [{ before: comp, after: { ...comp, items } }]
									})
								});
							}
						}
					} catch (err) {
						advisories.push(`transitions: ${err instanceof Error ? err.message : String(err)}`);
					}
				}

				const [plan, analytics, dryRun, channels, broadcastStatus, brandedUploadSync] =
					await Promise.all([
						callCompilerEngine(ctx, 'plan').catch((err) => ({
							ok: false,
							error: err instanceof Error ? err.message : String(err)
						})),
						callCompilerEngine(ctx, `analytics?compId=${encodeURIComponent(args.compId)}`).catch(
							(err) => ({
								ok: false,
								error: err instanceof Error ? err.message : String(err)
							})
						),
						callCompilerEngine(ctx, 'render', {
							method: 'POST',
							body: JSON.stringify({ comps: [args.compId], dryRun: true, audio: true })
						}).catch((err) => ({
							ok: false,
							error: err instanceof Error ? err.message : String(err)
						})),
						callCompilerEngine(ctx, 'broadcast/channels').catch((err) => ({
							ok: false,
							channels: [],
							error: err instanceof Error ? err.message : String(err)
						})),
						callCompilerEngine(
							ctx,
							`broadcast/status?compId=${encodeURIComponent(args.compId)}&poll=1`
						).catch((err) => ({
							ok: false,
							records: {},
							error: err instanceof Error ? err.message : String(err)
						})),
						getShowrunnerBrandedUploadManager()
							.inspectSyncSummary(ctx.runtimeEnv)
							.catch(() => null)
					]);

				const planComp = Array.isArray((plan as any).comps)
					? (plan as any).comps.find((p: any) => p.compId === args.compId)
					: null;
				if (!planComp) {
					blockers.push(`Compilation ${args.compId} not found in Show Compiler plan.`);
				} else {
					if (planComp.refusal) {
						blockers.push(`Plan refused: ${planComp.refusal.message ?? planComp.refusal.code}`);
					}
					if (Array.isArray(planComp.technicalIssues) && planComp.technicalIssues.length > 0) {
						blockers.push(`${planComp.technicalIssues.length} technical source issue(s) found.`);
					}
					if (!planComp.deliveryReadiness?.ok) {
						const issueCount = (planComp.deliveryReadiness?.issues ?? []).length;
						advisories.push(`Delivery readiness reports ${issueCount} metadata/custody issue(s).`);
					}
					if (!planComp.broadcastMaster?.profileCurrent) {
						nextRecommendedActions.push(`Run master_start_render for ${args.compId}`);
					} else {
						nextRecommendedActions.push(`Run master_broadcast_publish for ${args.compId}`);
					}
				}

				if ((dryRun as any).ok === false) {
					blockers.push(`Render dry-run failed: ${(dryRun as any).error}`);
				}
				if (brandedUploadSync && brandedUploadSync.pendingUploadCount > 0) {
					advisories.push(
						`${brandedUploadSync.pendingUploadCount} approved branded video(s) still pending Showrunner library upload.`
					);
				}
				if (!Array.isArray((channels as any).channels) || (channels as any).channels.length === 0) {
					advisories.push('No broadcaster channels returned (verify Showrunner connection before publish).');
				}

				if (args.navigateToMaster) {
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'navigate_station',
						payload: { station: 'master' }
					});
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'select_item',
						payload: { station: 'master', itemId: args.compId }
					});
					ctx.hub.dispatchUiCommand({
						agentId: ctx.agentId,
						agentLabel: ctx.agentLabel,
						type: 'refresh_station',
						payload: { station: 'master', compId: args.compId }
					});
				}

				const go = blockers.length === 0;
				return {
					layer1: `Broadcast preflight for ${args.compId}: ${go ? 'GO' : 'NO-GO'} (${blockers.length} blocker(s), ${advisories.length} advisory item(s)).`,
					data: {
						compId: args.compId,
						go,
						blockers,
						advisories,
						nextRecommendedActions,
						localSync,
						analysis,
						transitionSuggestions,
						appliedTransitionCount,
						plan: planComp,
						analytics,
						dryRun,
						channels: (channels as any).channels ?? [],
						broadcastRecord: (broadcastStatus as any).records?.[args.compId] ?? null,
						brandedUploadSync
					}
				};
			}
		}),

		// =========================================================================
		// 9. CO-DRIVE SELF-EVOLUTION & DELIVERY PLANE (11 tools — family: self_dev)
		// =========================================================================

		makeAction({
			name: 'studio_dev_status',
			family: 'self_dev',
			description:
				'Inspect the Showrunner Media Studio git repository root, active branch/HEAD, isolated Co-Drive worktrees, GitHub CLI auth, desktop signing readiness, PR links, and detached self-update status.',
			authorityTier: 'read',
			schema: z.object({}).strict(),
			async execute(_args, ctx) {
				const data = await getSelfDevStatus(ctx.runtimeEnv);
				return {
					layer1: `Repo on ${data.activeBranch} (${data.headShort}) · ${data.worktrees.length} worktree(s) · gh=${data.ghAuthenticated ? 'ok' : 'unauth'} · signer=${data.signingReady ? 'ready' : 'missing'}${data.installStatus ? ` · update=${data.installStatus.phase}` : ''}`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_search_code',
			family: 'self_dev',
			description:
				'Search the Showrunner Media Studio codebase (or a specific Co-Drive worktree) with bounded git grep.',
			authorityTier: 'read',
			schema: z
				.object({
					query: z.string().min(1).max(200),
					workspaceSlug: z.string().min(2).max(49).optional(),
					pathPrefix: z.string().min(1).max(260).optional(),
					maxResults: z.number().int().min(1).max(80).optional()
				})
				.strict(),
			async execute(args, ctx) {
				const data = await searchSelfDevCode(args, ctx.runtimeEnv);
				return {
					layer1: `Found ${data.totalReturned} code match(es) for "${data.query}".`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_read_file',
			family: 'self_dev',
			description:
				'Read a line-bounded slice (max 400 lines) of a source file inside the repository or Co-Drive worktree. Blocks secrets and .env files.',
			authorityTier: 'read',
			schema: z
				.object({
					path: z.string().min(1).max(320),
					workspaceSlug: z.string().min(2).max(49).optional(),
					startLine: z.number().int().min(1).optional(),
					endLine: z.number().int().min(1).optional()
				})
				.strict(),
			async execute(args, ctx) {
				const data = await readSelfDevFile(args, ctx.runtimeEnv);
				return {
					layer1: `Read ${data.path} lines ${data.startLine}-${data.endLine} of ${data.totalLines}.`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_diff',
			family: 'self_dev',
			description:
				'Inspect git status, diff --stat, unified patch preview, and recent commits for an isolated Co-Drive worktree.',
			authorityTier: 'read',
			schema: z
				.object({
					workspaceSlug: z.string().min(2).max(49),
					baseRef: z.string().min(1).max(120).optional()
				})
				.strict(),
			async execute(args, ctx) {
				const data = await diffSelfDevWorkspace(args, ctx.runtimeEnv);
				return {
					layer1: `Diff for worktree "${data.workspaceSlug}" (${data.recentCommits.length} recent commit(s)).`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_checkout_workspace',
			family: 'self_dev',
			description:
				'Create or resume an isolated git worktree on branch codrive/<slug> without modifying the operator working tree or protected branches. Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			approvalPrompt(args) {
				return {
					title: `Checkout Worktree codrive/${args.slug}`,
					question: `Create or resume isolated git worktree "codrive/${args.slug}"${args.baseRef ? ` from ${args.baseRef}` : ''}?`
				};
			},
			schema: z
				.object({
					slug: z.string().min(2).max(49),
					baseRef: z.string().min(1).max(120).optional()
				})
				.strict(),
			async execute(args, ctx) {
				const data = await checkoutSelfDevWorkspace(args, ctx.runtimeEnv);
				return {
					layer1: `${data.reused ? 'Reused' : 'Checked out'} isolated worktree "${data.slug}" on ${data.branch} (${data.headSha.slice(0, 10)}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_apply_patch',
			family: 'self_dev',
			description:
				'Apply atomic exact-match edits or create SPDX-compliant files strictly inside an isolated Co-Drive worktree (codrive/<slug>). Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			approvalPrompt(args) {
				const count = (args.edits?.length ?? 0) + (args.createFiles?.length ?? 0);
				return {
					title: `Patch Worktree "${args.workspaceSlug}"`,
					question: `Apply ${count} edit/create operation(s) inside isolated worktree "codrive/${args.workspaceSlug}"?`
				};
			},
			schema: z
				.object({
					workspaceSlug: z.string().min(2).max(49),
					edits: z
						.array(
							z
								.object({
									path: z.string().min(1).max(320),
									target: z.string().min(1).max(40_000),
									replacement: z.string().max(40_000)
								})
								.strict()
						)
						.max(25)
						.optional(),
					createFiles: z
						.array(
							z
								.object({
									path: z.string().min(1).max(320),
									content: z.string().max(120_000),
									overwrite: z.boolean().optional()
								})
								.strict()
						)
						.max(10)
						.optional()
				})
				.strict(),
			async execute(args, ctx) {
				const data = await applySelfDevPatch(args, ctx.runtimeEnv);
				return {
					layer1: `Patched ${data.modifiedFiles.length} file(s) in worktree "${data.workspaceSlug}" (${data.branch}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_verify',
			family: 'self_dev',
			description:
				'Run the canonical 5-gate verification battery (svelte-check+tsc, eslint, design:tokens, license:check, vitest) in a Co-Drive worktree and record a verified tree receipt required before PR or install. Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			timeoutMs: 360_000,
			approvalPrompt(args) {
				return {
					title: `Verify Worktree "${args.workspaceSlug}"`,
					question: `Run the verification battery (check, eslint, design:tokens, license:check, vitest) inside worktree "codrive/${args.workspaceSlug}"?`
				};
			},
			schema: z
				.object({
					workspaceSlug: z.string().min(2).max(49),
					runFullUnitSuite: z.boolean().optional().default(false),
					testFiles: z.array(z.string().min(1).max(320)).max(25).optional()
				})
				.strict(),
			async execute(args, ctx) {
				const data = await verifySelfDevWorkspace(args, ctx.runtimeEnv);
				return {
					layer1: data.passed
						? `All 5 verification gates PASSED for "${args.workspaceSlug}" (${data.receipt.headSha.slice(0, 10)}).`
						: `Verification FAILED for "${args.workspaceSlug}" — inspect receipt.gates before committing or installing.`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_commit',
			family: 'self_dev',
			description:
				'Stage and commit changes inside an isolated Co-Drive worktree (codrive/<slug>) with a conventional commit message, preserving verified tree binding. Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			approvalPrompt(args) {
				return {
					title: `Commit Worktree "${args.workspaceSlug}"`,
					question: `Commit staged changes in worktree "codrive/${args.workspaceSlug}" with message "${args.message.slice(0, 100)}"?`
				};
			},
			schema: z
				.object({
					workspaceSlug: z.string().min(2).max(49),
					message: z.string().min(4).max(300)
				})
				.strict(),
			async execute(args, ctx) {
				const data = await commitSelfDevWorkspace(args, ctx.runtimeEnv);
				return {
					layer1: `Committed ${data.commitSha.slice(0, 10)} on ${data.branch}${data.verifiedForHead ? ' (verification binding preserved)' : ''}.`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_open_pr',
			family: 'self_dev',
			description:
				'Push a verified Co-Drive branch to origin and open (or update) a GitHub Pull Request to dev with verification evidence. Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			timeoutMs: 90_000,
			schema: z
				.object({
					workspaceSlug: z.string().min(2).max(49),
					title: z.string().min(4).max(180),
					body: z.string().min(8).max(8000),
					baseBranch: z.string().min(1).max(80).optional().default('dev'),
					draft: z.boolean().optional().default(false)
				})
				.strict(),
			approvalPrompt(args) {
				return {
					title: `Open Pull Request → ${args.baseBranch ?? 'dev'}`,
					question: `Push verified Co-Drive worktree "${args.workspaceSlug}" to GitHub and open PR "${args.title}" targeting ${args.baseBranch ?? 'dev'}?`
				};
			},
			async execute(args, ctx) {
				const data = await openSelfDevPullRequest(args, ctx.runtimeEnv);
				return {
					layer1: `${data.updatedExisting ? 'Updated' : 'Opened'} PR ${data.prUrl} (${data.branch} @ ${data.headSha.slice(0, 10)}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_install_update',
			family: 'self_dev',
			description:
				'Build, sign, install, relaunch, and health-verify a verified Co-Drive update to /Applications/Showrunner-MediaStudio.app via detached handoff with automatic backup rollback. Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			timeoutMs: 60_000,
			schema: z
				.object({
					workspaceSlug: z.string().min(2).max(49),
					dryRun: z.boolean().optional().default(false)
				})
				.strict(),
			approvalPrompt(args) {
				return {
					title: 'Install & Relaunch Showrunner Media Studio Update',
					question: `Pre-build, sign, install, and relaunch /Applications/Showrunner-MediaStudio.app from verified Co-Drive worktree "${args.workspaceSlug}"? (Automatic backup & health-probe rollback is armed.)`
				};
			},
			async execute(args, ctx) {
				const data = await launchSelfUpdateInstall(args, ctx.runtimeEnv);
				return {
					layer1: data.dryRun
						? `Dry-run install ready for "${data.slug}" (${data.headSha.slice(0, 10)}).`
						: `Launched detached self-update job ${data.jobId} from ${data.branch} (${data.headSha.slice(0, 10)}).`,
					data
				};
			}
		}),

		makeAction({
			name: 'studio_dev_rollback_update',
			family: 'self_dev',
			description:
				'Restore the most recent /Applications/Showrunner-MediaStudio.app.backup-* bundle and relaunch cleanly. Requires operator approval.',
			authorityTier: 'operator_confirm',
			alwaysConfirm: true,
			schema: z.object({}).strict(),
			approvalPrompt() {
				return {
					title: 'Rollback Desktop App Update',
					question: 'Stop Showrunner Media Studio, restore the most recent backup bundle in /Applications, and relaunch?'
				};
			},
			async execute(_args, ctx) {
				const data = await launchSelfUpdateRollback(ctx.runtimeEnv);
				return {
					layer1: `Launched detached rollback job ${data.jobId}.`,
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
	family: StudioActionDefinition['family'];
	authorityTier: AuthorityTier;
	description: string;
	inputSchema: Record<string, unknown>;
	annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean };
}> {
	return [...getStudioActionRegistry().values()].map((a) => ({
		name: a.name,
		family: a.family,
		authorityTier: a.authorityTier,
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
	if (ctx.grantedScopes && !scopeAllowsAuthorityTier(ctx.grantedScopes, action.authorityTier)) {
		const hub = ctx.hub ?? getAgentOsHub();
		const receiptId = coinReceiptId();
		const timestamp = new Date().toISOString();
		const driving = hub.getDrivingState();
		const neededScope = requiredScopeForTier(action.authorityTier);
		const msg = `OAuth token lacks required scope "${neededScope}" for ${name} (tier: ${action.authorityTier}). Re-authorize with "${neededScope}".`;
		const receipt: OaeiReceiptEnvelope = {
			receiptId,
			timestamp,
			agentId: ctx.agentId,
			agentLabel: ctx.agentLabel,
			transport: ctx.transport,
			tool: name,
			authorityTier: action.authorityTier,
			drivingMode: driving.drivingMode,
			status: 'refused',
			executionLatencyMs: 0,
			layer1: msg,
			layer2: {
				action: name,
				args:
					args && typeof args === 'object' && !Array.isArray(args)
						? (args as Record<string, unknown>)
						: {}
			},
			layer3: {
				receiptId,
				timestamp,
				agentId: ctx.agentId,
				authorityTier: action.authorityTier,
				drivingMode: driving.drivingMode,
				executionLatencyMs: 0,
				errorClass: 'oauth_insufficient_scope'
			}
		};
		hub.recordReceipt(receipt);
		return {
			ok: false,
			receipt,
			error: { code: 'oauth_insufficient_scope', message: msg }
		};
	}
	return action.invoke(args, ctx);
}
