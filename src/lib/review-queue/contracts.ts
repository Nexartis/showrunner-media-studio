// SPDX-License-Identifier: MIT
import type { FixtureReviewEvent } from '../intake/contracts.ts';
import type { DurableFixtureGenerationJob } from '../server/local-sqlite/contracts.ts';

export type ReviewQueueFilter =
	| 'all'
	| 'ready'
	| 'needs-work'
	| 'use-source'
	| 'deferred'
	| 'approved'
	| 'rejected'
	| 'failed'
	| 'processing';

export type ReviewQueueState = Exclude<ReviewQueueFilter, 'all'>;

export interface ReviewQueueItem {
	job: DurableFixtureGenerationJob;
	reviewHistory: FixtureReviewEvent[];
	latestReview?: FixtureReviewEvent;
	approval?: {
		id: string;
		receiptId: string;
		decision: 'approve' | 'reject';
		outputSha256: string;
	};
	handoff?: { id: string; contentDid: string; mediaDid: string; receiptId: string };
}

const FAILED_STATES = new Set(['failed', 'expired', 'quarantined', 'ingest_failed', 'cancelled']);
const PROCESSING_STATES = new Set(['queued', 'running', 'submitted', 'submission_unknown']);

export function latestReviewEvent(
	events: readonly FixtureReviewEvent[]
): FixtureReviewEvent | undefined {
	return [...events].sort((left, right) => left.createdAt.localeCompare(right.createdAt)).at(-1);
}

export function reviewQueueState(item: ReviewQueueItem): ReviewQueueState {
	if (item.approval) return item.approval.decision === 'approve' ? 'approved' : 'rejected';
	if (item.latestReview) return item.latestReview.decision;
	if (FAILED_STATES.has(item.job.status)) return 'failed';
	if (item.job.status === 'ready_for_review') return 'ready';
	if (PROCESSING_STATES.has(item.job.status)) return 'processing';
	return 'failed';
}

export function reviewQueueLabel(item: ReviewQueueItem): string {
	const state = reviewQueueState(item);
	return state === 'needs-work'
		? 'Needs work'
		: state === 'use-source'
			? 'Use source'
			: state === 'ready'
				? 'Ready to review'
				: state[0].toUpperCase() + state.slice(1);
}

export function filterReviewQueue(
	items: readonly ReviewQueueItem[],
	filter: ReviewQueueFilter,
	latestBatchOnly: boolean
): ReviewQueueItem[] {
	const latestBatchId = items.find((item) => item.job.intake?.batchId)?.job.intake?.batchId;
	return items.filter((item) => {
		if (latestBatchOnly && latestBatchId && item.job.intake?.batchId !== latestBatchId)
			return false;
		return filter === 'all' || reviewQueueState(item) === filter;
	});
}
