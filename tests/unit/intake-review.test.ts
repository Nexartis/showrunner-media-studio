// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import {
	fixtureRevisionJobId,
	hasFixtureCreativeRevision,
	parseFixtureReviewRequest,
	revisionLineage,
	revisionProvenance,
	selectRevisionFeedback
} from '../../src/lib/intake/review.ts';
import { createDefaultFinishingProfile } from '../../src/lib/finishing/index.ts';
import type { DurableFixtureGenerationJob } from '../../src/lib/server/local-sqlite/contracts.ts';
import type { FixtureSubmission } from '../../src/lib/intake/contracts.ts';

function parent(): DurableFixtureGenerationJob {
	return {
		id: 'fixture-parent',
		projectId: 'project-one',
		briefRevision: 2,
		status: 'ready_for_review',
		prompt: 'A sufficiently detailed rights-cleared fixture prompt.',
		resolution: '1080p',
		aspectRatio: '16:9',
		durationSeconds: 8,
		finishing: createDefaultFinishingProfile(),
		progress: 1,
		specDigest: 'a'.repeat(64),
		submittedBy: 'showrunner',
		authorityDecisionId: 'decision-one',
		credentialState: 'not_configured',
		estimatedCostUsd: 0,
		actualCostUsd: 0,
		pollCount: 1,
		createdAt: '2026-09-08T07:00:00.000Z',
		updatedAt: '2026-09-08T07:01:00.000Z',
		intake: {
			sourceSystem: 'showrunner',
			externalId: 'source-one',
			idempotencyKey: 'source-one-v1',
			sourceUpdatedAt: '2026-09-08T06:00:00.000Z',
			batchId: 'batch-one'
		},
		lineage: { version: 3 }
	};
}

describe('revision review contracts', () => {
	it('requires actionable notes for Needs work and preserves optional timecode feedback', () => {
		expect(() =>
			parseFixtureReviewRequest({ idempotencyKey: 'review-one', decision: 'needs-work' })
		).toThrow('fixture_review_notes_required');
		expect(
			parseFixtureReviewRequest({
				idempotencyKey: 'review-one',
				decision: 'needs-work',
				notes: '  Move the logo above title-safe. ',
				reasonCode: ' safe-area ',
				timecodeSec: 4.25
			})
		).toEqual({
			idempotencyKey: 'review-one',
			decision: 'needs-work',
			notes: 'Move the logo above title-safe.',
			reasonCode: 'safe-area',
			timecodeSec: 4.25
		});
	});

	it('selects the latest Needs work event unless a specific event is requested', () => {
		const events = [
			{ id: 'feedback-one', decision: 'needs-work' },
			{ id: 'defer-one', decision: 'deferred' },
			{ id: 'feedback-two', decision: 'needs-work' }
		] as never;
		expect(selectRevisionFeedback(events)?.id).toBe('feedback-two');
		expect(selectRevisionFeedback(events, 'feedback-one')?.id).toBe('feedback-one');
		expect(selectRevisionFeedback(events, 'defer-one')).toBeUndefined();
	});

	it('derives stable successor identity and explicit parent lineage', async () => {
		const source = parent();
		const input = {
			parentJobId: source.id,
			feedbackId: 'feedback-one',
			specDigest: 'b'.repeat(64)
		};
		expect(await fixtureRevisionJobId(input)).toBe(await fixtureRevisionJobId(input));
		expect(revisionLineage(source, 'feedback-one')).toEqual({
			version: 4,
			reprocessOfJobId: source.id,
			feedbackId: 'feedback-one'
		});
		expect(revisionProvenance(source, 'feedback-one')).toMatchObject({
			idempotencyKey: 'source-one-v1:feedback:feedback-one'
		});
		expect(revisionProvenance(source, 'feedback-one')).not.toHaveProperty('batchId');
	});

	it('does not mistake a revision counter change for a creative change', () => {
		const source = parent();
		const unchanged: FixtureSubmission = {
			mode: 'fixture',
			projectId: source.projectId,
			briefRevision: source.briefRevision + 1,
			prompt: source.prompt,
			output: {
				resolution: source.resolution,
				aspectRatio: source.aspectRatio,
				durationSeconds: source.durationSeconds
			},
			finishing: source.finishing,
			referencesRightsComplete: true,
			spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
		};
		expect(hasFixtureCreativeRevision(source, unchanged)).toBe(false);
		expect(
			hasFixtureCreativeRevision(source, { ...unchanged, prompt: `${source.prompt} Revised.` })
		).toBe(true);
	});
});
