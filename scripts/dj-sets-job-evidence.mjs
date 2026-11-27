// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { execFile } from 'node:child_process';
import { open, readFile, readdir } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const schema = 'aimvs-render-job/v1';
const logName = /^[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u;

/** @param {string} logFile @param {{pending?: boolean}} [options] */
export async function inspectRenderJob(logFile, { pending = false } = {}) {
	let header = '';
	let tail = '';
	try {
		const file = await open(logFile, 'r');
		try {
			const size = (await file.stat()).size;
			const headBuffer = Buffer.alloc(Math.min(size, 2048));
			const head = await file.read(headBuffer, 0, headBuffer.length, 0);
			header = headBuffer.toString('utf8', 0, head.bytesRead).split('\n')[0];
			const tailBuffer = Buffer.alloc(Math.min(size, 16 * 1024));
			const end = await file.read(tailBuffer, 0, tailBuffer.length, Math.max(0, size - tailBuffer.length));
			tail = tailBuffer.toString('utf8', 0, end.bytesRead);
		} finally {
			await file.close();
		}
	} catch (error) {
		if (!(error instanceof Error) || !('code' in error) || error.code !== 'ENOENT') throw error;
	}
	const done = tail.trimEnd().split('\n').at(-1) ?? '';
	if (done.startsWith('# done ')) {
		return { status: done.endsWith(' ok') ? 'complete' : 'failed', detail: done };
	}
	const match = new RegExp('^# ' + schema + ' .+ pid=([0-9]+)(?: |$)', 'u').exec(header);
	if (!match) return pending ? { status: 'running', detail: null } :
		{ status: 'failed', detail: 'render_job_owner_missing: the incomplete job has no recorded runner.' };
	const pid = Number(match[1]);
	if (!Number.isSafeInteger(pid) || pid < 1) {
		return { status: 'failed', detail: 'render_job_owner_invalid: the incomplete job has an invalid runner.' };
	}
	try {
		const { stdout } = await run('ps', ['-ww', '-p', String(pid), '-o', 'args='], {
			timeout: 3000, maxBuffer: 1024 * 1024, encoding: 'utf8'
		});
		// The detached Node runner carries the exact job JSON in argv. Check both
		// identifiers so an unrelated process reusing a PID cannot own this job.
		if (stdout.includes(JSON.stringify(logFile)) && stdout.includes(schema)) {
			return { status: 'running', detail: null };
		}
	} catch (error) {
		if (!(error instanceof Error) || !('code' in error) || (error.code !== 1 && error.code !== 'ESRCH')) throw error;
	}
	return { status: 'failed', detail: 'render_job_runner_exited: the incomplete job runner is no longer active.' };
}

/** @param {string} out */
export async function recoverActiveJobs(out) {
	const dir = join(out, 'render-jobs');
	let files;
	try {
		files = await readdir(dir);
	} catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return new Map();
		throw error;
	}
	/** @type {Map<string, string>} */
	const active = new Map();
	for (const file of files.sort()) {
		if (!file.endsWith('.json') || !logName.test(file.slice(0, -5))) continue;
		const logFile = join(dir, file.slice(0, -5));
		let job;
		try {
			job = JSON.parse(await readFile(join(dir, file), 'utf8'));
		} catch (error) {
			console.warn(JSON.stringify({ class: 'render_job_evidence_invalid', file, reason: error instanceof Error ? error.message : String(error) }));
			continue;
		}
		const comps = job?.activeComps ?? job?.comps;
		if (job?.schema !== schema || job.logFile !== logFile || !Array.isArray(comps) ||
			comps.some((id) => typeof id !== 'string' || !/^comp-\d{2}$/u.test(id))) {
			console.warn(JSON.stringify({ class: 'render_job_evidence_invalid', file, reason: 'Job identity, location or working compilation set differs from its receipt.' }));
			continue;
		}
		const evidence = await inspectRenderJob(logFile);
		if (evidence.status !== 'running') continue;
		for (const compId of comps) {
			if (active.has(compId)) {
				console.warn(JSON.stringify({ class: 'render_job_overlap', file, compId, existing: active.get(compId) }));
				continue;
			}
			active.set(compId, relative(out, logFile));
		}
	}
	return active;
}
