// SPDX-License-Identifier: MIT
import { execFile } from 'node:child_process';
import { open, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const schema = 'aimvs-render-job/v1';
const logName = /^[0-9T-Z-]+-[0-9a-f-]{36}\.log$/u;

/** @param {string} tail */
export function parseRenderLogProgress(tail) {
	const lines = tail
		.split('\n')
		.map((line) => line.trim())
		.filter(Boolean);
	let currentStep = null;
	let currentComp = null;
	/** @type {string[]} */
	const renderedComps = [];
	/** @type {string[]} */
	const masteredComps = [];
	/** @type {string[]} */
	const failedComps = [];
	/** @type {Record<string, { integratedLufs: number | null; truePeakDbtp: number | null }>} */
	const masteredReadbacks = {};

	for (const line of lines) {
		if (line.startsWith('$ ')) {
			currentStep = line.slice(2).trim();
			const compMatch = /--comp\s+(comp-\d{2})\b/u.exec(currentStep);
			if (compMatch) currentComp = compMatch[1];
			continue;
		}
		const renderedMatch = /^rendered\s+dj-sets-(comp-\d{2})-v2\.mp4\b/u.exec(line);
		if (renderedMatch) {
			if (!renderedComps.includes(renderedMatch[1])) renderedComps.push(renderedMatch[1]);
			continue;
		}
		const masterMatch =
			/^(comp-\d{2}):\s+dj-sets-\1-mastered[^\s]*\.mp4\s+target=\S+\s+verified\s+I=([-\d.]+)\s+TP=([-\d.]+)/u.exec(
				line
			);
		if (masterMatch) {
			const compId = masterMatch[1];
			if (!masteredComps.includes(compId)) masteredComps.push(compId);
			masteredReadbacks[compId] = {
				integratedLufs: Number.isFinite(Number(masterMatch[2])) ? Number(masterMatch[2]) : null,
				truePeakDbtp: Number.isFinite(Number(masterMatch[3])) ? Number(masterMatch[3]) : null
			};
			continue;
		}
		const refusedMatch = /^# refused\s+(comp-\d{2})\b/u.exec(line);
		if (refusedMatch && !failedComps.includes(refusedMatch[1])) {
			failedComps.push(refusedMatch[1]);
		}
	}
	return {
		currentStep,
		currentComp,
		renderedComps,
		masteredComps,
		failedComps,
		masteredReadbacks,
		recentLines: lines.slice(-8)
	};
}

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
	const progress = parseRenderLogProgress(tail);
	const done = tail.trimEnd().split('\n').at(-1) ?? '';
	if (done.startsWith('# done ')) {
		const succeeded = done.endsWith(' ok');
		const diagnostic = tail.trimEnd().split('\n').reverse().find((line) =>
			/^(?:Error:|\[[^\]]+\].*\bError\b)/iu.test(line));
		return {
			status: succeeded ? 'complete' : 'failed',
			detail: succeeded ? done : diagnostic?.slice(0, 360) ?? done,
			progress
		};
	}
	const match = new RegExp('^# ' + schema + ' .+ pid=([0-9]+)(?: |$)', 'u').exec(header);
	if (!match) return pending ? { status: 'running', detail: null, progress } :
		{ status: 'failed', detail: 'render_job_owner_missing: the incomplete job has no recorded runner.', progress };
	const pid = Number(match[1]);
	if (!Number.isSafeInteger(pid) || pid < 1) {
		return { status: 'failed', detail: 'render_job_owner_invalid: the incomplete job has an invalid runner.', progress };
	}
	try {
		const { stdout } = await run('ps', ['-ww', '-p', String(pid), '-o', 'args='], {
			timeout: 3000, maxBuffer: 1024 * 1024, encoding: 'utf8'
		});
		// The detached Node runner carries the exact job JSON in argv. Check both
		// identifiers so an unrelated process reusing a PID cannot own this job.
		if (stdout.includes(JSON.stringify(logFile)) && stdout.includes(schema)) {
			return { status: 'running', detail: null, progress };
		}
	} catch (error) {
		if (!(error instanceof Error) || !('code' in error) || (error.code !== 1 && error.code !== 'ESRCH')) throw error;
	}
	return { status: 'failed', detail: 'render_job_runner_exited: the incomplete job runner is no longer active.', progress };
}

/** Accept exact match or a symlink alias resolving to the same log file inside `dir`.
 * @param {unknown} recorded @param {string} logFile @param {string} dir */
async function matchesLogReceiptPath(recorded, logFile, dir) {
	if (typeof recorded !== 'string' || !recorded) return false;
	if (recorded === logFile) return true;
	try {
		const [realRecorded, realExpected, realDir] = await Promise.all([
			realpath(recorded),
			realpath(logFile),
			realpath(dir)
		]);
		if (realRecorded !== realExpected) return false;
		const rel = relative(realDir, realRecorded);
		return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + sep);
	} catch {
		return false;
	}
}

/** @param {string} out @param {Set<string>} pendingLogs */
export async function listRenderJobs(out, pendingLogs) {
	const dir = join(out, 'render-jobs');
	let files;
	try { files = await readdir(dir); }
	catch (error) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
		throw error;
	}
	const names = new Set(files);
	const visible = files.filter((name) => name.endsWith('.json') && logName.test(name.slice(0, -5)) &&
		!names.has(name.slice(0, -5) + '.archived')).sort().reverse().slice(0, 40);
	const results = await Promise.all(visible.map(async (name) => {
		const logFile = join(dir, name.slice(0, -5));
		const log = relative(out, logFile);
		try {
			const job = JSON.parse(await readFile(join(dir, name), 'utf8'));
			if (job.schema !== schema || !(await matchesLogReceiptPath(job.logFile, logFile, dir)) || !Array.isArray(job.comps) ||
				job.comps.some((/** @type {unknown} */ comp) => typeof comp !== 'string' || !/^comp-\d{2}$/u.test(comp))) throw new Error('Render receipt identity is invalid.');
			const digests = Object.fromEntries((job.steps ?? []).flatMap((/** @type {{ compId?: string, args?: string[] }} */ step) => {
				const index = step.args?.indexOf('--plan-digest') ?? -1;
				const digest = index >= 0 ? step.args?.[index + 1] : null;
				return step.compId && digest && /^[a-f0-9]{64}$/u.test(digest) ? [[step.compId, digest]] : [];
			}));
			return { log, at: job.at, comps: job.comps, digests, purpose: job.purpose ??
				(job.steps?.some((/** @type {{ args?: string[] }} */ step) => step.args?.includes('--review')) ? 'review' : 'broadcast'),
				...(await inspectRenderJob(logFile, { pending: pendingLogs.has(log) })) };
		} catch (error) {
			return { log, at: null, comps: [], purpose: null, status: 'failed',
				detail: 'render_job_evidence_invalid: ' + (error instanceof Error ? error.message : String(error)) };
		}
	}));
	return results;
}

/** A queue archive marker leaves render files, logs and evidence intact. @param {string} logFile */
export async function archiveRenderJob(logFile) {
	try {
		await writeFile(logFile + '.archived', new Date().toISOString() + '\n', { flag: 'wx' });
	} catch (error) {
		if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error;
	}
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
		if (job?.schema !== schema || !(await matchesLogReceiptPath(job.logFile, logFile, dir)) || !Array.isArray(comps) ||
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
