// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Rescued changed-window layered review contracts (from Solunaria pipeline review
// media-studio-layer-review-and-mastering.patch) unified with 409 revision + SHA fencing.

import { TimelineRevisionError } from './revision.ts';

const SHA256_RE = /^[a-f0-9]{64}$/u;

export interface MediaFileRef {
	filePath: string;
	sha256?: string;
}

export interface VerifiedMediaFileRef {
	filePath: string;
	sha256: string;
}

export interface LayerReviewRequest {
	baseline: MediaFileRef;
	candidate: MediaFileRef;
}

export interface ReviewWindow {
	startSeconds: number;
	endSeconds: number;
}

export interface LayerReview {
	baseline: VerifiedMediaFileRef;
	candidate: VerifiedMediaFileRef;
	picture: {
		state: 'identical' | 'changed' | 'full-review';
		windows: ReviewWindow[];
	};
	sound: 'identical' | 'changed' | 'absent';
	chapters: 'identical' | 'changed';
}

export class DigestMismatchError extends Error {
	readonly code = 'digest_mismatch';
	readonly httpStatus = 409;

	constructor(
		readonly entityId: string,
		readonly expectedSha256: string,
		readonly actualSha256: string
	) {
		super(
			`SHA-256 digest mismatch for ${entityId}: expected ${expectedSha256}, actual ${actualSha256}`
		);
		this.name = 'DigestMismatchError';
	}
}

export function isSha256Hex(value: unknown): value is string {
	return typeof value === 'string' && SHA256_RE.test(value);
}

export function validateLayerReviewRequest(input: unknown): LayerReviewRequest {
	if (!input || typeof input !== 'object') {
		throw new Error('layer_review_invalid: request must be an object');
	}
	const rec = input as Record<string, unknown>;
	const allowedTop = new Set(['baseline', 'candidate']);
	for (const k of Object.keys(rec)) {
		if (!allowedTop.has(k)) throw new Error(`layer_review_invalid: unexpected field "${k}"`);
	}
	const parseRef = (label: string, val: unknown): MediaFileRef => {
		if (!val || typeof val !== 'object') {
			throw new Error(`layer_review_invalid: ${label} must be an object`);
		}
		const obj = val as Record<string, unknown>;
		for (const k of Object.keys(obj)) {
			if (k !== 'filePath' && k !== 'sha256') {
				throw new Error(`layer_review_invalid: unexpected field "${label}.${k}"`);
			}
		}
		const filePath = typeof obj.filePath === 'string' ? obj.filePath.trim() : '';
		if (!filePath || filePath.length > 4096) {
			throw new Error(`layer_review_invalid: ${label}.filePath is required`);
		}
		if (obj.sha256 !== undefined && !isSha256Hex(obj.sha256)) {
			throw new Error(`layer_review_invalid: ${label}.sha256 must be 64 lowercase hex chars`);
		}
		return obj.sha256 ? { filePath, sha256: obj.sha256 } : { filePath };
	};

	return {
		baseline: parseRef('baseline', rec.baseline),
		candidate: parseRef('candidate', rec.candidate)
	};
}

/**
 * Enforces both optimistic revision matching AND literal SHA-256 digest matching
 * before admitting a layered review or mastering plan against a saved project.
 */
export function assertRevisionAndShaFence(input: {
	entityId: string;
	expectedRevision: number;
	actualRevision: number;
	expectedSha256: string;
	actualSha256: string;
}): void {
	if (input.expectedRevision !== input.actualRevision) {
		throw new TimelineRevisionError(input.entityId, input.expectedRevision, input.actualRevision);
	}
	if (input.expectedSha256 !== input.actualSha256) {
		throw new DigestMismatchError(input.entityId, input.expectedSha256, input.actualSha256);
	}
}

/**
 * Merges changed/overlapping review windows expanded by `contextSeconds` and
 * clamped to `[0, totalDurationSeconds]`, ensuring unchanged spans stay excluded.
 */
export function mergeReviewWindows(
	rawWindows: ReadonlyArray<ReviewWindow>,
	options: { contextSeconds?: number; totalDurationSeconds?: number; mergeGapSeconds?: number } = {}
): ReviewWindow[] {
	const context = Math.max(0, options.contextSeconds ?? 0);
	const maxDuration = options.totalDurationSeconds;
	const mergeGap = Math.max(0, options.mergeGapSeconds ?? 0);

	const normalized = rawWindows
		.filter((w) => Number.isFinite(w.startSeconds) && Number.isFinite(w.endSeconds) && w.endSeconds > w.startSeconds)
		.map((w) => {
			const start = Math.max(0, w.startSeconds - context);
			const end =
				maxDuration !== undefined ? Math.min(maxDuration, w.endSeconds + context) : w.endSeconds + context;
			return { startSeconds: start, endSeconds: end };
		})
		.filter((w) => w.endSeconds > w.startSeconds)
		.sort((a, b) => a.startSeconds - b.startSeconds || a.endSeconds - b.endSeconds);

	const merged: ReviewWindow[] = [];
	for (const w of normalized) {
		const prev = merged[merged.length - 1];
		if (prev && w.startSeconds <= prev.endSeconds + mergeGap) {
			prev.endSeconds = Math.max(prev.endSeconds, w.endSeconds);
		} else {
			merged.push({ ...w });
		}
	}
	return merged;
}
