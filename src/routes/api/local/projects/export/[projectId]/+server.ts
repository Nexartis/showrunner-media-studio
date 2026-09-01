import type { RequestHandler } from './$types';

import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	if (!context.store.exportProjectBundle) {
		return localApiError('project_export_unavailable', 503, 'Project export is unavailable');
	}
	try {
		const bundle = context.store.exportProjectBundle(event.params.projectId);
		return new Response(JSON.stringify(bundle), {
			headers: {
				'content-type': 'application/vnd.musicvideoshow.project+json',
				'content-disposition': `attachment; filename="${bundle.projectId}.media-studio.json"`,
				'cache-control': 'no-store'
			}
		});
	} catch (error) {
		if (error instanceof Error && error.message === 'project_not_found') {
			return localApiError('project_not_found', 404, 'Project was not found');
		}
		throw error;
	}
};
