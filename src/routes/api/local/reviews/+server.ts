import type { RequestHandler } from './$types';

import { latestReviewEvent, type ReviewQueueItem } from '$lib/review-queue/contracts';
import { apiOk } from '$lib/server/api-response';
import { isResponse, requireLocalControlPlane } from '../_control-plane';

function requestId(): string {
	return crypto.randomUUID();
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const projectId = event.url.searchParams.get('projectId')?.trim() || undefined;
	const items: ReviewQueueItem[] = context.store.listFixtureGenerationJobs(projectId).map((job) => {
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
