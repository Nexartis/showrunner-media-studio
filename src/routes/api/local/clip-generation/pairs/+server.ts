// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { createClipGenerationStores } from '$lib/server/clip-generation';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const { pairs } = createClipGenerationStores();
	return json({ ok: true, pairs: pairs.list() }, { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: { shot?: string; startRef?: string; endRef?: string; notes?: string };
	try {
		body = (await event.request.json()) as {
			shot?: string;
			startRef?: string;
			endRef?: string;
			notes?: string;
		};
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}
	const shot = typeof body.shot === 'string' ? body.shot.trim() : '';
	const startRef = typeof body.startRef === 'string' ? body.startRef.trim() : '';
	const endRef = typeof body.endRef === 'string' ? body.endRef.trim() : '';
	if (!shot || !startRef || !endRef) {
		return localApiError(
			'pair_fields_required',
			400,
			'shot, startRef, and endRef are required.'
		);
	}
	const { pairs } = createClipGenerationStores();
	const pair = pairs.save({
		shot,
		startRef,
		endRef,
		notes: typeof body.notes === 'string' ? body.notes : undefined
	});
	return json({ ok: true, pair }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
};

export const DELETE: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const id = event.url.searchParams.get('id')?.trim() ?? '';
	if (!id) return localApiError('pair_id_required', 400, 'Query parameter id is required.');
	const { pairs } = createClipGenerationStores();
	const deleted = pairs.delete(id);
	if (!deleted) return localApiError('pair_not_found', 404, `Continuity pair not found: ${id}`);
	return json({ ok: true, deleted: true, id }, { headers: { 'Cache-Control': 'no-store' } });
};
