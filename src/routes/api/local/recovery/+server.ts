import { json, type RequestHandler } from '@sveltejs/kit';

import { isResponse, requireLocalControlPlane } from '../_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let aggregateId: string | undefined;
	try {
		const body = (await event.request.json()) as { aggregateId?: unknown };
		if (typeof body.aggregateId === 'string' && body.aggregateId.trim()) {
			aggregateId = body.aggregateId.trim();
		}
	} catch {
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
