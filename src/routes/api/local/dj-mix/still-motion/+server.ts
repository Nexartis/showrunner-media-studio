// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { importContext, importFailure } from '../_import-context';
import { localApiError } from '../../_control-plane';
import { createDjMixStillMotionService } from '$lib/server/dj-mix-still-motion';
export const POST: RequestHandler = async (event) => {
	try {
		const origin = event.request.headers.get('origin');
		if (
			event.request.headers.get('sec-fetch-site') === 'cross-site' ||
			(origin && origin !== event.url.origin)
		)
			return localApiError(
				'still_motion_same_origin_required',
				403,
				'Use the local editor to create still motion.'
			);
		const context = importContext(event);
		if (context instanceof Response) return context;
		const service = createDjMixStillMotionService({
			tenantRef: context.tenantRef,
			getProvenance: context.service.getProvenance,
			verifyAsset: context.service.verifyAsset,
			importAsset: context.service.importAsset,
			recordEditorialMotionProvenance: context.service.recordEditorialMotionProvenance,
			artifactRoot: context.media.artifactRoot,
			ffmpegPath:
				typeof context.runtime.MEDIA_STUDIO_FFMPEG_PATH === 'string'
					? context.runtime.MEDIA_STUDIO_FFMPEG_PATH
					: undefined,
			ffprobePath:
				typeof context.runtime.MEDIA_STUDIO_FFPROBE_PATH === 'string'
					? context.runtime.MEDIA_STUDIO_FFPROBE_PATH
					: undefined
		});
		return json(await service.create(await event.request.json()), {
			headers: { 'cache-control': 'no-store' }
		});
	} catch (error) {
		return importFailure(error);
	}
};
