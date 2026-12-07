// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { importContext, importFailure, importInput } from '../_import-context';

export const GET: RequestHandler = async (event) => {
	try {
		const context = importContext(event);
		if (context instanceof Response) return context;
		return json({ ok: true, assets: await context.service.listAssets() });
	} catch (error) {
		return importFailure(error);
	}
};
export const POST: RequestHandler = async (event) => {
	try {
		const context = importContext(event);
		if (context instanceof Response) return context;
		const { source } = await importInput(event);
		return json({ ok: true, asset: await context.service.importAsset(source) }, { status: 201 });
	} catch (error) {
		return importFailure(error);
	}
};
