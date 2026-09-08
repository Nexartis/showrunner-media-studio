import type { RequestHandler } from './$types';

import { authorizeResolvedPlatformAction, platformGuardResponse } from '$lib/auth/platform-guards';
import {
	admitIntakeBatch,
	fixtureSourceSubmissionDigest,
	intakeSha256,
	parseIntakeLineage,
	parseIntakeProvenance
} from '$lib/intake/batch';
import { apiError, apiOk } from '$lib/server/api-response';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';
import { createFixtureJob, parseFixtureSubmission } from '../../../generations/fixture-store';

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
		const body = await event.request.json();
		if (!isRecord(body) || typeof body.sourcePath !== 'string') {
			throw new Error('source_media_request_invalid');
		}
		const parsedSubmission = parseFixtureSubmission(body.submission);
		const submission = {
			...parsedSubmission,
			finishing: {
				...parsedSubmission.finishing,
				output: {
					...parsedSubmission.finishing.output!,
					preset: 'landscape' as const,
					normalizeAudio: true
				}
			}
		};
		const initialProvenance = parseIntakeProvenance(body.provenance);
		const lineage = body.lineage === undefined ? undefined : parseIntakeLineage(body.lineage);
		const sourceMedia = await context.store.custodyLocalSourceMedia({
			sourcePath: body.sourcePath
		});
		const provenance = parseIntakeProvenance({
			...initialProvenance,
			sourceSha256: sourceMedia.sourceSha256,
			sourceByteLength: sourceMedia.sourceByteLength,
			sourceMediaType: sourceMedia.sourceMediaType,
			sourceFileName: sourceMedia.sourceFileName
		});
		const specDigest = await fixtureSourceSubmissionDigest(submission, sourceMedia);
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.ingest-source',
			riskClasses: ['sensitive', 'egress'],
			resource: { kind: 'generation-spec-sha256', digest: specDigest }
		});
		const batchDigest = await intakeSha256({
			schema: 'aimvs-media-source-admission/v1',
			provenance,
			lineage,
			specDigest
		});
		const admitted = await admitIntakeBatch({
			batchId: `source-${batchDigest.slice(0, 40)}`,
			items: [{ provenance, ...(lineage ? { lineage } : {}), specDigest }],
			lookup: (jobId) => context.store.getFixtureGenerationJob(jobId),
			create: ({ jobId, provenance: admittedProvenance, lineage: admittedLineage }) =>
				createFixtureJob(context.store, submission, {
					id: jobId,
					specDigest,
					actorId: actor.id,
					authorityDecisionId: decision.decisionId,
					intake: admittedProvenance,
					lineage: admittedLineage,
					sourceMedia
				})
		});
		return apiOk({ ...admitted, realSpendLocked: true, autoRetry: false }, id, {
			status: admitted.receipt.createdCount > 0 ? 201 : 200
		});
	} catch (error) {
		if (error instanceof SyntaxError) {
			return apiError('source_media_request_invalid', 'Source intake JSON is malformed.', id, 400);
		}
		if (error instanceof Error && error.message === 'intake_idempotency_conflict') {
			return apiError(
				'intake_idempotency_conflict',
				'An intake key already identifies different source bytes or immutable work.',
				id,
				409
			);
		}
		if (
			error instanceof Error &&
			(error.message.startsWith('source_media_') ||
				error.message.startsWith('intake_') ||
				error.message === 'fixture_request_invalid')
		) {
			return apiError(error.message, 'Source intake was refused before job creation.', id, 400);
		}
		return platformGuardResponse(error);
	}
};
