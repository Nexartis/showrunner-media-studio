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
		const code = error instanceof Error ? error.message : 'branding_job_unreadable';
		if (code === 'branding_job_not_found') {
			return json(
				{
					ok: false,
					error: code,
					error_class: code,
					message: 'The re-brand job was not found.'
				},
				{ status: 404 }
			);
		}
		if (code === 'branding_job_id_invalid') {
			return json(
				{
					ok: false,
					error: code,
					error_class: code,
					message: 'The re-brand job identifier is invalid.'
				},
				{ status: 400 }
			);
		}
		return json(
			{
				ok: false,
				error: 'branding_job_unreadable',
				error_class: 'branding_job_unreadable',
				message: 'The re-brand job record could not be read.'
			},
			{ status: 422 }
		);
	}
};
