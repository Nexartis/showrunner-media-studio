// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import { logger } from '$lib/server/logger';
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
		// A project that carries paid or control-plane evidence cannot be
		// exported losslessly yet; refuse with the class instead of a 500.
		if (
			error instanceof Error &&
			error.message.startsWith('project_export_unsupported_rows')
		) {
			return localApiError(
				'project_export_unsupported_rows',
				409,
				error.message
			);
		}
		logger.error('project_export_failed', {
			projectId: event.params.projectId,
			reason: error instanceof Error ? error.message : 'unknown'
		});
		return localApiError('project_export_failed', 500, 'Project export could not be completed.');
	}
};
