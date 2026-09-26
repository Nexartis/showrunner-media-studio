// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import type { MediaCompilationRenderPlan } from './compilation.ts';

export type AttributionIndexErrorCode = 'gap' | 'overlap' | 'empty_creator' | 'invalid_span';

export class AttributionIndexError extends Error {
	readonly code: AttributionIndexErrorCode;

	constructor(code: AttributionIndexErrorCode, message: string) {
		super(message);
		this.name = 'AttributionIndexError';
		this.code = code;
	}
}

export interface AttributionIndexSegment {
	index: number;
	id: string;
	creatorDid: string;
	startTime: number;
	endTime: number;
}

export interface AttributionIndex {
	compilationId: string;
	segments: readonly AttributionIndexSegment[];
}

function assertFiniteNonNegative(value: number, label: string, index: number): void {
	if (!Number.isFinite(value) || value < 0) {
		throw new AttributionIndexError(
			'invalid_span',
			`segments[${index}] ${label} must be a finite, non-negative number (received ${value})`
		);
	}
}

/**
 * Map a compilation render plan's timecoded segments onto a gap-free,
 * sub-second attribution index: each entry names the segment and the creator
 * who owns the half-open wall-clock span `[startTime, endTime)`.
 *
 * The plan is the single source of truth for the segment model
 * (`MediaCompilationPlanSegment`); this builder never invents a second one.
 * It is pure — no I/O, no clock, no ffmpeg — so a render port or an attribution
 * surface can call it without side effects.
 *
 * Refuses, with a named `AttributionIndexError.code`:
 *  - `empty_creator` — a segment carries no creator identity;
 *  - `invalid_span`  — a time is negative/non-finite, or `endTime <= startTime`;
 *  - `gap`           — the first segment does not start at 0, or a later
 *                      segment starts after the previous one ended;
 *  - `overlap`       — a later segment starts before the previous one ended by
 *                      more than that previous segment's declared transition.
 */
export function buildAttributionIndex(plan: MediaCompilationRenderPlan): AttributionIndex {
	const segments: AttributionIndexSegment[] = [];

	for (let index = 0; index < plan.segments.length; index += 1) {
		const segment = plan.segments[index];
		if (segment.creatorDid.trim() === '') {
			throw new AttributionIndexError(
				'empty_creator',
				`segments[${index}] has no creator identity`
			);
		}
		assertFiniteNonNegative(segment.startTime, 'startTime', index);
		assertFiniteNonNegative(segment.endTime, 'endTime', index);
		if (segment.endTime <= segment.startTime) {
			throw new AttributionIndexError(
				'invalid_span',
				`segments[${index}] endTime (${segment.endTime}) must be greater than startTime (${segment.startTime})`
			);
		}

		if (index === 0) {
			if (segment.startTime !== 0) {
				throw new AttributionIndexError(
					'gap',
					`segments[0] startTime must be 0 (received ${segment.startTime})`
				);
			}
		} else {
			const previous = plan.segments[index - 1];
			const delta = segment.startTime - previous.endTime;
			if (delta > 0) {
				throw new AttributionIndexError(
					'gap',
					`segments[${index}] starts at ${segment.startTime} but segments[${index - 1}] ended at ${previous.endTime}`
				);
			}
			if (delta < 0) {
				const allowed = previous.transitionToNext?.durationSeconds ?? 0;
				if (-delta > allowed) {
					throw new AttributionIndexError(
						'overlap',
						`segments[${index}] overlaps segments[${index - 1}] by ${-delta}s, past the ${allowed}s transition`
					);
				}
			}
		}

		segments.push({
			index,
			id: segment.id,
			creatorDid: segment.creatorDid,
			startTime: segment.startTime,
			endTime: segment.endTime
		});
	}

	return { compilationId: plan.compilationId, segments };
}
