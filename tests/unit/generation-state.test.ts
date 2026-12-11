// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	IllegalGenerationTransitionError,
	canTransitionGenerationState,
	initialGenerationState,
	transitionGenerationState
} from '../../src/lib/server/generation/state';
import {
	PROVIDER_POLL_BASE_MS,
	nextProviderPollDelayMs,
	parseRetryAfterMs,
	shouldPollProvider
} from '../../src/lib/server/generation/polling';

describe('generation state machine', () => {
	it('advances through the paid-effect and custody boundary', () => {
		const at = new Date('2026-09-01T00:00:00Z');
		let state = initialGenerationState(at);

		for (const next of [
			'validating',
			'admitted',
			'submission_started',
			'submitted',
			'queued',
			'running',
			'succeeded_pending_ingest',
			'ingesting',
			'ready_for_review',
			'approved'
		] as const) {
			state = transitionGenerationState(state, next, { at });
		}

		expect(state).toMatchObject({ state: 'approved', revision: 10 });
	});

	it('makes submission ambiguity recoverable only through observed provider state', () => {
		const at = new Date('2026-09-01T00:00:00Z');
		const started = {
			state: 'submission_started' as const,
			revision: 3,
			changedAt: at.toISOString()
		};
		const unknown = transitionGenerationState(started, 'submission_unknown', { at });

		expect(canTransitionGenerationState(unknown.state, 'submitted')).toBe(true);
		expect(canTransitionGenerationState(unknown.state, 'submission_started')).toBe(false);
	});

	it('refuses illegal shortcuts to approval', () => {
		const state = initialGenerationState(new Date('2026-09-01T00:00:00Z'));

		expect(() => transitionGenerationState(state, 'approved')).toThrowError(
			IllegalGenerationTransitionError
		);
	});
});

describe('provider polling policy', () => {
	it('uses a deterministic thirty-second cadence with bounded jitter', () => {
		const first = nextProviderPollDelayMs({ jobKey: 'job-1', pollNumber: 1 });
		const repeated = nextProviderPollDelayMs({ jobKey: 'job-1', pollNumber: 1 });

		expect(first).toBe(repeated);
		expect(first).toBeGreaterThanOrEqual(PROVIDER_POLL_BASE_MS);
		expect(first).toBeLessThanOrEqual(33_000);
	});

	it('backs transient reads off and honors Retry-After', () => {
		const backedOff = nextProviderPollDelayMs({
			jobKey: 'job-1',
			pollNumber: 4,
			consecutiveTransientFailures: 3
		});
		const retryAfter = nextProviderPollDelayMs({
			jobKey: 'job-1',
			pollNumber: 5,
			retryAfterMs: 180_000
		});

		expect(backedOff).toBeLessThanOrEqual(132_000);
		expect(retryAfter).toBe(180_000);
	});

	it('parses both Retry-After forms and stops polling terminal states', () => {
		const now = Date.parse('2026-09-01T00:00:00Z');

		expect(parseRetryAfterMs('45', now)).toBe(45_000);
		expect(parseRetryAfterMs('Tue, 01 Sep 2026 00:01:00 GMT', now)).toBe(60_000);
		expect(shouldPollProvider('running')).toBe(true);
		expect(shouldPollProvider('succeeded')).toBe(false);
	});
});
