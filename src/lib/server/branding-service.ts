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
import { basename, join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { checkContainment, resolveMediaRoots, type MediaRoots } from './media-boundary';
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
	const containment = checkContainment(input.sourcePath, mediaRoots.roots);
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
	return store.upsert({
		...input,
		researchStatus: existing?.researchStatus ?? 'pending',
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
	return resolve(process.cwd(), '.media-studio/branding-jobs');
}

function writeJobRecord(jobPath: string, job: RebrandJob): void {
	const temp = `${jobPath}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(job, null, 2)}\n`, { mode: 0o600 });
	renameSync(temp, jobPath);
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
		throw new Error(
			'no_approved_branding: approve at least one research-reviewed label before re-branding'
		);
	}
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
	writeFileSync(manifestPath, `${JSON.stringify(entries, null, 2)}\n`, { mode: 0o600 });
	const job: RebrandJob = {
		id,
		status: 'running',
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
	return job;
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
	return job;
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
				return null;
			}
		})
		.filter((job): job is RebrandJob => Boolean(job))
		.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
}
