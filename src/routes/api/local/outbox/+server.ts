import { json, type RequestHandler } from '@sveltejs/kit';

import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';

function text(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const requested = Number(event.url.searchParams.get('limit') ?? 100);
	const limit = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), 250) : 100;
	const aggregateId = event.url.searchParams.get('aggregateId')?.trim();
	return json({
		ok: true,
		entries: context.store.listOutbox({ limit, ...(aggregateId ? { aggregateId } : {}) })
	});
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return localApiError('local_outbox_request_invalid', 400, 'Outbox request must be JSON');
	}
	const kind = text(body.kind);
	const aggregateType = text(body.aggregateType);
	const aggregateId = text(body.aggregateId);
	const idempotencyKey = text(body.idempotencyKey);
	if (
		!kind ||
		!aggregateType ||
		!aggregateId ||
		!idempotencyKey ||
		!Object.hasOwn(body, 'payload')
	) {
		return localApiError('local_outbox_request_invalid', 400, 'Outbox envelope is incomplete');
	}
	try {
		const entry = context.store.enqueueOutbox({
			kind,
			aggregateType,
			aggregateId,
			idempotencyKey,
			payload: body.payload
		});
		return json({ ok: true, entry }, { status: 201 });
	} catch (error) {
		return localApiError(
			'local_outbox_operation_refused',
			409,
			error instanceof Error ? error.message : 'Outbox operation was refused'
		);
	}
};
