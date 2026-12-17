// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	getActiveRebrandProtectedPaths,
	listRebrandJobs,
	readRebrandJob
} from '../../src/lib/server/branding-service';

const id = 'brand-20260101000000-abcdef';
const old = new Date('2026-01-01T00:00:00Z');
const syntheticPid = 424242;
let root: string;
let jobPath: string;
let manifestPath: string;
let outDir: string;
let source: string;

function writeJob(overrides: Record<string, unknown> = {}) {
	writeFileSync(
		jobPath,
		JSON.stringify({
			id,
			pid: syntheticPid,
			startedAt: old.toISOString(),
			status: 'running',
			itemCount: 1,
			manifestPath,
			outDir,
			logPath: join(root, id, 'brand.log'),
			resultsPath: join(root, id, 'results.json'),
			...overrides
		})
	);
	utimesSync(jobPath, old, old);
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'branding-inspection-'));
	vi.stubEnv('MEDIA_STUDIO_BRANDING_JOBS_ROOT', root);
	vi.spyOn(process, 'kill').mockReturnValue(true);
	mkdirSync(join(root, id));
	jobPath = join(root, id, 'job.json');
	manifestPath = join(root, id, 'manifest.json');
	source = join(root, 'incoming', 'a clip.mp4');
	outDir = join(root, '_branded_curated_test');
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(new Date('2026-01-02T00:00:00Z'));
	writeJob();
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe('branding job inspection', () => {
	it.each(['reused', 'live', 'absent', 'inaccessible', 'legacy'])(
		'never signals a PID or rewrites a receipt during inspection (%s)',
		(owner) => {
			const signal = vi.mocked(process.kill).mockImplementation(() => {
				if (owner === 'absent' || owner === 'inaccessible') {
					throw Object.assign(new Error(), { code: owner === 'absent' ? 'ESRCH' : 'EPERM' });
				}
				return true;
			});
			if (owner === 'legacy') writeJob({ pid: undefined });
			writeFileSync(manifestPath, JSON.stringify([{ source }]));
			const before = readFileSync(jobPath);
			const mtime = statSync(jobPath).mtimeMs;

			const job = readRebrandJob(id);
			const jobs = listRebrandJobs();
			expect(signal).not.toHaveBeenCalled();
			expect(job.status).toBe('running');
			expect(jobs).toEqual([job]);
			expect(job.manifestPath).toBe('manifest.json');
			expect(getActiveRebrandProtectedPaths()).toContain(source);
			expect(signal).not.toHaveBeenCalled();
			expect(readFileSync(jobPath)).toEqual(before);
			expect(statSync(jobPath).mtimeMs).toBe(mtime);
		}
	);

	it('protects actual sources and active output files even during partial progress', () => {
		writeJob({ itemCount: 2 });
		const other = join(root, 'incoming', 'other.mp4');
		writeFileSync(manifestPath, JSON.stringify([{ source }, { source: other }]));
		writeFileSync(join(root, id, 'results.json'), JSON.stringify({ ok: 1, failed: 0 }));
		mkdirSync(outDir);
		const output = join(outDir, 'a clip__bumper.mp4');
		writeFileSync(output, '');
		expect(new Set(getActiveRebrandProtectedPaths())).toEqual(
			new Set([source, other, outDir, output])
		);
	});

	it('protects legacy items with explicit output paths before the output folder exists', () => {
		const outputPath = join(outDir, 'preview.mp4');
		writeFileSync(manifestPath, JSON.stringify({ items: [{ sourcePath: source, outputPath }] }));
		expect(new Set(getActiveRebrandProtectedPaths())).toEqual(
			new Set([source, outDir, outputPath])
		);
	});

	it('retains protection for legacy interruption records lacking a confirmed exit', () => {
		writeJob({ status: 'failed', error: 'branding_job_interrupted' });
		writeFileSync(manifestPath, JSON.stringify([{ source }]));
		expect(getActiveRebrandProtectedPaths()).toContain(source);
	});

	it('retains protection until the worker has recorded exit even if results appear complete', () => {
		writeFileSync(manifestPath, JSON.stringify([{ source }]));
		writeFileSync(join(root, id, 'results.json'), JSON.stringify({ ok: 1, failed: 0 }));
		expect(readRebrandJob(id).status).toBe('completed');
		expect(getActiveRebrandProtectedPaths()).toContain(source);
	});

	it.each(['completed', 'completed_with_errors', 'failed'])(
		'ignores a %s job whose manifest was retired',
		(status) => {
			writeJob({ status });
			expect(getActiveRebrandProtectedPaths()).toEqual([]);
		}
	);

	it.each([
		undefined,
		'{',
		'{}',
		'[]',
		'[{}]',
		'[null]',
		'[{"source":"relative.mp4"}]',
		'[{"sourcePath":"/a.mp4"}]',
		'[{"source":"/a.mp4"},{"source":"/b.mp4"}]',
		'{"items":[{"sourcePath":"/a.mp4","outputPath":"relative.mp4"}]}'
	])('refuses to certify an active job with missing or invalid manifest %s', (content) => {
		if (content !== undefined) writeFileSync(manifestPath, content);
		expect(() => getActiveRebrandProtectedPaths()).toThrow('branding_job_protection_unverified');
	});

	it('refuses an unreadable job or a redirected manifest instead of using a partial inventory', () => {
		writeFileSync(manifestPath, JSON.stringify([{ source }]));
		mkdirSync(join(root, 'brand-broken'));
		writeFileSync(join(root, 'brand-broken', 'job.json'), '{');
		expect(() => getActiveRebrandProtectedPaths()).toThrow('branding_job_protection_unverified');
		writeFileSync(
			join(root, 'brand-broken', 'job.json'),
			JSON.stringify({ id: 'brand-broken', status: 'running', itemCount: 1, manifestPath, outDir })
		);
		expect(() => getActiveRebrandProtectedPaths()).toThrow('branding_job_protection_unverified');
	});
});
