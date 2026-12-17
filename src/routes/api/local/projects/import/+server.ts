// SPDX-License-Identifier: MIT
import type { RequestHandler } from './$types';

import type { LocalProjectBundleV1 } from '$lib/server/local-sqlite';
import {
	MAX_LOCAL_IMPORT_BYTES,
	RequestBodyError,
	readBoundedJson
} from '$lib/server/local-request-guard';
import { isResponse, localApiError, requireLocalControlPlane } from '../../_control-plane';

export const POST: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	if (!context.store.importProjectBundle) {
		return localApiError('project_import_unavailable', 503, 'Project import is unavailable');
	}
	try {
		const bundle = (await readBoundedJson(
			event.request,
			MAX_LOCAL_IMPORT_BYTES
		)) as LocalProjectBundleV1;
		const imported = context.store.importProjectBundle(bundle, context.tenantRef);
		return Response.json({ ok: true, imported }, { status: 201 });
	} catch (error) {
		if (error instanceof RequestBodyError) {
			return localApiError(error.errorClass, error.status, error.message);
		}
		const code = error instanceof Error ? error.message : 'project_import_invalid';
		const conflict = code === 'project_import_would_overwrite';
		return localApiError(
			conflict ? code : 'project_import_invalid',
			conflict ? 409 : 400,
			conflict
				? 'Import refuses to overwrite an existing project or artifact'
				: 'Project bundle validation failed'
		);
	}
};
