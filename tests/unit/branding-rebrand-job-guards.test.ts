// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnState = vi.hoisted(() => ({
	handlers: {} as Record<string, (...args: any[]) => void>,
	spawn: vi.fn()
}));

vi.mock('node:child_process', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:child_process')>()),
	spawn: spawnState.spawn
}));

import {
	brandingStore,
	closeBrandingStore,
	pruneSupersededBrandedOutputs,
	readRebrandJob,
	startRebrandJob
} from '../../src/lib/server/branding-service';
import { BrandingReviewError } from '../../src/lib/server/branding-reviews';

const roots: string[] = [];
let root = '';
let jobsRoot = '';
let sourcePath = '';
let sourceSha256 = '';

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'branding-job-guards-in-'));
	jobsRoot = mkdtempSync(join(tmpdir(), 'branding-job-guards-jobs-'));
	roots.push(root, jobsRoot);
	process.env.MEDIA_STUDIO_BRANDING_DB_PATH = join(root, 'branding.db');
	process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT = jobsRoot;
	process.env.MEDIA_STUDIO_INCOMING_ROOT = root;
	process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'branding-hashes.json');
	sourcePath = join(root, 'clip.mp4');
	writeFileSync(sourcePath, '');
	sourceSha256 = createHash('sha256').update('').digest('hex');
	spawnState.handlers = {};
	spawnState.spawn.mockReset();
	spawnState.spawn.mockImplementation(() => ({
		on(event: string, callback: (...args: any[]) => void) {
			spawnState.handlers[event] = callback;
		},
		unref() {}
	}));
});

afterEach(() => {
	closeBrandingStore();
	delete process.env.MEDIA_STUDIO_BRANDING_DB_PATH;
	delete process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT;
	delete process.env.MEDIA_STUDIO_INCOMING_ROOT;
	delete process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE;
	delete process.env.MEDIA_STUDIO_MIN_FREE_DISK_BYTES;
	for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runtime() {
	return { MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) };
}

function approve(row: { sourcePath: string }) {
	brandingStore().upsert({
		sourceSha256,
		sourcePath: row.sourcePath,
		title: 'Gold Hour',
		artist: 'Blake Brody',
		handle: 'X: @blakebrody',
		decision: 'approved',
		researchStatus: 'verified'
	});
	closeBrandingStore();
}

function readJobJson(id: string) {
	return JSON.parse(readFileSync(join(jobsRoot, id, 'job.json'), 'utf8'));
}

describe('readRebrandJob keeps partial progress running', () => {
	const id = 'brand-20260101000000-abcdef';

	function writeJob(status: 'running' | 'failed' | 'completed') {
		const dir = join(jobsRoot, id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, 'brand.log'), '');
		writeFileSync(
			join(dir, 'job.json'),
			JSON.stringify({
				id,
				status,
				itemCount: 3,
				manifestPath: join(dir, 'manifest.json'),
				outDir: join(root, 'out'),
				resultsPath: join(dir, 'results.json'),
				logPath: join(dir, 'brand.log'),
				startedAt: '2026-01-01T00:00:00.000Z',
				...(status === 'running' ? {} : { completedAt: '2026-01-01T00:00:01.000Z' })
			})
		);
	}

	it('reports running (no completedAt) while results are partial', () => {
		writeJob('running');
		writeFileSync(join(jobsRoot, id, 'results.json'), JSON.stringify({ ok: 1, failed: 0 }));

		const job = readRebrandJob(id);
		expect(job.status).toBe('running');
		expect(job.completedAt).toBeUndefined();
		expect(job.completed).toBe(1);
		expect(job.progress).toBeCloseTo(1 / 3);

		writeFileSync(join(jobsRoot, id, 'results.json'), JSON.stringify({ ok: 3, failed: 0 }));
		const done = readRebrandJob(id);
		expect(done.status).toBe('completed');
		expect(done.completedAt).toBeDefined();
	});

	it('preserves a terminal job.json status when results are partial', () => {
		writeJob('failed');
		writeFileSync(join(jobsRoot, id, 'results.json'), JSON.stringify({ ok: 1, failed: 0 }));

		const job = readRebrandJob(id);
		expect(job.status).toBe('failed');
		expect(job.completedAt).toBe('2026-01-01T00:00:01.000Z');
	});

	it('keeps a running batch running while a partial failure is still in flight', () => {
		writeJob('running');
		writeFileSync(join(jobsRoot, id, 'results.json'), JSON.stringify({ ok: 0, failed: 1 }));

		const job = readRebrandJob(id);
		expect(job.status).toBe('running');
		expect(job.completedAt).toBeUndefined();
		expect(job.failed).toBe(1);
	});

	it('marks a running batch failed once every item is accounted for', () => {
		writeJob('running');
		writeFileSync(join(jobsRoot, id, 'results.json'), JSON.stringify({ ok: 0, failed: 3 }));

		const job = readRebrandJob(id);
		expect(job.status).toBe('failed');
		expect(job.failed).toBe(3);
		expect(job.completedAt).toBeDefined();
	});
});

describe('startRebrandJob re-checks source containment', () => {
	it('refuses an approved source outside the media roots and creates no job', () => {
		const outsideDir = mkdtempSync(join(process.cwd(), '..', '.branding-outside-'));
		roots.push(outsideDir);
		const outsidePath = join(outsideDir, 'clip.mp4');
		writeFileSync(outsidePath, '');
		approve({ sourcePath: outsidePath });

		let thrown: unknown;
		try {
			startRebrandJob(runtime());
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(BrandingReviewError);
		expect((thrown as BrandingReviewError).code).toBe('branding_source_outside_media_roots');
		expect((thrown as BrandingReviewError).status).toBe(422);
		expect((thrown as BrandingReviewError).message).toContain(outsidePath);
		expect(spawnState.spawn).not.toHaveBeenCalled();
		expect(readdirSync(jobsRoot)).toHaveLength(0);
	});

	it('writes the canonical contained path into the manifest for a root-relative source', () => {
		approve({ sourcePath: 'clip.mp4' });
		const started = startRebrandJob(runtime());

		expect(spawnState.spawn).toHaveBeenCalledTimes(1);
		const manifest = JSON.parse(
			readFileSync(join(jobsRoot, started.id, 'manifest.json'), 'utf8')
		) as Array<{ source: string }>;
		expect(manifest).toHaveLength(1);
		expect(manifest[0].source).toBe(realpathSync(sourcePath));
		expect(isAbsolute(manifest[0].source)).toBe(true);
	});
});

describe('startRebrandJob persists the child exit outcome', () => {
	it('marks the job completed when the child exits cleanly', () => {
		approve({ sourcePath });
		const started = startRebrandJob(runtime());

		spawnState.handlers.exit?.(0, null);
		const persisted = readJobJson(started.id);
		expect(persisted.status).toBe('completed');
		expect(typeof persisted.completedAt).toBe('string');
	});

	it('marks the job failed when the child exits non-zero', () => {
		approve({ sourcePath });
		const started = startRebrandJob(runtime());

		spawnState.handlers.exit?.(1, null);
		const persisted = readJobJson(started.id);
		expect(persisted.status).toBe('failed');
		expect(persisted.error).toContain('branding_job_exited');
	});
});

describe('branding disk hygiene and pre-flight free-space guard', () => {
	it('prunes strictly superseded _branded_curated_* files while preserving newest renders, raw originals, and active jobs', () => {
		const rawOriginal = join(root, 'alpha.mp4');
		writeFileSync(rawOriginal, 'raw-original');

		const oldDir = join(root, '_branded_curated_20261201000000-old1');
		const midDir = join(root, '_branded_curated_20261202000000-mid2');
		const newDir = join(root, '_branded_curated_20261203000000-new3');
		const activeDir = join(root, '_branded_curated_20261200000000-active');
		mkdirSync(oldDir, { recursive: true });
		mkdirSync(midDir, { recursive: true });
		mkdirSync(newDir, { recursive: true });
		mkdirSync(activeDir, { recursive: true });

		// alpha rendered in old, mid, and new -> only new should survive
		writeFileSync(join(oldDir, 'alpha__collection-standard.mp4'), 'old-alpha');
		writeFileSync(join(midDir, 'alpha__collection-standard.mp4'), 'mid-alpha');
		writeFileSync(join(newDir, 'alpha__bumper.mp4'), 'new-alpha-bumper');
		// beta rendered only in mid -> must survive!
		writeFileSync(join(midDir, 'beta__collection-standard.mp4'), 'only-beta');
		// zero-byte artifact in oldDir -> removed
		writeFileSync(join(oldDir, 'gamma__collection-standard.mp4'), '');
		// activeDir owned by a running batch -> untouched even if older name
		writeFileSync(join(activeDir, 'alpha__collection-standard.mp4'), 'active-alpha');

		const result = pruneSupersededBrandedOutputs(root, [activeDir]);
		expect(result.removedFiles).toBe(3); // old alpha, mid alpha, zero-byte gamma
		expect(result.removedDirs).toBe(1); // oldDir became empty
		expect(readdirSync(root)).toContain('alpha.mp4');
		expect(readFileSync(rawOriginal, 'utf8')).toBe('raw-original');
		expect(readdirSync(newDir)).toEqual(['alpha__bumper.mp4']);
		expect(readdirSync(midDir)).toEqual(['beta__collection-standard.mp4']);
		expect(readdirSync(activeDir)).toEqual(['alpha__collection-standard.mp4']);
		expect(readdirSync(root)).not.toContain('_branded_curated_20261201000000-old1');
	});

	it('refuses to start a rebrand job with 507 insufficient_disk_space when free space is below floor', () => {
		approve({ sourcePath });
		// Set an impossibly high minimum (1 exabyte) to trigger pre-flight guard deterministically
		process.env.MEDIA_STUDIO_MIN_FREE_DISK_BYTES = String(1e18);

		let thrown: unknown;
		try {
			startRebrandJob(runtime());
		} catch (error) {
			thrown = error;
		}
		expect(thrown).toBeInstanceOf(BrandingReviewError);
		expect((thrown as BrandingReviewError).code).toBe('insufficient_disk_space');
		expect((thrown as BrandingReviewError).status).toBe(507);
		expect(spawnState.spawn).not.toHaveBeenCalled();
	});
});
