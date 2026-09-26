// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

import { describe, expect, it } from 'vitest';

import {
	AttributionIndexError,
	buildAttributionIndex
} from '../../src/lib/media/attribution-index.ts';
import type { MediaCompilationRenderPlan } from '../../src/lib/media/compilation.ts';

const COMPILATION_ID = `media-compilation-${'c'.repeat(32)}`;

function plan(segments: MediaCompilationRenderPlan['segments']): MediaCompilationRenderPlan {
	return {
		compilationId: COMPILATION_ID,
		projectId: 'project-one',
		title: 'Attribution cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0,
		totalDurationSeconds: segments[segments.length - 1]?.endTime ?? 0,
		segments
	};
}

const contiguousSegments: MediaCompilationRenderPlan['segments'] = [
	{
		index: 0,
		id: 'one',
		title: 'One',
		creatorDid: 'did:example:one',
		filePath: '/intake/one.mp4',
		startTime: 0,
		endTime: 2,
		durationSeconds: 2
	},
	{
		index: 1,
		id: 'two',
		title: 'Two',
		creatorDid: 'did:example:two',
		filePath: '/intake/two.mp4',
		startTime: 2,
		endTime: 3.5,
		durationSeconds: 1.5
	}
];

function refusal(segments: MediaCompilationRenderPlan['segments']): AttributionIndexError {
	try {
		buildAttributionIndex(plan(segments));
	} catch (error) {
		expect(error).toBeInstanceOf(AttributionIndexError);
		return error as AttributionIndexError;
	}
	throw new Error('expected buildAttributionIndex to refuse, but it returned an index');
}

describe('buildAttributionIndex', () => {
	it('maps a contiguous plan to a gap-free attribution index', () => {
		const index = buildAttributionIndex(plan(contiguousSegments));
		expect(index).toEqual({
			compilationId: COMPILATION_ID,
			segments: [
				{
					index: 0,
					id: 'one',
					creatorDid: 'did:example:one',
					startTime: 0,
					endTime: 2
				},
				{
					index: 1,
					id: 'two',
					creatorDid: 'did:example:two',
					startTime: 2,
					endTime: 3.5
				}
			]
		});
	});

	it('accepts an overlap that is exactly the declared transition', () => {
		const index = buildAttributionIndex(
			plan([
				{
					...contiguousSegments[0],
					transitionToNext: { type: 'fade', durationSeconds: 1 }
				},
				{ ...contiguousSegments[1], startTime: 1, endTime: 2.5, durationSeconds: 1.5 }
			])
		);
		expect(index.segments[1]?.startTime).toBe(1);
	});

	it('refuses a gap between consecutive segments', () => {
		const error = refusal([
			{ ...contiguousSegments[0] },
			{ ...contiguousSegments[1], startTime: 2.5 }
		]);
		expect(error.code).toBe('gap');
	});

	it('refuses a plan whose first segment does not start at zero', () => {
		const error = refusal([{ ...contiguousSegments[0], startTime: 0.5, endTime: 2.5 }]);
		expect(error.code).toBe('gap');
	});

	it('refuses an overlap between consecutive segments', () => {
		const error = refusal([
			{ ...contiguousSegments[0] },
			{ ...contiguousSegments[1], startTime: 1.5 }
		]);
		expect(error.code).toBe('overlap');
	});

	it('refuses an empty creator identity', () => {
		const error = refusal([{ ...contiguousSegments[0], creatorDid: '   ' }, contiguousSegments[1]]);
		expect(error.code).toBe('empty_creator');
	});

	it('refuses a negative time', () => {
		const error = refusal([{ ...contiguousSegments[0], startTime: -1, endTime: 2 }]);
		expect(error.code).toBe('invalid_span');
	});

	it('refuses an end time that is not after its start time', () => {
		const error = refusal([{ ...contiguousSegments[0], startTime: 0, endTime: 0 }]);
		expect(error.code).toBe('invalid_span');
	});

	it('refuses a plan whose last segment leaves an unattributed tail', () => {
		const segments = contiguousSegments.map((segment) => ({ ...segment }));
		const mismatched: MediaCompilationRenderPlan = {
			...plan(segments),
			totalDurationSeconds: 4
		};
		let thrown: AttributionIndexError | null = null;
		try {
			buildAttributionIndex(mismatched);
		} catch (error) {
			thrown = error as AttributionIndexError;
		}
		expect(thrown).toBeInstanceOf(AttributionIndexError);
		expect(thrown?.code).toBe('gap');
	});

	it('refuses a plan whose last segment extends past the compilation', () => {
		const segments = contiguousSegments.map((segment) => ({ ...segment }));
		const mismatched: MediaCompilationRenderPlan = {
			...plan(segments),
			totalDurationSeconds: 3
		};
		let thrown: AttributionIndexError | null = null;
		try {
			buildAttributionIndex(mismatched);
		} catch (error) {
			thrown = error as AttributionIndexError;
		}
		expect(thrown).toBeInstanceOf(AttributionIndexError);
		expect(thrown?.code).toBe('invalid_span');
	});

	it('accepts an overlap that the builder produced by rounding to milliseconds', () => {
		const segments: MediaCompilationRenderPlan['segments'] = [
			{
				...contiguousSegments[0],
				startTime: 0,
				endTime: 1.235,
				durationSeconds: 1.2346,
				transitionToNext: { type: 'fade', durationSeconds: 0.2344 }
			},
			{ ...contiguousSegments[1], startTime: 1, endTime: 2 }
		];
		const index = buildAttributionIndex(plan(segments));
		expect(index.segments).toHaveLength(2);
	});
});
