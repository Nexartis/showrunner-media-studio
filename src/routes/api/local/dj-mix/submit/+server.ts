// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';
import { isAbsolute, relative } from 'node:path';

import { isResponse, requireLocalControlPlane } from '../../_control-plane';
import { refusalBody } from '$lib/server/api-response';
import { compileDjMixDeliverables } from '$lib/dj-mix/deliverables';
import { DjMixSplitSheetError } from '$lib/dj-mix/split-sheet';
import { DjSetsSplitExportError } from '$lib/dj-mix/split-sheet-export';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { matchesDjMixMaster } from '$lib/server/showrunner-delivery/master-receipt';
import {
	MAX_LOCAL_JSON_BYTES,
	readBoundedJson,
	RequestBodyError
} from '$lib/server/local-request-guard';
import {
	DeliveryPortError,
	type DeliveryPortErrorCode
} from '$lib/server/showrunner-delivery/port';
import {
	DjSetsDeliveryError,
	missingDeliveryEnv,
	submitDjSetToBroadcaster
} from '$lib/server/showrunner-delivery/dj-sets-delivery';
import { VideoDidBindingError } from '$lib/did/video-did-binding';

function runtimeEnv(event: RequestEvent): Record<string, string | undefined> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return { ...env, ...nodeEnv, ...event.platform?.env } as unknown as Record<
		string,
		string | undefined
	>;
}

function refuse(
	code: string,
	status: number,
	message: string,
	extra: Record<string, unknown> = {}
) {
	return json({ ...refusalBody(code, message), ...extra }, { status });
}

function isWithin(root: string, candidate: string): boolean {
	const rel = relative(root, candidate);
	return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
}

function portStatus(code: DeliveryPortErrorCode): number {
	switch (code) {
		case 'showrunner_transfer_unconfigured':
		case 'showrunner_transfer_invalid_configuration':
		case 'showrunner_transfer_transport_unavailable':
			return 503;
		case 'showrunner_transfer_invalid_request':
			return 400;
		case 'showrunner_transfer_receipt_not_found':
			return 404;
		default:
			return 502;
	}
}

function failure(error: unknown): Response {
	if (error instanceof VideoDidBindingError) {
		const code = error.refusals[0]?.code ?? 'did_doc_invalid';
		return refuse(code, code === 'did_doc_missing' ? 404 : 409, error.message, {
			refusals: error.refusals
		});
	}
	if (error instanceof DjSetsDeliveryError)
		return refuse(error.code, error.status, error.message, {
			...(error.remoteCode === undefined ? {} : { remoteCode: error.remoteCode })
		});
	if (error instanceof DjSetsSplitExportError) return refuse(error.code, 409, error.message);
	if (error instanceof DjMixDraftError) return refuse(error.code, error.status, error.message);
	if (error instanceof DjMixSplitSheetError) return refuse(error.code, 400, error.message);
	if (error instanceof DeliveryPortError)
		return refuse(error.code, portStatus(error.code), error.message, {
			...(error.details.missingEnv === undefined ? {} : { missingEnv: error.details.missingEnv }),
			...(error.details.remoteCode === undefined ? {} : { remoteCode: error.details.remoteCode })
		});
	return refuse(
		'dj_sets_submit_failed',
		400,
		error instanceof Error ? error.message : 'DJ Sets submission failed'
	);
}

/**
 * Submit an already-delivered DJ Set to the broadcaster.
 *
 * The delivery lane (POST /api/local/dj-mix/deliver) uploads the artifact and
 * queues the encode; this door publishes the READY show wheel to the target
 * channel. It recomputes the same idempotency key from the artifact digest, so
 * it can only ever submit the bytes that were delivered, and re-verifies the
 * DID binding + balanced split sheet before the network call. Missing
 * `SHOWRUNNER_SERVICE_TOKEN` / `SHOWRUNNER_BASE_URL` refuses loudly.
 */
export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: unknown;
	try {
		body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
	} catch (error) {
		if (error instanceof RequestBodyError)
			return refuse(error.errorClass, error.status, error.message);
		return refuse('dj_sets_submit_request_invalid', 400, 'The submit request is not valid JSON.');
	}
	const input = body as {
		projectId?: unknown;
		expectedRevision?: unknown;
		expectedSha256?: unknown;
		artifactPath?: unknown;
		artifactSha256?: unknown;
		playlistId?: unknown;
		channelId?: unknown;
		showrunnerFeePercent?: unknown;
	};
	if (typeof input?.projectId !== 'string' || input.projectId.trim().length === 0)
		return refuse('dj_sets_submit_request_invalid', 400, 'projectId is required');
	if (
		!Number.isSafeInteger(input.expectedRevision) ||
		(input.expectedRevision as number) < 1 ||
		typeof input.expectedSha256 !== 'string' ||
		!/^[a-f0-9]{64}$/u.test(input.expectedSha256)
	)
		return refuse(
			'dj_sets_delivery_revision_required',
			400,
			'Save the draft and provide its exact revision and sha256 before submitting.'
		);
	if (typeof input.artifactPath !== 'string' || input.artifactPath.trim().length === 0)
		return refuse(
			'dj_sets_submit_request_invalid',
			400,
			'artifactPath is required (the delivered output path).'
		);
	if (
		input.artifactSha256 !== undefined &&
		(typeof input.artifactSha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(input.artifactSha256))
	)
		return refuse(
			'dj_sets_submit_request_invalid',
			400,
			'artifactSha256 must be a 64-character hexadecimal digest when supplied.'
		);
	if (typeof input.playlistId !== 'string' || input.playlistId.trim().length === 0)
		return refuse(
			'dj_sets_submit_request_invalid',
			400,
			'playlistId is required (the Showrunner show that carries the encoded wheel).'
		);
	if (
		input.channelId !== undefined &&
		(typeof input.channelId !== 'string' || input.channelId.trim().length === 0)
	)
		return refuse('dj_sets_submit_request_invalid', 400, 'channelId must be a non-empty string');

	if (
		input.showrunnerFeePercent !== undefined &&
		(typeof input.showrunnerFeePercent !== 'number' ||
			!Number.isFinite(input.showrunnerFeePercent) ||
			input.showrunnerFeePercent < 0 ||
			input.showrunnerFeePercent > 100)
	)
		return refuse(
			'dj_sets_submit_request_invalid',
			400,
			'showrunnerFeePercent must be a number between 0 and 100.'
		);

	try {
		const runtime = runtimeEnv(event);
		const { artifactRoot, roots } = resolveMediaRoots(runtime);
		if (!isWithin(artifactRoot, input.artifactPath))
			return refuse(
				'dj_sets_delivery_path_refused',
				400,
				'The artifact path must live inside the configured artifact root.'
			);
		const service = createDjMixDraftService(context.store, context.tenantRef, roots);
		const { draft, record } = service.get(input.projectId);
		if (record.revision !== input.expectedRevision || record.sha256 !== input.expectedSha256)
			return refuse(
				'expected_project_revision_mismatch',
				409,
				'The draft changed. Reload and review the saved revision before submitting.'
			);
		const bundle = compileDjMixDeliverables(
			draft,
			input.showrunnerFeePercent === undefined
				? {}
				: { showrunnerFeePercent: input.showrunnerFeePercent as number }
		);
		if (!matchesDjMixMaster({
			artifactRoot,
			artifactPath: input.artifactPath,
			artifactSha256: input.artifactSha256,
			record,
			durationSeconds: bundle.durationSeconds,
			fps: draft.output.fps
		})) return refuse(
			'dj_sets_full_render_required',
			409,
			'Select a verified full export of the current revision. Proofs and previews cannot be delivered.'
		);
		const result = await submitDjSetToBroadcaster({
			env: runtime,
			artifactPath: input.artifactPath,
			...(input.artifactSha256 === undefined
				? {}
				: { artifactSha256: input.artifactSha256 as string }),
			projectId: record.projectId,
			revision: record.revision,
			playlistId: input.playlistId,
			...(input.channelId === undefined ? {} : { channelId: input.channelId }),
			splitSheet: bundle.splitSheet,
			artifactRoot
		});
		return json({
			ok: true,
			projectId: record.projectId,
			revision: record.revision,
			idempotencyKey: result.idempotencyKey,
			receipt: result.receipt,
			didBinding: result.didBinding,
			missingEnv: missingDeliveryEnv(runtime)
		});
	} catch (error) {
		return failure(error);
	}
};
