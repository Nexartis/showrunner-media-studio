// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	rmSync,
	statfsSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const spawnState = vi.hoisted(() => ({
	handlers: {} as Record<string, (...args: any[]) => void>,
	spawn: vi.fn()
}));

vi.mock('node:fs', async (importOriginal) => {
	const fs = await importOriginal<typeof import('node:fs')>();
	return { ...fs, statfsSync: vi.fn(fs.statfsSync) };
});

vi.mock('node:child_process', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:child_process')>()),
	spawn: spawnState.spawn
}));

import {
	brandingStore,
	closeBrandingStore,
	getActiveRebrandProtectedPaths,
	listRebrandJobs,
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
	vi.unstubAllEnvs();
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

function approve(row: { sourcePath: string }, sha = sourceSha256) {
	brandingStore().upsert({
		sourceSha256: sha,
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

describe('detached worker after Studio exits', () => {
	// Exercise the actual batch CLI without a parent callback or media rendering.
	function detachedRun(mode: 'failure' | 'interrupted' | 'partial' | 'completed') {
		approve({ sourcePath });
		const other = join(root, 'second.mp4');
		if (mode === 'partial') {
			writeFileSync(other, 'other');
			approve({ sourcePath: other }, createHash('sha256').update('other').digest('hex'));
		}
		const { id } = startRebrandJob(runtime());
		const job = readJobJson(id);
		const args = spawnState.spawn.mock.calls[0][1] as string[];
		const options = ['--import', 'tsx'];
		if (mode === 'completed') {
			const [{ preset }] = JSON.parse(readFileSync(job.manifestPath, 'utf8'));
			mkdirSync(job.outDir);
			writeFileSync(join(job.outDir, `clip__${preset}.mp4`), 'fixture');
		} else {
			rmSync(sourcePath);
			if (mode === 'interrupted') {
				// Simulate an abnormal exit before the first progress write.
				options.push('--import', 'data:text/javascript,console.error=()=>process.exit(23)');
			} else if (mode === 'partial') {
				rmSync(other);
				options.push(
					'--import',
					'data:text/javascript,let n=0;console.error=()=>{if(++n===2)process.exit(23)}'
				);
			}
		}
		const result = spawnSync(
			process.execPath,
			[...options, 'scripts/brand-showrunner-batch.mjs', ...args.slice(args.indexOf('--manifest'))],
			{ encoding: 'utf8' }
		);
		expect(result.status, result.stderr).toBe(
			mode === 'completed' ? 0 : mode === 'failure' ? 1 : 23
		);
		if (mode !== 'completed') writeFileSync(sourcePath, '');
		if (mode === 'partial') {
			writeFileSync(other, 'other');
			expect(JSON.parse(readFileSync(job.resultsPath, 'utf8')).results).toHaveLength(1);
		}
		expect(readJobJson(id)).toEqual(job);
		return job;
	}

	it.each(['failure', 'interrupted', 'partial'] as const)(
		'allows retry after verified %s',
		(mode) => {
			const job = detachedRun(mode);
			const signal = vi.spyOn(process, 'kill').mockReturnValue(true);
			try {
				const before = readdirSync(join(jobsRoot, job.id));
				expect(readRebrandJob(job.id).status).toBe('failed');
				expect(listRebrandJobs()[0].status).toBe('failed');
				expect(getActiveRebrandProtectedPaths()).toContain(job.outDir);
				expect(readJobJson(job.id)).toEqual(job);
				expect(readdirSync(join(jobsRoot, job.id))).toEqual(before);
				expect(startRebrandJob(runtime()).id).not.toBe(job.id);
				expect(signal).not.toHaveBeenCalled();
			} finally {
				signal.mockRestore();
			}
		}
	);

	it('replays the verified completion without starting a duplicate batch', () => {
		const job = detachedRun('completed');
		expect(readRebrandJob(job.id).status).toBe('completed');
		expect(startRebrandJob(runtime()).id).toBe(job.id);
		expect(spawnState.spawn).toHaveBeenCalledTimes(1);
		expect(getActiveRebrandProtectedPaths()).toEqual([]);
	});

	it('retains protection on changed manifests, results, launch identity or missing proof', () => {
		const job = detachedRun('failure');
		const dir = join(jobsRoot, job.id);
		for (const [path, substitute] of [
			[job.manifestPath, readFileSync(job.manifestPath, 'utf8') + ' '],
			[job.resultsPath, JSON.stringify({ ok: 1, failed: 0 })],
			[join(dir, 'job.json'), JSON.stringify({ ...job, startedAt: '2026-01-01T00:00:00Z' })],
			[join(dir, 'worker-exit.json'), '{']
		]) {
			const bytes = readFileSync(path);
			writeFileSync(path, substitute);
			expect(readRebrandJob(job.id).status).toBe('running');
			expect(getActiveRebrandProtectedPaths()).toContain(job.outDir);
			writeFileSync(path, bytes);
		}
		rmSync(join(dir, 'worker-exit.json'));
		expect(listRebrandJobs()[0].status).toBe('running');
		expect(startRebrandJob(runtime()).id).toBe(job.id);
	});
});

describe('branding disk hygiene and pre-flight free-space guard', () => {
	function sameLabelCopies() {
		const oldDir = join(root, '_branded_curated_20260101000000-old');
		const newDir = join(root, '_branded_curated_20260102000000-new');
		mkdirSync(oldDir);
		mkdirSync(newDir);
		const original = join(oldDir, 'clip__collection-standard.mp4');
		const growing = join(newDir, 'clip__collection-standard.mp4');
		const empty = join(newDir, 'clip__bumper.mp4');
		writeFileSync(original, 'complete master');
		writeFileSync(growing, 'partial');
		writeFileSync(empty, '');
		return {
			newDir,
			assertUnchanged() {
				expect(readFileSync(original, 'utf8')).toBe('complete master');
				expect(readFileSync(growing, 'utf8')).toBe('partial');
				expect(readFileSync(empty, 'utf8')).toBe('');
			}
		};
	}

	it.each(['0', '1'])(
		'keeps matching files regardless of age or activity (disabled=%s)',
		(mode) => {
			vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', mode);
			const copies = sameLabelCopies();
			for (const dirs of [[copies.newDir], []]) {
				expect(pruneSupersededBrandedOutputs(root, dirs)).toEqual({
					removedFiles: 0,
					removedDirs: 0,
					reclaimedBytes: 0
				});
			}
			copies.assertUnchanged();
		}
	);

	it.each([
		['1', 0, 'completed'],
		['0', 0, 'completed'],
		['0', 1, 'completed_with_errors']
	] as const)(
		'retains old copies and receipts on exit (disabled=%s, code=%i)',
		(mode, code, status) => {
			vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', mode);
			const copies = sameLabelCopies();
			approve({ sourcePath });
			if (code === 1) {
				const other = join(root, 'other.mp4');
				writeFileSync(other, 'other clip');
				approve({ sourcePath: other }, createHash('sha256').update('other clip').digest('hex'));
			}
			const started = startRebrandJob(runtime());
			expect(started.itemCount).toBe(1 + code);
			const receipt = join(jobsRoot, started.id, 'results.json');
			const evidence = JSON.stringify({ ok: 1, failed: code });
			writeFileSync(receipt, evidence);
			spawnState.handlers.exit(code, null);
			expect(readJobJson(started.id).status).toBe(status);
			expect(readFileSync(receipt, 'utf8')).toBe(evidence);
			copies.assertUnchanged();
		}
	);

	it('keeps files and blocks a new render if free space cannot be verified', () => {
		approve({ sourcePath });
		const copies = sameLabelCopies();
		vi.mocked(statfsSync).mockImplementationOnce(() => {
			throw new Error('disk unavailable');
		});
		expect(() => startRebrandJob(runtime())).toThrow(/verify free disk space/i);
		expect(spawnState.spawn).not.toHaveBeenCalled();
		copies.assertUnchanged();
	});

	it('refuses to start a rebrand job with 507 insufficient_disk_space when free space is below floor', () => {
		const copies = sameLabelCopies();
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
		copies.assertUnchanged();
	});
});

it('rejects an empty selection even if approvals exist', () => {
	approve({ sourcePath });
	expect(() => startRebrandJob(runtime(), [])).toThrow(/Select one or more/u);
	expect(spawnState.spawn).not.toHaveBeenCalled();
});

it('prevents an old saved approval from rendering a protected duplicate on a linked Mac', () => {
	approve({ sourcePath });
	vi.stubEnv('MEDIA_STUDIO_DB_PATH', join(root, 'control-plane.db'));
	vi.stubEnv('MEDIA_STUDIO_DESKTOP_RUNTIME', '1');
	try {
		writeFileSync(
			join(root, 'director-intake.json'),
			JSON.stringify({ enabled: true, brandAimv: true })
		);
		writeFileSync(join(root, 'director-preview-only.json'), JSON.stringify([sourceSha256]));
		expect(() => startRebrandJob(runtime(), [sourceSha256])).toThrow(/preview only/u);
		expect(spawnState.spawn).not.toHaveBeenCalled();
	} finally {
		vi.unstubAllEnvs();
	}
});
