// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { importContext, importFailure } from '../_import-context';
import { localApiError } from '../../_control-plane';
import { createDjMixContinuityService } from '$lib/server/dj-mix-continuity';
export const POST: RequestHandler = async (event) => {
	try {
		const origin = event.request.headers.get('origin');
		if (
			event.request.headers.get('sec-fetch-site') === 'cross-site' ||
			(origin && origin !== event.url.origin)
		)
			return localApiError(
				'continuity_same_origin_required',
				403,
				'Use the local editor to extract continuity frames.'
			);
		const context = importContext(event);
		if (context instanceof Response) return context;
		const service = createDjMixContinuityService({
			verifyAsset: context.service.verifyAsset,
			importAsset: context.service.importAsset,
			recordFrameExtractionProvenance: context.service.recordFrameExtractionProvenance,
			sourceRoots: context.media.roots,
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
		return json(await service.extract(await event.request.json()), {
			headers: { 'cache-control': 'no-store' }
		});
	} catch (error) {
		return importFailure(error);
	}
};
