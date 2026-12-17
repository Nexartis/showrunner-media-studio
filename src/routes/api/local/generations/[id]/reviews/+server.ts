// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import { authorizeResolvedPlatformAction, platformGuardResponse } from '$lib/auth/platform-guards';
import { parseFixtureReviewRequest } from '$lib/intake/review';
import { apiError, apiOk } from '$lib/server/api-response';
import { ControlPlaneConflictError } from '$lib/server/local-sqlite/errors';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, requireLocalControlPlane } from '../../../_control-plane';

function requestId(): string {
	return crypto.randomUUID();
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const job = context.store.getFixtureGenerationJob(event.params.id);
	// Legacy fixture jobs may predate a project row; when the project exists it
	// must belong to this local tenant, or the job is not addressable.
	const project = job ? context.store.getProject(job.projectId) : undefined;
	if (!job || (project && project.tenantRef !== context.tenantRef)) {
		return apiError(
			'generation_not_found',
			'No fixture generation has that identifier.',
			requestId(),
			404
		);
	}
	return apiOk({ events: context.store.listFixtureReviewEvents(event.params.id) }, requestId());
};

export const POST: RequestHandler = async (event) => {
	const id = requestId();
	try {
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const job = context.store.getFixtureGenerationJob(event.params.id);
		const project = job ? context.store.getProject(job.projectId) : undefined;
		if (!job || (project && project.tenantRef !== context.tenantRef)) {
			return apiError('generation_not_found', 'No fixture generation has that identifier.', id, 404);
		}
		const evidence = context.store.getFixtureReviewEvidence(event.params.id);
		if (!evidence) {
			return apiError(
				'fixture_review_unavailable',
				'Feedback requires a measured delivery candidate.',
				id,
				409
			);
		}
		const review = parseFixtureReviewRequest(
			await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)
		);
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.review',
			riskClasses: ['additive'],
			resource: { kind: 'media-output-sha256', digest: evidence.deliveryArtifact.sha256 }
		});
		const duplicate = context.store
			.listFixtureReviewEvents(event.params.id)
			.some((candidate) => candidate.idempotencyKey === review.idempotencyKey);
		const created = context.store.appendFixtureReviewEvent({
			...review,
			jobId: event.params.id,
			actorId: actor.id,
			authorityDecisionId: decision.decisionId
		});
		return apiOk({ event: created, duplicate }, id, { status: duplicate ? 200 : 201 });
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return apiError(error.errorClass, error.message, id, error.status);
		}
		if (error instanceof SyntaxError) {
			return apiError('fixture_review_request_invalid', 'Review JSON is malformed.', id, 400);
		}
		if (error instanceof ControlPlaneConflictError) {
			return apiError('fixture_review_conflict', error.message, id, 409);
		}
		if (error instanceof Error && error.message.startsWith('fixture_review_')) {
			return apiError('fixture_review_request_invalid', error.message, id, 400);
		}
		return platformGuardResponse(error);
	}
};
