// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import * as env from '$app/env/private';
import { json, type RequestEvent, type RequestHandler } from '@sveltejs/kit';

import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';
import { compileDjMixDeliverables } from '$lib/dj-mix/deliverables';
import { DjMixSplitSheetError } from '$lib/dj-mix/split-sheet';
import { DjSetsSplitExportError } from '$lib/dj-mix/split-sheet-export';
import { createDjMixDraftService, DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	MAX_LOCAL_JSON_BYTES,
	readBoundedJson,
	RequestBodyError
} from '$lib/server/local-request-guard';
import { deliverySplitSignature } from '$lib/server/showrunner-delivery/did-gate';
import { VideoDidBindingError } from '$lib/did/video-did-binding';

function runtimeEnv(event: RequestEvent): Record<string, unknown> {
	const nodeEnv = typeof process !== 'undefined' ? process.env : {};
	return { ...env, ...nodeEnv, ...event.platform?.env };
}

/**
 * Split-sheet export for DJ Sets finalize. Produces the human JSON, the
 * RFC-4180 CSV and the Registry integer-share file from ONE computed sheet.
 * Export never needs a network credential, so it works before Showrunner is
 * provisioned; an unresolved sheet exports an explicit unresolved document.
 */
export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	let body: unknown;
	try {
		body = await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES);
	} catch (error) {
		if (error instanceof RequestBodyError)
			return localApiError(error.errorClass, error.status, error.message);
		return localApiError(
			'dj_sets_split_request_invalid',
			400,
			'The split-sheet request is not valid JSON.'
		);
	}
	const input = body as {
		projectId?: unknown;
		expectedRevision?: unknown;
		showrunnerFeePercent?: unknown;
	};
	if (typeof input?.projectId !== 'string' || input.projectId.trim().length === 0)
		return localApiError('dj_sets_split_request_invalid', 400, 'projectId is required');
	if (
		input.expectedRevision !== undefined &&
		(!Number.isSafeInteger(input.expectedRevision) || (input.expectedRevision as number) < 1)
	)
		return localApiError(
			'dj_sets_split_request_invalid',
			400,
			'expectedRevision must be a positive integer when supplied'
		);
	if (
		input.showrunnerFeePercent !== undefined &&
		(typeof input.showrunnerFeePercent !== 'number' ||
			!Number.isFinite(input.showrunnerFeePercent) ||
			input.showrunnerFeePercent < 0 ||
			input.showrunnerFeePercent > 100)
	)
		return localApiError(
			'dj_sets_split_request_invalid',
			400,
			'showrunnerFeePercent must be a number between 0 and 100'
		);

	try {
		const { roots } = resolveMediaRoots(runtimeEnv(event));
		const service = createDjMixDraftService(context.store, context.tenantRef, roots);
		const { draft, record } = service.get(input.projectId);
		if (input.expectedRevision !== undefined && record.revision !== input.expectedRevision)
			return localApiError(
				'expected_project_revision_mismatch',
				409,
				'The draft changed. Reload and review the saved revision before exporting.'
			);
		const bundle = compileDjMixDeliverables(
			draft,
			input.showrunnerFeePercent === undefined
				? {}
				: { showrunnerFeePercent: input.showrunnerFeePercent as number }
		);
		return json({
			ok: true,
			projectId: record.projectId,
			revision: record.revision,
			sha256: record.sha256,
			splitSheet: bundle.splitSheet,
			csv: bundle.splitSheetCsv,
			registryShares: bundle.registryShares,
			didBinding: {
				contract: 'ocme-video-did-binding/v1',
				splitSheetSignature: deliverySplitSignature(bundle.splitSheet),
				state: bundle.splitSheet.status
			}
		});
	} catch (error) {
		if (error instanceof DjMixDraftError)
			return localApiError(error.code, error.status, error.message);
		if (error instanceof DjMixSplitSheetError) return localApiError(error.code, 400, error.message);
		if (error instanceof DjSetsSplitExportError)
			return localApiError(error.code, 409, error.message);
		if (error instanceof VideoDidBindingError) {
			const code = error.refusals[0]?.code ?? 'did_doc_invalid';
			return localApiError(code, 409, error.message);
		}
		return localApiError(
			'dj_sets_split_export_failed',
			400,
			error instanceof Error ? error.message : 'Split-sheet export failed'
		);
	}
};
