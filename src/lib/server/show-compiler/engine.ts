// SPDX-License-Identifier: MIT
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
	closeSync,
	createReadStream,
	createWriteStream,
	existsSync,
	lstatSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	realpathSync,
	statSync
} from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, normalize, relative, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
	areWebvhDidsEquivalent,
	deriveFallbackMediaDid,
	didEquivalenceKey,
	parseOcmeWebvhDid
} from '../../did/ocme-did.ts';

import { auditProgramming, compileProgram, isProgrammingBlocker, programItems } from '../../../../scripts/dj-sets-program.mts';
import {
	createShowrunnerLibrary,
	ShowrunnerLibraryError,
	showrunnerBrowserPreviewPath
} from '../../../../scripts/dj-sets-showrunner-library.mts';
import { prepareProgrammingInputs, replacementCatalog } from '../../../../scripts/dj-sets-data-cache.mjs';
import { loadStationEvidence } from '../../../../scripts/dj-sets-station-evidence.mjs';
import {
	archiveRenderJob,
	inspectRenderJob,
	listRenderJobs,
	recoverActiveJobs
} from '../../../../scripts/dj-sets-job-evidence.mjs';
import {
	BROADCAST_MASTER,
	DJ_SETS_FPS,
	compositeClock,
	matchesMasterClock,
	readRenderEvidence,
	targetFramesForMinutes
} from '../../../../scripts/dj-sets-runtime.mjs';
import {
	assessDeliveryPackage,
	buildRegisteredTrackList,
	DeliveryPackageError,
	prepareDeliveryPackage,
	showrunnerPlaylistCsv
} from '../../../../scripts/dj-sets-delivery-package.mjs';
import { SHOW_COMPILER_OPERATOR_ACTIONS } from '../../show-compiler/operator-actions.ts';
import {
	analyzeNightLineup,
	type AdvisoryDisposition,
	type AnalyticsCatalogCue,
	type AnalyticsCompInput
} from '../../show-compiler/analytics.ts';
import { writeJsonAtomic } from '../atomic-file.ts';
import { inventoryFileSha256, resolveDisplayDimensions, type VideoStreamProbeLike } from '../branding-inventory.ts';
import { listBrandingReviews, resolveIncomingRoot } from '../branding-service.ts';
import {
	checkContainment,
	hasForbiddenShape,
	isPathWithinMediaBoundary,
	resolveArtifactRoot,
	resolveMediaRoots
} from '../media-boundary.ts';
import { findMountForPath, readMountTableAsync } from '../storage-locations.ts';
import { listExternalDriveEntries, probeExternalDriveVideo } from './external-drive.ts';
import { getShowrunnerBrandedUploadManager } from '../showrunner-branded-upload.ts';
import {
	BRANDING_CONTENT_TAGS,
	expandBrandingContentTagAliases,
	normalizeBrandingContentTags,
	openBrandingReviewStore,
	resolveBrandingDatabasePath
} from '../branding-reviews.ts';
import {
	fetchBroadcastChannels,
	getShowrunnerWheelPublishManager,
	readBroadcastStateFile
} from '../showrunner-wheel-publish.ts';
import {
	absorbDesktopSetCookieRotation,
	buildDesktopAuthHeaders,
	ensureFreshDesktopSession,
	readStoredDesktopSession,
	toPublicDesktopSession
} from '../local-showrunner-session.ts';
import {
	getCachedAssignmentForDid,
	inspectCatalogHealth,
	isCanonicalScidDid,
	isLegacyProdDid,
	lookupCanonicalDidForItem,
	preferScidDid,
	repairCanonicalDids,
	withCatalogFileLock
} from '../catalog-self-repair.ts';
import {
	BROADCAST_TRANSITION_TEMPLATES,
	isBroadcastTransitionTemplateId,
	isTransitionDipColor,
	isTransitionEdgeEffect,
	isVisualTransitionEffectId,
	suggestCompilationTransitions,
	type CueTransitionSpec
} from '../../show-compiler/transition-templates.ts';
import {
	buildBroadcastDiscoveryReport,
	contextualInventoryScope,
	extractContextualFacets,
	getBroadcastHistory,
	readCachedBroadcastHistory
} from '../showrunner-broadcast-history.ts';
import {
	analyzeMediaIntelligence,
	intelligenceCachePath,
	readCachedMediaIntelligence
} from '../analysis/contextual-intelligence.ts';
import { runBatchIsolated } from '../resilience.ts';
import {
	draftCompilationFromConcept,
	evaluateBuilderPool,
	queryContextualCatalog,
	type BuilderPoolConfig,
	type CompilationConceptMetadata,
	type ConceptArcStyle,
	type ConceptDraftRequest,
	type ContextualAvailability,
	type NarrativeFormat,
	type RefinementRoundSummary,
	type RefinementTrace,
	type RemotePendingItem
} from '../../show-compiler/concept-drafter.ts';
import {
	batchUpsertEnrichedMetadata,
	readEnrichedMetadataLibrary,
	type EnrichedMetadataPatch
} from '../enriched-metadata-store.ts';
import { isPreviewOnly, protectedDigests } from '../director-guard.ts';
import {
	getOrSyncContextualCatalog,
	pullRemoteContextualItems,
	readCachedContextualCatalog,
	rehydrateDeepMetadataInPlace,
	syncContextualCatalog
} from '../contextual-catalog.ts';
import { refineConceptToV4 } from '../concept-refinement.ts';
import {
	CatalogIntelligenceStore,
	catalogIntelligenceDbPath,
	catalogKeyframesDir,
	getCatalogIntelligenceStore,
	type DeepCatalogSearchFilters,
	type ExplicitFlag,
	type IdealShowSlot
} from '../catalog-intelligence/store.ts';
import { runDeepCatalogAnalysisBatch } from '../catalog-intelligence/deep-analyzer.ts';
import {
	discoverSignalResearchGaps,
	findRelatedAcrossGraph,
	syncUnifiedKnowledgeGraph,
	unifiedKnowledgeSearch
} from '../catalog-intelligence/knowledge-graph-bridge.ts';
import { getEmbeddedSignalRuntime } from '../signal-runtime.ts';

function sha256LocalFile(filePath: string): string {
	const hash = createHash('sha256');
	const fd = openSync(filePath, 'r');
	const chunk = Buffer.allocUnsafe(1024 * 1024);
	try {
		for (;;) {
			const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
			if (bytesRead === 0) break;
			hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest('hex');
}

function probeLocalVideo(filePath: string): {
	durationSeconds: number;
	width?: number;
	height?: number;
	codec?: string;
	audioCodec?: string;
} | null {
	const ffprobeBin = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
	const res = spawnSync(
		ffprobeBin,
		[
			'-v',
			'error',
			'-show_entries',
			'format=duration:stream=codec_type,codec_name,width,height:stream_tags=rotate:stream_side_data=rotation',
			'-of',
			'json',
			filePath
		],
		{ encoding: 'utf8', timeout: 15_000 }
	);
	if (res.status !== 0 || !res.stdout) return null;
	try {
		const parsed = JSON.parse(res.stdout) as {
			format?: { duration?: string };
			streams?: Array<VideoStreamProbeLike & { codec_type?: string; codec_name?: string }>;
		};
		const durationSeconds = Number(parsed.format?.duration ?? 0);
		if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return null;
		const v = parsed.streams?.find((s) => s.codec_type === 'video');
		const a = parsed.streams?.find((s) => s.codec_type === 'audio');
		const display = resolveDisplayDimensions(v);
		return {
			durationSeconds,
			width: display.width ?? undefined,
			height: display.height ?? undefined,
			codec: v?.codec_name,
			audioCodec: a?.codec_name
		};
	} catch {
		return null;
	}
}

const CORRECTIONS_SCHEMA = 'aimvs-dj-sets-corrections/v1';
const RENDER_JOB_SCHEMA = 'aimvs-render-job/v1';
const MAX_JSON_BYTES = 2 * 1024 * 1024;

const TYPES: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.m4v': 'video/mp4',
	'.mov': 'video/quicktime',
	'.webm': 'video/webm',
	'.html': 'text/html; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.json': 'application/json',
	'.csv': 'text/csv; charset=utf-8',
	'.jpg': 'image/jpeg',
	'.png': 'image/png',
	'.md': 'text/markdown; charset=utf-8'
};

const CORRECTION_TEXT_LIMITS: Record<string, number> = {
	sha256: 64,
	creatorName: 300,
	creatorDid: 300,
	contentDid: 300,
	mediaDid: 300,
	splitSheetDid: 300,
	label: 200,
	artist: 300,
	genre: 120,
	brandingLabel: 200,
	brandingCatalog: 80,
	brandingStation: 120,
	brandingCredits: 500,
	isrc: 32,
	key: 32,
	note: 2000
};

/**
 * Detached serial runner. One job runs every selected comp in order; a refusal
 * is written to the job log and the remaining comps still run. Exit is non-zero
 * if any failed. The runner identity lets a restarted server recover the job.
 */
const JOB_RUNNER = `const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const job = JSON.parse(process.argv[1]);
const log = fs.openSync(job.logFile, 'a');
const write = (line) => fs.writeSync(log, line + '\\n');
write('# ' + job.schema + ' ' + job.at + ' comps=' + job.comps.join(',') + ' pid=' + process.pid);
const failed = [];
const failedRender = new Set();
const outDir = process.env.DJ_SETS_OUT || '';
for (const step of job.steps) {
	if (failedRender.has(step.compId)) continue;
	write('$ ' + step.display);
	const result = spawnSync(step.command, step.args, { cwd: job.cwd, stdio: ['ignore', log, log], env: process.env });
	if (result.status !== 0) {
		failed.push(step.compId);
		failedRender.add(step.compId);
		write('# refused ' + step.compId + ' exit=' + (result.status || 1));
	} else if (outDir && !job.review) {
		// Automatically reclaim multi-GB scratch artifacts after each stage succeeds so
		// back-to-back broadcast wheels never exhaust workstation disk space.
		if (step.kind === 'render') {
			try { fs.rmSync(path.join(outDir, step.compId, '.segment-cache'), { recursive: true, force: true }); } catch {}
		} else if (step.kind === 'master') {
			try { fs.rmSync(path.join(outDir, step.compId, 'programme-audio.wav'), { force: true }); } catch {}
		}
	}
}
write('# done ' + new Date().toISOString() + (failed.length ? ' failed=' + failed.join(',') : ' ok'));
process.exit(failed.length ? 1 : 0);
`;

export interface ShowCompilerEngineOptions {
	out: string;
	repoRoot: string;
	runtimeRoot?: string;
	reviewOnly?: boolean;
	approvalPending?: boolean;
	baseApiPath?: string;
	fetchFn?: typeof fetch;
}

export interface ShowCompilerEngine {
	readonly out: string;
	canSweep(): boolean;
	getActiveRenders(): Array<{ compId: string; log: string | null }>;
	invalidateCaches(): void;
	handle(request: Request, subPath: string, runtime?: Record<string, unknown>): Promise<Response>;
}

const renderSettledListeners = new Set<(info: { out: string; comps: string[] }) => void>();

export function onShowCompilerRenderSettled(
	listener: (info: { out: string; comps: string[] }) => void
): () => void {
	renderSettledListeners.add(listener);
	return () => {
		renderSettledListeners.delete(listener);
	};
}

function notifyRenderSettled(out: string, comps: string[]): void {
	for (const listener of renderSettledListeners) {
		try {
			listener({ out, comps });
		} catch {
			// Listeners must not break engine teardown
		}
	}
}

function jsonResponse(status: number, body: unknown): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'content-type': 'application/json; charset=utf-8',
			'cache-control': 'no-store'
		}
	});
}

async function readBoundedText(request: Request): Promise<string> {
	const buffer = await request.arrayBuffer();
	if (buffer.byteLength > MAX_JSON_BYTES) throw new Error('body too large');
	return new TextDecoder().decode(buffer);
}

function realFile(file: string): boolean {
	try {
		return statSync(realpathSync(file)).isFile();
	} catch {
		return false;
	}
}

const fileSignature = (info: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }) =>
	[info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');

const cleanTitle = (value: unknown) => (typeof value === 'string' ? value.trim().slice(0, 200) : '');

function cleanText(value: unknown, max: number): string | undefined {
	if (typeof value !== 'string') return undefined;
	const text = value.trim();
	return text ? text.slice(0, max) : '';
}

function cleanCorrection(value: unknown): Record<string, any> | null | undefined {
	if (value === null) return null;
	if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
	const raw = value as Record<string, any>;
	const next: Record<string, any> = {};
	for (const [field, max] of Object.entries(CORRECTION_TEXT_LIMITS)) {
		if (field in raw) {
			const text = cleanText(raw[field], max);
			if (text !== undefined) next[field] = text;
		}
	}
	if ('tags' in raw) {
		const tags = Array.isArray(raw.tags)
			? raw.tags
			: typeof raw.tags === 'string'
				? raw.tags.split(',')
				: [];
		next.tags = tags
			.map((tag: unknown) => (typeof tag === 'string' ? tag.trim().slice(0, 64) : ''))
			.filter(Boolean)
			.slice(0, 32);
	}
	if ('bpm' in raw) {
		const bpm = Number(raw.bpm);
		if (Number.isFinite(bpm) && bpm >= 20 && bpm <= 400) next.bpm = bpm;
	}
	if ('flaggedForReview' in raw) next.flaggedForReview = raw.flaggedForReview === true;
	if ('review' in raw) {
		if (raw.review === null) next.review = null;
		else if (raw.review && typeof raw.review === 'object') {
			const state = raw.review.state === 'resolved' ? 'resolved' : 'sent_back';
			const reason = cleanText(raw.review.reason, 500);
			next.review = {
				state,
				...(reason ? { reason } : {}),
				at: new Date().toISOString()
			};
		}
	}
	if (Object.keys(next).length === 0) return undefined;
	next.updatedAt = new Date().toISOString();
	return next;
}

function serveFileResponse(request: Request, file: string): Response {
	let info;
	try {
		info = statSync(file);
	} catch {
		return new Response('not found', { status: 404 });
	}
	if (!info.isFile()) return new Response('not found', { status: 404 });
	const type = TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
	const headers: Record<string, string> = {
		'Content-Type': type,
		'Accept-Ranges': 'bytes',
		'Cache-Control': 'no-cache',
		'X-Content-Type-Options': 'nosniff'
	};
	let start = 0;
	let end = info.size - 1;
	let status = 200;
	const rangeHeader = request.headers.get('range');
	if (rangeHeader) {
		const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
		if (!match || (!match[1] && !match[2])) {
			return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } });
		}
		if (!match[1]) {
			const suffix = Number(match[2]);
			if (!Number.isSafeInteger(suffix) || suffix <= 0) {
				return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } });
			}
			start = Math.max(0, info.size - suffix);
		} else {
			start = Number(match[1]);
			end = match[2] ? Math.min(Number(match[2]), end) : end;
		}
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || start >= info.size) {
			return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${info.size}` } });
		}
		status = 206;
		headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`;
	}
	headers['Content-Length'] = String(Math.max(0, end - start + 1));
	if (request.method === 'HEAD' || info.size === 0) {
		return new Response(null, { status, headers });
	}
	const nodeStream = createReadStream(file, { start, end });
	if (request.signal) {
		if (request.signal.aborted) {
			nodeStream.destroy();
		} else {
			request.signal.addEventListener('abort', () => nodeStream.destroy(), { once: true });
		}
	}
	const webStream = Readable.toWeb(nodeStream) as ReadableStream<Uint8Array>;
	return new Response(webStream, { status, headers });
}

// Multiple engine instances (including approval views) can target the same output.
// A compilation revision covers the entire running order, so fence edits by output.
class CompilerOutputActivity {
	attaching = false;
	catalogWrite: Promise<unknown> = Promise.resolve();
	correctionWrite: Promise<unknown> = Promise.resolve();
	stateWrite: Promise<unknown> = Promise.resolve();
	readonly renders = new Map<string, { log: string | null; local: boolean }>();

	assertEditable() {
		if (this.attaching) throw new AttachmentInProgress();
	}
}

class AttachmentInProgress extends Error {}
const outputActivity = new Map<string, CompilerOutputActivity>();

export function createShowCompilerEngine(options: ShowCompilerEngineOptions): ShowCompilerEngine {
	const OUT = resolve(options.out);
	const REPO = resolve(options.repoRoot);
	const RUNTIME_ROOT = options.runtimeRoot ? resolve(options.runtimeRoot) : undefined;
	const REVIEW_ONLY = Boolean(options.reviewOnly);
	const APPROVAL_PENDING = Boolean(options.approvalPending);
	const BASE_FILES_PREFIX = (options.baseApiPath ?? '/api/local/show-compiler').replace(/\/$/u, '') + '/files/';

	const CATALOG_FILE = join(OUT, 'catalog-v2.json');
	const STATE_FILE = join(OUT, 'state-v2.json');
	const MANIFEST_FILE = join(OUT, 'manifest-v2.json');
	const METADATA_FILE = join(dirname(OUT), 'showrunner-metadata.json');
	const CORRECTIONS_FILE = join(OUT, 'corrections.json');
	const BUILDER_CONFIG_FILE = join(OUT, 'builder-config-v1.json');

	const DEFAULT_BUILDER_CONFIG: BuilderPoolConfig = {
		onlyPlayableOnDisk: true,
		requireApproved: true,
		requireDeepAnalyzed: false,
		sourceIds: [],
		uploadedAfter: null,
		uploadedBefore: null,
		explicitMax: 'clean',
		excludeTrailers: true,
		excludeMoods: [],
		excludeTags: [],
		excludeCreators: ['Paradox'],
		requiredFormats: {},
		mustIncludeIds: [],
		hideSourceLocations: true
	};

	const VALID_NARRATIVE_FORMATS = new Set<string>([
		'short_film',
		'narrative',
		'music_video',
		'visualizer',
		'trailer',
		'bumper',
		'documentary',
		'spoken_word',
		'performance'
	]);
	let builderConfigWrite: Promise<unknown> = Promise.resolve();

	function sanitizeStringArray(raw: unknown, maxItems = 64, maxLen = 160): string[] | undefined {
		if (!Array.isArray(raw)) return undefined;
		return raw
			.filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
			.slice(0, maxItems)
			.map((v) => v.trim().slice(0, maxLen));
	}

	function sanitizeBuilderConfigPatch(raw: Record<string, unknown> | null | undefined): Partial<BuilderPoolConfig> {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
		const patch: Partial<BuilderPoolConfig> = {};
		if (typeof raw.onlyPlayableOnDisk === 'boolean') patch.onlyPlayableOnDisk = raw.onlyPlayableOnDisk;
		if (typeof raw.requireApproved === 'boolean') patch.requireApproved = raw.requireApproved;
		if (typeof raw.requireDeepAnalyzed === 'boolean') patch.requireDeepAnalyzed = raw.requireDeepAnalyzed;
		const srcIds = sanitizeStringArray(raw.sourceIds, 32, 120);
		if (srcIds) patch.sourceIds = srcIds;
		if (raw.uploadedAfter === null || typeof raw.uploadedAfter === 'string') {
			patch.uploadedAfter =
				typeof raw.uploadedAfter === 'string' && raw.uploadedAfter.trim()
					? raw.uploadedAfter.trim().slice(0, 48)
					: null;
		}
		if (raw.uploadedBefore === null || typeof raw.uploadedBefore === 'string') {
			patch.uploadedBefore =
				typeof raw.uploadedBefore === 'string' && raw.uploadedBefore.trim()
					? raw.uploadedBefore.trim().slice(0, 48)
					: null;
		}
		if (raw.explicitMax === 'clean' || raw.explicitMax === 'mild' || raw.explicitMax === 'all') {
			patch.explicitMax = raw.explicitMax;
		}
		if (typeof raw.excludeTrailers === 'boolean') patch.excludeTrailers = raw.excludeTrailers;
		const exMoods = sanitizeStringArray(raw.excludeMoods, 32, 48);
		if (exMoods) patch.excludeMoods = exMoods;
		const exTags = sanitizeStringArray(raw.excludeTags, 32, 48);
		if (exTags) patch.excludeTags = exTags;
		const exCreators = sanitizeStringArray(raw.excludeCreators, 64, 120);
		if (exCreators) patch.excludeCreators = exCreators;
		if (raw.requiredFormats && typeof raw.requiredFormats === 'object' && !Array.isArray(raw.requiredFormats)) {
			const cleanFormats: Partial<Record<NarrativeFormat, number>> = {};
			for (const [k, v] of Object.entries(raw.requiredFormats as Record<string, unknown>)) {
				if (!VALID_NARRATIVE_FORMATS.has(k)) continue;
				const num = Number(v);
				if (Number.isFinite(num) && num > 0) {
					cleanFormats[k as NarrativeFormat] = Math.min(12, Math.floor(num));
				}
			}
			patch.requiredFormats = cleanFormats;
		}
		const mustIds = sanitizeStringArray(raw.mustIncludeIds, 64, 240);
		if (mustIds) patch.mustIncludeIds = mustIds;
		if (typeof raw.hideSourceLocations === 'boolean') patch.hideSourceLocations = raw.hideSourceLocations;
		return patch;
	}

	async function readBuilderConfig(): Promise<BuilderPoolConfig> {
		try {
			const parsed = await readJson(BUILDER_CONFIG_FILE);
			if (parsed && typeof parsed === 'object') {
				return {
					...DEFAULT_BUILDER_CONFIG,
					...sanitizeBuilderConfigPatch(parsed as Record<string, unknown>)
				};
			}
		} catch {
			// Fall back to default builder config
		}
		return { ...DEFAULT_BUILDER_CONFIG };
	}

	async function writeBuilderConfig(next: BuilderPoolConfig): Promise<BuilderPoolConfig> {
		const normalized: BuilderPoolConfig = {
			...DEFAULT_BUILDER_CONFIG,
			...sanitizeBuilderConfigPatch(next as Record<string, unknown>)
		};
		const run = builderConfigWrite.then(async () => {
			await writeJsonAtomic(BUILDER_CONFIG_FILE, {
				schema: 'aimvs-builder-config/v1',
				updatedAt: new Date().toISOString(),
				...normalized
			});
			jsonCache.delete(BUILDER_CONFIG_FILE);
			return normalized;
		});
		builderConfigWrite = run.catch(() => {});
		return run;
	}

	const loadLocalEnrichedLazy = async (): Promise<Array<Record<string, any>>> =>
		existsSync(CATALOG_FILE)
			? (((await loadEnrichedCatalog(await programmingInputs(), false)).enrichedItems ?? []) as Array<Record<string, any>>)
			: [];

	async function readRawCatalogItemsFast(): Promise<Array<Record<string, any>>> {
		const parsed = await readJson(CATALOG_FILE);
		return Array.isArray(parsed?.items) ? (parsed.items as Array<Record<string, any>>) : [];
	}

	const activity = outputActivity.get(OUT) ?? new CompilerOutputActivity();
	outputActivity.set(OUT, activity);
	let recoveredPromise: Promise<void> | null = null;
	let recoveredRenders = false;
	const activeRenders = activity.renders;

	const jsonCache = new Map<string, { signature: string; value: any }>();
	async function readJson(file: string): Promise<any> {
		let info;
		try {
			info = await stat(file);
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
				jsonCache.delete(file);
				return null;
			}
			throw error;
		}
		const signature = fileSignature(info);
		const cached = jsonCache.get(file);
		if (cached?.signature === signature) return cached.value;
		const value = JSON.parse(await readFile(file, 'utf8'));
		if (fileSignature(await stat(file)) === signature) {
			jsonCache.delete(file);
			jsonCache.set(file, { signature, value });
			if (jsonCache.size > 128) {
				const firstKey = jsonCache.keys().next().value;
				if (firstKey !== undefined) jsonCache.delete(firstKey);
			}
		}
		return value;
	}

	// Only seed when stat confirms ENOENT, and write with O_EXCL ('wx') so a transient
	// EMFILE/EIO/ESTALE from existsSync can never clobber an existing state or catalog file.
	async function seedJsonIfMissing(file: string, payload: unknown): Promise<boolean> {
		try {
			await stat(file);
			return false;
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
		}
		try {
			await writeFile(file, `${JSON.stringify(payload, null, 2)}\n`, { flag: 'wx' });
			jsonCache.delete(file);
			return true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === 'EEXIST') return false;
			throw error;
		}
	}

	const MAX_COMPILATION_NUMBER = 999_999;

	function nextCompilationNumber(comps: Array<{ id?: string }>): number {
		const publishedIds = Object.keys(readBroadcastStateFile(OUT, true));
		const numbers = [...comps.map((c) => (typeof c?.id === 'string' ? c.id : '')), ...publishedIds]
			.filter((id) => /^comp-\d+$/u.test(id))
			.map((id) => Number(id.slice(5)));
		return Math.max(0, ...numbers) + 1;
	}

	let initInFlight: Promise<void> | null = null;
	async function ensureInitialized(): Promise<void> {
		if (existsSync(CATALOG_FILE) && existsSync(STATE_FILE)) return;
		if (!initInFlight) {
			initInFlight = (async () => {
				await mkdir(OUT, { recursive: true });
				const now = new Date().toISOString();
				await seedJsonIfMissing(CATALOG_FILE, {
					schema: 'aimvs-dj-sets-catalog/v2',
					generatedAt: now,
					items: []
				});
				await seedJsonIfMissing(STATE_FILE, {
					schema: 'aimvs-dj-sets-state/v2',
					revision: 0,
					updatedAt: now,
					comps: []
				});
			})().finally(() => {
				initInFlight = null;
			});
		}
		await initInFlight;
	}

	type MutableCatalog = {
		schema?: string;
		items: Array<Record<string, any>>;
		programmeMedia?: {
			bookends?: Record<string, { intro?: string; end?: string; allowIntroCut?: boolean }>;
			premiereIds?: string[];
		};
		[key: string]: unknown;
	};

	async function readFreshCatalogFromDisk(): Promise<MutableCatalog> {
		try {
			const raw = JSON.parse(await readFile(CATALOG_FILE, 'utf8'));
			if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
				return {
					...raw,
					items: Array.isArray(raw.items) ? raw.items : []
				};
			}
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code !== 'ENOENT') throw error;
		}
		return { schema: 'aimvs-dj-sets-catalog/v2', items: [] };
	}

	function mutateCatalog<T>(
		fn: (catalog: MutableCatalog) => Promise<{
			catalog?: MutableCatalog;
			write?: boolean;
			result: T;
		}>
	): Promise<T> {
		activity.assertEditable();
		const op = activity.catalogWrite
			.catch(() => undefined)
			.then(() =>
				withCatalogFileLock(OUT, async () => {
					const freshCatalog = await readFreshCatalogFromDisk();
					const outcome = await fn(freshCatalog);
					if (outcome.write !== false) {
						const nextCatalog = outcome.catalog ?? freshCatalog;
						await writeJsonAtomic(CATALOG_FILE, nextCatalog);
						jsonCache.delete(CATALOG_FILE);
						catalogCache.signature = '';
					}
					return outcome.result;
				})
			);
		activity.catalogWrite = op.catch(() => undefined);
		return op;
	}

	const cloudLibrary = createShowrunnerLibrary({
		out: OUT,
		catalog: async () => {
			await ensureInitialized();
			return readJson(CATALOG_FILE);
		},
		async admit(item: any) {
			await ensureInitialized();
			return mutateCatalog(async (catalog) => {
				let admitted = item;
				const existing = catalog.items.find(
					(entry: any) =>
						entry.id === admitted.id ||
						(entry.sha256 === admitted.sha256 &&
							(entry.contentDid === admitted.contentDid ||
								areWebvhDidsEquivalent(entry.contentDid, admitted.contentDid)) &&
							realFile(entry.path) &&
							statSync(entry.path).mtimeMs === entry.mtimeMs)
				);
				if (existing) {
					if (existing.id !== admitted.id) {
						const linked: Record<string, any> = {
							...existing,
							cloudKey: admitted.cloudKey,
							bytes: statSync(existing.path).size,
							browserPreview: admitted.browserPreview
						};
						catalog = {
							...catalog,
							items: catalog.items.map((entry: any) => (entry.id === linked.id ? linked : entry))
						};
						admitted = linked;
					} else {
						catalog = {
							...catalog,
							items: catalog.items.map((entry: any) => (entry.id === admitted.id ? admitted : entry))
						};
					}
				} else {
					catalog = { ...catalog, items: [...catalog.items, admitted] };
				}
				return { catalog, result: admitted };
			});
		},
		...(options.fetchFn ? { fetchFn: options.fetchFn } : {})
	});

	type CatalogCloudMeta = {
		id: string;
		title?: string;
		contentDid?: string;
		mediaDid?: string;
		cloudKey?: string;
	};

	let catalogCache = {
		signature: '',
		declaredPaths: new Set<string>(),
		paths: new Map<string, string>(),
		previews: new Map<string, { path: string; bytes: number; mtimeMs: number; ctimeMs: number }>(),
		shaByPath: new Map<string, string>(),
		metaByPath: new Map<string, CatalogCloudMeta>()
	};

	function resolveCatalogAllowedRoots(runtimeEnv?: Record<string, unknown>): string[] {
		try {
			const mediaRoots = resolveMediaRoots(runtimeEnv ?? (process.env as Record<string, unknown>));
			return [...new Set([...mediaRoots.roots, OUT])];
		} catch {
			return [OUT];
		}
	}

	function catalogPaths(runtimeEnv?: Record<string, unknown>) {
		if (!existsSync(CATALOG_FILE)) {
			return {
				signature: '',
				declaredPaths: new Set<string>(),
				paths: new Map<string, string>(),
				previews: new Map<string, { path: string; bytes: number; mtimeMs: number; ctimeMs: number }>(),
				shaByPath: new Map<string, string>(),
				metaByPath: new Map<string, CatalogCloudMeta>()
			};
		}
		const info = statSync(CATALOG_FILE);
		if (fileSignature(info) !== catalogCache.signature) {
			const catalog = JSON.parse(readFileSync(CATALOG_FILE, 'utf8'));
			const allowedRoots = resolveCatalogAllowedRoots(runtimeEnv);
			const declaredPaths = new Set<string>();
			const paths = new Map<string, string>();
			const previews = new Map<string, { path: string; bytes: number; mtimeMs: number; ctimeMs: number }>();
			const shaByPath = new Map<string, string>();
			const metaByPath = new Map<string, CatalogCloudMeta>();
			for (const item of Array.isArray(catalog.items) ? catalog.items : []) {
				const path = typeof item.path === 'string' ? item.path : item.id;
				if (typeof path !== 'string' || !path) continue;
				const resolvedPath = resolve(path);
				declaredPaths.add(resolvedPath);
				if (typeof item.sha256 === 'string') shaByPath.set(item.id, item.sha256);
				const cloudMeta: CatalogCloudMeta = {
					id: typeof item.id === 'string' ? item.id : resolvedPath,
					title: typeof item.title === 'string' ? item.title : typeof item.name === 'string' ? item.name : undefined,
					contentDid: typeof item.contentDid === 'string' && item.contentDid.startsWith('did:') ? item.contentDid.trim() : undefined,
					mediaDid: typeof item.mediaDid === 'string' && item.mediaDid.startsWith('did:') ? item.mediaDid.trim() : undefined,
					cloudKey: typeof item.cloudKey === 'string' ? item.cloudKey : undefined
				};
				if (cloudMeta.contentDid || cloudMeta.mediaDid) {
					metaByPath.set(resolvedPath, cloudMeta);
				}
				const containment = checkContainment(path, allowedRoots);
				if (containment.allowed) {
					paths.set(resolvedPath, containment.canonical);
				}
				const preview = item.browserPreview;
				const previewPath = preview ? showrunnerBrowserPreviewPath(OUT, item.cloudKey, item.sha256) : null;
				if (previewPath && preview.path === previewPath) {
					previews.set(previewPath, preview);
					if (cloudMeta.contentDid || cloudMeta.mediaDid) {
						metaByPath.set(resolve(previewPath), cloudMeta);
					}
				}
			}
			catalogCache = { signature: fileSignature(info), declaredPaths, paths, previews, shaByPath, metaByPath };
		}
		return catalogCache;
	}

	type CloudStreamTarget = { url: string; auth: boolean; expiresAt: number };
	const cloudStreamTargetCache = new Map<string, CloudStreamTarget>();
	const CLOUD_STREAM_TTL_MS = 8 * 60_000;

	function isCloudBackedCatalogItem(item: any): boolean {
		return Boolean(
			item &&
				((typeof item.contentDid === 'string' && item.contentDid.startsWith('did:')) ||
					(typeof item.mediaDid === 'string' && item.mediaDid.startsWith('did:')))
		);
	}

	function lookupIndexedDids(contentDid: string): { contentDid?: string; mediaDid?: string } {
		const indexPath = join(OUT, 'showrunner-cache', 'library-index.json');
		if (!existsSync(indexPath)) return {};
		let bestContentDid: string | undefined;
		let bestMediaDid: string | undefined;
		try {
			const parsed = JSON.parse(readFileSync(indexPath, 'utf8')) as {
				items?: Array<{ contentDid?: string; mediaDid?: string }>;
			};
			for (const entry of parsed.items ?? []) {
				if (!areWebvhDidsEquivalent(entry?.contentDid, contentDid)) continue;
				if (typeof entry.contentDid === 'string' && entry.contentDid.startsWith('did:')) {
					bestContentDid = preferScidDid(bestContentDid, entry.contentDid.trim(), true);
				}
				if (typeof entry.mediaDid === 'string' && entry.mediaDid.startsWith('did:')) {
					const trimmed = entry.mediaDid.trim();
					if (!bestMediaDid || (parseOcmeWebvhDid(trimmed)?.isScidFirst && !parseOcmeWebvhDid(bestMediaDid)?.isScidFirst)) {
						bestMediaDid = trimmed;
					}
				}
			}
		} catch {
			// ignore malformed index
		}
		return {
			...(bestContentDid ? { contentDid: bestContentDid } : {}),
			...(bestMediaDid ? { mediaDid: bestMediaDid } : {})
		};
	}

	function persistUpgradedCatalogDids(
		id: string,
		patch: { contentDid?: string; mediaDid?: string; creatorDid?: string }
	): Promise<void> {
		if (!id || (!patch.contentDid && !patch.mediaDid && !patch.creatorDid)) {
			return Promise.resolve();
		}
		return mutateCatalog(async (freshCatalog) => {
			if (!existsSync(CATALOG_FILE)) return { write: false, result: undefined };
			let dirty = false;
			for (const entry of freshCatalog.items) {
				if (!entry || typeof entry !== 'object' || String(entry.id ?? '') !== id) continue;
				if (patch.contentDid) {
					const curr = typeof entry.contentDid === 'string' ? entry.contentDid.trim() : '';
					const next = preferScidDid(curr, patch.contentDid, true);
					if (next && next !== curr) {
						entry.contentDid = next;
						dirty = true;
					}
				}
				if (patch.mediaDid) {
					const curr = typeof entry.mediaDid === 'string' ? entry.mediaDid.trim() : '';
					const cand = patch.mediaDid.trim();
					if (
						cand &&
						cand !== curr &&
						(!curr ||
							isLegacyProdDid(curr) ||
							(isCanonicalScidDid(cand) && !isCanonicalScidDid(curr)))
					) {
						entry.mediaDid = cand;
						dirty = true;
					}
				}
				if (patch.creatorDid) {
					const curr = typeof entry.creatorDid === 'string' ? entry.creatorDid.trim() : '';
					const next = curr
						? preferScidDid(curr, patch.creatorDid, true)
						: patch.creatorDid.trim();
					if (next && next !== curr) {
						entry.creatorDid = next;
						dirty = true;
					}
				}
			}
			return { write: dirty, catalog: freshCatalog, result: undefined };
		}).catch(() => undefined);
	}

	function isTrustedR2PresignedUrl(rawUrl: string): boolean {
		try {
			const parsed = new URL(rawUrl);
			return (
				parsed.protocol === 'https:' &&
				!parsed.username &&
				!parsed.password &&
				!parsed.port &&
				/^[a-z0-9.-]+\.[a-f0-9]{32}\.r2\.cloudflarestorage\.com$/u.test(parsed.hostname) &&
				Boolean(parsed.searchParams.get('X-Amz-Signature'))
			);
		} catch {
			return false;
		}
	}

	async function probeCloudVideoUrl(
		targetUrl: string,
		headers: Record<string, string>,
		fetchImpl: typeof fetch,
		session: ReturnType<typeof readStoredDesktopSession> = null
	): Promise<boolean> {
		try {
			const res = await fetchImpl(targetUrl, {
				method: 'GET',
				headers: { ...headers, range: 'bytes=0-1' },
				redirect: Object.keys(headers).length > 0 ? 'follow' : 'error',
				cache: 'no-store',
				signal: AbortSignal.timeout(12_000)
			});
			if (session) {
				absorbDesktopSetCookieRotation(res, session);
			}
			const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
			await res.body?.cancel().catch(() => {});
			return (res.status === 200 || res.status === 206) && (ct.startsWith('video/') || ct === 'application/octet-stream');
		} catch {
			return false;
		}
	}

	type CloudMediaMissReason =
		| 'cloud_session_disconnected'
		| 'cloud_session_expired'
		| 'cloud_legacy_did_unresolved'
		| 'cloud_not_found'
		| 'cloud_upstream_failed';

	type CloudStreamResolution =
		| {
				target: CloudStreamTarget;
				authHeaders: Record<string, string>;
				session: ReturnType<typeof readStoredDesktopSession>;
		  }
		| {
				target: null;
				reason: CloudMediaMissReason;
				status: 401 | 404;
		  };

	const cloudStreamInFlight = new Map<string, Promise<CloudStreamResolution>>();

	async function resolveCloudStreamTarget(
		meta: CatalogCloudMeta,
		forceRefresh = false
	): Promise<CloudStreamResolution> {
		const cacheKey = meta.mediaDid || meta.contentDid || meta.id;
		if (!forceRefresh) {
			const existing = cloudStreamInFlight.get(cacheKey);
			if (existing) return existing;
		}
		const op = resolveCloudStreamTargetUnlocked(meta, forceRefresh, cacheKey).finally(() => {
			if (cloudStreamInFlight.get(cacheKey) === op) {
				cloudStreamInFlight.delete(cacheKey);
			}
		});
		if (!forceRefresh) {
			cloudStreamInFlight.set(cacheKey, op);
		}
		return op;
	}

	async function resolveCloudStreamTargetUnlocked(
		meta: CatalogCloudMeta,
		forceRefresh: boolean,
		cacheKey: string
	): Promise<CloudStreamResolution> {
		const fetchImpl = options.fetchFn ?? fetch;
		const stored = readStoredDesktopSession();
		const rawOrigin = stored?.showrunnerBaseUrl || process.env.SHOWRUNNER_BASE_URL;
		if (!rawOrigin || !rawOrigin.trim()) {
			return { target: null, reason: 'cloud_session_disconnected', status: 404 };
		}
		const origin = rawOrigin.trim().replace(/\/+$/u, '');
		const ensured = stored
			? await ensureFreshDesktopSession({ session: stored, fetchFn: fetchImpl }).catch(() => null)
			: null;
		const sessionExpired = Boolean(
			stored &&
				((ensured && !ensured.ok) || toPublicDesktopSession(readStoredDesktopSession()).needsReconnect)
		);
		const freshSession = ensured && ensured.ok ? ensured.session : sessionExpired ? null : stored;
		const authHeaders: Record<string, string> = freshSession ? buildDesktopAuthHeaders(freshSession) : {};

		if (!forceRefresh) {
			const cached = cloudStreamTargetCache.get(cacheKey);
			if (cached && cached.expiresAt > Date.now()) {
				return { target: cached, authHeaders, session: freshSession };
			}
		}

		const cacheAndReturn = (url: string, auth: boolean, extraKeys: string[] = []): CloudStreamResolution => {
			if (cloudStreamTargetCache.size >= 256 && !cloudStreamTargetCache.has(cacheKey)) {
				const oldestKey = cloudStreamTargetCache.keys().next().value;
				if (oldestKey !== undefined) cloudStreamTargetCache.delete(oldestKey);
			}
			const target: CloudStreamTarget = { url, auth, expiresAt: Date.now() + CLOUD_STREAM_TTL_MS };
			cloudStreamTargetCache.set(cacheKey, target);
			for (const key of extraKeys) {
				if (key && key !== cacheKey) cloudStreamTargetCache.set(key, target);
			}
			return { target, authHeaders, session: freshSession };
		};

		const probeCandidates = async (
			candidateContentDid: string | undefined,
			candidateMediaDid: string | undefined
		): Promise<CloudStreamResolution | null> => {
			const extraKeys = [candidateMediaDid || '', candidateContentDid || ''].filter(Boolean);
			// 1. Prefer approved branded mediaDid
			if (candidateMediaDid && freshSession) {
				const mediaUrl = `${origin}/api/media/${encodeURIComponent(candidateMediaDid)}/stream`;
				if (await probeCloudVideoUrl(mediaUrl, authHeaders, fetchImpl, freshSession)) {
					return cacheAndReturn(mediaUrl, true, extraKeys);
				}
			}

			// 2. Presigned Cloudflare R2 URL for Showrunner branded master
			if (candidateContentDid && freshSession) {
				try {
					const presignRes = await fetchImpl(
						`${origin}/api/showrunner/branded/presigned-url?contentDid=${encodeURIComponent(candidateContentDid)}`,
						{ headers: authHeaders, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(12_000) }
					);
					absorbDesktopSetCookieRotation(presignRes, freshSession);
					if (presignRes.ok) {
						const payload = (await presignRes.json().catch(() => null)) as { success?: boolean; url?: string } | null;
						if (payload?.success === true && typeof payload.url === 'string' && isTrustedR2PresignedUrl(payload.url)) {
							return cacheAndReturn(payload.url, false, extraKeys);
						}
					}
				} catch {
					// continue to next source
				}
			}

			// 3. Public branded gallery stream
			if (candidateContentDid) {
				const publicUrl = `${origin}/api/public/branded/stream?contentDid=${encodeURIComponent(candidateContentDid)}`;
				if (await probeCloudVideoUrl(publicUrl, {}, fetchImpl)) {
					return cacheAndReturn(publicUrl, false, extraKeys);
				}
			}

			// 4. Direct Showrunner media stream derived from contentDid (SCID-safe fallback)
			if (candidateContentDid && candidateContentDid.includes(':content:') && freshSession) {
				const derivedMediaDid = deriveFallbackMediaDid(candidateContentDid);
				const derivedUrl = `${origin}/api/media/${encodeURIComponent(derivedMediaDid)}/stream`;
				if (await probeCloudVideoUrl(derivedUrl, authHeaders, fetchImpl, freshSession)) {
					return cacheAndReturn(derivedUrl, true, extraKeys);
				}
			}

			return null;
		};

		// Resolve best known local/cached SCID-first DIDs without incurring an extra network round-trip.
		const indexed = meta.contentDid ? lookupIndexedDids(meta.contentDid) : {};
		let effectiveContentDid = preferScidDid(meta.contentDid, indexed.contentDid, true) ?? meta.contentDid;
		let effectiveMediaDid =
			(meta.mediaDid && isCanonicalScidDid(meta.mediaDid) ? meta.mediaDid : undefined) ||
			(indexed.mediaDid && isCanonicalScidDid(indexed.mediaDid) ? indexed.mediaDid : undefined) ||
			meta.mediaDid ||
			indexed.mediaDid;
		const cachedAssignment =
			freshSession && effectiveContentDid ? getCachedAssignmentForDid(origin, effectiveContentDid) : null;
		if (cachedAssignment) {
			effectiveContentDid =
				preferScidDid(effectiveContentDid, cachedAssignment.contentDid, true) ?? effectiveContentDid;
			if (
				cachedAssignment.brandedMediaDid &&
				(!effectiveMediaDid ||
					isLegacyProdDid(effectiveMediaDid) ||
					(isCanonicalScidDid(cachedAssignment.brandedMediaDid) && !isCanonicalScidDid(effectiveMediaDid)))
			) {
				effectiveMediaDid = cachedAssignment.brandedMediaDid;
			}
		}

		if (!effectiveMediaDid && effectiveContentDid && meta.title && freshSession) {
			try {
				const live = await cloudLibrary.list({
					q: meta.title.slice(0, 120),
					kind: '',
					offset: 0,
					cacheOnly: false,
					published: false
				});
				let bestLiveMedia: string | undefined;
				let bestLiveContent: string | undefined;
				for (const entry of live.items as Array<{ contentDid?: string; mediaDid?: string }>) {
					if (
						entry.contentDid !== effectiveContentDid &&
						!areWebvhDidsEquivalent(entry.contentDid, effectiveContentDid)
					) {
						continue;
					}
					if (typeof entry.contentDid === 'string' && entry.contentDid.startsWith('did:')) {
						bestLiveContent = preferScidDid(bestLiveContent, entry.contentDid.trim(), true);
					}
					if (typeof entry.mediaDid === 'string' && entry.mediaDid.startsWith('did:')) {
						const trimmed = entry.mediaDid.trim();
						if (!bestLiveMedia || (isCanonicalScidDid(trimmed) && !isCanonicalScidDid(bestLiveMedia))) {
							bestLiveMedia = trimmed;
						}
					}
				}
				if (bestLiveContent) {
					effectiveContentDid = preferScidDid(effectiveContentDid, bestLiveContent, true) ?? effectiveContentDid;
				}
				if (bestLiveMedia) effectiveMediaDid = bestLiveMedia;
			} catch {
				// proceed to fallback probes
			}
		}

		const persistIfUpgraded = async (nextContent?: string, nextMedia?: string, nextCreator?: string) => {
			const contentChanged = Boolean(nextContent && nextContent !== meta.contentDid);
			const mediaChanged = Boolean(
				nextMedia &&
					nextMedia !== meta.mediaDid &&
					(!meta.mediaDid || isLegacyProdDid(meta.mediaDid) || (isCanonicalScidDid(nextMedia) && !isCanonicalScidDid(meta.mediaDid)))
			);
			if (contentChanged || mediaChanged || nextCreator) {
				await persistUpgradedCatalogDids(meta.id, {
					...(contentChanged ? { contentDid: nextContent } : {}),
					...(mediaChanged ? { mediaDid: nextMedia } : {}),
					...(nextCreator ? { creatorDid: nextCreator } : {})
				});
			}
		};

		await persistIfUpgraded(effectiveContentDid, effectiveMediaDid);

		const initialHit = await probeCandidates(effectiveContentDid, effectiveMediaDid);
		if (initialHit) return initialHit;

		// Self-repair: on miss with a legacy/unindexed DID (or forced retry), resolve canonical SCID-first
		// DIDs from Showrunner assignments / public gallery, persist them, and re-probe once.
		const shouldAttemptDidRepair = Boolean(
			effectiveContentDid &&
				(isLegacyProdDid(effectiveContentDid) ||
					isLegacyProdDid(effectiveMediaDid) ||
					!effectiveMediaDid ||
					forceRefresh)
		);
		if (shouldAttemptDidRepair && effectiveContentDid) {
			const canonical = await lookupCanonicalDidForItem({
				origin,
				authHeaders,
				session: freshSession,
				contentDid: effectiveContentDid,
				title: meta.title,
				fetchFn: fetchImpl,
				forceRefreshAssignments: forceRefresh && !cachedAssignment
			}).catch(() => null);
			if (canonical) {
				const upgradedContent =
					preferScidDid(effectiveContentDid, canonical.contentDid, true) ?? effectiveContentDid;
				const upgradedMedia =
					canonical.mediaDid && canonical.mediaDid !== effectiveMediaDid
						? canonical.mediaDid
						: effectiveMediaDid;
				await persistIfUpgraded(upgradedContent, upgradedMedia, canonical.creatorDid);
				if (upgradedContent !== effectiveContentDid || upgradedMedia !== effectiveMediaDid) {
					const repairedHit = await probeCandidates(upgradedContent, upgradedMedia);
					if (repairedHit) return repairedHit;
				}
				effectiveContentDid = upgradedContent;
				effectiveMediaDid = upgradedMedia;
			}
		}

		if (sessionExpired || (stored && toPublicDesktopSession(readStoredDesktopSession()).needsReconnect)) {
			return { target: null, reason: 'cloud_session_expired', status: 401 };
		}
		if (!freshSession && !stored) {
			return { target: null, reason: 'cloud_session_disconnected', status: 404 };
		}
		if (isLegacyProdDid(effectiveContentDid) || isLegacyProdDid(effectiveMediaDid)) {
			return { target: null, reason: 'cloud_legacy_did_unresolved', status: 404 };
		}
		return { target: null, reason: 'cloud_not_found', status: 404 };
	}

	async function proxyCloudMediaResponse(request: Request, meta: CatalogCloudMeta): Promise<Response> {
		const fetchImpl = options.fetchFn ?? fetch;
		const method = request.method === 'HEAD' ? 'HEAD' : 'GET';
		const range = request.headers.get('range');

		for (let attempt = 0; attempt < 2; attempt += 1) {
			const resolved = await resolveCloudStreamTarget(meta, attempt > 0);
			if (!resolved.target) {
				return new Response('source media offline', {
					status: resolved.status,
					headers: {
						'x-show-compiler-media-reason': resolved.reason,
						'cache-control': 'no-store'
					}
				});
			}

			// Presigned R2 URLs are signed specifically for GET — sending HEAD returns 403.
			// Emulate HEAD via a 1-byte Range GET, parse total size from Content-Range, and return 200 OK.
			const emulateHeadViaRange = method === 'HEAD' && !resolved.target.auth;
			const upstreamMethod = emulateHeadViaRange ? 'GET' : method;
			const reqHeaders: Record<string, string> = resolved.target.auth ? { ...resolved.authHeaders } : {};
			if (emulateHeadViaRange) {
				reqHeaders.range = 'bytes=0-0';
			} else if (range) {
				reqHeaders.range = range;
			}

			// Timeout only the header handshake (25s), never an active streaming body;
			// forward client disconnect aborts so abandoned streams close immediately.
			const controller = new AbortController();
			const onClientAbort = () => controller.abort();
			if (request.signal.aborted) {
				controller.abort();
			} else {
				request.signal.addEventListener('abort', onClientAbort, { once: true });
			}
			const headerTimer = setTimeout(() => controller.abort(), 25_000);

			try {
				const upstream = await fetchImpl(resolved.target.url, {
					method: upstreamMethod,
					headers: reqHeaders,
					redirect: resolved.target.auth ? 'follow' : 'error',
					cache: 'no-store',
					signal: controller.signal
				});
				clearTimeout(headerTimer);

				if (resolved.target.auth && resolved.session) {
					absorbDesktopSetCookieRotation(upstream, resolved.session);
				}

				if (upstream.status === 416) {
					await upstream.body?.cancel().catch(() => {});
					request.signal.removeEventListener('abort', onClientAbort);
					const headers = new Headers();
					const cr = upstream.headers.get('content-range');
					if (cr) headers.set('content-range', cr);
					return new Response(null, { status: 416, headers });
				}

				if (upstream.status === 200 || upstream.status === 206) {
					const rawCt = upstream.headers.get('content-type') || 'video/mp4';
					const mime = rawCt.split(';')[0].trim().toLowerCase();
					if (!mime.startsWith('video/') && mime !== 'application/octet-stream') {
						await upstream.body?.cancel().catch(() => {});
						request.signal.removeEventListener('abort', onClientAbort);
						cloudStreamTargetCache.delete(meta.mediaDid || meta.contentDid || meta.id);
						continue;
					}
					const headers = new Headers();
					headers.set('content-type', rawCt);
					headers.set('accept-ranges', upstream.headers.get('accept-ranges') || 'bytes');
					headers.set('cache-control', 'private, max-age=300');
					headers.set('x-show-compiler-media-source', 'showrunner-cloud');

					if (emulateHeadViaRange) {
						const cr = upstream.headers.get('content-range') || '';
						const totalMatch = cr.match(/\/(\d+)$/u);
						if (totalMatch) {
							headers.set('content-length', totalMatch[1]);
						} else if (upstream.status === 200) {
							const cl = upstream.headers.get('content-length');
							if (cl) headers.set('content-length', cl);
						}
						await upstream.body?.cancel().catch(() => {});
						request.signal.removeEventListener('abort', onClientAbort);
						return new Response(null, { status: 200, headers });
					}

					const cl = upstream.headers.get('content-length');
					if (cl) headers.set('content-length', cl);
					const cr = upstream.headers.get('content-range');
					if (cr) headers.set('content-range', cr);
					if (method === 'HEAD') {
						await upstream.body?.cancel().catch(() => {});
						request.signal.removeEventListener('abort', onClientAbort);
						return new Response(null, { status: upstream.status, headers });
					}
					return new Response(upstream.body, {
						status: upstream.status,
						headers
					});
				}
				await upstream.body?.cancel().catch(() => {});
				request.signal.removeEventListener('abort', onClientAbort);
				// Evict stale cached presigned URL or expired token and retry once
				cloudStreamTargetCache.delete(meta.mediaDid || meta.contentDid || meta.id);
			} catch {
				clearTimeout(headerTimer);
				request.signal.removeEventListener('abort', onClientAbort);
				cloudStreamTargetCache.delete(meta.mediaDid || meta.contentDid || meta.id);
			}
		}

		return new Response('source media offline', {
			status: 404,
			headers: {
				'x-show-compiler-media-reason': 'cloud_upstream_failed',
				'cache-control': 'no-store'
			}
		});
	}

	async function hydrateMissingCloudSources(compIds: string[], plans: Map<string, any>, catalog: any): Promise<number> {
		const itemById = new Map<string, any>((catalog.items ?? []).map((item: any) => [item.id, item]));
		const neededIds = new Set<string>();
		for (const compId of compIds) {
			const plan = plans.get(compId)?.plan;
			if (!plan) continue;
			for (const seg of plan.segments ?? []) {
				if (seg.kind !== 'clip' && seg.kind !== 'bumper') continue;
				const item = itemById.get(seg.id);
				if (item && !realFile(item.path) && isCloudBackedCatalogItem(item)) {
					neededIds.add(seg.id);
				}
			}
		}
		if (!neededIds.size) return 0;

		const fetchImpl = options.fetchFn ?? fetch;
		const cacheDir = join(OUT, 'showrunner-cache');
		await mkdir(cacheDir, { recursive: true });
		let hydratedCount = 0;

		const flushHydratedPatch = async (
			id: string,
			patch: { path: string; sha256?: string; bytes: number; mtimeMs: number }
		): Promise<void> => {
			await mutateCatalog(async (freshCatalog) => {
				for (const entry of freshCatalog.items) {
					if (String(entry.id ?? '') !== id) continue;
					entry.path = patch.path;
					if (patch.sha256) entry.sha256 = patch.sha256;
					entry.bytes = patch.bytes;
					entry.mtimeMs = patch.mtimeMs;
					delete entry.browserPreview;
				}
				return { catalog: freshCatalog, result: undefined };
			});
		};

		const hashFileSha256 = async (filePath: string): Promise<string> =>
			await new Promise<string>((resolveHash, rejectHash) => {
				const h = createHash('sha256');
				const stream = createReadStream(filePath);
				stream.on('data', (chunk) => h.update(chunk));
				stream.on('error', rejectHash);
				stream.on('end', () => resolveHash(h.digest('hex')));
			});

		for (const id of neededIds) {
			const item = itemById.get(id);
			if (!item) continue;
			const safeKey = createHash('sha256')
				.update(`${String(item.contentDid || '')}:${String(item.mediaDid || '')}:${String(item.id)}`)
				.digest('hex');
			const destPath = join(cacheDir, `${safeKey}-hydrated.mp4`);
			if (realFile(destPath)) {
				const existingStat = await stat(destPath).catch(() => null);
				if (existingStat && existingStat.size > 0) {
					const hydratedSha = await hashFileSha256(destPath).catch(() => undefined);
					await flushHydratedPatch(id, {
						path: destPath,
						...(hydratedSha ? { sha256: hydratedSha } : {}),
						bytes: existingStat.size,
						mtimeMs:
							typeof item.mtimeMs === 'number' && Number.isFinite(item.mtimeMs)
								? item.mtimeMs
								: existingStat.mtimeMs
					});
					hydratedCount += 1;
					continue;
				}
			}
			const resolved = await resolveCloudStreamTarget(
				{
					id: item.id,
					title: item.title ?? item.name,
					contentDid: item.contentDid,
					mediaDid: item.mediaDid,
					cloudKey: item.cloudKey
				},
				true
			);
			if (!resolved.target) continue;
			const tmpPath = `${destPath}.${randomUUID()}.part`;
			try {
				const res = await fetchImpl(resolved.target.url, {
					headers: resolved.target.auth ? resolved.authHeaders : {},
					redirect: resolved.target.auth ? 'follow' : 'error',
					cache: 'no-store',
					signal: AbortSignal.timeout(30 * 60_000)
				});
				const mime = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
				if (
					!res.ok ||
					!res.body ||
					(mime && !mime.startsWith('video/') && mime !== 'application/octet-stream')
				) {
					await res.body?.cancel().catch(() => {});
					continue;
				}
				const expectedLength = Number(res.headers.get('content-length') || 0);
				await pipeline(
					Readable.fromWeb(res.body as unknown as Parameters<typeof Readable.fromWeb>[0]),
					createWriteStream(tmpPath)
				);
				const st = await stat(tmpPath);
				if (st.size <= 0 || (expectedLength > 0 && st.size !== expectedLength)) {
					await rm(tmpPath, { force: true }).catch(() => {});
					continue;
				}
				const probedHydrated = probeLocalVideo(tmpPath);
				if (!probedHydrated || !Number.isFinite(probedHydrated.durationSeconds) || probedHydrated.durationSeconds <= 0) {
					await rm(tmpPath, { force: true }).catch(() => {});
					continue;
				}
				await rename(tmpPath, destPath);
				const hydratedSha = await hashFileSha256(destPath).catch(() => undefined);
				// Persist immediately per clip so background disk-hygiene sweeps protect
				// freshly hydrated media while remaining clips in the compilation download.
				await flushHydratedPatch(id, {
					path: destPath,
					...(hydratedSha ? { sha256: hydratedSha } : {}),
					bytes: st.size,
					// Preserve prior mtimeMs if present so plan.digest never shifts unexpectedly
					mtimeMs: typeof item.mtimeMs === 'number' && Number.isFinite(item.mtimeMs) ? item.mtimeMs : st.mtimeMs
				});
				hydratedCount += 1;
			} catch {
				await rm(tmpPath, { force: true }).catch(() => {});
			}
		}

		return hydratedCount;
	}

	function resolveCatalogMediaState(
		requested: string,
		runtimeEnv?: Record<string, unknown>
	): 'admitted' | 'offline' | 'forbidden' {
		let catalog;
		try {
			catalog = catalogPaths(runtimeEnv);
		} catch {
			return 'forbidden';
		}
		const path = resolve(requested);
		const preview = catalog.previews.get(path);
		if (preview) {
			try {
				const info = lstatSync(path);
				return info.isFile() &&
					info.size === preview.bytes &&
					info.mtimeMs === preview.mtimeMs &&
					info.ctimeMs === preview.ctimeMs
					? 'admitted'
					: 'offline';
			} catch {
				return 'offline';
			}
		}
		if (!catalog.declaredPaths.has(path)) return 'forbidden';
		if (!existsSync(path)) return 'offline';
		const allowedRoots = resolveCatalogAllowedRoots(runtimeEnv);
		const containment = checkContainment(requested, allowedRoots);
		if (!containment.allowed) {
			return containment.reason === 'file_not_found' ? 'offline' : 'forbidden';
		}
		const real = containment.canonical;
		const admitted = catalog.paths.get(path);
		if (!admitted) {
			// File was offline when catalogPaths() cached its snapshot and has since been restored
			catalog.paths.set(path, real);
			return 'admitted';
		}
		return admitted === real ? 'admitted' : 'forbidden';
	}

	function catalogShaFor(itemId: string): string | undefined {
		try {
			return catalogPaths().shaByPath.get(itemId);
		} catch {
			return undefined;
		}
	}

	async function readCorrections() {
		try {
			const parsed = JSON.parse(await readFile(CORRECTIONS_FILE, 'utf8'));
			return {
				schema: CORRECTIONS_SCHEMA,
				revision: Number(parsed?.revision) || 0,
				updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : null,
				entries: parsed?.entries && typeof parsed.entries === 'object' ? parsed.entries : {}
			};
		} catch (error) {
			if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
				return { schema: CORRECTIONS_SCHEMA, revision: 0, updatedAt: null, entries: {} };
			}
			throw error;
		}
	}

	async function writeCorrections(store: unknown) {
		await mkdir(OUT, { recursive: true });
		const tmp = `${CORRECTIONS_FILE}.${randomUUID()}.tmp`;
		await writeFile(tmp, `${JSON.stringify(store, null, 2)}\n`);
		await rename(tmp, CORRECTIONS_FILE);
	}

	function saveCorrections(body: Record<string, any>) {
		activity.assertEditable();
		const operation = activity.correctionWrite.then(async () => {
			const current = await readCorrections();
			const expected = Number(body.revision);
			if (!Number.isInteger(expected) || expected !== current.revision) {
				return {
					status: 409,
					body: {
						ok: false,
						error: 'corrections_revision_mismatch',
						revision: current.revision,
						entries: current.entries
					}
				};
			}
			const entries: Record<string, any> = { ...current.entries };
			for (const [itemId, value] of Object.entries(body.entries)) {
				if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > 4096) {
					return { status: 400, body: { ok: false, error: 'invalid_corrections' } };
				}
				const clean = cleanCorrection(value);
				if (clean === null) delete entries[itemId];
				else if (clean) {
					const sha256 = catalogShaFor(itemId);
					delete clean.sha256;
					entries[itemId] = {
						...(entries[itemId] || {}),
						...clean,
						...(sha256 ? { sha256 } : {})
					};
				}
			}
			const next = {
				schema: CORRECTIONS_SCHEMA,
				revision: current.revision + 1,
				updatedAt: new Date().toISOString(),
				entries
			};
			await writeCorrections(next);
			return {
				status: 200,
				body: {
					ok: true,
					revision: next.revision,
					updatedAt: next.updatedAt,
					entries: next.entries
				}
			};
		});
		activity.correctionWrite = operation.catch(() => {});
		return operation;
	}

	function compDraftPath(compId: string, review = false): string | null {
		if (!/^comp-\d{2,6}$/u.test(compId)) return null;
		const root = review ? join(OUT, 'review-renders') : OUT;
		return join(root, compId, `dj-sets-${compId}-v2.mp4`);
	}

	// Profile replacement can write a different lineup at the same revision.
	// Catalog repair and metadata refresh also run outside the engine write queues.
	function captureAttachmentInputs(compId: string) {
		const draft = compDraftPath(compId)!;
		const dir = dirname(draft);
		const files = [
			STATE_FILE, CATALOG_FILE, MANIFEST_FILE, METADATA_FILE, CORRECTIONS_FILE,
			draft, join(dir, 'render-plan.json'), join(dir, 'compilation.json'),
			join(dir, `dj-sets-${compId}-mastered-broadcast.mp4`),
			join(OUT, `mastering-report-broadcast-${compId}.json`)
		];
		const signature = (path: string) => {
			const info = statSync(path, { throwIfNoEntry: false });
			return info ? fileSignature(info) : null;
		};
		const original = files.map(signature);
		return () => files.every((path, index) => signature(path) === original[index]);
	}

	const catalogKinds = new WeakMap<object, Map<string, string>>();

	function normalizeTransitionSpec(raw: unknown): CueTransitionSpec | undefined {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
		const rec = raw as Record<string, unknown>;
		if (!isBroadcastTransitionTemplateId(rec.templateId)) {
			throw new Error('invalid_transition_template');
		}
		const cleanNum = (v: unknown, max: number): number | undefined => {
			if (v === undefined || v === null) return undefined;
			const n = Number(v);
			if (!Number.isFinite(n) || n < 0 || n > max) throw new Error('invalid_transition_timing');
			return Math.round(n * 100) / 100;
		};
		const audioCurve =
			rec.audioCurve === 'tri' || rec.audioCurve === 'exp' || rec.audioCurve === 'qsin' || rec.audioCurve === 'log'
				? rec.audioCurve
				: undefined;
		const source =
			rec.source === 'auto' || rec.source === 'agent' || rec.source === 'operator' ? rec.source : undefined;
		const fadeOutSeconds = cleanNum(rec.fadeOutSeconds, 6);
		const holdLastFrameSeconds = cleanNum(rec.holdLastFrameSeconds, 4);
		const pauseSeconds = cleanNum(rec.pauseSeconds, 8);
		const fadeInSeconds = cleanNum(rec.fadeInSeconds, 6);
		const visualEffect =
			rec.visualEffect !== undefined
				? isVisualTransitionEffectId(rec.visualEffect)
					? rec.visualEffect
					: (() => {
							throw new Error('invalid_transition_visual_effect');
						})()
				: undefined;
		const effectDurationSeconds = cleanNum(rec.effectDurationSeconds, 3);
		const dipColor =
			rec.dipColor !== undefined
				? isTransitionDipColor(rec.dipColor)
					? rec.dipColor
					: (() => {
							throw new Error('invalid_transition_dip_color');
						})()
				: undefined;
		const edgeEffect =
			rec.edgeEffect !== undefined
				? isTransitionEdgeEffect(rec.edgeEffect)
					? rec.edgeEffect
					: (() => {
							throw new Error('invalid_transition_edge_effect');
						})()
				: undefined;
		const rationale =
			typeof rec.rationale === 'string' && rec.rationale.trim()
				? rec.rationale.trim().slice(0, 400)
				: undefined;
		return {
			templateId: rec.templateId,
			...(fadeOutSeconds !== undefined ? { fadeOutSeconds } : {}),
			...(holdLastFrameSeconds !== undefined ? { holdLastFrameSeconds } : {}),
			...(pauseSeconds !== undefined ? { pauseSeconds } : {}),
			...(fadeInSeconds !== undefined ? { fadeInSeconds } : {}),
			...(audioCurve ? { audioCurve } : {}),
			...(visualEffect && visualEffect !== 'none' ? { visualEffect } : {}),
			...(visualEffect && visualEffect !== 'none' && effectDurationSeconds !== undefined
				? { effectDurationSeconds: Math.max(0.2, effectDurationSeconds) }
				: {}),
			...(dipColor && dipColor !== 'black' ? { dipColor } : {}),
			...(edgeEffect && edgeEffect !== 'none' ? { edgeEffect } : {}),
			...(rationale ? { rationale } : {}),
			...(source ? { source } : {})
		};
	}

	function normalizeConcept(raw: unknown): CompilationConceptMetadata | undefined {
		if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
		const rec = raw as Record<string, unknown>;
		const brief = typeof rec.brief === 'string' ? rec.brief.trim().slice(0, 1200) : '';
		if (!brief) return undefined;
		const rationaleByClipId: Record<string, string> = {};
		if (rec.rationaleByClipId && typeof rec.rationaleByClipId === 'object' && !Array.isArray(rec.rationaleByClipId)) {
			for (const [k, v] of Object.entries(rec.rationaleByClipId as Record<string, unknown>)) {
				if (typeof k === 'string' && k.trim() && typeof v === 'string' && v.trim()) {
					rationaleByClipId[k.trim().slice(0, 120)] = v.trim().slice(0, 320);
				}
			}
		}
		const remotePending: RemotePendingItem[] = [];
		if (Array.isArray(rec.remotePending)) {
			for (const entry of rec.remotePending.slice(0, 24)) {
				if (!entry || typeof entry !== 'object') continue;
				const e = entry as Record<string, unknown>;
				const contentDid = typeof e.contentDid === 'string' ? e.contentDid.trim() : '';
				const title = typeof e.title === 'string' ? e.title.trim().slice(0, 200) : '';
				const creatorName = typeof e.creatorName === 'string' ? e.creatorName.trim().slice(0, 160) : '';
				if (!contentDid || !title) continue;
				remotePending.push({
					contentDid,
					...(typeof e.mediaDid === 'string' && e.mediaDid.trim() ? { mediaDid: e.mediaDid.trim() } : {}),
					title,
					creatorName: creatorName || 'Unknown creator',
					...(typeof e.sourceBaseUrl === 'string' && e.sourceBaseUrl.trim() ? { sourceBaseUrl: e.sourceBaseUrl.trim() } : {}),
					...(typeof e.sourceName === 'string' && e.sourceName.trim() ? { sourceName: e.sourceName.trim().slice(0, 120) } : {}),
					...(e.sourceType === 'ocmeco' || e.sourceType === 'showrunner' ? { sourceType: e.sourceType } : {}),
					...(e.kind === 'branded' || e.kind === 'original' ? { kind: e.kind } : {}),
					...(typeof e.durationSeconds === 'number' && Number.isFinite(e.durationSeconds) && e.durationSeconds > 0
						? { durationSeconds: Math.round(e.durationSeconds) }
						: {}),
					...(typeof e.rationale === 'string' && e.rationale.trim() ? { rationale: e.rationale.trim().slice(0, 320) } : {})
				});
			}
		}
		let refinementTrace: RefinementTrace | undefined;
		if (rec.refinementTrace && typeof rec.refinementTrace === 'object' && !Array.isArray(rec.refinementTrace)) {
			const rt = rec.refinementTrace as Record<string, unknown>;
			const rounds: RefinementRoundSummary[] = [];
			if (Array.isArray(rt.rounds)) {
				for (const r of rt.rounds.slice(0, 5)) {
					if (!r || typeof r !== 'object') continue;
					const rr = r as Record<string, unknown>;
					const roundNum = rr.round === 1 || rr.round === 2 || rr.round === 3 ? rr.round : null;
					const verNum =
						rr.resultingVersion === 2 || rr.resultingVersion === 3 || rr.resultingVersion === 4
							? rr.resultingVersion
							: null;
					if (!roundNum || !verNum) continue;
					rounds.push({
						round: roundNum,
						resultingVersion: verNum,
						focus: typeof rr.focus === 'string' ? rr.focus.slice(0, 160) : `Round ${roundNum}`,
						newChallengersEvaluated: Number(rr.newChallengersEvaluated) || 0,
						newChallengerTitles: Array.isArray(rr.newChallengerTitles)
							? rr.newChallengerTitles
									.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
									.slice(0, 12)
									.map((t) => t.slice(0, 120))
							: [],
						clipsDeepAnalyzed: Number(rr.clipsDeepAnalyzed) || 0,
						scoreBefore: Number(rr.scoreBefore) || 0,
						scoreAfter: Number(rr.scoreAfter) || 0,
						critiqueFindings: Array.isArray(rr.critiqueFindings)
							? rr.critiqueFindings
									.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
									.slice(0, 8)
									.map((t) => t.slice(0, 220))
							: [],
						swaps: Array.isArray(rr.swaps)
							? rr.swaps
									.filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
									.slice(0, 8)
									.map((s) => ({
										slot: Number(s.slot) || 0,
										outId: typeof s.outId === 'string' ? s.outId.slice(0, 120) : '',
										outTitle: typeof s.outTitle === 'string' ? s.outTitle.slice(0, 140) : '',
										inId: typeof s.inId === 'string' ? s.inId.slice(0, 120) : '',
										inTitle: typeof s.inTitle === 'string' ? s.inTitle.slice(0, 140) : '',
										inCreator: typeof s.inCreator === 'string' ? s.inCreator.slice(0, 120) : '',
										reason: typeof s.reason === 'string' ? s.reason.slice(0, 220) : '',
										scoreDelta: Number(s.scoreDelta) || 0
									}))
							: [],
						summary: typeof rr.summary === 'string' ? rr.summary.slice(0, 320) : ''
					});
				}
			}
			if (rounds.length > 0 || typeof rt.version === 'number') {
				refinementTrace = {
					version: Number(rt.version) || rounds.length + 1,
					roundsCompleted: Number(rt.roundsCompleted) || rounds.length,
					...(typeof rt.startedFromCompId === 'string' && rt.startedFromCompId.trim()
						? { startedFromCompId: rt.startedFromCompId.trim().slice(0, 40) }
						: {}),
					initialScore: Number(rt.initialScore) || 0,
					finalScore: Number(rt.finalScore) || 0,
					totalClipsAnalyzed: Number(rt.totalClipsAnalyzed) || 0,
					totalNewChallengersEvaluated: Number(rt.totalNewChallengersEvaluated) || 0,
					enrichedMetadataWrites: Number(rt.enrichedMetadataWrites) || 0,
					completedAt:
						typeof rt.completedAt === 'string' && rt.completedAt.trim()
							? rt.completedAt.trim().slice(0, 64)
							: new Date().toISOString(),
					rounds
				};
			}
		}
		return {
			brief,
			...(typeof rec.role === 'string' && rec.role.trim() ? { role: rec.role.trim().slice(0, 120) } : {}),
			...(typeof rec.arcStyle === 'string' && rec.arcStyle.trim() ? { arcStyle: rec.arcStyle.trim().slice(0, 80) } : {}),
			...(typeof rec.companionGroup === 'string' && rec.companionGroup.trim()
				? { companionGroup: rec.companionGroup.trim().slice(0, 140) }
				: {}),
			...(typeof rec.curatorialNotes === 'string' && rec.curatorialNotes.trim()
				? { curatorialNotes: rec.curatorialNotes.trim().slice(0, 600) }
				: {}),
			...(Object.keys(rationaleByClipId).length ? { rationaleByClipId } : {}),
			...(remotePending.length ? { remotePending } : {}),
			...(refinementTrace ? { refinementTrace } : {}),
			...(typeof rec.draftedBy === 'string' && rec.draftedBy.trim() ? { draftedBy: rec.draftedBy.trim().slice(0, 80) } : {}),
			...(typeof rec.draftedAt === 'string' && rec.draftedAt.trim() ? { draftedAt: rec.draftedAt.trim().slice(0, 64) } : {})
		};
	}

	function normalizeComp(comp: any, catalog: any, { preview = false } = {}) {
		if (!comp || !/^comp-\d{2,6}$/u.test(comp.id) || typeof comp.name !== 'string') {
			throw new Error('invalid_comp');
		}
		const targetFrames = comp.targetMinutes === undefined ? undefined : targetFramesForMinutes(comp.targetMinutes);
		if (targetFrames === null) throw new Error('invalid_target_runtime');
		if (
			comp.defaultTransitionTemplate !== undefined &&
			!isBroadcastTransitionTemplateId(comp.defaultTransitionTemplate)
		) {
			throw new Error('invalid_transition_template');
		}
		let lookup = catalogKinds.get(catalog);
		if (!lookup) {
			lookup = new Map((catalog?.items ?? []).map(({ id, kind }: any) => [id, kind]));
			catalogKinds.set(catalog, lookup);
		}
		const items = comp.items ?? comp.clipIds?.map((id: string) => ({ id, kind: 'clip' }));
		if (
			!Array.isArray(items) ||
			items.some(
				(entry: any) =>
					!entry ||
					!['clip', 'bumper'].includes(entry.kind) ||
					lookup.get(entry.id) !== entry.kind ||
					(entry.role !== undefined &&
						(entry.kind !== 'bumper' || !['intro', 'end', 'premiere'].includes(entry.role)))
			)
		) {
			throw new Error('invalid_playlist_item');
		}
		const normalizedItems = items.map(({ id, kind, role, transitionToNext }: any) => {
			const cleanTransition = normalizeTransitionSpec(transitionToNext);
			return {
				id,
				kind,
				...(role ? { role } : {}),
				...(cleanTransition ? { transitionToNext: cleanTransition } : {})
			};
		});
		const clipIds = normalizedItems.filter(({ kind }: any) => kind === 'clip').map(({ id }: any) => id);
		const bookends = comp.bookends;
		const validStationCue = (id: unknown) => id === null || (typeof id === 'string' && lookup.get(id) === 'bumper');
		if (
			bookends !== undefined &&
			(!bookends ||
				typeof bookends !== 'object' ||
				Array.isArray(bookends) ||
				!validStationCue(bookends.intro) ||
				!validStationCue(bookends.end))
		) {
			throw new Error('invalid_station_bookends');
		}
		const choices = comp.premiereChoices;
		if (choices !== undefined && (!choices || typeof choices !== 'object' || Array.isArray(choices))) {
			throw new Error('invalid_premiere_choices');
		}
		const premiereChoices = Object.fromEntries(
			Object.entries(choices ?? {}).filter(
				([clipId, bumperId]) => clipIds.includes(clipId) && typeof bumperId === 'string' && lookup.get(bumperId) === 'bumper'
			)
		);
		const rawDispositions = comp.advisoryDispositions;
		const advisoryDispositions: Record<string, AdvisoryDisposition> = {};
		if (rawDispositions && typeof rawDispositions === 'object' && !Array.isArray(rawDispositions)) {
			for (const [key, val] of Object.entries(rawDispositions)) {
				if (
					typeof key === 'string' &&
					key.length > 0 &&
					key.length <= 240 &&
					val &&
					typeof val === 'object' &&
					(val as AdvisoryDisposition).decision === 'kept'
				) {
					const d = val as AdvisoryDisposition;
					advisoryDispositions[key] = {
						decision: 'kept',
						decidedAt: typeof d.decidedAt === 'string' ? d.decidedAt : new Date().toISOString(),
						...(typeof d.reason === 'string' && d.reason.trim() ? { reason: d.reason.trim().slice(0, 240) } : {}),
						...(typeof d.decidedBy === 'string' && d.decidedBy.trim()
							? { decidedBy: d.decidedBy.trim().slice(0, 80) }
							: {})
					};
				}
			}
		}
		const cleanConcept = normalizeConcept(comp.concept);
		return {
			id: comp.id,
			name: comp.name,
			title: cleanTitle(comp.title),
			clipIds,
			...(targetFrames === undefined ? {} : { targetMinutes: targetFrames / (DJ_SETS_FPS * 60) }),
			...(comp.defaultTransitionTemplate ? { defaultTransitionTemplate: comp.defaultTransitionTemplate } : {}),
			...(comp.items ? { items: normalizedItems } : {}),
			...(cleanConcept ? { concept: cleanConcept } : {}),
			...(Object.keys(advisoryDispositions).length ? { advisoryDispositions } : {}),
			...(comp.explicitStationCues === true || normalizedItems.some(({ role }: any) => role)
				? { explicitStationCues: true }
				: {
						...(Object.keys(premiereChoices).length ? { premiereChoices } : {}),
						...(bookends ? { bookends: { intro: bookends.intro, end: bookends.end } } : {})
					}),
			...(preview && comp.rotateBumpers === true ? { rotateBumpers: true } : {})
		};
	}

	let preparedInputs: any;
	let preparedSources: { catalog: any; manifest: any; metadata: any } | undefined;
	let programmingInputsInFlight: Promise<any> | null = null;
	async function programmingInputs() {
		if (programmingInputsInFlight) return programmingInputsInFlight;
		const op = (async () => {
			await ensureInitialized();
			const [catalog, manifest, metadata] = await Promise.all(
				[CATALOG_FILE, MANIFEST_FILE, METADATA_FILE].map(readJson)
			);
			if (
				!preparedSources ||
				catalog !== preparedSources.catalog ||
				manifest !== preparedSources.manifest ||
				metadata !== preparedSources.metadata
			) {
				const next = { catalog, manifest, metadata };
				preparedInputs = prepareProgrammingInputs(next);
				preparedSources = next;
			}
			return preparedInputs;
		})().finally(() => {
			if (programmingInputsInFlight === op) programmingInputsInFlight = null;
		});
		programmingInputsInFlight = op;
		return op;
	}

	function currentPlan(comp: any, inputs: any) {
		if (comp.explicitStationCues && comp.items?.length === 0) {
			return {
				plan: null,
				refusal: { code: 'compilation_empty', message: 'Add a cue to start the timeline.', detail: {} }
			};
		}
		try {
			return { plan: compileProgram(comp, inputs), refusal: null };
		} catch (error: any) {
			const rawMessage = String(error?.message ?? 'Invalid compilation plan');
			let message = rawMessage;
			const detail: Record<string, any> = { ...(error?.detail ?? {}) };
			if (/^Unknown (?:video|bumper|clip):/iu.test(rawMessage)) {
				const knownIds = new Set<string>();
				for (const entry of Array.isArray(inputs?.catalog?.items) ? inputs.catalog.items : []) {
					if (typeof entry?.id === 'string' && entry.id) knownIds.add(entry.id);
				}
				const refIds: string[] = Array.isArray(comp?.items) && comp.items.length
					? comp.items
							.map((entry: any) => (typeof entry === 'string' ? entry : entry?.id))
							.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
					: Array.isArray(comp?.clipIds)
						? comp.clipIds.filter((id: unknown): id is string => typeof id === 'string' && id.length > 0)
						: [];
				const missingIds = [...new Set(refIds.filter((id) => !knownIds.has(id)))];
				if (missingIds.length > 0) {
					detail.missingIds = missingIds;
					detail.missingCount = missingIds.length;
					const preview = missingIds.slice(0, 3).join(', ');
					const extra = missingIds.length > 3 ? ` (+${missingIds.length - 3} more)` : '';
					message = `${missingIds.length} clip${missingIds.length === 1 ? '' : 's'} missing from synced local library (${preview}${extra}). Approve & sync in Brand & Label or remove unavailable cues.`;
				}
			}
			return {
				plan: null,
				refusal: {
					code: error?.code ?? 'compilation_plan_invalid',
					message,
					detail
				}
			};
		}
	}

	async function readRenderedPlan(
		compId: string,
		review = false,
		current?: ReturnType<typeof compileProgram> | null
	) {
		const draft = compDraftPath(compId, review);
		if (!draft) return { rendered: false, plan: null as any, audioMix: {} as Record<string, number>, artifact: null as any };
		const dir = dirname(draft);
		if (review && !lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
			return { rendered: false, plan: null as any, audioMix: {} as Record<string, number>, artifact: null as any };
		}
		if (!realFile(draft)) return { rendered: false, plan: null as any, audioMix: {} as Record<string, number>, artifact: null as any };
		const [plan, evidence] = await Promise.all([
			readJson(join(dir, 'render-plan.json')),
			readJson(join(dir, 'compilation.json'))
		]);
		return { rendered: true, ...readRenderEvidence(plan, evidence, statSync(draft), current) };
	}

	async function readMaster(compId: string, rendered: any, target = 'broadcast', review = false) {
		const { plan, artifact, audioMix } = rendered;
		const draft = compDraftPath(compId, review);
		if (!draft || !plan) return null;
		const suffix = target === 'publication' ? 'mastered' : 'mastered-broadcast';
		const master = join(dirname(draft), `dj-sets-${compId}-${suffix}.mp4`);
		if (!realFile(master)) return null;
		const report = await readJson(
			join(review ? join(OUT, 'review-renders') : OUT, `mastering-report-${target}-${compId}.json`)
		);
		const entry = report?.comps?.find(({ comp }: any) => comp === compId);
		const masterStat = statSync(master);
		const targetLufs = target === 'publication' ? -14 : BROADCAST_MASTER.integratedLufs;
		const profileCurrent = target !== 'broadcast' || report?.profile === BROADCAST_MASTER.id;
		const peakCeiling = target === 'broadcast' && profileCurrent ? BROADCAST_MASTER.truePeakDbtp : -1;
		const binding = entry?.renderArtifact;
		const bound =
			binding &&
			artifact &&
			binding.planDigest === plan.digest &&
			binding.bytes === artifact.bytes &&
			binding.mtimeMs === artifact.mtimeMs &&
			JSON.stringify(binding.audioMix) === JSON.stringify(audioMix) &&
			entry.mtimeMs === masterStat.mtimeMs;
		if (
			(binding && !bound) ||
			entry?.planDigest !== plan.digest ||
			entry.output !== master ||
			masterStat.mtimeMs < statSync(draft).mtimeMs ||
			entry.bytes !== masterStat.size ||
			!/^[a-f0-9]{64}$/u.test(entry.sha256) ||
			!matchesMasterClock(plan, entry) ||
			!Number.isFinite(entry.verified_i) ||
			Math.abs(entry.verified_i - targetLufs) > 0.5 ||
			!Number.isFinite(entry.verified_tp) ||
			entry.verified_tp > peakCeiling
		) {
			return null;
		}
		return {
			path: master,
			integratedLufs: entry.verified_i,
			truePeakDbtp: entry.verified_tp,
			bound: Boolean(bound),
			profileCurrent,
			videoMode: report.video,
			sha256: entry.sha256,
			bytes: masterStat.size,
			mtimeMs: masterStat.mtimeMs,
			dev: masterStat.dev,
			ino: masterStat.ino
		};
	}

	async function auditStateProgramming(state: any, inputs: any, plans: Map<string, any> | null = null) {
		const rows = state.comps.map((draft: any) => ({
			compId: draft.id,
			draft,
			...(plans?.get(draft.id) ?? currentPlan(draft, inputs))
		}));
		const provenance = await loadStationEvidence(
			inputs.catalog,
			state.comps,
			rows.map(({ plan }: any) => plan),
			readJson
		);
		const audit = auditProgramming(rows, { ...inputs, provenance });
		const planRefusals = rows
			.filter(({ refusal }: any) => refusal && refusal.code !== 'compilation_empty')
			.map(({ compId, refusal }: any) => ({ compId, ...refusal }));
		return { ...audit, ok: audit.ok && !planRefusals.length, revision: state.revision, planRefusals };
	}

	const findingsFor = (audit: any, comps: string[]) =>
		audit.issues.filter(({ compIds }: any) => compIds.some((id: string) => comps.includes(id)));
	const blockersFor = (audit: any, comps: string[]) => findingsFor(audit, comps).filter(isProgrammingBlocker);

	function sourceProblems(plan: any, catalog: any, opts: { allowCloudBacked?: boolean } = {}) {
		if (!plan) return [];
		const items = new Map<string, any>(catalog.items.map((item: any) => [item.id, item]));
		const used = new Set<string>(
			plan.segments.filter(({ kind }: any) => kind === 'clip' || kind === 'bumper').map(({ id }: any) => id)
		);
		return [...used].flatMap((id) => {
			const item = items.get(id);
			if (
				item &&
				Number.isFinite(item.durationSeconds) &&
				item.durationSeconds > 0 &&
				((opts.allowCloudBacked && isCloudBackedCatalogItem(item)) || realFile(item.path))
			) {
				return [];
			}
			return [{ code: 'render_source_not_readable', id, message: `Replace the unreadable source: ${item?.name ?? id}.` }];
		});
	}

	async function activeRender(compId: string) {
		const current = activeRenders.get(compId);
		if (!current) return null;
		if (current.local) return { log: current.log, status: 'running' };
		const evidence = await inspectRenderJob(join(OUT, current.log ?? ''));
		if (evidence.status === 'running') return { log: current.log, status: 'running' };
		if (activeRenders.get(compId) === current) activeRenders.delete(compId);
		return null;
	}

	async function planStatus() {
		await ensureInitialized();
		const [state, inputs, corrected] = await Promise.all([
			readJson(STATE_FILE),
			programmingInputs(),
			readCorrections()
		]);
		const comps = await Promise.all(
			state.comps.map(async (comp: any) => {
				const { plan, refusal } = currentPlan(comp, inputs);
				const previous = await readRenderedPlan(comp.id, false, plan);
				const { rendered, plan: renderedPlan } = previous;
				const [master, renderJob, reviewRender] = await Promise.all([
					readMaster(comp.id, previous),
					activeRender(comp.id),
					readRenderedPlan(comp.id, true, plan)
				]);
				const reviewMaster = reviewRender.plan
					? await readMaster(comp.id, reviewRender, 'broadcast', true)
					: null;
				const runtimeSeconds = plan ? compositeClock(plan).totalFrames / plan.fps : null;
				return {
					compId: comp.id,
					name: comp.name,
					title: cleanTitle(comp.title),
					runtimeSeconds,
					targetSeconds: runtimeSeconds,
					plan,
					refusal,
					rendered,
					renderedPlan,
					technicalIssues: sourceProblems(plan, inputs.catalog, { allowCloudBacked: true }),
					deliveryReadiness: assessDeliveryPackage(plan, inputs.catalog, corrected.entries),
					renderJob,
					reviewRender: reviewRender.plan && {
						plan: reviewRender.plan,
						matchesCurrent: plan?.digest === reviewRender.plan.digest,
						master: reviewMaster?.profileCurrent
							? {
									integratedLufs: reviewMaster.integratedLufs,
									truePeakDbtp: reviewMaster.truePeakDbtp,
									bound: reviewMaster.bound
								}
							: null
					},
					broadcastMaster: master && {
						integratedLufs: master.integratedLufs,
						truePeakDbtp: master.truePeakDbtp,
						profileCurrent: master.profileCurrent,
						bound: master.bound
					},
					matchesRender: Boolean(plan && plan.digest === renderedPlan?.digest),
					planned: Boolean(plan),
					exact: renderedPlan ? renderedPlan.totalFrames === renderedPlan.targetFrames : null,
					usedSeconds: plan?.sourceSeconds ?? (refusal?.detail?.usedFrames ?? 0) / 30,
					fillSeconds: 0,
					over: false
				};
			})
		);
		const programming = await auditStateProgramming(
			state,
			inputs,
			new Map(comps.map(({ compId, plan, refusal }: any) => [compId, { plan, refusal }]))
		);
		return {
			schema: 'aimvs-editor-plan-status/v1',
			revision: state.revision,
			fps: 30,
			reviewOnly: REVIEW_ONLY,
			approvalPending: APPROVAL_PENDING,
			comps,
			programming
		};
	}

	function queueStateWrite<T>(write: () => Promise<T>): Promise<T> {
		activity.assertEditable();
		const operation = activity.stateWrite.then(write);
		activity.stateWrite = operation.catch(() => {});
		return operation;
	}

	async function writeState(current: any, comps: any[]) {
		await mkdir(OUT, { recursive: true });
		const next = { ...current, revision: current.revision + 1, updatedAt: new Date().toISOString(), comps };
		const tmp = `${STATE_FILE}.${randomUUID()}.tmp`;
		try {
			await writeFile(tmp, `${JSON.stringify(next, null, 2)}\n`);
			await rename(tmp, STATE_FILE);
			jsonCache.delete(STATE_FILE);
		} finally {
			await rm(tmp, { force: true });
		}
		return next.revision;
	}

	function createCompilation(body: any) {
		return queueStateWrite(async () => {
			const title = typeof body?.title === 'string' ? body.title.trim() : '';
			if (!title || title.length > 200 || !Number.isSafeInteger(body?.revision)) {
				return { status: 400, body: { ok: false, error: 'invalid_compilation_title_or_revision' } };
			}
			await ensureInitialized();
			const current = await readJson(STATE_FILE);
			if (body.revision !== current.revision) {
				return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
			}
			const number = nextCompilationNumber(current.comps);
			if (number > MAX_COMPILATION_NUMBER) {
				return {
					status: 409,
					body: {
						ok: false,
						error: 'compilation_capacity_exhausted',
						message: `This lineup has reached its ${MAX_COMPILATION_NUMBER}-compilation limit.`
					}
				};
			}
			const rawTarget = Number(body?.targetMinutes);
			const targetMinutes =
				Number.isFinite(rawTarget) && rawTarget >= 5 && rawTarget <= 180 ? Math.round(rawTarget) : undefined;
			const compilation = {
				id: `comp-${String(number).padStart(2, '0')}`,
				name: title,
				title,
				...(targetMinutes !== undefined ? { targetMinutes } : {}),
				clipIds: [],
				items: [],
				explicitStationCues: true
			};
			const revision = await writeState(current, [...current.comps, compilation]);
			return { status: 201, body: { ok: true, revision, compilation } };
		});
	}

	function deleteCompilation(compId: string, expectedRevision: number) {
		return queueStateWrite(async () => {
			if (!/^comp-\d{2,6}$/u.test(compId) || !Number.isSafeInteger(expectedRevision)) {
				return { status: 400, body: { ok: false, error: 'invalid_comp_or_revision' } };
			}
			const running = await activeRender(compId);
			if (running) {
				return { status: 409, body: { ok: false, error: 'render_already_running', ...running } };
			}
			await ensureInitialized();
			const current = await readJson(STATE_FILE);
			if (expectedRevision !== current.revision) {
				return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
			}
			const nextComps = current.comps.filter((c: any) => c.id !== compId);
			if (nextComps.length === current.comps.length) {
				return { status: 404, body: { ok: false, error: 'comp_not_in_state' } };
			}
			const revision = await writeState(current, nextComps);
			return { status: 200, body: { ok: true, revision, deletedCompId: compId, comps: nextComps } };
		});
	}

	function reorderCompilations(body: any) {
		return queueStateWrite(async () => {
			if (!Array.isArray(body?.order) || !Number.isSafeInteger(body?.revision)) {
				return { status: 400, body: { ok: false, error: 'invalid_reorder_request' } };
			}
			await ensureInitialized();
			const current = await readJson(STATE_FILE);
			if (body.revision !== current.revision) {
				return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
			}
			const byId = new Map<string, any>(current.comps.map((c: any) => [c.id, c]));
			const requestedOrder = body.order.map(String);
			if (
				requestedOrder.length !== byId.size ||
				new Set(requestedOrder).size !== byId.size ||
				requestedOrder.some((id: string) => !byId.has(id))
			) {
				return { status: 400, body: { ok: false, error: 'invalid_comp_order' } };
			}
			const reordered = requestedOrder.map((id: string) => byId.get(id));
			const revision = await writeState(current, reordered);
			return { status: 200, body: { ok: true, revision, comps: reordered } };
		});
	}

	function moveCueAcrossCompilations(body: any) {
		return queueStateWrite(async () => {
			const { fromCompId, fromIndex, toCompId, toIndex, revision: expectedRevision } = body ?? {};
			if (
				!/^comp-\d{2,6}$/u.test(fromCompId ?? '') ||
				!/^comp-\d{2,6}$/u.test(toCompId ?? '') ||
				fromCompId === toCompId ||
				!Number.isInteger(fromIndex) ||
				fromIndex < 0 ||
				!Number.isSafeInteger(expectedRevision)
			) {
				return { status: 400, body: { ok: false, error: 'invalid_move_cue_request' } };
			}
			await ensureInitialized();
			const current = await readJson(STATE_FILE);
			if (expectedRevision !== current.revision) {
				return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
			}
			const fromComp = current.comps.find((c: any) => c.id === fromCompId);
			const toComp = current.comps.find((c: any) => c.id === toCompId);
			if (!fromComp || !toComp) {
				return { status: 404, body: { ok: false, error: 'comp_not_in_state' } };
			}
			const fromItems = Array.isArray(fromComp.items)
				? [...fromComp.items]
				: (fromComp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));
			const toItems = Array.isArray(toComp.items)
				? [...toComp.items]
				: (toComp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' }));
			if (fromIndex >= fromItems.length) {
				return { status: 400, body: { ok: false, error: 'cue_index_out_of_range' } };
			}
			const [moved] = fromItems.splice(fromIndex, 1);
			const insertAt =
				Number.isInteger(toIndex) && toIndex >= 0 && toIndex <= toItems.length ? toIndex : toItems.length;
			toItems.splice(insertAt, 0, moved);
			const nextComps = current.comps.map((c: any) => {
				if (c.id === fromCompId) {
					return {
						...c,
						items: fromItems,
						clipIds: fromItems.filter((i: any) => i.kind === 'clip').map((i: any) => i.id),
						explicitStationCues: true
					};
				}
				if (c.id === toCompId) {
					return {
						...c,
						items: toItems,
						clipIds: toItems.filter((i: any) => i.kind === 'clip').map((i: any) => i.id),
						explicitStationCues: true
					};
				}
				return c;
			});
			const revision = await writeState(current, nextComps);
			return { status: 200, body: { ok: true, revision, moved, comps: nextComps } };
		});
	}

	function saveState(body: any) {
		return queueStateWrite(async () => {
			await ensureInitialized();
			const [current, catalog] = await Promise.all([readJson(STATE_FILE), readJson(CATALOG_FILE)]);
			const autosave = Array.isArray(body.updates);
			if (!autosave && body.revision !== current.revision) {
				return { status: 409, body: { ok: false, error: 'state_revision_mismatch', revision: current.revision } };
			}
			let comps: any[];
			let updatedIds: Set<string> | undefined;
			try {
				if (autosave) {
					if (
						!Number.isSafeInteger(body.revision) ||
						!body.updates.length ||
						body.updates.length > current.comps.length
					) {
						throw new Error('invalid_state_updates');
					}
					const saved = new Map<string, any>(current.comps.map((comp: any) => [comp.id, comp]));
					const updates = new Map<string, any>();
					const conflicts: Array<{ id: string; latest: any }> = [];
					for (const entry of body.updates) {
						const comp = normalizeComp(entry?.after, catalog);
						const before = saved.get(comp.id);
						if (!before || entry?.before?.id !== comp.id || updates.has(comp.id)) {
							throw new Error('invalid_state_updates');
						}
						if (JSON.stringify(entry.before) !== JSON.stringify(before)) {
							conflicts.push({ id: comp.id, latest: before });
						}
						updates.set(comp.id, comp);
					}
					if (conflicts.length) {
						return {
							status: 409,
							body: { ok: false, error: 'state_edit_conflict', revision: current.revision, conflicts }
						};
					}
					updatedIds = new Set(updates.keys());
					comps = current.comps.map((comp: any) => updates.get(comp.id) ?? comp);
				} else {
					comps = body.comps.map((comp: any) => normalizeComp(comp, catalog));
				}
				const key = (comp: any) => JSON.stringify([comp.items ?? comp.clipIds, comp.bookends]);
				const previous = new Map(current.comps.map((comp: any) => [comp.id, key(comp)]));
				const sources = new Map<string, any>(catalog.items.map((item: any) => [item.id, item]));
				for (const comp of comps) {
					const order = comp.items ?? comp.clipIds;
					if (key(comp) === previous.get(comp.id)) continue;
					const bookends = Object.values(comp.bookends ?? {}).filter(Boolean) as string[];
					const ids = [
						...order.map((entry: any) => (typeof entry === 'string' ? entry : entry.id)),
						...bookends
					];
					for (const id of ids) {
						const source = sources.get(id);
						if (
							!source ||
							(!realFile(source.path) && !isCloudBackedCatalogItem(source)) ||
							!Number.isFinite(source.durationSeconds) ||
							source.durationSeconds <= 0
						) {
							throw new Error(`playlist_source_unreadable: ${source?.name ?? 'Unknown source'}`);
						}
					}
				}
				const previousIds = new Set(current.comps.map(({ id }: any) => id));
				if (comps.length !== previousIds.size || comps.some(({ id }) => !previousIds.delete(id))) {
					throw new Error('invalid_comp_set');
				}
			} catch (error) {
				return { status: 400, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
			}
			const revision = await writeState(current, comps);
			return {
				status: 200,
				body: {
					ok: true,
					revision,
					...(updatedIds ? { saved: comps.filter(({ id }) => updatedIds!.has(id)) } : {})
				}
			};
		});
	}

	function carryAudioMix(previous: any, plan: any) {
		if (previous.editorMix?.planDigest === plan.digest) return previous.editorMix;
		const gains = new Map<string, number>();
		const occurrences = new Map<string, number>();
		const keyFor = (segment: any) =>
			[segment.id, segment.kind, segment.role ?? '', segment.sourceStartFrame ?? 0, segment.frameCount].join(':');
		for (const segment of previous.plan?.segments ?? []) {
			const key = keyFor(segment);
			const occurrence = occurrences.get(key) ?? 0;
			occurrences.set(key, occurrence + 1);
			const gain = previous.audioMix?.[String(segment.startFrame)];
			if (Number.isFinite(gain) && gain >= -24 && gain <= 8) gains.set(key + ':' + occurrence, gain);
		}
		occurrences.clear();
		const gainByStartFrame: Record<string, number> = {};
		for (const segment of plan.segments) {
			const key = keyFor(segment);
			const occurrence = occurrences.get(key) ?? 0;
			occurrences.set(key, occurrence + 1);
			const gain = gains.get(key + ':' + occurrence);
			if (gain) gainByStartFrame[String(segment.startFrame)] = gain;
		}
		return { planDigest: plan.digest, gainByStartFrame };
	}

	function resolveWorkerInvocation(kind: 'render' | 'master'): { prefixArgs: string[]; entryPath: string } {
		const workerFile = kind === 'render' ? 'show-compiler-render.mjs' : 'show-compiler-master.mjs';
		const candidateRoots = [RUNTIME_ROOT, dirname(process.execPath)].filter((v): v is string => Boolean(v));
		for (const root of candidateRoots) {
			const bundled = join(root, 'workers', workerFile);
			if (existsSync(bundled)) {
				return { prefixArgs: [], entryPath: bundled };
			}
		}
		const script = join(REPO, 'scripts', kind === 'render' ? 'dj-sets-render-state.mts' : 'dj-sets-master.mts');
		return { prefixArgs: ['--import', 'tsx'], entryPath: script };
	}

	function renderSteps(
		compId: string,
		{
			audio,
			video,
			target,
			digest,
			revision,
			review = false,
			reuseRender = false,
			reuseMaster = false
		}: {
			audio: boolean;
			video: boolean;
			target: string;
			digest: string;
			revision: number;
			review?: boolean;
			reuseRender?: boolean;
			reuseMaster?: boolean;
		}
	) {
		const renderWorker = resolveWorkerInvocation('render');
		const steps: Array<{ kind: 'render' | 'master'; command: string; args: string[]; display: string }> = reuseRender
			? []
			: [
					{
						kind: 'render',
						command: process.execPath,
						args: [
							...renderWorker.prefixArgs,
							renderWorker.entryPath,
							'--comp',
							compId,
							'--plan-digest',
							digest,
							'--revision',
							String(revision),
							...(review ? ['--review'] : [])
						],
						display: `show-compiler-render --comp ${compId}${review ? ' --review' : ''}`
					}
				];
		if ((audio || video) && !reuseMaster) {
			const mode = video ? 'reencode' : 'copy';
			const masterWorker = resolveWorkerInvocation('master');
			steps.push({
				kind: 'master',
				command: process.execPath,
				args: [
					...masterWorker.prefixArgs,
					masterWorker.entryPath,
					'--comp',
					compId,
					'--plan-digest',
					digest,
					'--revision',
					String(revision),
					'--target',
					target,
					'--video',
					mode,
					...(review ? ['--review'] : [])
				],
				display: `show-compiler-master --comp ${compId} --target ${target} --video ${mode}${review ? ' --review' : ''}`
			});
		}
		return steps;
	}

	async function autoPublishMasteredComp(
		compId: string,
		opts: { channelId?: string | null; channelName?: string | null }
	): Promise<void> {
		await ensureInitialized();
		const [state, inputs, corrected] = await Promise.all([
			readJson(STATE_FILE),
			programmingInputs(),
			readCorrections()
		]);
		const comp = state.comps.find(({ id }: any) => id === compId);
		if (!comp) return;
		const current = currentPlan(comp, inputs);
		const rendered = await readRenderedPlan(compId, false, current.plan);
		const master = await readMaster(compId, rendered);
		if (!current.plan || current.plan.digest !== rendered.plan?.digest || !master?.profileCurrent) {
			return;
		}
		const pkg = await prepareDeliveryPackage({
			out: OUT,
			compId,
			revision: state.revision,
			correctionsRevision: corrected.revision,
			plan: current.plan,
			catalog: inputs.catalog,
			corrections: corrected.entries,
			master
		});
		const selection = buildRegisteredTrackList(current.plan, inputs.catalog, corrected.entries);
		const csvText = showrunnerPlaylistCsv(current.plan.title, selection.entries);
		await getShowrunnerWheelPublishManager().startPublish({
			outDir: OUT,
			compId,
			title: current.plan.title,
			planDigest: current.plan.digest,
			masterPath: pkg.masterPath,
			masterSha256: master.sha256,
			entries: selection.entries.map((e: any) => ({
				order: e.order,
				title: e.title,
				creatorName: e.creatorName,
				contentDid: e.contentDid,
				...(e.mediaDid ? { mediaDid: e.mediaDid } : {}),
				...(e.splitSheetId ? { splitSheetId: e.splitSheetId } : {}),
				...(e.splitAllocationVersionId ? { splitAllocationVersionId: e.splitAllocationVersionId } : {}),
				...(e.compiledContentHash ? { compiledContentHash: e.compiledContentHash } : {}),
				...(e.compiledMediaHash ? { compiledMediaHash: e.compiledMediaHash } : {}),
				...(e.sourceType ? { sourceType: e.sourceType } : {}),
				durationSeconds: e.durationSeconds,
				...(e.originAttribution ? { originAttribution: e.originAttribution } : {})
			})),
			originalCsv: csvText,
			channelId: opts.channelId ?? null,
			channelName: opts.channelName ?? null,
			publishToBroadcaster: false,
			fetchFn: options.fetchFn
		});
	}

	function runDetached(job: any, release: () => void, onComplete?: (code: number | null) => void) {
		const child = spawn(process.execPath, ['-e', JOB_RUNNER, JSON.stringify(job)], {
			cwd: job.cwd,
			detached: true,
			stdio: 'ignore',
			env: { ...process.env, DJ_SETS_OUT: OUT }
		});
		child.once('exit', (code) => {
			release();
			if (onComplete) onComplete(code);
		});
		child.once('error', (error: NodeJS.ErrnoException) => {
			release();
			void writeFile(
				job.logFile,
				`# done ${new Date().toISOString()} failed=spawn_${error.code || 'unknown'}\n`
			).catch((failure) => console.error(failure));
		});
		child.unref();
	}

	async function ensureRecovered() {
		if (!recoveredPromise) {
			recoveredPromise = recoverActiveJobs(OUT)
				.then(async (recovered: Map<string, string>) => {
					for (const [compId, log] of recovered) {
						if (!activeRenders.has(compId)) activeRenders.set(compId, { log, local: false });
					}
					recoveredRenders = true;
					if (process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT === '1') return;
					const publishManager = getShowrunnerWheelPublishManager();
					await publishManager.reconcileInterruptedJobs(OUT);
					const pendingHls = Object.values(publishManager.getPersistedRecords?.(OUT) ?? {}).some(
						(r: any) =>
							r.phase === 'encoding_hls'
					);
					if (pendingHls) {
						publishManager.ensureHlsWatcher(OUT, options.fetchFn);
					}
				})
				.catch(() => {
					recoveredPromise = null;
				});
		}
		await recoveredPromise;
	}

	async function loadEnrichedCatalog(inputs: any, includeHistory = true) {
		const base = replacementCatalog(inputs);
		const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
		const [history, mountTable] = await Promise.all([
			includeHistory ? readCachedBroadcastHistory(OUT) : null,
			readMountTableAsync().catch(() => new Map())
		]);
		const volumeOnlineCache = new Map<string, boolean>();
		const isVolumeOnline = (volName: string): boolean => {
			const cached = volumeOnlineCache.get(volName);
			if (cached !== undefined) return cached;
			const mounted = Boolean(findMountForPath(`/Volumes/${volName}`, mountTable));
			volumeOnlineCache.set(volName, mounted);
			return mounted;
		};
		const offlineVolumesSet = new Set<string>();
		let offlineCount = 0;
		const historyByEquiv = new Map<string, any>();
		for (const [rawDid, stat] of Object.entries(history?.byContentDid ?? {})) {
			historyByEquiv.set(rawDid, stat);
			const eqKey = didEquivalenceKey(rawDid);
			if (eqKey && !historyByEquiv.has(eqKey)) historyByEquiv.set(eqKey, stat);
		}
		const statWithTimeout = (filePath: string): Promise<boolean> =>
			new Promise((resolveStat) => {
				let settled = false;
				const timer = setTimeout(() => {
					if (!settled) {
						settled = true;
						resolveStat(false);
					}
				}, 2_000);
				timer.unref?.();
				stat(filePath)
					.then((s) => {
						if (!settled) {
							settled = true;
							clearTimeout(timer);
							resolveStat(s.isFile() && s.size > 0);
						}
					})
					.catch(() => {
						if (!settled) {
							settled = true;
							clearTimeout(timer);
							resolveStat(false);
						}
					});
			});
		const baseItems: any[] = base.items ?? [];
		const enrichedItems: any[] = new Array(baseItems.length);
		const STAT_CONCURRENCY = 12;
		let nextIdx = 0;
		const runEnrichWorker = async () => {
			while (nextIdx < baseItems.length) {
				const idx = nextIdx++;
				const item = baseItems[idx];
				const rawPath = typeof item.path === 'string' ? item.path : '';
				const volMatch = /^\/Volumes\/([^/]+)/u.exec(rawPath);
				const cloudBacked = isCloudBackedCatalogItem(item);
				let localAvailable = false;
				if (rawPath) {
					if (volMatch && !isVolumeOnline(volMatch[1])) {
						localAvailable = false;
					} else {
						localAvailable = await statWithTimeout(rawPath);
					}
				}
				const playable =
					Number.isFinite(item.durationSeconds) &&
					item.durationSeconds > 0 &&
					(localAvailable || cloudBacked);
				let availability: 'local' | 'cloud' | 'offline_drive' | 'offline_missing';
				let offlineVolume: string | null = null;
				if (localAvailable) {
					availability = 'local';
				} else if (cloudBacked) {
					availability = 'cloud';
				} else if (volMatch || String(item.id ?? '').startsWith('drive-')) {
					availability = 'offline_drive';
					const driveTag = Array.isArray(item.tags)
						? (item.tags.find((t: unknown) => typeof t === 'string' && t.startsWith('drive:')) as
								| string
								| undefined)
						: undefined;
					offlineVolume = volMatch?.[1] ?? (driveTag ? driveTag.slice('drive:'.length) : 'External Drive');
					offlineVolumesSet.add(offlineVolume);
					offlineCount += 1;
				} else {
					availability = 'offline_missing';
					offlineCount += 1;
				}
				const eqKey = item.contentDid ? didEquivalenceKey(item.contentDid) : '';
				const hist = item.contentDid
					? (historyByEquiv.get(item.contentDid) ?? (eqKey ? historyByEquiv.get(eqKey) : undefined))
					: undefined;
				const intel =
					typeof item.sha256 === 'string'
						? await readCachedMediaIntelligence(artifactRoot, item.sha256)
						: null;
				const textFacets = extractContextualFacets(
					`${item.title ?? item.name ?? ''} ${item.description ?? ''} ${item.genre ?? ''} ${(item.tags ?? []).join(' ')}`
				);
				const seasons = [
					...new Set([...(hist?.seasonalTags ?? []), ...(intel?.seasons ?? []), ...textFacets.seasons])
				].sort();
				const moods = [...new Set([...(intel?.moods ?? []), ...textFacets.moods])].sort();
				const themes = [...new Set([...(intel?.themes ?? []), ...textFacets.themes])].sort();
				enrichedItems[idx] = {
					...item,
					localAvailable,
					playableOnDisk: localAvailable,
					cloudBacked,
					playable,
					availability,
					...(offlineVolume ? { offlineVolume } : {}),
					...(intel?.integratedLufs !== null && intel?.integratedLufs !== undefined
						? { integratedLufs: intel.integratedLufs }
						: {}),
					...(intel?.truePeakDbtp !== null && intel?.truePeakDbtp !== undefined
						? { truePeakDbtp: intel.truePeakDbtp }
						: {}),
					...(intel?.bpm && !item.bpm ? { bpm: intel.bpm } : {}),
					...(intel
						? {
								energy: intel.energy,
								energyBand: intel.energyBand,
								openingCadence: intel.openingCadence,
								endingCadence: intel.endingCadence,
								headSilenceSeconds: intel.headSilenceSeconds,
								tailSilenceSeconds: intel.tailSilenceSeconds,
								headBlackSeconds: intel.headBlackSeconds,
								tailBlackSeconds: intel.tailBlackSeconds,
								recommendedExitTemplate: intel.recommendedExitTemplate,
								intelligenceAnalyzedAt: intel.analyzedAt,
								...(typeof intel.visualAnalysisVersion === 'number'
									? { visualAnalysisVersion: intel.visualAnalysisVersion }
									: {}),
								...(intel.visualPacing ? { visualPacing: intel.visualPacing } : {}),
								...(intel.visualTone ? { visualTone: intel.visualTone } : {}),
								...(intel.colorSaturation ? { colorSaturation: intel.colorSaturation } : {}),
								...(intel.dominantPalette ? { dominantPalette: intel.dominantPalette } : {}),
								...(typeof intel.cutsPerMinute === 'number'
									? { cutsPerMinute: intel.cutsPerMinute }
									: {}),
								...(typeof intel.averageLuminance === 'number'
									? { averageLuminance: intel.averageLuminance }
									: {}),
								...(typeof intel.averageSaturation === 'number'
									? { averageSaturation: intel.averageSaturation }
									: {}),
								...(intel.speechVsMusicHint ? { speechVsMusicHint: intel.speechVsMusicHint } : {})
							}
						: {}),
					...(seasons.length > 0 ? { seasonalTags: seasons } : {}),
					...(moods.length > 0 ? { moods } : {}),
					...(themes.length > 0 ? { themes } : {}),
					...(history
						? {
								airingCount: hist?.airingCount ?? undefined,
								playlistAppearances: hist?.playlistAppearances ?? 0,
								lastAiredAt: hist?.lastAiredAt ?? null,
								daysSinceLastAired: hist?.daysSinceLastAired ?? null,
								neverAired: hist?.neverAired ?? undefined,
								isFavorite: hist?.isFavorite ?? false,
								priorEpisodes: hist?.episodeTitles ?? []
							}
						: {})
				};
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(STAT_CONCURRENCY, baseItems.length) }, () => runEnrichWorker())
		);
		if (history && history.inventoryStamp !== contextualInventoryScope(OUT)) {
			throw new Error('Playlist inventory changed. Reload the library.');
		}
		return {
			base,
			enrichedItems,
			history,
			offlineCount,
			offlineVolumes: [...offlineVolumesSet].sort()
		};
	}

	async function handle(
		request: Request,
		rawSubPath: string,
		runtime?: Record<string, unknown>
	): Promise<Response> {
		await ensureRecovered();
		const url = new URL(request.url);
		const method = request.method || 'GET';
		let decodedSubPath = rawSubPath.split('?')[0];
		try {
			decodedSubPath = decodeURIComponent(decodedSubPath);
		} catch {
			return jsonResponse(400, { ok: false, error: 'invalid_path' });
		}
		const normalized = '/' + decodedSubPath.replace(/^\/+/u, '');

		if (
			REVIEW_ONLY &&
			!['GET', 'HEAD'].includes(method) &&
			normalized !== '/plan' &&
			normalized !== '/knowledge-graph/search'
		) {
			return jsonResponse(403, { ok: false, error: 'proposal_read_only' });
		}

		try {
			if (normalized === '/showrunner-library' && method === 'GET') {
				const q = (url.searchParams.get('q') ?? '').trim();
				const kind = url.searchParams.get('kind') ?? '';
				const offset = Number(url.searchParams.get('offset') ?? 0);
				if (q.length > 300 || !['', 'clip', 'bumper'].includes(kind) || !Number.isSafeInteger(offset) || offset < 0) {
					return jsonResponse(400, { ok: false, error: 'showrunner_library_query_invalid' });
				}
				return jsonResponse(200, {
					ok: true,
					...(await cloudLibrary.list({
						q,
						kind,
						offset,
						cacheOnly: url.searchParams.get('cache') === '1',
						published: url.searchParams.get('published') === '1'
					}))
				});
			}

			if (normalized === '/showrunner-library/download' && ['GET', 'POST'].includes(method)) {
				const key = url.searchParams.get('key') ?? '';
				if (!/^[a-f0-9]{64}$/u.test(key)) {
					return jsonResponse(400, { ok: false, error: 'showrunner_library_key_invalid' });
				}
				const job = method === 'POST' ? await cloudLibrary.start(key) : cloudLibrary.getJob(key);
				if (!job) return jsonResponse(404, { ok: false, error: 'showrunner_library_job_missing' });
				return jsonResponse(200, { ok: true, job });
			}

			if (normalized === '/external-drive' && method === 'GET') {
				const q = (url.searchParams.get('q') ?? '').trim();
				const folder = (url.searchParams.get('folder') ?? '').trim();
				const kind = (url.searchParams.get('kind') ?? '').trim();
				const volume = (url.searchParams.get('volume') ?? '').trim();
				const offset = Number(url.searchParams.get('offset') ?? 0);
				const limit = Number(url.searchParams.get('limit') ?? 60);
				const refresh = url.searchParams.get('refresh') === '1';
				if (
					q.length > 300 ||
					folder.length > 200 ||
					volume.length > 300 ||
					!['', 'clip', 'bumper'].includes(kind) ||
					!Number.isSafeInteger(offset) ||
					offset < 0
				) {
					return jsonResponse(400, { ok: false, error: 'external_drive_query_invalid' });
				}
				const existingCat = existsSync(CATALOG_FILE)
					? ((await readJson(CATALOG_FILE).catch(() => ({ items: [] }))) as {
							items?: Array<{ id?: string; path?: string }>;
						})
					: { items: [] };
				const admittedByPath = new Map<string, string>();
				for (const item of existingCat.items ?? []) {
					if (item?.id && item?.path) {
						admittedByPath.set(resolve(String(item.path)), String(item.id));
					}
				}
				return jsonResponse(200, {
					ok: true,
					...(await listExternalDriveEntries({
						q,
						folder,
						kind,
						volume,
						offset,
						limit: Number.isSafeInteger(limit) ? limit : 60,
						refresh,
						admittedByPath
					}))
				});
			}

			if (normalized === '/external-drive/admit' && method === 'POST') {
				let body: { path?: string };
				try {
					body = JSON.parse(await readBoundedText(request)) as { path?: string };
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const requestedPath = typeof body?.path === 'string' ? body.path.trim() : '';
				if (!requestedPath) {
					return jsonResponse(400, { ok: false, error: 'external_drive_path_required' });
				}
				try {
					const resolvedReq = resolve(requestedPath);
					const probed = await probeExternalDriveVideo(resolvedReq);
					const canonicalPath = probed.realPath ?? realpathSync(resolvedReq);
					const responsePayload = await mutateCatalog(async (existingCat) => {
						const existingItems = existingCat.items;
						const already = existingItems.find(
							(i) =>
								typeof i.path === 'string' &&
								(resolve(i.path) === canonicalPath || resolve(i.path) === resolvedReq)
						);
						if (already && existsSync(canonicalPath)) {
							return {
								write: false,
								result: { alreadyAdmitted: true, item: already }
							};
						}
						const id = `drive-${probed.sha256.slice(0, 16)}`;
						const creatorDidByName = new Map<string, { did: string; handle?: string }>();
						for (const item of existingItems) {
							const cname = String(item.creatorName ?? item.artist ?? '').trim().toLowerCase();
							const cdid = typeof item.creatorDid === 'string' ? item.creatorDid : '';
							if (cname && cdid && !creatorDidByName.has(cname)) {
								creatorDidByName.set(cname, {
									did: cdid,
									handle: typeof item.handle === 'string' ? item.handle : undefined
								});
							}
						}
						// Never inherit an identity or social handle from a display tag alone.
						const matchedCreator = probed.allowCreatorLookup
							? creatorDidByName.get(probed.artist.trim().toLowerCase())
							: undefined;
						const isHoliday = /holiday|christmas|santa|snow|tree|winter|friendsgiving|xmas/iu.test(
							probed.title
						);
						const newItem: Record<string, unknown> = {
							id,
							path: canonicalPath,
							name: probed.title,
							title: probed.title,
							artist: probed.artist,
							creatorName: probed.artist,
							...(matchedCreator?.did ? { creatorDid: matchedCreator.did } : {}),
							...(matchedCreator?.handle
								? { handle: matchedCreator.handle, brandingLabel: matchedCreator.handle }
								: {}),
							genre: probed.kind === 'bumper' ? 'bumper' : 'AI Music Video',
							kind: probed.kind,
							durationSeconds: probed.durationSeconds,
							sha256: probed.sha256,
							width: probed.width,
							height: probed.height,
							fps: probed.fps,
							videoCodec: probed.videoCodec,
							audioCodec: probed.audioCodec ?? undefined,
							hasAudio: probed.hasAudio,
							safetyStatus: 'clear',
							uploadedAt: new Date(probed.mtimeMs).toISOString(),
							...(isHoliday ? { seasonalTags: ['holiday'] } : {}),
							tags: [
								'external-drive',
								`drive:${probed.volumeName}`,
								...(probed.kind === 'bumper' ? ['bumper'] : ['branded']),
								'safety:clear',
								...(isHoliday ? ['holiday'] : [])
							]
						};

						const nextItems = [
							...existingItems.filter((i) => String(i.id ?? '') !== id),
							newItem
						];
						return {
							catalog: { ...existingCat, items: nextItems },
							result: { alreadyAdmitted: false, item: newItem }
						};
					});
					return jsonResponse(200, { ok: true, ...responsePayload });
				} catch (err) {
					const msg = err instanceof Error ? err.message : 'external_drive_admit_failed';
					const status = msg === 'external_drive_file_not_found' ? 404 : 422;
					return jsonResponse(status, { ok: false, error: msg, message: `Could not admit drive file: ${msg}` });
				}
			}

			if (normalized === '/init' && method === 'POST') {
				const hasCatalog = existsSync(CATALOG_FILE);
				const hasState = existsSync(STATE_FILE);
				if (hasCatalog && hasState) {
					const existing = await readJson(STATE_FILE);
					return jsonResponse(200, {
						ok: true,
						initialized: false,
						alreadyExists: true,
						out: OUT,
						revision: typeof existing?.revision === 'number' ? existing.revision : 0
					});
				}
				await ensureInitialized();
				const existing = await readJson(STATE_FILE);
				return jsonResponse(201, {
					ok: true,
					initialized: true,
					alreadyExists: false,
					out: OUT,
					revision: typeof existing?.revision === 'number' ? existing.revision : 0
				});
			}

			if (normalized === '/sync-local' && method === 'POST') {
				const remainingLegacyDids: string[] = [];
				const syncResult = await mutateCatalog(async (existingCatalog) => {
					await mkdir(OUT, { recursive: true });
					const now = new Date().toISOString();
					await seedJsonIfMissing(STATE_FILE, {
						schema: 'aimvs-dj-sets-state/v2',
						revision: 0,
						updatedAt: now,
						comps: []
					});
					const existingItems = Array.isArray(existingCatalog?.items)
						? [...existingCatalog.items]
						: [];
						const byKey = new Map<string, Record<string, unknown>>();
						for (const item of existingItems) {
							const id = typeof item.id === 'string' ? item.id : '';
							if (id) byKey.set(id, item);
						}

						const envMap = process.env as Record<string, unknown>;
						const intakeRoot = resolveIncomingRoot(resolveMediaRoots(envMap));
						let synced = 0;
						const syncedStems = new Set<string>();

						if (existsSync(intakeRoot)) {
							const scanned = listBrandingReviews(envMap);
							const protectedFiles = protectedDigests();
							for (const stem of scanned.excludedStems ?? []) {
								syncedStems.add(stem.normalize('NFC'));
							}
							// Rebuild the Studio-owned rows from this review snapshot. An old
							// approval or missing original cannot authorize the last cached path.
							const previousLocal = new Map<string, Record<string, unknown>>();
							for (const [id, entry] of byKey) {
								if (
									typeof entry.originalSha256 === 'string' &&
									id === `local-${entry.originalSha256.slice(0, 16)}`
								) {
									previousLocal.set(id, entry);
									byKey.delete(id);
								}
							}

							// Build canonical SCID + creatorDid lookup tables from (1) existing catalog,
							// (2) cached Showrunner library index, (3) local scanned sidecars, and
							// (4) connected Showrunner assignments so sync-local NEVER regresses
							// canonical SCID DIDs back to legacy prod.ocmeregistry.com filename DIDs.
							const canonicalDidByKey = new Map<string, string>();
							const canonicalMediaByContentKey = new Map<string, string>();
							const creatorDidByContentDid = new Map<string, string>();
							const creatorDidByName = new Map<string, string>();
							const recordCanonicalDid = (didValue?: unknown) => {
								if (typeof didValue !== 'string' || !didValue.startsWith('did:')) return;
								const trimmed = didValue.trim();
								const eq = didEquivalenceKey(trimmed);
								if (!eq) return;
								const prev = canonicalDidByKey.get(eq);
								const best = preferScidDid(prev, trimmed, true);
								if (best) canonicalDidByKey.set(eq, best);
							};
							const recordMediaForContent = (contentDid?: unknown, mediaDid?: unknown) => {
								if (typeof contentDid !== 'string' || !contentDid.startsWith('did:')) return;
								if (typeof mediaDid !== 'string' || !mediaDid.startsWith('did:')) return;
								const cEq = didEquivalenceKey(contentDid.trim());
								const mTrim = mediaDid.trim();
								recordCanonicalDid(mTrim);
								if (!cEq) return;
								const prev = canonicalMediaByContentKey.get(cEq);
								if (!prev || (isCanonicalScidDid(mTrim) && !isCanonicalScidDid(prev)) || isLegacyProdDid(prev)) {
									canonicalMediaByContentKey.set(cEq, mTrim);
								}
							};
							const recordDidMapping = (contentDid?: unknown, creatorName?: unknown, creatorDid?: unknown) => {
								recordCanonicalDid(contentDid);
								const did = typeof creatorDid === 'string' && creatorDid.startsWith('did:') ? creatorDid.trim() : '';
								if (!did) return;
								recordCanonicalDid(did);
								if (typeof contentDid === 'string' && contentDid.startsWith('did:')) {
									const raw = contentDid.trim();
									const prevRaw = creatorDidByContentDid.get(raw);
									const bestRaw = preferScidDid(prevRaw, did, true) ?? did;
									creatorDidByContentDid.set(raw, bestRaw);
									const cEq = didEquivalenceKey(raw);
									if (cEq) {
										const prevEq = creatorDidByContentDid.get(cEq);
										const bestEq = preferScidDid(prevEq, did, true) ?? did;
										creatorDidByContentDid.set(cEq, bestEq);
									}
								}
								if (typeof creatorName === 'string' && creatorName.trim()) {
									const key = creatorName.trim().toLowerCase();
									const prevName = creatorDidByName.get(key);
									const bestName = preferScidDid(prevName, did, true) ?? did;
									creatorDidByName.set(key, bestName);
								}
							};
							// Populate canonical sources FIRST (existing catalog & library-index) before sidecars
							for (const prev of existingItems) {
								recordDidMapping(prev.contentDid, prev.creatorName ?? prev.artist, prev.creatorDid);
								recordMediaForContent(prev.contentDid, prev.mediaDid);
							}
							const cachedLibraryIndex = join(OUT, 'showrunner-cache', 'library-index.json');
							if (existsSync(cachedLibraryIndex)) {
								try {
									const idxRaw = JSON.parse(readFileSync(cachedLibraryIndex, 'utf8')) as {
										items?: Array<{ contentDid?: string; mediaDid?: string; creatorName?: string; creatorDid?: string }>;
									};
									for (const entry of idxRaw.items ?? []) {
										recordDidMapping(entry.contentDid, entry.creatorName, entry.creatorDid);
										recordMediaForContent(entry.contentDid, entry.mediaDid);
									}
								} catch {
									// non-fatal cache parse error
								}
							}
							for (const sItem of scanned.items) {
								recordDidMapping(sItem.contentDid, sItem.label?.artist, sItem.creatorDid);
							}
							const uploadedAtByContentDid = new Map<string, string>();
							const recordUploadedAt = (contentDid: unknown, timestamp: unknown) => {
								if (typeof contentDid !== 'string' || !contentDid.startsWith('did:')) return;
								if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) return;
								const iso = new Date(Date.parse(timestamp)).toISOString();
								if (!uploadedAtByContentDid.has(contentDid)) {
									uploadedAtByContentDid.set(contentDid, iso);
								}
								const cEq = didEquivalenceKey(contentDid);
								if (cEq && !uploadedAtByContentDid.has(cEq)) {
									uploadedAtByContentDid.set(cEq, iso);
								}
							};
							for (const existing of existingItems) {
								recordUploadedAt(
									existing.contentDid,
									existing.uploadedAt ?? existing.publishedAt ?? existing.approvalUpdatedAt
								);
							}
							const needsRemoteDidLookup = scanned.items.some((s) => {
								if (s.isTest || s.probeError || !s.contentDid) return false;
								const missingCreator = !s.creatorDid && !creatorDidByContentDid.has(s.contentDid);
								const missingUploaded = !uploadedAtByContentDid.has(s.contentDid);
								return missingCreator || missingUploaded;
							});
							if (needsRemoteDidLookup) {
								try {
									const stored = readStoredDesktopSession();
									if (stored?.showrunnerBaseUrl) {
										const fetchImpl = options.fetchFn ?? fetch;
										const fresh = await ensureFreshDesktopSession({ session: stored, fetchFn: fetchImpl });
										let activeSess = fresh.ok ? fresh.session : stored;
										const baseUrl = (activeSess.showrunnerBaseUrl ?? '').replace(/\/+$/u, '');
										// Primary source: /api/showrunner/content/list carries creatorDid + createdAt on every uploaded work
										for (let page = 0; page < 6 && baseUrl; page++) {
											const res = await fetchImpl(
												`${baseUrl}/api/showrunner/content/list?limit=200&offset=${page * 200}`,
												{
													headers: buildDesktopAuthHeaders(activeSess),
													redirect: 'error',
													signal: AbortSignal.timeout(10_000)
												}
											);
											activeSess = absorbDesktopSetCookieRotation(res, activeSess);
											if (!res.ok) break;
											const payload = (await res.json()) as {
												data?: Array<{
													did?: string;
													contentDid?: string;
													creatorName?: string;
													creatorDid?: string;
													createdAt?: string;
													updatedAt?: string;
												}>;
											};
											const rows = Array.isArray(payload.data) ? payload.data : [];
											for (const row of rows) {
												const did = row.contentDid ?? row.did;
												recordDidMapping(did, row.creatorName, row.creatorDid);
												recordUploadedAt(did, row.createdAt ?? row.updatedAt);
											}
											if (rows.length < 200) break;
										}
										// Secondary source: assignments
										for (let page = 0; page < 4 && baseUrl; page++) {
											const res = await fetchImpl(
												`${baseUrl}/api/showrunner/assignments?limit=200&offset=${page * 200}`,
												{
													headers: buildDesktopAuthHeaders(activeSess),
													redirect: 'error',
													signal: AbortSignal.timeout(8_000)
												}
											);
											activeSess = absorbDesktopSetCookieRotation(res, activeSess);
											if (!res.ok) break;
											const payload = (await res.json()) as {
												data?: Array<{
													contentDid?: string;
													creatorName?: string;
													creatorDid?: string;
													createdAt?: string;
													updatedAt?: string;
													creator?: { did?: string; name?: string };
												}>;
											};
											const rows = Array.isArray(payload.data) ? payload.data : [];
											for (const row of rows) {
												recordDidMapping(
													row.contentDid,
													row.creatorName ?? row.creator?.name,
													row.creatorDid ?? row.creator?.did
												);
												recordUploadedAt(row.contentDid, row.createdAt ?? row.updatedAt);
											}
											if (rows.length < 200) break;
										}
									}
								} catch {
									// Best-effort offline-safe enrichment; never blocks local sync.
								}
							}

							for (const item of scanned.items) {
								// Always register intake stem so excluded/test/held items can never
								// leak back in via the standalone _branded* directory scan below.
								syncedStems.add(basename(item.filePath, extname(item.filePath)).normalize('NFC'));
								if (item.isTest || item.probeError || !item.durationSeconds) continue;
								const id = `local-${item.sourceSha256.slice(0, 16)}`;
								// Use the same receipt and site-scoped approval as Brand & Label and
								// Showrunner delivery. Never fall back to a name match or the source.
								if (
									item.decision !== 'approved' ||
									!item.renderId ||
									!item.brandedPath ||
									!item.brandedSha256 ||
									item.analysis?.safetyStatus === 'blocked'
								) {
									byKey.delete(id);
									continue;
								}
								const preferredPath = item.brandedPath;
								const existingEntry = previousLocal.get(id);
								const { title, artist, template: effectiveTemplate } = item.label;
								const handle = item.label.handle || undefined;

								// CRITICAL: Compute actual sha256 + ffprobe metadata of the BRANDED file
								// (cached by path + size + mtime) so Show Compiler's render_source_changed
								// and render_source_clock_mismatch guards match the file on disk!
								let effectiveSha256: string;
								let effectiveDuration = item.durationSeconds;
								let effectiveWidth = item.width ?? undefined;
								let effectiveHeight = item.height ?? undefined;
								let effectiveCodec = item.codec ?? undefined;
								let effectiveAudioCodec = item.audioCodec ?? undefined;
								let fileStatSig: string;
								try {
									const st = statSync(preferredPath);
									if (st.size <= 0) continue;
									fileStatSig = `${preferredPath}:${st.size}:${Math.trunc(st.mtimeMs)}`;
									const cachedSig =
										typeof existingEntry?.brandedStatSig === 'string'
											? existingEntry.brandedStatSig
											: '';
									if (
										cachedSig === fileStatSig &&
										existingEntry?.sha256 === item.brandedSha256 &&
										typeof existingEntry?.durationSeconds === 'number' &&
										existingEntry.durationSeconds > 0
									) {
										effectiveSha256 = existingEntry.sha256;
										effectiveDuration = existingEntry.durationSeconds;
										effectiveWidth = (existingEntry.width as number | undefined) ?? effectiveWidth;
										effectiveHeight =
											(existingEntry.height as number | undefined) ?? effectiveHeight;
										effectiveCodec =
											(existingEntry.videoCodec as string | undefined) ?? effectiveCodec;
										effectiveAudioCodec =
											(existingEntry.audioCodec as string | undefined) ?? effectiveAudioCodec;
									} else {
										effectiveSha256 = await inventoryFileSha256(preferredPath);
										const probed = probeLocalVideo(preferredPath);
										if (probed) {
											effectiveDuration = probed.durationSeconds;
											effectiveWidth = probed.width ?? effectiveWidth;
											effectiveHeight = probed.height ?? effectiveHeight;
											effectiveCodec = probed.codec ?? effectiveCodec;
											effectiveAudioCodec = probed.audioCodec ?? effectiveAudioCodec;
										}
									}
								} catch {
									continue;
								}
								if (effectiveSha256 !== item.brandedSha256) continue;

								const isBumper =
									effectiveTemplate === 'bumper' ||
									/^(bumper|ident|drop|intro|outro)$/iu.test((item.genre ?? '').trim()) ||
									effectiveDuration < 45;
								const existingContentDid =
									typeof existingEntry?.contentDid === 'string' && existingEntry.contentDid.startsWith('did:')
										? existingEntry.contentDid.trim()
										: undefined;
								let resolvedContentDid: string | undefined;
								// Preserve an already-repaired canonical SCID contentDid on the same sourceSha256
								// even if the legacy intake sidecar still carries a prod.ocmeregistry.com filename DID.
								if (
									existingContentDid &&
									isCanonicalScidDid(existingContentDid) &&
									(!item.contentDid || isLegacyProdDid(item.contentDid))
								) {
									resolvedContentDid = existingContentDid;
								} else {
									resolvedContentDid = preferScidDid(item.contentDid, existingContentDid, true) ?? item.contentDid ?? existingContentDid;
								}
								if (resolvedContentDid) {
									const cEq = didEquivalenceKey(resolvedContentDid);
									const canonicalFromMap = cEq ? canonicalDidByKey.get(cEq) : undefined;
									if (canonicalFromMap) {
										resolvedContentDid = preferScidDid(resolvedContentDid, canonicalFromMap, true) ?? resolvedContentDid;
									}
									if (isLegacyProdDid(resolvedContentDid)) {
										remainingLegacyDids.push(resolvedContentDid);
									}
								}
								const resolvedContentEq = resolvedContentDid ? didEquivalenceKey(resolvedContentDid) : '';
								const existingMediaDid =
									typeof existingEntry?.mediaDid === 'string' && existingEntry.mediaDid.startsWith('did:')
										? existingEntry.mediaDid.trim()
										: undefined;
								const mappedMediaDid = resolvedContentEq
									? canonicalMediaByContentKey.get(resolvedContentEq)
									: undefined;
								const resolvedMediaDid =
									preferScidDid(existingMediaDid, mappedMediaDid, true) ??
									(mappedMediaDid && isCanonicalScidDid(mappedMediaDid) ? mappedMediaDid : existingMediaDid ?? mappedMediaDid);

								const candidateCreatorDids = [
									typeof existingEntry?.creatorDid === 'string' ? existingEntry.creatorDid : undefined,
									resolvedContentDid ? creatorDidByContentDid.get(resolvedContentDid) : undefined,
									resolvedContentEq ? creatorDidByContentDid.get(resolvedContentEq) : undefined,
									item.creatorDid,
									artist ? creatorDidByName.get(artist.trim().toLowerCase()) : undefined
								];
								let resolvedCreatorDid: string | undefined;
								for (const cand of candidateCreatorDids) {
									if (!cand || !cand.startsWith('did:')) continue;
									const crEq = didEquivalenceKey(cand);
									const upgraded = (crEq ? canonicalDidByKey.get(crEq) : undefined) ?? cand;
									resolvedCreatorDid = preferScidDid(resolvedCreatorDid, upgraded, true) ?? resolvedCreatorDid ?? upgraded;
								}

								const resolvedUploadedAt =
									(resolvedContentDid ? uploadedAtByContentDid.get(resolvedContentDid) : undefined) ||
									(resolvedContentEq ? uploadedAtByContentDid.get(resolvedContentEq) : undefined) ||
									(item.contentDid ? uploadedAtByContentDid.get(item.contentDid) : undefined) ||
									(typeof existingEntry?.uploadedAt === 'string' ? existingEntry.uploadedAt : undefined) ||
									item.modifiedAt ||
									undefined;
								const isPremiere = item.isPremiere;
								const contentTags = item.contentTags;
								const contentTagAliases = expandBrandingContentTagAliases(contentTags);
								const tags = [
									...new Set([
										'branded',
										...(isBumper ? ['bumper'] : []),
										...(isPremiere ? ['premiere'] : []),
										...contentTagAliases,
										...(item.contextFlags ?? []),
										...(item.analysis?.safetyStatus ? [`safety:${item.analysis.safetyStatus}`] : [])
									])
								];
								byKey.set(id, {
									...(existingEntry ?? {}),
									id,
									path: preferredPath,
									originalPath: item.filePath,
									originalSha256: item.sourceSha256,
									brandedStatSig: fileStatSig,
									...(resolvedUploadedAt ? { uploadedAt: resolvedUploadedAt } : {}),
									name: title || basename(preferredPath),
									title,
									artist,
									creatorName: artist,
									creatorDid: resolvedCreatorDid ?? undefined,
									contentDid: resolvedContentDid ?? undefined,
									...(resolvedMediaDid ? { mediaDid: resolvedMediaDid } : {}),
									genre: item.genre ?? (isBumper ? 'bumper' : 'AI Music Video'),
									...(contentTags.includes('short_film') || contentTags.includes('episodic_short')
										? { format: 'short_film' }
										: {}),
									kind: isBumper ? 'bumper' : 'clip',
									isPremiere,
									contentTags,
									durationSeconds: effectiveDuration,
									sha256: effectiveSha256,
									width: effectiveWidth,
									height: effectiveHeight,
									fps: item.analysis?.fps ?? undefined,
									videoCodec: effectiveCodec,
									audioCodec: effectiveAudioCodec,
									hasAudio: Boolean(effectiveAudioCodec),
									safetyStatus: item.analysis?.safetyStatus ?? 'unknown',
									handle,
									brandingLabel: handle,
									tags
								});
								synced += 1;
							}
							// Prune pre-existing stale/superseded/0-second `branded-*` zombie rows
							// so workstations heal automatically on sync-local.
							for (const [key, entry] of [...byKey.entries()]) {
								if (!key.startsWith('branded-')) continue;
								const entryPath = String(entry.path ?? '');
								const entryStem = basename(entryPath)
									.replace(
										/(__[a-f0-9]{6,12})?(__collection-standard|__short-episodic|__bumper|__music-video|__world-premiere)?\.(mp4|mov|m4v)$/iu,
										''
									)
									.normalize('NFC');
								const duration = Number(entry.durationSeconds ?? 0);
								if (
									!entryPath ||
									basename(dirname(entryPath)).startsWith('_branded_curated_') ||
									!existsSync(entryPath) ||
									!Number.isFinite(duration) ||
									duration <= 0 ||
									syncedStems.has(entryStem) ||
									isPreviewOnly(
										{
											sourceSha256: String(entry.sha256 ?? ''),
											filePath: entryPath,
											title: String(entry.title ?? entry.name ?? '')
										},
										protectedFiles
									)
								) {
									byKey.delete(key);
								}
							}
							// Only ingest genuinely standalone branded clips (never superseded renders
							// of synced intake clips and never 0-byte / unprobeable zombie clips)
							for (const dirEntry of readdirSync(intakeRoot, { withFileTypes: true })) {
								if (
									!dirEntry.isDirectory() ||
									!dirEntry.name.startsWith('_branded') ||
									dirEntry.name.startsWith('_branded_curated_')
								) continue;
								const subDir = join(intakeRoot, dirEntry.name);
								for (const fileEntry of readdirSync(subDir, { withFileTypes: true })) {
									if (
										!fileEntry.isFile() ||
										fileEntry.name.includes('.tmp.') ||
										!/\.(mp4|mov|m4v)$/i.test(fileEntry.name)
									) {
										continue;
									}
									const fullPath = join(subDir, fileEntry.name);
									const alreadyListed = [...byKey.values()].some(
										(entry) => entry.path === fullPath
									);
									if (alreadyListed) continue;
									const rawStem = fileEntry.name
										.replace(
											/(__[a-f0-9]{6,12})?(__collection-standard|__short-episodic|__bumper|__music-video|__world-premiere)?\.(mp4|mov|m4v)$/iu,
											''
										)
										.normalize('NFC');
									if (syncedStems.has(rawStem)) continue;
									try {
										if (statSync(fullPath).size <= 0) continue;
									} catch {
										continue;
									}
									const probed = probeLocalVideo(fullPath);
									if (!probed || probed.durationSeconds <= 0) continue;
									const fileSha = await inventoryFileSha256(fullPath);
									const id = `branded-${fileSha.slice(0, 16)}`;
									const isStandaloneBumper =
										/__bumper\.(mp4|mov|m4v)$/iu.test(fileEntry.name) || probed.durationSeconds < 45;
									const cleanStandaloneTitle =
										rawStem
											.replace(/^did_[a-z0-9._-]+__/iu, '')
											.replaceAll('_', ' ')
											.trim() || fileEntry.name;
									if (
										isPreviewOnly(
											{
												sourceSha256: fileSha,
												filePath: fullPath,
												title: cleanStandaloneTitle
											},
											protectedFiles
										)
									) {
										continue;
									}
									byKey.set(id, {
										...(byKey.get(id) ?? {}),
										id,
										path: fullPath,
										name: cleanStandaloneTitle,
										title: cleanStandaloneTitle,
										kind: isStandaloneBumper ? 'bumper' : 'clip',
										genre: isStandaloneBumper ? 'bumper' : 'AI Music Video',
										durationSeconds: probed.durationSeconds,
										sha256: fileSha,
										width: probed.width,
										height: probed.height,
										videoCodec: probed.codec,
										audioCodec: probed.audioCodec,
										hasAudio: Boolean(probed.audioCodec),
										tags: isStandaloneBumper ? ['branded', 'bumper'] : ['branded']
									});
									synced += 1;
								}
							}
						}
						const mergedItems = [...byKey.values()].map((entry) => {
							if (typeof entry.id === 'string' && entry.id.startsWith('branded-')) {
								const rawName = String(entry.title ?? entry.name ?? '');
								if (/^did[\s_]webvh/iu.test(rawName)) {
									const cleaned = rawName
										.replace(/^did[\s_][a-z0-9._-]+[\s_]{2,}/iu, '')
										.replace(/^did[\s_]webvh[\s_][^\s_]+[\s_]content[\s_]upload-[a-z0-9]+[\s_]*/iu, '')
										.trim();
									if (cleaned) return { ...entry, name: cleaned, title: cleaned };
								}
							}
							return entry;
						});
						const verifiedBumpers = mergedItems.filter(
							(entry) =>
								entry.kind === 'bumper' &&
								typeof entry.id === 'string' &&
								typeof entry.sha256 === 'string' &&
								/^[a-f0-9]{64}$/u.test(entry.sha256)
						);
						const verifiedBumperIds = verifiedBumpers.map((entry) => String(entry.id));
						const namedPremiereBumperIds = verifiedBumpers
							.filter((entry) => /premiere/iu.test(`${entry.title ?? ''} ${entry.name ?? ''}`))
							.map((entry) => String(entry.id));
						const existingProgrammeMedia = existingCatalog?.programmeMedia;
						const resolvedPremiereIds =
							namedPremiereBumperIds.length > 0
								? namedPremiereBumperIds
								: existingProgrammeMedia &&
									  Array.isArray(existingProgrammeMedia.premiereIds) &&
									  existingProgrammeMedia.premiereIds.every((pid) => verifiedBumperIds.includes(pid)) &&
									  existingProgrammeMedia.premiereIds.length > 0
									? existingProgrammeMedia.premiereIds
									: verifiedBumperIds;
						const nextProgrammeMedia =
							resolvedPremiereIds.length > 0
								? {
										bookends: existingProgrammeMedia?.bookends ?? {},
										premiereIds: resolvedPremiereIds
									}
								: undefined;
						return {
							catalog: {
								schema: 'aimvs-dj-sets-catalog/v2',
								generatedAt: now,
								...(nextProgrammeMedia ? { programmeMedia: nextProgrammeMedia } : {}),
								items: mergedItems
							},
							result: { synced, total: mergedItems.length }
						};
					});
				const postSyncHealth = inspectCatalogHealth(OUT, { checkDiskExistence: false });
				if (postSyncHealth.needsRepair) {
					const uniqueTargets = [...new Set(remainingLegacyDids)];
					const localRepair = await repairCanonicalDids({
						outDir: OUT,
						localOnly: true,
						...(uniqueTargets.length > 0 ? { targetContentDids: uniqueTargets } : {})
					}).catch(() => null);
					if (localRepair && localRepair.catalogUpgraded > 0) {
						catalogCache.signature = '';
						jsonCache.delete(CATALOG_FILE);
					}
					if (readStoredDesktopSession()?.showrunnerBaseUrl && (localRepair?.after.needsRepair ?? true)) {
						void repairCanonicalDids({
							outDir: OUT,
							fetchFn: options.fetchFn ?? fetch,
							...(uniqueTargets.length > 0 ? { targetContentDids: uniqueTargets } : {})
						})
							.then((res) => {
								if (res.catalogUpgraded > 0) {
									catalogCache.signature = '';
									jsonCache.delete(CATALOG_FILE);
								}
							})
							.catch(() => undefined);
					}
				}
				return jsonResponse(200, {
					ok: true,
					synced: syncResult.synced,
					total: syncResult.total,
					out: OUT
				});
			}

			if (normalized === '/catalog/prune-offline' && method === 'POST') {
				let body: { volume?: string; ids?: string[] } = {};
				try {
					const raw = await readBoundedText(request);
					if (raw.trim()) {
						const parsed = JSON.parse(raw);
						if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
							return jsonResponse(400, { ok: false, error: 'invalid_json' });
						}
						body = parsed as { volume?: string; ids?: string[] };
					}
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const mountTable = await readMountTableAsync().catch(() => new Map());
				const pruneResult = await mutateCatalog(async (existingCatalog) => {
					const state = (await readJson(STATE_FILE)) as {
						comps?: Array<{
							id?: string;
							items?: Array<{ id?: string }>;
							clipIds?: string[];
							rotateBumpers?: boolean;
							bookends?: Record<string, string | null | undefined>;
							premiereChoices?: Record<string, unknown>;
						}>;
					} | null;
					const referencedIds = new Set<string>();
					const pm = existingCatalog.programmeMedia;
					if (pm?.bookends && typeof pm.bookends === 'object') {
						for (const entry of Object.values(pm.bookends)) {
							if (typeof entry?.intro === 'string' && entry.intro) referencedIds.add(entry.intro);
							if (typeof entry?.end === 'string' && entry.end) referencedIds.add(entry.end);
						}
					}
					for (const pid of Array.isArray(pm?.premiereIds) ? pm.premiereIds : []) {
						if (typeof pid === 'string' && pid) referencedIds.add(pid);
					}
					const comps = state?.comps ?? [];
					const needsLegacyManifest = comps.some(
						(comp) => !Array.isArray(comp?.items) && comp?.rotateBumpers !== true
					);
					const legacyByIndex = new Map<number, any>();
					if (needsLegacyManifest) {
						const manifest = (await readJson(MANIFEST_FILE).catch(() => null)) as {
							comps?: Array<{ index?: number; [key: string]: unknown }>;
						} | null;
						for (const show of Array.isArray(manifest?.comps) ? manifest.comps : []) {
							if (typeof show?.index === 'number') legacyByIndex.set(show.index, show);
						}
					}
					for (const comp of comps) {
						for (const cue of comp.items ?? []) if (cue?.id) referencedIds.add(cue.id);
						for (const cid of comp.clipIds ?? []) if (cid) referencedIds.add(cid);
						for (const bid of Object.values(comp.bookends ?? {})) {
							if (typeof bid === 'string' && bid) referencedIds.add(bid);
						}
						if (
							comp.premiereChoices &&
							typeof comp.premiereChoices === 'object' &&
							!Array.isArray(comp.premiereChoices)
						) {
							for (const [clipKey, bumperVal] of Object.entries(comp.premiereChoices)) {
								if (clipKey) referencedIds.add(clipKey);
								if (typeof bumperVal === 'string' && bumperVal) referencedIds.add(bumperVal);
							}
						}
						if (!Array.isArray(comp.items) && comp.rotateBumpers !== true) {
							const legacy = legacyByIndex.get(Number(String(comp.id ?? '').slice(5)));
							const legacyCues = programItems(
								{
									...comp,
									clipIds: Array.isArray(comp.clipIds) ? comp.clipIds : []
								} as any,
								legacy
							);
							for (const cue of legacyCues ?? []) {
								if (cue?.id) referencedIds.add(cue.id);
							}
						}
					}
					const items = existingCatalog.items;
					const requestedIds = Array.isArray(body.ids) ? new Set(body.ids) : null;
					const targetVolume = typeof body.volume === 'string' ? body.volume.trim() : '';
					const kept: Array<Record<string, unknown>> = [];
					const prunedIds: string[] = [];
					const skippedReferencedIds: string[] = [];
					for (const entry of items) {
						const id = String(entry?.id ?? '');
						const rawPath = typeof entry?.path === 'string' ? entry.path : '';
						const cloud = isCloudBackedCatalogItem(entry);
						const volMatch = /^\/Volumes\/([^/]+)/u.exec(rawPath);
						const isExternalDrive = Boolean(volMatch || id.startsWith('drive-'));
						const isOnline =
							rawPath &&
							(!volMatch || Boolean(findMountForPath(`/Volumes/${volMatch[1]}`, mountTable))) &&
							realFile(rawPath);
						const candidateOffline = !isOnline && !cloud && isExternalDrive;
						const matchesFilter =
							candidateOffline &&
							(!requestedIds || requestedIds.has(id)) &&
							(!targetVolume || volMatch?.[1] === targetVolume);
						if (matchesFilter) {
							if (referencedIds.has(id)) {
								skippedReferencedIds.push(id);
								kept.push(entry);
							} else {
								prunedIds.push(id);
							}
						} else {
							kept.push(entry);
						}
					}
					return {
						write: prunedIds.length > 0,
						catalog: {
							...existingCatalog,
							generatedAt: new Date().toISOString(),
							items: kept
						},
						result: {
							prunedCount: prunedIds.length,
							prunedIds,
							skippedReferencedCount: skippedReferencedIds.length,
							skippedReferencedIds,
							remainingCount: kept.length,
							total: kept.length
						}
					};
				});
				return jsonResponse(200, { ok: true, ...pruneResult });
			}

			if (normalized === '/station-assets/admit' && method === 'POST') {
				let body: {
					sourcePath?: string;
					sourceSha256?: string;
					title?: string;
					artist?: string;
					contentDid?: string;
					creatorDid?: string;
					isPremiere?: boolean;
				};
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const sourcePath = typeof body.sourcePath === 'string' ? body.sourcePath.trim() : '';
				const sourceSha256 = typeof body.sourceSha256 === 'string' ? body.sourceSha256.trim().toLowerCase() : '';
				const title = cleanTitle(body.title);
				if (!sourcePath || !/^[a-f0-9]{64}$/u.test(sourceSha256) || !title) {
					return jsonResponse(400, {
						ok: false,
						error: 'station_asset_invalid',
						message: 'sourcePath, sourceSha256, and title are required.'
					});
				}
				let mediaRoots: ReturnType<typeof resolveMediaRoots>;
				try {
					mediaRoots = resolveMediaRoots(runtime ?? (process.env as Record<string, unknown>));
				} catch (err) {
					return jsonResponse(400, {
						ok: false,
						error: 'station_asset_media_roots_invalid',
						message: err instanceof Error ? err.message : 'Configured media roots are invalid.'
					});
				}
				const allowedRoots = [...mediaRoots.roots, OUT];
				if (!isAbsolute(sourcePath) || !isPathWithinMediaBoundary(sourcePath, allowedRoots)) {
					return jsonResponse(403, {
						ok: false,
						error: 'station_asset_outside_media_roots',
						message: 'Source file is outside the configured media boundary.'
					});
				}
				const containment = checkContainment(sourcePath, allowedRoots);
				if (!containment.allowed) {
					if (containment.reason === 'file_not_found') {
						return jsonResponse(404, { ok: false, error: 'station_asset_source_missing' });
					}
					return jsonResponse(403, {
						ok: false,
						error: 'station_asset_outside_media_roots',
						message: 'Source file is outside the configured media boundary.'
					});
				}
				const canonicalSourcePath = containment.canonical;
				const ALLOWED_STATION_ASSET_EXTS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm']);
				const ext = extname(canonicalSourcePath).toLowerCase();
				if (!ALLOWED_STATION_ASSET_EXTS.has(ext)) {
					return jsonResponse(422, {
						ok: false,
						error: 'station_asset_unsupported_type',
						message: 'Only video files (.mp4, .mov, .m4v, .mkv, .webm) can be admitted as station assets.'
					});
				}
				if (!realFile(canonicalSourcePath)) {
					return jsonResponse(404, { ok: false, error: 'station_asset_source_missing' });
				}
				const actualSha = await inventoryFileSha256(canonicalSourcePath);
				if (actualSha !== sourceSha256) {
					return jsonResponse(422, {
						ok: false,
						error: 'station_asset_digest_mismatch',
						message: 'Source file digest does not match expected SHA-256.'
					});
				}
				const probed = probeLocalVideo(canonicalSourcePath);
				if (!probed || !Number.isFinite(probed.durationSeconds) || probed.durationSeconds <= 0) {
					return jsonResponse(422, {
						ok: false,
						error: 'station_asset_unreadable',
						message: 'Source video could not be probed by ffprobe.'
					});
				}
				const assetsDir = join(OUT, 'showrunner-assets');
				await mkdir(assetsDir, { recursive: true });
				const slug = title
					.replace(/[^a-zA-Z0-9._-]+/gu, '_')
					.replace(/^_+|_+$/gu, '')
					.slice(0, 80) || 'Station_Asset';
				const fileName = `station-${sourceSha256.slice(0, 12)}__${slug}${ext}`;
				const destPath = join(assetsDir, fileName);
				const tmpDest = join(assetsDir, `.tmp-${randomUUID()}${ext}`);
				try {
					await copyFile(canonicalSourcePath, tmpDest);
					await rename(tmpDest, destPath);
				} catch (err) {
					await rm(tmpDest, { force: true }).catch(() => {});
					return jsonResponse(500, {
						ok: false,
						error: 'station_asset_copy_failed',
						message: err instanceof Error ? err.message : 'Failed to copy station asset.'
					});
				}
				const artist = cleanTitle(body.artist) || 'Station Asset';
				const assetId = `station-${sourceSha256.slice(0, 16)}`;
				const now = new Date().toISOString();
				const tags = [
					...new Set([
						'showrunner-asset',
						'bumper',
						'safety:clear',
						...(body.isPremiere ? ['premiere'] : [])
					])
				];
				const assetEntry: Record<string, unknown> = {
					id: assetId,
					path: destPath,
					originalPath: canonicalSourcePath,
					originalSha256: sourceSha256,
					name: title,
					title,
					artist,
					creatorName: artist,
					...(typeof body.creatorDid === 'string' && body.creatorDid.startsWith('did:')
						? { creatorDid: body.creatorDid.trim() }
						: {}),
					...(typeof body.contentDid === 'string' && body.contentDid.startsWith('did:')
						? { contentDid: body.contentDid.trim() }
						: {}),
					genre: 'bumper',
					kind: 'bumper',
					isPremiere: Boolean(body.isPremiere),
					durationSeconds: probed.durationSeconds,
					sha256: sourceSha256,
					width: probed.width ?? undefined,
					height: probed.height ?? undefined,
					videoCodec: probed.codec ?? undefined,
					audioCodec: probed.audioCodec ?? undefined,
					hasAudio: Boolean(probed.audioCodec),
					safetyStatus: 'clear',
					uploadedAt: now,
					tags
				};
				let total = 0;
				let removedBrandedDuplicates = 0;
				let migratedCompilationReferences = 0;
				let preservedReferencedDuplicates = 0;
				await queueStateWrite(async () => {
					await mutateCatalog(async (existingCatalog) => {
						const existingItems = existingCatalog.items;
						const duplicateLocalIds = new Set<string>();
						for (const it of existingItems) {
							if (typeof it?.id !== 'string' || !it.id) continue;
							if (
								it.id.startsWith('local-') &&
								(it.id === `local-${sourceSha256.slice(0, 16)}` ||
									String(it.originalSha256 ?? '').toLowerCase() === sourceSha256 ||
									String(it.sha256 ?? '').toLowerCase() === sourceSha256)
							) {
								duplicateLocalIds.add(it.id);
							}
						}

						const unmigratableIds = new Set<string>();
						let nextState: Record<string, unknown> | null = null;
						let stateChanged = false;

						if (duplicateLocalIds.size > 0 && existsSync(STATE_FILE)) {
							const rawState = (await readJson(STATE_FILE)) as {
								revision?: number;
								comps?: Array<Record<string, unknown>>;
								[key: string]: unknown;
							} | null;
							const manifest = (await readJson(MANIFEST_FILE).catch(() => null)) as {
								comps?: Array<{ index?: number; [key: string]: unknown }>;
							} | null;
							const legacyByIndex = new Map<number, any>();
							for (const show of Array.isArray(manifest?.comps) ? manifest.comps : []) {
								if (typeof show?.index === 'number') legacyByIndex.set(show.index, show);
							}
							const production = existingCatalog.programmeMedia;
							const fixedIds = new Set<string>(
								production
									? [
											...(Array.isArray(production.premiereIds) ? production.premiereIds : []),
											...Object.values(production.bookends ?? {}).flatMap((b) =>
												[b?.intro, b?.end].filter(
													(x): x is string => typeof x === 'string' && x.length > 0
												)
											)
										]
									: []
							);
							if (rawState && Array.isArray(rawState.comps)) {
								// Preserve any duplicate ID used as a clip on an implicit rotateBumpers
								// compilation (where compileProgram ignores items and requires clipIds to be kind==='clip').
								for (const comp of rawState.comps) {
									if (comp?.rotateBumpers === true && comp?.explicitStationCues !== true) {
										if (Array.isArray(comp?.clipIds)) {
											for (const cid of comp.clipIds) {
												if (typeof cid === 'string' && duplicateLocalIds.has(cid)) {
													unmigratableIds.add(cid);
												}
											}
										}
										if (Array.isArray(comp?.items)) {
											for (const cue of comp.items as Array<Record<string, unknown>>) {
												if (
													cue &&
													cue.kind === 'clip' &&
													typeof cue.id === 'string' &&
													duplicateLocalIds.has(cue.id)
												) {
													unmigratableIds.add(cue.id);
												}
											}
										}
									}
								}
								const migratableIds = new Set(
									[...duplicateLocalIds].filter((id) => !unmigratableIds.has(id))
								);
								if (migratableIds.size > 0) {
									const nextComps = rawState.comps.map((comp) => {
										if (!comp || typeof comp !== 'object') return comp;
										let compChanged = false;
										const nextComp: Record<string, unknown> = { ...comp };

										if (Array.isArray(comp.items)) {
											let itemsChanged = false;
											const nextItems = (comp.items as Array<Record<string, unknown>>).map((cue) => {
												if (cue && typeof cue.id === 'string' && migratableIds.has(cue.id)) {
													itemsChanged = true;
													migratedCompilationReferences += 1;
													return { ...cue, id: assetId, kind: 'bumper' };
												}
												return cue;
											});
											if (itemsChanged) {
												compChanged = true;
												nextComp.items = nextItems;
												nextComp.clipIds = nextItems
													.filter((c) => c?.kind === 'clip' && typeof c?.id === 'string')
													.map((c) => String(c.id));
											}
										} else if (comp.rotateBumpers !== true) {
											const compClipIds = Array.isArray(comp.clipIds)
												? (comp.clipIds as unknown[]).filter(
														(cid): cid is string => typeof cid === 'string' && cid.length > 0
													)
												: [];
											const compClipIdSet = new Set(compClipIds);
											const legacy = legacyByIndex.get(Number(String(comp.id ?? '').slice(5)));
											const legacyItems = programItems(
												{ ...comp, clipIds: compClipIds } as any,
												legacy
											);
											const explicit = comp.explicitStationCues === true;
											const compBookends =
												comp.bookends && typeof comp.bookends === 'object'
													? (comp.bookends as { intro?: string | null; end?: string | null })
													: undefined;
											const defaults = explicit
												? null
												: (compBookends ??
													existingCatalog.programmeMedia?.bookends?.[String(comp.id ?? '')]);
											const baseItems =
												legacyItems !== undefined
													? legacyItems.filter(
															(cue) =>
																(migratableIds.has(cue.id) && compClipIdSet.has(cue.id)) ||
																(!fixedIds.has(cue.id) &&
																	cue.id !== defaults?.intro &&
																	cue.id !== defaults?.end)
														)
													: compClipIds.map((id) => ({ id, kind: 'clip' as const }));
											if (baseItems.some((cue) => migratableIds.has(cue.id))) {
												const nextItems = baseItems.map((cue) => {
													if (migratableIds.has(cue.id)) {
														migratedCompilationReferences += 1;
														return { ...cue, id: assetId, kind: 'bumper' as const };
													}
													return cue;
												});
												compChanged = true;
												nextComp.items = nextItems;
												nextComp.clipIds = nextItems
													.filter((c) => c.kind === 'clip')
													.map((c) => c.id);
											}
										} else if (
											Array.isArray(comp.clipIds) &&
											(comp.clipIds as unknown[]).some(
												(cid) => typeof cid === 'string' && migratableIds.has(cid)
											)
										) {
											const nextItems = (comp.clipIds as unknown[])
												.filter((cid): cid is string => typeof cid === 'string' && cid.length > 0)
												.map((cid) => {
													if (migratableIds.has(cid)) {
														migratedCompilationReferences += 1;
														return { id: assetId, kind: 'bumper' as const };
													}
													return { id: cid, kind: 'clip' as const };
												});
											compChanged = true;
											nextComp.items = nextItems;
											nextComp.clipIds = nextItems
												.filter((c) => c.kind === 'clip')
												.map((c) => c.id);
										}

										if (
											!compChanged &&
											Array.isArray(comp.clipIds) &&
											(comp.clipIds as unknown[]).some(
												(cid) => typeof cid === 'string' && migratableIds.has(cid)
											)
										) {
											compChanged = true;
											nextComp.clipIds = (comp.clipIds as unknown[]).filter(
												(cid) => !(typeof cid === 'string' && migratableIds.has(cid))
											);
											migratedCompilationReferences += 1;
										}

										if (comp.bookends && typeof comp.bookends === 'object' && !Array.isArray(comp.bookends)) {
											const bookends = { ...(comp.bookends as Record<string, unknown>) };
											let bookendsChanged = false;
											for (const [role, refId] of Object.entries(bookends)) {
												if (typeof refId === 'string' && migratableIds.has(refId)) {
													bookends[role] = assetId;
													bookendsChanged = true;
													migratedCompilationReferences += 1;
												}
											}
											if (bookendsChanged) {
												compChanged = true;
												nextComp.bookends = bookends;
											}
										}

										if (
											comp.premiereChoices &&
											typeof comp.premiereChoices === 'object' &&
											!Array.isArray(comp.premiereChoices)
										) {
											const nextChoices: Record<string, string> = {};
											let choicesChanged = false;
											for (const [clipId, bumperId] of Object.entries(
												comp.premiereChoices as Record<string, unknown>
											)) {
												if (migratableIds.has(clipId)) {
													choicesChanged = true;
													migratedCompilationReferences += 1;
													continue;
												}
												if (typeof bumperId === 'string' && migratableIds.has(bumperId)) {
													nextChoices[clipId] = assetId;
													choicesChanged = true;
													migratedCompilationReferences += 1;
												} else if (typeof bumperId === 'string') {
													nextChoices[clipId] = bumperId;
												}
											}
											if (choicesChanged) {
												compChanged = true;
												if (Object.keys(nextChoices).length > 0) {
													nextComp.premiereChoices = nextChoices;
												} else {
													delete nextComp.premiereChoices;
												}
											}
										}

										if (compChanged) stateChanged = true;
										return compChanged ? nextComp : comp;
									});
									if (stateChanged) {
										nextState = {
											...rawState,
											revision: Number(rawState.revision ?? 0) + 1,
											updatedAt: now,
											comps: nextComps
										};
									}
								}
							}
						}

						const migratableIds = new Set(
							[...duplicateLocalIds].filter((id) => !unmigratableIds.has(id))
						);
						preservedReferencedDuplicates = unmigratableIds.size;

						// Migrate catalog-level programmeMedia bookends and premiereIds if they reference removed local-* IDs
						let nextProgrammeMedia = existingCatalog.programmeMedia;
						if (migratableIds.size > 0 && existingCatalog.programmeMedia) {
							const pm = existingCatalog.programmeMedia;
							let pmChanged = false;
							let nextBookends = pm.bookends;
							if (pm.bookends && typeof pm.bookends === 'object') {
								const copiedBookends: Record<
									string,
									{ intro?: string; end?: string; allowIntroCut?: boolean }
								> = {};
								for (const [compKey, entry] of Object.entries(pm.bookends)) {
									if (!entry || typeof entry !== 'object') {
										copiedBookends[compKey] = entry;
										continue;
									}
									const updated = { ...entry };
									if (typeof updated.intro === 'string' && migratableIds.has(updated.intro)) {
										updated.intro = assetId;
										pmChanged = true;
										migratedCompilationReferences += 1;
									}
									if (typeof updated.end === 'string' && migratableIds.has(updated.end)) {
										updated.end = assetId;
										pmChanged = true;
										migratedCompilationReferences += 1;
									}
									copiedBookends[compKey] = updated;
								}
								nextBookends = copiedBookends;
							}
							let nextPremiereIds = pm.premiereIds;
							if (Array.isArray(pm.premiereIds)) {
								const mapped = pm.premiereIds.map((pid) => {
									if (migratableIds.has(pid)) {
										pmChanged = true;
										migratedCompilationReferences += 1;
										return assetId;
									}
									return pid;
								});
								if (pmChanged) {
									nextPremiereIds = [...new Set(mapped)];
								}
							}
							if (pmChanged) {
								nextProgrammeMedia = {
									...pm,
									...(nextBookends ? { bookends: nextBookends } : {}),
									...(nextPremiereIds ? { premiereIds: nextPremiereIds } : {})
								};
							}
						}

						// Two-phase crash-safe update when state references are migrated:
						// 1) Add station-* to catalog while retaining old local-* IDs
						// 2) Atomically persist migrated state-v2.json pointing to station-*
						// 3) Atomically persist final catalog-v2.json removing migrated local-* IDs
						if (stateChanged && nextState) {
							const stageMap = new Map<string, Record<string, unknown>>();
							for (const it of existingItems) {
								if (typeof it?.id === 'string' && it.id) stageMap.set(it.id, it);
							}
							stageMap.set(assetId, assetEntry);
							await writeJsonAtomic(CATALOG_FILE, {
								...existingCatalog,
								generatedAt: now,
								items: [...stageMap.values()]
							});
							await writeJsonAtomic(STATE_FILE, nextState);
							jsonCache.delete(STATE_FILE);
						}

						const byKey = new Map<string, Record<string, unknown>>();
						for (const it of existingItems) {
							if (typeof it?.id !== 'string' || !it.id) continue;
							if (migratableIds.has(it.id)) {
								removedBrandedDuplicates += 1;
								continue;
							}
							byKey.set(it.id, it);
						}
						byKey.set(assetId, assetEntry);
						const items = [...byKey.values()];
						total = items.length;
						return {
							catalog: {
								...existingCatalog,
								...(nextProgrammeMedia ? { programmeMedia: nextProgrammeMedia } : {}),
								generatedAt: now,
								items
							},
							result: undefined
						};
					});
				});
				const admittedSummary = {
					id: assetId,
					fileName,
					path: destPath,
					title,
					artist,
					kind: 'bumper',
					durationSeconds: probed.durationSeconds,
					sha256: sourceSha256,
					tags
				};
				return jsonResponse(200, {
					ok: true,
					item: admittedSummary,
					asset: admittedSummary,
					removedBrandedDuplicates,
					migratedCompilationReferences,
					preservedReferencedDuplicates,
					total
				});
			}

			if (normalized === '/catalog' && method === 'GET') {
				await ensureInitialized();
				const { base, enrichedItems, history, offlineCount, offlineVolumes } =
					await loadEnrichedCatalog(await programmingInputs());
				return jsonResponse(200, {
					...base,
					items: enrichedItems,
					offlineCount,
					offlineVolumes,
					broadcastHistorySyncedAt: history?.fetchedAt ?? null,
					transitionTemplates: BROADCAST_TRANSITION_TEMPLATES
				});
			}

			if (normalized === '/analytics' && method === 'GET') {
				await ensureInitialized();
				const requestedCompId = url.searchParams.get('compId')?.trim() || null;
				const [state, inputs, corrected] = await Promise.all([
					readJson(STATE_FILE),
					programmingInputs(),
					readCorrections()
				]);
				const [{ enrichedItems }, audit] = await Promise.all([
					loadEnrichedCatalog(inputs),
					auditStateProgramming(state, inputs)
				]);
				const catalogCues: AnalyticsCatalogCue[] = enrichedItems.map((item: any) => {
					const corr = corrected.entries?.[item.id];
					return {
						...item,
						...(corr?.artist ? { artist: corr.artist } : {}),
						...(corr?.creatorName ? { creatorName: corr.creatorName } : {}),
						...(corr?.creatorDid ? { creatorDid: corr.creatorDid } : {}),
						...(corr?.contentDid ? { contentDid: corr.contentDid } : {}),
						...(corr?.genre ? { genre: corr.genre } : {}),
						sentBack: corr?.review?.state === 'sent_back'
					};
				});
				const compInputs: AnalyticsCompInput[] = (state.comps ?? []).map((c: any) => ({
					id: c.id,
					title: c.title || c.name || c.id,
					name: c.name,
					targetMinutes: c.targetMinutes,
					defaultTransitionTemplate: c.defaultTransitionTemplate,
					advisoryDispositions: c.advisoryDispositions,
					items: Array.isArray(c.items)
						? c.items
						: (c.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' as const }))
				}));
				const report = analyzeNightLineup({
					comps: compInputs,
					catalog: catalogCues,
					externalAuditFindings: (audit.issues ?? []).map((iss: any) => ({
						code: iss.code,
						message: iss.message,
						compIds: iss.compIds,
						itemId: iss.id,
						severity: iss.severity
					}))
				});
				const activeShow = requestedCompId
					? (report.shows.find((s) => s.compId === requestedCompId) ?? null)
					: (report.shows[0] ?? null);
				return jsonResponse(200, {
					ok: true,
					schema: 'aimvs-programming-analytics/v1',
					revision: state.revision,
					generatedAt: new Date().toISOString(),
					...report,
					activeShow
				});
			}

			if (normalized === '/advisories/keep' && method === 'POST') {
				let body: any;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const compId = typeof body?.compId === 'string' ? body.compId.trim() : '';
				const insightId = typeof body?.insightId === 'string' ? body.insightId.trim() : '';
				const keep = body?.keep !== false;
				if (!/^comp-\d{2,6}$/u.test(compId) || !insightId || insightId.length > 240) {
					return jsonResponse(400, { ok: false, error: 'invalid_advisory_disposition' });
				}
				const outcome = await queueStateWrite(async () => {
					await ensureInitialized();
					const state = await readJson(STATE_FILE);
					const idx = (state.comps ?? []).findIndex((c: any) => c.id === compId);
					if (idx < 0) return { notFound: true as const };
					const comp = state.comps[idx];
					const nextDispositions: Record<string, AdvisoryDisposition> = {
						...(comp.advisoryDispositions ?? {})
					};
					if (keep) {
						nextDispositions[insightId] = {
							decision: 'kept',
							decidedAt: new Date().toISOString(),
							...(typeof body?.reason === 'string' && body.reason.trim()
								? { reason: body.reason.trim().slice(0, 240) }
								: {}),
							decidedBy:
								typeof body?.decidedBy === 'string' ? body.decidedBy.trim().slice(0, 80) : 'curator'
						};
					} else {
						delete nextDispositions[insightId];
					}
					const nextComps = [...state.comps];
					nextComps[idx] = {
						...comp,
						advisoryDispositions: nextDispositions
					};
					const nextState = {
						...state,
						revision: Number(state.revision ?? 0) + 1,
						updatedAt: new Date().toISOString(),
						comps: nextComps
					};
					await writeJsonAtomic(STATE_FILE, nextState);
					jsonCache.delete(STATE_FILE);
					return {
						notFound: false as const,
						revision: nextState.revision,
						advisoryDispositions: nextDispositions
					};
				});
				if (outcome.notFound) return jsonResponse(404, { ok: false, error: 'comp_not_in_state' });
				return jsonResponse(200, {
					ok: true,
					compId,
					insightId,
					kept: keep,
					revision: outcome.revision,
					advisoryDispositions: outcome.advisoryDispositions
				});
			}

			if (normalized === '/broadcast-history' && method === 'GET') {
				const forceRefresh = url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true';
				const season = url.searchParams.get('season') ?? undefined;
				const restedMinDaysRaw = Number(url.searchParams.get('restedMinDays') ?? 45);
				const limitRaw = Number(url.searchParams.get('limit') ?? 30);
				const snapshot = await getBroadcastHistory({ outDir: OUT, forceRefresh });
				const catalogItems = existsSync(CATALOG_FILE)
					? ((replacementCatalog(await programmingInputs()).items ?? []) as Array<Record<string, unknown>>)
					: [];
				if (snapshot.inventoryStamp && snapshot.inventoryStamp !== contextualInventoryScope(OUT)) {
					throw new Error('Playlist inventory changed. Reload the library.');
				}
				const discovery = buildBroadcastDiscoveryReport(snapshot, catalogItems as never, {
					season,
					restedMinDays: Number.isFinite(restedMinDaysRaw) ? restedMinDaysRaw : 45,
					limit: Number.isFinite(limitRaw) ? limitRaw : 30
				});
				return jsonResponse(200, {
					ok: true,
					fetchedAt: snapshot.fetchedAt,
					source: snapshot.source,
					showrunnerBaseUrl: snapshot.showrunnerBaseUrl,
					warnings: snapshot.warnings,
					...discovery
				});
			}

			if (normalized === '/contextual-catalog' && method === 'GET') {
				const cachedOnly =
					url.searchParams.get('cachedOnly') === '1' || url.searchParams.get('cachedOnly') === 'true';
				const forceRefresh =
					!cachedOnly &&
					(url.searchParams.get('refresh') === '1' || url.searchParams.get('refresh') === 'true');
				let store;
				if (cachedOnly) {
					const cached = readCachedContextualCatalog(OUT);
					if (!cached) {
						return jsonResponse(200, {
							ok: true,
							schema: null,
							syncedAt: null,
							broadcastHistorySyncedAt: null,
							sources: [],
							totals: null,
							matchCount: 0,
							matches: [],
							cached: false
						});
					}
					store = cached;
				} else {
					store = await getOrSyncContextualCatalog({
						outDir: OUT,
						artifactRoot: resolveArtifactRoot(process.env as Record<string, unknown>),
						localCatalogItems: loadLocalEnrichedLazy,
						forceRefresh
					});
				}
				const q = url.searchParams.get('q') ?? undefined;
				const availability = (url.searchParams.get('availability') ?? 'all') as
					| ContextualAvailability
					| 'all'
					| 'playable_or_pullable';
				const kind = (url.searchParams.get('kind') ?? 'all') as 'clip' | 'bumper' | 'all';
				const format = (url.searchParams.get('format') ?? 'all') as
					| NarrativeFormat
					| 'narrative_or_film'
					| 'all';
				const sourceName = url.searchParams.get('sourceName') ?? undefined;
				const moods = url.searchParams.get('mood') ? [url.searchParams.get('mood')!] : undefined;
				const themes = url.searchParams.get('theme') ? [url.searchParams.get('theme')!] : undefined;
				const seasons = url.searchParams.get('season') ? [url.searchParams.get('season')!] : undefined;
				const energyBand = (url.searchParams.get('energyBand') ?? 'all') as any;
				const neverAiredOnly = url.searchParams.get('neverAiredOnly') === '1';
				const favoritesOnly = url.searchParams.get('favoritesOnly') === '1';
				const restedMinDaysRaw = url.searchParams.get('restedMinDays');
				const restedMinDays =
					restedMinDaysRaw !== null && Number.isFinite(Number(restedMinDaysRaw))
						? Number(restedMinDaysRaw)
						: undefined;
				const limitRaw = Number(url.searchParams.get('limit') ?? 80);
				const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 80;

				const matches = queryContextualCatalog(store, {
					q,
					availability,
					kind,
					format,
					sourceName,
					moods,
					themes,
					seasons,
					energyBand,
					neverAiredOnly,
					favoritesOnly,
					restedMinDays,
					limit
				});
				const cfgForPaths = await readBuilderConfig();
				const hideLocations =
					cfgForPaths.hideSourceLocations !== false &&
					url.searchParams.get('revealSourceLocations') !== '1';
				const sanitizedMatches = hideLocations
					? matches.map((m) => ({
							...m,
							item: {
								...m.item,
								localPath: null,
								brandedPath: null,
								creatorEmail: null
							}
						}))
					: matches;
				return jsonResponse(200, {
					ok: true,
					schema: store.schema,
					syncedAt: store.syncedAt,
					broadcastHistorySyncedAt: store.broadcastHistorySyncedAt,
					sources: store.sources,
					totals: store.totals,
					matchCount: sanitizedMatches.length,
					matches: sanitizedMatches
				});
			}

			if (normalized === '/contextual-catalog/sync' && method === 'POST') {
				const localCatalogItems = existsSync(CATALOG_FILE)
					? (((await loadEnrichedCatalog(await programmingInputs(), false)).enrichedItems ?? []) as Array<Record<string, any>>)
					: [];
				const store = await syncContextualCatalog({
					outDir: OUT,
					artifactRoot: resolveArtifactRoot(process.env as Record<string, unknown>),
					localCatalogItems,
					forceRefresh: true
				});
				return jsonResponse(200, {
					ok: true,
					schema: store.schema,
					syncedAt: store.syncedAt,
					broadcastHistorySyncedAt: store.broadcastHistorySyncedAt,
					sources: store.sources,
					totals: store.totals
				});
			}

			if (normalized === '/builder-config' && method === 'GET') {
				const config = await readBuilderConfig();
				return jsonResponse(200, { ok: true, config });
			}

			if (normalized === '/builder-config' && method === 'PUT') {
				let body: Record<string, unknown>;
				try {
					body = JSON.parse(await readBoundedText(request)) as Record<string, unknown>;
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const current = await readBuilderConfig();
				const patch = sanitizeBuilderConfigPatch(
					(body.config && typeof body.config === 'object' ? body.config : body) as Record<string, unknown>
				);
				const saved = await writeBuilderConfig({ ...current, ...patch });
				return jsonResponse(200, { ok: true, config: saved });
			}

			if (normalized === '/builder-pool' && method === 'POST') {
				let body: Record<string, any> = {};
				try {
					const raw = await readBoundedText(request);
					body = raw.trim() ? (JSON.parse(raw) as Record<string, any>) : {};
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const savedConfig = await readBuilderConfig();
				const overridePatch = sanitizeBuilderConfigPatch(
					(body.config && typeof body.config === 'object' ? body.config : body) as Record<string, unknown>
				);
				const effectiveConfig: BuilderPoolConfig = { ...savedConfig, ...overridePatch };
				if (body.persistConfig === true) {
					await writeBuilderConfig(effectiveConfig);
				}

				const store = await getOrSyncContextualCatalog({
					outDir: OUT,
					artifactRoot: resolveArtifactRoot(process.env as Record<string, unknown>),
					localCatalogItems: loadLocalEnrichedLazy,
					forceRefresh: body.refreshCatalog === true
				});

				const excludeCatalogIds = new Set<string>(sanitizeStringArray(body.excludeCatalogIds, 500, 240) ?? []);
				const excludeContentDids = new Set<string>(sanitizeStringArray(body.excludeContentDids, 500, 240) ?? []);
				const excludeTitles = new Set<string>(sanitizeStringArray(body.excludeTitles, 500, 240) ?? []);
				if (existsSync(STATE_FILE) && body.excludeCompIds) {
					const curState = await readJson(STATE_FILE);
					const rawCatalog = await readRawCatalogItemsFast();
					const byLocalId = new Map(rawCatalog.map((it) => [String(it.id), it]));
					const compList: any[] = curState?.comps ?? [];
					const targetExcludeComps =
						body.excludeCompIds === 'all_existing'
							? compList
							: Array.isArray(body.excludeCompIds)
								? compList.filter((c: any) => body.excludeCompIds.includes(c.id))
								: [];
					for (const c of targetExcludeComps) {
						const cues: string[] = Array.isArray(c.items)
							? c.items.filter((it: any) => it.kind === 'clip').map((it: any) => String(it.id))
							: Array.isArray(c.clipIds)
								? c.clipIds.map(String)
								: [];
						for (const id of cues) {
							excludeCatalogIds.add(id);
							const item = byLocalId.get(id);
							if (item?.contentDid) excludeContentDids.add(String(item.contentDid));
							if (item?.title) excludeTitles.add(String(item.title));
						}
					}
				}

				const evalReq: ConceptDraftRequest = {
					concept: typeof body.concept === 'string' && body.concept.trim() ? body.concept.trim() : 'broadcast compilation',
					...effectiveConfig,
					includeRemoteCandidates: body.includeRemoteCandidates !== false,
					minDurationSeconds:
						typeof body.minDurationSeconds === 'number' ? body.minDurationSeconds : undefined,
					maxDurationSeconds:
						typeof body.maxDurationSeconds === 'number' ? body.maxDurationSeconds : undefined,
					excludeCatalogIds: [...excludeCatalogIds],
					excludeContentDids: [...excludeContentDids],
					excludeTitles: [...excludeTitles],
					excludeArtists: sanitizeStringArray(body.excludeArtists, 64, 120)
				};
				const evaluation = evaluateBuilderPool(store, evalReq);
				const hideLocations = effectiveConfig.hideSourceLocations !== false && body.revealSourceLocations !== true;
				const sanitizeItem = (item: any) => ({
					...item,
					creatorEmail: null,
					...(hideLocations
						? {
								localPath: null,
								brandedPath: null,
								hasLocalFile: Boolean(item.localPath || item.brandedPath)
							}
						: {})
				});

				return jsonResponse(200, {
					ok: true,
					config: effectiveConfig,
					catalogSyncedAt: store.syncedAt,
					catalogTotals: store.totals,
					sources: store.sources,
					eligibleCount: evaluation.eligible.length,
					remoteEligibleCount: evaluation.remoteEligible.length,
					eligible: evaluation.eligible.map(sanitizeItem),
					remoteEligible: evaluation.remoteEligible.map(sanitizeItem),
					excludedCounts: evaluation.excludedCounts,
					excludedSample: evaluation.excludedSample,
					deepCoverage: evaluation.deepCoverage,
					sourcesBreakdown: evaluation.sourcesBreakdown
				});
			}

			if (normalized === '/enriched-metadata' && method === 'GET') {
				const library = readEnrichedMetadataLibrary(OUT);
				const limitRaw = Number(url.searchParams.get('limit') ?? 50);
				const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, limitRaw)) : 50;
				const entries = Object.values(library.entries)
					.sort((a, b) => Date.parse(b.lastEnrichedAt) - Date.parse(a.lastEnrichedAt))
					.slice(0, limit);
				return jsonResponse(200, {
					ok: true,
					schema: library.schema,
					updatedAt: library.updatedAt,
					totalEntries: library.totalEntries,
					withVisualAnalysis: library.withVisualAnalysis,
					entries
				});
			}

			if (normalized === '/concept-refine' && method === 'POST') {
				let body: Record<string, any>;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const mode =
					body.mode === 'create' || body.mode === 'apply'
						? (body.mode as 'create' | 'apply')
						: 'preview';
				const compIdArg = typeof body.compId === 'string' ? body.compId.trim() : '';

				let existingComp: any = null;
				if (compIdArg && existsSync(STATE_FILE)) {
					const st = await readJson(STATE_FILE);
					existingComp = (st?.comps ?? []).find((c: any) => c.id === compIdArg) ?? null;
					if (mode === 'apply' && !existingComp) {
						return jsonResponse(404, { ok: false, error: 'comp_not_found' });
					}
				}

				const concept =
					(typeof body?.concept === 'string' && body.concept.trim()) ||
					(typeof existingComp?.concept?.brief === 'string' && existingComp.concept.brief.trim()) ||
					(typeof existingComp?.title === 'string' && existingComp.title.trim()) ||
					'';
				if (!concept) {
					return jsonResponse(400, { ok: false, error: 'concept_required' });
				}

				const forceRefresh = body.refreshCatalog === true;
				const savedBuilderConfig = await readBuilderConfig();
				const store = await getOrSyncContextualCatalog({
					outDir: OUT,
					artifactRoot: resolveArtifactRoot(process.env as Record<string, unknown>),
					localCatalogItems: loadLocalEnrichedLazy,
					forceRefresh
				});

				const excludeCatalogIds = new Set<string>(sanitizeStringArray(body.excludeCatalogIds, 500, 240) ?? []);
				const excludeContentDids = new Set<string>(sanitizeStringArray(body.excludeContentDids, 500, 240) ?? []);
				const excludeTitles = new Set<string>(sanitizeStringArray(body.excludeTitles, 500, 240) ?? []);
				if (existsSync(STATE_FILE) && body.excludeCompIds) {
					const curState = await readJson(STATE_FILE);
					const rawCatalog = await readRawCatalogItemsFast();
					const byLocalId = new Map(rawCatalog.map((it) => [String(it.id), it]));
					const compList: any[] = curState?.comps ?? [];
					const targetExcludeComps =
						body.excludeCompIds === 'all_existing'
							? compList.filter((c: any) => c.id !== compIdArg)
							: Array.isArray(body.excludeCompIds)
								? compList.filter((c: any) => body.excludeCompIds.includes(c.id) && c.id !== compIdArg)
								: [];
					for (const c of targetExcludeComps) {
						const cues: string[] = Array.isArray(c.items)
							? c.items.filter((it: any) => it.kind === 'clip').map((it: any) => String(it.id))
							: Array.isArray(c.clipIds)
								? c.clipIds.map(String)
								: [];
						for (const id of cues) {
							excludeCatalogIds.add(id);
							const item = byLocalId.get(id);
							if (item?.contentDid) excludeContentDids.add(String(item.contentDid));
							if (item?.title) excludeTitles.add(String(item.title));
						}
					}
				}

				const seedClipIds: string[] | undefined =
					existingComp && body.freshSeed !== true
						? Array.isArray(existingComp.items)
							? existingComp.items
									.filter((it: any) => it.kind === 'clip')
									.map((it: any) => String(it.id))
							: Array.isArray(existingComp.clipIds)
								? existingComp.clipIds.map(String)
								: undefined
						: undefined;

				const draftReq: ConceptDraftRequest = {
					title:
						(typeof body.title === 'string' && body.title.trim()) ||
						existingComp?.title ||
						existingComp?.name ||
						undefined,
					concept,
					role:
						(typeof body.role === 'string' && body.role.trim()) ||
						existingComp?.concept?.role ||
						undefined,
					arcStyle: ((typeof body.arcStyle === 'string' && body.arcStyle.trim()) ||
						existingComp?.concept?.arcStyle ||
						undefined) as ConceptArcStyle | undefined,
					companionGroup:
						(typeof body.companionGroup === 'string' && body.companionGroup.trim()) ||
						existingComp?.concept?.companionGroup ||
						undefined,
					targetMinutes:
						typeof body.targetMinutes === 'number' && Number.isFinite(body.targetMinutes)
							? body.targetMinutes
							: typeof existingComp?.targetMinutes === 'number'
								? existingComp.targetMinutes
								: 30,
					preferFresh: body.preferFresh !== false,
					restedMinDays:
						typeof body.restedMinDays === 'number' && Number.isFinite(body.restedMinDays)
							? body.restedMinDays
							: 30,
					includeRemoteCandidates: body.includeRemoteCandidates !== false,
					maxRemoteRecommendations:
						typeof body.maxRemoteRecommendations === 'number' ? body.maxRemoteRecommendations : 4,
					maxPerArtist: typeof body.maxPerArtist === 'number' ? body.maxPerArtist : 1,
					minDurationSeconds:
						typeof body.minDurationSeconds === 'number' ? body.minDurationSeconds : undefined,
					maxDurationSeconds:
						typeof body.maxDurationSeconds === 'number' ? body.maxDurationSeconds : undefined,
					preferredThemes: Array.isArray(body.preferredThemes) ? body.preferredThemes : undefined,
					preferredMoods: Array.isArray(body.preferredMoods) ? body.preferredMoods : undefined,
					preferredFormats: Array.isArray(body.preferredFormats) ? body.preferredFormats : undefined,
					excludeCatalogIds: [...excludeCatalogIds],
					excludeContentDids: [...excludeContentDids],
					excludeTitles: [...excludeTitles],
					excludeArtists: sanitizeStringArray(body.excludeArtists, 64, 120),
					...savedBuilderConfig,
					...sanitizeBuilderConfigPatch(body as Record<string, unknown>),
					draftedBy:
						typeof body.draftedBy === 'string' && body.draftedBy.trim()
							? body.draftedBy.trim()
							: 'Concept Architect · 3-Round V4 Refiner'
				};

				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const refined = await refineConceptToV4({
					outDir: OUT,
					artifactRoot,
					store,
					req: draftReq,
					seedClipIds,
					seedCompId: compIdArg || undefined,
					challengersPerRound:
						typeof body.challengersPerRound === 'number' ? body.challengersPerRound : 7,
					maxAnalyzePerRound:
						typeof body.maxAnalyzePerRound === 'number' ? body.maxAnalyzePerRound : 10,
					skipFfmpeg: body.skipFfmpeg === true
				});
				const proposal = refined.proposal;

				if (mode === 'preview') {
					return jsonResponse(200, {
						ok: true,
						mode: 'preview',
						proposal,
						refinementTrace: refined.refinementTrace,
						enrichedLibraryStats: refined.enrichedLibraryStats,
						catalogSyncedAt: store.syncedAt,
						catalogTotals: store.totals
					});
				}

				await ensureInitialized();

				const storeByLocalId = new Map(
					store.items
						.filter((i) => Boolean(i.localCatalogId))
						.map((i) => [i.localCatalogId!, i])
				);
				const transitionSuggestions = suggestCompilationTransitions(
					proposal.slots.map((slot) => {
						const item = storeByLocalId.get(slot.localCatalogId);
						return {
							id: slot.localCatalogId,
							kind: 'clip' as const,
							title: slot.title,
							durationSeconds: slot.durationSeconds,
							energy: typeof item?.energy === 'number' ? item.energy : undefined,
							energyBand: item?.energyBand ?? undefined,
							bpm: typeof item?.bpm === 'number' ? item.bpm : undefined,
							openingCadence: item?.openingCadence ?? undefined,
							endingCadence: item?.endingCadence ?? undefined,
							moods: item?.moods
						};
					})
				);
				const itemsWithTransitions = proposal.slots.map((slot, idx) => {
					const sug = transitionSuggestions.suggestions[idx];
					const cleanTr = sug ? normalizeTransitionSpec(sug.suggested) : undefined;
					return {
						id: slot.localCatalogId,
						kind: 'clip' as const,
						...(cleanTr ? { transitionToNext: cleanTr } : {})
					};
				});

				const inputs = await programmingInputs();
				const persisted = await queueStateWrite(async () => {
					const current = await readJson(STATE_FILE);
					const nextComps = [...(current.comps ?? [])];
					let compId: string;

					if (mode === 'create') {
						const number = nextCompilationNumber(nextComps);
						if (number > MAX_COMPILATION_NUMBER) throw new Error('compilation_capacity_exhausted');
						compId = `comp-${String(number).padStart(2, '0')}`;
						const candidate = normalizeComp(
							{
								id: compId,
								name: proposal.title,
								title: proposal.title,
								targetMinutes: proposal.targetMinutes,
								items: itemsWithTransitions,
								clipIds: proposal.slots.map((s) => s.localCatalogId),
								explicitStationCues: true,
								concept: proposal.concept
							},
							inputs.catalog
						);
						nextComps.push(candidate);
					} else {
						compId = compIdArg;
						const idx = nextComps.findIndex((c: any) => c.id === compId);
						if (idx < 0) throw new Error('comp_not_found');
						const prev = nextComps[idx];
						nextComps[idx] = normalizeComp(
							{
								...prev,
								...(body.title ? { title: proposal.title, name: proposal.title } : {}),
								targetMinutes: proposal.targetMinutes,
								items: itemsWithTransitions,
								clipIds: proposal.slots.map((s) => s.localCatalogId),
								explicitStationCues: true,
								concept: proposal.concept
							},
							inputs.catalog
						);
					}

					const nextRevision = Number(current.revision ?? 0) + 1;
					const nextState = {
						...current,
						revision: nextRevision,
						updatedAt: new Date().toISOString(),
						comps: nextComps
					};
					await writeJsonAtomic(STATE_FILE, nextState);
					jsonCache.delete(STATE_FILE);
					return {
						revision: nextRevision,
						compilation: nextComps.find((c: any) => c.id === compId)
					};
				});

				return jsonResponse(mode === 'create' ? 201 : 200, {
					ok: true,
					mode,
					revision: persisted.revision,
					compilation: persisted.compilation,
					proposal,
					refinementTrace: refined.refinementTrace,
					enrichedLibraryStats: refined.enrichedLibraryStats
				});
			}

			if (normalized === '/concept-draft' && method === 'POST') {
				let body: Record<string, any>;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const concept = typeof body?.concept === 'string' ? body.concept.trim() : '';
				if (!concept) {
					return jsonResponse(400, { ok: false, error: 'concept_required' });
				}
				const mode =
					body.mode === 'create' || body.mode === 'apply' ? (body.mode as 'create' | 'apply') : 'preview';
				const forceRefresh = body.refreshCatalog === true;
				const savedBuilderConfig = await readBuilderConfig();
				const store = await getOrSyncContextualCatalog({
					outDir: OUT,
					artifactRoot: resolveArtifactRoot(process.env as Record<string, unknown>),
					localCatalogItems: loadLocalEnrichedLazy,
					forceRefresh
				});

				// Collect excluded catalog IDs / contentDids / titles from specified companion comps
				const excludeCatalogIds = new Set<string>(sanitizeStringArray(body.excludeCatalogIds, 500, 240) ?? []);
				const excludeContentDids = new Set<string>(sanitizeStringArray(body.excludeContentDids, 500, 240) ?? []);
				const excludeTitles = new Set<string>(sanitizeStringArray(body.excludeTitles, 500, 240) ?? []);
				if (existsSync(STATE_FILE) && body.excludeCompIds) {
					const curState = await readJson(STATE_FILE);
					const rawCatalog = await readRawCatalogItemsFast();
					const byLocalId = new Map(rawCatalog.map((it) => [String(it.id), it]));
					const compList: any[] = curState?.comps ?? [];
					const targetExcludeComps =
						body.excludeCompIds === 'all_existing'
							? compList
							: Array.isArray(body.excludeCompIds)
								? compList.filter((c: any) => body.excludeCompIds.includes(c.id))
								: [];
					for (const c of targetExcludeComps) {
						const cues: string[] = Array.isArray(c.items)
							? c.items.filter((it: any) => it.kind === 'clip').map((it: any) => String(it.id))
							: Array.isArray(c.clipIds)
								? c.clipIds.map(String)
								: [];
						for (const id of cues) {
							excludeCatalogIds.add(id);
							const item = byLocalId.get(id);
							if (item?.contentDid) excludeContentDids.add(String(item.contentDid));
							if (item?.title) excludeTitles.add(String(item.title));
						}
					}
				}

				const draftReq: ConceptDraftRequest = {
					title: typeof body.title === 'string' ? body.title.trim() : undefined,
					concept,
					role: typeof body.role === 'string' ? body.role.trim() : undefined,
					arcStyle: (typeof body.arcStyle === 'string' ? body.arcStyle.trim() : undefined) as
						| ConceptArcStyle
						| undefined,
					companionGroup:
						typeof body.companionGroup === 'string' ? body.companionGroup.trim() : undefined,
					targetMinutes:
						typeof body.targetMinutes === 'number' && Number.isFinite(body.targetMinutes)
							? body.targetMinutes
							: 30,
					preferFresh: body.preferFresh !== false,
					restedMinDays:
						typeof body.restedMinDays === 'number' && Number.isFinite(body.restedMinDays)
							? body.restedMinDays
							: 30,
					includeRemoteCandidates: body.includeRemoteCandidates !== false,
					maxRemoteRecommendations:
						typeof body.maxRemoteRecommendations === 'number' ? body.maxRemoteRecommendations : 4,
					maxPerArtist: typeof body.maxPerArtist === 'number' ? body.maxPerArtist : 1,
					minDurationSeconds:
						typeof body.minDurationSeconds === 'number' ? body.minDurationSeconds : undefined,
					maxDurationSeconds:
						typeof body.maxDurationSeconds === 'number' ? body.maxDurationSeconds : undefined,
					preferredThemes: Array.isArray(body.preferredThemes) ? body.preferredThemes : undefined,
					preferredMoods: Array.isArray(body.preferredMoods) ? body.preferredMoods : undefined,
					preferredFormats: Array.isArray(body.preferredFormats) ? body.preferredFormats : undefined,
					excludeCatalogIds: [...excludeCatalogIds],
					excludeContentDids: [...excludeContentDids],
					excludeTitles: [...excludeTitles],
					excludeArtists: sanitizeStringArray(body.excludeArtists, 64, 120),
					...savedBuilderConfig,
					...sanitizeBuilderConfigPatch(body as Record<string, unknown>),
					draftedBy: typeof body.draftedBy === 'string' ? body.draftedBy.trim() : 'Concept Architect'
				};

				const proposal = draftCompilationFromConcept(store, draftReq);

				if (mode === 'preview') {
					return jsonResponse(200, {
						ok: true,
						mode: 'preview',
						proposal,
						catalogSyncedAt: store.syncedAt,
						catalogTotals: store.totals
					});
				}
				if (proposal.slots.length === 0) {
					return jsonResponse(422, {
						ok: false,
						error: 'empty_draft_pool',
						message: 'No eligible playable clips matched the active Builder rules.',
						proposal
					});
				}

				await ensureInitialized();

				// Build suggested transitions from hydrated store intelligence so drafted shows start smoothly paced
				const byLocalId = new Map(
					store.items
						.filter((it) => Boolean(it.localCatalogId))
						.map((it) => [String(it.localCatalogId), it])
				);
				const transitionSuggestions = suggestCompilationTransitions(
					proposal.slots.map((slot) => {
						const item = byLocalId.get(slot.localCatalogId);
						return {
							id: slot.localCatalogId,
							kind: 'clip' as const,
							title: slot.title,
							durationSeconds: slot.durationSeconds,
							energy: typeof item?.energy === 'number' ? item.energy : undefined,
							energyBand: item?.energyBand ?? undefined,
							bpm: typeof item?.bpm === 'number' ? item.bpm : undefined,
							openingCadence: item?.openingCadence ?? undefined,
							endingCadence: item?.endingCadence ?? undefined,
							moods: Array.isArray(item?.moods) ? item.moods : undefined
						};
					})
				);
				const itemsWithTransitions = proposal.slots.map((slot, idx) => {
					const sug = transitionSuggestions.suggestions[idx];
					const cleanTr = sug ? normalizeTransitionSpec(sug.suggested) : undefined;
					return {
						id: slot.localCatalogId,
						kind: 'clip' as const,
						...(cleanTr ? { transitionToNext: cleanTr } : {})
					};
				});

				const inputs = await programmingInputs();
				const persisted = await queueStateWrite(async () => {
					const current = await readJson(STATE_FILE);
					const nextComps = [...(current.comps ?? [])];
					let compId: string;

					if (mode === 'create') {
						const number = nextCompilationNumber(nextComps);
						if (number > MAX_COMPILATION_NUMBER) throw new Error('compilation_capacity_exhausted');
						compId = `comp-${String(number).padStart(2, '0')}`;
						const candidate = normalizeComp(
							{
								id: compId,
								name: proposal.title,
								title: proposal.title,
								targetMinutes: proposal.targetMinutes,
								items: itemsWithTransitions,
								clipIds: proposal.slots.map((s) => s.localCatalogId),
								explicitStationCues: true,
								concept: proposal.concept
							},
							inputs.catalog
						);
						nextComps.push(candidate);
					} else {
						compId = typeof body.compId === 'string' ? body.compId.trim() : '';
						const idx = nextComps.findIndex((c: any) => c.id === compId);
						if (idx < 0) throw new Error('comp_not_found');
						const prev = nextComps[idx];
						nextComps[idx] = normalizeComp(
							{
								...prev,
								...(body.title ? { title: proposal.title, name: proposal.title } : {}),
								targetMinutes: proposal.targetMinutes,
								items: itemsWithTransitions,
								clipIds: proposal.slots.map((s) => s.localCatalogId),
								explicitStationCues: true,
								concept: proposal.concept
							},
							inputs.catalog
						);
					}

					const nextRevision = Number(current.revision ?? 0) + 1;
					const nextState = {
						...current,
						revision: nextRevision,
						updatedAt: new Date().toISOString(),
						comps: nextComps
					};
					await writeJsonAtomic(STATE_FILE, nextState);
					jsonCache.delete(STATE_FILE);
					return {
						revision: nextRevision,
						compilation: nextComps.find((c: any) => c.id === compId)
					};
				});

				return jsonResponse(mode === 'create' ? 201 : 200, {
					ok: true,
					mode,
					revision: persisted.revision,
					compilation: persisted.compilation,
					proposal
				});
			}

			if (normalized === '/pull-remote' && method === 'POST') {
				let body: Record<string, any>;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const toPull: RemotePendingItem[] = [];
				if (typeof body?.compId === 'string' && /^comp-\d{2,6}$/u.test(body.compId) && existsSync(STATE_FILE)) {
					const state = await readJson(STATE_FILE);
					const comp = (state.comps ?? []).find((c: any) => c.id === body.compId);
					if (!comp) return jsonResponse(404, { ok: false, error: 'comp_not_found' });
					const pending = Array.isArray(comp.concept?.remotePending) ? comp.concept.remotePending : [];
					toPull.push(...pending);
				}
				if (Array.isArray(body?.items)) {
					for (const item of body.items) {
						if (item && typeof item.contentDid === 'string' && typeof item.title === 'string') {
							toPull.push(item as RemotePendingItem);
						}
					}
				}
				if (Array.isArray(body?.contentDids) && body.contentDids.length > 0) {
					const localCatalogItems = existsSync(CATALOG_FILE)
						? (((await loadEnrichedCatalog(await programmingInputs(), false)).enrichedItems ?? []) as Array<Record<string, any>>)
						: [];
					const store = await getOrSyncContextualCatalog({ outDir: OUT, localCatalogItems });
					const wanted = new Set<string>(
						body.contentDids.filter((d: unknown): d is string => typeof d === 'string')
					);
					for (const item of store.items) {
						if (item.contentDid && wanted.has(item.contentDid)) {
							toPull.push({
								contentDid: item.contentDid,
								mediaDid: item.mediaDid ?? undefined,
								title: item.title,
								creatorName: item.creatorName,
								sourceBaseUrl: item.primarySourceBaseUrl ?? undefined,
								sourceName: item.primarySourceName,
								sourceType: item.primarySourceType === 'ocmeco' ? 'ocmeco' : 'showrunner',
								kind: item.remoteStatus === 'branded_approved' ? 'branded' : 'original',
								durationSeconds: item.durationSeconds ?? undefined
							});
						}
					}
				}
				const pullRes = pullRemoteContextualItems(toPull);
				return jsonResponse(pullRes.ok ? 200 : 422, {
					...pullRes,
					requestedCount: toPull.length,
					titles: toPull.map((i) => i.title)
				});
			}

			if (normalized === '/analyze-intelligence' && method === 'POST') {
				await ensureInitialized();
				let body: Record<string, unknown> = {};
				try {
					const raw = await readBoundedText(request);
					body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const inputs = await programmingInputs();
				const catalogItems = (inputs.catalog?.items ?? []) as Array<Record<string, any>>;
				const byId = new Map(catalogItems.map((item) => [String(item.id), item]));
				const force = body.force === true;
				const deepVisual = body.deepVisual !== false;
				const limit = Math.min(40, Math.max(1, Number(body.limit ?? 20) || 20));
				let targetIds: string[] = [];
				if (Array.isArray(body.ids)) {
					targetIds = body.ids.filter((v): v is string => typeof v === 'string' && byId.has(v));
				} else if (typeof body.compId === 'string' && existsSync(STATE_FILE)) {
					const state = await readJson(STATE_FILE);
					const comp = (state?.comps ?? []).find((c: any) => c.id === body.compId);
					if (!comp) return jsonResponse(404, { ok: false, error: 'comp_not_found' });
					const cues: string[] = Array.isArray(comp.items)
						? comp.items.map((it: any) => String(it.id))
						: Array.isArray(comp.clipIds)
							? comp.clipIds.map(String)
							: [];
					targetIds = [...new Set(cues.filter((id) => byId.has(id)))];
				} else {
					targetIds = catalogItems.map((it) => String(it.id));
				}
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				// Filter out already-cached clips BEFORE slicing `limit` so large libraries
				// progress through clips 21+ instead of re-selecting the first 20 forever.
				const explicitTargets = Array.isArray(body.ids) || typeof body.compId === 'string';
				const candidates: Array<{ id: string; item: Record<string, any>; sha: string }> = [];
				const failed: Array<{ id: string; error: string }> = [];
				let skippedCachedCount = 0;
				let skippedUnavailableCount = 0;
				for (const id of targetIds) {
					const item = byId.get(id);
					if (!item || typeof item.path !== 'string' || !existsSync(item.path)) {
						if (explicitTargets) {
							failed.push({ id, error: 'source_file_missing' });
						} else {
							skippedUnavailableCount += 1;
						}
						continue;
					}
					let sha: string;
					try {
						sha =
							typeof item.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(item.sha256)
								? item.sha256
								: sha256LocalFile(item.path);
					} catch (err) {
						failed.push({ id, error: err instanceof Error ? err.message : 'sha256_failed' });
						continue;
					}
					if (!force && existsSync(intelligenceCachePath(artifactRoot, sha))) {
						const cached = await readCachedMediaIntelligence(artifactRoot, sha);
						if (!deepVisual || (cached?.visualAnalysisVersion ?? 0) >= 2) {
							skippedCachedCount += 1;
							continue;
						}
					}
					candidates.push({ id, item, sha });
				}

				const selected = candidates.slice(0, limit);
				const remainingUncachedCount = Math.max(0, candidates.length - selected.length);
				const analyzed: Array<Record<string, unknown>> = [];
				const enrichmentPatches: EnrichedMetadataPatch[] = [];

				const batchResults = await runBatchIsolated(
					selected,
					async ({ id, item, sha }) => {
						const record = await analyzeMediaIntelligence({
							filePath: item.path,
							sha256: sha,
							durationSeconds: Number(item.durationSeconds) || 30,
							artifactRoot,
							hasAudio: item.hasAudio !== false,
							deepVisual,
							metadataText: `${item.title ?? item.name ?? ''} ${item.description ?? ''} ${item.genre ?? ''} ${(item.tags ?? []).join(' ')}`,
							force
						});
						return { id, item, sha, record };
					},
					{ concurrency: 2 }
				);

				for (const result of batchResults) {
					if (result.ok) {
						const { id, item, sha, record } = result.value;
						analyzed.push({ id, title: item.title ?? item.name ?? id, ...record });
						enrichmentPatches.push({
							sha256: sha,
							contentDid: typeof item.contentDid === 'string' ? item.contentDid : null,
							localCatalogId: id,
							title: String(item.title ?? item.name ?? id),
							creatorName: String(item.creatorName ?? item.artist ?? 'Unknown creator'),
							intelligence: record
						});
					} else {
						failed.push({
							id: result.item.id,
							error: result.error.message || result.error.code
						});
					}
				}

				if (enrichmentPatches.length > 0) {
					await batchUpsertEnrichedMetadata(OUT, enrichmentPatches).catch(() => {});
				}

				return jsonResponse(200, {
					ok: true,
					analyzedCount: analyzed.length,
					skippedCachedCount,
					skippedUnavailableCount,
					remainingUncachedCount,
					failedCount: failed.length,
					analyzed,
					failed
				});
			}

			if (normalized === '/deep-analyze-catalog' && method === 'POST') {
				let body: Record<string, unknown> = {};
				try {
					const raw = await readBoundedText(request);
					body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const rawCatalog = await readRawCatalogItemsFast();
				const contextual = await getOrSyncContextualCatalog({
					outDir: OUT,
					artifactRoot,
					localCatalogItems: loadLocalEnrichedLazy,
					forceRefresh: body.syncSources === true
				});
				const localPathById = new Map<string, string>();
				for (const it of rawCatalog) {
					if (typeof it.id === 'string' && typeof it.path === 'string' && it.path) {
						localPathById.set(it.id, it.path);
					}
				}
				const scope =
					body.scope === 'on_disk' || body.scope === 'all' ? body.scope : 'showrunner_cloud';
				const sortOrder =
					body.sortOrder === 'chronological_asc' ||
					body.sortOrder === 'newest_first' ||
					body.sortOrder === 'shortest_first'
						? body.sortOrder
						: undefined;
				const sourceFilter =
					typeof body.sourceFilter === 'string' && body.sourceFilter.trim()
						? body.sourceFilter.trim()
						: undefined;
				const result = await runDeepCatalogAnalysisBatch({
					artifactRoot,
					outDir: OUT,
					contextualItems: contextual.items,
					localPathById,
					scope,
					sortOrder,
					sourceFilter,
					limit: Math.min(300, Math.max(1, Number(body.limit ?? 20) || 20)),
					concurrency: Math.min(4, Math.max(1, Number(body.concurrency ?? 2) || 2)),
					includeWhisper: body.includeWhisper !== false,
					includeContactSheet: body.includeContactSheet !== false,
					force: body.force === true,
					...(Array.isArray(body.itemKeys)
						? { itemKeys: body.itemKeys.filter((v): v is string => typeof v === 'string') }
						: {}),
					...(Array.isArray(body.excludeKeys)
						? { excludeKeys: body.excludeKeys.filter((v): v is string => typeof v === 'string') }
						: {})
				});
				if (result.succeededCount > 0) {
					await rehydrateDeepMetadataInPlace(OUT, artifactRoot).catch(() => {});
				}
				return jsonResponse(200, result);
			}

			if (normalized === '/semantic-search' && method === 'GET') {
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const store = getCatalogIntelligenceStore(catalogIntelligenceDbPath(artifactRoot));
				const filters: DeepCatalogSearchFilters = {
						query: url.searchParams.get('q') ?? undefined,
						kind:
							url.searchParams.get('kind') === 'clip' || url.searchParams.get('kind') === 'bumper'
								? (url.searchParams.get('kind') as 'clip' | 'bumper')
								: undefined,
						sourceType: url.searchParams.get('sourceType') ?? undefined,
						energyBand: url.searchParams.get('energyBand') ?? undefined,
						visualTone: url.searchParams.get('visualTone') ?? undefined,
						visualPacing: url.searchParams.get('visualPacing') ?? undefined,
						dominantPalette: url.searchParams.get('dominantPalette') ?? undefined,
						mood: url.searchParams.get('mood') ?? undefined,
						theme: url.searchParams.get('theme') ?? undefined,
						season: url.searchParams.get('season') ?? undefined,
						idealShowSlot: (url.searchParams.get('idealShowSlot') as IdealShowSlot | null) ?? undefined,
						explicitFlag: (url.searchParams.get('explicitFlag') as ExplicitFlag | null) ?? undefined,
						language: url.searchParams.get('language') ?? undefined,
						neverAired:
							url.searchParams.get('neverAired') === 'true'
								? true
								: url.searchParams.get('neverAired') === 'false'
									? false
									: undefined,
						onlyWithTranscript: url.searchParams.get('onlyWithTranscript') === 'true',
						onlyWithVisualV2: url.searchParams.get('onlyWithVisualV2') === 'true',
						onlyWithContactSheet: url.searchParams.get('onlyWithContactSheet') === 'true',
						onlyShowrunnerCloud: url.searchParams.get('onlyShowrunnerCloud') === 'true',
						bpmMin: url.searchParams.get('bpmMin') ? Number(url.searchParams.get('bpmMin')) : undefined,
						bpmMax: url.searchParams.get('bpmMax') ? Number(url.searchParams.get('bpmMax')) : undefined,
						durationMin: url.searchParams.get('durationMin')
							? Number(url.searchParams.get('durationMin'))
							: undefined,
						durationMax: url.searchParams.get('durationMax')
							? Number(url.searchParams.get('durationMax'))
							: undefined,
						limit: url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 30
					};
					const res = store.search(filters);
					const coverage = store.getCoverageSummary();
					return jsonResponse(200, { ok: true, ...res, coverage });
			}

			if (normalized === '/director-dossier' && method === 'GET') {
				const key = url.searchParams.get('key')?.trim() ?? '';
				if (!key) return jsonResponse(400, { ok: false, error: 'key_required' });
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const store = getCatalogIntelligenceStore(catalogIntelligenceDbPath(artifactRoot));
				const record = store.getByIdOrKey(key);
				if (!record) return jsonResponse(404, { ok: false, error: 'dossier_not_found' });
				return jsonResponse(200, { ok: true, record });
			}

			if (normalized === '/contact-sheet' && (method === 'GET' || method === 'HEAD')) {
				const key = url.searchParams.get('key')?.trim() ?? '';
				if (!key) return jsonResponse(400, { ok: false, error: 'key_required' });
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const keyframesRoot = resolve(catalogKeyframesDir(artifactRoot));
				let sheetPath: string | null = null;
				if (/^[a-f0-9]{64}$/u.test(key)) {
					sheetPath = join(keyframesRoot, `${key}.jpg`);
				} else {
					const store = new CatalogIntelligenceStore(catalogIntelligenceDbPath(artifactRoot));
					try {
						const record = store.getByIdOrKey(key);
						sheetPath = record?.contactSheetPath ?? null;
					} finally {
						store.close();
					}
				}
				if (!sheetPath) return jsonResponse(404, { ok: false, error: 'contact_sheet_not_found' });
				const resolvedSheet = resolve(sheetPath);
				const containment = checkContainment(resolvedSheet, [keyframesRoot]);
				if (!containment.allowed) {
					return jsonResponse(404, { ok: false, error: 'contact_sheet_not_found' });
				}
				let st: ReturnType<typeof statSync>;
				try {
					st = statSync(containment.canonical);
				} catch {
					return jsonResponse(404, { ok: false, error: 'contact_sheet_not_found' });
				}
				if (!st.isFile()) {
					return jsonResponse(404, { ok: false, error: 'contact_sheet_not_found' });
				}
				const bytes = method === 'HEAD' ? null : readFileSync(containment.canonical);
				return new Response(bytes, {
					status: 200,
					headers: {
						'Content-Type': 'image/jpeg',
						'Content-Length': String(st.size),
						'Cache-Control': 'private, max-age=86400'
					}
				});
			}

			if (normalized === '/knowledge-graph/sync' && method === 'POST') {
				let body: Record<string, unknown> = {};
				try {
					const raw = await readBoundedText(request);
					body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const signalRt = await getEmbeddedSignalRuntime().catch(() => null);
				const result = await syncUnifiedKnowledgeGraph({
					artifactRoot,
					signalDb: signalRt?.db ?? null,
					includeTextEmbeddings: body.includeTextEmbeddings !== false,
					includeVisualEmbeddings: body.includeVisualEmbeddings !== false,
					includeSonicVectors: body.includeSonicVectors !== false,
					recomputeSimilarityEdges: body.recomputeSimilarityEdges !== false,
					projectToSignalOntology: body.projectToSignalOntology !== false,
					upgradeSignalChunks: body.upgradeSignalChunks !== false,
					topKPerModality:
						typeof body.topKPerModality === 'number' ? body.topKPerModality : undefined,
					maxItems: typeof body.maxItems === 'number' ? body.maxItems : undefined
				});
				return jsonResponse(200, result);
			}

			if (normalized === '/knowledge-graph/search' && method === 'POST') {
				let body: Record<string, unknown> = {};
				try {
					const raw = await readBoundedText(request);
					body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const query = typeof body.query === 'string' ? body.query.trim() : '';
				if (!query) return jsonResponse(400, { ok: false, error: 'query_required' });
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const signalRt = await getEmbeddedSignalRuntime().catch(() => null);
				const result = await unifiedKnowledgeSearch({
					artifactRoot,
					signalDb: signalRt?.db ?? null,
					query,
					limit: typeof body.limit === 'number' ? body.limit : 12,
					includeVisualSearch: body.includeVisualSearch !== false,
					includeSignalSearch: body.includeSignalSearch !== false,
					rerank: body.rerank !== false,
					onlyShowrunnerCloud: body.onlyShowrunnerCloud === true,
					kind: body.kind === 'clip' || body.kind === 'bumper' ? body.kind : undefined,
					energyBand: typeof body.energyBand === 'string' ? body.energyBand : undefined,
					visualTone: typeof body.visualTone === 'string' ? body.visualTone : undefined,
					dominantPalette: typeof body.dominantPalette === 'string' ? body.dominantPalette : undefined,
					explicitFlag:
						body.explicitFlag === 'clean' ||
						body.explicitFlag === 'mild' ||
						body.explicitFlag === 'viewer_discretion'
							? body.explicitFlag
							: undefined,
					language: typeof body.language === 'string' ? body.language : undefined,
					idealShowSlot: typeof body.idealShowSlot === 'string' ? (body.idealShowSlot as IdealShowSlot) : undefined,
					bpmMin: typeof body.bpmMin === 'number' ? body.bpmMin : undefined,
					bpmMax: typeof body.bpmMax === 'number' ? body.bpmMax : undefined
				});
				return jsonResponse(200, result);
			}

			if (normalized === '/knowledge-graph/related' && method === 'GET') {
				const key = url.searchParams.get('key')?.trim() || undefined;
				const creatorName = url.searchParams.get('creatorName')?.trim() || undefined;
				if (!key && !creatorName) {
					return jsonResponse(400, { ok: false, error: 'key_or_creator_required' });
				}
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const signalRt = await getEmbeddedSignalRuntime().catch(() => null);
				const limit = url.searchParams.get('limit') ? Number(url.searchParams.get('limit')) : 8;
				const result = await findRelatedAcrossGraph({
					artifactRoot,
					signalDb: signalRt?.db ?? null,
					itemKeyOrDid: key,
					creatorName,
					limit
				});
				return jsonResponse(200, result);
			}

			if (normalized === '/knowledge-graph/signal-gaps' && method === 'POST') {
				let body: Record<string, unknown> = {};
				try {
					const raw = await readBoundedText(request);
					body = raw.trim() ? (JSON.parse(raw) as Record<string, unknown>) : {};
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const signalRt = await getEmbeddedSignalRuntime();
				const result = await discoverSignalResearchGaps({
					artifactRoot,
					signalDb: signalRt.db,
					onlyShowrunnerCloud: body.onlyShowrunnerCloud === true,
					minVideos: typeof body.minVideos === 'number' ? body.minVideos : 1,
					limit: typeof body.limit === 'number' ? body.limit : 25,
					queueTopN: typeof body.queueTopN === 'number' ? body.queueTopN : 0
				});
				return jsonResponse(200, result);
			}

			if (normalized === '/transition-suggestions' && method === 'GET') {
				await ensureInitialized();
				const compId = url.searchParams.get('compId') ?? '';
				if (!/^comp-\d{2,6}$/u.test(compId)) {
					return jsonResponse(400, { ok: false, error: 'invalid_comp_id' });
				}
				const [state, inputs] = await Promise.all([readJson(STATE_FILE), programmingInputs()]);
				const comp = (state?.comps ?? []).find((c: any) => c.id === compId);
				if (!comp) return jsonResponse(404, { ok: false, error: 'comp_not_found' });
				const artifactRoot = resolveArtifactRoot(process.env as Record<string, unknown>);
				const byId = new Map<string, any>((inputs.catalog?.items ?? []).map((item: any) => [String(item.id), item]));
				const rawCues = Array.isArray(comp.items)
					? comp.items
					: (comp.clipIds ?? []).map((id: string) => ({ id, kind: 'clip' as const }));
				let analyzedCount = 0;
				const enrichedCues = await Promise.all(
					rawCues.map(async (entry: any) => {
						const item = byId.get(entry.id) ?? {};
						const intel =
							typeof item.sha256 === 'string'
								? await readCachedMediaIntelligence(artifactRoot, item.sha256)
								: null;
						if (intel) analyzedCount += 1;
						const facets = extractContextualFacets(
							`${item.title ?? item.name ?? ''} ${item.description ?? ''} ${item.genre ?? ''} ${(item.tags ?? []).join(' ')}`
						);
						return {
							id: entry.id,
							title: item.title ?? item.name ?? entry.id,
							name: item.name,
							kind: (entry.kind === 'bumper' ? 'bumper' : 'clip') as 'clip' | 'bumper',
							role: entry.role,
							durationSeconds: item.durationSeconds,
							genre: item.genre,
							bpm: item.bpm ?? intel?.bpm ?? undefined,
							energyBand: intel?.energyBand,
							endingCadence: intel?.endingCadence,
							openingCadence: intel?.openingCadence,
							tailSilenceSeconds: intel?.tailSilenceSeconds,
							tailBlackSeconds: intel?.tailBlackSeconds,
							headSilenceSeconds: intel?.headSilenceSeconds,
							headBlackSeconds: intel?.headBlackSeconds,
							moods: intel?.moods ?? facets.moods,
							seasons: intel?.seasons ?? facets.seasons,
							transitionToNext: entry.transitionToNext ?? null
						};
					})
				);
				const report = suggestCompilationTransitions(enrichedCues);
				return jsonResponse(200, {
					ok: true,
					compId,
					revision: state.revision,
					defaultTransitionTemplate: comp.defaultTransitionTemplate ?? 'standard_broadcast',
					cueCount: enrichedCues.length,
					analyzedCueCount: analyzedCount,
					templates: BROADCAST_TRANSITION_TEMPLATES,
					...report
				});
			}

			if (normalized === '/manifest' && method === 'GET') {
				const manifest = await readJson(MANIFEST_FILE);
				if (!manifest) return jsonResponse(404, { ok: false, error: 'manifest_missing' });
				return jsonResponse(200, manifest);
			}

			if (normalized === '/state' && method === 'GET') {
				await ensureInitialized();
				const state = await readJson(STATE_FILE);
				return jsonResponse(200, { ...state, out: OUT });
			}

			if (normalized === '/compilations' && method === 'POST') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const result = await createCompilation(body);
				return jsonResponse(result.status, result.body);
			}

			if (normalized === '/compilations' && method === 'DELETE') {
				const compId = url.searchParams.get('compId') ?? '';
				const rev = Number(url.searchParams.get('revision'));
				const result = await deleteCompilation(compId, rev);
				return jsonResponse(result.status, result.body);
			}

			if (normalized === '/compilations/reorder' && method === 'POST') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const result = await reorderCompilations(body);
				return jsonResponse(result.status, result.body);
			}

			if (normalized === '/compilations/move-cue' && method === 'POST') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const result = await moveCueAcrossCompilations(body);
				return jsonResponse(result.status, result.body);
			}

			if (normalized === '/broadcast/channels' && method === 'GET') {
				const result = await fetchBroadcastChannels(options.fetchFn);
				const status = result.ok
					? 200
					: result.status === 401 || result.status === 403 || result.status === 404
						? result.status
						: 502;
				return jsonResponse(status, result);
			}

			if (normalized === '/broadcast/status' && method === 'GET') {
				const compId = url.searchParams.get('compId') ?? undefined;
				const poll = url.searchParams.get('poll') === '1' || url.searchParams.get('poll') === 'true';
				const manager = getShowrunnerWheelPublishManager();
				const records = await manager.getStatus(OUT, compId, {
					pollRemoteHls: poll,
					nonBlockingPoll: poll && manager.hasActiveUpload(OUT),
					fetchFn: options.fetchFn
				});
				return jsonResponse(200, { ok: true, records });
			}

			if (normalized === '/broadcast/publish' && method === 'POST') {
				let body: Record<string, any>;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const compId = typeof body?.compId === 'string' ? body.compId : '';
				const revision = Number(body?.revision);
				if (!/^comp-\d{2,6}$/u.test(compId) || !Number.isSafeInteger(revision)) {
					return jsonResponse(400, { ok: false, error: 'broadcast_publish_request_invalid' });
				}
				if (APPROVAL_PENDING) return jsonResponse(409, { ok: false, error: 'running_order_approval_pending' });
				const running = await activeRender(compId);
				if (running) return jsonResponse(409, { ok: false, error: 'render_already_running', ...running });
				await ensureInitialized();
				const [state, inputs, corrected] = await Promise.all([
					readJson(STATE_FILE),
					programmingInputs(),
					readCorrections()
				]);
				const comp = state.comps.find(({ id }: any) => id === compId);
				if (!comp) return jsonResponse(404, { ok: false, error: 'comp_not_in_state' });
				const current = currentPlan(comp, inputs);
				if (body.expectedDigest && body.expectedDigest !== current.plan?.digest) {
					return jsonResponse(409, { ok: false, error: 'delivery_plan_changed' });
				}
				if (state.revision !== revision && (!body.expectedDigest || body.expectedDigest !== current.plan?.digest)) {
					return jsonResponse(409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
				}
				const rendered = await readRenderedPlan(compId, false, current.plan);
				const master = await readMaster(compId, rendered);
				if (
					!current.plan ||
					current.plan.digest !== rendered.plan?.digest ||
					!master?.profileCurrent ||
					master.bound === false
				) {
					return jsonResponse(409, {
						ok: false,
						error: 'delivery_master_not_current',
						message: 'Render and master this compilation for broadcast first before uploading to Showrunner.'
					});
				}
				try {
					const pkg = await prepareDeliveryPackage({
						out: OUT,
						compId,
						revision: state.revision,
						correctionsRevision: corrected.revision,
						plan: current.plan,
						catalog: inputs.catalog,
						corrections: corrected.entries,
						master
					});
					const [latestState, latestCorrected] = await Promise.all([
						readJson(STATE_FILE),
						readCorrections()
					]);
					const latestComp = (latestState.comps ?? []).find(({ id }: any) => id === compId);
					const latestDigest = latestComp ? currentPlan(latestComp, inputs).plan?.digest : null;
					if (!latestComp || latestDigest !== current.plan.digest || latestCorrected.revision !== corrected.revision) {
						return jsonResponse(409, {
							ok: false,
							error: 'delivery_plan_changed',
							revision: latestState.revision
						});
					}
					const selection = buildRegisteredTrackList(current.plan, inputs.catalog, corrected.entries);
					const csvText = showrunnerPlaylistCsv(current.plan.title, selection.entries);
					const record = await getShowrunnerWheelPublishManager().startPublish({
						outDir: OUT,
						compId,
						title: current.plan.title,
						description: typeof body.description === 'string' ? body.description : undefined,
						planDigest: current.plan.digest,
						masterPath: pkg.masterPath,
						masterSha256: master.sha256,
						entries: selection.entries.map((e: any) => ({
							order: e.order,
							title: e.title,
							creatorName: e.creatorName,
							contentDid: e.contentDid,
							...(e.mediaDid ? { mediaDid: e.mediaDid } : {}),
							...(e.splitSheetId ? { splitSheetId: e.splitSheetId } : {}),
							...(e.splitAllocationVersionId ? { splitAllocationVersionId: e.splitAllocationVersionId } : {}),
							...(e.compiledContentHash ? { compiledContentHash: e.compiledContentHash } : {}),
							...(e.compiledMediaHash ? { compiledMediaHash: e.compiledMediaHash } : {}),
							...(e.sourceType ? { sourceType: e.sourceType } : {}),
							durationSeconds: e.durationSeconds,
							...(e.originAttribution ? { originAttribution: e.originAttribution } : {})
						})),
						originalCsv: csvText,
						channelId: typeof body.channelId === 'string' ? body.channelId : null,
						channelName: typeof body.channelName === 'string' ? body.channelName : null,
						publishToBroadcaster: body.publishToBroadcaster === true,
						fetchFn: options.fetchFn
					});
					// Start optional branded sync only after wheel admission succeeds.
					if (body?.syncBrandedLibrary === true) {
						void getShowrunnerBrandedUploadManager()
							.startUpload({
								runtime: { ...process.env },
								autoApprove: true,
								trigger: 'broadcast-delivery',
								compId
							})
							.catch(() => undefined);
					}
					return jsonResponse(202, { ok: true, record, package: pkg });
				} catch (err) {
					if (err instanceof DeliveryPackageError) {
						return jsonResponse(409, { ok: false, error: err.code, message: err.message });
					}
					const meta = err as { status?: number; code?: string; needsReconnect?: boolean } | null;
					const status =
						meta?.status === 401 || meta?.status === 403 || meta?.status === 409
							? meta.status
							: 500;
					return jsonResponse(status, {
						ok: false,
						error: meta?.code || 'broadcast_publish_start_failed',
						...(meta?.needsReconnect === true ? { needsReconnect: true } : {}),
						message: err instanceof Error ? err.message : String(err)
					});
				}
			}

			if (normalized === '/broadcast/attach-channel' && method === 'POST') {
				let body: Record<string, any>;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const compId = typeof body?.compId === 'string' ? body.compId : '';
				const channelId = typeof body?.channelId === 'string' ? body.channelId.trim() : '';
				if (!/^comp-\d{2,6}$/u.test(compId) || !channelId || body.channelId !== channelId ||
					body.confirmAttachment !== true || !Number.isSafeInteger(body.revision) ||
					typeof body.generation !== 'string' || !body.generation ||
					typeof body.broadcasterDid !== 'string' || !body.broadcasterDid) {
					return jsonResponse(400, { ok: false, error: 'attach_channel_request_invalid' });
				}
				let reserved = false;
				try {
					const record = await getShowrunnerWheelPublishManager().attachChannel({
						outDir: OUT,
						compId,
						channelId,
						broadcasterDid: body.broadcasterDid,
						generation: body.generation,
						inputsUnchanged: captureAttachmentInputs(compId),
						verifyCurrent: async receipt => {
							if (!reserved) {
								if (activity.attaching) return false;
								activity.attaching = true;
								reserved = true;
								await Promise.all([activity.stateWrite, activity.catalogWrite, activity.correctionWrite]);
							}
							if (APPROVAL_PENDING || await activeRender(compId)) return false;
							// A read begun before the reservation may still contain the previous catalog.
							await programmingInputsInFlight;
							const [state, inputs] = await Promise.all([readJson(STATE_FILE), programmingInputs()]);
							if (state?.revision !== body.revision || !Array.isArray(state.comps)) return false;
							const comp = state.comps.find(({ id }: any) => id === compId);
							if (!comp) return false;
							const { plan } = currentPlan(comp, inputs);
							if (!plan || plan.digest !== receipt.planDigest) return false;
							const rendered = await readRenderedPlan(compId, false, plan);
							const master = await readMaster(compId, rendered);
							return Boolean(master?.profileCurrent && master.bound === true &&
								rendered.plan?.digest === plan.digest && master.sha256 === receipt.masterSha256 &&
								!APPROVAL_PENDING && !await activeRender(compId) &&
								(await readJson(STATE_FILE))?.revision === body.revision);
						},
						fetchFn: options.fetchFn
					});
					return jsonResponse(200, { ok: true, record });
				} catch (err) {
					const meta = err as { status?: number; code?: string; needsReconnect?: boolean } | null;
					const status =
						meta?.status === 400 ||
						meta?.status === 401 ||
						meta?.status === 403 ||
						meta?.status === 404 ||
						meta?.status === 409
							? meta.status
							: 502;
					return jsonResponse(status, {
						ok: false,
						error: meta?.code || 'attach_channel_failed',
						...(meta?.needsReconnect === true ? { needsReconnect: true } : {}),
						message: err instanceof Error ? err.message : String(err)
					});
				} finally {
					if (reserved) activity.attaching = false;
				}
			}

			if (normalized === '/state' && method === 'PUT') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				if (!body || Array.isArray(body.comps) === Array.isArray(body.updates)) {
					return jsonResponse(400, { ok: false, error: 'invalid_state' });
				}
				const result = await saveState(body);
				return jsonResponse(result.status, result.body);
			}

			if (normalized === '/programming-audit' && method === 'GET') {
				await ensureInitialized();
				const [state, inputs] = await Promise.all([readJson(STATE_FILE), programmingInputs()]);
				return jsonResponse(200, {
					...(await auditStateProgramming(state, inputs)),
					advisoryOnly: true
				});
			}

			if (normalized === '/operator-actions' && method === 'GET') {
				return jsonResponse(200, {
					schema: 'aimvs-dj-sets-operator-actions/v1',
					actions: SHOW_COMPILER_OPERATOR_ACTIONS
				});
			}

			if (normalized === '/plan' && method === 'GET') {
				await ensureInitialized();
				return jsonResponse(200, await planStatus());
			}

			if (normalized === '/plan' && method === 'POST') {
				let comp: any;
				let expectedRevision: number | undefined;
				let expectedCompilation: any;
				await ensureInitialized();
				const [state, inputs, corrected] = await Promise.all([
					readJson(STATE_FILE),
					programmingInputs(),
					readCorrections()
				]);
				try {
					const body = JSON.parse(await readBoundedText(request));
					comp = normalizeComp(body, inputs.catalog, { preview: true });
					expectedRevision = body.expectedRevision;
					expectedCompilation = body.expectedCompilation;
					if (expectedRevision !== undefined && !Number.isSafeInteger(expectedRevision)) {
						throw new Error('preview_revision_invalid');
					}
				} catch (error) {
					return jsonResponse(400, { ok: false, error: error instanceof Error ? error.message : String(error) });
				}
				if (
					expectedRevision !== undefined &&
					expectedRevision !== state.revision &&
					(!expectedCompilation ||
						JSON.stringify(expectedCompilation) !== JSON.stringify(state.comps.find(({ id }: any) => id === comp.id)))
				) {
					return jsonResponse(409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
				}
				const preview = currentPlan(comp, inputs);
				const replacing = state.comps.some(({ id }: any) => id === comp.id);
				const comps = replacing
					? state.comps.map((saved: any) => (saved.id === comp.id ? comp : saved))
					: [...state.comps, comp];
				const audit = await auditStateProgramming({ ...state, comps }, inputs, new Map([[comp.id, preview]]));
				const issues = findingsFor(audit, [comp.id]);
				return jsonResponse(200, {
					...preview,
					revision: state.revision,
					technicalIssues: sourceProblems(preview.plan, inputs.catalog, { allowCloudBacked: true }),
					programming: { ok: !preview.refusal && !issues.some(isProgrammingBlocker), issues },
					deliveryReadiness: assessDeliveryPackage(preview.plan, inputs.catalog, corrected.entries)
				});
			}

			if (normalized === '/corrections' && method === 'GET') {
				return jsonResponse(200, await readCorrections());
			}

			if (normalized === '/corrections' && method === 'PUT') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				if (
					!body ||
					typeof body !== 'object' ||
					!body.entries ||
					typeof body.entries !== 'object' ||
					Array.isArray(body.entries)
				) {
					return jsonResponse(400, { ok: false, error: 'invalid_corrections' });
				}
				const result = await saveCorrections(body);
				return jsonResponse(result.status, result.body);
			}

			if (normalized === '/quick-tag' && method === 'POST') {
				let body: { itemId?: unknown; tags?: unknown };
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				const itemId = typeof body?.itemId === 'string' ? body.itemId.trim() : '';
				if (!itemId || !Array.isArray(body?.tags)) {
					return jsonResponse(400, { ok: false, error: 'invalid_quick_tag_payload' });
				}
				const knownSet = new Set<string>(BRANDING_CONTENT_TAGS);
				const normalizedTags = normalizeBrandingContentTags(body.tags);
				const quickTagOutcome = await mutateCatalog<
					| { error: 'catalog_not_found' | 'catalog_item_not_found' }
					| { error: null; item: Record<string, any>; nextTags: string[] }
				>(async (catalog) => {
					if (!existsSync(CATALOG_FILE)) {
						return {
							write: false,
							result: { error: 'catalog_not_found' as const }
						};
					}
					const item = catalog.items.find((entry) => entry?.id === itemId);
					if (!item) {
						return {
							write: false,
							result: { error: 'catalog_item_not_found' as const }
						};
					}
					const existingNonContent = (Array.isArray(item.tags) ? item.tags : []).filter(
						(t: string) => !knownSet.has(String(t).trim().toLowerCase())
					);
					const nextTags = [...new Set([...existingNonContent, ...normalizedTags])];
					item.tags = nextTags;
					return {
						catalog,
						result: {
							error: null,
							item: structuredClone(item),
							nextTags
						}
					};
				});
				if (quickTagOutcome.error) {
					return jsonResponse(404, { ok: false, error: quickTagOutcome.error });
				}
				const { item, nextTags } = quickTagOutcome;

				// Keep contextual-catalog-v1.json in sync
				const ctxPath = join(OUT, 'contextual-catalog-v1.json');
				if (existsSync(ctxPath)) {
					try {
						const ctxRaw = readCachedContextualCatalog(OUT);
						if (Array.isArray(ctxRaw?.items)) {
							let ctxChanged = false;
							for (const ctxItem of ctxRaw.items) {
								if (
									ctxItem.localCatalogId === itemId ||
									(item.contentDid &&
										(ctxItem.contentDid === item.contentDid ||
											areWebvhDidsEquivalent(ctxItem.contentDid, item.contentDid)))
								) {
									const nonContent = (Array.isArray(ctxItem.tags) ? ctxItem.tags : []).filter(
										(t) => !knownSet.has(String(t).trim().toLowerCase())
									);
									ctxItem.tags = [...new Set([...nonContent, ...normalizedTags])];
									if (normalizedTags.includes('short_film') || normalizedTags.includes('episodic_short')) {
										ctxItem.format = 'short_film';
									}
									ctxChanged = true;
								}
							}
							if (ctxChanged) {
								await writeJsonAtomic(ctxPath, ctxRaw, 0o600);
							}
						}
					} catch {
						// Best-effort contextual sync
					}
				}

				// Keep branding-reviews.db in sync when a matching review record exists
				try {
					const dbPath = resolveBrandingDatabasePath();
					if (existsSync(dbPath)) {
						const store = openBrandingReviewStore(dbPath);
						try {
							const lookupShas = [item.originalSha256, item.sha256].filter(
								(v): v is string => typeof v === 'string' && v.trim().length > 0
							);
							for (const sha of lookupShas) {
								const existing = store.get(sha);
								if (existing) {
									const nextTemplate =
										normalizedTags.includes('short_film') || normalizedTags.includes('episodic_short')
											? 'short-episodic'
											: normalizedTags.includes('bumper')
												? 'bumper'
												: existing.template;
									store.upsert({
										...existing,
										template: nextTemplate,
										contentTags: normalizedTags
									});
									break;
								}
							}
						} finally {
							store.close();
						}
					}
				} catch {
					// Best-effort DB sync
				}

				return jsonResponse(200, { ok: true, itemId, tags: nextTags, contentTags: normalizedTags });
			}

			if (normalized === '/showrunner-playlist' && method === 'GET') {
				const compId = url.searchParams.get('compId');
				const revision = url.searchParams.get('revision');
				const digest = url.searchParams.get('digest');
				const format = url.searchParams.get('format') ?? 'json';
				if (
					!/^comp-\d{2,6}$/u.test(compId ?? '') ||
					!/^\d+$/u.test(revision ?? '') ||
					!/^[a-f0-9]{64}$/u.test(digest ?? '') ||
					!['json', 'csv'].includes(format)
				) {
					return jsonResponse(400, { ok: false, error: 'showrunner_playlist_request_invalid' });
				}
				await ensureInitialized();
				const [state, inputs, corrected] = await Promise.all([
					readJson(STATE_FILE),
					programmingInputs(),
					readCorrections()
				]);
				if (Number(revision) !== state.revision) {
					return jsonResponse(409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
				}
				const comp = state.comps.find(({ id }: any) => id === compId);
				if (!comp) return jsonResponse(404, { ok: false, error: 'comp_not_in_state' });
				const { plan, refusal } = currentPlan(comp, inputs);
				if (!plan) return jsonResponse(422, { ok: false, error: refusal!.code, message: refusal!.message });
				if (plan.digest !== digest) return jsonResponse(409, { ok: false, error: 'delivery_plan_changed' });
				try {
					const selection = buildRegisteredTrackList(plan, inputs.catalog, corrected.entries);
					if (format === 'json') {
						let wheel = null;
						if (url.searchParams.get('handoff') === '1') {
							const production = await readRenderedPlan(compId!, false, plan);
							const exactProduction =
								production.plan?.digest === digest ? await readMaster(compId!, production) : null;
							const master =
								exactProduction?.profileCurrent && exactProduction.bound ? exactProduction : null;
							if (!master) {
								return jsonResponse(409, {
									ok: false,
									error: 'delivery_master_not_current',
									message:
										'Render and master the current saved order for broadcast before preparing its handoff (review renders cannot be published).'
								});
							}
							wheel = {
								path: master.path,
								sha256: master.sha256,
								bytes: master.bytes,
								integratedLufs: master.integratedLufs,
								truePeakDbtp: master.truePeakDbtp
							};
						}
						return jsonResponse(200, {
							ok: true,
							schema: 'aimvs-showrunner-track-list/v1',
							compId,
							revision: state.revision,
							title: plan.title,
							correctionsRevision: corrected.revision,
							planDigest: plan.digest,
							fps: plan.fps,
							...selection,
							...(wheel ? { wheel } : {})
						});
					}
					return new Response(showrunnerPlaylistCsv(plan.title, selection.entries), {
						status: 200,
						headers: {
							'content-type': 'text/csv; charset=utf-8',
							'content-disposition': `attachment; filename="${compId}-showrunner-playlist.csv"`,
							'cache-control': 'no-store'
						}
					});
				} catch (error) {
					if (!(error instanceof DeliveryPackageError)) throw error;
					return jsonResponse(409, { ok: false, error: error.code, message: error.message });
				}
			}

			if (normalized === '/delivery-package' && method === 'POST') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				if (!/^comp-\d{2,6}$/u.test(body?.compId) || !Number.isSafeInteger(body?.revision)) {
					return jsonResponse(400, { ok: false, error: 'delivery_package_request_invalid' });
				}
				const { compId, revision, expectedDigest } = body;
				if (expectedDigest !== undefined && !/^[a-f0-9]{64}$/u.test(expectedDigest)) {
					return jsonResponse(400, { ok: false, error: 'delivery_plan_digest_invalid' });
				}
				if (APPROVAL_PENDING) return jsonResponse(409, { ok: false, error: 'running_order_approval_pending' });
				const running = await activeRender(compId);
				if (running) return jsonResponse(409, { ok: false, error: 'render_already_running', ...running });
				await ensureInitialized();
				const [state, inputs, corrected] = await Promise.all([
					readJson(STATE_FILE),
					programmingInputs(),
					readCorrections()
				]);
				if (state.revision !== revision) {
					return jsonResponse(409, { ok: false, error: 'state_revision_mismatch', revision: state.revision });
				}
				const comp = state.comps.find(({ id }: any) => id === compId);
				if (!comp) return jsonResponse(404, { ok: false, error: 'comp_not_in_state' });
				const current = currentPlan(comp, inputs);
				if (expectedDigest !== undefined && expectedDigest !== current.plan?.digest) {
					return jsonResponse(409, { ok: false, error: 'delivery_plan_changed' });
				}
				const rendered = await readRenderedPlan(compId, false, current.plan);
				const master = await readMaster(compId, rendered);
				if (!current.plan || current.plan.digest !== rendered.plan?.digest || !master?.profileCurrent) {
					return jsonResponse(409, {
						ok: false,
						error: 'delivery_master_not_current',
						message: 'Render and master the saved running order for broadcast first.'
					});
				}
				try {
					const result = await prepareDeliveryPackage({
						out: OUT,
						compId,
						revision,
						correctionsRevision: corrected.revision,
						plan: current.plan,
						catalog: inputs.catalog,
						corrections: corrected.entries,
						master
					});
					const [latestState, latestCorrections, latestInputs] = await Promise.all([
						readJson(STATE_FILE),
						readCorrections(),
						programmingInputs()
					]);
					if (
						latestState.revision !== revision ||
						latestCorrections.revision !== corrected.revision ||
						latestInputs !== inputs
					) {
						return jsonResponse(409, {
							ok: false,
							error: 'delivery_revision_changed',
							revision: latestState.revision
						});
					}
					const rewriteUrl = (relUrl: string) =>
						relUrl.startsWith('/') ? BASE_FILES_PREFIX + relUrl.replace(/^\/+/u, '') : relUrl;
					// When sending a show to broadcast, automatically ensure all approved
					// branded & labeled videos are uploaded and registered in the connected
					// Showrunner's Branded & Labeled Library (idempotent; skips already-synced clips).
					let brandedLibraryUpload:
						| { started: true; jobId: string; total: number }
						| { started: false; reason: string }
						| undefined;
					if (body?.syncBrandedLibrary === true) {
						try {
							const uploadJob = await getShowrunnerBrandedUploadManager().startUpload({
								runtime: { ...process.env },
								autoApprove: true,
								trigger: 'broadcast-delivery',
								compId
							});
							brandedLibraryUpload = {
								started: true,
								jobId: uploadJob.id,
								total: uploadJob.counts.total
							};
						} catch (uploadErr) {
							brandedLibraryUpload = {
								started: false,
								reason: uploadErr instanceof Error ? uploadErr.message : String(uploadErr)
							};
						}
					}
					return jsonResponse(200, {
						ok: true,
						revision,
						planDigest: current.plan.digest,
						...result,
						...(brandedLibraryUpload ? { brandedLibraryUpload } : {}),
						...(typeof result.playlistUrl === 'string' ? { playlistUrl: rewriteUrl(result.playlistUrl) } : {}),
						...(typeof result.cuesUrl === 'string' ? { cuesUrl: rewriteUrl(result.cuesUrl) } : {})
					});
				} catch (error) {
					if (!(error instanceof DeliveryPackageError)) throw error;
					return jsonResponse(409, { ok: false, error: error.code, message: error.message });
				}
			}

			if (normalized === '/render' && method === 'POST') {
				let body;
				try {
					body = JSON.parse(await readBoundedText(request));
				} catch {
					return jsonResponse(400, { ok: false, error: 'invalid_json' });
				}
				if (body?.dryRun !== true) activity.assertEditable();
				const requested: unknown[] = Array.isArray(body?.comps) ? body.comps : body?.compId ? [body.compId] : [];
				const comps: string[] = [...new Set(requested.map((value) => String(value)))];
				if (!comps.length) return jsonResponse(400, { ok: false, error: 'render_comps_required' });
				const invalid = comps.filter((compId) => !compDraftPath(compId));
				if (invalid.length) return jsonResponse(400, { ok: false, error: 'invalid_comp', comps: invalid });
				await ensureInitialized();
				const [state, inputs] = await Promise.all([readJson(STATE_FILE), programmingInputs()]);
				if (body.dryRun !== true && !Number.isSafeInteger(body.revision)) {
					return jsonResponse(400, { ok: false, error: 'render_revision_required' });
				}
				if (body.revision !== undefined && body.revision !== state.revision) {
					return jsonResponse(409, { ok: false, error: 'state_revision_mismatch' });
				}
				const known = new Map<string, any>(state.comps.map((comp: any) => [comp.id, comp]));
				const unknown = comps.filter((compId) => !known.has(compId));
				if (unknown.length) return jsonResponse(400, { ok: false, error: 'comp_not_in_state', comps: unknown });
				const plans = new Map<string, any>(comps.map((id) => [id, currentPlan(known.get(id), inputs)]));
				const refused = [...plans]
					.filter(([, info]) => !info.plan)
					.map(([compId, info]) => ({ compId, ...info.refusal }));
				if (refused.length) return jsonResponse(422, { ok: false, error: 'render_plan_refused', refused });
				const expected = body.expectedDigests;
				if (body.dryRun !== true || expected !== undefined) {
					if (!expected || comps.some((id) => !/^[a-f0-9]{64}$/u.test(expected[id]))) {
						return jsonResponse(400, { ok: false, error: 'render_plan_digest_required' });
					}
					const changed = comps.filter((id) => expected[id] !== plans.get(id)!.plan.digest);
					if (changed.length) return jsonResponse(409, { ok: false, error: 'render_plan_changed', comps: changed });
				}
				const review = body.purpose === 'review';
				if (body.purpose !== undefined && !['review', 'broadcast'].includes(body.purpose)) {
					return jsonResponse(400, { ok: false, error: 'render_purpose_invalid' });
				}
				// Editorial/programming insights are advisory-only and never block an approved render.
				// Only physical catalog absence (`source_missing`) stops FFmpeg from starting.
				const physicalIssues = blockersFor(await auditStateProgramming(state, inputs, plans), comps);
				if (!review && physicalIssues.length) {
					return jsonResponse(422, {
						ok: false,
						error: 'render_source_missing',
						message: 'One or more referenced files are absent from the catalog.',
						issues: physicalIssues
					});
				}
				const audio = body?.audio === true;
				const video = !review && body?.video === true;
				const target = !review && body?.target === 'publication' ? 'publication' : 'broadcast';
				const jobs = await Promise.all(
					comps.map(async (compId) => {
						const plan = plans.get(compId)!.plan;
						const previous = await readRenderedPlan(compId, review, plan);
						const digestMatches = previous.plan?.digest === plan.digest;
						const master =
							digestMatches && (audio || video) ? await readMaster(compId, previous, target, review) : null;
						const reuseMaster = Boolean(
							master?.bound && master.profileCurrent && (!video || master.videoMode === 'reencode')
						);
						// Only reuse a prior render when mastering is either unnecessary, already reusable,
						// or programme-audio.wav is still present on disk (since post-master cleanup removes it).
						const needsMasterStep = (audio || video) && !reuseMaster;
						const hasProgrammeAudio = realFile(
							join(OUT, ...(review ? ['review-renders', compId] : [compId]), 'programme-audio.wav')
						);
						const reuseRender = digestMatches && (!needsMasterStep || hasProgrammeAudio);
						return {
							compId,
							audioMix: carryAudioMix(previous, plan),
							steps: renderSteps(compId, {
								audio,
								video,
								target,
								digest: plan.digest,
								revision: state.revision,
								review,
								reuseRender,
								reuseMaster
							}).map((step) => ({
								compId,
								kind: step.kind,
								command: step.command,
								args: step.args,
								display: step.display
							}))
						};
					})
				);
				if (body?.dryRun === true) {
					const dryIssues = comps.flatMap((compId) =>
						sourceProblems(plans.get(compId)!.plan, inputs.catalog, {
							allowCloudBacked: true
						}).map((issue) => ({ ...issue, compId }))
					);
					if (dryIssues.length) {
						return jsonResponse(422, {
							ok: false,
							error: 'render_source_preflight_failed',
							message: dryIssues[0].message,
							issues: dryIssues
						});
					}
					const { entries } = await readCorrections();
					const deliveryReadiness = Object.fromEntries(
						comps.map((id) => [id, assessDeliveryPackage(plans.get(id)!.plan, inputs.catalog, entries)])
					);
					return jsonResponse(200, { ok: true, dryRun: true, revision: state.revision, deliveryReadiness, jobs });
				}
				if (APPROVAL_PENDING && !review) {
					return jsonResponse(409, { ok: false, error: 'running_order_approval_pending' });
				}
				const autoPublish = !review && body?.autoPublish === true && target === 'broadcast';
				const autoChannelId = typeof body?.channelId === 'string' ? body.channelId : null;
				const autoChannelName = typeof body?.channelName === 'string' ? body.channelName : null;
				if (jobs.every((entry) => entry.steps.length === 0)) {
					if (autoPublish) {
						void (async () => {
							for (const compId of comps) {
								try {
									await autoPublishMasteredComp(compId, {
										channelId: autoChannelId,
										channelName: autoChannelName
									});
								} catch (err) {
									const msg = err instanceof Error ? err.message : String(err);
									console.error('[show-compiler] autoPublish failed:', compId, err);
									const compMeta = state.comps.find((c: { id?: string; title?: string; name?: string }) => c.id === compId);
									await getShowrunnerWheelPublishManager()
										.recordExternalFailure(OUT, compId, msg, {
											planDigest: plans.get(compId)?.plan.digest,
											title: compMeta?.title || compMeta?.name,
											channelId: autoChannelId,
											channelName: autoChannelName
										})
										.catch(() => {});
								}
							}
						})();
						return jsonResponse(202, {
							ok: true,
							started: true,
							current: true,
							autoPublish: true,
							comps
						});
					}
					return jsonResponse(200, { ok: true, started: false, current: true, comps });
				}
				const selectedWork = jobs.filter(({ steps }) => steps.length > 0).map(({ compId }) => compId);
				await Promise.all(selectedWork.map(activeRender));
				activity.assertEditable();
				const busy = selectedWork.filter((compId) => activeRenders.has(compId));
				if (busy.length) {
					return jsonResponse(409, {
						ok: false,
						error: 'render_already_running',
						comps: busy,
						jobs: busy.map((compId) => ({ compId, log: activeRenders.get(compId)?.log ?? null }))
					});
				}
				// Reserve activeRenders BEFORE awaiting multi-GB cloud hydration to prevent
				// overlapping POST /render requests from spawning duplicate ffmpeg workers.
				const reservation: { log: string | null; local: boolean } = { log: null, local: true };
				for (const compId of selectedWork) activeRenders.set(compId, reservation);
				const release = () => {
					for (const compId of selectedWork) {
						if (activeRenders.get(compId) === reservation) activeRenders.delete(compId);
					}
					if (activeRenders.size === 0) {
						notifyRenderSettled(OUT, selectedWork);
					}
				};
				try {
					const compsNeedingRender = jobs
						.filter(({ steps }) => steps.some((s) => s.kind === 'render'))
						.map(({ compId }) => compId);
					let activeCatalog = inputs.catalog;
					if (compsNeedingRender.length > 0) {
						const hydratedCount = await hydrateMissingCloudSources(compsNeedingRender, plans, activeCatalog);
						if (hydratedCount > 0) {
							const freshInputs = await programmingInputs();
							activeCatalog = freshInputs.catalog;
							const digestChanged: string[] = [];
							const refreshedDigests: Record<string, string> = {};
							for (const compId of compsNeedingRender) {
								const refreshed = currentPlan(known.get(compId), freshInputs);
								if (refreshed.plan && refreshed.plan.digest !== plans.get(compId)!.plan.digest) {
									digestChanged.push(compId);
									refreshedDigests[compId] = refreshed.plan.digest;
								}
							}
							if (digestChanged.length > 0) {
								release();
								return jsonResponse(409, {
									ok: false,
									error: 'render_plan_changed',
									message:
										'Hydrated cloud media updated the cached file digest. Run preflight again to start the render with the updated digest.',
									comps: digestChanged,
									refreshedDigests
								});
							}
						}
					}
					const technicalIssues = compsNeedingRender.flatMap((compId) =>
						sourceProblems(plans.get(compId)!.plan, activeCatalog, {
							allowCloudBacked: false
						}).map((issue) => ({ ...issue, compId }))
					);
					if (technicalIssues.length) {
						release();
						return jsonResponse(422, {
							ok: false,
							error: 'render_source_preflight_failed',
							message: technicalIssues[0].message,
							issues: technicalIssues
						});
					}
					const at = new Date().toISOString();
					const stamp = at.replaceAll(/[:.]/gu, '-');
					const jobDir = join(OUT, 'render-jobs');
					await mkdir(jobDir, { recursive: true });
					const logFile = join(jobDir, `${stamp}-${randomUUID()}.log`);
					reservation.log = logFile.slice(OUT.length + 1);
					for (const entry of jobs) {
						const renderStep = entry.steps.find((step) => step.kind === 'render');
						if (renderStep && Object.keys(entry.audioMix.gainByStartFrame).length) {
							const mixPath = `${logFile}.${entry.compId}.mix.json`;
							await writeFile(mixPath, `${JSON.stringify(entry.audioMix)}\n`);
							renderStep.args.push('--audio-mix', mixPath);
						}
					}
					const job = {
						schema: RENDER_JOB_SCHEMA,
						at,
						purpose: review ? 'review' : 'broadcast',
						review,
						comps,
						activeComps: selectedWork,
						audio,
						video,
						target,
						autoPublish,
						channelId: autoChannelId,
						channelName: autoChannelName,
						logFile,
						cwd: RUNTIME_ROOT ?? REPO,
						steps: jobs.flatMap((entry) => entry.steps)
					};
					await writeFile(`${logFile}.json`, `${JSON.stringify(job, null, 2)}\n`);
					runDetached(job, release, (exitCode) => {
						if (exitCode !== 0 || !autoPublish) return;
						void (async () => {
							for (const compId of comps) {
								try {
									await autoPublishMasteredComp(compId, {
										channelId: autoChannelId,
										channelName: autoChannelName
									});
								} catch (err) {
									const msg = err instanceof Error ? err.message : String(err);
									console.error('[show-compiler] autoPublish after render failed:', compId, err);
									const compMeta = state.comps.find((c: { id?: string; title?: string; name?: string }) => c.id === compId);
									await getShowrunnerWheelPublishManager()
										.recordExternalFailure(OUT, compId, msg, {
											planDigest: plans.get(compId)?.plan.digest,
											title: compMeta?.title || compMeta?.name,
											channelId: autoChannelId,
											channelName: autoChannelName
										})
										.catch(() => {});
								}
							}
						})();
					});
					// Do not launch competing cleanup while a render is reserved or running.
					return jsonResponse(202, {
						ok: true,
						started: true,
						comps,
						audio,
						video,
						target,
						autoPublish,
						log: logFile.slice(OUT.length + 1)
					});
				} catch (error) {
					release();
					throw error;
				}
			}

			if (normalized === '/render-queue' && ['GET', 'DELETE'].includes(method)) {
				const pending = new Set(
					[...activeRenders.values()]
						.filter((job) => job.local && job.log)
						.map(({ log }) => log as string)
				);
				if (method === 'GET') return jsonResponse(200, { ok: true, jobs: await listRenderJobs(OUT, pending) });
				const path = url.searchParams.get('log') ?? '';
				if (!/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u.test(path)) {
					return jsonResponse(400, { ok: false, error: 'invalid_render_job' });
				}
				const logFile = join(OUT, path);
				if (!realFile(`${logFile}.json`)) return jsonResponse(404, { ok: false, error: 'render_job_missing' });
				if ((await inspectRenderJob(logFile, { pending: pending.has(path) })).status === 'running') {
					return jsonResponse(409, {
						ok: false,
						error: 'render_job_running',
						message: 'Wait for the running render to finish before removing it from the queue.'
					});
				}
				await archiveRenderJob(logFile);
				return jsonResponse(200, { ok: true, log: path });
			}

			if (normalized === '/render-job' && method === 'GET') {
				const path = url.searchParams.get('log') ?? '';
				if (!/^render-jobs\/[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u.test(path)) {
					return jsonResponse(400, { ok: false, error: 'invalid_render_job' });
				}
				const logFile = join(OUT, path);
				if (!realFile(`${logFile}.json`)) return jsonResponse(404, { ok: false, error: 'render_job_missing' });
				const pending = [...activeRenders.values()].some((job) => job.local && job.log === path);
				return jsonResponse(200, { ok: true, ...(await inspectRenderJob(logFile, { pending })) });
			}

			if (normalized === '/repair-media' && method === 'POST') {
				let body: { path?: unknown; contentDid?: unknown; force?: unknown } = {};
				const rawBody = (await readBoundedText(request).catch(() => '')).trim();
				if (rawBody) {
					try {
						body = JSON.parse(rawBody) as { path?: unknown; contentDid?: unknown; force?: unknown };
					} catch {
						return jsonResponse(400, { ok: false, error: 'invalid_json' });
					}
				}
				const requestedPath = typeof body?.path === 'string' ? body.path.trim() : '';
				let contentDid = typeof body?.contentDid === 'string' ? body.contentDid.trim() : '';
				if (!contentDid && requestedPath) {
					contentDid = catalogPaths().metaByPath.get(resolve(requestedPath))?.contentDid ?? '';
				}
				cloudStreamTargetCache.clear();
				catalogCache.signature = '';
				jsonCache.delete(CATALOG_FILE);
				const result = await repairCanonicalDids({
					outDir: OUT,
					fetchFn: options.fetchFn ?? fetch,
					force: body?.force === true,
					...(contentDid ? { targetContentDids: [contentDid] } : {})
				});
				catalogCache.signature = '';
				jsonCache.delete(CATALOG_FILE);
				return jsonResponse(200, {
					...result,
					repaired: result.catalogUpgraded + result.libraryIndexUpgraded > 0
				});
			}

			if (normalized === '/media' && (method === 'GET' || method === 'HEAD')) {
				const comp = url.searchParams.get('comp');
				if (comp) {
					const profile = url.searchParams.get('profile');
					const review = profile === 'review';
					const draft = compDraftPath(comp, review);
					if (!draft) return new Response('invalid comp', { status: 400 });
					if (review) {
						const rendered = await readRenderedPlan(comp, true);
						if (!rendered.plan) return new Response('verified review render not available', { status: 404 });
						const master = await readMaster(comp, rendered, 'broadcast', true);
						return serveFileResponse(request, master?.profileCurrent ? master.path : draft);
					}
					if (profile === 'broadcast') {
						const master = await readMaster(comp, await readRenderedPlan(comp));
						if (!master) return new Response('verified broadcast master not available', { status: 404 });
						return serveFileResponse(request, master.path);
					}
					if (!realFile(draft)) return new Response('draft not rendered', { status: 404 });
					return serveFileResponse(request, draft);
				}
				const requested = url.searchParams.get('path');
				if (!requested) return new Response('path or comp is required', { status: 400 });
				const mediaState = resolveCatalogMediaState(requested, runtime);
				if (mediaState === 'forbidden') return new Response('path is not in the catalog', { status: 403 });
				if (mediaState === 'offline' || !realFile(requested)) {
					const cloudMeta = catalogPaths(runtime).metaByPath.get(resolve(requested));
					if (cloudMeta?.contentDid || cloudMeta?.mediaDid) {
						return proxyCloudMediaResponse(request, cloudMeta);
					}
					return new Response('source media offline', { status: 404 });
				}
				return serveFileResponse(request, requested);
			}

			if (normalized.startsWith('/files/')) {
				if (!['GET', 'HEAD'].includes(method)) return new Response('method not allowed', { status: 405 });
				const rel = normalized.slice('/files/'.length);
				if (rel === 'showrunner-cache' || rel.startsWith('showrunner-cache/')) {
					return new Response('forbidden', { status: 403 });
				}
				const file = resolve(join(OUT, normalize(rel)));
				if (file !== OUT && !file.startsWith(OUT + sep)) return new Response('forbidden', { status: 403 });
				let actual: string;
				try {
					actual = realpathSync(file);
				} catch {
					return new Response('not found', { status: 404 });
				}
				const root = realpathSync(OUT);
				const relFromRoot = relative(root, actual);
				const relFromRootLower = relFromRoot.toLowerCase();
				if (
					!relFromRoot ||
					relFromRoot === '..' ||
					relFromRoot.startsWith(`..${sep}`) ||
					isAbsolute(relFromRoot) ||
					relFromRootLower === 'showrunner-cache' ||
					relFromRootLower.startsWith(`showrunner-cache${sep}`) ||
					hasForbiddenShape(actual)
				) {
					return new Response('forbidden', { status: 403 });
				}
				return serveFileResponse(request, actual);
			}

			return jsonResponse(404, { ok: false, error: 'show_compiler_route_not_found' });
		} catch (error) {
			if (error instanceof AttachmentInProgress) {
				return jsonResponse(409, {
					ok: false, error: 'channel_attachment_in_progress',
					message: 'Channel confirmation is in progress. Wait for the result before editing or rendering.'
				});
			}
			if (error instanceof ShowrunnerLibraryError) {
				return jsonResponse(error.status, { ok: false, error: error.code, message: error.message });
			}
			return jsonResponse(500, {
				ok: false,
				error: error instanceof Error ? error.message : 'server_error',
				out: OUT
			});
		}
	}

	return {
		out: OUT,
		handle,
		invalidateCaches: () => {
			jsonCache.clear();
			catalogCache.signature = '';
		},
		canSweep: () => recoveredRenders && !activity.attaching && activeRenders.size === 0,
		getActiveRenders: () =>
			[...activeRenders.entries()].map(([compId, info]) => ({
				compId,
				log: info.log ?? null
			}))
	};
}

const engines = new Map<string, ShowCompilerEngine>();

export function invalidateShowCompilerCaches(outDir?: string): void {
	const targetRoot = outDir ? resolve(outDir) : null;
	for (const engine of engines.values()) {
		if (targetRoot && engine.out !== targetRoot) continue;
		engine.invalidateCaches();
	}
}

export function getActiveShowCompilerRenders(
	out?: string
): Array<{ out: string; compId: string; log: string | null }> {
	const targetRoot = out ? resolve(out) : null;
	const active: Array<{ out: string; compId: string; log: string | null }> = [];
	for (const engine of engines.values()) {
		if (targetRoot && engine.out !== targetRoot) continue;
		for (const item of engine.getActiveRenders()) {
			active.push({ out: engine.out, ...item });
		}
	}
	return active;
}

/** Do not trigger recovery or start watchers to answer a cleanup check. */
export function canSweepCompilerOutput(out: string): boolean {
	const root = resolve(out);
	const matching = [...engines.values()].filter((engine) => engine.out === root);
	if (matching.length === 0) return !existsSync(join(root, 'render-jobs'));
	return matching.every((engine) => engine.canSweep());
}

export function getOrCreateShowCompilerEngine(options: ShowCompilerEngineOptions): ShowCompilerEngine {
	const key = JSON.stringify([
		resolve(options.out),
		Boolean(options.reviewOnly),
		Boolean(options.approvalPending)
	]);
	let engine = engines.get(key);
	if (!engine) {
		engine = createShowCompilerEngine(options);
		engines.set(key, engine);
	}
	return engine;
}
