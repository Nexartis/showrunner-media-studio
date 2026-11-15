// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { isLocalRuntime } from '$lib/config/runtime';
import { refusalBody } from '$lib/server/api-response';
import { logger } from '$lib/server/logger';
import type { RemotePlane } from '$lib/server/studio-env';
import {
	fetchShowrunnerCatalog,
	planeOrigins,
	resolvePlaneForLocals,
	runtimeEnvForEvent
} from '$lib/server/showrunner-binding';
import {
	fetchShowrunnerDirectory,
	localPreviewDirectory,
	mergeShowrunnerDirectory
} from '$lib/server/showrunner-directory';
import { clearLegacySelection } from '$lib/server/showrunner-selection';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function failure(errorClass: string, status: number, message: string): Response {
	return json({ ...refusalBody(errorClass, message), status }, { status, headers: NO_STORE });
}

/**
 * GET /api/showrunners (v2)
 *
 * Local: the honest preview directory (`source: 'preview'`).
 * Cloud: one selected-env `/api/sites` directory read plus the gateway names,
 * merged by Showrunner DID (then slug). Every active Showrunner is listed; a row
 * is `selectable` only when it has a validated public HTTPS site origin.
 *
 * NO PROBE happens here. Membership is checked on selection, never during list
 * render — the route never contacts a site origin.
 */
export const GET: RequestHandler = async (event) => {
	const runtime = runtimeEnvForEvent(event);

	if (isLocalRuntime(runtime)) {
		clearLegacySelection(event.cookies);
		const directory = localPreviewDirectory();
		return json(
			{
				ok: true,
				source: 'preview',
				env: 'local',
				showrunners: directory.showrunners,
				total: directory.coverage.total,
				coverage: directory.coverage,
				note: directory.note
			},
			{ headers: NO_STORE }
		);
	}

	const accessToken = event.locals.accessToken?.trim() ?? '';
	// Both verified sources are accepted: the SDK handle verifies the session
	// cookie with the same JWKS it uses for a bearer token. `test` never reaches
	// these routes outside the local synthetic path.
	const verifiedSession =
		event.locals.authSource === 'bearer' || event.locals.authSource === 'session-cookie';
	if (!verifiedSession || !accessToken) {
		return failure(
			'authentication_required',
			401,
			'Sign in with a bearer token to read the Showrunner directory.'
		);
	}

	clearLegacySelection(event.cookies);

	let plane: RemotePlane | null;
	try {
		plane = resolvePlaneForLocals(event.locals, runtime);
	} catch (error) {
		return failure(
			'env_unsupported',
			500,
			error instanceof Error ? error.message : 'The selected remote plane is invalid.'
		);
	}
	if (!plane) {
		return failure(
			'showrunner_unresolved',
			503,
			'The selected environment has no remote Showrunner plane.'
		);
	}

	const allowedOrigins = planeOrigins(plane);
	const fetchFn = event.fetch ?? fetch;
	const [directoryResult, catalogResult] = await Promise.all([
		fetchShowrunnerDirectory({
			baseUrl: plane.ricGatewayUrl,
			accessToken,
			fetchFn,
			allowedOrigins
		}),
		fetchShowrunnerCatalog({
			baseUrl: plane.ricGatewayUrl,
			accessToken,
			fetchFn,
			allowedOrigins
		})
	]);
	if (!directoryResult.ok) {
		logger.warn('showrunner_directory_failed', {
			class: directoryResult.class,
			status: directoryResult.status
		});
		return failure(directoryResult.class, directoryResult.status, directoryResult.message);
	}
	if (!catalogResult.ok) {
		logger.warn('showrunner_catalog_failed', {
			class: catalogResult.class,
			status: catalogResult.status
		});
		return failure(catalogResult.class, catalogResult.status, catalogResult.message);
	}

	const merged = mergeShowrunnerDirectory(directoryResult.rows, catalogResult.rows);

	logger.info('showrunner_directory_read', {
		env: event.locals.studioEnv ?? 'unknown',
		showrunners: merged.coverage.total,
		addressable: merged.coverage.addressable,
		sites: directoryResult.rows.length
	});

	return json(
		{
			ok: true,
			source: 'live',
			env: event.locals.studioEnv ?? null,
			showrunners: merged.showrunners,
			total: merged.coverage.total,
			coverage: merged.coverage,
			note: merged.note
		},
		{ headers: NO_STORE }
	);
};
