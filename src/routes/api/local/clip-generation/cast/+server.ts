// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { createClipGenerationStores } from '$lib/server/clip-generation';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const { cast } = createClipGenerationStores();
	return json({ ok: true, members: cast.list() }, { headers: { 'Cache-Control': 'no-store' } });
};

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	let body: { name?: string; refs?: string[]; notes?: string };
	try {
		body = (await event.request.json()) as { name?: string; refs?: string[]; notes?: string };
	} catch {
		return localApiError('invalid_json', 400, 'Request body must be valid JSON.');
	}
	const name = typeof body.name === 'string' ? body.name.trim() : '';
	const refs = Array.isArray(body.refs)
		? body.refs.filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
		: [];
	if (!name) return localApiError('cast_name_required', 400, 'Cast member name is required.');
	if (refs.length === 0) {
		return localApiError('cast_refs_required', 400, 'At least one reference image is required.');
	}
	const { cast } = createClipGenerationStores();
	const member = cast.save({ name, refs, notes: typeof body.notes === 'string' ? body.notes : undefined });
	return json({ ok: true, member }, { status: 201, headers: { 'Cache-Control': 'no-store' } });
};

export const DELETE: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const id = event.url.searchParams.get('id')?.trim() ?? '';
	if (!id) return localApiError('cast_id_required', 400, 'Query parameter id is required.');
	const { cast } = createClipGenerationStores();
	const deleted = cast.delete(id);
	if (!deleted) return localApiError('cast_not_found', 404, `Cast member not found: ${id}`);
	return json({ ok: true, deleted: true, id }, { headers: { 'Cache-Control': 'no-store' } });
};
