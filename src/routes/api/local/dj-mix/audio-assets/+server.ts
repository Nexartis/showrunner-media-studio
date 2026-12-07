// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import { createDjMixAudioAssetService } from '$lib/server/dj-mix-audio-assets';
import { importContext, importFailure, importInput } from '../_import-context';
export const GET: RequestHandler = async (event) => {
	try {
		const context = importContext(event);
		if (context instanceof Response) return context;
		return json({ ok: true, assets: await service(context).listAssets() });
	} catch (error) {
		return importFailure(error);
	}
};
function service(context: Exclude<ReturnType<typeof importContext>, Response>) {
	return createDjMixAudioAssetService({
		tenantRef: context.tenantRef,
		artifactRoot: context.media.artifactRoot,
		sourceRoots: context.media.roots,
		ffmpegPath:
			typeof context.runtime.MEDIA_STUDIO_FFMPEG_PATH === 'string'
				? context.runtime.MEDIA_STUDIO_FFMPEG_PATH
				: undefined,
		ffprobePath:
			typeof context.runtime.MEDIA_STUDIO_FFPROBE_PATH === 'string'
				? context.runtime.MEDIA_STUDIO_FFPROBE_PATH
				: undefined
	});
}
export const POST: RequestHandler = async (event) => {
	try {
		const context = importContext(event);
		if (context instanceof Response) return context;
		const { source } = await importInput(event);
		return json({ ok: true, asset: await service(context).importAsset(source) }, { status: 201 });
	} catch (error) {
		return importFailure(error);
	}
};
