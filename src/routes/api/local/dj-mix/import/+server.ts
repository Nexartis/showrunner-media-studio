// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { importContext, importFailure, importInput } from '../_import-context';

export const POST: RequestHandler = async (event) => {
	try {
		const context = importContext(event);
		if (context instanceof Response) return context;
		const { source, fields } = await importInput(event);
		const result = await context.service.importAudio({
			source,
			projectId: String(fields.projectId ?? ''),
			title: String(fields.title ?? ''),
			artist: String(fields.artist ?? ''),
			expectedRevision: fields.expectedRevision === undefined ? 0 : Number(fields.expectedRevision)
		});
		return json({ ok: true, ...result }, { status: result.replayed ? 200 : 201 });
	} catch (error) {
		return importFailure(error);
	}
};
