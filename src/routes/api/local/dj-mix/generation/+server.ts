// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestHandler } from '@sveltejs/kit';
import {
	createDjMixGenerationService,
	type DjMixGenerationBridge,
	type DjMixShotRequest
} from '$lib/server/dj-mix-generation';
import { DjMixImportError } from '$lib/server/dj-mix-import';
import { configuredDjMixProviderBridge } from '$lib/server/dj-mix-provider-bridge';
import { join } from 'node:path';
import { importContext, importFailure } from '../_import-context';

function service(event: Parameters<RequestHandler>[0]) {
	const context = importContext(event);
	if (context instanceof Response) return context;
	// Trusted server injection only. Never read a browser-supplied endpoint/key.
	const services = event.locals.platformServices as unknown as
		{ djMixGenerationBridge?: DjMixGenerationBridge } | undefined;
	return createDjMixGenerationService({
		...context,
		sourceRoots: context.media.roots,
		verifyAsset: context.service.verifyAsset,
		bridge:
			services?.djMixGenerationBridge ??
			configuredDjMixProviderBridge({
				runtime: context.runtime,
				settingsRoot:
					typeof context.runtime.MEDIA_STUDIO_SETTINGS_ROOT === 'string'
						? context.runtime.MEDIA_STUDIO_SETTINGS_ROOT
						: join(process.cwd(), '.media-studio', 'provider-settings'),
				artifactRoot: context.media.artifactRoot,
				localTenantRef: context.tenantRef,
				importAsset: context.service.importAsset
			})
	});
}
export const GET: RequestHandler = async (event) => {
	try {
		const generation = service(event);
		if (generation instanceof Response) return generation;
		const jobId = event.url.searchParams.get('jobId');
		if (jobId)
			return json({
				ok: true,
				job: await generation.get({
					projectId: event.url.searchParams.get('projectId') ?? '',
					jobId
				})
			});
		return json({ ok: true, ...(await generation.capabilities()) });
	} catch (error) {
		return importFailure(error);
	}
};
export const POST: RequestHandler = async (event) => {
	try {
		const generation = service(event);
		if (generation instanceof Response) return generation;
		const body = (await event.request.json()) as DjMixShotRequest & { action?: string };
		if (body.action === 'quote') return json({ ok: true, quote: await generation.quote(body) });
		if (body.action !== undefined && body.action !== 'submit')
			throw new DjMixImportError('dj_mix_generation_action_invalid', 'Choose quote or submit.');
		return json({ ok: true, job: await generation.submit(body) }, { status: 202 });
	} catch (error) {
		return importFailure(error);
	}
};
