// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

/**
 * Shared client-side storage recovery contract so every station (Show Compiler,
 * Master & Deliver, Brand & Label, Home Dashboard, Storage Settings) reacts to
 * DataStoreManager transitions automatically with zero manual clicks.
 */

export const STUDIO_STORAGE_RECOVERED_EVENT = 'studio:storage-recovered';
export const STUDIO_STORAGE_UNAVAILABLE_EVENT = 'studio:storage-unavailable';

export interface Storage503Classification {
	isStorage503: boolean;
	state: string;
	recoverable: boolean;
	retryAfterMs: number;
	label: string | null;
	storageId: string | null;
	message: string;
}

export function classifyStorage503(status: number, data: unknown): Storage503Classification {
	const rec = data && typeof data === 'object' ? (data as Record<string, unknown>) : null;
	const errCode = typeof rec?.error === 'string' ? rec.error : '';
	const msg = typeof rec?.message === 'string' ? rec.message : '';
	const isStorage503 =
		status === 503 &&
		(errCode === 'working_storage_offline' || /working storage|reconnecting to/iu.test(msg));
	const state = typeof rec?.storageState === 'string' ? rec.storageState : 'reconnecting';
	const retryAfterMs =
		typeof rec?.retryAfterMs === 'number' && Number.isFinite(rec.retryAfterMs) && rec.retryAfterMs > 0
			? Math.min(30_000, Math.max(1_000, Math.round(rec.retryAfterMs)))
			: 2_500;
	const label = typeof rec?.storageLabel === 'string' && rec.storageLabel.trim() ? rec.storageLabel : null;
	const storageId = typeof rec?.storageId === 'string' && rec.storageId.trim() ? rec.storageId : null;
	const recoverable =
		typeof rec?.recoverable === 'boolean'
			? rec.recoverable
			: state === 'reconnecting' || state === 'warming_up';
	return {
		isStorage503,
		state,
		recoverable,
		retryAfterMs,
		label,
		storageId,
		message:
			msg ||
			(label
				? `Reconnecting to ${label} — retrying automatically…`
				: 'Reconnecting to working storage — retrying automatically…')
	};
}

let lastUnavailableDispatchMs = 0;

export function notifyStorageUnavailable(detail?: Partial<Storage503Classification>): void {
	if (typeof window === 'undefined') return;
	const now = Date.now();
	if (now - lastUnavailableDispatchMs < 2_000) return;
	lastUnavailableDispatchMs = now;
	window.dispatchEvent(new CustomEvent(STUDIO_STORAGE_UNAVAILABLE_EVENT, { detail: detail ?? {} }));
}

export function notifyStorageRecovered(detail?: unknown): void {
	if (typeof window === 'undefined') return;
	window.dispatchEvent(new CustomEvent(STUDIO_STORAGE_RECOVERED_EVENT, { detail: detail ?? {} }));
}
