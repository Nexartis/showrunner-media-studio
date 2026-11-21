// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { importContext, importFailure } from '../_import-context';

export const GET: RequestHandler = async (event) => {
	try {
		const context = importContext(event);
		if (context instanceof Response) return context;
		const params = event.url.searchParams;
		if (params.getAll('id').length !== 1 || [...params.keys()].some((key) => key !== 'id'))
			return json(
				{
					ok: false,
					error_class: 'dj_mix_provenance_request_invalid',
					message: 'One provenance identity is required.'
				},
				{ status: 400 }
			);
		return json({ ok: true, ...(await context.service.getProvenance(params.get('id') ?? '')) });
	} catch (error) {
		return importFailure(error);
	}
};
