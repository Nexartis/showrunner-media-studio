// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import { ControlPlaneNotFoundError } from '$lib/server/local-sqlite/errors';
import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

type OutboxAction = 'acknowledge' | 'submission_unknown' | 'fail';

export const PATCH: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: { action?: unknown; providerJobId?: unknown; reason?: unknown };
	try {
		body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as typeof body;
	} catch (error) {
		if (error instanceof RequestBodyError)
			return localApiError(error.errorClass, error.status, error.message);
		return localApiError('local_outbox_transition_invalid', 400, 'Outbox transition must be JSON');
	}
	const action = body.action as OutboxAction;
	const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
	const providerJobId =
		typeof body.providerJobId === 'string' ? body.providerJobId.trim() : undefined;
	if (!['acknowledge', 'submission_unknown', 'fail'].includes(action)) {
		return localApiError(
			'local_outbox_transition_invalid',
			400,
			'Choose a supported outbox transition'
		);
	}
	if ((action === 'submission_unknown' || action === 'fail') && !reason) {
		return localApiError(
			'local_outbox_transition_invalid',
			400,
			'Unknown and failed transitions require a reason'
		);
	}
	try {
		const entryId = event.params.id!;
		const entry =
			action === 'acknowledge'
				? context.store.acknowledgeOutbox(entryId, providerJobId)
				: action === 'submission_unknown'
					? context.store.markOutboxSubmissionUnknown(entryId, reason)
					: context.store.markOutboxFailed(entryId, reason);
		return json({ ok: true, entry });
	} catch (error) {
		if (error instanceof ControlPlaneNotFoundError) {
			return localApiError('local_outbox_not_found', 404, error.message);
		}
		return localApiError(
			'local_outbox_transition_refused',
			409,
			error instanceof Error ? error.message : 'Outbox transition was refused'
		);
	}
};
