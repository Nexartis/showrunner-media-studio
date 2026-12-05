// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Portable classified resilience primitives shared by @nexartis/signal-core
// (Cloudflare Workers D1 + desktop Node) and Showrunner Media Studio server.
// Zero Node-only imports so Workers bundles stay clean.

export type ErrorDisposition = 'transient' | 'auth' | 'permanent' | 'cancelled';

export interface ClassifiedErrorInfo {
	disposition: ErrorDisposition;
	code: string;
	message: string;
	httpStatus?: number;
	retryAfterMs?: number | null;
}

export class ClassifiedError extends Error {
	readonly disposition: ErrorDisposition;
	readonly code: string;
	readonly httpStatus?: number;
	readonly retryAfterMs: number | null;

	constructor(info: ClassifiedErrorInfo, cause?: unknown) {
		super(info.message);
		this.name = 'ClassifiedError';
		this.disposition = info.disposition;
		this.code = info.code;
		this.httpStatus = info.httpStatus;
		this.retryAfterMs = info.retryAfterMs ?? null;
		if (cause !== undefined) {
			(this as { cause?: unknown }).cause = cause;
		}
	}

	toInfo(): ClassifiedErrorInfo {
		return {
			disposition: this.disposition,
			code: this.code,
			message: this.message,
			httpStatus: this.httpStatus,
			retryAfterMs: this.retryAfterMs
		};
	}
}

export function isClassifiedError(err: unknown): err is ClassifiedError {
	return err instanceof ClassifiedError;
}

const TRANSIENT_HTTP_STATUSES = new Set([
	408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 523, 524, 529
]);

const PERMANENT_HTTP_STATUSES = new Set([
	400, 402, 403, 404, 405, 406, 409, 410, 411, 412, 413, 414, 415, 416, 422, 451
]);

/**
 * Parses an HTTP Retry-After header (delta-seconds or HTTP-date) into milliseconds.
 * Returns null if absent or unparseable. Clamped to [0, maxCapMs].
 */
export function parseRetryAfterMs(
	headerValue: string | null | undefined,
	nowMs = Date.now(),
	maxCapMs = 60_000
): number | null {
	if (!headerValue) return null;
	const trimmed = headerValue.trim();
	if (!trimmed) return null;

	if (/^\d+(\.\d+)?$/.test(trimmed)) {
		const seconds = Number(trimmed);
		if (!Number.isFinite(seconds) || seconds < 0) return null;
		return Math.min(maxCapMs, Math.max(0, Math.round(seconds * 1_000)));
	}

	const parsedMs = Date.parse(trimmed);
	if (Number.isNaN(parsedMs)) return null;
	const deltaMs = parsedMs - nowMs;
	return Math.min(maxCapMs, Math.max(0, deltaMs));
}

export function classifyHttpStatus(
	status: number,
	retryAfterHeader?: string | null,
	detail?: string
): ClassifiedErrorInfo {
	const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
	const code = `http_${status}`;
	const suffix = detail ? `: ${detail}` : '';

	if (status === 401) {
		return {
			disposition: 'auth',
			code,
			message: `HTTP 401 unauthorized${suffix}`,
			httpStatus: status,
			retryAfterMs: null
		};
	}

	if (TRANSIENT_HTTP_STATUSES.has(status) || (status >= 500 && status < 600)) {
		return {
			disposition: 'transient',
			code,
			message: `HTTP ${status} transient error${suffix}`,
			httpStatus: status,
			retryAfterMs
		};
	}

	if (PERMANENT_HTTP_STATUSES.has(status) || (status >= 400 && status < 500)) {
		return {
			disposition: 'permanent',
			code,
			message: `HTTP ${status} error${suffix}`,
			httpStatus: status,
			retryAfterMs: null
		};
	}

	return {
		disposition: 'permanent',
		code,
		message: `HTTP ${status}${suffix}`,
		httpStatus: status,
		retryAfterMs: null
	};
}

const TRANSIENT_ERROR_CODES = new Set([
	'ECONNRESET',
	'ETIMEDOUT',
	'EAI_AGAIN',
	'ENOTFOUND',
	'ECONNREFUSED',
	'EPIPE',
	'EHOSTUNREACH',
	'ENETUNREACH',
	'ECONNABORTED',
	'EAGAIN',
	'EBUSY',
	'ESTALE',
	'UND_ERR_SOCKET',
	'UND_ERR_CONNECT_TIMEOUT',
	'UND_ERR_HEADERS_TIMEOUT',
	'UND_ERR_BODY_TIMEOUT',
	'UND_ERR_CLOSED',
	'UND_ERR_DESTROYED',
	'SQLITE_BUSY',
	'SQLITE_LOCKED'
]);

const PERMANENT_FS_ERROR_CODES = new Set([
	'ENOSPC',
	'EROFS',
	'EACCES',
	'EPERM',
	'ENOENT',
	'EISDIR',
	'ENOTDIR',
	'ENAMETOOLONG',
	'EMFILE',
	'EXDEV'
]);

const TRANSIENT_MESSAGE_RE =
	/(socket hang up|other side closed|terminated|fetch failed|network error|econnreset|etimedout|eai_again|econnrefused|epipe|headers timeout|body timeout|connect timeout|stream stalled|download_truncated|empty_stream|sqlite_busy|database is locked|rate limit|too many requests|service unavailable|bad gateway|gateway timeout|overloaded)/i;

const PERMANENT_FS_MESSAGE_RE =
	/(no space left on device|enospc|read-only file system|permission denied|eacces|eperm)/i;

function extractNestedErrorCodes(err: unknown): string[] {
	const codes: string[] = [];
	const seen = new Set<unknown>();
	let cur: unknown = err;
	for (let depth = 0; depth < 5 && cur && typeof cur === 'object' && !seen.has(cur); depth += 1) {
		seen.add(cur);
		const record = cur as { code?: unknown; name?: unknown; cause?: unknown };
		if (typeof record.code === 'string' && record.code.trim()) {
			codes.push(record.code.trim());
		}
		if (typeof record.name === 'string' && record.name.trim()) {
			codes.push(record.name.trim());
		}
		cur = record.cause;
	}
	return codes;
}

function extractCombinedMessage(err: unknown): string {
	if (typeof err === 'string') return err;
	const parts: string[] = [];
	const seen = new Set<unknown>();
	let cur: unknown = err;
	for (let depth = 0; depth < 4 && cur && typeof cur === 'object' && !seen.has(cur); depth += 1) {
		seen.add(cur);
		const record = cur as { message?: unknown; cause?: unknown };
		if (typeof record.message === 'string' && record.message.trim()) {
			parts.push(record.message.trim());
		}
		cur = record.cause;
	}
	return parts.join(' | ') || String(err);
}

/**
 * Classifies an arbitrary thrown error (fetch/undici/Node/timeout/abort/SQLite)
 * into transient vs auth vs permanent vs cancelled.
 */
export function classifyNetworkError(
	err: unknown,
	signal?: AbortSignal
): ClassifiedErrorInfo {
	if (isClassifiedError(err)) {
		return err.toInfo();
	}

	const codes = extractNestedErrorCodes(err);
	const message = extractCombinedMessage(err);

	// Check explicit timeout before AbortError (AbortSignal.timeout throws TimeoutError).
	if (
		codes.includes('TimeoutError') ||
		codes.includes('ETIMEDOUT') ||
		/timed?\s*out/i.test(message)
	) {
		return {
			disposition: 'transient',
			code: 'fetch_timeout',
			message
		};
	}

	if (signal?.aborted) {
		return {
			disposition: 'cancelled',
			code: 'aborted',
			message: message || 'Operation cancelled'
		};
	}

	if (codes.includes('AbortError')) {
		return {
			disposition: 'cancelled',
			code: 'aborted',
			message: message || 'Operation aborted'
		};
	}

	for (const code of codes) {
		if (PERMANENT_FS_ERROR_CODES.has(code)) {
			return {
				disposition: 'permanent',
				code: code.toLowerCase(),
				message
			};
		}
	}

	if (PERMANENT_FS_MESSAGE_RE.test(message)) {
		return {
			disposition: 'permanent',
			code: 'fs_permanent_error',
			message
		};
	}

	for (const code of codes) {
		if (TRANSIENT_ERROR_CODES.has(code)) {
			return {
				disposition: 'transient',
				code: code.toLowerCase(),
				message
			};
		}
	}

	if (TRANSIENT_MESSAGE_RE.test(message)) {
		return {
			disposition: 'transient',
			code: 'network_error',
			message
		};
	}

	return {
		disposition: 'permanent',
		code: 'unclassified_error',
		message
	};
}

/**
 * AWS full-jitter exponential backoff, respecting an optional Retry-After floor.
 */
export function computeJitteredBackoffMs(
	attempt: number,
	baseMs = 1_000,
	maxMs = 15_000,
	retryAfterMs?: number | null,
	rng: () => number = Math.random
): number {
	const safeAttempt = Math.max(1, Math.floor(attempt));
	const expCap = Math.min(maxMs, baseMs * Math.pow(2, safeAttempt - 1));
	const floor = Math.min(expCap, Math.max(50, Math.round(baseMs * 0.25)));
	const rand = Math.min(1, Math.max(0, rng()));
	const jittered = Math.round(floor + rand * Math.max(0, expCap - floor));

	if (typeof retryAfterMs === 'number' && Number.isFinite(retryAfterMs) && retryAfterMs > 0) {
		const effectiveMax = Math.max(maxMs, retryAfterMs);
		return Math.min(effectiveMax, Math.max(jittered, Math.round(retryAfterMs)));
	}

	return jittered;
}

export function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
	if (signal?.aborted) {
		return Promise.reject(
			new ClassifiedError({
				disposition: 'cancelled',
				code: 'aborted',
				message: 'Sleep aborted'
			})
		);
	}
	const delay = Math.max(0, Math.round(ms));
	if (delay === 0) return Promise.resolve();

	return new Promise<void>((resolve, reject) => {
		const onAbort = () => {
			clearTimeout(timer);
			reject(
				new ClassifiedError({
					disposition: 'cancelled',
					code: 'aborted',
					message: 'Sleep aborted'
				})
			);
		};
		const timer = setTimeout(() => {
			if (signal) signal.removeEventListener('abort', onAbort);
			resolve();
		}, delay);
		if (signal) {
			signal.addEventListener('abort', onAbort, { once: true });
		}
	});
}

export interface RetryEvent {
	attempt: number;
	maxAttempts: number;
	delayMs: number;
	error: ClassifiedErrorInfo;
}

export interface WithRetryOptions {
	maxAttempts?: number;
	baseDelayMs?: number;
	maxDelayMs?: number;
	signal?: AbortSignal;
	/** Optional absolute epoch ms deadline; no retry will sleep past it. */
	deadlineMs?: number;
	classify?: (err: unknown) => ClassifiedErrorInfo;
	onRetry?: (event: RetryEvent) => void;
	rng?: () => number;
}

/**
 * Executes `fn(attempt)` with bounded, jittered exponential backoff ONLY on
 * errors classified as `'transient'`. Auth, permanent, and cancelled errors
 * fail fast without retry.
 */
export async function withRetry<T>(
	fn: (attempt: number) => Promise<T>,
	options: WithRetryOptions = {}
): Promise<T> {
	const maxAttempts = Math.max(1, Math.floor(options.maxAttempts ?? 3));
	const baseDelayMs = Math.max(25, options.baseDelayMs ?? 1_000);
	const maxDelayMs = Math.max(baseDelayMs, options.maxDelayMs ?? 15_000);
	const classify = options.classify ?? ((err: unknown) => classifyNetworkError(err, options.signal));

	let lastError: unknown;
	for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
		if (options.signal?.aborted) {
			throw new ClassifiedError({
				disposition: 'cancelled',
				code: 'aborted',
				message: 'Operation cancelled before attempt'
			});
		}
		try {
			return await fn(attempt);
		} catch (err) {
			lastError = err;
			const info = classify(err);
			if (info.disposition !== 'transient' || attempt >= maxAttempts) {
				throw err;
			}

			let delayMs = computeJitteredBackoffMs(
				attempt,
				baseDelayMs,
				maxDelayMs,
				info.retryAfterMs,
				options.rng
			);

			if (typeof options.deadlineMs === 'number') {
				const remaining = options.deadlineMs - Date.now();
				if (remaining <= 250) {
					throw err;
				}
				delayMs = Math.min(delayMs, Math.max(50, remaining - 250));
			}

			options.onRetry?.({
				attempt,
				maxAttempts,
				delayMs,
				error: info
			});

			await sleepAbortable(delayMs, options.signal);
		}
	}

	throw lastError;
}

/**
 * Coalesces concurrent calls for the same key into one in-flight Promise.
 */
export class SingleFlight<T> {
	private readonly inFlight = new Map<string, Promise<T>>();

	run(key: string, fn: () => Promise<T>): Promise<T> {
		const existing = this.inFlight.get(key);
		if (existing) return existing;

		const promise = Promise.resolve()
			.then(fn)
			.finally(() => {
				if (this.inFlight.get(key) === promise) {
					this.inFlight.delete(key);
				}
			});

		this.inFlight.set(key, promise);
		return promise;
	}

	has(key: string): boolean {
		return this.inFlight.has(key);
	}
}
