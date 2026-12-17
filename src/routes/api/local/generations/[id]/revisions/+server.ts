// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import { authorizeResolvedPlatformAction, platformGuardResponse } from '$lib/auth/platform-guards';
import {
	fixtureRevisionJobId,
	hasFixtureCreativeRevision,
	revisionLineage,
	revisionProvenance,
	selectRevisionFeedback
} from '$lib/intake/review';
import { fixtureSourceSubmissionDigest, sourceCustodyEvidence } from '$lib/intake/batch';
import { apiError, apiOk } from '$lib/server/api-response';
import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, requireLocalControlPlane } from '../../../_control-plane';
import {
	createFixtureJob,
	fixtureSubmissionDigest,
	parseFixtureSubmission
} from '../../../../generations/fixture-store';

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requestId(): string {
	return crypto.randomUUID();
}

export const POST: RequestHandler = async (event) => {
	const id = requestId();
	try {
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const parent = context.store.getFixtureGenerationJob(event.params.id);
		if (!parent) {
			return apiError(
				'generation_not_found',
				'No fixture generation has that identifier.',
				id,
				404
			);
		}
		const body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
		if (!isRecord(body)) throw new Error('fixture_revision_request_invalid');
		const submission = parseFixtureSubmission(body.submission);
		if (
			submission.projectId !== parent.projectId ||
			submission.briefRevision !== parent.briefRevision + 1
		) {
			return apiError(
				'fixture_revision_sequence_invalid',
				'A revision must keep the project and advance the brief revision exactly once.',
				id,
				409
			);
		}
		const feedbackId = typeof body.feedbackId === 'string' ? body.feedbackId : undefined;
		const feedback = selectRevisionFeedback(
			context.store.listFixtureReviewEvents(parent.id),
			feedbackId
		);
		if (!feedback) {
			return apiError(
				'fixture_revision_feedback_required',
				'Record Needs work feedback for this candidate before creating a revision.',
				id,
				409
			);
		}
		if (!hasFixtureCreativeRevision(parent, submission)) {
			return apiError(
				'fixture_revision_unchanged',
				'Change the creative prompt or finishing profile before reprocessing.',
				id,
				409
			);
		}
		const parentSourceEvidence = parent.intake ? sourceCustodyEvidence(parent.intake) : undefined;
		if (parentSourceEvidence && !parent.rawArtifact) {
			throw new ControlPlaneConflictError(
				'Source revision parent is missing immutable raw custody'
			);
		}
		const specDigest = parentSourceEvidence
			? await fixtureSourceSubmissionDigest(submission, parentSourceEvidence)
			: await fixtureSubmissionDigest(submission);
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.generate',
			riskClasses: ['openWorld', 'egress'],
			resource: { kind: 'generation-spec-sha256', digest: specDigest }
		});
		const jobId = await fixtureRevisionJobId({
			parentJobId: parent.id,
			feedbackId: feedback.id,
			specDigest
		});
		const existing = context.store.getFixtureGenerationJob(jobId);
		if (existing) {
			if (
				existing.specDigest !== specDigest ||
				existing.lineage?.reprocessOfJobId !== parent.id ||
				existing.lineage?.feedbackId !== feedback.id
			) {
				throw new ControlPlaneConflictError(
					'Deterministic revision identifier is already bound to different work'
				);
			}
			return apiOk({ job: existing, feedback, duplicate: true, autoRetry: false }, id);
		}
		const provenance = revisionProvenance(parent, feedback.id);
		const job = createFixtureJob(context.store, submission, {
			id: jobId,
			specDigest,
			actorId: actor.id,
			authorityDecisionId: decision.decisionId,
			...(provenance ? { intake: provenance } : {}),
			lineage: revisionLineage(parent, feedback.id),
			...(parentSourceEvidence && parent.rawArtifact
				? {
						sourceMedia: {
							...parentSourceEvidence,
							privateLocator: parent.rawArtifact.privateLocator,
							probe: parent.rawArtifact.probe
						}
					}
				: {})
		});
		return apiOk({ job, feedback, duplicate: false, autoRetry: false }, id, { status: 201 });
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return apiError(error.errorClass, error.message, id, error.status);
		}
		if (error instanceof SyntaxError) {
			return apiError('fixture_revision_request_invalid', 'Revision JSON is malformed.', id, 400);
		}
		if (error instanceof ControlPlaneConflictError) {
			return apiError('fixture_revision_conflict', error.message, id, 409);
		}
		if (
			error instanceof Error &&
			(error.message === 'fixture_request_invalid' || error.message.startsWith('fixture_revision_'))
		) {
			return apiError('fixture_revision_request_invalid', error.message, id, 400);
		}
		return platformGuardResponse(error);
	}
};
