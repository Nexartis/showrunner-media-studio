// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { join } from 'node:path';
import type { RequestEvent } from '@sveltejs/kit';
import { createDjMixComfyProjectService } from '$lib/server/dj-mix-comfy-project';
import { importContext } from '../_import-context';
import { localApiError } from '../../_control-plane';
export function comfyContext(event: RequestEvent) {
	const origin = event.request.headers.get('origin');
	if (
		event.request.headers.get('sec-fetch-site') === 'cross-site' ||
		(origin && origin !== event.url.origin)
	)
		return localApiError(
			'comfy_same_origin_required',
			403,
			'Use the local editor to control workflow generation.'
		);
	const context = importContext(event);
	if (context instanceof Response) return context;
	return createDjMixComfyProjectService({
		store: context.store,
		tenantRef: context.tenantRef,
		sourceRoots: context.media.roots,
		artifactRoot: context.media.artifactRoot,
		settingsRoot: join(process.cwd(), '.media-studio', 'provider-settings'),
		environment: context.runtime,
		verifyAsset: context.service.verifyAsset,
		importAsset: context.service.importAsset,
		recordGenerationProvenance: context.service.recordGenerationProvenance,
		getProvenance: context.service.getProvenance
	});
}
