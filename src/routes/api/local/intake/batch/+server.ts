// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import { authorizeResolvedPlatformAction, platformGuardResponse } from '$lib/auth/platform-guards';
import {
	admitIntakeBatch,
	intakeSha256,
	parseIntakeLineage,
	parseIntakeProvenance
} from '$lib/intake/batch';
import type { IntakeBatchItem } from '$lib/intake/contracts';
import { apiError, apiOk } from '$lib/server/api-response';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';
import {
	createFixtureJob,
	fixtureSubmissionDigest,
	parseFixtureSubmission
} from '../../../generations/fixture-store';

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function requestId(): string {
	return crypto.randomUUID();
}

async function parseBatch(value: unknown): Promise<{
	batchId: string;
	items: Array<IntakeBatchItem & { specDigest: string }>;
	batchDigest: string;
}> {
	if (
		!isRecord(value) ||
		!Array.isArray(value.items) ||
		value.items.length < 1 ||
		value.items.length > 100
	) {
		throw new Error('intake_batch_request_invalid');
	}
	const items = await Promise.all(
		value.items.map(async (item): Promise<IntakeBatchItem & { specDigest: string }> => {
			if (!isRecord(item)) throw new Error('intake_batch_request_invalid');
			const submission = parseFixtureSubmission(item.submission);
			const provenance = parseIntakeProvenance(item.provenance);
			const lineage = item.lineage === undefined ? undefined : parseIntakeLineage(item.lineage);
			return {
				submission,
				provenance,
				...(lineage ? { lineage } : {}),
				specDigest: await fixtureSubmissionDigest(submission)
			};
		})
	);
	const derivedDigest = await intakeSha256(
		items.map((item) => ({
			provenance: item.provenance,
			lineage: item.lineage,
			specDigest: item.specDigest
		}))
	);
	const batchId =
		value.batchId === undefined ? `intake-${derivedDigest.slice(0, 40)}` : value.batchId;
	if (typeof batchId !== 'string') throw new Error('intake_batch_id_invalid');
	const batchDigest = await intakeSha256({ batchId, derivedDigest });
	return { batchId, items, batchDigest };
}

export const POST: RequestHandler = async (event) => {
	const id = requestId();
	try {
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const batch = await parseBatch(await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES));
		const { actor, decision } = await authorizeResolvedPlatformAction({
			actor: event.locals.user,
			resolver: event.locals.platformServices?.authority,
			action: 'media-studio.generate',
			riskClasses: ['openWorld', 'egress'],
			resource: { kind: 'generation-spec-sha256', digest: batch.batchDigest }
		});
		const admitted = await admitIntakeBatch({
			batchId: batch.batchId,
			items: batch.items,
			lookup: (jobId) => context.store.getFixtureGenerationJob(jobId),
			create: ({ jobId, provenance, lineage, index }) => {
				const item = batch.items[index];
				if (!item) throw new Error('intake_batch_index_invalid');
				return createFixtureJob(context.store, item.submission, {
					id: jobId,
					specDigest: item.specDigest,
					actorId: actor.id,
					authorityDecisionId: decision.decisionId,
					intake: provenance,
					lineage
				});
			}
		});
		return apiOk(
			{
				...admitted,
				realSpendLocked: true,
				autoRetry: false
			},
			id,
			{ status: admitted.receipt.createdCount > 0 ? 201 : 200 }
		);
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return apiError(error.errorClass, error.message, id, error.status);
		}
		if (error instanceof SyntaxError) {
			return apiError('intake_batch_request_invalid', 'Batch intake JSON is malformed.', id, 400);
		}
		if (error instanceof Error && error.message === 'intake_idempotency_conflict') {
			return apiError(
				'intake_idempotency_conflict',
				'An intake key already identifies different immutable work.',
				id,
				409
			);
		}
		if (
			error instanceof Error &&
			(error.message.startsWith('intake_') || error.message === 'fixture_request_invalid')
		) {
			return apiError(
				'intake_batch_request_invalid',
				'Batch intake requires 1–100 complete fixture requests with valid provenance.',
				id,
				400
			);
		}
		return platformGuardResponse(error);
	}
};
