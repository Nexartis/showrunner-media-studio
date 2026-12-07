// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { comfyContext } from './_context';
import { importFailure } from '../_import-context';
import { DjMixImportError } from '$lib/server/dj-mix-import';
export const GET: RequestHandler = async (event) => {
	try {
		const service = comfyContext(event);
		if (service instanceof Response) return service;
		return json(await service.capabilities(), { headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		return importFailure(error);
	}
};
export const POST: RequestHandler = async (event) => {
	try {
		const service = comfyContext(event);
		if (service instanceof Response) return service;
		const text = await event.request.text();
		if (text.length > 64000)
			throw new DjMixImportError(
				'comfy_request_too_large',
				'Workflow request exceeds the size limit.',
				413
			);
		const body = JSON.parse(text);
		if (body.action === 'compile') return json({ ok: true, compiled: await service.compile(body) });
		if (body.action === 'submit')
			return json({ ok: true, job: await service.submit(body) }, { status: 202 });
		throw new DjMixImportError('comfy_action_invalid', 'Choose compile or submit.');
	} catch (error) {
		return importFailure(error);
	}
};
