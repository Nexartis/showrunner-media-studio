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

vi.mock('node:child_process', () => ({ spawn: spawnState.spawn }));

import {
	brandingStore,
	closeBrandingStore,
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
