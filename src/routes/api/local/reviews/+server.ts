// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import { latestReviewEvent, type ReviewQueueItem } from '$lib/review-queue/contracts';
import { apiError, apiOk } from '$lib/server/api-response';
import { SAFE_SEGMENT_PATTERN } from '$lib/server/safe-segment';
import { isResponse, requireLocalControlPlane } from '../_control-plane';

function requestId(): string {
	return crypto.randomUUID();
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const requestedProject = event.url.searchParams.get('projectId')?.trim() || undefined;
	// The operator review queue is a cross-project projection; an unfiltered read
	// is still scoped to the caller's tenant by joining `projects` on
	// `tenant_ref`. A supplied filter is validated and tenant-checked below.
	if (requestedProject !== undefined) {
		if (!SAFE_SEGMENT_PATTERN.test(requestedProject)) {
			return apiError(
				'review_project_invalid',
				'Choose a valid local project identifier.',
				requestId(),
				400
			);
		}
		const project = context.store.getProject(requestedProject);
		if (!project || project.tenantRef !== context.tenantRef) {
			return apiError('review_project_not_found', 'Project not found.', requestId(), 404);
		}
	}
	const items: ReviewQueueItem[] = context.store
		.listFixtureGenerationJobsForTenant(context.tenantRef, requestedProject)
		.map((job) => {
			const reviewHistory = context.store.listFixtureReviewEvents(job.id);
			const latestReview = latestReviewEvent(reviewHistory);
			const evidence = context.store.getFixtureReviewEvidence(job.id);
			return {
				job,
				reviewHistory,
				...(latestReview ? { latestReview } : {}),
				...(evidence?.approval ? { approval: evidence.approval } : {}),
				...(evidence?.handoff ? { handoff: evidence.handoff } : {})
			};
		});
	return apiOk({ items }, requestId());
};
