// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Background Showrunner Upload Poller & Auto-Branding Pipeline.
// Periodically polls the connected Showrunner for new `pending_review` uploads,
// streams unseen videos through ShowrunnerDownloadManager, runs local ONNX QC +
// SIGNAL/metadata validation, and renders default collection-standard branded
// copies so every new submission is immediately ready for curator review.

import { directorManaged, shouldAutopilotBrandAimv } from './director-guard';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { workingStorageAvailable, STORAGE_OFFLINE } from './working-storage.ts';
import { didEquivalenceKey } from '../did/ocme-did';
import {
	createOrFindTopic,
	normalizeSubjectKey,
	runTopicResearch
} from '@nexartis/signal-core';
import { writeJsonAtomicSync } from './atomic-file';
import { classifyContentTemplateAndTags } from './branding-classification';
import { inventoryFileSha256, rememberDownloadHash } from './branding-inventory';
import {
	analyzeBrandingReviews,
	invalidateBrandingReviewsCache,
	listBrandingReviews,
	getActiveRebrandProtectedPaths,
	listRebrandJobs,
	onRebrandJobCompleted,
	reapStalledRebrandJobs,
	resolveEffectiveBrandingPreset,
	saveBrandingReview,
	startRebrandJob,
	validateBrandingReviews
} from './branding-service';
import { lookupCreatorAttribution, upsertCreatorAttribution } from './creator-attributions';
import { resolveCreatorSocialsFromDid } from './did-social-resolver';
import {
	readStoredDesktopSession,
	resolveConfiguredSources,
	resolveDesktopIntakeRoot
} from './local-showrunner-session';
import {
	clearResearchValidationCache,
	isEmbeddedSignalMode,
	resolveExaApiKey
} from './research-validation';
import { getShowrunnerDownloadManager } from './showrunner-downloads';
import { getAgentOsHub } from './agent-os/session-hub';
import {
	fetchUnifiedMultiSourceCatalog,
	isAlreadyBrandedSubmission,
	passesSourceTagEligibility
} from './multi-source-catalog';
import { getEmbeddedSignalRuntime, resolveSignalProviderEnv } from './signal-runtime';
import { getShowrunnerBrandedUploadManager } from './showrunner-branded-upload';
import { getShowrunnerWheelPublishManager } from './showrunner-wheel-publish';
import {
	canSweepCompilerOutput,
	getActiveShowCompilerRenders,
	getOrCreateShowCompilerEngine,
	onShowCompilerRenderSettled
} from './show-compiler/engine';
import {
	DEFAULT_AUTO_DELETE_PUBLISHED_WHEELS,
	DEFAULT_LOCAL_BRANDED_CACHE_LIMIT_GB,
	extractContentDidFromFileName,
	getDiskUsageSummary,
	normalizeTitleCreatorKey,
	readEvictedIntakeLedger,
	runDiskHygieneSweep,
	type DiskHygieneSweepResult
} from './disk-hygiene';
import { resolveArtifactRoot } from './media-boundary';
import {
	analyzeMediaIntelligence,
	readCachedMediaIntelligence
} from './analysis/contextual-intelligence';
import { batchUpsertEnrichedMetadata, type EnrichedMetadataPatch } from './enriched-metadata-store';
import { getOrSyncContextualCatalog } from './contextual-catalog';
import { CatalogIntelligenceStore, catalogIntelligenceDbPath } from './catalog-intelligence/store';
import {
	isDeepCatalogBatchRunning,
	resolveWhisperCapabilities,
	runDeepCatalogAnalysisBatch
} from './catalog-intelligence/deep-analyzer';
import {
	discoverSignalResearchGaps,
	syncUnifiedKnowledgeGraph
} from './catalog-intelligence/knowledge-graph-bridge';
import { FailureCooldown, classifyNetworkError } from './resilience';

export function isBrandedTemplateMismatched(item: {
	brandedPath: string | null;
	label: { template: string };
	contentTags?: readonly string[];
}): boolean {
	if (!item.brandedPath) return true;
	const match = item.brandedPath.match(
		/__(bumper|short-episodic|music-video|collection-standard)\.mp4$/iu
	);
	if (!match) return false;
	const renderedPreset = match[1].toLowerCase();
	const desiredPreset = resolveEffectiveBrandingPreset({
		template: item.label.template,
		contentTags: item.contentTags
	});
	return renderedPreset !== desiredPreset;
}

export interface AutopilotConfig {
	enabled: boolean;
	intervalMinutes: number;
	lookbackDays: number;
	autoDownload: boolean;
	autoAnalyzeQc: boolean;
	autoDeepCatalog: boolean;
	autoKnowledgeGraphSync: boolean;
	autoResearch: boolean;
	autoBrand: boolean;
	autoUploadBranded: boolean;
	autoDeletePublishedWheels: boolean;
	localBrandedCacheLimitGb: number;
	defaultPreset: 'collection-standard' | 'music-video';
}

export type AutopilotState =
	'idle' | 'paused' | 'disconnected' | 'polling' | 'processing' | 'error';

export type AutopilotStage =
	| 'idle'
	| 'polling'
	| 'yielding'
	| 'qc'
	| 'research'
	| 'branding'
	| 'deep_analyze'
	| 'knowledge_graph'
	| 'uploading'
	| 'sweeping';

export interface AutopilotEvent {
	at: string;
	kind:
		| 'poll'
		| 'download'
		| 'qc'
		| 'research'
		| 'brand'
		| 'deep_analyze'
		| 'knowledge_graph'
		| 'upload'
		| 'error'
		| 'config';
	message: string;
}

export interface AutopilotHealthSummary {
	downloads: { active: number; queued: number; failed: number };
	intake: { total: number; unbranded: number; missingHandle: number };
	deepCatalog: {
		total: number;
		showrunnerTotal: number;
		showrunnerDossiers: number;
		withTranscript: number;
		withContactSheet: number;
		whisperModel: string | null;
	};
	knowledgeGraph: {
		textNeuralCount: number;
		visualClipCount: number;
		sonicDspCount: number;
		similarityEdgeCount: number;
		dirty: boolean;
		lastSyncedAt: string | null;
	};
	signalResearch: {
		unresearchedCreators: number;
		queuedTopics: number;
		researchedCreators: number;
	};
}

export interface AutopilotSnapshot {
	directorManaged?: boolean;
	config: AutopilotConfig;
	state: AutopilotState;
	currentStage: AutopilotStage;
	deferredReason?: string | null;
	running: boolean;
	lastPollAt: string | null;
	nextPollAt: string | null;
	lastError: string | null;
	stats: {
		totalPolls: number;
		uploadsEnqueued: number;
		videosAnalyzed: number;
		deepCatalogAnalyzed: number;
		knowledgeGraphSyncs: number;
		creatorsResearched: number;
		signalGapsInitiated: number;
		videosBranded: number;
		videosUploadedToLibrary: number;
	};
	health: AutopilotHealthSummary | null;
	recentEvents: AutopilotEvent[];
}

const DEFAULT_CONFIG: AutopilotConfig = {
	enabled: false,
	intervalMinutes: 5,
	lookbackDays: 7,
	autoDownload: true,
	autoAnalyzeQc: true,
	autoDeepCatalog: true,
	autoKnowledgeGraphSync: true,
	autoResearch: true,
	autoBrand: true,
	autoUploadBranded: false,
	autoDeletePublishedWheels: DEFAULT_AUTO_DELETE_PUBLISHED_WHEELS,
	localBrandedCacheLimitGb: DEFAULT_LOCAL_BRANDED_CACHE_LIMIT_GB,
	defaultPreset: 'collection-standard'
};

const PERMANENT_DOWNLOAD_FAILURE_CODES = new Set([
	'ocmeco_showrunner_grant_required',
	'http_404',
	'http_410',
	'empty_stream',
	'unsafe_download_redirect'
]);

/**
 * Returns false for probed audio-only or video-streamless files (e.g. lossless WAV/PCM
 * tracks saved as `.mp4` where `ffprobe` reports `width/height/codec = null`). Prevents
 * Auto-Pilot from repeatedly invoking the FFmpeg video-overlay pipeline on files with no
 * `[0:v]` stream.
 */
export function hasBrandableVideoStream(item: {
	width?: number | null;
	height?: number | null;
	codec?: string | null;
	audioCodec?: string | null;
}): boolean {
	if (
		typeof item.width === 'number' &&
		item.width > 0 &&
		typeof item.height === 'number' &&
		item.height > 0
	) {
		return true;
	}
	if (typeof item.codec === 'string' && item.codec.trim().length > 0) {
		return true;
	}
	if (
		(typeof item.audioCodec === 'string' && item.audioCodec.trim().length > 0) ||
		(item.width === null && item.height === null)
	) {
		return false;
	}
	return true;
}

function resolveShowCompilerOutDir(runtime: Record<string, unknown> = { ...process.env }): string {
	const configuredOut = typeof runtime.DJ_SETS_OUT === 'string' ? runtime.DJ_SETS_OUT.trim() : '';
	return configuredOut
		? resolve(configuredOut)
		: join(resolveArtifactRoot(runtime), 'dj-sets-drafts-v2');
}

function autopilotConfigPath(): string {
	const explicit = process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH?.trim();
	if (explicit) return resolve(explicit);
	const intakeRoot = resolveDesktopIntakeRoot();
	return join(dirname(intakeRoot), 'showrunner-autopilot.json');
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
	const n = Number(value);
	if (!Number.isFinite(n)) return fallback;
	return Math.min(max, Math.max(min, Math.round(n)));
}

function sanitizeConfig(raw: Partial<AutopilotConfig> | null | undefined): AutopilotConfig {
	const managed = directorManaged();
	return {
		enabled: typeof raw?.enabled === 'boolean' ? raw.enabled : DEFAULT_CONFIG.enabled,
		intervalMinutes: clampInt(raw?.intervalMinutes, 1, 120, DEFAULT_CONFIG.intervalMinutes),
		lookbackDays: clampInt(raw?.lookbackDays, 1, 90, DEFAULT_CONFIG.lookbackDays),
		autoDownload:
			typeof raw?.autoDownload === 'boolean' ? raw.autoDownload : DEFAULT_CONFIG.autoDownload,
		autoAnalyzeQc:
			typeof raw?.autoAnalyzeQc === 'boolean' ? raw.autoAnalyzeQc : DEFAULT_CONFIG.autoAnalyzeQc,
		autoDeepCatalog:
			typeof raw?.autoDeepCatalog === 'boolean'
				? raw.autoDeepCatalog
				: DEFAULT_CONFIG.autoDeepCatalog,
		autoKnowledgeGraphSync:
			typeof raw?.autoKnowledgeGraphSync === 'boolean'
				? raw.autoKnowledgeGraphSync
				: DEFAULT_CONFIG.autoKnowledgeGraphSync,
		autoResearch:
			typeof raw?.autoResearch === 'boolean' ? raw.autoResearch : DEFAULT_CONFIG.autoResearch,
		autoBrand: managed
			? shouldAutopilotBrandAimv()
			: typeof raw?.autoBrand === 'boolean'
				? raw.autoBrand
				: DEFAULT_CONFIG.autoBrand,
		autoUploadBranded: managed
			? false
			: typeof raw?.autoUploadBranded === 'boolean'
				? raw.autoUploadBranded
				: DEFAULT_CONFIG.autoUploadBranded,
		autoDeletePublishedWheels:
			typeof raw?.autoDeletePublishedWheels === 'boolean'
				? raw.autoDeletePublishedWheels
				: DEFAULT_CONFIG.autoDeletePublishedWheels,
		localBrandedCacheLimitGb:
			raw?.localBrandedCacheLimitGb === 0
				? 0
				: clampInt(raw?.localBrandedCacheLimitGb, 0, 500, DEFAULT_CONFIG.localBrandedCacheLimitGb),
		defaultPreset: raw?.defaultPreset === 'music-video' ? 'music-video' : 'collection-standard'
	};
}

const MINOR_TITLE_WORDS = new Set([
	'a',
	'an',
	'the',
	'and',
	'but',
	'for',
	'nor',
	'or',
	'so',
	'yet',
	'in',
	'on',
	'of',
	'to',
	'at',
	'by',
	'from',
	'with'
]);

export function polishArtist(rawArtist: string): string {
	return String(rawArtist || '')
		.replace(/\p{Extended_Pictographic}/gu, '')
		.replace(/[\u2018\u2019]/gu, "'")
		.replace(/\s+/gu, ' ')
		.trim();
}

export function polishTitle(rawTitle: string, artist: string): string {
	let t = String(rawTitle || '')
		.replace(/\p{Extended_Pictographic}/gu, '')
		.replace(/[\u2018\u2019]/gu, "'")
		.replace(/[\u201C\u201D]/gu, '"')
		.replace(/\u2026/gu, '...')
		.replace(/^title\s*:\s*/iu, '')
		.trim();
	t = t
		.replace(/\s*\|\s*[^|]*official\s+music\s+video[^|]*(\|.*)?$/iu, '')
		.replace(/\s*[-—–]?\s*\(\s*official\s+(?:music\s+)?video\s*\)\s*$/iu, '')
		.replace(/\s*\[official\s+(?:music\s+)?video\]\s*$/iu, '')
		.replace(/\s*[-—–]\s*full\s+video\s*$/iu, '')
		.replace(/\s*\(\d+\)\s*Full\s*Quality\s*$/iu, '')
		.replace(/\s*Full\s*Quality\s*\(\d+\)\s*$/iu, '')
		.replace(/\s*Full\s*Quality\s*$/iu, '')
		.replace(/\s*[-—–]?\s*\b(4k|1080p|master|final)\b\s*$/iu, '')
		.replace(/\(\s+/gu, '(')
		.replace(/\s+\)/gu, ')')
		.replace(/\s+/gu, ' ')
		.trim();
	if (artist) {
		const cleanArtist = polishArtist(artist);
		const escapedArtist = cleanArtist.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		const prefixRe = new RegExp(`^${escapedArtist}\\s*[-—–:]?\\s+`, 'iu');
		if (cleanArtist && prefixRe.test(t) && t.replace(prefixRe, '').trim().length >= 3) {
			t = t.replace(prefixRe, '').trim();
		}
	}
	// Fix broken apostrophe capitalization (e.g. Mary'S -> Mary's, I'M -> I'm, Don'T -> Don't)
	t = t.replace(/([A-Za-z])'([STMDR]|LL|VE|RE)\b/gu, (_m, lead: string, suffix: string) => {
		return `${lead}'${suffix.toLowerCase()}`;
	});
	// Convert shouty ALL-CAPS titles (4+ letters, no lowercase) into clean broadcast Title Case
	if (/[A-Z]{4,}/u.test(t) && !/[a-z]/u.test(t)) {
		const words = t.toLowerCase().split(/\s+/u);
		t = words
			.map((w, idx) =>
				idx > 0 && idx < words.length - 1 && MINOR_TITLE_WORDS.has(w)
					? w
					: w.replace(/^[a-z]/u, (ch) => ch.toUpperCase())
			)
			.join(' ');
	}
	return t || rawTitle.trim();
}

function loadConfig(): AutopilotConfig {
	const path = autopilotConfigPath();
	if (!existsSync(path)) return sanitizeConfig(null);
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8')) as Partial<AutopilotConfig>;
		return sanitizeConfig(parsed);
	} catch {
		return sanitizeConfig(null);
	}
}

function saveConfig(config: AutopilotConfig): void {
	writeJsonAtomicSync(autopilotConfigPath(), config, 0o600);
}

const GENERIC_EMAIL_LOCALS = new Set([
	'info',
	'press',
	'admin',
	'contact',
	'hello',
	'support',
	'music',
	'media',
	'team',
	'studio',
	'studios',
	'mail',
	'noreply',
	'no-reply',
	'booking',
	'bookings',
	'management',
	'mgmt'
]);

/**
 * Derive non-PII candidate social handles & public context text from Showrunner submission
 * metadata (e.g. `green.n9j@gmail.com` + `Joe Green` -> `['JoeGreen-n9j', 'green.n9j']`).
 * Never returns or persists raw email addresses.
 */
export function deriveSubmissionResearchContext(input: {
	artist: string;
	creatorEmail?: string | null;
	description?: string | null;
	genre?: string | null;
}): { handleHints: string[]; contextText: string } {
	const handleHints: string[] = [];
	const seen = new Set<string>();
	const addHint = (raw: string) => {
		const clean = raw
			.trim()
			.replace(/^@+/, '')
			.replace(/[^A-Za-z0-9_.-]/g, '');
		if (clean.length < 4 || clean.length > 36) return;
		const key = clean.toLowerCase();
		if (seen.has(key) || GENERIC_EMAIL_LOCALS.has(key)) return;
		seen.add(key);
		handleHints.push(clean);
	};

	const email = String(input.creatorEmail || '').trim();
	const atIdx = email.indexOf('@');
	if (atIdx > 2) {
		const local = email.slice(0, atIdx).trim();
		const localLower = local.toLowerCase();
		if (!GENERIC_EMAIL_LOCALS.has(localLower)) {
			const parts = local.split(/[._+-]+/).filter((p) => p.length >= 2);
			const artistCompact = String(input.artist || '')
				.normalize('NFKD')
				.replace(/[\u0300-\u036f]/g, '')
				.replace(/[^A-Za-z0-9]/g, '');
			if (parts.length >= 2 && artistCompact.length >= 4) {
				const tail = parts[parts.length - 1];
				if (tail.length >= 2 && tail.length <= 8 && /[a-z0-9]/i.test(tail)) {
					addHint(`${artistCompact}-${tail}`);
				}
			}
			if (/^[A-Za-z][A-Za-z0-9_.-]{4,30}$/.test(local)) {
				addHint(local);
				const compactLocal = local.replace(/[._-]+/g, '');
				if (compactLocal.length >= 5) addHint(compactLocal);
			}
		}
	}

	const contextParts = [
		input.genre ? `Genre: ${input.genre}` : '',
		input.description ? String(input.description).trim().slice(0, 600) : ''
	].filter(Boolean);

	return {
		handleHints: handleHints.slice(0, 4),
		contextText: contextParts.join('\n')
	};
}

export class ShowrunnerAutopilot {
	private config: AutopilotConfig = loadConfig();
	private state: AutopilotState = this.config.enabled ? 'idle' : 'paused';
	private currentStage: AutopilotStage = 'idle';
	private deferredReason: string | null = null;
	private lastYieldLogAt = 0;
	private running = false;
	private pendingPollTrigger: 'manual' | 'scheduled' | 'boot' | null = null;
	private pendingIntakePass = false;
	private pendingIntakeSafeCodriveOnly = false;
	private pendingBrandedUploadRescan = false;
	private kgSyncDirty = false;
	private lastKgSyncAt: string | null = null;
	private lastSyncedApprovedCount = -1;
	private lastHealth: AutopilotHealthSummary | null = null;
	private lastSignalGapSummary = {
		unresearchedCreators: 0,
		queuedTopics: 0,
		researchedCreators: 0
	};
	private timer: ReturnType<typeof setInterval> | null = null;
	private downloadDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	private uploadDebounceTimer: ReturnType<typeof setTimeout> | null = null;
	private continuationTimer: ReturnType<typeof setTimeout> | null = null;
	private foregroundResumeTimer: ReturnType<typeof setTimeout> | null = null;
	private unsubDownloads: (() => void) | null = null;
	private unsubUploads: (() => void) | null = null;
	private unsubRebrands: (() => void) | null = null;
	private unsubRenders: (() => void) | null = null;
	private unsubWheelUploads: (() => void) | null = null;
	private readonly researchCooldown = new FailureCooldown({
		transientBaseMs: 2 * 60_000,
		transientMaxMs: 30 * 60_000,
		permanentCooldownMs: 6 * 60 * 60_000
	});
	private readonly intelCooldown = new FailureCooldown({
		transientBaseMs: 2 * 60_000,
		transientMaxMs: 30 * 60_000,
		permanentCooldownMs: 6 * 60 * 60_000
	});
	private readonly deepCatalogCooldown = new FailureCooldown({
		transientBaseMs: 5 * 60_000,
		transientMaxMs: 60 * 60_000,
		permanentCooldownMs: 12 * 60 * 60_000
	});
	private readonly kgCooldown = new FailureCooldown({
		transientBaseMs: 2 * 60_000,
		transientMaxMs: 30 * 60_000,
		permanentCooldownMs: 2 * 60 * 60_000
	});
	private readonly brandCooldown = new FailureCooldown({
		transientBaseMs: 30 * 60_000,
		transientMaxMs: 6 * 60 * 60_000,
		permanentCooldownMs: 12 * 60 * 60_000
	});
	private readonly observedBrandJobs = new Set<string>();
	private readonly brandHistoryHydrationWindowMs = 12 * 60 * 60_000;
	private observeRebrandJobOutcome(job: ReturnType<typeof listRebrandJobs>[number]): void {
		if (
			(job.status !== 'failed' &&
				job.status !== 'completed_with_errors' &&
				job.status !== 'completed') ||
			this.observedBrandJobs.has(job.id)
		) {
			return;
		}
		this.observedBrandJobs.add(job.id);
		const finishedMs = Date.parse(job.completedAt ?? job.startedAt);
		if (!Number.isFinite(finishedMs)) return;
		if (Date.now() - finishedMs > this.brandHistoryHydrationWindowMs) return;

		const PERMANENT_BRAND_ERR_RE =
			/(corrupt_or_missing_input|branding_picture_clock_mismatch|branding_audio_clock_mismatch|branding_duration_mismatch|branding_source_.*_unknown|branding_picture_missing)/i;
		let observedAnyEntry = false;
		try {
			if (job.resultsPath && existsSync(job.resultsPath)) {
				const parsed = JSON.parse(readFileSync(job.resultsPath, 'utf8')) as {
					results?: Array<{
						sourceSha256?: string;
						title?: string;
						status?: string;
						error?: string;
						reason?: string;
					}>;
				};
				for (const entry of parsed.results ?? []) {
					if (!entry?.sourceSha256) continue;
					observedAnyEntry = true;
					if (entry.status === 'branded' || entry.status === 'already_branded') {
						this.brandCooldown.recordSuccess(entry.sourceSha256);
					} else if (entry.status === 'failed') {
						const errText = String(entry.error ?? entry.reason ?? job.error ?? 'branding_failed');
						const prevFailures = this.brandCooldown.getState(entry.sourceSha256)?.failures ?? 0;
						const isPermanent =
							PERMANENT_BRAND_ERR_RE.test(errText) || prevFailures + 1 >= 3;
						const state = this.brandCooldown.recordFailure(
							entry.sourceSha256,
							isPermanent ? 'permanent' : 'transient',
							errText.slice(0, 200),
							finishedMs
						);
						if (isPermanent && this.brandCooldown.isCoolingDown(entry.sourceSha256)) {
							const label = entry.title?.trim() || entry.sourceSha256.slice(0, 12);
							this.record(
								'error',
								`Quarantined auto-branding for "${label}" (${state.failures} failure(s): ${errText.slice(0, 120)}).`
							);
						}
					}
				}
			}
		} catch {
			// ignore unreadable historical job results
		}

		// Fallback: if a job failed before writing per-item results.json, apply cooldown to manifest items
		if (!observedAnyEntry && job.status === 'failed' && job.manifestPath && existsSync(job.manifestPath)) {
			try {
				const manifest = JSON.parse(readFileSync(job.manifestPath, 'utf8')) as Array<{
					sourceSha256?: string;
					title?: string;
				}>;
				const errText = String(job.error ?? 'branding_failed');
				for (const item of manifest) {
					if (!item?.sourceSha256) continue;
					const prevFailures = this.brandCooldown.getState(item.sourceSha256)?.failures ?? 0;
					const isPermanent = PERMANENT_BRAND_ERR_RE.test(errText) || prevFailures + 1 >= 3;
					this.brandCooldown.recordFailure(
						item.sourceSha256,
						isPermanent ? 'permanent' : 'transient',
						errText.slice(0, 200),
						finishedMs
					);
				}
			} catch {
				// ignore unreadable manifest
			}
		}
	}
	private lastPollAt: string | null = null;
	private nextPollAt: string | null = null;
	private lastError: string | null = null;
	private stats = {
		totalPolls: 0,
		uploadsEnqueued: 0,
		videosAnalyzed: 0,
		deepCatalogAnalyzed: 0,
		knowledgeGraphSyncs: 0,
		creatorsResearched: 0,
		signalGapsInitiated: 0,
		videosBranded: 0,
		videosUploadedToLibrary: 0
	};
	private recentEvents: AutopilotEvent[] = [];
	private errorCount = 0;

	markKnowledgeGraphDirty(): void {
		this.kgSyncDirty = true;
	}

	private record(kind: AutopilotEvent['kind'], message: string): void {
		if (kind === 'error') this.errorCount += 1;
		this.recentEvents.unshift({ at: new Date().toISOString(), kind, message });
		if (this.recentEvents.length > 24) this.recentEvents.length = 24;
	}

	private scheduleTimer(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		if (!this.config.enabled || process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') {
			this.nextPollAt = null;
			if (!this.running) this.state = 'paused';
			return;
		}
		const intervalMs = this.config.intervalMinutes * 60_000;
		if (!this.running && this.state === 'paused') this.state = 'idle';
		this.nextPollAt = new Date(Date.now() + intervalMs).toISOString();
		this.timer = setInterval(() => {
			void this.pollNow('scheduled');
		}, intervalMs);
		this.timer.unref?.();
	}

	private getForegroundBusyReason(): string | null {
		const renders = typeof getActiveShowCompilerRenders === 'function' ? getActiveShowCompilerRenders() : [];
		if (renders.length > 0) {
			return `Active broadcast render in progress (${renders[0]!.compId})`;
		}
		const uploads = getShowrunnerWheelPublishManager?.()?.getActiveUploads?.() ?? [];
		if (uploads.length > 0) {
			return `Active broadcast wheel upload in progress (${uploads[0]!.compId})`;
		}
		return null;
	}

	private onForegroundSettled(): void {
		if (this.getForegroundBusyReason()) return;
		getShowrunnerDownloadManager().setForegroundDeferred?.(false);
		if (!this.deferredReason) return;
		this.deferredReason = null;
		if (this.currentStage === 'yielding' && !this.running) {
			this.currentStage = 'idle';
		}
		if (this.foregroundResumeTimer) clearTimeout(this.foregroundResumeTimer);
		this.foregroundResumeTimer = setTimeout(() => {
			this.foregroundResumeTimer = null;
			if (this.getForegroundBusyReason() || this.running) return;
			if (this.pendingPollTrigger) {
				const trigger = this.pendingPollTrigger;
				this.pendingPollTrigger = null;
				void this.pollNow(trigger);
			} else if (this.pendingIntakePass) {
				const safe = this.pendingIntakeSafeCodriveOnly;
				this.pendingIntakePass = false;
				this.pendingIntakeSafeCodriveOnly = false;
				void this.processIntakeOnly(safe ? { safeCodriveOnly: true } : undefined);
			}
		}, 3_000);
		this.foregroundResumeTimer.unref?.();
	}

	private ensureForegroundListeners(): void {
		if (!this.unsubRenders && typeof onShowCompilerRenderSettled === 'function') {
			this.unsubRenders = onShowCompilerRenderSettled(() => {
				this.onForegroundSettled();
			});
		}
		if (!this.unsubWheelUploads) {
			this.unsubWheelUploads =
				getShowrunnerWheelPublishManager?.()?.onUploadFinished?.(() => {
					this.onForegroundSettled();
				}) ?? null;
		}
	}

	start(): void {
		if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return;
		if (this.timer) return;
		this.config = loadConfig();
		this.scheduleTimer();
		this.ensureForegroundListeners();
		if (!this.unsubDownloads) {
			this.unsubDownloads = getShowrunnerDownloadManager().onJobCompleted((job) => {
				invalidateBrandingReviewsCache();
				if (job.localPath && job.sha256) {
					rememberDownloadHash(job.localPath, job.bytesDownloaded, job.sha256);
				}
				// Always chain local QC/Research/Auto-Brand/Deep Intelligence after a completed download
				// when any local automation stage is enabled, even if remote polling is paused.
				if (
					!this.config.autoAnalyzeQc &&
					!this.config.autoDeepCatalog &&
					!this.config.autoKnowledgeGraphSync &&
					!this.config.autoResearch &&
					!this.effectiveAutoBrand()
				) {
					return;
				}
				if (this.downloadDebounceTimer) clearTimeout(this.downloadDebounceTimer);
				this.downloadDebounceTimer = setTimeout(() => {
					this.downloadDebounceTimer = null;
					void this.processIntakeOnly();
				}, 3_500);
				this.downloadDebounceTimer.unref?.();
			});
		}
		if (!this.unsubRebrands) {
			this.unsubRebrands = onRebrandJobCompleted((job) => {
				this.observeRebrandJobOutcome(job);
				if (job.status === 'completed' || job.status === 'completed_with_errors') {
					const succeeded =
						job.completed ?? (job.status === 'completed' ? (job.itemCount ?? 0) : 0);
					if (succeeded > 0) {
						this.stats.videosBranded += succeeded;
						this.markKnowledgeGraphDirty();
						try {
							getAgentOsHub().dispatchUiCommand({
								agentId: 'autopilot',
								agentLabel: 'Auto-Pilot',
								type: 'refresh_station',
								payload: { station: 'branding' }
							});
						} catch {
							// Best-effort live UI invalidation
						}
					}
					this.record(
						'brand',
						job.status === 'completed_with_errors'
							? `Rebrand job ${job.id} finished with partial errors (${job.completed ?? 0} ok, ${job.failed ?? 0} failed). Retry on the next scheduled poll.`
							: `Rebrand job ${job.id} completed (${succeeded} video(s)) — chaining intelligence & upload.`
					);
					// A partial batch supplies no verified previews. Re-entering intake here
					// would render the same mixed batch every two seconds.
					if (job.status === 'completed' && succeeded > 0) {
						if (this.downloadDebounceTimer) clearTimeout(this.downloadDebounceTimer);
						this.downloadDebounceTimer = setTimeout(() => {
							this.downloadDebounceTimer = null;
							void this.processIntakeOnly();
						}, 2_000);
						this.downloadDebounceTimer.unref?.();
					}
				} else if (job.status === 'failed') {
					this.record(
						'error',
						`Rebrand job ${job.id} failed (${job.error ?? 'unknown error'}) — will wait for next scheduled poll.`
					);
				}
				if (this.config.autoUploadBranded && job.status === 'completed') {
					this.scheduleBrandedUploadSync(3_000);
				}
			});
		}
		if (!this.unsubUploads) {
			this.unsubUploads = getShowrunnerBrandedUploadManager().onJobCompleted((job) => {
				if (job.counts.uploaded > 0) {
					this.stats.videosUploadedToLibrary += job.counts.uploaded;
					this.markKnowledgeGraphDirty();
				}
				// Upload events can arrive after cancellation or a failed catalog poll.
				// Leave automatic cleanup to the next successful scheduled pass.
				if (this.pendingBrandedUploadRescan) {
					this.pendingBrandedUploadRescan = false;
					if (this.config.enabled && this.config.autoUploadBranded) {
						this.scheduleBrandedUploadSync(1_500);
					}
				}
			});
		}
		// Opening the desktop should not start a second, untracked poll. An enabled
		// profile waits for its configured interval, which stop() can cancel.
	}

	stop(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = null;
		}
		if (this.downloadDebounceTimer) {
			clearTimeout(this.downloadDebounceTimer);
			this.downloadDebounceTimer = null;
		}
		if (this.uploadDebounceTimer) {
			clearTimeout(this.uploadDebounceTimer);
			this.uploadDebounceTimer = null;
		}
		if (this.continuationTimer) {
			clearTimeout(this.continuationTimer);
			this.continuationTimer = null;
		}
		if (this.foregroundResumeTimer) {
			clearTimeout(this.foregroundResumeTimer);
			this.foregroundResumeTimer = null;
		}
		if (this.healthRefreshTimer) {
			clearTimeout(this.healthRefreshTimer);
			this.healthRefreshTimer = null;
			this.healthRefreshPromise = null;
		}
		if (this.unsubRenders) {
			this.unsubRenders();
			this.unsubRenders = null;
		}
		if (this.unsubWheelUploads) {
			this.unsubWheelUploads();
			this.unsubWheelUploads = null;
		}
		getShowrunnerDownloadManager().setForegroundDeferred?.(false);
		this.deferredReason = null;
		if (this.unsubDownloads) {
			this.unsubDownloads();
			this.unsubDownloads = null;
		}
		if (this.unsubRebrands) {
			this.unsubRebrands();
			this.unsubRebrands = null;
		}
		if (this.unsubUploads) {
			this.unsubUploads();
			this.unsubUploads = null;
		}
		this.nextPollAt = null;
	}

	private collectActiveProtectedPaths(): string[] {
		const paths = new Set<string>();
		for (const p of getShowrunnerBrandedUploadManager().getActiveUploadPaths()) {
			paths.add(p);
		}
		// Use full local manifests. Projected job rows deliberately hide absolute paths.
		// Abort the sweep if an active manifest cannot be verified.
		for (const path of getActiveRebrandProtectedPaths()) paths.add(path);
		return [...paths];
	}

	runDiskSweep(dryRun = false): DiskHygieneSweepResult {
		const runtime = { ...process.env } as Record<string, unknown>;
		const intakeRoot = resolveDesktopIntakeRoot();
		const outDir = resolveShowCompilerOutDir(runtime);
		const preview = dryRun || process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1';
		if (!preview && !canSweepCompilerOutput(outDir)) throw new Error('compiler_cleanup_deferred');
		const result = runDiskHygieneSweep({
			intakeRoot,
			outDir,
			autoDeletePublishedWheels: this.config.autoDeletePublishedWheels,
			localBrandedCacheLimitGb: this.config.localBrandedCacheLimitGb,
			protectedPaths: this.collectActiveProtectedPaths(),
			stillSafe: () =>
				canSweepCompilerOutput(outDir) && this.collectActiveProtectedPaths().length === 0,
			dryRun: preview
		});
		if (!result.dryRun && result.freedBytes > 0) {
			const freedGb = (result.freedBytes / 1_073_741_824).toFixed(2);
			this.record(
				'config',
				`Disk hygiene reclaimed ${freedGb} GB (wheels=${result.publishedWheelsPruned.length}, raw=${result.rawIntakeRemoved}, branded=${result.brandedCacheEvicted + result.supersededBrandedRemoved}, cache=${result.showrunnerCacheEvicted}).`
			);
		}
		return result;
	}

	getDiskUsage() {
		const runtime = { ...process.env } as Record<string, unknown>;
		const intakeRoot = resolveDesktopIntakeRoot();
		const outDir = resolveShowCompilerOutDir(runtime);
		return getDiskUsageSummary(intakeRoot, outDir);
	}

	private async syncApprovedToShowCompiler(): Promise<void> {
		try {
			const runtime = { ...process.env } as Record<string, unknown>;
			const out = resolveShowCompilerOutDir(runtime);
			const repoRoot =
				typeof runtime.MEDIA_STUDIO_REPO_ROOT === 'string' && runtime.MEDIA_STUDIO_REPO_ROOT.trim()
					? runtime.MEDIA_STUDIO_REPO_ROOT.trim()
					: process.cwd();
			const runtimeRoot =
				typeof runtime.MEDIA_STUDIO_RUNTIME_ROOT === 'string' &&
				runtime.MEDIA_STUDIO_RUNTIME_ROOT.trim()
					? runtime.MEDIA_STUDIO_RUNTIME_ROOT.trim()
					: undefined;
			const engine = getOrCreateShowCompilerEngine({
				out,
				repoRoot,
				runtimeRoot,
				reviewOnly: runtime.DJ_SETS_REVIEW_ONLY === '1',
				approvalPending: runtime.DJ_SETS_APPROVAL_PENDING === '1',
				baseApiPath: '/api/local/show-compiler'
			});
			const res = await engine.handle(
				new Request('http://127.0.0.1/api/local/show-compiler/sync-local', { method: 'POST' }),
				'sync-local'
			);
			if (res.ok) {
				const data = (await res.json().catch(() => ({}))) as { synced?: number; added?: number };
				const added = typeof data.added === 'number' ? data.added : null;
				const synced = typeof data.synced === 'number' ? data.synced : 0;
				const changed =
					added !== null ? added > 0 : synced > 0 && synced !== this.lastSyncedApprovedCount;
				this.lastSyncedApprovedCount = synced;
				if (changed) {
					this.record(
						'upload',
						`Auto-synced ${added ?? synced} approved branded video(s) into Show Compiler Library.`
					);
				}
			} else {
				this.record('error', 'Show Compiler sync failed. Cleanup deferred.');
			}
		} catch {
			this.record('error', 'Show Compiler sync unavailable. Cleanup deferred.');
		}
	}

	scheduleBrandedUploadSync(delayMs = 5_000): void {
		if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return;
		if (this.uploadDebounceTimer) clearTimeout(this.uploadDebounceTimer);
		this.uploadDebounceTimer = setTimeout(() => {
			this.uploadDebounceTimer = null;
			// Always sync locally approved clips into Show Compiler even if remote Auto-Pilot polling is paused
			void this.syncApprovedToShowCompiler();
			if (this.config.enabled && this.config.autoUploadBranded) {
				void this.uploadApprovedBrandedLibrary();
			}
		}, delayMs);
		this.uploadDebounceTimer.unref?.();
	}

	private readCachedBrandedLibraryIndex(): {
		dids: Set<string>;
		titleCreatorKeys: Set<string>;
	} {
		const dids = new Set<string>();
		const titleCreatorKeys = new Set<string>();
		try {
			const outDir = resolveShowCompilerOutDir({ ...process.env } as Record<string, unknown>);
			const indexPath = join(outDir, 'showrunner-cache', 'library-index.json');
			if (!existsSync(indexPath)) return { dids, titleCreatorKeys };
			const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as {
				items?: Array<{
					contentDid?: string;
					mediaDid?: string;
					title?: string;
					creatorName?: string;
				}>;
			};
			for (const entry of parsed.items ?? []) {
				if (entry.contentDid) {
					dids.add(entry.contentDid);
					const eq = didEquivalenceKey(entry.contentDid);
					if (eq) dids.add(eq);
				}
				if (entry.mediaDid) {
					dids.add(entry.mediaDid);
					const eq = didEquivalenceKey(entry.mediaDid);
					if (eq) dids.add(eq);
				}
				const k = normalizeTitleCreatorKey(entry.title, entry.creatorName);
				if (k) titleCreatorKeys.add(k);
			}
		} catch {
			// Best-effort cache lookup
		}
		return { dids, titleCreatorKeys };
	}

	private async uploadApprovedBrandedLibrary(): Promise<void> {
		if (!this.config.autoUploadBranded) return;
		try {
			const session = readStoredDesktopSession();
			if (!session?.showrunnerBaseUrl) return;
			const uploader = getShowrunnerBrandedUploadManager();
			if (uploader.getActiveJob()?.status === 'running') {
				this.pendingBrandedUploadRescan = true;
				return;
			}
			const summary = await uploader.inspectSyncSummary({ ...process.env } as Record<
				string,
				unknown
			>);
			if (summary.error) {
				this.record('error', `Branded library sync check failed: ${summary.error}`);
				return;
			}
			// Approvals belong in Showrunner and saved registrations require a manual retry.
			const needed = summary.pendingUploadCount;
			if (!summary.connected || needed <= 0) return;
			const job = await uploader.startUpload({
				runtime: { ...process.env } as Record<string, unknown>,
				trigger: 'autopilot'
			});
			this.record(
				'upload',
				`Auto-uploading ${needed} approved branded video(s) to ${summary.showrunnerName ?? 'Showrunner'} Branded & Labeled Library (job ${job.id}).`
			);
		} catch (cause) {
			const msg = cause instanceof Error ? cause.message : String(cause);
			this.record('error', `Branded library auto-upload skipped: ${msg}`);
		}
	}

	private async storageBlocked(): Promise<boolean> {
		if (await workingStorageAvailable()) return false;
		this.state = 'disconnected';
		this.lastError = STORAGE_OFFLINE;
		return true;
	}

	async processIntakeOnly(options?: { safeCodriveOnly?: boolean }): Promise<AutopilotSnapshot> {
		if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return this.getSnapshot();
		if (await this.storageBlocked()) return this.getSnapshot();
		const busyReason = this.getForegroundBusyReason();
		if (busyReason) {
			this.ensureForegroundListeners();
			getShowrunnerDownloadManager().setForegroundDeferred?.(true);
			this.deferredReason = busyReason;
			this.currentStage = 'yielding';
			this.pendingIntakePass = true;
			if (options?.safeCodriveOnly) {
				this.pendingIntakeSafeCodriveOnly = true;
			}
			if (Date.now() - this.lastYieldLogAt > 30_000) {
				this.lastYieldLogAt = Date.now();
				this.record('config', `Yielding background intake: ${busyReason}. Will resume automatically when finished.`);
			}
			return this.getSnapshot();
		}
		getShowrunnerDownloadManager().setForegroundDeferred?.(false);
		this.deferredReason = null;
		if (this.running) {
			this.pendingIntakePass = true;
			if (options?.safeCodriveOnly) {
				this.pendingIntakeSafeCodriveOnly = true;
			}
			return this.getSnapshot();
		}
		this.running = true;
		this.state = 'processing';
		let passError = false;
		try {
			await this.processPendingIntake(options);
		} catch (cause) {
			passError = true;
			this.lastError = cause instanceof Error ? cause.message : String(cause);
			this.record('error', `Intake processing error: ${this.lastError}`);
		} finally {
			this.running = false;
			this.currentStage = this.deferredReason ? 'yielding' : 'idle';
			this.state = passError ? 'error' : this.config.enabled ? 'idle' : 'paused';
			if (this.pendingPollTrigger) {
				const trigger = this.pendingPollTrigger;
				this.pendingPollTrigger = null;
				const followUp = setTimeout(() => {
					void this.pollNow(trigger);
				}, 1_000);
				followUp.unref?.();
			} else if (this.pendingIntakePass) {
				const followUpSafe = this.pendingIntakeSafeCodriveOnly;
				this.pendingIntakePass = false;
				this.pendingIntakeSafeCodriveOnly = false;
				const followUp = setTimeout(() => {
					void this.processIntakeOnly(followUpSafe ? { safeCodriveOnly: true } : undefined);
				}, 1_000);
				followUp.unref?.();
			}
		}
		return this.getSnapshot();
	}

	updateConfig(patch: Partial<AutopilotConfig>): AutopilotSnapshot {
		this.config = sanitizeConfig({ ...this.config, ...patch });
		saveConfig(this.config);
		this.record(
			'config',
			this.config.enabled
				? `Auto-Pilot active (every ${this.config.intervalMinutes}m, lookback ${this.config.lookbackDays}d)`
				: 'Auto-Pilot paused by operator'
		);
		this.scheduleTimer();
		return this.getSnapshot();
	}

	private computeHealthSummary(
		runtimeEnv: Record<string, unknown> = { ...process.env }
	): AutopilotHealthSummary {
		const dlSnap = getShowrunnerDownloadManager().getSnapshot();
		const downloads = {
			active: dlSnap.jobs.filter((j) => j.status === 'downloading' || j.status === 'verifying')
				.length,
			queued: dlSnap.jobs.filter((j) => j.status === 'queued').length,
			failed: dlSnap.jobs.filter((j) => j.status === 'failed').length
		};
		let intake = { total: 0, unbranded: 0, missingHandle: 0 };
		try {
			const inv = listBrandingReviews(runtimeEnv);
			const real = inv.items.filter((i) => !i.isTest && !i.probeError && i.byteLength > 0);
			intake = {
				total: real.length,
				unbranded: real.filter((i) => !i.brandedPath).length,
				missingHandle: real.filter((i) => !i.label.handle?.trim()).length
			};
		} catch {
			// non-fatal
		}
		const whisperCaps = resolveWhisperCapabilities();
		let deepCatalog = {
			total: 0,
			showrunnerTotal: 0,
			showrunnerDossiers: 0,
			withTranscript: 0,
			withContactSheet: 0,
			whisperModel: whisperCaps.modelName
		};
		let knowledgeGraph = {
			textNeuralCount: 0,
			visualClipCount: 0,
			sonicDspCount: 0,
			similarityEdgeCount: 0,
			dirty: this.kgSyncDirty,
			lastSyncedAt: this.lastKgSyncAt
		};
		try {
			const dbPath = catalogIntelligenceDbPath(resolveArtifactRoot(runtimeEnv));
			if (existsSync(dbPath)) {
				const store = new CatalogIntelligenceStore(dbPath);
				try {
					const cov = store.getCoverageSummary();
					const emb = store.getEmbeddingStats();
					deepCatalog = {
						total: cov.totalItems,
						showrunnerTotal: cov.showrunnerCloudTotal,
						showrunnerDossiers: cov.showrunnerCloudWithDossier,
						withTranscript: cov.withTranscript,
						withContactSheet: cov.withContactSheet,
						whisperModel: whisperCaps.modelName
					};
					knowledgeGraph = {
						textNeuralCount: emb.textNeuralCount,
						visualClipCount: emb.visualClipCount,
						sonicDspCount: emb.sonicDspCount,
						similarityEdgeCount: emb.similarityEdgeCount,
						dirty: this.kgSyncDirty,
						lastSyncedAt: this.lastKgSyncAt
					};
				} finally {
					store.close();
				}
			}
		} catch {
			// non-fatal
		}
		const summary: AutopilotHealthSummary = {
			downloads,
			intake,
			deepCatalog,
			knowledgeGraph,
			signalResearch: { ...this.lastSignalGapSummary }
		};
		this.lastHealth = summary;
		return summary;
	}

	private healthRefreshPromise: Promise<void> | null = null;
	private healthRefreshTimer: ReturnType<typeof setTimeout> | null = null;

	private emptyDefaultHealthSummary(): AutopilotHealthSummary {
		return {
			downloads: { active: 0, queued: 0, failed: 0 },
			intake: { total: 0, unbranded: 0, missingHandle: 0 },
			deepCatalog: {
				total: 0,
				showrunnerTotal: 0,
				showrunnerDossiers: 0,
				withTranscript: 0,
				withContactSheet: 0,
				whisperModel: null
			},
			knowledgeGraph: {
				textNeuralCount: 0,
				visualClipCount: 0,
				sonicDspCount: 0,
				similarityEdgeCount: 0,
				dirty: this.kgSyncDirty,
				lastSyncedAt: this.lastKgSyncAt
			},
			signalResearch: { ...this.lastSignalGapSummary }
		};
	}

	private scheduleBackgroundHealthRefresh(): void {
		if (this.healthRefreshPromise || process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') {
			return;
		}
		this.healthRefreshPromise = new Promise<void>((resolveRefresh) => {
			const timer = setTimeout(() => {
				this.healthRefreshTimer = null;
				try {
					this.computeHealthSummary();
				} catch {
					// non-fatal background health refresh
				} finally {
					this.healthRefreshPromise = null;
					resolveRefresh();
				}
			}, 0);
			timer.unref?.();
			this.healthRefreshTimer = timer;
		});
	}

	private effectiveAutoBrand(): boolean {
		return directorManaged() ? shouldAutopilotBrandAimv() : this.config.autoBrand;
	}

	getSnapshot(): AutopilotSnapshot {
		const managed = directorManaged();
		if (!this.lastHealth) {
			this.scheduleBackgroundHealthRefresh();
		}
		return {
			config: {
				...this.config,
				autoBrand: managed ? shouldAutopilotBrandAimv() : this.config.autoBrand,
				autoUploadBranded: managed ? false : this.config.autoUploadBranded
			},
			directorManaged: managed,
			state: this.state,
			currentStage: this.currentStage,
			deferredReason: this.deferredReason,
			running: this.running,
			lastPollAt: this.lastPollAt,
			nextPollAt: this.nextPollAt,
			lastError: this.lastError,
			stats: { ...this.stats },
			health: this.lastHealth ?? this.emptyDefaultHealthSummary(),
			recentEvents: [...this.recentEvents]
		};
	}

	async pollNow(
		trigger: 'manual' | 'scheduled' | 'boot' = 'manual',
		options?: { safeCodriveOnly?: boolean }
	): Promise<AutopilotSnapshot> {
		if (
			process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1' ||
			(trigger !== 'manual' && !this.config.enabled)
		)
			return this.getSnapshot();
		if (await this.storageBlocked()) return this.getSnapshot();
		const busyReason = this.getForegroundBusyReason();
		if (busyReason && trigger !== 'manual') {
			this.ensureForegroundListeners();
			getShowrunnerDownloadManager().setForegroundDeferred?.(true);
			this.deferredReason = busyReason;
			this.currentStage = 'yielding';
			this.pendingPollTrigger = this.pendingPollTrigger ?? trigger;
			if (Date.now() - this.lastYieldLogAt > 30_000) {
				this.lastYieldLogAt = Date.now();
				this.record('config', `Yielding scheduled Auto-Pilot poll: ${busyReason}. Will resume automatically when finished.`);
			}
			return this.getSnapshot();
		}
		if (!busyReason) {
			getShowrunnerDownloadManager().setForegroundDeferred?.(false);
			this.deferredReason = null;
		}
		if (this.running) {
			// Never silently drop a scheduled/manual poll while heavy maintenance is running
			this.pendingPollTrigger =
				trigger === 'manual' ? 'manual' : (this.pendingPollTrigger ?? trigger);
			return this.getSnapshot();
		}
		const safeCodriveOnly = options?.safeCodriveOnly === true;
		this.running = true;
		this.state = 'polling';
		this.currentStage = 'polling';
		this.lastError = null;
		const errorsBeforePoll = this.errorCount;

		try {
			const session = readStoredDesktopSession();
			const configuredSources = session ? resolveConfiguredSources(session) : [];
			const enabledSources = configuredSources.filter((s) => s.enabled);
			if (!session || enabledSources.length === 0) {
				this.state = 'disconnected';
				this.lastPollAt = new Date().toISOString();
				if (trigger === 'manual') {
					this.record('poll', 'Connect your Showrunner first to poll for new uploads.');
				}
				return this.getSnapshot();
			}

			// 1. Poll ALL enabled Showrunners + opt-in discovery feeds for new uploads
			this.stats.totalPolls += 1;
			const live = await fetchUnifiedMultiSourceCatalog();
			this.lastPollAt = new Date().toISOString();
			let remotePollError: string | null = null;
			const partialSourceIds = new Set(
				(live.sourcesSummary ?? []).filter((s) => s.partialPagination).map((s) => s.sourceId)
			);
			const hasPartialPagination = live.partialPagination === true || partialSourceIds.size > 0;
			if (hasPartialPagination) {
				const partialNames = (live.sourcesSummary ?? [])
					.filter((s) => s.partialPagination)
					.map((s) => s.sourceName)
					.join(', ');
				this.record(
					'poll',
					`Deferred auto-downloads & disk sweep for partially paginated source(s): ${partialNames || 'Showrunner'}.`
				);
			}

			if (live.source !== 'live') {
				remotePollError = live.message ?? live.code ?? 'showrunner_poll_failed';
				this.lastError = remotePollError;
				this.record('error', `Multi-source poll failed: ${remotePollError}`);
			} else {
				const autoDlSourceIds = new Set(
					enabledSources
						.filter((s) => s.autoDownload && !partialSourceIds.has(s.id))
						.map((s) => s.id)
				);
				const cutoffMs = Date.now() - this.config.lookbackDays * 86_400_000;
				const ALREADY_RENDERED_RE =
					/\(\s*branded\s*\)\s*$|\bmastered\s+broadcast\b|\bbroadcast\s*$|\b(bumper|end\s*cap)\s*$/iu;
				const brandedLibraryIndex = this.readCachedBrandedLibraryIndex();
				const sourceById = new Map(enabledSources.map((s) => [s.id, s]));
				const primaryBaseUrl = session.showrunnerBaseUrl?.replace(/\/+$/u, '') ?? null;
				let skippedIncompleteAssignments = 0;
				const pending = live.items.filter((item) => {
					if (
						item.assignmentsIncomplete ||
						item.assignmentStatus === 'unknown' ||
						item.status === 'unknown'
					) {
						skippedIncompleteAssignments += 1;
						return false;
					}
					if (item.status !== 'pending_review' && item.status !== 'draft') return false;
					// Never re-enter already branded or derived branded assets into the review queue
					if (isAlreadyBrandedSubmission(item)) return false;
					if (ALREADY_RENDERED_RE.test(item.title)) return false;
					const itemEquivDid = didEquivalenceKey(item.contentDid);
					if (
						brandedLibraryIndex.dids.has(item.contentDid) ||
						(itemEquivDid && brandedLibraryIndex.dids.has(itemEquivDid))
					) {
						return false;
					}
					const titleKey = normalizeTitleCreatorKey(item.title, item.creatorName);
					if (titleKey && brandedLibraryIndex.titleCreatorKeys.has(titleKey)) return false;
					// Enforce tag filtering only when the source explicitly configures non-empty tags
					const src = item.sourceId ? sourceById.get(item.sourceId) : undefined;
					const configuredTags = Array.isArray(src?.tags) ? src.tags.filter(Boolean) : [];
					if (
						configuredTags.length > 0 &&
						!passesSourceTagEligibility(item, configuredTags, {
							primaryShowrunnerBaseUrl: primaryBaseUrl
						})
					) {
						return false;
					}
					if (item.sourceId && !autoDlSourceIds.has(item.sourceId)) return false;
					const createdMs = Date.parse(item.createdAt);
					return Number.isNaN(createdMs) || createdMs >= cutoffMs;
				});

				// Build set of contentDids and (title, artist) keys already present in intake or download queue
				const manager = getShowrunnerDownloadManager();
				const dlSnap = manager.getSnapshot();
				const knownDids = new Set<string>();
				const knownTitleCreatorKeys = new Set<string>();
				for (const job of dlSnap.jobs) {
					const isPermanentFailure =
						job.status === 'failed' &&
						Boolean(job.errorCode && PERMANENT_DOWNLOAD_FAILURE_CODES.has(job.errorCode));
					if (
						job.status === 'queued' ||
						job.status === 'downloading' ||
						job.status === 'verifying' ||
						job.status === 'completed' ||
						job.status === 'cancelled' ||
						isPermanentFailure
					) {
						const equivDid = didEquivalenceKey(job.contentDid);
						if (equivDid) knownDids.add(equivDid);
						const k = normalizeTitleCreatorKey(job.title, job.creatorName);
						if (k) knownTitleCreatorKeys.add(k);
					}
				}
				const inventory = listBrandingReviews({ ...process.env } as Record<string, unknown>);
				for (const item of inventory.items) {
					if (item.contentDid) knownDids.add(didEquivalenceKey(item.contentDid));
					const inferredDid = extractContentDidFromFileName(item.fileName);
					if (inferredDid) knownDids.add(didEquivalenceKey(inferredDid));
					const k = normalizeTitleCreatorKey(item.label.title, item.label.artist);
					if (k) knownTitleCreatorKeys.add(k);
				}
				// Respect evicted cloud-uploaded content so disk cleanup never triggers re-downloads
				const evictedLedger = readEvictedIntakeLedger(resolveDesktopIntakeRoot());
				for (const did of evictedLedger.contentDids) {
					const equivDid = didEquivalenceKey(did);
					if (equivDid) knownDids.add(equivDid);
				}
				for (const key of evictedLedger.titleCreatorKeys) knownTitleCreatorKeys.add(key);

				const seenUnseenKeys = new Set<string>();
				const unseen = pending.filter((item) => {
					if (
						/\b(?:ocme|musicvideoshow)\s+qa\b|\bmvsqa\d*\b|ocmeco\s+production\s+reattest/iu.test(
							`${item.title} ${item.creatorName}`
						)
					) {
						return false;
					}
					const equivDid = didEquivalenceKey(item.contentDid);
					if (equivDid && knownDids.has(equivDid)) return false;
					const k = normalizeTitleCreatorKey(item.title, item.creatorName);
					if (k && (knownTitleCreatorKeys.has(k) || seenUnseenKeys.has(k))) return false;
					if (k) seenUnseenKeys.add(k);
					return true;
				});
				const liveSourcesCount = live.sourcesSummary.filter((s) => s.ok).length || 1;
				const failedSources = live.sourcesSummary.filter((s) => !s.ok);
				if (skippedIncompleteAssignments > 0) {
					this.record(
						'poll',
						`Excluded ${skippedIncompleteAssignments} submission(s) with incomplete Showrunner assignment pages from automatic intake.`
					);
				}
				if (failedSources.length > 0) {
					const names = failedSources
						.map((s) => `${s.sourceName} (${s.code ?? 'error'})`)
						.join(', ');
					this.record('error', `Partial source outage during poll: ${names}`);
				}
				if (this.config.autoDownload) {
					const resumed = manager.retryAuthFailed();
					if (resumed > 0) {
						this.record(
							'download',
							`Auto-resumed ${resumed} paused/interrupted download(s) now that Showrunner auth is active.`
						);
					}
				}

				if (this.config.autoDownload && unseen.length > 0) {
					const enq = manager.enqueue(
						unseen.map((item) => ({
							contentDid: item.contentDid,
							mediaDid: item.mediaDid,
							title: item.title,
							description: item.description,
							creatorName: item.creatorName,
							creatorEmail: item.creatorEmail,
							creatorDid: item.creatorDid,
							keywords: item.tags,
							genre: item.genre,
							sourceType: item.sourceType,
							sourceBaseUrl: item.sourceBaseUrl,
							sourceName: item.sourceName,
							kind: 'original'
						}))
					);
					if (enq.ok && (enq.added ?? 0) > 0) {
						this.stats.uploadsEnqueued += enq.added ?? 0;
						this.record(
							'download',
							`Detected ${enq.added} new upload(s) across ${liveSourcesCount} source(s) — queued for download.`
						);
					}
				} else if (trigger === 'manual') {
					this.record(
						'poll',
						`Checked ${liveSourcesCount} source(s): ${pending.length} pending, 0 new downloads needed.`
					);
				}
			}

			// 2. ALWAYS process downloaded videos already on disk (QC + Research + Auto-Brand)
			// even if remote Showrunner auth is temporarily waiting for reconnect — unless
			// a foreground broadcast render or wheel upload is active (yield CPU & SMB I/O).
			const postPollBusy = this.getForegroundBusyReason();
			if (postPollBusy) {
				this.ensureForegroundListeners();
				getShowrunnerDownloadManager().setForegroundDeferred?.(true);
				this.deferredReason = postPollBusy;
				this.currentStage = 'yielding';
				this.pendingIntakePass = true;
				this.record('config', `Yielding heavy local processing: ${postPollBusy}.`);
				this.state = remotePollError ? 'error' : this.config.enabled ? 'idle' : 'paused';
				return this.getSnapshot();
			}
			this.state = 'processing';
			await this.processPendingIntake(options);

			// 3. Keep Show Compiler synced with approved branded videos & upload to Showrunner Library
			if (!safeCodriveOnly) {
				await this.syncApprovedToShowCompiler();
			}
			if (!safeCodriveOnly && this.config.autoUploadBranded && !remotePollError) {
				this.currentStage = 'uploading';
				await this.uploadApprovedBrandedLibrary();
			}

			// Automatic cleanup has one trigger. Any error during this poll, even a
			// partial source outage or truncated pagination, leaves files for a future healthy pass.
			if (
				trigger === 'scheduled' &&
				this.config.enabled &&
				!safeCodriveOnly &&
				!remotePollError &&
				!hasPartialPagination &&
				!this.lastError &&
				this.errorCount === errorsBeforePoll
			) {
				this.currentStage = 'sweeping';
				try {
					this.runDiskSweep(false);
				} catch {
					this.record('error', 'Disk cleanup deferred. Could not verify protected files.');
				}
			}

			this.computeHealthSummary();
			this.state = remotePollError ? 'error' : this.config.enabled ? 'idle' : 'paused';
			if (this.config.enabled) {
				this.nextPollAt = new Date(Date.now() + this.config.intervalMinutes * 60_000).toISOString();
			}
			return this.getSnapshot();
		} catch (cause) {
			this.state = 'error';
			this.lastError = cause instanceof Error ? cause.message : String(cause);
			this.record('error', `Auto-Pilot error: ${this.lastError}`);
			return this.getSnapshot();
		} finally {
			this.running = false;
			this.currentStage = this.deferredReason ? 'yielding' : 'idle';
			if (this.pendingPollTrigger) {
				const followUpTrigger = this.pendingPollTrigger;
				this.pendingPollTrigger = null;
				const followUp = setTimeout(() => {
					// Never leak a manual Co-Drive-only flag into a scheduled poll.
					void this.pollNow(
						followUpTrigger,
						followUpTrigger === 'scheduled' ? undefined : options
					);
				}, 1_500);
				followUp.unref?.();
			}
		}
	}

	private async processPendingIntake(options?: { safeCodriveOnly?: boolean }): Promise<void> {
		const safeCodriveOnly = options?.safeCodriveOnly === true;
		const runtimeEnv: Record<string, unknown> = { ...process.env };
		const current = listBrandingReviews(runtimeEnv);
		const real = current.items.filter(
			(item) => !item.isTest && !item.probeError && item.byteLength > 0
		);
		let researchedTotalThisTick = 0;

		if (real.length > 0) {
			// Step A: Local ONNX + ffprobe QC analysis on any unanalyzed videos (capped at 4/tick to stay responsive)
			if (this.config.autoAnalyzeQc) {
				this.currentStage = 'qc';
				const unanalyzed = real.filter((item) => !item.analysis).slice(0, 4);
				if (unanalyzed.length > 0) {
					const res = await analyzeBrandingReviews(
						runtimeEnv,
						unanalyzed.map((item) => item.sourceSha256)
					);
					if (res.analyzedCount > 0) {
						this.stats.videosAnalyzed += res.analyzedCount;
						this.record('qc', `Completed QC & ONNX safety scan on ${res.analyzedCount} video(s).`);
					}
				}
			}

			// Step B: Run bounded Research Monster (max 2 creators/tick) for editorial creator dossiers
			// ONLY — never inject unverified SIGNAL web guesses into social branding handles.
			if (this.config.autoResearch && isEmbeddedSignalMode()) {
				this.currentStage = 'research';
				const generic = new Set(['aimvs creator', 'aimvs', 'unknown', 'unknown artist', 'creator']);
				const runtime = await getEmbeddedSignalRuntime();
				const providerEnv = await resolveSignalProviderEnv();
				const existingDocs = await runtime.db
					.prepare(`SELECT doc_slug, subject_key FROM research_documents`)
					.all<{ doc_slug: string; subject_key: string }>()
					.catch(() => ({ results: [] as Array<{ doc_slug: string; subject_key: string }> }));
				const researchedSubjectKeys = new Set<string>();
				for (const d of existingDocs.results) {
					const norm = normalizeSubjectKey(d.subject_key || d.doc_slug);
					if (norm) researchedSubjectKeys.add(norm);
				}
				const seenSubjects = new Set<string>();
				let researchedThisPass = 0;
				let moreResearchPending = false;

				const downloadJobs = getShowrunnerDownloadManager().getSnapshot().jobs ?? [];
				const findSubmissionForArtist = (artistName: string, creatorDid?: string | null) => {
					const normArtist = normalizeSubjectKey(artistName);
					return downloadJobs.find(
						(j) =>
							(creatorDid &&
								j.creatorDid &&
								(j.creatorDid === creatorDid ||
									didEquivalenceKey(j.creatorDid) === didEquivalenceKey(creatorDid))) ||
							(normArtist && normalizeSubjectKey(j.creatorName || '') === normArtist)
					);
				};

				// Prioritize unbranded videos first so their creator dossiers & handles are ready before auto-brand
				const prioritized = [...real].sort(
					(a, b) => Number(Boolean(a.brandedPath)) - Number(Boolean(b.brandedPath))
				);
				for (const item of prioritized) {
					const artist = item.label.artist.trim();
					if (!artist || generic.has(artist.toLowerCase())) continue;
					const key = normalizeSubjectKey(artist) || artist.toLowerCase();
					if (seenSubjects.has(key)) continue;
					seenSubjects.add(key);
					if (researchedSubjectKeys.has(key)) continue; // Already has a SIGNAL research document
					if (this.researchCooldown.isCoolingDown(key)) continue;

					if (researchedThisPass >= 2) {
						moreResearchPending = true;
						break;
					}

					try {
						const matchingJob = findSubmissionForArtist(artist, item.creatorDid);
						const subCtx = deriveSubmissionResearchContext({
							artist,
							creatorEmail: matchingJob?.creatorEmail,
							description: matchingJob?.description,
							genre: matchingJob?.genre
						});
						const { topic } = await createOrFindTopic(runtime.db, {
							subject: artist,
							topicKind: 'new-creator',
							featuredWork: item.label.title,
							seedHandles: item.label.handle ? [item.label.handle] : [],
							seedUrls: [],
							notes: [
								`Auto-queued by Showrunner Auto-Pilot from intake file ${item.fileName}.`,
								subCtx.contextText ? `Submission Context: ${subCtx.contextText}` : ''
							]
								.filter(Boolean)
								.join('\n')
						});
						if (topic.sourceDocSlug) {
							researchedSubjectKeys.add(key);
							continue;
						}
						const updatedMs = Date.parse(topic.updatedAt || '');
						if (
							topic.status === 'needs_operator' &&
							Number.isFinite(updatedMs) &&
							Date.now() - updatedMs < 6 * 3600_000
						) {
							this.researchCooldown.recordFailure(key, 'transient', 'awaiting_operator_sources');
							continue;
						}

						const detail = await runTopicResearch(runtime.db, topic.id, {
							workspaceRoot: runtime.workspaceRoot,
							exaApiKey: providerEnv.exaApiKey ?? resolveExaApiKey(),
							providerEnv,
							handleHints: subCtx.handleHints,
							contextText: subCtx.contextText,
							genre: matchingJob?.genre,
							creatorDid: item.creatorDid,
							actor: 'showrunner-autopilot',
							deadlineMs: 45_000
						});
						if (!detail.sourceDocSlug || detail.status === 'needs_operator') {
							this.researchCooldown.recordFailure(key, 'transient', 'needs_operator');
						} else {
							this.researchCooldown.recordSuccess(key);
						}
						researchedThisPass += 1;
						researchedTotalThisTick += 1;
						this.kgSyncDirty = true;
						this.stats.creatorsResearched += 1;
					} catch (err) {
						const info = classifyNetworkError(err);
						this.researchCooldown.recordFailure(key, info.disposition, info.message);
					}
				}
				if (researchedThisPass > 0) {
					clearResearchValidationCache();
					this.record(
						'research',
						`SIGNAL Research Monster compiled ${researchedThisPass} creator dossier(s).`
					);
				}
				if (moreResearchPending && !this.continuationTimer) {
					this.continuationTimer = setTimeout(() => {
						this.continuationTimer = null;
						void this.processIntakeOnly(safeCodriveOnly ? { safeCodriveOnly: true } : undefined);
					}, 15_000);
					this.continuationTimer.unref?.();
				}
			}

			// Step B1.5: Resolve authoritative creator social media handles directly from
			// each creator's OCME DID document (`creatorData.socialMedia`). When a creator
			// DID has no social media entries, clear any stale untrusted guesses so the
			// handle stays blank for manual operator entry or "Find Handle".
			const downloadJobsForDid = getShowrunnerDownloadManager().getSnapshot().jobs ?? [];
			const resolveItemCreatorDid = (item: {
				creatorDid?: string | null;
				contentDid?: string | null;
				label: { artist: string };
			}): string => {
				if (item.creatorDid?.trim()) return item.creatorDid.trim();
				const itemContentEquiv = item.contentDid ? didEquivalenceKey(item.contentDid) : '';
				const normArtist = normalizeSubjectKey(item.label.artist || '');
				const match = downloadJobsForDid.find(
					(j) =>
						Boolean(j.creatorDid?.trim()) &&
						((itemContentEquiv &&
							j.contentDid &&
							didEquivalenceKey(j.contentDid) === itemContentEquiv) ||
							(normArtist && normalizeSubjectKey(j.creatorName || '') === normArtist))
				);
				return match?.creatorDid?.trim() ?? '';
			};

			const didToResolve = new Map<string, { creatorDid: string; displayName: string }>();
			for (const item of real) {
				if (item.decision === 'held') continue;
				if (!isBrandedTemplateMismatched(item)) continue;
				const creatorDid = resolveItemCreatorDid(item);
				if (!creatorDid || didToResolve.has(creatorDid)) continue;
				didToResolve.set(creatorDid, {
					creatorDid,
					displayName: polishArtist(item.label.artist) || item.label.artist.trim()
				});
			}
			for (const entry of didToResolve.values()) {
				const didRes = await resolveCreatorSocialsFromDid(entry.creatorDid);
				if (didRes.status === 'resolved_with_handles') {
					upsertCreatorAttribution({
						displayName: entry.displayName || didRes.creatorName,
						creatorDid: entry.creatorDid,
						handle: didRes.primaryHandle,
						platform: didRes.primaryPlatform,
						allHandles: didRes.allHandles,
						sourceUrl: didRes.resolvedUrl ?? undefined,
						verificationSource: 'did',
						overwriteCurator: false
					});
				} else if (didRes.status === 'resolved_empty') {
					upsertCreatorAttribution({
						displayName: entry.displayName || didRes.creatorName,
						creatorDid: entry.creatorDid,
						handle: '',
						allHandles: [],
						sourceUrl: didRes.resolvedUrl ?? undefined,
						verificationSource: 'did',
						overwriteCurator: false,
						clearUntrustedWhenEmpty: true
					});
				}
			}

			// Step B2 & Step C: Auto-validate and render unbranded previews when enabled and no rebrand job is running
			let itemsForIntelligence = current.items;
			const reapedStalled = reapStalledRebrandJobs();
			if (reapedStalled.length > 0) {
				this.record(
					'brand',
					`Cleared ${reapedStalled.length} orphaned stalled rebrand job(s) (${reapedStalled.join(', ')}) so Auto-Pilot can resume.`
				);
			}
			const jobs = listRebrandJobs();
			// Process jobs oldest-to-newest so a newer successful brand clears an older failure cooldown.
			for (const job of [...jobs].reverse()) {
				this.observeRebrandJobOutcome(job);
			}
			const hasRunningRebrand = jobs.some((job) => job.status === 'running');
			if (!safeCodriveOnly && this.effectiveAutoBrand() && !hasRunningRebrand) {
				const refreshed = listBrandingReviews(runtimeEnv);
				itemsForIntelligence = refreshed.items;
				const unbranded = refreshed.items.filter(
					(item) =>
						!item.isTest &&
						!item.probeError &&
						hasBrandableVideoStream(item) &&
						isBrandedTemplateMismatched(item) &&
						item.decision !== 'held' &&
						!this.brandCooldown.isCoolingDown(item.sourceSha256)
				);
				if (unbranded.length > 0) {
					// Only auto-validate fresh (`pending`), previously unreachable (`unavailable`),
					// or `unverified` items where a curator has now entered a handle. Never churn
					// `updated_at` every 5 minutes on unchanged `unverified` items awaiting a handle.
					const needValidate = unbranded.filter(
						(item) =>
							item.researchStatus === 'pending' ||
							item.researchStatus === 'unavailable' ||
							(item.researchStatus === 'unverified' &&
								Boolean(item.label.handle?.trim()) &&
								Boolean(item.reviewerName?.trim()) &&
								item.reviewerName !== 'Auto-Pilot')
					);
					if (needValidate.length > 0) {
						await validateBrandingReviews(
							runtimeEnv,
							needValidate.map((item) => item.sourceSha256)
						);
					}

					const afterVal = listBrandingReviews(runtimeEnv);
					itemsForIntelligence = afterVal.items;
					const readyToBrandShas: string[] = [];
					let firstSaveError: string | null = null;
					let skippedSaveCount = 0;
					for (const item of afterVal.items) {
						if (
							item.isTest ||
							item.probeError ||
							!hasBrandableVideoStream(item) ||
							!isBrandedTemplateMismatched(item) ||
							item.decision === 'held' ||
							this.brandCooldown.isCoolingDown(item.sourceSha256)
						) {
							continue;
						}
						if (!['verified', 'needs_review'].includes(item.researchStatus)) continue;

						// Never downgrade or overwrite a previously approved or held review in SQLite,
						// even if its reviewerName was 'Auto-Pilot' or blank, or if listBrandingReviews
						// temporarily projected it as pending while awaiting a re-render.
						const persistedDecision = item.storedDecision ?? item.decision;
						if (persistedDecision === 'held') {
							continue;
						}
						if (persistedDecision === 'approved') {
							if (item.label.handle?.trim()) {
								readyToBrandShas.push(item.sourceSha256);
							}
							continue;
						}

						// Respect human curator saves: never rewrite a human-saved title, artist, template, or decision.
						// Note: validateBrandingReviews persists research_status with empty reviewerName + pending decision,
						// which is NOT a human save.
						const humanSaved =
							item.saved &&
							Boolean(item.reviewerName?.trim()) &&
							item.reviewerName !== 'Auto-Pilot';
						if (humanSaved) {
							if (
								item.decision === 'approved' ||
								((item.decision === 'pending' || item.decision === 'needs_correction') &&
									Boolean(item.label.handle?.trim()))
							) {
								readyToBrandShas.push(item.sourceSha256);
							}
							continue;
						}

						const artist = polishArtist(item.label.artist) || 'AIMVS Creator';
						const title = polishTitle(item.label.title, artist);
						const effectiveCreatorDid = resolveItemCreatorDid(item);
						// Pull handles ONLY from authoritative sources (creator DID or explicit curator entry).
						// Never fall back to unverified SIGNAL web-search guesses; leave blank when DID has none.
						const fromRegistry = lookupCreatorAttribution(
							{
								artist,
								creatorDid: effectiveCreatorDid || undefined
							},
							undefined,
							{ trustedOnly: true }
						);
						const handle = fromRegistry?.primaryHandle ?? '';
						const handlePlatformMatch = handle.match(/^(X|IG|YT|TikTok|Suno|Udio):/u);
						const platform =
							handlePlatformMatch?.[1] ||
							fromRegistry?.primaryPlatform ||
							item.label.platform ||
							'X';

						// Hard Attribution & Operator Approval Gates:
						// 1. NEVER brand a video without a DID-verified or curator-entered social handle —
						//    leave blank & hold in `needs_correction` so the operator can enter it or click "Find Handle".
						// 2. NEVER auto-approve (`approved`) without human operator sign-off — render branded
						//    previews with `decision: 'pending'` so the operator inspects & clicks Approve.
						const hasHandle = Boolean(handle.trim());
						const decision = hasHandle ? 'pending' : 'needs_correction';
						const classified = classifyContentTemplateAndTags({
							title,
							fileName: item.fileName,
							durationSeconds: item.durationSeconds,
							genre: item.genre,
							description: item.description,
							keywords: item.keywords,
							existingTemplate: item.label.template,
							existingContentTags: item.contentTags,
							defaultPreset: this.config.defaultPreset
						});
						const template = classified.template;
						const contentTags = classified.contentTags;
						const note =
							item.note ||
							(hasHandle
								? 'Auto-branded preview ready for operator approval.'
								: 'No social media handle in creator DID — enter handle or click Find Handle before branding.');

						// Avoid bumping updated_at on every poll when an item is already held in `needs_correction`
						// with identical metadata, which would otherwise trigger 409 stale-edit conflicts for operators.
						if (
							!hasHandle &&
							item.saved &&
							item.decision === 'needs_correction' &&
							item.label.title === title &&
							item.label.artist === artist &&
							item.label.handle === handle &&
							item.label.template === template &&
							JSON.stringify(item.contentTags) === JSON.stringify(contentTags) &&
							item.note === note
						) {
							continue;
						}

						try {
							saveBrandingReview(runtimeEnv, {
								sourceSha256: item.sourceSha256,
								sourcePath: item.filePath,
								title,
								artist,
								handle,
								platform,
								template,
								contentTags,
								decision,
								note,
								reviewerName: 'Auto-Pilot',
								expectedUpdatedAt: item.updatedAt
							});
							if (hasHandle) {
								readyToBrandShas.push(item.sourceSha256);
							}
						} catch (error) {
							skippedSaveCount += 1;
							if (!firstSaveError) {
								firstSaveError = error instanceof Error ? error.message : String(error);
							}
						}
					}

					if (firstSaveError && readyToBrandShas.length === 0) {
						this.record(
							'error',
							`Auto-brand label approval skipped ${skippedSaveCount} video(s): ${firstSaveError}`
						);
					}

					if (readyToBrandShas.length > 0) {
						const job = startRebrandJob(runtimeEnv, readyToBrandShas, {
							includePending: true,
							includeNeedsCorrection: true
						});
						this.record(
							'brand',
							`Started auto-branding preview job ${job.id} for ${readyToBrandShas.length} video(s) (${this.config.defaultPreset}) — awaiting operator approval.`
						);
					}
				}
			}

			// Step D: Deep audio + visual cinematography pass (v2) on up to 6 unanalyzed local videos
			// per poll, cumulatively enriching the Living Enriched Metadata Library.
			if (this.config.autoAnalyzeQc) {
				const artifactRoot = resolveArtifactRoot(runtimeEnv);
				const djSetsOutDir =
					typeof runtimeEnv.DJ_SETS_OUT === 'string' && runtimeEnv.DJ_SETS_OUT.trim()
						? resolve(runtimeEnv.DJ_SETS_OUT.trim())
						: join(artifactRoot, 'dj-sets-drafts-v2');
				let analyzedIntelCount = 0;
				let moreIntelPending = false;
				const enrichmentPatches: EnrichedMetadataPatch[] = [];
				for (const item of itemsForIntelligence) {
					if (item.isTest || item.probeError || item.decision === 'held') continue;
					const filePath = item.brandedPath || item.filePath;
					if (!filePath || !existsSync(filePath)) continue;
					let targetSha: string;
					try {
						targetSha = item.brandedPath ? await inventoryFileSha256(filePath) : item.sourceSha256;
					} catch {
						continue;
					}
					if (this.intelCooldown.isCoolingDown(targetSha)) continue;
					const existingIntel = await readCachedMediaIntelligence(artifactRoot, targetSha);
					if (existingIntel && (existingIntel.visualAnalysisVersion ?? 0) >= 2) continue;
					if (analyzedIntelCount >= 6) {
						moreIntelPending = true;
						break;
					}
					try {
						const intel = await analyzeMediaIntelligence({
							filePath,
							sha256: targetSha,
							durationSeconds: item.durationSeconds ?? 180,
							artifactRoot,
							deepVisual: true,
							metadataText: `${item.label.title} ${item.label.artist} ${item.note ?? ''}`
						});
						enrichmentPatches.push({
							sha256: targetSha,
							contentDid: item.contentDid ?? null,
							title: item.label.title || item.fileName,
							creatorName: item.label.artist || 'Unknown creator',
							intelligence: intel
						});
						this.intelCooldown.recordSuccess(targetSha);
						analyzedIntelCount += 1;
					} catch (err) {
						const info = classifyNetworkError(err);
						this.intelCooldown.recordFailure(targetSha, info.disposition, info.message);
					}
				}
				if (enrichmentPatches.length > 0) {
					await batchUpsertEnrichedMetadata(djSetsOutDir, enrichmentPatches).catch(() => {});
				}
				if (analyzedIntelCount > 0) {
					this.record(
						'qc',
						`Computed deep audio + visual cinematography intelligence (v2) & enriched metadata library for ${analyzedIntelCount} video(s).`
					);
				}
				if (moreIntelPending && !this.continuationTimer) {
					this.continuationTimer = setTimeout(() => {
						this.continuationTimer = null;
						void this.processIntakeOnly(safeCodriveOnly ? { safeCodriveOnly: true } : undefined);
					}, 15_000);
					this.continuationTimer.unref?.();
				}
			}
		} // end if (real.length > 0)

		// Catalog-wide always-on intelligence (runs even when local intake queue is empty!):
		// Step D2: Highest-standard Deep Catalog Analysis (FFmpeg DSP + Visual v2 + 3x3 Keyframe Sheet + Whisper small + Director's Dossier)
		const artifactRoot = resolveArtifactRoot(runtimeEnv);
		const djSetsOutDir = resolveShowCompilerOutDir(runtimeEnv);

		if (this.config.autoDeepCatalog && !isDeepCatalogBatchRunning()) {
			this.currentStage = 'deep_analyze';
			try {
				const catalogFile = join(djSetsOutDir, 'catalog-v2.json');
				let localCatalogItems: Array<Record<string, unknown>> = [];
				if (existsSync(catalogFile)) {
					try {
						const parsed = JSON.parse(readFileSync(catalogFile, 'utf8')) as {
							items?: Array<Record<string, unknown>>;
						};
						if (Array.isArray(parsed?.items)) localCatalogItems = parsed.items;
					} catch {
						// ignore corrupt local catalog json
					}
				}
				const localPathById = new Map<string, string>();
				for (const it of localCatalogItems) {
					if (typeof it.id === 'string' && typeof it.path === 'string' && it.path) {
						localPathById.set(it.id, it.path);
					}
				}
				const contextual = await getOrSyncContextualCatalog({
					outDir: djSetsOutDir,
					artifactRoot,
					runtimeEnv,
					localCatalogItems: localCatalogItems as Array<Record<string, any>>,
					forceRefresh: false
				});
				if (contextual.items.length > 0) {
					const eligibleKeys = contextual.items
						.filter((it) => !this.deepCatalogCooldown.isCoolingDown(it.key))
						.map((it) => it.key);
					const excludeKeys = contextual.items
						.filter((it) => this.deepCatalogCooldown.isCoolingDown(it.key))
						.map((it) => it.key);
					if (eligibleKeys.length > 0) {
						const deepRes = await runDeepCatalogAnalysisBatch({
							artifactRoot,
							outDir: djSetsOutDir,
							contextualItems: contextual.items,
							localPathById,
							scope: 'all',
							sortOrder: 'chronological_asc',
							limit: 2,
							concurrency: 1,
							includeWhisper: true,
							includeContactSheet: true,
							excludeKeys
						});
						for (const okItem of deepRes.succeeded) {
							this.deepCatalogCooldown.recordSuccess(okItem.itemKey);
						}
						for (const failItem of deepRes.failed) {
							const info = classifyNetworkError(new Error(failItem.error));
							this.deepCatalogCooldown.recordFailure(
								failItem.itemKey,
								info.disposition,
								failItem.error
							);
						}
						if (deepRes.succeededCount > 0) {
							this.stats.deepCatalogAnalyzed += deepRes.succeededCount;
							this.kgSyncDirty = true;
							this.record(
								'deep_analyze',
								`Deep-analyzed ${deepRes.succeededCount} catalog video(s) (FFmpeg DSP + Visual v2 + Keyframes + ${deepRes.whisperModel ?? 'Whisper'}; ${deepRes.remainingCount} remaining).`
							);
						}
					}
				}
			} catch (err) {
				const msg = err instanceof Error ? err.message : String(err);
				this.record('error', `Always-on deep catalog pass skipped: ${msg}`);
			}
		}

		// Step F: Brand-New Creator Detection across Catalog -> Automatic SIGNAL Research Initiation
		if (this.config.autoResearch && isEmbeddedSignalMode()) {
			this.currentStage = 'research';
			try {
				const runtime = await getEmbeddedSignalRuntime();
				const gapRes = await discoverSignalResearchGaps({
					artifactRoot,
					signalDb: runtime.db,
					onlyShowrunnerCloud: false,
					onlyUnresearched: true,
					minVideos: 1,
					limit: 50,
					queueTopN: 0
				});
				this.lastSignalGapSummary = {
					unresearchedCreators: gapRes.unresearchedCount,
					queuedTopics: gapRes.alreadyQueuedCount,
					researchedCreators: gapRes.researchedCount
				};
				const remainingResearchBudget = Math.max(0, 2 - researchedTotalThisTick);
				if (remainingResearchBudget > 0) {
					const downloadJobs = getShowrunnerDownloadManager().getSnapshot().jobs ?? [];
					const candidates = gapRes.gaps
						.filter(
							(g) =>
								g.signalStatus === 'unresearched' &&
								!this.researchCooldown.isCoolingDown(g.normalizedKey)
						)
						.slice(0, remainingResearchBudget);
					const providerEnv = candidates.length > 0 ? await resolveSignalProviderEnv() : null;
					let initiated = 0;
					for (const gap of candidates) {
						try {
							const matchingJob = downloadJobs.find(
								(j) => normalizeSubjectKey(j.creatorName || '') === gap.normalizedKey
							);
							const subCtx = deriveSubmissionResearchContext({
								artist: gap.creatorName,
								creatorEmail: matchingJob?.creatorEmail,
								description: matchingJob?.description,
								genre: matchingJob?.genre
							});
							const { topic } = await createOrFindTopic(runtime.db, {
								subject: gap.creatorName,
								topicKind: 'new-creator',
								featuredWork: gap.sampleTitles[0] ?? '',
								seedHandles: gap.handles,
								seedUrls: [],
								notes: [
									`Auto-initiated by Showrunner Auto-Pilot for new catalog creator (${gap.rationale})`,
									subCtx.contextText ? `Submission Context: ${subCtx.contextText}` : ''
								]
									.filter(Boolean)
									.join('\n')
							});
							await runTopicResearch(runtime.db, topic.id, {
								workspaceRoot: runtime.workspaceRoot,
								exaApiKey: providerEnv?.exaApiKey ?? resolveExaApiKey(),
								providerEnv: providerEnv ?? undefined,
								handleHints: subCtx.handleHints,
								contextText: subCtx.contextText,
								genre: matchingJob?.genre,
								actor: 'showrunner-autopilot',
								deadlineMs: 45_000
							});
							this.researchCooldown.recordSuccess(gap.normalizedKey);
							initiated += 1;
							this.stats.creatorsResearched += 1;
							this.stats.signalGapsInitiated += 1;
							this.kgSyncDirty = true;
						} catch (err) {
							const info = classifyNetworkError(err);
							this.researchCooldown.recordFailure(
								gap.normalizedKey,
								info.disposition,
								info.message
							);
						}
					}

					// Self-heal backlog: if budget remains, retry up to remainingBudget `needs_operator`
					// topics lacking a compiled dossier that haven't been tried in the last 6 hours.
					const retryBudget = Math.max(0, remainingResearchBudget - initiated);
					if (retryBudget > 0) {
						const cutoffIso = new Date(Date.now() - 6 * 3600_000).toISOString();
						const staleRows = await runtime.db
							.prepare(
								`SELECT id, subject, featured_work
								 FROM research_topics
								 WHERE status = 'needs_operator'
								   AND (source_doc_slug IS NULL OR source_doc_slug = '')
								   AND updated_at < ?
								 ORDER BY updated_at ASC
								 LIMIT ?`
							)
							.bind(cutoffIso, retryBudget * 2)
							.all<{ id: string; subject: string; featured_work: string }>()
							.catch(() => ({
								results: [] as Array<{ id: string; subject: string; featured_work: string }>
							}));

						const staleCandidates = staleRows.results
							.filter((row) => {
								const k = normalizeSubjectKey(row.subject);
								return Boolean(k) && !this.researchCooldown.isCoolingDown(k);
							})
							.slice(0, retryBudget);

						if (staleCandidates.length > 0) {
							const retryEnv = providerEnv ?? (await resolveSignalProviderEnv());
							for (const row of staleCandidates) {
								const key = normalizeSubjectKey(row.subject);
								try {
									const matchingJob = downloadJobs.find(
										(j) => normalizeSubjectKey(j.creatorName || '') === key
									);
									const subCtx = deriveSubmissionResearchContext({
										artist: row.subject,
										creatorEmail: matchingJob?.creatorEmail,
										description: matchingJob?.description,
										genre: matchingJob?.genre
									});
									const detail = await runTopicResearch(runtime.db, row.id, {
										workspaceRoot: runtime.workspaceRoot,
										exaApiKey: retryEnv.exaApiKey ?? resolveExaApiKey(),
										providerEnv: retryEnv,
										handleHints: subCtx.handleHints,
										contextText: subCtx.contextText,
										genre: matchingJob?.genre,
										actor: 'showrunner-autopilot',
										deadlineMs: 45_000
									});
									if (detail.sourceDocSlug) {
										this.researchCooldown.recordSuccess(key);
										initiated += 1;
										this.stats.creatorsResearched += 1;
										this.kgSyncDirty = true;
									} else {
										this.researchCooldown.recordFailure(key, 'transient', 'needs_operator');
									}
								} catch (err) {
									const info = classifyNetworkError(err);
									this.researchCooldown.recordFailure(key, info.disposition, info.message);
								}
							}
						}
					}

					if (initiated > 0) {
						clearResearchValidationCache();
						this.record(
							'research',
							`Initiated SIGNAL research for ${initiated} newly discovered catalog creator(s).`
						);
					}
				}
			} catch {
				// Non-fatal: SIGNAL gap check will retry next tick
			}
		}

		// Step E: Incremental Unified Multimodal Knowledge Graph + SIGNAL Ontology Sync
		if (this.config.autoKnowledgeGraphSync && !this.kgCooldown.isCoolingDown('kg-sync')) {
			try {
				// Also detect cold-start lag where catalog items lack embeddings
				let needsSync = this.kgSyncDirty;
				if (!needsSync) {
					const dbPath = catalogIntelligenceDbPath(artifactRoot);
					if (existsSync(dbPath)) {
						const store = new CatalogIntelligenceStore(dbPath);
						try {
							const cov = store.getCoverageSummary();
							const emb = store.getEmbeddingStats();
							if (
								cov.totalItems > 0 &&
								(emb.textNeuralCount < cov.totalItems || emb.visualClipCount < cov.withContactSheet)
							) {
								needsSync = true;
							}
						} finally {
							store.close();
						}
					}
				}
				if (needsSync) {
					this.currentStage = 'knowledge_graph';
					const signalRt = isEmbeddedSignalMode()
						? await getEmbeddedSignalRuntime().catch(() => null)
						: null;
					const syncRes = await syncUnifiedKnowledgeGraph({
						artifactRoot,
						signalDb: signalRt?.db ?? null,
						includeTextEmbeddings: true,
						includeVisualEmbeddings: true,
						includeSonicVectors: true,
						recomputeSimilarityEdges: true,
						projectToSignalOntology: true,
						upgradeSignalChunks: true
					});
					this.kgSyncDirty = false;
					this.lastKgSyncAt = new Date().toISOString();
					this.stats.knowledgeGraphSyncs += 1;
					this.kgCooldown.recordSuccess('kg-sync');
					if (
						syncRes.textEmbedded > 0 ||
						syncRes.visualEmbedded > 0 ||
						syncRes.signalChunksUpgraded > 0
					) {
						this.record(
							'knowledge_graph',
							`Synced Unified Knowledge Graph (+${syncRes.textEmbedded} text, +${syncRes.visualEmbedded} CLIP visual, ${syncRes.similarityEdgesWritten} similarity edges, ${syncRes.signalEntitiesProjected} SIGNAL entities).`
						);
					}
				}
			} catch (err) {
				const info = classifyNetworkError(err);
				this.kgCooldown.recordFailure('kg-sync', info.disposition, info.message);
			}
		}

		this.computeHealthSummary(runtimeEnv);
	}
}

let singleton: ShowrunnerAutopilot | null = null;

export function getShowrunnerAutopilot(): ShowrunnerAutopilot {
	if (!singleton) singleton = new ShowrunnerAutopilot();
	return singleton;
}

export function ensureShowrunnerAutopilotStarted(): void {
	getShowrunnerAutopilot().start();
}
