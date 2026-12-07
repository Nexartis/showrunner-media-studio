// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { createDjMixStoryService } from '$lib/server/dj-mix-story';
import { DjMixDraftError } from '$lib/server/dj-mix-drafts';
import { importContext, importFailure } from '../_import-context';
import { localApiError } from '../../_control-plane';
export const POST: RequestHandler = async (event) => {
	try {
		const origin = event.request.headers.get('origin');
		if (
			event.request.headers.get('sec-fetch-site') === 'cross-site' ||
			(origin && origin !== event.url.origin)
		)
			return localApiError(
				'story_same_origin_required',
				403,
				'Use the local editor to compile this script.'
			);
		const context = importContext(event);
		if (context instanceof Response) return context;
		const text = await event.request.text();
		if (text.length > 8192)
			throw new DjMixDraftError(
				'story_request_too_large',
				'Script request exceeds the size limit.',
				413
			);
		const compiled = createDjMixStoryService({
			store: context.store,
			tenantRef: context.tenantRef,
			sourceRoots: context.media.roots
		}).compile(JSON.parse(text));
		return json({ ok: true, compiled }, { headers: { 'Cache-Control': 'no-store' } });
	} catch (error) {
		return importFailure(error);
	}
};
