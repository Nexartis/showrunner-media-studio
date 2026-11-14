// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { readRebrandJob } from '$lib/server/branding-service';
import { requireLocalControlPlane } from '../../../local/_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;
	try {
		return json({ ok: true, job: readRebrandJob(event.params.id ?? '') });
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		const status = message === 'branding_job_not_found' ? 404 : 422;
		return json({ ok: false, error: message }, { status });
	}
};
