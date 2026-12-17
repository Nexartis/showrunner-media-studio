// SPDX-License-Identifier: MIT
import { json, type RequestHandler } from '@sveltejs/kit';

import {
	MAX_LOCAL_JSON_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: { aggregateId?: unknown };
	try {
		body = (await readBoundedJson(event.request, MAX_LOCAL_JSON_BYTES)) as {
			aggregateId?: unknown;
		};
	} catch (error) {
		if (error instanceof RequestBodyError)
			return localApiError(error.errorClass, error.status, error.message);
		return localApiError('local_outbox_claim_invalid', 400, 'Outbox claim must be JSON');
	}
	const aggregateId = typeof body.aggregateId === 'string' ? body.aggregateId.trim() : '';
	if (!aggregateId) {
		return localApiError(
			'local_outbox_claim_invalid',
			400,
			'Outbox claim requires an aggregate identifier'
		);
	}
	return json({ ok: true, entry: context.store.claimNextOutbox(aggregateId) ?? null });
};
