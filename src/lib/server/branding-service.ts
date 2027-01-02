// SPDX-License-Identifier: MIT
import { directorManaged } from './director-guard';
import { workstationStateDir } from './working-storage-plan.ts';
import {
	DEFAULT_BRANDING_FONT_ID,
	listBrandingFonts,
	readVideoBrandingFonts,
	resolveActiveBrandingFont,
	setVideoBrandingFonts,
	type BrandingFontEntry
} from './branding-fonts';
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	realpathSync,
	renameSync,
	statSync,
	statfsSync,
	writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { BRANDING_RENDER_VERSION } from '../finishing/branding-version';
import { writeJsonAtomicSync } from './atomic-file';
import { applySqlitePragmas } from './sqlite-pragmas';
import { checkContainment, resolveMediaRoots, type MediaRoots } from './media-boundary';
import { logger } from './logger';
import {
	BRANDING_CONTENT_TAGS,
	BRANDING_CONTEXT_FLAGS,
	BRANDING_DECISIONS,
	BRANDING_HANDLE_ERROR_MESSAGE,
	BrandingReviewError,
	isValidBrandingHandle,
	nextUpdatedAt,
	normalizeBrandingContentTags,
	normalizeBrandingContextFlags,
	openBrandingReviewStore,
	resolveBrandingDatabasePath,
	parseBrandingContentTags,
	parseBrandingContextFlags,
	type BrandingContentTag,
	type BrandingContextFlag,
	type BrandingDecision,
	type BrandingResearchStatus,
	type BrandingReviewRecord,
	type BrandingReviewStore
} from './branding-reviews';
import {
	scanIncomingVideos,
	sha256FileSync,
	type BrandingInventoryItem
} from './branding-inventory';
import {
	createResearchTopic,
	validateLabels,
	type ResearchValidation
} from './research-validation';
import { readOrAnalyzeClip } from './analysis/pipeline';
import { createSafetyClassifierFromEnv } from './analysis/safety';
import { lookupCreatorAttribution, upsertCreatorAttribution } from './creator-attributions';
import { SOUNDROOM_SHOWRUNNER_HOST } from '../showrunner/canonical-hosts';
import { readStoredDesktopSession, resolveDesktopIntakeRoot } from './local-showrunner-session';

export interface BrandingReviewItem extends BrandingInventoryItem {
	/** Digest from the completed worker receipt. Recheck just before delivery. */
	brandedSha256?: string | null;
	renderId?: string | null;
	/** Persisted SQLite decision before render-verification projection. */
	storedDecision?: BrandingDecision | null;
	saved: boolean;
	decision: BrandingDecision;
	researchStatus: BrandingResearchStatus;
	research: ResearchValidation | null;
	note: string;
	reviewerName: string;
	isPremiere: boolean;
	contentTags: BrandingContentTag[];
	dismissedFlags: BrandingContextFlag[];
	updatedAt: string | null;
}

export interface BrandingReviewList {
	/** Local compiler only. A suppressed intake item must not reappear as a standalone file. */
	excludedStems?: string[];
	excluded?: { audioOnly: number; previewOnly: number };
	root: string;
	manifestPath: string | null;
	items: BrandingReviewItem[];
	summary: {
		total: number;
		approved: number;
		pending: number;
		needsCorrection: number;
		held: number;
		premiere: number;
		shortFilm: number;
		episodicShort: number;
		verified: number;
		needsReview: number;
		unverified: number;
		unavailable: number;
		test: number;
	};
}

export interface RebrandJob {
	id: string;
	status: 'running' | 'completed' | 'completed_with_errors' | 'failed';
	/**
	 * Deterministic identity of the approved-label set that produced this job.
	 * A retry of the same set replays the existing job instead of spawning a
	 * second batch (NEE-P-IDEMPOTENT).
	 */
	requestKey?: string;
	/** Present only for batches launched with worker exit receipts. */
	manifestSha256?: string;
	itemCount: number;
	manifestPath: string;
	outDir: string;
	resultsPath: string;
	logPath: string;
	startedAt: string;
	pid?: number;
	completedAt?: string;
	completed?: number;
	failed?: number;
	progress?: number;
	logTail?: string;
	error?: string;
}

const rebrandCompletionListeners = new Set<(job: RebrandJob) => void>();
const activeRebrandJobIds = new Set<string>();

export const DEFAULT_STALLED_REBRAND_IDLE_MS = 5 * 60 * 1000;

function isPidConfirmedDead(pid: number): boolean {
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return false;
	} catch (error) {
		return (error as NodeJS.ErrnoException)?.code === 'ESRCH';
	}
}

/**
 * Reaps orphaned `running` rebrand jobs left behind by a prior crashed/restarted
 * Studio process whose worker PID is confirmed dead (`ESRCH`) and whose logs/results
 * have been idle beyond `minIdleMs`. Never called by read-only inspection paths
 * (`readRebrandJob` / `listRebrandJobs`), and marks reaped records as
 * `branding_job_interrupted` so disk-hygiene protection remains intact while
 * unblocking Auto-Pilot and new rebrand launches.
 */
export function reapStalledRebrandJobs(
	options: {
		minIdleMs?: number;
		nowMs?: number;
	} = {}
): string[] {
	const minIdleMs = options.minIdleMs ?? DEFAULT_STALLED_REBRAND_IDLE_MS;
	const nowMs = options.nowMs ?? Date.now();
	const root = jobsRoot();
	if (!existsSync(root)) return [];
	const reaped: string[] = [];
	for (const name of readdirSync(root)) {
		if (!name.startsWith('brand-')) continue;
		if (activeRebrandJobIds.has(name)) continue;
		const dir = join(root, name);
		const jobPath = join(dir, 'job.json');
		if (!existsSync(jobPath)) continue;
		try {
			const job = JSON.parse(readFileSync(jobPath, 'utf8')) as RebrandJob;
			if (job.status !== 'running') continue;
			if (workerOutcome(job, dir)) continue;
			if (typeof job.pid !== 'number' || !isPidConfirmedDead(job.pid)) continue;
			const activityTimestamps = [Date.parse(job.startedAt)].filter((t) => Number.isFinite(t));
			for (const file of [jobPath, join(dir, 'brand.log'), join(dir, 'results.json')]) {
				try {
					activityTimestamps.push(statSync(file).mtimeMs);
				} catch {
					// file may not exist yet
				}
			}
			const latestActivityMs = activityTimestamps.length ? Math.max(...activityTimestamps) : 0;
			if (nowMs - latestActivityMs < minIdleMs) continue;
			persistJobOutcome(
				jobPath,
				{
					status: 'failed',
					completedAt: new Date(nowMs).toISOString(),
					error: 'branding_job_interrupted'
				},
				true
			);
			reaped.push(job.id);
			logger.warn('branding_stalled_job_reaped', { jobId: job.id, pid: job.pid });
		} catch {
			// Skip unreadable records; never alter malformed state.
		}
	}
	return reaped;
}

export function onRebrandJobCompleted(listener: (job: RebrandJob) => void): () => void {
	rebrandCompletionListeners.add(listener);
	return () => {
		rebrandCompletionListeners.delete(listener);
	};
}

function promoteRebrandedCorrections(resultsPath: string): number {
	if (!existsSync(resultsPath)) return 0;
	let promoted = 0;
	let store: ReturnType<typeof openBrandingReviewStore> | null = null;
	try {
		const parsed = JSON.parse(readFileSync(resultsPath, 'utf8')) as {
			results?: Array<{ sourceSha256?: string; status?: string }>;
		};
		const shas = (parsed.results ?? [])
			.filter(
				(entry) =>
					typeof entry?.sourceSha256 === 'string' &&
					(entry.status === 'branded' || entry.status === 'already_branded')
			)
			.map((entry) => entry.sourceSha256!);
		if (shas.length === 0) return 0;
		store = openBrandingReviewStore();
		for (const sha of shas) {
			if (store.promoteNeedsCorrectionToPending(sha)) promoted += 1;
		}
	} catch {
		// Non-fatal: never block job completion notifications
	} finally {
		store?.close();
	}
	return promoted;
}

function notifyRebrandJobCompleted(jobId: string): void {
	invalidateBrandingReviewsCache();
	let snapshot: RebrandJob;
	try {
		snapshot = readRebrandJob(jobId);
	} catch {
		return;
	}
	for (const listener of rebrandCompletionListeners) {
		try {
			listener(snapshot);
		} catch {
			// Listener failure never invalidates a completed branding job.
		}
	}
}

/**
 * Approval is only permitted once SIGNAL produced a usable research result.
 * The same predicate gates both the save path and the re-brand job so a row
 * that was approved with stale research cannot start a batch.
 */
const APPROVAL_RESEARCH_STATUSES = new Set<BrandingResearchStatus>(['verified', 'needs_review']);

/**
 * Client projection: drop every absolute filesystem path. The intake root and
 * manifest become names, and each item path becomes root-relative so the
 * unchanged curators screen can send it straight back to the save route.
 */
function relativeToRoot(root: string, target: string): string {
	const rel = relative(root, target);
	if (rel === '') return basename(target);
	if (rel.startsWith('..') || isAbsolute(rel)) return basename(target);
	return rel;
}

export function projectBrandingReviewList(list: BrandingReviewList): BrandingReviewList {
	return {
		summary: list.summary,
		excluded: list.excluded,
		root: basename(list.root),
		manifestPath: list.manifestPath ? basename(list.manifestPath) : null,
		items: list.items.map((item) => ({
			...item,
			filePath: relativeToRoot(list.root, item.filePath),
			brandedPath: item.brandedPath ? relativeToRoot(list.root, item.brandedPath) : null
		}))
	};
}

/**
 * Client projection for a re-brand job: the durable job record keeps absolute
 * paths, the wire shape carries names only. `outDir` stays the field the
 * curators screen prints and copies.
 */
export function projectBrandingReviewRecord(record: BrandingReviewRecord): BrandingReviewRecord {
	return { ...record, sourcePath: basename(record.sourcePath) };
}

export function projectRebrandJob(job: RebrandJob): RebrandJob {
	return {
		...job,
		manifestPath: basename(job.manifestPath),
		outDir: basename(job.outDir),
		resultsPath: basename(job.resultsPath),
		logPath: basename(job.logPath)
	};
}

let storeSingleton: BrandingReviewStore | null = null;
let casDbSingleton: Database.Database | null = null;
let casDbPath: string | null = null;
let brandingMediaCacheEpoch = 0;

export function getBrandingMediaCacheEpoch(): number {
	return brandingMediaCacheEpoch;
}

export function invalidateBrandingReviewsCache(): void {
	brandingMediaCacheEpoch += 1;
	// Hook preserved for callers; verifiedMasters + completedJobOutputsCache + hashCache accelerate reads without stale snapshots.
}

function getCasDatabase(): Database.Database {
	const dbPath = resolveBrandingDatabasePath();
	if (casDbSingleton && casDbPath === dbPath && casDbSingleton.open) {
		return casDbSingleton;
	}
	try {
		casDbSingleton?.close();
	} catch {
		// ignore close errors
	}
	const db = new Database(dbPath);
	applySqlitePragmas(db);
	casDbSingleton = db;
	casDbPath = dbPath;
	return db;
}

export function isCasDatabaseForeignKeysEnabled(): boolean {
	return getCasDatabase().pragma('foreign_keys', { simple: true }) === 1;
}

function staleReviewError(): BrandingReviewError {
	return new BrandingReviewError(
		'branding_review_stale',
		'This label changed after you opened it; reload before saving.',
		409
	);
}

function assertCasInput(input: {
	sourceSha256: string;
	sourcePath: string;
	title: string;
	artist: string;
	handle?: string;
	decision?: BrandingDecision;
	contentTags?: readonly string[];
	dismissedFlags?: readonly string[];
}): void {
	if (!/^[a-f0-9]{64}$/.test(input.sourceSha256)) {
		throw new BrandingReviewError(
			'branding_source_sha_invalid',
			'sourceSha256 must be 64 hex characters'
		);
	}
	if (!input.sourcePath.trim()) {
		throw new BrandingReviewError('branding_source_path_required', 'sourcePath is required');
	}
	if (!input.title.trim()) {
		throw new BrandingReviewError('branding_title_required', 'A label title is required');
	}
	if (!input.artist.trim()) {
		throw new BrandingReviewError('branding_artist_required', 'A label artist is required');
	}
	if (input.decision && !BRANDING_DECISIONS.includes(input.decision)) {
		throw new BrandingReviewError('branding_decision_invalid', 'Unknown branding decision');
	}
	if (input.handle && !isValidBrandingHandle(input.handle)) {
		throw new BrandingReviewError('branding_handle_invalid', BRANDING_HANDLE_ERROR_MESSAGE);
	}
	if (input.contentTags !== undefined) {
		if (!Array.isArray(input.contentTags)) {
			throw new BrandingReviewError('branding_content_tag_invalid', 'contentTags must be an array');
		}
		const valid = new Set<string>(BRANDING_CONTENT_TAGS);
		for (const tag of input.contentTags) {
			if (
				!valid.has(
					String(tag ?? '')
						.trim()
						.toLowerCase()
				)
			) {
				throw new BrandingReviewError(
					'branding_content_tag_invalid',
					`Unknown content tag: ${String(tag)}`
				);
			}
		}
	}
	if (input.dismissedFlags !== undefined) {
		if (!Array.isArray(input.dismissedFlags)) {
			throw new BrandingReviewError(
				'branding_dismissed_flag_invalid',
				'dismissedFlags must be an array'
			);
		}
		const validFlags = new Set<string>(BRANDING_CONTEXT_FLAGS);
		for (const flag of input.dismissedFlags) {
			if (
				!validFlags.has(
					String(flag ?? '')
						.trim()
						.toLowerCase()
				)
			) {
				throw new BrandingReviewError(
					'branding_dismissed_flag_invalid',
					`Unknown context flag: ${String(flag)}`
				);
			}
		}
	}
}

function reviewPlatform(input: { handle?: string; platform?: string }) {
	const prefix = input.handle
		?.trim()
		.match(/^(X|IG|YT|Suno|Udio|TikTok|Instagram|YouTube|Spotify|FB):/u);
	return prefix?.[1] ?? (input.platform?.trim() || 'X');
}

/**
 * Atomic compare-and-set. The store's `get` + `upsert` was a TOCTOU: a second
 * writer could change the row between the revision check and the write. This
 * runs the revision check and the write in ONE `BEGIN IMMEDIATE` transaction
 * on the same database file (WAL), so the `updated_at = expected` guard is the
 * write's own WHERE clause. The store remains the reader/projection owner.
 */
function compareAndSetBrandingReview(
	input: {
		sourceSha256: string;
		sourcePath: string;
		title: string;
		artist: string;
		handle?: string;
		platform?: string;
		template?: string;
		decision?: BrandingDecision;
		note?: string;
		reviewerName?: string;
		isPremiere?: boolean;
		contentTags?: readonly string[];
		dismissedFlags?: readonly string[];
		expectedUpdatedAt?: string | null;
	},
	approvedRender: string | null
): BrandingReviewRecord {
	assertCasInput(input);
	// Ensure schema migrations (including content_tags_json and dismissed_flags_json) have run before raw CAS SQL.
	brandingStore();
	const db = getCasDatabase();
	const write = db.transaction(() => {
		const current = db
			.prepare(
				'SELECT updated_at, research_status, research_json, is_premiere, content_tags_json, dismissed_flags_json FROM branding_reviews WHERE source_sha256 = ?'
			)
			.get(input.sourceSha256) as
			| {
					updated_at: string;
					research_status: BrandingResearchStatus;
					research_json: string;
					is_premiere: number;
					content_tags_json?: string;
					dismissed_flags_json?: string;
			  }
			| undefined;
		if (
			current &&
			(typeof input.expectedUpdatedAt !== 'string' ||
				input.expectedUpdatedAt !== current.updated_at)
		) {
			throw staleReviewError();
		}
		const researchStatus = current?.research_status ?? 'pending';
		if (input.decision === 'approved' && !APPROVAL_RESEARCH_STATUSES.has(researchStatus)) {
			throw new BrandingReviewError(
				'branding_research_validation_required',
				'Validate the label with SIGNAL before approving it',
				422
			);
		}
		let research: string = current?.research_json ?? '{}';
		try {
			const parsed = JSON.parse(research) as unknown;
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) research = '{}';
		} catch {
			research = '{"corrupt":true}';
		}
		const isPremiereValue =
			typeof input.isPremiere === 'boolean'
				? input.isPremiere
					? 1
					: 0
				: Number(current?.is_premiere ?? 0);
		const contentTagsValue = Array.isArray(input.contentTags)
			? JSON.stringify(normalizeBrandingContentTags(input.contentTags))
			: JSON.stringify(parseBrandingContentTags(current?.content_tags_json));
		const dismissedFlagsValue = Array.isArray(input.dismissedFlags)
			? JSON.stringify(normalizeBrandingContextFlags(input.dismissedFlags))
			: JSON.stringify(parseBrandingContextFlags(current?.dismissed_flags_json));
		const values = {
			source_sha256: input.sourceSha256,
			source_path: input.sourcePath,
			title: input.title.trim(),
			artist: input.artist.trim(),
			handle: input.handle?.trim() ?? '',
			platform: reviewPlatform(input),
			template: input.template?.trim() || 'collection-standard',
			decision: input.decision ?? 'pending',
			note: input.note?.slice(0, 2000) ?? '',
			reviewer_name: input.reviewerName?.trim().slice(0, 120) ?? '',
			research_status: researchStatus,
			research_json: research,
			is_premiere: isPremiereValue,
			content_tags_json: contentTagsValue,
			dismissed_flags_json: dismissedFlagsValue,
			approved_render: approvedRender,
			updated_at: nextUpdatedAt(current?.updated_at)
		};
		if (current) {
			const result = db
				.prepare(
					`UPDATE branding_reviews SET
					  source_path = @source_path, title = @title, artist = @artist,
					  handle = @handle, platform = @platform, template = @template,
					  decision = @decision, note = @note, reviewer_name = @reviewer_name,
					  research_status = @research_status, research_json = @research_json,
					  is_premiere = @is_premiere, content_tags_json = @content_tags_json,
					  dismissed_flags_json = @dismissed_flags_json, approved_render = @approved_render,
					  updated_at = @updated_at
					 WHERE source_sha256 = @source_sha256 AND updated_at = @expected_updated_at`
				)
				.run({ ...values, expected_updated_at: current.updated_at });
			if (result.changes !== 1) throw staleReviewError();
		} else {
			db.prepare(
				`INSERT INTO branding_reviews (
				  source_sha256, source_path, title, artist, handle, platform, template,
				  decision, note, reviewer_name, research_status, research_json, is_premiere, content_tags_json, dismissed_flags_json, approved_render, updated_at
				) VALUES (
				  @source_sha256, @source_path, @title, @artist, @handle, @platform, @template,
				  @decision, @note, @reviewer_name, @research_status, @research_json, @is_premiere, @content_tags_json, @dismissed_flags_json, @approved_render, @updated_at
				)`
			).run(values);
		}
	});
	write.immediate();
	invalidateBrandingReviewsCache();
	const saved = brandingStore().get(input.sourceSha256);
	if (!saved) {
		throw new BrandingReviewError('branding_review_not_saved', 'Review did not persist');
	}
	return saved;
}

export function brandingStore(): BrandingReviewStore {
	if (!storeSingleton) storeSingleton = openBrandingReviewStore();
	return storeSingleton;
}

export function closeBrandingStore(): void {
	storeSingleton?.close();
	storeSingleton = null;
	try {
		casDbSingleton?.close();
	} catch {
		// ignore close errors
	}
	casDbSingleton = null;
	casDbPath = null;
	invalidateBrandingReviewsCache();
	verifiedMasters.clear();
	verifiedMastersLoadedPath = null;
	verifiedMastersDirty = false;
	completedJobOutputsCache.clear();
}

/**
 * THE default incoming-root rule. Branding Review scanning and source intake
 * carry-over both call this, so an admitted source lands exactly where review
 * looks. A configured MEDIA_STUDIO_INCOMING_ROOT always wins; otherwise the
 * first non-static, non-branded media root, then the artifact root, then cwd.
 */
export function resolveIncomingRoot(roots: MediaRoots): string {
	const configured = process.env.MEDIA_STUDIO_INCOMING_ROOT || process.env.MEDIA_STUDIO_INTAKE_ROOT;
	if (configured && configured.trim()) return resolve(configured);
	const candidate = roots.roots.find((root) => {
		const segments = root.split(/[/\\]+/);
		const name = basename(root);
		return !segments.includes('static') && !name.startsWith('_branded');
	});
	return candidate ?? roots.roots[0] ?? process.cwd();
}

function incomingRoot(roots: MediaRoots): string {
	return resolveIncomingRoot(roots);
}

function renderId(output: RenderOutput): string {
	return createHash('sha256').update(output.renderKey).update(output.sha256).digest('hex');
}

function itemFrom(
	inventory: BrandingInventoryItem,
	saved: BrandingReviewRecord | null,
	render: RenderOutput | undefined
): BrandingReviewItem {
	const currentRender = render ? renderId(render) : null;
	// A legacy approval without a render pin still needs an explicit review.
	const decision =
		saved?.decision === 'approved' &&
		(!currentRender ||
			saved.approvedRender !== currentRender ||
			!APPROVAL_RESEARCH_STATUSES.has(saved.researchStatus))
			? 'pending'
			: (saved?.decision ?? 'pending');
	const dismissedFlags = saved?.dismissedFlags ?? [];
	const dismissedSet = new Set<string>(dismissedFlags);
	const contextFlags = (inventory.contextFlags ?? []).filter((flag) => !dismissedSet.has(flag));
	return {
		...inventory,
		contextFlags,
		brandedPath: render?.outputFile ?? null,
		brandedSha256: render?.sha256 ?? null,
		renderId: currentRender,
		storedDecision: saved?.decision ?? null,
		label: saved
			? {
					title: saved.title,
					artist: saved.artist,
					handle: saved.handle,
					platform: saved.platform,
					template: saved.template === 'soundroom-standard' ? 'collection-standard' : saved.template
				}
			: inventory.label,
		saved: Boolean(saved),
		decision,
		researchStatus: saved?.researchStatus ?? 'pending',
		research: (saved?.research as ResearchValidation | undefined) ?? null,
		note: saved?.note ?? '',
		reviewerName: saved?.reviewerName ?? '',
		isPremiere: Boolean(saved?.isPremiere),
		contentTags: saved?.contentTags ?? inventory.suggestedContentTags ?? [],
		dismissedFlags,
		updatedAt: saved?.updatedAt ?? null
	};
}

export function listBrandingReviews(runtime: Record<string, unknown> = {}): BrandingReviewList {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const inventory = scanIncomingVideos(root, {
		artifactRoot: mediaRoots.artifactRoot,
		// A filename match is not a completed render for this source and site.
		brandedPaths: new Map()
	});
	const store = brandingStore();
	const rowBySha = new Map(store.list().map((row) => [row.sourceSha256, row]));
	const rows = inventory.items.map((item) => rowBySha.get(item.sourceSha256) ?? null);
	const keys = renderKeyCandidates(rows.filter((row): row is BrandingReviewRecord => row !== null));
	const outputs = reviewedOutputs(root, keys);
	const items = inventory.items.map((item, index) =>
		itemFrom(item, rows[index], outputs.get(item.sourceSha256))
	);
	const summary = {
		total: items.length,
		approved: items.filter((item) => item.decision === 'approved').length,
		pending: items.filter((item) => item.decision === 'pending').length,
		needsCorrection: items.filter((item) => item.decision === 'needs_correction').length,
		held: items.filter((item) => item.decision === 'held').length,
		premiere: items.filter((item) => !item.isTest && item.isPremiere).length,
		shortFilm: items.filter((item) => !item.isTest && item.contentTags.includes('short_film'))
			.length,
		episodicShort: items.filter(
			(item) => !item.isTest && item.contentTags.includes('episodic_short')
		).length,
		verified: items.filter((item) => item.researchStatus === 'verified').length,
		needsReview: items.filter((item) => item.researchStatus === 'needs_review').length,
		unverified: items.filter((item) => item.researchStatus === 'unverified').length,
		unavailable: items.filter((item) => item.researchStatus === 'unavailable').length,
		test: items.filter((item) => item.isTest).length
	};
	return {
		root,
		manifestPath: inventory.manifestPath,
		items,
		summary,
		excluded: inventory.excluded,
		excludedStems: inventory.excludedStems
	};
}

// A restored database may refer to old files, audio-only masters, or to an OCME
// twin. Only the current, eligible original may receive a label or a render.
// Pass `brandedPaths: new Map()` to match `listBrandingReviews`'s exact dedupe
// winner whenever byte-identical uploads exist across two intake date folders.
function eligibleOriginals(root: string) {
	if (!directorManaged()) return null;
	const inventory = scanIncomingVideos(root, { brandedPaths: new Map() });
	return new Map(
		inventory.items.map((row) => {
			let canonical = row.filePath;
			try {
				canonical = realpathSync(row.filePath);
			} catch {
				// Keep inventory path when unreadable; requireEligible handles mismatch.
			}
			return [row.sourceSha256, canonical];
		})
	);
}

function requireEligible(originals: Map<string, string> | null, sha: string, canonical: string) {
	if (originals !== null && originals.get(sha)?.normalize('NFC') !== canonical.normalize('NFC')) {
		throw new BrandingReviewError(
			'branding_ineligible_source',
			'This file is outside the current video queue. OCME remains preview only. Refresh Brand & Label to see eligible originals.',
			422
		);
	}
}

/**
 * Normalize missing spaces after social platform prefixes (`X:@handle` -> `X: @handle`,
 * including inside multi-handle strings like `X:@a | YT:@b`) so lower-thirds render
 * cleanly without typos.
 */
export function normalizeBrandingHandle(raw: string | undefined): string {
	const trimmed = String(raw ?? '').trim();
	if (!trimmed) return '';
	return trimmed.replace(
		/\b(X|IG|YT|TikTok|Suno|Udio|YouTube|Instagram|Spotify|FB):(?=@)/gu,
		'$1: '
	);
}

export function saveBrandingReview(
	runtime: Record<string, unknown>,
	input: {
		sourceSha256: string;
		sourcePath: string;
		title: string;
		artist: string;
		handle?: string;
		platform?: string;
		template?: string;
		decision?: BrandingDecision;
		note?: string;
		reviewerName?: string;
		isPremiere?: boolean;
		contentTags?: readonly string[];
		dismissedFlags?: readonly string[];
		reviewedRender?: string | null;
		expectedUpdatedAt?: string | null;
	}
) {
	const mediaRoots = resolveMediaRoots(runtime);
	// The review list projects `filePath` root-relative (never absolute), so a
	// save arrives with a relative name; resolve it against the same intake root
	// before the containment check. Absolute callers (MCP) still pass through.
	const sourcePath = isAbsolute(input.sourcePath)
		? input.sourcePath
		: resolve(incomingRoot(mediaRoots), input.sourcePath);
	const containment = checkContainment(sourcePath, mediaRoots.roots);
	if (!containment.allowed) {
		throw new BrandingReviewError(
			'branding_source_outside_media_roots',
			`The branding source is outside the media roots: ${containment.reason}`,
			422
		);
	}
	requireEligible(
		eligibleOriginals(incomingRoot(mediaRoots)),
		input.sourceSha256,
		containment.canonical
	);
	const actualSha256 = sha256FileSync(containment.canonical);
	if (actualSha256 !== input.sourceSha256) {
		throw new BrandingReviewError(
			'branding_source_sha_mismatch',
			'sourceSha256 does not match the current contents of sourcePath; reload the inventory before saving.',
			422
		);
	}
	const normalizedHandle = normalizeBrandingHandle(input.handle);
	const normalizedInput = { ...input, handle: normalizedHandle };
	if (normalizedInput.decision === 'approved' && !normalizedHandle) {
		throw new BrandingReviewError(
			'branding_handle_required',
			'Cannot approve a video for broadcast without a verified creator social handle. Add the creator handle first.',
			422
		);
	}
	// Ensure the singleton (and its schema) exists before opening the CAS
	// connection; the CAS itself owns the revision check and the write.
	const store = brandingStore();
	let approvedRender: string | null = null;
	if (normalizedInput.decision === 'approved' && normalizedInput.reviewedRender !== undefined) {
		const current = store.get(normalizedInput.sourceSha256);
		const candidate = {
			sourceSha256: normalizedInput.sourceSha256,
			title: normalizedInput.title.trim(),
			artist: normalizedInput.artist.trim(),
			handle: normalizedHandle,
			platform: reviewPlatform(normalizedInput),
			template: normalizedInput.template?.trim() || 'collection-standard',
			contentTags: normalizedInput.contentTags
				? normalizeBrandingContentTags(normalizedInput.contentTags)
				: (current?.contentTags ?? [])
		};
		const keys = renderKeyCandidates([candidate]);
		const output = reviewedOutputs(incomingRoot(mediaRoots), keys, { forceLiveHash: true }).get(
			normalizedInput.sourceSha256
		);
		if (!output || renderId(output) !== normalizedInput.reviewedRender) {
			throw new BrandingReviewError(
				'branding_preview_changed',
				'The branded preview changed. Reload the label and review the current render before approving.',
				409
			);
		}
		approvedRender = normalizedInput.reviewedRender;
	}
	const saved = compareAndSetBrandingReview(normalizedInput, approvedRender);
	if (saved.handle.trim() && saved.reviewerName !== 'Auto-Pilot') {
		// Sync single-handle curator edits to the per-creator registry; leave multi-handle
		// collaboration attributions scoped to this video without polluting solo defaults.
		const singleHandle = saved.handle
			.trim()
			.match(/^(X|IG|YT|TikTok|Suno|Udio):\s*@[A-Za-z0-9_.-]{1,40}$/u);
		if (singleHandle) {
			try {
				upsertCreatorAttribution({
					displayName: saved.artist,
					handle: saved.handle.trim(),
					platform: singleHandle[1],
					verificationSource: 'curator',
					overwriteCurator: true
				});
			} catch {
				// Registry sync is best-effort and never blocks a saved label review.
			}
		}
	}
	return saved;
}

/**
 * Promote a station bumper/ident directly from Brand & Label intake into the
 * Show Compiler's unbranded `showrunner-assets/` library (skipping lower-third
 * branding overlays), remove any branded `local-*` duplicate, and hold the
 * intake review record so Auto-Pilot never re-brands it.
 */
export async function promoteToUnbrandedStationAsset(
	runtime: Record<string, unknown>,
	input: {
		sourceSha256: string;
		sourcePath: string;
		title: string;
		artist?: string;
		reviewerName?: string;
		expectedUpdatedAt?: string | null;
	}
): Promise<{
	stationAsset: {
		id: string;
		title: string;
		durationSeconds: number;
		sha256: string;
		removedBrandedDuplicates: number;
	};
	saved: BrandingReviewRecord;
}> {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const sourcePath = isAbsolute(input.sourcePath)
		? input.sourcePath
		: resolve(root, input.sourcePath);
	const containment = checkContainment(sourcePath, mediaRoots.roots);
	if (!containment.allowed) {
		throw new BrandingReviewError(
			'branding_source_outside_media_roots',
			`The source file is outside the media roots: ${containment.reason}`,
			422
		);
	}
	requireEligible(eligibleOriginals(root), input.sourceSha256, containment.canonical);
	const actualSha256 = sha256FileSync(containment.canonical);
	if (actualSha256 !== input.sourceSha256) {
		throw new BrandingReviewError(
			'branding_source_sha_mismatch',
			'sourceSha256 does not match the current contents of sourcePath; reload the inventory before promoting.',
			422
		);
	}
	const store = brandingStore();
	const current = store.get(input.sourceSha256);
	if (
		input.expectedUpdatedAt !== undefined &&
		(current?.updatedAt ?? null) !== input.expectedUpdatedAt
	) {
		throw staleReviewError();
	}
	const resolvedArtist = (input.artist?.trim() || current?.artist || 'Station Asset').slice(0, 200);
	const configuredOut =
		typeof runtime.DJ_SETS_OUT === 'string' && runtime.DJ_SETS_OUT.trim()
			? runtime.DJ_SETS_OUT.trim()
			: process.env.DJ_SETS_OUT?.trim();
	const out = configuredOut
		? resolve(configuredOut)
		: join(mediaRoots.artifactRoot, 'dj-sets-drafts-v2');
	const repoRoot =
		typeof runtime.MEDIA_STUDIO_REPO_ROOT === 'string' && runtime.MEDIA_STUDIO_REPO_ROOT.trim()
			? runtime.MEDIA_STUDIO_REPO_ROOT.trim()
			: process.cwd();
	const runtimeRoot =
		typeof runtime.MEDIA_STUDIO_RUNTIME_ROOT === 'string' &&
		runtime.MEDIA_STUDIO_RUNTIME_ROOT.trim()
			? runtime.MEDIA_STUDIO_RUNTIME_ROOT.trim()
			: undefined;
	const { getOrCreateShowCompilerEngine } = await import('./show-compiler/engine');
	const engine = getOrCreateShowCompilerEngine({
		out,
		repoRoot,
		runtimeRoot,
		reviewOnly: runtime.DJ_SETS_REVIEW_ONLY === '1',
		approvalPending: runtime.DJ_SETS_APPROVAL_PENDING === '1',
		baseApiPath: '/api/local/show-compiler'
	});
	const res = await engine.handle(
		new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				sourcePath: containment.canonical,
				title: input.title.trim(),
				artist: resolvedArtist,
				sourceSha256: input.sourceSha256
			})
		}),
		'station-assets/admit',
		runtime
	);
	const data = (await res.json().catch(() => ({}))) as {
		ok?: boolean;
		error?: string;
		message?: string;
		item?: { id?: string; title?: string; durationSeconds?: number; sha256?: string };
		removedBrandedDuplicates?: number;
	};
	if (!res.ok || !data.ok || !data.item?.id) {
		throw new BrandingReviewError(
			data.error || 'station_asset_admit_failed',
			data.message || 'Could not admit unbranded station asset into Show Compiler.',
			res.status >= 400 && res.status < 600 ? res.status : 500
		);
	}
	const saved = compareAndSetBrandingReview(
		{
			sourceSha256: input.sourceSha256,
			sourcePath: containment.canonical,
			title: input.title.trim(),
			artist: resolvedArtist,
			handle: current?.handle ?? '',
			platform: current?.platform ?? 'X',
			template: 'bumper',
			decision: 'held',
			note: `Promoted to unbranded station asset (${data.item.id}) — no lower-third overlay.`,
			reviewerName: input.reviewerName?.trim() || current?.reviewerName || 'Curator',
			contentTags: ['bumper'],
			expectedUpdatedAt: input.expectedUpdatedAt ?? current?.updatedAt ?? null
		},
		null
	);
	invalidateBrandingReviewsCache();
	return {
		stationAsset: {
			id: data.item.id,
			title: data.item.title || input.title.trim(),
			durationSeconds: Number(data.item.durationSeconds ?? 0),
			sha256: data.item.sha256 || input.sourceSha256,
			removedBrandedDuplicates: Number(data.removedBrandedDuplicates ?? 0)
		},
		saved
	};
}

export async function validateBrandingReviews(
	runtime: Record<string, unknown> = {},
	sourceShas?: string[]
): Promise<BrandingReviewList> {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const inventory = scanIncomingVideos(root, { artifactRoot: mediaRoots.artifactRoot });
	const store = brandingStore();
	const selected = inventory.items.filter((item) =>
		sourceShas?.length ? sourceShas.includes(item.sourceSha256) : !item.isTest
	);
	// Validate the label that will actually be written. A curator-corrected row
	// differs from the manifest proposal, so validating `item.label` would attach
	// research about the manifest text to the corrected label.
	const targets = selected.map((item) => {
		const saved = store.get(item.sourceSha256);
		return {
			item,
			saved,
			label: {
				title: saved?.title ?? item.label.title,
				artist: saved?.artist ?? item.label.artist,
				handle: saved?.handle ?? item.label.handle
			}
		};
	});
	const validations = await validateLabels(
		targets.map((target) => target.label),
		6
	);
	const fallbackShowrunnerUrl =
		readStoredDesktopSession()?.showrunnerBaseUrl?.trim() ||
		process.env.SHOWRUNNER_BASE_URL?.trim() ||
		'';
	targets.forEach(({ item, saved, label }, index) => {
		let valid = validations[index];
		// In standalone desktop installs where an internal SIGNAL server is not
		// running on localhost:5175, downgrade `unavailable` transparently to
		// `needs_review` backed by the authoritative Showrunner intake metadata
		// (when present) so curators can perform direct accuracy review and
		// approve labels without fabricating a SIGNAL `verified` claim.
		// Never downgrade an already-verified label to a transient SIGNAL outage.
		if (saved?.researchStatus === 'verified' && valid.status === 'unavailable') {
			return;
		}
		if (valid.status === 'unavailable' && valid.errorClass === 'research_unreachable') {
			const conflictNotes: string[] = [
				'SIGNAL research service is offline on this workstation. Verify title, artist, and social handle directly against the Showrunner submission metadata and video credits before approving.'
			];
			const sources = [];
			const intakeSourceUrl = item.showrunnerBaseUrl?.trim() || fallbackShowrunnerUrl;
			if (item.contentDid && intakeSourceUrl) {
				sources.push({
					label: `${item.showrunnerName || 'Showrunner'} intake metadata (${item.contentDid})`,
					url: intakeSourceUrl
				});
			}
			if (
				item.label.title &&
				label.title.trim().toLowerCase() !== item.label.title.trim().toLowerCase()
			) {
				conflictNotes.push(`Title updated from intake "${item.label.title}" to "${label.title}".`);
			}
			if (
				item.label.artist &&
				label.artist.trim().toLowerCase() !== item.label.artist.trim().toLowerCase()
			) {
				conflictNotes.push(
					`Artist updated from intake "${item.label.artist}" to "${label.artist}".`
				);
			}
			valid = {
				...valid,
				status: 'needs_review',
				researchStatus: item.contentDid
					? 'showrunner_intake_curator_review'
					: 'offline_curator_review',
				sources,
				conflictNotes,
				excerpt: item.contentDid
					? `Showrunner intake: "${item.label.title}" by ${item.label.artist} (${item.genre ?? 'music_video'}) · ${item.contentDid}`
					: `Local intake file: ${item.fileName} — verify credits directly in video preview.`
			};
		} else if (valid.status === 'unverified') {
			// When a creator's handle is already verified in the Creator Attribution
			// Registry, allow curator review & branding without fabricating a SIGNAL
			// `verified` dossier claim.
			const reg = lookupCreatorAttribution(
				{
					artist: label.artist,
					creatorDid: item.creatorDid || undefined
				},
				undefined,
				{ trustedOnly: true }
			);
			const handleMatchesRegistry =
				Boolean(reg?.primaryHandle) &&
				Boolean(label.handle.trim()) &&
				reg!.primaryHandle.trim().toLowerCase() === label.handle.trim().toLowerCase();
			// Also allow a brand-new Showrunner-authenticated submission (no SIGNAL dossier
			// or DID handle yet) to advance to `needs_review` once a human curator explicitly
			// enters a social handle, so new creators are never deadlocked in `unverified`.
			const curatorEnteredHandle =
				Boolean(item.contentDid) &&
				Boolean(label.handle.trim()) &&
				Boolean(saved?.reviewerName?.trim()) &&
				saved?.reviewerName !== 'Auto-Pilot';
			if (handleMatchesRegistry || curatorEnteredHandle) {
				const intakeSourceUrl = item.showrunnerBaseUrl?.trim() || fallbackShowrunnerUrl;
				valid = {
					...valid,
					status: 'needs_review',
					researchStatus: handleMatchesRegistry
						? 'registry_attribution_curator_review'
						: 'showrunner_curator_handle_review',
					sources: [
						...valid.sources,
						...(item.contentDid && intakeSourceUrl
							? [
									{
										label: `${item.showrunnerName || 'Showrunner'} intake (${item.contentDid})`,
										url: intakeSourceUrl
									}
								]
							: [])
					],
					conflictNotes: [
						...valid.conflictNotes,
						handleMatchesRegistry
							? `Matched Creator Attribution Registry (${reg!.primaryHandle}, source: ${reg!.verificationSource}). Compile a SIGNAL dossier for full editorial verification.`
							: `Curator-entered handle (${label.handle.trim()}) on Showrunner submission (${item.contentDid}). Compile a SIGNAL dossier for full editorial verification.`
					],
					excerpt:
						valid.excerpt ||
						(handleMatchesRegistry
							? `Creator Attribution Registry match for ${reg!.displayName} (${reg!.primaryHandle}).`
							: `Showrunner intake for ${label.artist} with curator-entered handle (${label.handle.trim()}).`)
				};
			}
		}
		if (!saved) {
			// No curator row yet: record the proposal with the research about it.
			store.upsert({
				sourceSha256: item.sourceSha256,
				sourcePath: item.filePath,
				title: item.label.title,
				artist: item.label.artist,
				handle: item.label.handle,
				platform: item.label.platform,
				template: item.label.template,
				decision: 'pending',
				note: '',
				reviewerName: '',
				researchStatus: valid.status,
				research: valid
			});
			return;
		}
		// Research evidence belongs to the triple it was researched for. Never
		// attach it to a row whose label differs from the validated one.
		const sameTriple =
			label.title === saved.title && label.artist === saved.artist && label.handle === saved.handle;
		if (!sameTriple) return;
		// Research-only CAS: a concurrent save between the read above and this
		// write wins, and the advisory validation skips the row.
		store.compareAndSetResearch({
			sourceSha256: item.sourceSha256,
			expectedUpdatedAt: saved.updatedAt,
			researchStatus: valid.status,
			research: valid
		});
	});
	return listBrandingReviews(runtime);
}

export async function requestResearchTopic(input: {
	subject: string;
	featuredWork?: string;
}): Promise<{ topicId: string; href: string }> {
	return createResearchTopic(input);
}

/**
 * Run the local-first technical + frame-level visual safety analysis pipeline
 * over incoming videos. Records are persisted by SHA-256 under artifactRoot
 * and automatically reused by both Brand & Label and Library & Curation.
 */
export async function analyzeBrandingReviews(
	runtime: Record<string, unknown> = {},
	sourceShas?: string[],
	refresh = false
): Promise<{
	list: BrandingReviewList;
	analyzedCount: number;
	cachedCount: number;
	warnings: Array<{ fileName: string; message: string }>;
}> {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const inventory = scanIncomingVideos(root, { artifactRoot: mediaRoots.artifactRoot });
	const targets = inventory.items.filter((item) =>
		sourceShas?.length ? sourceShas.includes(item.sourceSha256) : !item.isTest
	);
	const envStrings: Record<string, string | undefined> = {};
	for (const [key, value] of Object.entries({ ...process.env, ...runtime })) {
		if (typeof value === 'string') envStrings[key] = value;
	}
	const classifier = createSafetyClassifierFromEnv(envStrings);
	if (!classifier) {
		throw new BrandingReviewError(
			'analysis_classifier_disabled',
			'Content safety analysis is disabled by MEDIA_STUDIO_SAFETY_PROVIDER=off.',
			422
		);
	}
	let analyzedCount = 0;
	let cachedCount = 0;
	const warnings: Array<{ fileName: string; message: string }> = [];
	for (const item of targets) {
		if (item.probeError || item.byteLength === 0) {
			warnings.push({
				fileName: item.fileName,
				message: item.probeError ?? 'zero_byte_source'
			});
			continue;
		}
		try {
			const result = await readOrAnalyzeClip({
				path: item.filePath,
				sha256: item.sourceSha256,
				classifier,
				artifactRoot: mediaRoots.artifactRoot,
				refresh
			});
			if (result.cached) cachedCount += 1;
			else analyzedCount += 1;
		} catch (error) {
			warnings.push({
				fileName: item.fileName,
				message: error instanceof Error ? error.message : String(error)
			});
		}
	}
	return {
		list: listBrandingReviews(runtime),
		analyzedCount,
		cachedCount,
		warnings
	};
}

function safeJobId(): string {
	const stamp = new Date()
		.toISOString()
		.replace(/[-:.TZ]/g, '')
		.slice(0, 14);
	return `brand-${stamp}-${randomBytes(3).toString('hex')}`;
}

function jobsRoot(): string {
	const configured = process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT;
	return configured ? resolve(configured) : resolve(process.cwd(), '.media-studio/branding-jobs');
}

/**
 * The selected template and narrative tags determine the renderer.
 */
export function resolveEffectiveBrandingPreset(row: {
	template: string;
	contentTags?: readonly string[];
}): 'bumper' | 'short-episodic' | 'music-video' | 'collection-standard' {
	if (row.template === 'bumper' || row.contentTags?.includes('bumper')) return 'bumper';
	if (row.template === 'short-episodic') return 'short-episodic';
	const hasNarrativeTag =
		Array.isArray(row.contentTags) &&
		(row.contentTags.includes('short_film') || row.contentTags.includes('episodic_short'));
	if (hasNarrativeTag && row.template !== 'music-video') return 'short-episodic';
	if (row.template === 'music-video') return 'music-video';
	return 'collection-standard';
}

export function resolveWordmarkLogoPath(
	runtimeEnv: Record<string, string | undefined> = process.env,
	session = readStoredDesktopSession()
): string {
	const explicit = runtimeEnv.SHOWRUNNER_WATERMARK_LOGO_PATH?.trim();
	const local = join(workstationStateDir(resolveDesktopIntakeRoot()), 'brand-watermark.png');
	let path = explicit && existsSync(explicit) ? explicit : local;
	// Only the paired production desk gets the packaged CH04 artwork.
	if (
		!existsSync(path) &&
		session?.plane === 'prod' &&
		session.siteDid?.trim() &&
		session.showrunnerDid?.trim() &&
		session.showrunnerBaseUrl?.trim().replace(/\/$/u, '') === 'https://' + SOUNDROOM_SHOWRUNNER_HOST
	) {
		const runtimeRoot = runtimeEnv.MEDIA_STUDIO_RUNTIME_ROOT?.trim() || process.cwd();
		const staticWordmark = join(runtimeRoot, 'static', 'assets', 'soundroom', 'wordmark.png');
		const builtWordmark = join(
			runtimeRoot,
			'build',
			'client',
			'assets',
			'soundroom',
			'wordmark.png'
		);
		path = existsSync(staticWordmark) ? staticWordmark : builtWordmark;
	}
	return path;
}

function brandingContext() {
	const session = readStoredDesktopSession();
	const path = resolveWordmarkLogoPath(process.env, session);
	const font = resolveActiveBrandingFont();
	const fontsById = new Map<string, BrandingFontEntry>(
		listBrandingFonts().map((entry) => [entry.id, entry])
	);
	const videoFonts = readVideoBrandingFonts();
	return {
		session,
		watermark: existsSync(path) ? readFileSync(path) : null,
		font,
		fontsById,
		videoFonts
	};
}

type RenderInput = Pick<
	BrandingReviewRecord,
	'sourceSha256' | 'title' | 'artist' | 'handle' | 'platform' | 'template' | 'contentTags'
>;

function computeRowRenderKey(
	row: RenderInput,
	baseScope: {
		plane: string | null;
		showrunnerDid: string | null;
		siteDid: string | null;
		baseUrl: string | null;
		watermarkSha256: string | null;
	},
	rowFont: BrandingFontEntry | null
): string {
	const scope = {
		...baseScope,
		...(rowFont && rowFont.id !== DEFAULT_BRANDING_FONT_ID ? { fontSha256: rowFont.sha256 } : {})
	};
	const preset = resolveEffectiveBrandingPreset(row);
	const identity = {
		sourceSha256: row.sourceSha256,
		title: row.title,
		artist: row.artist,
		handle: row.handle,
		platform: row.platform,
		template: row.template,
		contentTags: [...(row.contentTags ?? [])].sort(),
		preset,
		renderSpec: BRANDING_RENDER_VERSION
	};
	return createHash('sha256').update(JSON.stringify({ scope, identity })).digest('hex');
}

// A review decision changes authorization, never the pixels of an existing preview.
// Each video keeps the renderKey of the font it was rendered with (so switching the
// global font picker for your next video never wipes out previously branded clips).
function renderKeys(
	rows: RenderInput[],
	context = brandingContext(),
	options: { forceActiveFont?: boolean } = {}
) {
	const { session, watermark, font, fontsById, videoFonts } = context;
	const baseScope = {
		plane: session?.plane ?? null,
		showrunnerDid: session?.showrunnerDid ?? null,
		siteDid: session?.siteDid ?? null,
		baseUrl: session?.showrunnerBaseUrl?.trim() || process.env.SHOWRUNNER_BASE_URL?.trim() || null,
		watermarkSha256: watermark ? createHash('sha256').update(watermark).digest('hex') : null
	};
	return new Map(
		rows.map((row) => {
			const pinnedId = options.forceActiveFont ? font?.id : videoFonts[row.sourceSha256];
			const rowFont = pinnedId ? (fontsById.get(pinnedId) ?? null) : null;
			return [row.sourceSha256, computeRowRenderKey(row, baseScope, rowFont)] as const;
		})
	);
}

function renderKeyCandidates(
	rows: RenderInput[],
	context = brandingContext()
): Map<string, Set<string>> {
	const { session, watermark, font, fontsById, videoFonts } = context;
	const baseScope = {
		plane: session?.plane ?? null,
		showrunnerDid: session?.showrunnerDid ?? null,
		siteDid: session?.siteDid ?? null,
		baseUrl: session?.showrunnerBaseUrl?.trim() || process.env.SHOWRUNNER_BASE_URL?.trim() || null,
		watermarkSha256: watermark ? createHash('sha256').update(watermark).digest('hex') : null
	};
	const out = new Map<string, Set<string>>();
	for (const row of rows) {
		const set = new Set<string>();
		const pinnedId = videoFonts[row.sourceSha256];
		if (pinnedId) {
			const pinnedFont = fontsById.get(pinnedId) ?? null;
			set.add(computeRowRenderKey(row, baseScope, pinnedFont));
		} else {
			// Backward compatibility for clips rendered before per-video font pinning:
			// accept either the current active font or the default font render.
			if (font) set.add(computeRowRenderKey(row, baseScope, font));
			set.add(computeRowRenderKey(row, baseScope, null));
		}
		out.set(row.sourceSha256, set);
	}
	return out;
}

interface RenderOutput {
	sourceSha256: string;
	renderKey: string;
	status: string;
	outputFile: string;
	sha256: string;
}

// Polling the review desk must not hash every gigabyte-sized master on each refresh
// or after an app restart. Persist exact (dev:ino:size:mtimeMs:ctimeMs:sha256) stamps
// locally beside branding-reviews.db. Delivery independently rehashes before publishing.
const verifiedMasters = new Map<string, string>();
let verifiedMastersLoadedPath: string | null = null;
let verifiedMastersDirty = false;
// Per-job completed output index keyed by local job metadata stat stamps (avoids re-hashing
// 327+ manifest.json/results.json files and SMB outDir lstatSync calls on every review poll).
const completedJobOutputsCache = new Map<
	string,
	{ sig: string; outDir: string; outputs: RenderOutput[] }
>();

function verifiedMastersCachePath(): string {
	const hashCache = process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE?.trim();
	if (hashCache) return `${hashCache}.verified-masters.json`;
	return join(dirname(resolveBrandingDatabasePath()), 'verified-masters-v1.json');
}

function ensureVerifiedMastersLoaded(): void {
	const cachePath = verifiedMastersCachePath();
	if (verifiedMastersLoadedPath === cachePath) return;
	verifiedMasters.clear();
	verifiedMastersLoadedPath = cachePath;
	verifiedMastersDirty = false;
	try {
		const st = lstatSync(cachePath);
		if (!st.isFile() || st.isSymbolicLink() || st.size > 8 * 1024 * 1024) return;
		const parsed = JSON.parse(readFileSync(cachePath, 'utf8')) as Record<string, unknown>;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			let loaded = 0;
			for (const [k, v] of Object.entries(parsed)) {
				if (loaded >= 4096) break;
				if (typeof v === 'string' && /^[\d.:]+:[a-f0-9]{64}$/u.test(v)) {
					verifiedMasters.set(k, v);
					loaded += 1;
				}
			}
		}
	} catch {
		// Derived cache; ignore missing, symlinked, or corrupt cache
	}
}

function flushVerifiedMastersCache(): void {
	if (!verifiedMastersDirty || !verifiedMastersLoadedPath) return;
	try {
		mkdirSync(dirname(verifiedMastersLoadedPath), { recursive: true });
		try {
			if (lstatSync(verifiedMastersLoadedPath).isSymbolicLink()) return;
		} catch {
			// ENOENT is fine
		}
		const obj: Record<string, string> = {};
		for (const [k, v] of verifiedMasters.entries()) obj[k] = v;
		writeJsonAtomicSync(verifiedMastersLoadedPath, obj, 0o600);
		verifiedMastersDirty = false;
	} catch {
		// Never fail inventory on cache persistence errors
	}
}

function matchesMaster(
	output: RenderOutput,
	outDir: string,
	options: { forceLiveHash?: boolean } = {}
): boolean {
	const file = output.outputFile;
	if (!file || !output.sha256 || join(outDir, basename(file)) !== file) return false;
	const stat = lstatSync(file);
	if (!stat.isFile() || stat.size === 0) return false;
	ensureVerifiedMastersLoaded();
	const stamp = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs, output.sha256].join(
		':'
	);
	if (!options.forceLiveHash && verifiedMasters.get(file) === stamp) return true;
	if (sha256FileSync(file) !== output.sha256) return false;
	if (verifiedMasters.size >= 4096) {
		const oldest = verifiedMasters.keys().next().value;
		if (oldest !== undefined) verifiedMasters.delete(oldest);
	}
	verifiedMasters.set(file, stamp);
	verifiedMastersDirty = true;
	return true;
}

function completedOutputs(job: RebrandJob, dir: string, root: string) {
	const outputs: RenderOutput[] = [];
	if (
		job.status !== 'completed' &&
		job.status !== 'completed_with_errors' &&
		job.status !== 'running'
	)
		return [];
	if (
		job.outDir !== join(root, `_branded_curated_${job.id.slice(6)}`) ||
		!lstatSync(job.outDir).isDirectory()
	)
		return [];
	const outcome = workerOutcome(job, dir, outputs);
	if (outcome?.status !== 'completed' && outcome?.status !== 'completed_with_errors') return [];
	return outputs.filter((o) => o.status === 'branded' || o.status === 'already_branded');
}

function localStatSig(filePath: string): string {
	try {
		const st = lstatSync(filePath);
		return st.isFile() ? `${st.size}:${st.mtimeMs}` : 'nonfile';
	} catch {
		return 'missing';
	}
}

function cachedCompletedJobOutputs(
	dir: string,
	root: string
): { outDir: string; outputs: RenderOutput[] } | null {
	const jobFile = join(dir, 'job.json');
	const sig = [
		root,
		localStatSig(jobFile),
		localStatSig(join(dir, 'manifest.json')),
		localStatSig(join(dir, 'results.json')),
		localStatSig(join(dir, 'worker-exit.json'))
	].join('|');
	const hit = completedJobOutputsCache.get(dir);
	if (hit && hit.sig === sig) {
		return { outDir: hit.outDir, outputs: hit.outputs };
	}
	const job: RebrandJob = JSON.parse(readFileSync(jobFile, 'utf8'));
	const outputs = completedOutputs(job, dir, root);
	if (completedJobOutputsCache.size >= 2048) {
		const oldest = completedJobOutputsCache.keys().next().value;
		if (oldest !== undefined) completedJobOutputsCache.delete(oldest);
	}
	// Only cache terminal completed/failed/empty jobs so active running jobs always re-probe live
	if (job.status !== 'running') {
		completedJobOutputsCache.set(dir, { sig, outDir: job.outDir, outputs });
	}
	return { outDir: job.outDir, outputs };
}

function reviewedOutputs(
	root: string,
	keys: Map<string, string | Set<string>>,
	options: { forceLiveHash?: boolean } = {}
) {
	const matches = new Map<string, RenderOutput>();
	const jobs = jobsRoot();
	if (!keys.size || !existsSync(jobs)) return matches;
	try {
		for (const name of readdirSync(jobs).sort().reverse()) {
			if (matches.size === keys.size) break;
			if (!name.startsWith('brand-')) continue;
			try {
				const dir = join(jobs, name);
				const resolved = cachedCompletedJobOutputs(dir, root);
				if (!resolved || resolved.outputs.length === 0) continue;
				for (const output of resolved.outputs) {
					if (!output.renderKey || matches.has(output.sourceSha256)) continue;
					const expected = keys.get(output.sourceSha256);
					const keyMatches =
						typeof expected === 'string'
							? expected === output.renderKey
							: expected instanceof Set
								? expected.has(output.renderKey)
								: false;
					if (!keyMatches) continue;
					if (matchesMaster(output, resolved.outDir, options)) {
						matches.set(output.sourceSha256, output);
					}
				}
			} catch {
				// Never substitute an unverified file when a job is malformed or a volume disappears.
			}
		}
	} finally {
		flushVerifiedMastersCache();
	}
	return matches;
}

function findReplayableRebrandJob(requestKey: string, intakeRoot: string): RebrandJob | null {
	const root = jobsRoot();
	if (!existsSync(root)) return null;
	const candidates: RebrandJob[] = [];
	for (const name of readdirSync(root)) {
		if (!name.startsWith('brand-')) continue;
		const jobPath = join(root, name, 'job.json');
		if (!existsSync(jobPath)) continue;
		try {
			const job = JSON.parse(readFileSync(jobPath, 'utf8')) as RebrandJob;
			if (
				job.requestKey !== requestKey ||
				job.status === 'failed' ||
				job.status === 'completed_with_errors'
			)
				continue;
			const live = readRebrandJob(job.id);
			if (live.status === 'failed' || live.status === 'completed_with_errors') continue;
			if (live.status === 'completed') {
				const outputs = completedOutputs(job, join(root, name), intakeRoot);
				if (outputs.length !== job.itemCount || !outputs.every((o) => matchesMaster(o, job.outDir)))
					continue;
			}
			candidates.push(live);
		} catch {
			// A malformed job record cannot prove identity; a new job is created.
		}
	}
	return candidates.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
}

function writeJsonAtomic(path: string, value: unknown): string {
	const temp = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
	const payload = `${JSON.stringify(value, null, 2)}\n`;
	writeFileSync(temp, payload, { mode: 0o600 });
	renameSync(temp, path);
	return payload;
}

function writeJobRecord(jobPath: string, job: RebrandJob): void {
	writeJsonAtomic(jobPath, job);
}

function workerRun(job: RebrandJob): string {
	// The PID is not identity. Studio may record it after the worker has exited.
	return createHash('sha256')
		.update(
			JSON.stringify([
				job.id,
				job.startedAt,
				job.requestKey,
				job.itemCount,
				job.outDir,
				job.manifestPath,
				job.manifestSha256,
				job.resultsPath
			])
		)
		.digest('hex');
}

// Inspect only local, regular files. Keep the parent's receipt intact and
// never use elapsed time, counters alone or a persisted PID to infer exit.
function workerOutcome(
	job: RebrandJob,
	dir: string,
	outputs?: RenderOutput[]
): Partial<RebrandJob> | null {
	if ((!outputs && job.status !== 'running') || !job.manifestSha256) return null;
	try {
		const receipt = join(dir, 'worker-exit.json');
		if (
			job.id !== basename(dir) ||
			job.manifestPath !== join(dir, 'manifest.json') ||
			job.resultsPath !== join(dir, 'results.json') ||
			!lstatSync(dir).isDirectory() ||
			!lstatSync(join(dir, 'job.json')).isFile() ||
			!lstatSync(receipt).isFile()
		)
			return null;
		const proof = JSON.parse(readFileSync(receipt, 'utf8'));
		const { exitCode, completedAt, finished } = proof;
		if (
			proof.run !== workerRun(job) ||
			proof.manifestSha256 !== job.manifestSha256 ||
			!Number.isInteger(exitCode) ||
			exitCode < 0 ||
			exitCode > 255 ||
			typeof finished !== 'boolean' ||
			typeof completedAt !== 'string' ||
			!(Date.parse(completedAt) >= Date.parse(job.startedAt)) ||
			!lstatSync(job.manifestPath).isFile() ||
			createHash('sha256').update(readFileSync(job.manifestPath)).digest('hex') !==
				job.manifestSha256
		)
			return null;

		const resultsFile = lstatSync(job.resultsPath, { throwIfNoEntry: false });
		if (resultsFile && !resultsFile.isFile()) return null;
		const bytes = resultsFile ? readFileSync(job.resultsPath) : null;
		const digest = bytes && createHash('sha256').update(bytes).digest('hex');
		if (digest !== proof.resultsSha256) return null;
		if (!finished) {
			return exitCode === 0
				? null
				: { status: 'failed', completedAt, error: `branding_job_exited: ${exitCode}` };
		}
		if (!bytes) return null;
		const { ok, failed, results, renderVersion } = JSON.parse(bytes.toString('utf8'));
		// A stale bundled worker can receive a new manifest. Its report remains
		// historical evidence but cannot promote those files for review or replay.
		if (outputs && renderVersion !== BRANDING_RENDER_VERSION) return null;
		if (
			!Number.isSafeInteger(ok) ||
			ok < 0 ||
			!Number.isSafeInteger(failed) ||
			failed < 0 ||
			ok + failed !== job.itemCount ||
			!Array.isArray(results) ||
			results.length !== job.itemCount ||
			exitCode !== (failed ? 1 : 0)
		)
			return null;
		if (outputs) {
			for (const entry of results) {
				if (entry?.status === 'branded' || entry?.status === 'already_branded') {
					outputs.push(entry);
				}
			}
		}
		return {
			status: failed ? (ok ? 'completed_with_errors' : 'failed') : 'completed',
			completedAt,
			...(failed ? { error: `branding_job_partial: ${ok} succeeded, ${failed} failed` } : {})
		};
	} catch {
		return null;
	}
}

function persistJobOutcome(
	jobPath: string,
	patch: Partial<RebrandJob>,
	onlyIfRunning = false
): void {
	let current: RebrandJob;
	try {
		current = JSON.parse(readFileSync(jobPath, 'utf8')) as RebrandJob;
	} catch {
		logger.warn('branding_job_record_unreadable', { jobPath });
		return;
	}
	if (onlyIfRunning && current.status !== 'running') return;
	writeJobRecord(jobPath, { ...current, ...patch });
}

const DEFAULT_MIN_FREE_DISK_BYTES = Math.round(1.5 * 1024 * 1024 * 1024);

function resolveMinFreeDiskBytes(): number {
	const raw = process.env.MEDIA_STUDIO_MIN_FREE_DISK_BYTES?.trim();
	if (raw !== undefined && raw !== '') {
		const parsed = Number(raw);
		if (Number.isFinite(parsed) && parsed >= 0) return parsed;
	}
	return DEFAULT_MIN_FREE_DISK_BYTES;
}

export function getAvailableDiskBytes(targetPath: string): number | null {
	try {
		const stats = statfsSync(targetPath);
		const bytes = Number(stats.bavail) * Number(stats.bsize);
		return Number.isFinite(bytes) && bytes >= 0 ? bytes : null;
	} catch {
		return null;
	}
}

/**
 * @deprecated Compatibility guard. Matching filenames, nonzero size and even
 * a successful batch do not prove that an older master is safe to discard.
 * Leave reclamation to disk hygiene with independent verification.
 */
export function pruneSupersededBrandedOutputs(
	root: string,
	activeOutDirs: Iterable<string> = []
): { removedFiles: number; removedDirs: number; reclaimedBytes: number } {
	void root;
	void activeOutDirs;
	return { removedFiles: 0, removedDirs: 0, reclaimedBytes: 0 };
}

function protectedPath(value: unknown): string {
	if (typeof value !== 'string' || !isAbsolute(value) || value.includes('\0')) {
		throw new Error('branding_job_protection_unverified');
	}
	return resolve(value);
}

// Cleanup needs local paths and a complete inventory. The public list projects
// basenames and skips unreadable records, either of which would lose protection.
function unresolvedRebrandJobs(): RebrandJob[] {
	const root = jobsRoot();
	if (!lstatSync(root, { throwIfNoEntry: false })) return [];
	const jobs: RebrandJob[] = [];
	for (const entry of readdirSync(root, { withFileTypes: true })) {
		if (!entry.name.startsWith('brand-')) continue;
		const path = join(root, entry.name, 'job.json');
		if (!entry.isDirectory() || !lstatSync(path).isFile()) {
			throw new Error('branding_job_protection_unverified');
		}
		const job = JSON.parse(readFileSync(path, 'utf8')) as RebrandJob;
		if (job?.id !== entry.name) throw new Error('branding_job_protection_unverified');
		// Older reads could write this failure without observing an exit.
		const interrupted = job.status === 'failed' && job.error === 'branding_job_interrupted';
		// Retain failures and partial outputs. Only a verified full completion
		// can release the extra protection on an orphaned batch.
		if (workerOutcome(job, join(root, entry.name))?.status === 'completed') continue;
		if (job.status === 'running' || interrupted) jobs.push(job);
		else if (!['completed', 'completed_with_errors', 'failed'].includes(job.status)) {
			throw new Error('branding_job_protection_unverified');
		}
	}
	return jobs;
}

/** A partial set is unsafe. Callers must skip the sweep if collection fails. */
export function getActiveRebrandProtectedPaths(): string[] {
	const paths = new Set<string>();
	try {
		for (const job of unresolvedRebrandJobs()) {
			const manifest = join(jobsRoot(), job.id, 'manifest.json');
			if (job.manifestPath !== manifest || !lstatSync(manifest).isFile()) {
				throw new Error('branding_job_manifest_invalid');
			}
			const parsed = JSON.parse(readFileSync(manifest, 'utf8'));
			const items = Array.isArray(parsed) ? parsed : parsed?.items;
			if (!Array.isArray(items) || !items.length || items.length !== job.itemCount) {
				throw new Error('branding_job_items_invalid');
			}
			for (const item of items) {
				const source = Array.isArray(parsed) ? item?.source : item?.sourcePath;
				paths.add(protectedPath(source));
				if (item.outputPath !== undefined) paths.add(protectedPath(item.outputPath));
			}
			// The current worker chooses output names at render time. Protect the
			// directory even before creation and the files already visible to eviction.
			const outDir = protectedPath(job.outDir);
			paths.add(outDir);
			const output = lstatSync(outDir, { throwIfNoEntry: false });
			if (output) {
				if (!output.isDirectory()) throw new Error('branding_job_output_invalid');
				for (const name of readdirSync(outDir)) paths.add(join(outDir, name));
			}
		}
	} catch {
		throw new Error('branding_job_protection_unverified');
	}
	return [...paths];
}

export function startRebrandJob(
	runtime: Record<string, unknown> = {},
	sourceShas?: string[],
	options: { includeNeedsCorrection?: boolean; includePending?: boolean } = {}
): RebrandJob {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const store = brandingStore();
	if (
		sourceShas !== undefined &&
		(sourceShas.length === 0 || sourceShas.some((sha) => !/^[a-f0-9]{64}$/u.test(sha)))
	) {
		throw new BrandingReviewError(
			'branding_selection_invalid',
			'Select one or more valid video files.',
			400
		);
	}
	const selected = sourceShas?.length
		? [...new Set(sourceShas)]
				.map((sha) => store.get(sha))
				.filter((row): row is BrandingReviewRecord => Boolean(row))
		: store.list();
	if (sourceShas && selected.length !== new Set(sourceShas).size) {
		throw new BrandingReviewError(
			'branding_selection_changed',
			'A selected label is missing. Refresh the queue before rendering.',
			409
		);
	}
	const eligibleByDecision = selected.filter(
		(row) =>
			row.decision === 'approved' ||
			(options.includePending === true && row.decision === 'pending') ||
			(options.includeNeedsCorrection === true && row.decision === 'needs_correction')
	);
	// Hard handle gate: never burn a branded lower-third missing the creator's social handle
	const approved = eligibleByDecision.filter((row) => Boolean(row.handle?.trim()));
	if (!approved.length) {
		if (eligibleByDecision.length > 0) {
			throw new BrandingReviewError(
				'branding_handle_required',
				'Cannot render branded videos without a creator social handle. Add verified handles first.',
				422
			);
		}
		throw new BrandingReviewError(
			'no_approved_branding',
			'Approve at least one research-reviewed label before re-branding.',
			422
		);
	}
	// Approval does not outlive the research that justified it: a row approved
	// while verified can be re-validated to unverified/unavailable. Re-assert
	// the gate at job start so stale approval cannot reach the batch.
	const ineligible = approved.filter((row) => !APPROVAL_RESEARCH_STATUSES.has(row.researchStatus));
	if (ineligible.length > 0) {
		throw new BrandingReviewError(
			'branding_research_validation_required',
			'Re-validate every approved label with SIGNAL before re-branding',
			422
		);
	}
	// Approval does not outlive the boundary either: a source that sits outside
	// the configured media roots must never reach the batch manifest. Containment
	// is checked against the same path the child opens, and only the canonical
	// realpath is allowed downstream — the raw stored string is never written to
	// the manifest (a relative path resolves against the child's cwd, and an
	// absolute path skips symlink canonicalisation).
	// Batch isolation: when multiple approved clips are queued, skip any single
	// missing/outside-root clip with a warning instead of aborting healthy siblings.
	const originals = eligibleOriginals(root);
	const canonicalSources = new Map<string, string>();
	const validApproved: BrandingReviewRecord[] = [];
	const skippedOutsideRoots: BrandingReviewRecord[] = [];
	const skippedIneligible: BrandingReviewRecord[] = [];
	for (const row of approved) {
		let candidate = isAbsolute(row.sourcePath) ? row.sourcePath : resolve(root, row.sourcePath);
		let containment = checkContainment(candidate, mediaRoots.roots);
		const livePath = originals?.get(row.sourceSha256);
		if (
			livePath &&
			existsSync(livePath) &&
			(!containment.allowed ||
				!containment.canonical ||
				!existsSync(containment.canonical) ||
				containment.canonical.normalize('NFC') !== livePath.normalize('NFC'))
		) {
			candidate = livePath;
			containment = checkContainment(candidate, mediaRoots.roots);
		}
		if (!containment.allowed || !containment.canonical || !existsSync(containment.canonical)) {
			skippedOutsideRoots.push(row);
			continue;
		}
		if (sourceShas === undefined) {
			try {
				requireEligible(originals, row.sourceSha256, containment.canonical);
			} catch (err) {
				if (err instanceof BrandingReviewError && err.code === 'branding_ineligible_source') {
					skippedIneligible.push(row);
					continue;
				}
				throw err;
			}
		} else {
			requireEligible(originals, row.sourceSha256, containment.canonical);
		}
		canonicalSources.set(row.sourceSha256, containment.canonical);
		validApproved.push(row);
	}
	if (validApproved.length === 0) {
		if (skippedIneligible.length > 0 && skippedOutsideRoots.length === 0) {
			throw new BrandingReviewError(
				'branding_ineligible_source',
				'This file is outside the current video queue. OCME remains preview only. Refresh Brand & Label to see eligible originals.',
				422
			);
		}
		const outside = skippedOutsideRoots[0];
		throw new BrandingReviewError(
			'branding_source_outside_media_roots',
			`The branding source is outside the media roots: ${outside?.sourcePath ?? 'unknown'}`,
			422
		);
	}
	if (skippedIneligible.length > 0) {
		logger.warn('branding_batch_skipped_ineligible_sources', {
			skippedCount: skippedIneligible.length,
			remainingCount: validApproved.length,
			skippedPaths: skippedIneligible
				.slice(0, 5)
				.map((r) => r.sourcePath)
				.join(', ')
		});
	}
	if (skippedOutsideRoots.length > 0) {
		logger.warn('branding_batch_skipped_missing_or_outside_sources', {
			skippedCount: skippedOutsideRoots.length,
			remainingCount: validApproved.length,
			skippedPaths: skippedOutsideRoots
				.slice(0, 5)
				.map((r) => r.sourcePath)
				.join(', ')
		});
	}
	// Clear confirmed-dead orphaned running jobs from prior Studio runs before
	// checking idempotency replay so a crashed worker never replays forever.
	reapStalledRebrandJobs();
	// Snapshot once so a logo edit between replay lookup and worker startup
	// cannot change the artwork rendered under this key.
	const context = brandingContext();
	const { watermark, font } = context;
	if (font) {
		setVideoBrandingFonts(
			validApproved.map((row) => row.sourceSha256),
			font.id
		);
	}
	const keys = renderKeys(validApproved, context, { forceActiveFont: true });
	const requestKey = createHash('sha256')
		.update(JSON.stringify([...keys.values()].sort()))
		.digest('hex');
	const replay = findReplayableRebrandJob(requestKey, root);
	if (replay) return replay;

	// Never reclaim previous renders to make room for a new, unverified batch.
	const minFreeBytes = resolveMinFreeDiskBytes();
	if (minFreeBytes > 0) {
		const available = getAvailableDiskBytes(root);
		if (available === null) {
			throw new BrandingReviewError(
				'insufficient_disk_space',
				'Cannot verify free disk space for branding. Check the media volume and retry.',
				507
			);
		}
		if (available < minFreeBytes) {
			const availGib = (available / 1024 ** 3).toFixed(2);
			const reqGib = (minFreeBytes / 1024 ** 3).toFixed(2);
			throw new BrandingReviewError(
				'insufficient_disk_space',
				`Insufficient free disk space to start branding render (${availGib} GiB free; at least ${reqGib} GiB required). Free disk space and retry.`,
				507
			);
		}
	}

	const id = safeJobId();
	const dir = join(jobsRoot(), id);
	mkdirSync(jobsRoot(), { recursive: true });
	mkdirSync(dir); // Never inherit evidence from an existing job directory.
	const watermarkPath = watermark ? join(dir, 'brand-watermark.png') : '';
	if (watermark) writeFileSync(watermarkPath, watermark, { mode: 0o600, flag: 'wx' });
	const manifestPath = join(dir, 'manifest.json');
	const resultsPath = join(dir, 'results.json');
	const logPath = join(dir, 'brand.log');
	const jobPath = join(dir, 'job.json');
	const outDir = join(root, `_branded_curated_${id.slice(6)}`);
	const entries = validApproved
		.map((row) => {
			const canonicalSource = canonicalSources.get(row.sourceSha256);
			if (!canonicalSource) {
				throw new BrandingReviewError(
					'branding_source_outside_media_roots',
					`The branding source has no contained canonical path: ${row.sourcePath}`,
					422
				);
			}
			// Preserve the operator's exact saved attribution text verbatim (supporting
			// single or multiple handles across platforms or lines) instead of stripping
			// and re-synthesizing prefixes.
			const verbatimHandle = row.handle.trim();
			const firstPlatform = verbatimHandle.match(
				/^(X|IG|YT|TikTok|Suno|Udio|YouTube|Instagram|Spotify|FB):/u
			);
			const resolvedPlatform = firstPlatform ? firstPlatform[1] : row.platform || 'X';
			return {
				source: canonicalSource,
				sourceSha256: row.sourceSha256,
				renderKey: keys.get(row.sourceSha256),
				title: row.title,
				creator: row.artist,
				handles: verbatimHandle,
				platform: resolvedPlatform,
				preset: resolveEffectiveBrandingPreset(row)
			};
		})
		.sort((a, b) => a.source.localeCompare(b.source));
	const manifest = writeJsonAtomic(manifestPath, entries);
	const job: RebrandJob = {
		id,
		status: 'running',
		requestKey,
		manifestSha256: createHash('sha256').update(manifest).digest('hex'),
		itemCount: entries.length,
		manifestPath,
		outDir,
		resultsPath,
		logPath,
		startedAt: new Date().toISOString()
	};
	writeJobRecord(jobPath, job);

	const logFd = openSync(logPath, 'a');
	const runtimeRoot = process.env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const bundledWorker = runtimeRoot
		? join(runtimeRoot, 'workers', 'brand-showrunner-batch.mjs')
		: null;
	const useBundledWorker = Boolean(bundledWorker && existsSync(bundledWorker));
	const childCommand = useBundledWorker ? process.execPath : 'pnpm';
	const childArgs = useBundledWorker
		? [bundledWorker!, '--manifest', manifestPath, '--out', outDir, '--results', resultsPath]
		: [
				'exec',
				'tsx',
				'scripts/brand-showrunner-batch.mjs',
				'--manifest',
				manifestPath,
				'--out',
				outDir,
				'--results',
				resultsPath
			];
	childArgs.push('--studio-run', workerRun(job));
	activeRebrandJobIds.add(id);
	const child = spawn(childCommand, childArgs, {
		cwd: useBundledWorker ? runtimeRoot! : process.cwd(),
		detached: true,
		stdio: ['ignore', logFd, logFd],
		env: {
			...process.env,
			SHOWRUNNER_WATERMARK_LOGO_PATH: watermarkPath,
			SHOWRUNNER_BRANDING_FONT_PATH: font?.filePath ?? ''
		}
	});
	if (typeof child.pid === 'number') {
		job.pid = child.pid;
		writeJobRecord(jobPath, job);
	}
	child.on('error', (error) => {
		activeRebrandJobIds.delete(id);
		persistJobOutcome(jobPath, {
			status: 'failed',
			completedAt: new Date().toISOString(),
			error: `branding_job_spawn_failed: ${error.message}`
		});
		notifyRebrandJobCompleted(id);
	});
	child.on('exit', (code, signal) => {
		activeRebrandJobIds.delete(id);
		if (code === 0 && !signal) {
			persistJobOutcome(
				jobPath,
				{ status: 'completed', completedAt: new Date().toISOString() },
				true
			);
			const promoted = promoteRebrandedCorrections(resultsPath);
			if (promoted > 0) {
				logger.info('branding_needs_correction_auto_promoted', { jobId: id, promoted });
			}
			notifyRebrandJobCompleted(id);
			return;
		}

		// Report partial successes without treating their outputs as replacements.
		let partialOk = 0;
		let partialFailed = 0;
		if (existsSync(resultsPath)) {
			try {
				const parsed = JSON.parse(readFileSync(resultsPath, 'utf8')) as {
					ok?: number;
					failed?: number;
				};
				partialOk = Number(parsed.ok ?? 0);
				partialFailed = Number(parsed.failed ?? 0);
			} catch {
				// Ignore unreadable results.json
			}
		}

		const finalStatus: RebrandJob['status'] =
			!signal && partialOk > 0 && partialFailed > 0 ? 'completed_with_errors' : 'failed';
		persistJobOutcome(
			jobPath,
			{
				status: finalStatus,
				completedAt: new Date().toISOString(),
				error: signal
					? `branding_job_signaled: ${signal}`
					: finalStatus === 'completed_with_errors'
						? `branding_job_partial: ${partialOk} succeeded, ${partialFailed} failed`
						: `branding_job_exited: ${code ?? 'unknown'}`
			},
			true
		);
		notifyRebrandJobCompleted(id);
	});
	child.unref();
	closeSync(logFd);
	return projectRebrandJob(job);
}

export function readRebrandJob(id: string): RebrandJob {
	if (!/^[a-z0-9-]+$/i.test(id)) throw new Error('branding_job_id_invalid');
	const dir = join(jobsRoot(), id);
	const jobPath = join(dir, 'job.json');
	if (!existsSync(jobPath)) throw new Error('branding_job_not_found');
	const job = JSON.parse(readFileSync(jobPath, 'utf8')) as RebrandJob;
	const recordedStatus = job.status;
	const resultsPath = join(dir, 'results.json');
	if (existsSync(resultsPath)) {
		try {
			const results = JSON.parse(readFileSync(resultsPath, 'utf8')) as {
				ok?: number | boolean;
				failed?: number;
				results?: unknown[];
			};
			const completed = Number(
				results.ok ?? (Array.isArray(results.results) ? results.results.length : 0)
			);
			const failed = Number(results.failed ?? 0);
			job.completed = completed;
			job.failed = failed;
			job.progress = job.itemCount ? Math.min(1, completed / job.itemCount) : 0;
			// Only legacy jobs used per-item progress to project terminal status.
			if (!job.manifestSha256 && failed > 0) {
				if (recordedStatus === 'running' && completed + failed < job.itemCount) {
					job.status = 'running';
					delete job.completedAt;
				} else {
					job.status = completed > 0 ? 'completed_with_errors' : 'failed';
					job.completedAt = statSync(resultsPath).mtime.toISOString();
				}
			} else if (!job.manifestSha256 && completed >= job.itemCount) {
				job.status = 'completed';
				job.completedAt = statSync(resultsPath).mtime.toISOString();
			} else if (recordedStatus === 'running') {
				// Partially-written results while the child still runs are progress,
				// not a verdict. Only a terminal job.json (spawn error/exit) is final.
				job.status = 'running';
				delete job.completedAt;
			}
		} catch {
			// Keep the running state; the log remains the evidence while the result is written.
		}
	}
	try {
		const log = readFileSync(job.logPath, 'utf8');
		job.logTail = log.slice(-2000);
	} catch {
		job.logTail = '';
	}
	const outcome = workerOutcome(job, dir);
	if (outcome) Object.assign(job, outcome);
	return projectRebrandJob(job);
}

export function listRebrandJobs(): RebrandJob[] {
	const root = jobsRoot();
	if (!existsSync(root)) return [];
	return readdirSync(root)
		.filter((name) => /^brand-/.test(name))
		.map((name) => {
			try {
				return readRebrandJob(name);
			} catch {
				// One unreadable job record must not hide the rest of the history.
				return null;
			}
		})
		.filter((job): job is RebrandJob => Boolean(job))
		.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
