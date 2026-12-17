// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import { authorizeResolvedPlatformAction, platformGuardResponse } from '$lib/auth/platform-guards';
import {
	admitIntakeBatch,
	fixtureSourceSubmissionDigest,
	intakeSha256,
	parseIntakeLineage,
	parseIntakeProvenance
} from '$lib/intake/batch';
import * as env from '$app/env/private';
import { apiError, apiOk } from '$lib/server/api-response';
import { resolveIncomingRoot } from '$lib/server/branding-service';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	admitSourceMediaToIncoming,
	inspectLocalSourceMedia,
	SourceMediaError
} from '$lib/server/intake/source-media-node';
import {
	classifiedFilesystemRefusal,
	classifiedSourceMediaRefusal,
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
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
		const body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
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
		// Inspect the exact source bytes WITHOUT writing, then authorize the
		// submission bound to that evidence. Custody re-verifies the same
		// digest and size, so authority covers the bytes the job records — not
		// only the declared submission metadata.
		const inspection = inspectLocalSourceMedia(body.sourcePath, context.store.sourceRoots);
		const declaredDigest = await fixtureSourceSubmissionDigest(submission, inspection);
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.ingest-source',
			riskClasses: ['sensitive', 'egress'],
			resource: { kind: 'media-source-sha256', digest: declaredDigest }
		});
		const sourceMedia = await context.store.custodyLocalSourceMedia({
			sourcePath: body.sourcePath,
			expectedSha256: inspection.sourceSha256,
			expectedByteLength: inspection.sourceByteLength
		});
		const provenance = parseIntakeProvenance({
			...initialProvenance,
			sourceSha256: sourceMedia.sourceSha256,
			sourceByteLength: sourceMedia.sourceByteLength,
			sourceMediaType: sourceMedia.sourceMediaType,
			sourceFileName: sourceMedia.sourceFileName
		});
		const specDigest = await fixtureSourceSubmissionDigest(submission, sourceMedia);
		if (specDigest !== declaredDigest) {
			throw new SourceMediaError(
				'source_media_changed_after_authorization',
				409,
				'Custody produced bytes that do not match the digest authority evaluated'
			);
		}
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
		const incoming = admitSourceMediaToIncoming({
			sourceMedia,
			incomingRoot: resolveIncomingRoot(
				resolveMediaRoots({
					...env,
					MEDIA_STUDIO_ARTIFACT_ROOT: context.store.artifactRoot,
					MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify(context.store.sourceRoots),
					...(event.platform?.env ?? {})
				})
			)
		});
		return apiOk(
			{
				...admitted,
				realSpendLocked: true,
				autoRetry: false,
				incomingPath: incoming.incomingPath,
				brandingReady: incoming.brandingReady,
				...(incoming.brandingErrorClass
					? {
							brandingErrorClass: incoming.brandingErrorClass,
							brandingErrorMessage: incoming.brandingErrorMessage
						}
					: {})
			},
			id,
			{ status: admitted.receipt.createdCount > 0 ? 201 : 200 }
		);
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return apiError(error.errorClass, error.message, id, error.status);
		}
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
		const classified = classifiedSourceMediaRefusal(error);
		if (classified) {
			return apiError(classified.errorClass, classified.message, id, classified.status);
		}
		const fsError = classifiedFilesystemRefusal(error);
		if (fsError) {
			return apiError(
				fsError.errorClass,
				'The source media path could not be read.',
				id,
				fsError.status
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
