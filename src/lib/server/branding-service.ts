// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { checkContainment, resolveMediaRoots, type MediaRoots } from './media-boundary';
import { logger } from './logger';
import {
	BrandingReviewError,
	openBrandingReviewStore,
	type BrandingDecision,
	type BrandingResearchStatus,
	type BrandingReviewRecord,
	type BrandingReviewStore
} from './branding-reviews';
import { scanIncomingVideos, type BrandingInventoryItem } from './branding-inventory';
import {
	createResearchTopic,
	validateLabels,
	type ResearchValidation
} from './research-validation';

export interface BrandingReviewItem extends BrandingInventoryItem {
	saved: boolean;
	decision: BrandingDecision;
	researchStatus: BrandingResearchStatus;
	research: ResearchValidation | null;
	note: string;
	reviewerName: string;
	updatedAt: string | null;
}

export interface BrandingReviewList {
	root: string;
	manifestPath: string | null;
	items: BrandingReviewItem[];
	summary: {
		total: number;
		approved: number;
		pending: number;
		needsCorrection: number;
		held: number;
		verified: number;
		needsReview: number;
		unverified: number;
		unavailable: number;
		test: number;
	};
}

export interface RebrandJob {
	id: string;
	status: 'running' | 'completed' | 'failed';
	/**
	 * Deterministic identity of the approved-label set that produced this job.
	 * A retry of the same set replays the existing job instead of spawning a
	 * second batch (NEE-P-IDEMPOTENT).
	 */
	requestKey?: string;
	itemCount: number;
	manifestPath: string;
	outDir: string;
	resultsPath: string;
	logPath: string;
	startedAt: string;
	completedAt?: string;
	completed?: number;
	failed?: number;
	progress?: number;
	logTail?: string;
	error?: string;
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

export function brandingStore(): BrandingReviewStore {
	if (!storeSingleton) storeSingleton = openBrandingReviewStore();
	return storeSingleton;
}

export function closeBrandingStore(): void {
	storeSingleton?.close();
	storeSingleton = null;
}

function incomingRoot(roots: MediaRoots): string {
	const configured = process.env.MEDIA_STUDIO_INCOMING_ROOT;
	if (configured && configured.trim()) return resolve(configured);
	const candidate = roots.roots.find((root) => {
		const segments = root.split(/[/\\]+/);
		const name = basename(root);
		return !segments.includes('static') && !name.startsWith('_branded');
	});
	return candidate ?? roots.roots[0] ?? process.cwd();
}

function itemFrom(
	inventory: BrandingInventoryItem,
	saved: BrandingReviewRecord | null
): BrandingReviewItem {
	return {
		...inventory,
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
		decision: saved?.decision ?? 'pending',
		researchStatus: saved?.researchStatus ?? 'pending',
		research: (saved?.research as ResearchValidation | undefined) ?? null,
		note: saved?.note ?? '',
		reviewerName: saved?.reviewerName ?? '',
		updatedAt: saved?.updatedAt ?? null
	};
}

export function listBrandingReviews(runtime: Record<string, unknown> = {}): BrandingReviewList {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const inventory = scanIncomingVideos(root);
	const store = brandingStore();
	const items = inventory.items.map((item) => itemFrom(item, store.get(item.sourceSha256)));
	const summary = {
		total: items.length,
		approved: items.filter((item) => item.decision === 'approved').length,
		pending: items.filter((item) => item.decision === 'pending').length,
		needsCorrection: items.filter((item) => item.decision === 'needs_correction').length,
		held: items.filter((item) => item.decision === 'held').length,
		verified: items.filter((item) => item.researchStatus === 'verified').length,
		needsReview: items.filter((item) => item.researchStatus === 'needs_review').length,
		unverified: items.filter((item) => item.researchStatus === 'unverified').length,
		unavailable: items.filter((item) => item.researchStatus === 'unavailable').length,
		test: items.filter((item) => item.isTest).length
	};
	return { root, manifestPath: inventory.manifestPath, items, summary };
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
	const actualSha256 = createHash('sha256')
		.update(readFileSync(containment.canonical))
		.digest('hex');
	if (actualSha256 !== input.sourceSha256) {
		throw new BrandingReviewError(
			'branding_source_sha_mismatch',
			'sourceSha256 does not match the current contents of sourcePath; reload the inventory before saving.',
			422
		);
	}
	const store = brandingStore();
	const existing = store.get(input.sourceSha256);
	if (
		existing &&
		(typeof input.expectedUpdatedAt !== 'string' || input.expectedUpdatedAt !== existing.updatedAt)
	) {
		throw new BrandingReviewError(
			'branding_review_stale',
			'This label changed after you opened it; reload before saving.',
			409
		);
	}
	const researchStatus = existing?.researchStatus ?? 'pending';
	if (input.decision === 'approved' && !APPROVAL_RESEARCH_STATUSES.has(researchStatus)) {
		throw new BrandingReviewError(
			'branding_research_validation_required',
			'Validate the label with SIGNAL before approving it',
			422
		);
	}
	return store.upsert({
		...input,
		researchStatus,
		research: existing?.research ?? {}
	});
}

export async function validateBrandingReviews(
	runtime: Record<string, unknown> = {},
	sourceShas?: string[]
): Promise<BrandingReviewList> {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const inventory = scanIncomingVideos(root);
	const store = brandingStore();
	const selected = inventory.items.filter((item) =>
		sourceShas?.length ? sourceShas.includes(item.sourceSha256) : !item.isTest
	);
	const validations = await validateLabels(
		selected.map((item) => ({
			title: item.label.title,
			artist: item.label.artist,
			handle: item.label.handle
		})),
		6
	);
	selected.forEach((item, index) => {
		const valid = validations[index];
		const saved = store.get(item.sourceSha256);
		store.upsert({
			sourceSha256: item.sourceSha256,
			sourcePath: item.filePath,
			title: saved?.title ?? item.label.title,
			artist: saved?.artist ?? item.label.artist,
			handle: saved?.handle ?? item.label.handle,
			platform: saved?.platform ?? item.label.platform,
			template: saved?.template ?? item.label.template,
			decision: saved?.decision ?? 'pending',
			note: saved?.note ?? '',
			reviewerName: saved?.reviewerName ?? '',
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
function rebrandRequestKey(rows: BrandingReviewRecord[]): string {
	const identity = rows
		.map((row) => ({
			sourceSha256: row.sourceSha256,
			updatedAt: row.updatedAt,
			decision: row.decision,
			researchStatus: row.researchStatus
		}))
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
			candidates.push(readRebrandJob(job.id));
		} catch {
			// A malformed job record cannot prove identity; a new job is created.
		}
	}
	return candidates.sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
}

function writeJsonAtomic(path: string, value: unknown): void {
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
	renameSync(temp, path);
}

function writeJobRecord(jobPath: string, job: RebrandJob): void {
	writeJsonAtomic(jobPath, job);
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

export function startRebrandJob(
	runtime: Record<string, unknown> = {},
	sourceShas?: string[]
): RebrandJob {
	const mediaRoots = resolveMediaRoots(runtime);
	const root = incomingRoot(mediaRoots);
	const store = brandingStore();
	const selected = sourceShas?.length
		? sourceShas
				.map((sha) => store.get(sha))
				.filter((row): row is BrandingReviewRecord => Boolean(row))
		: store.list();
	const approved = selected.filter((row) => row.decision === 'approved');
	if (!approved.length) {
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
	const requestKey = rebrandRequestKey(approved);
	const replay = findReplayableRebrandJob(requestKey);
	if (replay) return replay;
	const id = safeJobId();
	const dir = join(jobsRoot(), id);
	mkdirSync(dir, { recursive: true });
	const manifestPath = join(dir, 'manifest.json');
	const resultsPath = join(dir, 'results.json');
	const logPath = join(dir, 'brand.log');
	const jobPath = join(dir, 'job.json');
	const outDir = join(root, `_branded_curated_${id.slice(6)}`);
	const entries = approved
		.map((row) => ({
			source: row.sourcePath,
			title: row.title,
			creator: row.artist,
			handles: row.handle.replace(/^X:\s*/, '') || '@aimvshow',
			platform: row.platform || 'X',
			preset: 'music-video'
		}))
		.sort((a, b) => a.source.localeCompare(b.source));
	writeJsonAtomic(manifestPath, entries);
	const job: RebrandJob = {
		id,
		status: 'running',
		requestKey,
		itemCount: entries.length,
		manifestPath,
		outDir,
		resultsPath,
		logPath,
		startedAt: new Date().toISOString()
	};
	writeJobRecord(jobPath, job);

	const logFd = openSync(logPath, 'a');
	const child = spawn(
		'pnpm',
		[
			'exec',
			'tsx',
			'scripts/brand-showrunner-batch.mjs',
			'--manifest',
			manifestPath,
			'--out',
			outDir,
			'--results',
			resultsPath
		],
		{
			cwd: process.cwd(),
			detached: true,
			stdio: ['ignore', logFd, logFd]
		}
	);
	child.on('error', (error) => {
		persistJobOutcome(jobPath, {
			status: 'failed',
			completedAt: new Date().toISOString(),
			error: `branding_job_spawn_failed: ${error.message}`
		});
	});
	child.on('exit', (code, signal) => {
		if (code === 0 && !signal) return;
		persistJobOutcome(
			jobPath,
			{
				status: 'failed',
				completedAt: new Date().toISOString(),
				error: signal
					? `branding_job_signaled: ${signal}`
					: `branding_job_exited: ${code ?? 'unknown'}`
			},
			true
		);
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
			job.status = failed === 0 && completed >= job.itemCount ? 'completed' : 'failed';
			job.completedAt = statSync(resultsPath).mtime.toISOString();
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
