// SPDX-License-Identifier: MIT
import { intakeSha256 } from './batch.ts';
import { canonicalFinishingSnapshot } from '../finishing/index.ts';
import type { DurableFixtureGenerationJob } from '../server/local-sqlite/contracts.ts';
import type {
	FixtureReviewDecision,
	FixtureReviewEvent,
	FixtureReviewRequest,
	FixtureSubmission,
	IntakeLineage,
	IntakeProvenance
} from './contracts.ts';

const REVIEW_DECISIONS = new Set<FixtureReviewDecision>(['needs-work', 'use-source', 'deferred']);
const SAFE_KEY = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,511}$/u;

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function optionalText(value: unknown, error: string): string | undefined {
	if (value === undefined) return undefined;
	if (typeof value !== 'string' || value.includes('\0')) throw new Error(error);
	const text = value.trim();
	if (!text) return undefined;
	if (text.length > 4_096) throw new Error(error);
	return text;
}

export function parseFixtureReviewRequest(value: unknown): FixtureReviewRequest {
	if (
		!isRecord(value) ||
		typeof value.idempotencyKey !== 'string' ||
		!SAFE_KEY.test(value.idempotencyKey) ||
		typeof value.decision !== 'string' ||
		!REVIEW_DECISIONS.has(value.decision as FixtureReviewDecision)
	) {
		throw new Error('fixture_review_request_invalid');
	}
	const notes = typeof value.notes === 'string' ? value.notes.trim() : '';
	if (notes.length > 4_096 || notes.includes('\0')) throw new Error('fixture_review_notes_invalid');
	if (value.decision === 'needs-work' && !notes) {
		throw new Error('fixture_review_notes_required');
	}
	const reasonCode = optionalText(value.reasonCode, 'fixture_review_reason_invalid');
	if (
		value.timecodeSec !== undefined &&
		(typeof value.timecodeSec !== 'number' ||
			!Number.isFinite(value.timecodeSec) ||
			value.timecodeSec < 0)
	) {
		throw new Error('fixture_review_timecode_invalid');
	}
	return {
		idempotencyKey: value.idempotencyKey,
		decision: value.decision as FixtureReviewDecision,
		notes,
		...(reasonCode ? { reasonCode } : {}),
		...(typeof value.timecodeSec === 'number' ? { timecodeSec: value.timecodeSec } : {})
	};
}

export function selectRevisionFeedback(
	events: readonly FixtureReviewEvent[],
	feedbackId?: string
): FixtureReviewEvent | undefined {
	const eligible = events.filter((event) => event.decision === 'needs-work');
	return feedbackId ? eligible.find((event) => event.id === feedbackId) : eligible.at(-1);
}

export async function fixtureRevisionJobId(input: {
	parentJobId: string;
	feedbackId: string;
	specDigest: string;
}): Promise<string> {
	const digest = await intakeSha256(input);
	return `fixture-revision-${digest.slice(0, 40)}`;
}

export function hasFixtureCreativeRevision(
	parent: DurableFixtureGenerationJob,
	submission: FixtureSubmission
): boolean {
	return (
		parent.prompt !== submission.prompt ||
		parent.resolution !== submission.output.resolution ||
		parent.aspectRatio !== submission.output.aspectRatio ||
		parent.durationSeconds !== submission.output.durationSeconds ||
		canonicalFinishingSnapshot(parent.finishing) !==
			canonicalFinishingSnapshot(submission.finishing)
	);
}

export function revisionLineage(
	parent: DurableFixtureGenerationJob,
	feedbackId: string
): IntakeLineage {
	return {
		version: (parent.lineage?.version ?? 1) + 1,
		reprocessOfJobId: parent.id,
		feedbackId
	};
}

export function revisionProvenance(
	parent: DurableFixtureGenerationJob,
	feedbackId: string
): IntakeProvenance | undefined {
	if (!parent.intake) return undefined;
	const provenance = {
		...parent.intake,
		idempotencyKey: `${parent.intake.idempotencyKey}:feedback:${feedbackId}`
	};
	delete provenance.batchId;
	return provenance;
}
