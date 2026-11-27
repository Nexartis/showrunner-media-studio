// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/**
 * Final render + master control for the DJ Sets review page.
 *
 *   POST /api/local/final-render          start render -> master -> verify
 *   GET  /api/local/final-render          read the durable status file
 *
 * The HTTP handler only orchestrates: a detached Node runner executes the two
 * existing scripts in order
 *
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --all
 *   npx tsx scripts/dj-sets-master.mts --all --target publication
 *
 * and writes `.media-studio/artifacts/final-render-status.json` as it advances.
 * `done` is written ONLY after every render and master file exists and passes a
 * bounded ffprobe check (video stream, audio stream, exact-ish duration). GET
 * re-verifies a `done` status against the bytes on disk, so a deleted or
 * replaced artifact can never keep a stale success.
 */

import { execFile, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
	closeSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	renameSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';

import * as env from '$app/env/private';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';

import { isResponse, requireLocalControlPlane } from '../_control-plane';
import { refusalBody } from '$lib/server/api-response';
import { resolveArtifactRoot } from '$lib/server/media-boundary';

const run = promisify(execFile);

export const _FINAL_RENDER_STATUS_SCHEMA = 'aimvc-final-render-status/v1';
export const _FINAL_RENDER_TOLERANCE_SECONDS = 0.75;
export const _FINAL_RENDER_IN_PROGRESS_MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const _FINAL_RENDER_LOG_TAIL_BYTES = 64 * 1024;

export type FinalRenderPhase = 'idle' | 'rendering' | 'mastering' | 'done' | 'failed';

export interface FinalRenderArtifactCheck {
	comp: string;
	kind: 'render' | 'master';
	path: string;
	ok: boolean;
	problem: string | null;
	bytes: number;
	durationSeconds: number | null;
}

export interface FinalRenderVerification {
	ok: boolean;
	checkedAt: string;
	targetSeconds: number;
	toleranceSeconds: number;
	artifacts: FinalRenderArtifactCheck[];
	failures: string[];
}

export interface FinalRenderStatus {
	schema: typeof _FINAL_RENDER_STATUS_SCHEMA;
	phase: FinalRenderPhase;
	comp: string | null;
	startedAt: string | null;
	updatedAt: string | null;
	finishedAt: string | null;
	error: string | null;
	logPath: string | null;
	verified: boolean;
	verification: FinalRenderVerification | null;
}

export interface FinalRenderPaths {
	repoRoot: string;
	artifactRoot: string;
	outDir: string;
	statusPath: string;
	lockPath: string;
	logPath: string;
	runnerPath: string;
	manifestPath: string;
	summaryPath: string;
}

export interface FinalRenderProbeResult {
	durationSeconds: number;
	hasVideo: boolean;
	hasAudio: boolean;
}

export type FinalRenderProbe = (path: string) => Promise<FinalRenderProbeResult>;

const PHASES: ReadonlySet<string> = new Set(['idle', 'rendering', 'mastering', 'done', 'failed']);

export function _idleFinalRenderStatus(): FinalRenderStatus {
	return {
		schema: _FINAL_RENDER_STATUS_SCHEMA,
		phase: 'idle',
		comp: null,
		startedAt: null,
		updatedAt: null,
		finishedAt: null,
		error: null,
		logPath: null,
		verified: false,
		verification: null
	};
}

function stringOrNull(value: unknown): string | null {
	return typeof value === 'string' && value.trim().length > 0 ? value : null;
}

function normalizeStatus(raw: unknown): FinalRenderStatus {
	const value = raw as Partial<FinalRenderStatus> | null;
	const phase =
		typeof value?.phase === 'string' && PHASES.has(value.phase)
			? (value.phase as FinalRenderPhase)
			: 'failed';
	return {
		schema: _FINAL_RENDER_STATUS_SCHEMA,
		phase,
		comp: stringOrNull(value?.comp),
		startedAt: stringOrNull(value?.startedAt),
		updatedAt: stringOrNull(value?.updatedAt),
		finishedAt: stringOrNull(value?.finishedAt),
		error: stringOrNull(value?.error),
		logPath: stringOrNull(value?.logPath),
		verified: value?.verified === true,
		verification:
			value?.verification && typeof value.verification === 'object'
				? (value.verification as FinalRenderVerification)
				: null
	};
}

export function _readFinalRenderStatus(statusPath: string): FinalRenderStatus {
	try {
		return normalizeStatus(JSON.parse(readFileSync(statusPath, 'utf8')) as unknown);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return _idleFinalRenderStatus();
		return {
			..._idleFinalRenderStatus(),
			phase: 'failed',
			error: 'final_render_status_unreadable',
			updatedAt: new Date().toISOString()
		};
	}
}

export function _writeFinalRenderStatus(statusPath: string, status: FinalRenderStatus): void {
	mkdirSync(dirname(statusPath), { recursive: true });
	const tmp = `${statusPath}.${randomUUID()}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(status, null, 2)}\n`);
	renameSync(tmp, statusPath);
}

function runtimeEnv(event: RequestEvent): Record<string, string | undefined> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return {
		...(env as unknown as Record<string, string | undefined>),
		...nodeEnv,
		...(event.platform?.env as unknown as Record<string, string | undefined>)
	};
}

/** Resolve every path once so the route, the runner, and the page cannot drift. */
export function _resolveFinalRenderPaths(
	runtime: Record<string, string | undefined> = {}
): FinalRenderPaths {
	const repoRoot =
		typeof runtime.MEDIA_STUDIO_REPO_ROOT === 'string' && isAbsolute(runtime.MEDIA_STUDIO_REPO_ROOT)
			? resolve(runtime.MEDIA_STUDIO_REPO_ROOT)
			: process.cwd();
	const configuredOut = runtime.DJ_SETS_OUT;
	const outDir =
		typeof configuredOut === 'string' && isAbsolute(configuredOut)
			? resolve(configuredOut)
			: join(resolveArtifactRoot(runtime), 'dj-sets-drafts-v2');
	const artifactRoot = resolveArtifactRoot(runtime);
	return {
		repoRoot,
		artifactRoot,
		outDir,
		statusPath: join(artifactRoot, 'final-render-status.json'),
		lockPath: join(artifactRoot, 'final-render.lock'),
		logPath: join(artifactRoot, 'final-render.log'),
		runnerPath: join(artifactRoot, 'final-render-runner.mjs'),
		manifestPath: join(outDir, 'manifest-v2.json'),
		summaryPath: join(outDir, 'compilation-summary.json')
	};
}

export function _resolveFinalRenderTargetSeconds(
	manifestPath: string,
	runtime: Record<string, string | undefined> = {}
): number {
	const configured = Number(runtime.DJ_SETS_TARGET);
	if (Number.isFinite(configured) && configured > 0) return configured;
	try {
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as { targetSeconds?: unknown };
		const target = Number(manifest.targetSeconds);
		if (Number.isFinite(target) && target > 0) return target;
	} catch {
		// No manifest yet: the script default is the honest fallback.
	}
	return 1800;
}

export function _loadFinalRenderCompIds(manifestPath: string): string[] {
	try {
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
			comps?: Array<{ index?: unknown }>;
		};
		return (manifest.comps ?? [])
			.map((comp) => Number(comp.index))
			.filter((index) => Number.isSafeInteger(index) && index > 0)
			.map((index) => `comp-${String(index).padStart(2, '0')}`);
	} catch {
		return [];
	}
}

function compOutputPath(outDir: string, comp: string, kind: 'render' | 'master'): string {
	const suffix = kind === 'master' ? '-mastered' : '-v2';
	return join(outDir, comp, `dj-sets-${comp}${suffix}.mp4`);
}

export function _createFfprobeProbe(
	command = process.env.MEDIA_STUDIO_FFPROBE_PATH || 'ffprobe'
): FinalRenderProbe {
	return async (path: string) => {
		const { stdout } = await run(
			command,
			['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path],
			{ maxBuffer: 16 * 1024 * 1024, timeout: 20_000 }
		);
		const info = JSON.parse(stdout) as {
			format?: { duration?: string };
			streams?: Array<{ codec_type?: string }>;
		};
		const durationSeconds = Number(info.format?.duration);
		if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) {
			throw new Error('duration_unreadable');
		}
		const streams = info.streams ?? [];
		return {
			durationSeconds,
			hasVideo: streams.some((stream) => stream.codec_type === 'video'),
			hasAudio: streams.some((stream) => stream.codec_type === 'audio')
		};
	};
}

/**
 * Probe every render and master. Injected `probe` keeps this testable without
 * ffprobe, and the same predicate backs the runner's own pre-`done` check.
 */
export async function _verifyFinalRenderArtifacts(input: {
	outDir: string;
	comps: readonly string[];
	targetSeconds: number;
	toleranceSeconds?: number;
	probe?: FinalRenderProbe;
	now?: () => Date;
}): Promise<FinalRenderVerification> {
	const toleranceSeconds = input.toleranceSeconds ?? _FINAL_RENDER_TOLERANCE_SECONDS;
	const probe = input.probe ?? _createFfprobeProbe();
	const checkedAt = (input.now ?? (() => new Date()))().toISOString();
	const artifacts: FinalRenderArtifactCheck[] = [];

	if (input.comps.length === 0) {
		return {
			ok: false,
			checkedAt,
			targetSeconds: input.targetSeconds,
			toleranceSeconds,
			artifacts,
			failures: ['manifest_missing_or_empty']
		};
	}

	for (const comp of input.comps) {
		for (const kind of ['render', 'master'] as const) {
			const path = compOutputPath(input.outDir, comp, kind);
			let info: ReturnType<typeof statSync>;
			try {
				info = statSync(path);
			} catch {
				artifacts.push({
					comp,
					kind,
					path,
					ok: false,
					problem: 'artifact_missing',
					bytes: 0,
					durationSeconds: null
				});
				continue;
			}
			if (!info.isFile()) {
				artifacts.push({
					comp,
					kind,
					path,
					ok: false,
					problem: 'artifact_missing',
					bytes: 0,
					durationSeconds: null
				});
				continue;
			}
			const bytes = info.size;
			if (bytes <= 0) {
				artifacts.push({
					comp,
					kind,
					path,
					ok: false,
					problem: 'artifact_empty',
					bytes,
					durationSeconds: null
				});
				continue;
			}
			try {
				const measured = await probe(path);
				const problems: string[] = [];
				if (!measured.hasVideo) problems.push('video_stream_missing');
				if (!measured.hasAudio) problems.push('audio_stream_missing');
				if (Math.abs(measured.durationSeconds - input.targetSeconds) > toleranceSeconds) {
					problems.push(`duration_out_of_tolerance:${measured.durationSeconds.toFixed(3)}`);
				}
				artifacts.push({
					comp,
					kind,
					path,
					ok: problems.length === 0,
					problem: problems.length === 0 ? null : problems.join(','),
					bytes,
					durationSeconds: measured.durationSeconds
				});
			} catch (error) {
				artifacts.push({
					comp,
					kind,
					path,
					ok: false,
					problem: `probe_failed:${error instanceof Error ? error.message : 'unknown'}`,
					bytes,
					durationSeconds: null
				});
			}
		}
	}
	const failures = artifacts
		.filter((artifact) => !artifact.ok)
		.map((artifact) => `${artifact.comp}:${artifact.kind}:${artifact.problem ?? 'failed'}`);
	return {
		ok: failures.length === 0,
		checkedAt,
		targetSeconds: input.targetSeconds,
		toleranceSeconds,
		artifacts,
		failures
	};
}

export interface FinalRenderStartGate {
	ok: boolean;
	code?: 'final_render_in_progress';
	message?: string;
}

/** A fresh in-flight status refuses a second runner; stale work may be retried. */
export function _evaluateFinalRenderStart(
	status: FinalRenderStatus,
	now = Date.now(),
	force = false,
	maxAgeMs = _FINAL_RENDER_IN_PROGRESS_MAX_AGE_MS
): FinalRenderStartGate {
	if (status.phase !== 'rendering' && status.phase !== 'mastering') return { ok: true };
	const updated = status.updatedAt ? Date.parse(status.updatedAt) : Number.NaN;
	const age = Number.isFinite(updated) ? now - updated : Number.POSITIVE_INFINITY;
	if (!force && age < maxAgeMs) {
		return {
			ok: false,
			code: 'final_render_in_progress',
			message: `The final render is already ${status.phase}${
				status.comp ? ` at ${status.comp}` : ''
			}. Retry with force=1 only if the runner is known to be dead.`
		};
	}
	return { ok: true };
}

/** Is the recorded verification still about the bytes currently on disk? */
export function _finalRenderVerificationIsFresh(
	status: FinalRenderStatus,
	outDir: string,
	comps: readonly string[]
): boolean {
	const verification = status.verification;
	if (!verification?.ok || !verification.checkedAt) return false;
	const checked = Date.parse(verification.checkedAt);
	if (!Number.isFinite(checked)) return false;
	if (verification.artifacts.length !== comps.length * 2) return false;
	for (const comp of comps) {
		for (const kind of ['render', 'master'] as const) {
			try {
				if (statSync(compOutputPath(outDir, comp, kind)).mtimeMs > checked + 1_000) return false;
			} catch {
				return false;
			}
		}
	}
	return true;
}

/** Bounded tail of the runner log for the operator card. */
export function _readFinalRenderLogTail(logPath: string, maxBytes = _FINAL_RENDER_LOG_TAIL_BYTES): string {
	try {
		const size = statSync(logPath).size;
		if (size <= 0) return '';
		const start = Math.max(0, size - maxBytes);
		const length = size - start;
		const fd = openSync(logPath, 'r');
		try {
			const buffer = Buffer.alloc(length);
			readSync(fd, buffer, 0, length, start);
			return buffer.toString('utf8');
		} finally {
			closeSync(fd);
		}
	} catch {
		return '';
	}
}

/**
 * The detached runner. Kept as one generated file inside the artifact root so
 * the route stays readable and the runner survives a browser reload or an HTTP
 * disconnect. It never writes `done` without probing the produced bytes.
 */
export const _FINAL_RENDER_RUNNER_SOURCE = String.raw`import { spawn } from 'node:child_process';
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { dirname, join } from 'node:path';

const args = process.argv.slice(2);
const repoRoot = args[0];
const outDir = args[1];
const statusPath = args[2];
const lockPath = args[3];
const logPath = args[4];
const targetSeconds = Number(args[5]) || 1800;
const toleranceSeconds = 0.75;
const startedAt = new Date().toISOString();
const startedMs = Date.now();
const schema = 'aimvc-final-render-status/v1';

function atomicWrite(file, value) {
	mkdirSync(dirname(file), { recursive: true });
	const tmp = file + '.tmp-' + process.pid;
	writeFileSync(tmp, JSON.stringify(value, null, 2) + '\n');
	renameSync(tmp, file);
}

function readStatus() {
	try {
		return JSON.parse(readFileSync(statusPath, 'utf8'));
	} catch {
		return {};
	}
}

function writeStatus(patch) {
	const next = Object.assign(
		{ schema: schema, phase: 'rendering', comp: null, startedAt: startedAt, updatedAt: null, error: null },
		readStatus(),
		patch
	);
	next.schema = schema;
	next.updatedAt = new Date().toISOString();
	atomicWrite(statusPath, next);
	return next;
}

function listCompIds() {
	const manifestPath = join(outDir, 'manifest-v2.json');
	if (!existsSync(manifestPath)) return [];
	try {
		const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
		return (manifest.comps || [])
			.map(function (comp) { return Number(comp.index); })
			.filter(function (index) { return Number.isSafeInteger(index) && index > 0; })
			.map(function (index) { return 'comp-' + String(index).padStart(2, '0'); });
	} catch {
		return [];
	}
}

function outputPath(comp, kind) {
	const suffix = kind === 'master' ? '-mastered' : '-v2';
	return join(outDir, comp, 'dj-sets-' + comp + suffix + '.mp4');
}

function fresh(file) {
	try {
		const info = statSync(file);
		return info.mtimeMs >= startedMs - 5000 && info.size > 0;
	} catch {
		return false;
	}
}

function currentComp(kind) {
	const comps = listCompIds();
	for (const comp of comps) {
		if (!fresh(outputPath(comp, kind))) return comp;
	}
	return 'all';
}

function run(command, subArgs, phase, kind) {
	return new Promise(function (resolve) {
		const child = spawn(command, subArgs, { cwd: repoRoot, env: process.env });
		const timer = setInterval(function () {
			writeStatus({ phase: phase, comp: currentComp(kind) });
		}, 4000);
		const onData = function (chunk) {
			try {
				appendFileSync(logPath, String(chunk));
			} catch {
				// A log write failure never changes render truth.
			}
		};
		child.stdout.on('data', onData);
		child.stderr.on('data', onData);
		child.on('error', function (error) {
			clearInterval(timer);
			resolve({ code: 127, error: error.message });
		});
		child.on('close', function (code) {
			clearInterval(timer);
			writeStatus({ phase: phase, comp: 'all' });
			resolve({ code: code === null ? 1 : code });
		});
	});
}

function probe(file) {
	return new Promise(function (resolve) {
		const ffprobe = process.env.MEDIA_STUDIO_FFPROBE_PATH || 'ffprobe';
		const child = spawn(ffprobe, [
			'-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file
		]);
		let out = '';
		child.stdout.on('data', function (chunk) { out += String(chunk); });
		child.on('error', function (error) {
			resolve({ ok: false, problem: 'probe_failed:' + error.message });
		});
		child.on('close', function (code) {
			if (code !== 0) {
				resolve({ ok: false, problem: 'probe_exit:' + code });
				return;
			}
			try {
				const info = JSON.parse(out);
				const duration = Number(info.format && info.format.duration);
				const streams = info.streams || [];
				const hasVideo = streams.some(function (stream) { return stream.codec_type === 'video'; });
				const hasAudio = streams.some(function (stream) { return stream.codec_type === 'audio'; });
				if (!Number.isFinite(duration) || duration <= 0) {
					resolve({ ok: false, problem: 'duration_unreadable' });
					return;
				}
				if (!hasVideo) {
					resolve({ ok: false, problem: 'video_stream_missing' });
					return;
				}
				if (!hasAudio) {
					resolve({ ok: false, problem: 'audio_stream_missing' });
					return;
				}
				if (Math.abs(duration - targetSeconds) > toleranceSeconds) {
					resolve({ ok: false, problem: 'duration_out_of_tolerance:' + duration.toFixed(3) });
					return;
				}
				resolve({ ok: true, problem: null, durationSeconds: duration });
			} catch {
				resolve({ ok: false, problem: 'probe_json_invalid' });
			}
		});
	});
}

async function verify() {
	const comps = listCompIds();
	const artifacts = [];
	if (comps.length === 0) {
		return {
			ok: false,
			checkedAt: new Date().toISOString(),
			targetSeconds: targetSeconds,
			toleranceSeconds: toleranceSeconds,
			artifacts: artifacts,
			failures: ['manifest_missing_or_empty']
		};
	}
	for (const comp of comps) {
		for (const kind of ['render', 'master']) {
			const file = outputPath(comp, kind);
			if (!existsSync(file)) {
				artifacts.push({ comp: comp, kind: kind, path: file, ok: false, problem: 'artifact_missing', bytes: 0, durationSeconds: null });
				continue;
			}
			let bytes = 0;
			try {
				bytes = statSync(file).size;
			} catch {
				bytes = 0;
			}
			if (bytes <= 0) {
				artifacts.push({ comp: comp, kind: kind, path: file, ok: false, problem: 'artifact_empty', bytes: bytes, durationSeconds: null });
				continue;
			}
			const measured = await probe(file);
			artifacts.push({
				comp: comp,
				kind: kind,
				path: file,
				ok: measured.ok,
				problem: measured.problem,
				bytes: bytes,
				durationSeconds: measured.durationSeconds || null
			});
		}
	}
	const failures = artifacts
		.filter(function (artifact) { return !artifact.ok; })
		.map(function (artifact) { return artifact.comp + ':' + artifact.kind + ':' + artifact.problem; });
	return {
		ok: failures.length === 0,
		checkedAt: new Date().toISOString(),
		targetSeconds: targetSeconds,
		toleranceSeconds: toleranceSeconds,
		artifacts: artifacts,
		failures: failures
	};
}

function cleanup() {
	try {
		unlinkSync(lockPath);
	} catch {
		// Already gone.
	}
}

async function main() {
	mkdirSync(outDir, { recursive: true });
	writeFileSync(logPath, 'final-render started ' + startedAt + '\n');
	writeFileSync(lockPath, JSON.stringify({ pid: process.pid, startedAt: startedAt }));
	writeStatus({ phase: 'rendering', comp: 'all', error: null, verified: false, verification: null });
	const build = await run(
		'npx',
		['tsx', 'scripts/dj-sets-build-compilations-v2.mts', '--all'],
		'rendering',
		'render'
	);
	if (build.code !== 0) {
		writeStatus({ phase: 'failed', comp: 'all', error: 'render_failed:' + build.code, finishedAt: new Date().toISOString() });
		cleanup();
		return;
	}
	writeStatus({ phase: 'mastering', comp: 'all' });
	const master = await run(
		'npx',
		['tsx', 'scripts/dj-sets-master.mts', '--all', '--target', 'publication'],
		'mastering',
		'master'
	);
	if (master.code !== 0) {
		writeStatus({ phase: 'failed', comp: 'all', error: 'mastering_failed:' + master.code, finishedAt: new Date().toISOString() });
		cleanup();
		return;
	}
	const verification = await verify();
	if (!verification.ok) {
		writeStatus({ phase: 'failed', comp: 'all', error: 'verification_failed', verification: verification, verified: false, finishedAt: new Date().toISOString() });
		cleanup();
		return;
	}
	writeStatus({ phase: 'done', comp: 'all', error: null, verification: verification, verified: true, finishedAt: new Date().toISOString() });
	cleanup();
}

function fail(error) {
	try {
		writeStatus({ phase: 'failed', comp: 'all', error: 'runner_failed:' + (error && error.message ? error.message : String(error)), finishedAt: new Date().toISOString() });
	} catch {
		// The status file is best-effort once the runner itself is broken.
	}
	cleanup();
	process.exit(1);
}

process.on('uncaughtException', fail);
process.on('unhandledRejection', fail);
main().catch(fail);
`;

function refuse(code: string, status: number, message: string, extra: Record<string, unknown> = {}) {
	return json({ ...refusalBody(code, message), ...extra }, { status });
}

/**
 * Start the render. `force=1` only overrides a stale in-flight status; it never
 * bypasses artifact verification, which happens at the end of the run.
 */
export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = runtimeEnv(event);
	const paths = _resolveFinalRenderPaths(runtime);
	const status = _readFinalRenderStatus(paths.statusPath);
	const gate = _evaluateFinalRenderStart(
		status,
		Date.now(),
		event.url.searchParams.get('force') === '1'
	);
	if (!gate.ok) {
		return refuse(gate.code ?? 'final_render_in_progress', 409, gate.message ?? 'Render in progress.');
	}

	const targetSeconds = _resolveFinalRenderTargetSeconds(paths.manifestPath, runtime);
	const startedAt = new Date().toISOString();
	const started: FinalRenderStatus = {
		schema: _FINAL_RENDER_STATUS_SCHEMA,
		phase: 'rendering',
		comp: 'all',
		startedAt,
		updatedAt: startedAt,
		finishedAt: null,
		error: null,
		logPath: paths.logPath,
		verified: false,
		verification: null
	};

	try {
		mkdirSync(paths.artifactRoot, { recursive: true });
		writeFileSync(paths.runnerPath, _FINAL_RENDER_RUNNER_SOURCE);
		_writeFinalRenderStatus(paths.statusPath, started);
	} catch (error) {
		const failed: FinalRenderStatus = {
			...started,
			phase: 'failed',
			error: `final_render_runner_write_failed:${
				error instanceof Error ? error.message : 'unknown'
			}`,
			finishedAt: new Date().toISOString()
		};
		_writeFinalRenderStatus(paths.statusPath, failed);
		return refuse('final_render_runner_write_failed', 500, failed.error ?? 'Runner write failed.');
	}

	let child: ReturnType<typeof spawn>;
	try {
		child = spawn(
			process.execPath,
			[
				paths.runnerPath,
				paths.repoRoot,
				paths.outDir,
				paths.statusPath,
				paths.lockPath,
				paths.logPath,
				String(targetSeconds)
			],
			{
				cwd: paths.repoRoot,
				detached: true,
				stdio: 'ignore',
				env: process.env
			}
		);
	} catch (error) {
		const failed: FinalRenderStatus = {
			...started,
			phase: 'failed',
			error: `final_render_spawn_failed:${error instanceof Error ? error.message : 'unknown'}`,
			finishedAt: new Date().toISOString()
		};
		_writeFinalRenderStatus(paths.statusPath, failed);
		return refuse('final_render_spawn_failed', 500, failed.error ?? 'Runner spawn failed.');
	}

	child.on('error', (error) => {
		const failed: FinalRenderStatus = {
			...started,
			phase: 'failed',
			error: `final_render_spawn_failed:${error.message}`,
			finishedAt: new Date().toISOString()
		};
		_writeFinalRenderStatus(paths.statusPath, failed);
	});
	if (typeof child.pid !== 'number') {
		const failed: FinalRenderStatus = {
			...started,
			phase: 'failed',
			error: 'final_render_spawn_failed:no_pid',
			finishedAt: new Date().toISOString()
		};
		_writeFinalRenderStatus(paths.statusPath, failed);
		return refuse('final_render_spawn_failed', 500, failed.error ?? 'Runner spawn failed.');
	}
	child.unref();

	return json({ ok: true, accepted: true, status: started }, { status: 202 });
};

/**
 * Read status. A recorded `done` is re-verified against the bytes on disk; a
 * disagreement is persisted as `failed` rather than reported as success.
 */
export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = runtimeEnv(event);
	const paths = _resolveFinalRenderPaths(runtime);
	let status = _readFinalRenderStatus(paths.statusPath);
	const comps = _loadFinalRenderCompIds(paths.manifestPath);
	const targetSeconds = _resolveFinalRenderTargetSeconds(paths.manifestPath, runtime);

	if (status.phase === 'done') {
		if (!_finalRenderVerificationIsFresh(status, paths.outDir, comps)) {
			const verification = await _verifyFinalRenderArtifacts({
				outDir: paths.outDir,
				comps,
				targetSeconds
			});
			status = {
				...status,
				phase: verification.ok ? 'done' : 'failed',
				verified: verification.ok,
				verification,
				error: verification.ok ? null : 'verification_failed',
				updatedAt: new Date().toISOString(),
				finishedAt: verification.ok
					? (status.finishedAt ?? new Date().toISOString())
					: new Date().toISOString()
			};
			_writeFinalRenderStatus(paths.statusPath, status);
		}
	}

	const updated = status.updatedAt ? Date.parse(status.updatedAt) : Number.NaN;
	const stalled =
		(status.phase === 'rendering' || status.phase === 'mastering') &&
		Number.isFinite(updated) &&
		Date.now() - updated > _FINAL_RENDER_IN_PROGRESS_MAX_AGE_MS;

	return json({
		ok: true,
		status,
		stalled,
		comps,
		targetSeconds,
		logTail: status.phase === 'failed' ? _readFinalRenderLogTail(paths.logPath).slice(-4000) : '',
		paths: {
			outDir: paths.outDir,
			statusPath: paths.statusPath,
			logPath: paths.logPath,
			manifestPath: paths.manifestPath
		}
	});
};
