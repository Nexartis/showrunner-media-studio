// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Server-side classified resilience utilities for Showrunner Media Studio.
// Re-exports portable HTTP/network retry primitives from @nexartis/signal-core
// and adds Node-specific stream watchdogs, watched subprocess execution,
// FFmpeg error classification, batch isolation, and failure cooldowns.

import { spawn } from 'node:child_process';
import {
	ClassifiedError,
	classifyHttpStatus,
	classifyNetworkError,
	computeJitteredBackoffMs,
	isClassifiedError,
	parseRetryAfterMs,
	SingleFlight,
	sleepAbortable,
	withRetry,
	type ClassifiedErrorInfo,
	type ErrorDisposition,
	type RetryEvent,
	type WithRetryOptions
} from '../../../packages/signal-core/src/index';

export {
	ClassifiedError,
	classifyHttpStatus,
	classifyNetworkError,
	computeJitteredBackoffMs,
	isClassifiedError,
	parseRetryAfterMs,
	SingleFlight,
	sleepAbortable,
	withRetry,
	type ClassifiedErrorInfo,
	type ErrorDisposition,
	type RetryEvent,
	type WithRetryOptions
};

const TRANSIENT_DOWNLOAD_CODES = new Set([
	'http_408',
	'http_425',
	'http_429',
	'http_500',
	'http_502',
	'http_503',
	'http_504',
	'http_520',
	'http_521',
	'http_522',
	'http_523',
	'http_524',
	'http_529',
	'download_truncated',
	'empty_stream',
	'stream_stalled',
	'fetch_timeout',
	'network_error',
	'econnreset',
	'etimedout',
	'eai_again',
	'econnrefused',
	'epipe',
	'und_err_socket',
	'und_err_body_timeout',
	'und_err_headers_timeout',
	'und_err_connect_timeout',
	'interrupted_by_restart'
]);

const PERMANENT_DOWNLOAD_CODES = new Set([
	'ocmeco_showrunner_grant_required',
	'showrunner_forbidden',
	'http_400',
	'http_402',
	'http_403',
	'http_404',
	'http_410',
	'http_422',
	'enospc',
	'erofs',
	'eacces',
	'eperm',
	'fs_permanent_error',
	'download_not_found'
]);

export function classifyDownloadErrorCode(
	code: string | null | undefined
): ErrorDisposition {
	if (!code) return 'permanent';
	const normalized = code.trim().toLowerCase();
	if (normalized === 'showrunner_auth_required' || normalized === 'http_401') {
		return 'auth';
	}
	if (TRANSIENT_DOWNLOAD_CODES.has(normalized)) {
		return 'transient';
	}
	if (PERMANENT_DOWNLOAD_CODES.has(normalized)) {
		return 'permanent';
	}
	if (/^http_5\d\d$/.test(normalized)) return 'transient';
	if (/^http_4\d\d$/.test(normalized)) return 'permanent';
	return 'permanent';
}

export function isTransientDownloadErrorCode(code: string | null | undefined): boolean {
	return classifyDownloadErrorCode(code) === 'transient';
}

/**
 * Classifies FFmpeg / ffprobe failures so callers only retry transient IO/timeout
 * or fall back from VideoToolbox hardware encoders to libx264, while failing fast
 * on corrupt inputs or full disks.
 */
export function classifyFfmpegError(
	stderr: string,
	exitCode: number | null,
	timedOut = false
): ClassifiedErrorInfo {
	const trimmed = stderr.trim();
	const snippet = trimmed.slice(-360);

	if (timedOut) {
		return {
			disposition: 'transient',
			code: 'ffmpeg_timeout',
			message: snippet || 'FFmpeg/ffprobe process timed out'
		};
	}

	if (/(no space left on device|enospc|read-only file system|permission denied)/i.test(trimmed)) {
		return {
			disposition: 'permanent',
			code: 'disk_or_permission_error',
			message: snippet || 'Disk full or permission denied during FFmpeg execution'
		};
	}

	if (
		/(invalid data found|moov atom not found|does not contain any stream|no such file or directory|invalid argument|could not find codec parameters|end of file|corrupt)/i.test(
			trimmed
		)
	) {
		return {
			disposition: 'permanent',
			code: 'corrupt_or_missing_input',
			message: snippet || 'Corrupt or missing media input'
		};
	}

	if (
		/(videotoolbox|vtenc|h264_videotoolbox|cannot create compression session|vtcompressionsession|kvtinvalidSessionErr)/i.test(
			trimmed
		)
	) {
		return {
			disposition: 'transient',
			code: 'encoder_videotoolbox_failed',
			message: snippet || 'Hardware VideoToolbox encoder unavailable or failed'
		};
	}

	if (
		/(cannot open the hardware device|no va display found|failed to initiali[sz]e vaapi|cannot load libcuda|\bnvenc\b|h264_nvenc|hevc_nvenc|h264_vaapi|hevc_vaapi)/i.test(
			trimmed
		)
	) {
		return {
			disposition: 'transient',
			code: 'encoder_hardware_failed',
			message: snippet || 'Hardware VAAPI/NVENC encoder unavailable or failed'
		};
	}

	if (
		/(resource temporarily unavailable|input\/output error|stale file handle|connection reset|broken pipe|temporarily unavailable)/i.test(
			trimmed
		) ||
		exitCode === 137 ||
		exitCode === 143
	) {
		return {
			disposition: 'transient',
			code: 'ffmpeg_transient_io',
			message: snippet || `Transient FFmpeg I/O or signal exit (${exitCode ?? 'null'})`
		};
	}

	return {
		disposition: 'permanent',
		code: 'ffmpeg_failed',
		message: snippet || `FFmpeg exited with code ${exitCode ?? 'unknown'}`
	};
}

export interface StreamWatchdog {
	readonly signal: AbortSignal;
	touch(): void;
	stop(): void;
	isStalled(): boolean;
	isCancelled(): boolean;
}

/**
 * Rolling inactivity watchdog for streaming HTTP downloads or long pipes.
 * Separates user cancellation (`outerSignal`) from stream stalls so stall aborts
 * are retried as transient instead of misclassified as user-cancelled.
 */
export function createStreamWatchdog(
	stallTimeoutMs: number,
	outerSignal?: AbortSignal
): StreamWatchdog {
	const controller = new AbortController();
	let stalled = false;
	let cancelled = Boolean(outerSignal?.aborted);
	let stopped = false;
	let timer: ReturnType<typeof setTimeout> | null = null;

	const clearTimer = () => {
		if (timer) {
			clearTimeout(timer);
			timer = null;
		}
	};

	const onOuterAbort = () => {
		if (stopped) return;
		cancelled = true;
		clearTimer();
		if (!controller.signal.aborted) {
			controller.abort(
				new ClassifiedError({
					disposition: 'cancelled',
					code: 'aborted',
					message: 'Download cancelled by caller'
				})
			);
		}
	};

	if (outerSignal) {
		if (outerSignal.aborted) {
			onOuterAbort();
		} else {
			outerSignal.addEventListener('abort', onOuterAbort, { once: true });
		}
	}

	const armTimer = () => {
		clearTimer();
		if (stopped || cancelled || stalled) return;
		timer = setTimeout(() => {
			if (stopped || cancelled) return;
			stalled = true;
			if (!controller.signal.aborted) {
				controller.abort(
					new ClassifiedError({
						disposition: 'transient',
						code: 'stream_stalled',
						message: `Stream stalled with no bytes received for ${Math.round(stallTimeoutMs / 1000)}s`
					})
				);
			}
		}, Math.max(500, stallTimeoutMs));
	};

	armTimer();

	return {
		signal: controller.signal,
		touch() {
			if (!stopped && !cancelled && !stalled) {
				armTimer();
			}
		},
		stop() {
			stopped = true;
			clearTimer();
			if (outerSignal) {
				outerSignal.removeEventListener('abort', onOuterAbort);
			}
		},
		isStalled() {
			return stalled;
		},
		isCancelled() {
			return cancelled;
		}
	};
}

export interface WatchedProcessOptions {
	timeoutMs?: number;
	signal?: AbortSignal;
	cwd?: string;
	env?: NodeJS.ProcessEnv;
	maxStdoutBytes?: number;
	maxStderrBytes?: number;
	killGraceMs?: number;
}

export interface WatchedProcessResult {
	code: number | null;
	signal: NodeJS.Signals | null;
	stdout: string;
	stderr: string;
	timedOut: boolean;
	aborted: boolean;
}

/**
 * Runs a subprocess with strict wall-clock timeout, bounded stdout/stderr capture,
 * and SIGTERM -> SIGKILL escalation so FFmpeg/ffprobe cannot hang a worker forever.
 */
export function runWatchedProcess(
	command: string,
	args: string[],
	options: WatchedProcessOptions = {}
): Promise<WatchedProcessResult> {
	const timeoutMs = Math.max(500, options.timeoutMs ?? 60_000);
	const maxStdoutBytes = options.maxStdoutBytes ?? 2 * 1024 * 1024;
	const maxStderrBytes = options.maxStderrBytes ?? 512 * 1024;
	const killGraceMs = options.killGraceMs ?? 3_000;

	return new Promise<WatchedProcessResult>((resolve, reject) => {
		if (options.signal?.aborted) {
			resolve({
				code: null,
				signal: 'SIGTERM',
				stdout: '',
				stderr: 'Aborted before spawn',
				timedOut: false,
				aborted: true
			});
			return;
		}

		const child = spawn(command, args, {
			cwd: options.cwd,
			env: options.env,
			stdio: ['ignore', 'pipe', 'pipe']
		});

		let stdout = '';
		let stderr = '';
		let stdoutBytes = 0;
		let stderrBytes = 0;
		let timedOut = false;
		let aborted = false;
		let settled = false;
		let killTimer: ReturnType<typeof setTimeout> | null = null;

		const terminateChild = () => {
			try {
				child.kill('SIGTERM');
			} catch {
				// Process may already have exited.
			}
			if (!killTimer) {
				killTimer = setTimeout(() => {
					try {
						child.kill('SIGKILL');
					} catch {
						// Ignore already-dead process.
					}
				}, killGraceMs);
			}
		};

		const timeoutTimer = setTimeout(() => {
			timedOut = true;
			terminateChild();
		}, timeoutMs);

		const onAbort = () => {
			aborted = true;
			terminateChild();
		};
		options.signal?.addEventListener('abort', onAbort, { once: true });

		const cleanup = () => {
			clearTimeout(timeoutTimer);
			if (killTimer) {
				clearTimeout(killTimer);
				killTimer = null;
			}
			options.signal?.removeEventListener('abort', onAbort);
		};

		child.stdout?.on('data', (chunk: Buffer) => {
			if (stdoutBytes >= maxStdoutBytes) return;
			const slice = chunk.subarray(0, maxStdoutBytes - stdoutBytes);
			stdoutBytes += slice.length;
			stdout += slice.toString('utf8');
		});

		child.stderr?.on('data', (chunk: Buffer) => {
			const text = chunk.toString('utf8');
			if (stderrBytes + chunk.length <= maxStderrBytes) {
				stderrBytes += chunk.length;
				stderr += text;
			} else {
				// Keep the trailing tail of stderr where FFmpeg prints the final error.
				stderr = (stderr + text).slice(-maxStderrBytes);
				stderrBytes = maxStderrBytes;
			}
		});

		child.on('error', (err) => {
			if (settled) return;
			settled = true;
			cleanup();
			reject(err);
		});

		child.on('close', (code, signal) => {
			if (settled) return;
			settled = true;
			cleanup();
			resolve({ code, signal, stdout, stderr, timedOut, aborted });
		});
	});
}

export type BatchItemResult<T, R> =
	| { item: T; index: number; ok: true; value: R }
	| { item: T; index: number; ok: false; error: ClassifiedErrorInfo; rawError: unknown };

/**
 * Executes a batch with bounded concurrency while isolating per-item errors so
 * one bad/corrupt item never aborts or poisons healthy siblings.
 */
export async function runBatchIsolated<T, R>(
	items: readonly T[],
	worker: (item: T, index: number) => Promise<R>,
	options: { concurrency?: number; signal?: AbortSignal } = {}
): Promise<Array<BatchItemResult<T, R>>> {
	const concurrency = Math.max(1, Math.floor(options.concurrency ?? 2));
	const results = new Array<BatchItemResult<T, R>>(items.length);
	let cursor = 0;

	const runNext = async () => {
		while (cursor < items.length) {
			const idx = cursor++;
			const item = items[idx]!;
			if (options.signal?.aborted) {
				results[idx] = {
					item,
					index: idx,
					ok: false,
					error: {
						disposition: 'cancelled',
						code: 'aborted',
						message: 'Batch cancelled'
					},
					rawError: new Error('Batch cancelled')
				};
				continue;
			}
			try {
				const value = await worker(item, idx);
				results[idx] = { item, index: idx, ok: true, value };
			} catch (err) {
				results[idx] = {
					item,
					index: idx,
					ok: false,
					error: classifyNetworkError(err, options.signal),
					rawError: err
				};
			}
		}
	};

	const workers = Array.from({ length: Math.min(concurrency, items.length) }, () => runNext());
	await Promise.all(workers);
	return results;
}

export interface CooldownEntry {
	failures: number;
	lastDisposition: ErrorDisposition;
	lastError: string;
	nextRetryAt: number;
	updatedAt: number;
}

/**
 * Tracks per-item failure cooldowns for autonomous loops (e.g. Autopilot Step B/D)
 * so permanently broken items don't burn CPU on every tick while transient failures
 * retry with bounded exponential backoff.
 */
export class FailureCooldown {
	private readonly entries = new Map<string, CooldownEntry>();
	private readonly transientBaseMs: number;
	private readonly transientMaxMs: number;
	private readonly permanentCooldownMs: number;

	constructor(options?: {
		transientBaseMs?: number;
		transientMaxMs?: number;
		permanentCooldownMs?: number;
	}) {
		this.transientBaseMs = options?.transientBaseMs ?? 60_000;
		this.transientMaxMs = options?.transientMaxMs ?? 30 * 60_000;
		this.permanentCooldownMs = options?.permanentCooldownMs ?? 6 * 60 * 60_000;
	}

	recordFailure(
		key: string,
		disposition: ErrorDisposition,
		error: string,
		nowMs = Date.now()
	): CooldownEntry {
		const prev = this.entries.get(key);
		const failures = (prev?.failures ?? 0) + 1;
		const cooldownMs =
			disposition === 'permanent'
				? this.permanentCooldownMs
				: Math.min(this.transientMaxMs, this.transientBaseMs * Math.pow(2, failures - 1));
		const entry: CooldownEntry = {
			failures,
			lastDisposition: disposition,
			lastError: error,
			nextRetryAt: nowMs + cooldownMs,
			updatedAt: nowMs
		};
		this.entries.set(key, entry);
		return entry;
	}

	recordSuccess(key: string): void {
		this.entries.delete(key);
	}

	isCoolingDown(key: string, nowMs = Date.now()): boolean {
		const entry = this.entries.get(key);
		if (!entry) return false;
		return nowMs < entry.nextRetryAt;
	}

	getState(key: string): CooldownEntry | null {
		return this.entries.get(key) ?? null;
	}

	clear(): void {
		this.entries.clear();
	}
}
