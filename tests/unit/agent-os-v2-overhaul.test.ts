// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import {
	getStudioActionRegistry,
	invokeStudioAction,
	listStudioMcpTools
} from '../../src/lib/server/agent-os/action-registry';
import {
	compactToolResultForLlm,
	normalizeChatHistory,
	selectScopedToolsForTurn
} from '../../src/lib/server/agent-os/agent-backend';
import {
	AgentOsSessionHub,
	canonicalJsonStringify
} from '../../src/lib/server/agent-os/session-hub';
import { parseRenderLogProgress } from '../../scripts/dj-sets-job-evidence.mjs';
import { CatalogIntelligenceStore } from '../../src/lib/server/catalog-intelligence/store';
import { synthesizeDirectorDossier } from '../../src/lib/server/catalog-intelligence/deep-analyzer';
import {
	discoverSignalResearchGaps,
	findRelatedAcrossGraph,
	syncUnifiedKnowledgeGraph,
	unifiedKnowledgeSearch
} from '../../src/lib/server/catalog-intelligence/knowledge-graph-bridge';
import { createBetterSqliteD1 } from '../../packages/signal-core/src/d1-sqlite';
import { ensureSignalSchema } from '../../packages/signal-core/src/schema';

const tempDirs: string[] = [];
function makeDbPath(): string {
	const dir = mkdtempSync(join(tmpdir(), 'agent-os-v2-test-'));
	tempDirs.push(dir);
	return join(dir, 'agent-os.db');
}

afterEach(() => {
	for (const d of tempDirs.splice(0)) {
		rmSync(d, { recursive: true, force: true });
	}
});

describe('OAEI 2.0 & Agent OS Overhaul contracts', () => {
	it('exposes all 101 unique tools across all 9 studio families with Zod 4 io:input schemas', () => {
		const registry = getStudioActionRegistry();
		const mcpTools = listStudioMcpTools();
		expect(registry.size).toBe(101);
		expect(mcpTools).toHaveLength(101);
		expect(registry.has('compiler_clear_published_wheels')).toBe(true);
		expect(registry.has('studio_editorial_policy')).toBe(true);
		expect(registry.has('compiler_builder_pool')).toBe(true);
		expect(registry.has('showrunner_select')).toBe(true);
		expect(registry.has('showrunner_import_cubi_bridge')).toBe(true);

		const families = new Set([...registry.values()].map((t) => t.family));
		expect([...families].sort()).toEqual([
			'branding',
			'codrive',
			'compiler',
			'master',
			'self_dev',
			'settings',
			'showrunner',
			'signal',
			'workflow'
		]);

		// Zod 4 io:input regression guard: defaulted optional fields MUST NOT be required
		const getStateReq = (registry.get('studio_codrive_get_state')?.inputSchema.required ?? []) as string[];
		expect(getStateReq).not.toContain('includeHistory');

		const listReviewsReq = (registry.get('branding_list_reviews')?.inputSchema.required ?? []) as string[];
		expect(listReviewsReq).not.toContain('filter');
		expect(listReviewsReq).not.toContain('limit');

		const refineReq = (registry.get('compiler_refine_concept_v4')?.inputSchema.required ?? []) as string[];
		expect(refineReq).not.toContain('mode');
		expect(refineReq).not.toContain('preferFresh');
		expect(refineReq).not.toContain('challengersPerRound');
	});

	it('refuses agent attachment, inline publication and implicit branded sync paths', async () => {
		const hub = new AgentOsSessionHub(makeDbPath());
		try {
			hub.setDrivingMode('codrive');
			for (const [name, args] of [
				['master_broadcast_publish', { compId: 'comp-01', action: 'attach_channel', channelId: 'chosen' }],
				['master_broadcast_publish', { compId: 'comp-01', publishToBroadcaster: true }],
				['master_start_render', { comps: ['comp-01'], autoPublish: true }],
				['master_prepare_delivery_package', { compId: 'comp-01', syncBrandedLibrary: true }]
			] as const) {
				const res = await invokeStudioAction(name, args, {
					hub, agentId: 'test-agent', agentLabel: 'Test Agent', transport: 'http-mcp', runtimeEnv: {}
				});
				expect(res).toMatchObject({ ok: false, error: { code: 'invalid_request' } });
			}
		} finally {
			hub.close();
		}
	});

	it('enforces operator_confirm on destructive/high-impact actions including uploads to Showrunner', async () => {
		const registry = getStudioActionRegistry();
		const mustConfirm = [
			'master_broadcast_publish',
			'branding_start_rebrand',
			'branding_upload_to_showrunner',
			'compiler_delete_compilation',
			'signal_entity_merge_decide',
			'signal_approve_article',
			'signal_publish_issue',
			'settings_disk_hygiene_sweep',
			'studio_dev_open_pr',
			'studio_dev_install_update',
			'studio_dev_rollback_update'
		];
		for (const name of mustConfirm) {
			const tool = registry.get(name);
			expect(tool, `missing ${name}`).toBeDefined();
			expect(tool?.authorityTier, `${name} must be operator_confirm`).toBe('operator_confirm');
		}
		// Local rendering and staging do not grant authority to attach a channel.
		for (const name of [
			'master_start_render',
			'master_prepare_delivery_package'
		]) {
			const tool = registry.get(name);
			expect(tool, `missing ${name}`).toBeDefined();
			expect(tool?.authorityTier, `${name} should be codrive_safe`).toBe('codrive_safe');
		}

		// Verify compiler_manage_lineup no longer accepts 'delete'
		const manageSchema = registry.get('compiler_manage_lineup')?.inputSchema as Record<string, any>;
		const opEnum = manageSchema?.properties?.operation?.enum as string[];
		expect(opEnum).not.toContain('delete');
		expect(opEnum).toContain('rename');

		// Verify approvalPrompt produces descriptive (non-generic) title on compiler_delete_compilation
		const hub = new AgentOsSessionHub(makeDbPath());
		try {
			hub.setDrivingMode('codrive');
			const res = await invokeStudioAction(
				'compiler_delete_compilation',
				{ compId: 'comp-14' },
				{
					hub,
					agentId: 'test-agent',
					agentLabel: 'Test Agent',
					transport: 'http-mcp',
					runtimeEnv: {}
				}
			);
			expect(res.awaitingApproval).toBeDefined();
			expect(res.awaitingApproval?.title).not.toBe('Approve compiler_delete_compilation');
			expect(res.awaitingApproval?.question).toContain('comp-14');
		} finally {
			hub.close();
		}
	});

	it('scopes tools cleanly per station (<= 34) and expands on cross-station user intent', () => {
		const all = [...getStudioActionRegistry().values()];
		for (const station of ['inbox', 'branding', 'compiler', 'master', 'signal', 'settings']) {
			const scoped = selectScopedToolsForTurn(all, {
				station,
				userMessage: 'What is on screen right now?'
			});
			expect(scoped.length).toBeGreaterThanOrEqual(12);
			expect(scoped.length).toBeLessThanOrEqual(34);
			const names = new Set(scoped.map((t) => t.name));
			expect(names.has('studio_codrive_wait_signal')).toBe(false);
			expect(names.has('studio_codrive_say')).toBe(false);
			expect(names.has('studio_codrive_navigate')).toBe(true);
			expect(names.has('studio_workflow_triage_uploads')).toBe(true);
		}

		// Cross-station intent: while in branding, asking to publish wheel pulls master tools
		const cross = selectScopedToolsForTurn(all, {
			station: 'branding',
			userMessage: 'Preflight and publish the broadcast master wheel to channel'
		});
		expect(cross.some((t) => t.name === 'master_broadcast_publish')).toBe(true);
		expect(cross.length).toBeLessThanOrEqual(34);
	});

	it('persists drivingMode, signalsEnabled, pendingPrompts & consumed replay guards across hub restarts and survives corrupt chat JSON', () => {
		const dbPath = makeDbPath();
		const hub1 = new AgentOsSessionHub(dbPath);
		let promptId = '';
		try {
			hub1.setDrivingMode('observe');
			hub1.setSignalsEnabled(false);
			const card = hub1.createPrompt({
				kind: 'approval',
				agentId: 'agent-1',
				title: 'Approve delete',
				question: 'Delete comp-12?',
				actionName: 'compiler_delete_compilation',
				actionArgs: { compId: 'comp-12', extra: 1 },
				options: [
					{ id: 'approve', label: 'Approve', tone: 'primary' },
					{ id: 'reject', label: 'Skip', tone: 'neutral' }
				]
			});
			promptId = card.promptId;

			// Reject invalid optionId cleanly
			const badOpt = hub1.resolvePromptTransition(promptId, 'bogus_opt');
			expect(badOpt.transitioned).toBe(false);
			expect(badOpt.errorCode).toBe('invalid_prompt_option');
		} finally {
			hub1.close();
		}

		// Inject a corrupt receipt_json row directly into SQLite to verify row-safe hydration
		const rawDb = new Database(dbPath);
		rawDb
			.prepare(
				`INSERT INTO agent_os_chat (id, seq, sender, agent_id, agent_label, text, receipt_json, prompt_json, created_at)
				 VALUES ('chat_corrupt', 9999, 'agent', 'agent-1', 'Agent 1', 'corrupt row', '{not-json', '', ?)`
			)
			.run(new Date().toISOString());
		rawDb.close();

		// Restart hub from same DB
		const hub2 = new AgentOsSessionHub(dbPath);
		try {
			const snap = hub2.getSnapshot();
			expect(snap.drivingMode).toBe('observe');
			expect(snap.signalsEnabled).toBe(false);
			expect(snap.pendingPrompts.some((p) => p.promptId === promptId)).toBe(true);
			expect(snap.recentChat.some((c) => c.id === 'chat_corrupt')).toBe(true);

			// Approve and consume with reordered keys (canonicalJsonStringify)
			const ok = hub2.resolvePromptTransition(promptId, 'approve');
			expect(ok.transitioned).toBe(true);
			expect(
				hub2.consumeApprovedPrompt(
					promptId,
					'compiler_delete_compilation',
					{ extra: 1, compId: 'comp-12' },
					'agent-1'
				)
			).toBe(true);
			// Replay must fail
			expect(
				hub2.consumeApprovedPrompt(
					promptId,
					'compiler_delete_compilation',
					{ compId: 'comp-12', extra: 1 },
					'agent-1'
				)
			).toBe(false);
		} finally {
			hub2.close();
		}

		// Third restart: consumed prompt MUST NOT be replayable after restart
		const hub3 = new AgentOsSessionHub(dbPath);
		try {
			expect(
				hub3.consumeApprovedPrompt(
					promptId,
					'compiler_delete_compilation',
					{ compId: 'comp-12', extra: 1 },
					'agent-1'
				)
			).toBe(false);
		} finally {
			hub3.close();
		}
	});

	it('preserves all 5 station telemetry fields, cursor itemId, HUD auto-yield exemption, and turn mutex + abort', () => {
		const hub = new AgentOsSessionHub(makeDbPath());
		try {
			hub.ingestTelemetry({
				station: 'signal',
				subTab: 'flipper',
				activeCompId: 'comp-14',
				activeIssueNumber: 7,
				activeTopicId: 'topic-abc',
				activeSpreadId: 'spread-3',
				flipperSpreadIndex: 2
			});
			const t = hub.getSnapshot().telemetry;
			expect(t.activeCompId).toBe('comp-14');
			expect(t.activeIssueNumber).toBe(7);
			expect(t.activeTopicId).toBe('topic-abc');
			expect(t.activeSpreadId).toBe('spread-3');
			expect(t.flipperSpreadIndex).toBe(2);

			const cur = hub.setAgentCursor({
				agentId: 'a1',
				target: 'branding-queue-item',
				itemId: 'sha-123',
				caption: 'Inspecting clip'
			});
			expect(cur.itemId).toBe('sha-123');

			// Auto-yield exemption: clicking inside codrive-rail while agent is driving MUST NOT yield
			hub.touchAgent({ agentId: 'a1', label: 'A1', transport: 'http-mcp', status: 'driving' });
			hub.ingestTelemetry({
				gestures: [{ kind: 'click', station: 'branding', target: 'codrive-rail' }]
			});
			expect(hub.getDrivingState().wheelHeldByOperator).toBe(false);

			// Clicking a workspace target DOES auto-yield
			hub.ingestTelemetry({
				gestures: [{ kind: 'click', station: 'branding', target: 'branding-editor' }]
			});
			expect(hub.getDrivingState().wheelHeldByOperator).toBe(true);
			hub.resumeAgent();

			// Turn mutex + abort lifecycle
			const t1 = hub.beginTurn({
				mutexKey: 'internal',
				agentId: 'internal-gemini',
				agentLabel: 'Gemini',
				transport: 'internal-director',
				maxSteps: 5
			});
			expect(t1.ok).toBe(true);
			const t2 = hub.beginTurn({
				mutexKey: 'internal',
				agentId: 'internal-gemini',
				agentLabel: 'Gemini',
				transport: 'internal-director'
			});
			expect(t2.ok).toBe(false);
			if (t1.ok) {
				const stepId = hub.recordTurnStepStart(t1.turnId, {
					tool: 'compiler_inspect_show',
					label: 'Inspecting show'
				});
				expect(stepId).toBeTruthy();
				const ab = hub.abortTurn({ allInternal: true }, 'Stopped');
				expect(ab.abortedCount).toBe(1);
				expect(t1.signal.aborted).toBe(true);
				expect(hub.isTurnActive('internal')).toBe(false);
			}
		} finally {
			hub.close();
		}
	});

	it('compacts oversized tool outputs to <= 12KB and preserves intentional short messages in normalizeChatHistory', () => {
		const giant = {
			ok: true,
			layer1: 'Huge result',
			rawHtml: '<div>'.repeat(40_000),
			items: Array.from({ length: 200 }, (_, i) => ({
				id: `item-${i}`,
				title: `Title ${i} ${'x'.repeat(400)}`
			}))
		};
		const compacted = compactToolResultForLlm(giant, 12 * 1024);
		const byteLen = Buffer.byteLength(JSON.stringify(compacted), 'utf8');
		expect(byteLen).toBeLessThanOrEqual(12 * 1024);
		expect((compacted as Record<string, unknown>).rawHtml).toBeUndefined();

		expect(canonicalJsonStringify({ b: 2, a: { y: 1, x: 0 } })).toBe(
			canonicalJsonStringify({ a: { x: 0, y: 1 }, b: 2 })
		);

		const hist = normalizeChatHistory([{ role: 'user', text: 'please run' }], 'run');
		expect(hist).toHaveLength(1);
		expect(hist[0].text).toContain('run');
		expect(hist[0].text).toContain('please run');
	});

	it('refuses invalid/replayed approvedPromptId without duplicate prompt spam and blocks destructive autopilot flips in codrive', async () => {
		const hub = new AgentOsSessionHub(makeDbPath());
		try {
			hub.setDrivingMode('codrive');

			// 1. Supplying a bogus/replayed approvedPromptId MUST refuse cleanly, NOT spawn a duplicate card
			const badApproval = await invokeStudioAction(
				'compiler_delete_compilation',
				{ compId: 'comp-14' },
				{
					hub,
					agentId: 'ext-agent',
					agentLabel: 'Ext Agent',
					transport: 'http-mcp',
					approvedPromptId: 'prm_bogus_or_consumed',
					runtimeEnv: {}
				}
			);
			expect(badApproval.ok).toBe(false);
			expect(badApproval.awaitingApproval).toBeUndefined();
			expect(badApproval.error?.code).toBe('approval_invalid_or_consumed');
			expect(hub.getSnapshot().pendingPrompts).toHaveLength(0);

			// 2. Flipping destructive autopilot policy flags in codrive mode MUST be refused
			const badPolicy = await invokeStudioAction(
				'showrunner_autopilot_control',
				{
					action: 'update',
					config: { autoDeletePublishedWheels: true, autoUploadBranded: true }
				},
				{
					hub,
					agentId: 'ext-agent',
					agentLabel: 'Ext Agent',
					transport: 'http-mcp',
					runtimeEnv: {}
				}
			);
			expect(badPolicy.ok).toBe(false);
			expect(badPolicy.error?.code).toBe('operator_confirmation_required');
		} finally {
			hub.close();
		}
	});

	it('exposes tightened Agent OS loop tools (catalog coverage, deep analysis, semantic search, dossier, export, atomic set_order, 1024-char cue IDs, bulk transitions, and structured render-job progress)', () => {
		const registry = getStudioActionRegistry();
		expect(registry.size).toBe(101);
		expect(registry.has('compiler_builder_pool')).toBe(true);
		expect(registry.has('compiler_catalog_coverage')).toBe(true);
		expect(registry.has('compiler_deep_analyze_catalog')).toBe(true);
		expect(registry.has('compiler_semantic_search')).toBe(true);
		expect(registry.has('compiler_get_director_dossier')).toBe(true);
		expect(registry.has('master_export_compilation')).toBe(true);

		const editSchema = registry.get('compiler_edit_running_order')?.inputSchema as Record<string, any>;
		expect(editSchema?.properties?.operation?.enum).toContain('set_order');
		expect(editSchema?.properties?.itemId?.maxLength).toBe(1024);
		expect(editSchema?.properties?.items).toBeDefined();
		expect(editSchema?.properties?.concept).toBeDefined();

		const applyTrSchema = registry.get('compiler_apply_transitions')?.inputSchema as Record<string, any>;
		expect(applyTrSchema?.properties?.applyAll?.properties?.visualEffect).toBeDefined();
		expect(applyTrSchema?.properties?.applyAll?.properties?.dipColor).toBeDefined();
		expect(applyTrSchema?.properties?.applyAll?.properties?.edgeEffect).toBeDefined();

		const searchSchema = registry.get('compiler_search_catalog')?.inputSchema as Record<string, any>;
		expect(searchSchema?.properties?.onlyAvailableOnDisk?.type).toBe('boolean');
		expect(searchSchema?.properties?.sortBy?.enum).toContain('duration');

		const exportSchema = registry.get('master_export_compilation')?.inputSchema as Record<string, any>;
		expect(exportSchema?.properties?.destinationDir?.type).toBe('string');
		expect(exportSchema?.properties?.openInQuickTime?.type).toBe('boolean');

		// Structured render-job progress parsing
		const sampleLog = [
			'# aimvs-render-job/v1 2026-12-06T05:46:09.666Z comps=comp-17,comp-18 pid=98684',
			'$ show-compiler-render --comp comp-17',
			'segments reused=0 rendered=6',
			'rendered dj-sets-comp-17-v2.mp4 frames=17463 exact=true digest=abc',
			'$ show-compiler-master --comp comp-17 --target broadcast --video copy',
			'comp-17: dj-sets-comp-17-mastered-broadcast.mp4 target=broadcast verified I=-23.06 TP=-9.09 (36s)',
			'report written: mastering-report-broadcast-comp-17.json',
			'$ show-compiler-render --comp comp-18'
		].join('\n');
		const progress = parseRenderLogProgress(sampleLog);
		expect(progress.currentComp).toBe('comp-18');
		expect(progress.currentStep).toBe('show-compiler-render --comp comp-18');
		expect(progress.renderedComps).toEqual(['comp-17']);
		expect(progress.masteredComps).toEqual(['comp-17']);
		expect(progress.failedComps).toEqual([]);
		expect(progress.masteredReadbacks['comp-17']).toEqual({
			integratedLufs: -23.06,
			truePeakDbtp: -9.09
		});

		// SQLite FTS5 catalog-intelligence store + Director's Dossier round-trip
		const intelDbPath = join(mkdtempSync(join(tmpdir(), 'catalog-intel-test-')), 'catalog-intelligence.db');
		tempDirs.push(join(intelDbPath, '..'));
		const store = new CatalogIntelligenceStore(intelDbPath);
		try {
			store.upsertFromContextualItems([
				{
					key: 'did:test:cyber-1',
					localCatalogId: null,
					contentDid: 'did:test:cyber-1',
					mediaDid: 'did:test:media-1',
					sha256: null,
					title: 'Neon Ghost in the Wire',
					creatorName: 'Binary Beats',
					creatorDid: null,
					creatorEmail: null,
					handle: '@binarybeats',
					platform: 'X',
					description: 'Cyberpunk anthem about digital memory in neon rain.',
					genre: 'music_video',
					kind: 'clip',
					format: 'music_video',
					durationSeconds: 215,
					width: 1920,
					height: 1080,
					hasAudio: true,
					availability: 'remote_downloadable',
					localPath: null,
					brandedPath: null,
					reviewDecision: null,
					researchStatus: null,
					safetyStatus: null,
					isPremiere: false,
					sourceIds: ['showrunner:aimv'],
					sourceNames: ['AI Music Video Show'],
					primarySourceType: 'showrunner',
					primarySourceName: 'AI Music Video Show',
					primarySourceBaseUrl: 'https://musicvideoshow.ai',
					downloadPolicy: 'showrunner',
					remoteStatus: 'published',
					uploadedAt: null,
					thumbnailUrl: null,
					airingCount: 0,
					playlistAppearances: 0,
					lastAiredAt: null,
					daysSinceLastAired: null,
					neverAired: true,
					isFavorite: false,
					priorEpisodes: [],
					integratedLufs: null,
					bpm: null,
					energy: null,
					energyBand: null,
					openingCadence: null,
					endingCadence: null,
					recommendedExitTemplate: null,
					tags: ['cyberpunk'],
					moods: ['dark'],
					themes: ['sci_fi'],
					seasons: [],
					narrativeWeight: 0.6,
					signalDossierSlug: null,
					signalSummary: null,
					searchText: 'neon ghost binary beats',
					visualAnalysisVersion: 0,
					visualPacing: null,
					visualTone: null,
					colorSaturation: null,
					dominantPalette: null,
					cutsPerMinute: null,
					averageLuminance: null,
					averageSaturation: null,
					speechVsMusicHint: null,
					editorialTags: [],
					cinematicNotes: [],
					suitability: [],
					enrichmentCount: 0
				}
			]);
			const rec = store.getByIdOrKey('did:test:cyber-1')!;
			const dossier = synthesizeDirectorDossier({
				record: rec,
				intelligence: null,
				transcript: {
					text: 'We are electric ghosts dancing in the neon rain tonight',
					language: 'en',
					wordCount: 10,
					model: 'whisper-small',
					segments: [{ startSec: 12, endSec: 18, text: 'We are electric ghosts dancing in the neon rain tonight' }]
				}
			});
			store.saveDeepAnalysis({
				itemKey: rec.itemKey,
				sha256: 'a'.repeat(64),
				transcript: {
					text: 'We are electric ghosts dancing in the neon rain tonight',
					language: 'en',
					wordCount: 10,
					model: 'whisper-small',
					segments: [{ startSec: 12, endSec: 18, text: 'We are electric ghosts dancing in the neon rain tonight' }]
				},
				dossier
			});
			const hit = store.search({ query: 'electric ghosts', onlyWithTranscript: true, onlyShowrunnerCloud: true });
			expect(hit.total).toBe(1);
			expect(hit.items[0].artStyle).toBe('cyberpunk_neon_scifi');
			expect(hit.items[0].recommendedTransitionsIn).toContain('pixelize');
			const cov = store.getCoverageSummary();
			expect(cov.showrunnerCloudWithTranscript).toBe(1);
			expect(cov.showrunnerCloudWithDossier).toBe(1);
		} finally {
			store.close();
		}
	});

	it('unifies Catalog Intelligence + SIGNAL ontology graph, multimodal search, related traversal, and gap queueing', async () => {
		const registry = getStudioActionRegistry();
		for (const toolName of [
			'studio_knowledge_search',
			'studio_find_related',
			'studio_sync_knowledge_graph',
			'signal_discover_research_gaps'
		]) {
			expect(registry.has(toolName), `${toolName} registered`).toBe(true);
		}

		const dir = mkdtempSync(join(tmpdir(), 'unified-kg-test-'));
		tempDirs.push(dir);
		const catStore = new CatalogIntelligenceStore(join(dir, 'catalog-intelligence.db'));
		const signalDb = createBetterSqliteD1(join(dir, 'signal.sqlite'));
		await ensureSignalSchema(signalDb);

		try {
			catStore.upsertFromContextualItems([
				{
					key: 'did:test:neon-1',
					contentDid: 'did:test:neon-1',
					mediaDid: null,
					sha256: '1'.repeat(64),
					localCatalogId: null,
					title: 'Midnight Neon Overdrive',
					creatorName: 'Binary Beats',
					creatorDid: null,
					creatorEmail: null,
					handle: '@binarybeats',
					platform: 'youtube',
					kind: 'clip',
					format: 'music_video',
					genre: 'Cyberpunk Synthwave',
					durationSeconds: 210,
					width: 1920,
					height: 1080,
					hasAudio: true,
					availability: 'remote_downloadable',
					localPath: null,
					brandedPath: null,
					reviewDecision: null,
					researchStatus: null,
					safetyStatus: null,
					isPremiere: false,
					primarySourceType: 'showrunner',
					primarySourceName: 'musicvideoshow.ai',
					primarySourceBaseUrl: 'https://musicvideoshow.ai',
					sourceIds: ['showrunner:mvs'],
					sourceNames: ['musicvideoshow.ai'],
					downloadPolicy: 'showrunner',
					remoteStatus: 'published',
					uploadedAt: null,
					thumbnailUrl: null,
					description: 'Cyberpunk rain anthem crafted with Suno and Kling neon cinema',
					airingCount: 2,
					playlistAppearances: 2,
					lastAiredAt: null,
					daysSinceLastAired: null,
					neverAired: false,
					isFavorite: true,
					priorEpisodes: ['Episode 12'],
					integratedLufs: -14,
					bpm: 124,
					energy: 0.85,
					energyBand: 'high',
					openingCadence: null,
					endingCadence: null,
					recommendedExitTemplate: null,
					tags: ['cyberpunk', 'suno', 'kling'],
					moods: ['electric'],
					themes: ['sci_fi'],
					seasons: [],
					narrativeWeight: 0.7,
					signalDossierSlug: null,
					signalSummary: null,
					searchText: 'midnight neon overdrive binary beats suno kling',
					visualAnalysisVersion: 2,
					visualPacing: 'kinetic',
					visualTone: 'noir_dark',
					colorSaturation: 'neon_vivid',
					dominantPalette: 'neon_magenta',
					cutsPerMinute: 24,
					averageLuminance: 65,
					averageSaturation: 180,
					speechVsMusicHint: 'balanced_vocal',
					editorialTags: [],
					cinematicNotes: [],
					suitability: [],
					enrichmentCount: 0
				},
				{
					key: 'did:test:neon-2',
					contentDid: 'did:test:neon-2',
					mediaDid: null,
					sha256: '2'.repeat(64),
					localCatalogId: null,
					title: 'Tokyo Chrome Rain',
					creatorName: 'Vespera AI',
					creatorDid: null,
					creatorEmail: null,
					handle: '@vespera',
					platform: 'x',
					kind: 'clip',
					format: 'music_video',
					genre: 'Cyberpunk Synthwave',
					durationSeconds: 195,
					width: 1920,
					height: 1080,
					hasAudio: true,
					availability: 'remote_downloadable',
					localPath: null,
					brandedPath: null,
					reviewDecision: null,
					researchStatus: null,
					safetyStatus: null,
					isPremiere: false,
					primarySourceType: 'showrunner',
					primarySourceName: 'musicvideoshow.ai',
					primarySourceBaseUrl: 'https://musicvideoshow.ai',
					sourceIds: ['showrunner:mvs'],
					sourceNames: ['musicvideoshow.ai'],
					downloadPolicy: 'showrunner',
					remoteStatus: 'published',
					uploadedAt: null,
					thumbnailUrl: null,
					description: 'Dark cyberpunk neon streetlights rendered with Kling',
					airingCount: 1,
					playlistAppearances: 1,
					lastAiredAt: null,
					daysSinceLastAired: null,
					neverAired: false,
					isFavorite: false,
					priorEpisodes: ['Episode 12'],
					integratedLufs: -14.5,
					bpm: 122,
					energy: 0.82,
					energyBand: 'high',
					openingCadence: null,
					endingCadence: null,
					recommendedExitTemplate: null,
					tags: ['cyberpunk', 'kling'],
					moods: ['moody'],
					themes: ['sci_fi'],
					seasons: [],
					narrativeWeight: 0.65,
					signalDossierSlug: null,
					signalSummary: null,
					searchText: 'tokyo chrome rain vespera kling',
					visualAnalysisVersion: 2,
					visualPacing: 'kinetic',
					visualTone: 'noir_dark',
					colorSaturation: 'neon_vivid',
					dominantPalette: 'neon_magenta',
					cutsPerMinute: 22,
					averageLuminance: 60,
					averageSaturation: 175,
					speechVsMusicHint: 'balanced_vocal',
					editorialTags: [],
					cinematicNotes: [],
					suitability: [],
					enrichmentCount: 0
				}
			]);
		} finally {
			catStore.close();
		}

		// Sync embeddings + similarity edges + SIGNAL ontology projection (offline test seam)
		const syncRes = await syncUnifiedKnowledgeGraph({
			artifactRoot: dir,
			signalDb,
			includeVisualEmbeddings: false,
			modelOptions: { allowDownload: false }
		});
		expect(syncRes.textEmbedded).toBe(2);
		expect(syncRes.sonicEmbedded).toBe(2);
		expect(syncRes.similarityEdgesWritten).toBeGreaterThan(0);
		expect(syncRes.signalEntitiesProjected).toBeGreaterThanOrEqual(4);
		expect(syncRes.signalRelationshipsLinked).toBeGreaterThanOrEqual(4);

		// Unified 4-way GraphRAG search
		const searchRes = await unifiedKnowledgeSearch({
			artifactRoot: dir,
			signalDb,
			query: 'cyberpunk neon Kling Suno',
			includeVisualSearch: false,
			modelOptions: { allowDownload: false }
		});
		expect(searchRes.videoHits.length).toBe(2);
		expect(searchRes.videoHits[0].detectedTools).toContain('Kling');
		expect(searchRes.connectedEntities.some((e) => e.canonicalName === 'Kling')).toBe(true);

		// Graph traversal + sonic/semantic neighbors
		const relRes = await findRelatedAcrossGraph({
			artifactRoot: dir,
			signalDb,
			itemKeyOrDid: 'did:test:neon-1'
		});
		expect(relRes.anchorVideo?.title).toBe('Midnight Neon Overdrive');
		expect(relRes.sonicFlowMatches.some((m) => m.itemKey === 'did:test:neon-2')).toBe(true);
		expect(relRes.signalGraphNeighbors.length).toBeGreaterThan(0);

		// Closed-loop SIGNAL research gap discovery & queueing
		const gapRes = await discoverSignalResearchGaps({
			artifactRoot: dir,
			signalDb,
			onlyShowrunnerCloud: true,
			queueTopN: 1
		});
		expect(gapRes.totalCreatorsEvaluated).toBe(2);
		expect(gapRes.queuedNowCount).toBe(1);
		expect(gapRes.queuedTopicIds).toHaveLength(1);
		expect(gapRes.gaps[0].creatorName).toBe('Binary Beats');
		expect(gapRes.gaps[0].signalStatus).toBe('topic_queued');
	});
});
