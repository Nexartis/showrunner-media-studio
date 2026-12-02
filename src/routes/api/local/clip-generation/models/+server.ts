// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { getClipGenerationCatalogSummary } from '$lib/server/clip-generation';
import { isResponse, requireLocalControlPlane } from '../../_control-plane';

export const GET: RequestHandler = (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	return json(
		{ ok: true, ...getClipGenerationCatalogSummary() },
		{ headers: { 'Cache-Control': 'no-store' } }
	);
};
