// SPDX-License-Identifier: MIT
import {
	closeSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	statfsSync,
	writeFileSync
} from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import Database from 'better-sqlite3';
import { checkContainment, resolveMediaRoots, type MediaRoots } from './media-boundary';
import { annotateBatch, readBatch } from './weekend-review';
import { approvalBlocker } from '../review-queue/branding';
import { logger } from './logger';
import {
	BRANDING_CONTENT_TAGS,
	BRANDING_CONTEXT_FLAGS,
	BRANDING_DECISIONS,
	BRANDING_HANDLE_ERROR_MESSAGE,
	BrandingReviewError,
	isValidBrandingHandle,
	matchesApprovedPreview,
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
	computeContextFlags,
	findBrandedPath,
	missingVideoStream,
	sourceOnRegistryHold,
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
import { readStoredDesktopSession, resolveDesktopIntakeRoot } from './local-showrunner-session';

export interface BrandingReviewItem extends BrandingInventoryItem {
	previewSha256?: string;
	approvalRefresh?: 'legacy' | 'changed';
	weekendPosition?: number;
	weekendChanged?: boolean;
	creditProfile?: string;
	creditSheetName?: string;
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
	weekend?: ReturnType<typeof annotateBatch>;
	weekendError?: string;
	root: string;
	manifestPath: string | null;
	items: BrandingReviewItem[];
	summary: {
		total: number;
		approved: number;
		pending: number;
		needsCorrection: number;
		held: number;
		rejected?: number;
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

export function onRebrandJobCompleted(listener: (job: RebrandJob) => void): () => void {
	rebrandCompletionListeners.add(listener);
	return () => {
		rebrandCompletionListeners.delete(listener);
	};
}

function notifyRebrandJobCompleted(jobId: string): void {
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
		...list,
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
			if (!valid.has(String(tag ?? '').trim().toLowerCase())) {
				throw new BrandingReviewError('branding_content_tag_invalid', `Unknown content tag: ${String(tag)}`);
			}
		}
	}
	if (input.dismissedFlags !== undefined) {
		if (!Array.isArray(input.dismissedFlags)) {
			throw new BrandingReviewError('branding_dismissed_flag_invalid', 'dismissedFlags must be an array');
		}
		const validFlags = new Set<string>(BRANDING_CONTEXT_FLAGS);
		for (const flag of input.dismissedFlags) {
			if (!validFlags.has(String(flag ?? '').trim().toLowerCase())) {
				throw new BrandingReviewError('branding_dismissed_flag_invalid', `Unknown context flag: ${String(flag)}`);
			}
		}
	}
}

/**
 * Atomic compare-and-set. The store's `get` + `upsert` was a TOCTOU: a second
 * writer could change the row between the revision check and the write. This
 * runs the revision check and the write in ONE `BEGIN IMMEDIATE` transaction
 * on the same database file (WAL), so the `updated_at = expected` guard is the
 * write's own WHERE clause. The store remains the reader/projection owner.
 */
function compareAndSetBrandingReview(input: {
	expectedPreviewSha256?: string;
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
}): BrandingReviewRecord {
	assertCasInput(input);
	// Ensure schema migrations (including content_tags_json and dismissed_flags_json) have run before raw CAS SQL.
	brandingStore();
	const db = new Database(resolveBrandingDatabasePath());
	db.pragma('busy_timeout = 5000');
	try {
		const write = db.transaction(() => {
			const current = db
				.prepare(
					'SELECT title, artist, handle, updated_at, research_status, research_json, is_premiere, content_tags_json, dismissed_flags_json FROM branding_reviews WHERE source_sha256 = ?'
				)
				.get(input.sourceSha256) as
				| {
						title: string;
						artist: string;
						handle: string;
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
			if (!current && input.expectedUpdatedAt != null) throw staleReviewError();
			const labelChanged =
				current &&
				(current.title !== input.title.trim() ||
					current.artist !== input.artist.trim() ||
					current.handle !== (input.handle?.trim() ?? ''));
			const researchStatus = labelChanged ? 'pending' : (current?.research_status ?? 'pending');
			if (input.decision === 'approved' && !APPROVAL_RESEARCH_STATUSES.has(researchStatus)) {
				throw new BrandingReviewError(
					'branding_research_validation_required',
					'Validate the label with SIGNAL before approving it',
					422
				);
			}
			let research: string = labelChanged ? '{}' : (current?.research_json ?? '{}');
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
				platform: input.platform?.trim() || 'X',
				template: input.template?.trim() || 'collection-standard',
				decision: input.decision ?? 'pending',
				approved_preview_sha256: input.decision === 'approved' ? input.expectedPreviewSha256 : null,
				note: input.note?.slice(0, 2000) ?? '',
				reviewer_name: input.reviewerName?.trim().slice(0, 120) ?? '',
				research_status: researchStatus,
				research_json: research,
				is_premiere: isPremiereValue,
				content_tags_json: contentTagsValue,
				dismissed_flags_json: dismissedFlagsValue,
				updated_at: nextUpdatedAt(current?.updated_at)
			};
			if (current) {
				const result = db
					.prepare(
						`UPDATE branding_reviews SET
						  source_path = @source_path, title = @title, artist = @artist,
						  handle = @handle, platform = @platform, template = @template,
						  decision = @decision, approved_preview_sha256 = @approved_preview_sha256,
						  note = @note, reviewer_name = @reviewer_name,
						  research_status = @research_status, research_json = @research_json,
						  is_premiere = @is_premiere, content_tags_json = @content_tags_json,
						  dismissed_flags_json = @dismissed_flags_json,
						  updated_at = @updated_at
						 WHERE source_sha256 = @source_sha256 AND updated_at = @expected_updated_at`
					)
					.run({ ...values, expected_updated_at: current.updated_at });
				if (result.changes !== 1) throw staleReviewError();
			} else {
				db.prepare(
					`INSERT INTO branding_reviews (
					  source_sha256, source_path, title, artist, handle, platform, template,
					  decision, approved_preview_sha256, note, reviewer_name, research_status, research_json, is_premiere, content_tags_json, dismissed_flags_json, updated_at
					) VALUES (
					  @source_sha256, @source_path, @title, @artist, @handle, @platform, @template,
					  @decision, @approved_preview_sha256, @note, @reviewer_name, @research_status, @research_json, @is_premiere, @content_tags_json, @dismissed_flags_json, @updated_at
					)`
				).run(values);
			}
		});
		write.immediate();
		const saved = brandingStore().get(input.sourceSha256);
		if (!saved) {
			throw new BrandingReviewError('branding_review_not_saved', 'Review did not persist');
		}
		return saved;
	} finally {
		db.close();
	}
}

export function brandingStore(): BrandingReviewStore {
	if (!storeSingleton) storeSingleton = openBrandingReviewStore();
	return storeSingleton;
}

export function closeBrandingStore(): void {
	storeSingleton?.close();
	storeSingleton = null;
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

// Curated previews have per-output receipts. A basename alone cannot bind a
// preview to the right source, label or preset after a correction or re-render.
interface RenderReceipt {
	outputFile: string;
	source: string;
	sourceSha256?: string;
	status: string;
	creator: string;
	title: string;
	handles: string;
	preset: string;
	sha256?: string;
}

export function previewVerifier() {
	const batches = new Map<string, Map<string, RenderReceipt>>();
	const digests = new Map<string, string>();
	const verify = (
		path: string,
		saved: BrandingReviewRecord,
		verifyBytes = false,
		sourcePath = saved.sourcePath
	): boolean => {
		const batch = /^_branded_curated_(\d{14}-[a-f0-9]{6})$/.exec(basename(dirname(path)));
		if (!batch) return true; // Legacy imports lack a Studio batch receipt.
		const id = batch[1];
		try {
			if (!batches.has(id)) {
				const file = join(jobsRoot(), 'brand-' + id, 'results.json');
				const { results } = JSON.parse(readFileSync(file, 'utf8')) as { results: RenderReceipt[] };
				batches.set(id, new Map(results.map((result) => [result.outputFile, result])));
			}
			const row = batches.get(id)?.get(path);
			if (row?.sha256 && /^[a-f0-9]{64}$/.test(row.sha256)) digests.set(path, row.sha256);
			return Boolean(
				row &&
				['branded', 'already_branded'].includes(row.status) &&
				(row.sourceSha256 ? row.sourceSha256 === saved.sourceSha256 : row.source === sourcePath) &&
				row.title === saved.title &&
				row.creator === saved.artist &&
				row.handles === saved.handle.trim() &&
				row.preset === resolveEffectiveBrandingPreset(saved) &&
				(!verifyBytes || !row.sha256 || sha256FileSync(path) === row.sha256)
			);
		} catch {
			// In-progress, missing or unreadable receipts must wait for a fresh render.
			return false;
		}
	};
	return Object.assign(verify, { digests });
}

// A queue refresh can involve many large files. This cache is for display only.
// Approval, compiler sync and upload always hash the bytes again.
const previewCache = new Map<string, { witness: string; sha256: string }>();
function previewDigestForDisplay(path: string): string | undefined {
	try {
		const stat = lstatSync(path);
		if (!stat.isFile() || !stat.size) return;
		const witness = [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(':');
		const cached = previewCache.get(path);
		if (cached?.witness === witness) return cached.sha256;
		const sha256 = sha256FileSync(path);
		if (previewCache.size >= 1024) previewCache.clear();
		previewCache.set(path, { witness, sha256 });
		return sha256;
	} catch {
		return;
	}
}

function itemFrom(
	inventory: BrandingInventoryItem,
	saved: BrandingReviewRecord | null,
	root?: string,
	verify = previewVerifier()
): BrandingReviewItem {
	const brandedPath =
		inventory.brandedPath ??
		(root && saved?.sourcePath ? findBrandedPath(root, basename(saved.sourcePath)) : null);
	const dismissedFlags = saved?.dismissedFlags ?? [];
	const dismissedSet = new Set<string>(dismissedFlags);
	const contextFlags = computeContextFlags({
		...inventory,
		title: saved?.title ?? inventory.label.title,
		audioCodec: inventory.audioCodec ?? null
	}).filter((flag) => !dismissedSet.has(flag));
	const matched = brandedPath && saved && verify(brandedPath, saved, false, inventory.filePath);
	const receiptSha = brandedPath && matched ? verify.digests.get(brandedPath) : undefined;
	const previewSha256 = brandedPath && (!saved || matched)
		? receiptSha && saved?.decision !== 'approved' ? receiptSha : previewDigestForDisplay(brandedPath)
		: undefined;
	const preview = previewSha256 && (!receiptSha || receiptSha === previewSha256) ? brandedPath : null;
	const staleApproval = saved?.decision === 'approved' &&
		(!preview || !matchesApprovedPreview(saved, previewSha256));
	return {
		...inventory,
		contextFlags,
		brandedPath: preview,
		...(preview ? { previewSha256 } : {}),
		...(staleApproval ? { approvalRefresh: saved.approvedPreviewSha256 ? 'changed' : 'legacy' } : {}),
		label: saved
			? {
					title: saved.title,
					artist: saved.artist,
					handle: saved.handle,
					platform: saved.platform,
					template: saved.template
				}
			: inventory.label,
		saved: Boolean(saved),
		decision: staleApproval ? 'pending' : (saved?.decision ?? 'pending'),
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
	const inventory = scanIncomingVideos(root, { artifactRoot: mediaRoots.artifactRoot });
	const store = brandingStore();
	const verify = previewVerifier();
	const items = inventory.items.map((item) =>
		itemFrom(item, store.get(item.sourceSha256), root, verify)
	);
	const summary = {
		total: items.length,
		approved: items.filter((item) => item.decision === 'approved').length,
		pending: items.filter((item) => item.decision === 'pending').length,
		needsCorrection: items.filter((item) => item.decision === 'needs_correction').length,
		held: items.filter((item) => item.decision === 'held').length,
		rejected: items.filter((item) => item.decision === 'rejected').length,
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
	const result: BrandingReviewList = { root, manifestPath: inventory.manifestPath, items, summary };
	try {
		const batch = readBatch(root, mediaRoots.artifactRoot);
		if (batch) result.weekend = annotateBatch(items, batch);
	} catch {
		result.weekendError =
			'Saved collection unreadable. Check the review batch file before continuing.';
	}
	return result;
}

export function saveBrandingReview(
	runtime: Record<string, unknown>,
	input: {
		expectedPreviewSha256?: string;
		expectedBatchId?: string;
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
	const actualSha256 = sha256FileSync(containment.canonical);
	if (actualSha256 !== input.sourceSha256) {
		throw new BrandingReviewError(
			'branding_source_sha_mismatch',
			'sourceSha256 does not match the current contents of sourcePath; reload the inventory before saving.',
			422
		);
	}
	if (input.decision === 'approved' && !String(input.handle ?? '').trim()) {
		throw new BrandingReviewError(
			'branding_handle_required',
			'Cannot approve a video for broadcast without a verified creator social handle. Add the creator handle first.',
			422
		);
	}
	// Ensure the singleton (and its schema) exists before opening the CAS
	// connection; the CAS itself owns the revision check and the write.
	brandingStore();
	const batchDecision = Boolean(
		input.expectedBatchId && input.decision && input.decision !== 'pending'
	);
	if (input.decision === 'approved' || batchDecision) {
		const current = brandingStore().get(input.sourceSha256);
		if (current && current.updatedAt !== input.expectedUpdatedAt) throw staleReviewError();
		if (!current && batchDecision) throw staleReviewError();
		if (!current || !APPROVAL_RESEARCH_STATUSES.has(current.researchStatus)) {
			throw new BrandingReviewError(
				'branding_research_validation_required',
				'Validate the label with SIGNAL before approving it'
			);
		}
		const root = incomingRoot(mediaRoots);
		const [source] = scanIncomingVideos(root, {
			artifactRoot: mediaRoots.artifactRoot,
			onlyPath: sourcePath
		}).items;
		if (!source || source.sourceSha256 !== input.sourceSha256) {
			throw new BrandingReviewError(
				'branding_source_unavailable',
				'Reload the intake queue before approving.',
				409
			);
		}
		const review = itemFrom(source, current, root);
		if (input.expectedPreviewSha256 && input.expectedPreviewSha256 !== review.previewSha256)
			throw new BrandingReviewError(
				'branding_preview_changed',
				'The preview changed. Watch the new render before deciding.',
				409
			);
		if (input.expectedBatchId) {
			const batch = readBatch(root, mediaRoots.artifactRoot);
			if (batch) annotateBatch([review], batch);
			if (
				batch?.id !== input.expectedBatchId ||
				!review.weekendPosition ||
				review.weekendChanged ||
				review.decision !== 'pending' ||
				!input.expectedPreviewSha256
			)
				throw new BrandingReviewError(
					'batch_stale',
					'The collection or credit evidence changed. Reload and review this clip again.',
					409
				);
		}
		if (input.decision === 'approved') {
			if (!input.expectedPreviewSha256 || !/^[a-f0-9]{64}$/u.test(input.expectedPreviewSha256)) {
				throw new BrandingReviewError(
					'branding_preview_required',
					'Watch the current branded preview and include its SHA-256 when approving.',
					409
				);
			}
			const nextPreset = resolveEffectiveBrandingPreset({
				template: input.template?.trim() || 'collection-standard',
				contentTags: input.contentTags ?? current.contentTags
			});
			if (
				nextPreset !== resolveEffectiveBrandingPreset(current) ||
				!review.brandedPath ||
				!lstatSync(review.brandedPath).isFile() ||
				sha256FileSync(review.brandedPath) !== input.expectedPreviewSha256
			) {
				throw new BrandingReviewError(
					'branding_preview_changed',
					'Render and review a fresh branded preview before approval.',
					409
				);
			}
			const blocker = approvalBlocker(review);
			if (blocker) throw new BrandingReviewError('branding_approval_blocked', blocker);
		} else if (
			!review.brandedPath ||
			sha256FileSync(review.brandedPath) !== input.expectedPreviewSha256
		) {
			throw new BrandingReviewError(
				'branding_preview_changed',
				'The preview changed. Watch the new render before deciding.',
				409
			);
		}
	}
	const saved = compareAndSetBrandingReview({ ...input, sourcePath });
	if (saved.handle.trim()) {
		// Sync single-handle edits to the per-creator registry; leave multi-handle
		// collaboration attributions scoped to this video without polluting solo defaults.
		const singleHandle = saved.handle.trim().match(
			/^(X|IG|YT|TikTok|Suno|Udio):\s*@[A-Za-z0-9_.-]{1,40}$/u
		);
		if (singleHandle) {
			try {
				upsertCreatorAttribution({
					displayName: saved.artist,
					handle: saved.handle.trim(),
					platform: singleHandle[1],
					verificationSource: saved.reviewerName === 'Auto-Pilot' ? 'signal' : 'curator',
					overwriteCurator: saved.reviewerName !== 'Auto-Pilot'
				});
			} catch {
				// Registry sync is best-effort and never blocks a saved label review.
			}
		}
	}
	return saved;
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
				conflictNotes.push(
					`Title updated from intake "${item.label.title}" to "${label.title}".`
				);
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
			const reg = lookupCreatorAttribution({
				artist: label.artist,
				creatorDid: item.creatorDid || undefined
			});
			const handleMatchesRegistry =
				Boolean(reg?.primaryHandle) &&
				Boolean(label.handle.trim()) &&
				reg!.primaryHandle.trim().toLowerCase() === label.handle.trim().toLowerCase();
			if (handleMatchesRegistry) {
				const intakeSourceUrl = item.showrunnerBaseUrl?.trim() || fallbackShowrunnerUrl;
				valid = {
					...valid,
					status: 'needs_review',
					researchStatus: 'registry_attribution_curator_review',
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
						`Matched Creator Attribution Registry (${reg!.primaryHandle}, source: ${reg!.verificationSource}). Compile a SIGNAL dossier for full editorial verification.`
					],
					excerpt:
						valid.excerpt ||
						`Creator Attribution Registry match for ${reg!.displayName} (${reg!.primaryHandle}).`
				};
			}
		}
		if (!saved) {
			// No curator row yet: record the proposal with the research about it.
			store.insertProposal({
				sourceSha256: item.sourceSha256,
				sourcePath: item.filePath,
				title: item.label.title,
				artist: item.label.artist,
				handle: item.label.handle,
				platform: item.label.platform,
				template: item.label.template,
				contentTags: item.suggestedContentTags,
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
			label.title === saved.title &&
			label.artist === saved.artist &&
			label.handle === saved.handle;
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
 * Identity of a re-brand request: the exact approved label rows and their
 * review revisions. Changing an approval or its research status is new work;
 * retrying the same set is a replay.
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

function rebrandRequestKey(rows: BrandingReviewRecord[]): string {
	const identity = rows
		.map((row) => {
			const preset = resolveEffectiveBrandingPreset(row);
			return {
				sourceSha256: row.sourceSha256,
				updatedAt: row.updatedAt,
				decision: row.decision,
				researchStatus: row.researchStatus,
				template: row.template,
				contentTags: [...(row.contentTags ?? [])].sort(),
				renderSpec:
					preset === 'short-episodic'
						? 'aimvs-short-episodic-v1'
						: 'aimvs-collection-standard-v3'
			};
		})
		.sort((a, b) => a.sourceSha256.localeCompare(b.sourceSha256));
	return createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

function findReplayableRebrandJob(requestKey: string): RebrandJob | null {
	const root = jobsRoot();
	if (!existsSync(root)) return null;
	const candidates: RebrandJob[] = [];
	for (const name of readdirSync(root)) {
		if (!name.startsWith('brand-')) continue;
		const jobPath = join(root, name, 'job.json');
		if (!existsSync(jobPath)) continue;
		try {
			const job = JSON.parse(readFileSync(jobPath, 'utf8')) as RebrandJob;
			if (job.requestKey !== requestKey || job.status === 'failed') continue;
			const live = readRebrandJob(job.id);
			if (live.status === 'failed') continue;
			// The projected record only exposes a basename.
			if (live.status === 'completed' && !existsSync(job.outDir)) continue;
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
function workerOutcome(job: RebrandJob, dir: string): Partial<RebrandJob> | null {
	if (job.status !== 'running' || !job.manifestSha256) return null;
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
		const { ok, failed, results } = JSON.parse(bytes.toString('utf8'));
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
	const selected = sourceShas?.length
		? sourceShas
				.map((sha) => store.get(sha))
				.filter((row): row is BrandingReviewRecord => Boolean(row))
		: store.list();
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
	const canonicalSources = new Map<string, string>();
	const validApproved: BrandingReviewRecord[] = [];
	const skippedOutsideRoots: BrandingReviewRecord[] = [];
	let skippedAudio = 0;
	for (const row of approved) {
		const candidate = isAbsolute(row.sourcePath) ? row.sourcePath : resolve(root, row.sourcePath);
		const containment = checkContainment(candidate, mediaRoots.roots);
		if (!containment.allowed || !containment.canonical || !existsSync(containment.canonical)) {
			skippedOutsideRoots.push(row);
			continue;
		}
		if (sourceOnRegistryHold(containment.canonical, row.sourceSha256)) {
			throw new BrandingReviewError(
				'branding_registry_hold',
				'Remove the unavailable Registry source from the render selection.',
				422
			);
		}
		if (missingVideoStream(containment.canonical)) {
			skippedAudio++;
			continue;
		}
		canonicalSources.set(row.sourceSha256, containment.canonical);
		validApproved.push(row);
	}
	if (skippedAudio) {
		if (!validApproved.length) {
			throw new BrandingReviewError(
				'branding_video_required',
				'No video stream. Request the video master or route this source to audio.',
				422
			);
		}
		logger.warn('branding_batch_skipped_missing_video', { skippedCount: skippedAudio });
	}
	if (validApproved.length === 0) {
		const outside = skippedOutsideRoots[0];
		throw new BrandingReviewError(
			'branding_source_outside_media_roots',
			`The branding source is outside the media roots: ${outside?.sourcePath ?? 'unknown'}`,
			422
		);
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
	const requestKey = rebrandRequestKey(validApproved);
	const replay = findReplayableRebrandJob(requestKey);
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
		? [
				bundledWorker!,
				'--manifest',
				manifestPath,
				'--out',
				outDir,
				'--results',
				resultsPath
			]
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
	const explicitWatermark = process.env.SHOWRUNNER_WATERMARK_LOGO_PATH?.trim();
	const dataDirWatermark = join(dirname(resolve(resolveDesktopIntakeRoot())), 'brand-watermark.png');
	const resolvedWatermarkPath =
		explicitWatermark && existsSync(explicitWatermark)
			? explicitWatermark
			: existsSync(dataDirWatermark)
				? dataDirWatermark
				: '';

	const child = spawn(childCommand, childArgs, {
		cwd: useBundledWorker ? runtimeRoot! : process.cwd(),
		detached: true,
		stdio: ['ignore', logFd, logFd],
		env: {
			...process.env,
			...(resolvedWatermarkPath ? { SHOWRUNNER_WATERMARK_LOGO_PATH: resolvedWatermarkPath } : {})
		}
	});
	if (typeof child.pid === 'number') {
		job.pid = child.pid;
		writeJobRecord(jobPath, job);
	}
	child.on('error', (error) => {
		persistJobOutcome(jobPath, {
			status: 'failed',
			completedAt: new Date().toISOString(),
			error: `branding_job_spawn_failed: ${error.message}`
		});
		notifyRebrandJobCompleted(id);
	});
	child.on('exit', (code, signal) => {
		if (code === 0 && !signal) {
			persistJobOutcome(
				jobPath,
				{ status: 'completed', completedAt: new Date().toISOString() },
				true
			);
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
