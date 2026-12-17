// SPDX-License-Identifier: MIT
import type { ProviderJobStatus } from './types';

export const PROVIDER_POLL_BASE_MS = 30_000;
export const PROVIDER_POLL_MAX_BACKOFF_MS = 120_000;
export const PROVIDER_POLL_JITTER_FRACTION = 0.1;

function stableUnitInterval(value: string): number {
	let hash = 2_166_136_261;

	for (let index = 0; index < value.length; index += 1) {
		hash ^= value.charCodeAt(index);
		hash = Math.imul(hash, 16_777_619);
	}

	return (hash >>> 0) / 0xffff_ffff;
}

export function deterministicJitter(
	baseMs: number,
	key: string,
	fraction = PROVIDER_POLL_JITTER_FRACTION
): number {
	const centered = stableUnitInterval(key) * 2 - 1;
	return Math.round(baseMs * (1 + centered * fraction));
}

export function parseRetryAfterMs(
	value: string | null | undefined,
	nowMs = Date.now()
): number | undefined {
	if (!value) return undefined;

	const seconds = Number(value);
	if (Number.isFinite(seconds) && seconds >= 0) {
		return Math.ceil(seconds * 1_000);
	}

	const dateMs = Date.parse(value);
	if (!Number.isFinite(dateMs)) return undefined;

	return Math.max(0, dateMs - nowMs);
}

export function nextProviderPollDelayMs(options: {
	jobKey: string;
	pollNumber: number;
	consecutiveTransientFailures?: number;
	retryAfterMs?: number;
}): number {
	const failures = Math.max(0, options.consecutiveTransientFailures ?? 0);
	const backoff = Math.min(PROVIDER_POLL_BASE_MS * 2 ** failures, PROVIDER_POLL_MAX_BACKOFF_MS);
	const jittered = deterministicJitter(
		backoff,
		`${options.jobKey}:${options.pollNumber}:${failures}`
	);

	return Math.max(PROVIDER_POLL_BASE_MS, jittered, options.retryAfterMs ?? 0);
}

export function shouldPollProvider(status: ProviderJobStatus): boolean {
	return status === 'queued' || status === 'running';
}
