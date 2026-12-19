// SPDX-License-Identifier: MIT
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { inspectRenderJob, listRenderJobs, recoverActiveJobs } from '../../scripts/dj-sets-job-evidence.mjs';

describe('durable DJ Sets render job evidence', () => {
	let root: string;
	let log: string;
	let runner: ChildProcess;
	const filename = '2026-11-27T20-00-00-000Z-11111111-1111-4111-8111-111111111111.log';
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'dj-job-evidence-'));
		await mkdir(join(root, 'render-jobs'));
		log = join(root, 'render-jobs', filename);
	});
	afterAll(async () => {
		if (runner && runner.exitCode === null && runner.signalCode === null) {
			const exited = once(runner, 'exit'); runner.kill('SIGTERM'); await exited;
		}
		await rm(root, { recursive: true, force: true });
	});
	it('recognizes legacy completion and failure markers without a live owner', async () => {
		await writeFile(log, '# aimvs-render-job/v1 old job\n# done 2026-11-27T20:01:00Z ok\n');
		expect(await inspectRenderJob(log)).toMatchObject({ status: 'complete' });
		await writeFile(log, '# done 2026-11-27T20:01:00Z failed=comp-01\n');
		expect(await inspectRenderJob(log)).toMatchObject({ status: 'failed' });
	});
	it('allows only a known pending launch to lack its initial owner record', async () => {
		const missing = join(root, 'missing.log');
		expect(await inspectRenderJob(missing, { pending: true })).toMatchObject({ status: 'running', detail: null, progress: expect.any(Object) });
		expect(await inspectRenderJob(missing)).toMatchObject({ status: 'failed', detail: expect.stringContaining('owner_missing') });
		await writeFile(log, '# aimvs-render-job/v1 old incomplete job\n');
		expect(await inspectRenderJob(log)).toMatchObject({ status: 'failed', detail: expect.stringContaining('owner_missing') });
	});
	it('rejects a live unrelated process even when its PID is recorded', async () => {
		await writeFile(log, '# aimvs-render-job/v1 now comps=comp-01 pid=' + process.pid + '\n');
		expect(await inspectRenderJob(log)).toMatchObject({ status: 'failed', detail: expect.stringContaining('runner_exited') });
	});
	it('recovers only actual working compilations and recognizes an interrupted runner', async () => {
		const job = { schema: 'aimvs-render-job/v1', comps: ['comp-01', 'comp-02'], activeComps: ['comp-01'], logFile: log };
		await writeFile(log + '.json', JSON.stringify(job));
		runner = spawn(process.execPath, ['-e', 'const job=JSON.parse(process.argv[1]); process.stdout.write(String(process.pid)); setInterval(()=>{},1000);', JSON.stringify(job)], {
			stdio: ['ignore', 'pipe', 'pipe']
		});
		const [pid] = await once(runner.stdout!, 'data');
		await writeFile(log, '# aimvs-render-job/v1 now comps=comp-01,comp-02 pid=' + String(pid) + '\n');
		expect(await inspectRenderJob(log)).toMatchObject({ status: 'running', detail: null, progress: expect.any(Object) });
		expect(await recoverActiveJobs(root)).toEqual(new Map([['comp-01', 'render-jobs/' + filename]]));
		const exited = once(runner, 'exit'); runner.kill('SIGTERM'); await exited;
		expect(await inspectRenderJob(log)).toMatchObject({ status: 'failed', detail: expect.stringContaining('runner_exited') });
		expect(await recoverActiveJobs(root)).toEqual(new Map());
	});
	it('classifies malformed and relocated historical receipts while recovering other jobs', async () => {
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
		try {
			const malformed = '2026-11-27T20-01-00-000Z-22222222-2222-4222-8222-222222222222.log.json';
			const moved = '2026-11-27T20-02-00-000Z-33333333-3333-4333-8333-333333333333.log.json';
			await writeFile(join(root, 'render-jobs', malformed), '{');
			await writeFile(join(root, 'render-jobs', moved), JSON.stringify({ schema: 'aimvs-render-job/v1', comps: ['comp-01'], logFile: '/old/location.log' }));
			expect(await recoverActiveJobs(root)).toEqual(new Map());
			expect(warn).toHaveBeenCalledTimes(2);
			expect(JSON.parse(warn.mock.calls[0][0])).toMatchObject({ class: 'render_job_evidence_invalid', file: malformed });
		} finally {
			warn.mockRestore();
		}
	});
	it('does not invent active jobs when no job directory exists', async () => {
		expect(await recoverActiveJobs(join(root, 'absent'))).toEqual(new Map());
	});
	it('accepts a receipt whose logFile points to the same file via a symlinked artifacts root', async () => {
		const aliasRoot = join(root, 'alias-out');
		await symlink(join(root, 'render-jobs'), aliasRoot, 'dir');
		const aliasLog = join(aliasRoot, filename);
		await writeFile(log, '# aimvs-render-job/v1 old job\n# done 2026-11-27T20:01:00Z ok\n');
		await writeFile(
			log + '.json',
			JSON.stringify({ schema: 'aimvs-render-job/v1', at: '2026-11-27T20:00:00Z', comps: ['comp-01'], logFile: aliasLog })
		);
		const listed = await listRenderJobs(root, new Set());
		const entry = listed.find((item) => item.log === 'render-jobs/' + filename);
		expect(entry).toMatchObject({ status: 'complete', comps: ['comp-01'] });
	});
});
