// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let aggregateId: string | undefined;
	try {
		const body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as {
			aggregateId?: unknown;
		};
		if (typeof body.aggregateId === 'string' && body.aggregateId.trim()) {
			aggregateId = body.aggregateId.trim();
		}
	} catch (error) {
		if (error instanceof RequestBodyError)
			return localApiError(error.errorClass, error.status, error.message);
		// An empty body means recover the entire local control plane.
	}
	const recoveredJobIds = context.store.recoverInterruptedPaidSubmissions();
	const outbox = context.store.recoverInterruptedOutbox(aggregateId);
	return json({
		ok: true,
		recoveredJobIds,
		recoveredOutboxEntryIds: outbox.recoveredEntryIds,
		summary: outbox.summary,
		policy: 'never_reissue_unconfirmed_paid_submission'
	});
};
