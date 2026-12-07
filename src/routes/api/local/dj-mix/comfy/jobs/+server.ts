// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { comfyContext } from '../_context';
import { importFailure } from '../../_import-context';
import { DjMixImportError } from '$lib/server/dj-mix-import';
export const GET: RequestHandler = async (event) => {
	try {
		const service = comfyContext(event);
		if (service instanceof Response) return service;
		const projectId = event.url.searchParams.get('projectId') ?? '',
			jobId = event.url.searchParams.get('jobId');
		return json(
			jobId
				? { ok: true, job: await service.poll({ projectId, jobId }) }
				: { ok: true, jobs: await service.list({ projectId }) },
			{ headers: { 'Cache-Control': 'no-store' } }
		);
	} catch (error) {
		return importFailure(error);
	}
};
export const POST: RequestHandler = async (event) => {
	try {
		const service = comfyContext(event);
		if (service instanceof Response) return service;
		const body = await event.request.json();
		if (
			body.action !== 'cancel' ||
			typeof body.projectId !== 'string' ||
			typeof body.jobId !== 'string'
		)
			throw new DjMixImportError('comfy_job_action_invalid', 'Select a project job to cancel.');
		return json({
			ok: true,
			job: await service.cancel({ projectId: body.projectId, jobId: body.jobId })
		});
	} catch (error) {
		return importFailure(error);
	}
};
