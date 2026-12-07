// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { createDjMixStoryPlacementService } from '$lib/server/dj-mix-story';
import { DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { comfyContext } from '../../comfy/_context';
import { importContext, importFailure } from '../../_import-context';
export const POST: RequestHandler = async (event) => {
	try {
		const comfy = comfyContext(event);
		if (comfy instanceof Response) return comfy;
		const context = importContext(event);
		if (context instanceof Response) return context;
		const body = await event.request.text();
		if (body.length > 8192)
			throw new DjMixDraftError(
				'story_request_too_large',
				'Placement request exceeds the size limit.',
				413
			);
		const saved = await createDjMixStoryPlacementService({
			store: context.store,
			tenantRef: context.tenantRef,
			sourceRoots: context.media.roots,
			imports: context.service,
			listJobs: comfy.list
		}).place(JSON.parse(body));
		return json({ ok: true, ...saved }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		return importFailure(error);
	}
};
