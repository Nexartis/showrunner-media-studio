// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { isLocalRuntime } from '$lib/config/runtime';
import { refusalBody } from '$lib/server/api-response';
import { logger } from '$lib/server/logger';
import type { RemotePlane } from '$lib/server/studio-env';
import {
	fetchShowrunnerBinding,
	fetchShowrunnerCatalog,
	localPreviewCatalog,
	mapCatalogRows,
	planeOrigins,
	resolvePlaneForLocals,
	runtimeEnvForEvent
} from '$lib/server/showrunner-binding';
import {
	resolveSelection,
	STUDIO_SHOWRUNNER_COOKIE,
	ShowrunnerSelectionError,
	type ShowrunnerSelection
} from '$lib/server/showrunner-selection';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function failure(errorClass: string, status: number, message: string): Response {
	return json({ ...refusalBody(errorClass, message), status }, { status, headers: NO_STORE });
}

/**
 * GET /api/showrunners
 *
 * Local: the honest preview catalog (`source: 'preview'`).
 * Cloud: the selected environment's RIC gateway catalog, bearer-only, with
 * provenance attached. Only the bound Showrunner is reachable from this build;
 * every other row is `unreachable`, never a fabricated membership.
 */
export const GET: RequestHandler = async (event) => {
	const runtime = runtimeEnvForEvent(event);
	if (isLocalRuntime(runtime)) {
		const catalog = localPreviewCatalog();
		return json(
			{
				ok: true,
				source: 'preview',
				catalogSource: 'local_preview',
				env: 'local',
				showrunners: catalog.showrunners,
				total: catalog.coverage.total,
				coverage: catalog.coverage,
				probe: catalog.probe,
				note: catalog.note
			},
			{ headers: NO_STORE }
		);
	}

	const accessToken = event.locals.accessToken?.trim() ?? '';
	// Both verified sources are accepted: the SDK handle verifies the session
	// cookie with the same JWKS it uses for a bearer token. `test` never reaches
	// these routes outside the local synthetic path.
	const verifiedSession =
		event.locals.authSource === 'bearer' ||
		event.locals.authSource === 'session-cookie';
	if (!verifiedSession || !accessToken) {
		return failure(
			'authentication_required',
			401,
			'Sign in with a bearer token to read the Showrunner catalog.'
		);
	}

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
	const catalogResult = await fetchShowrunnerCatalog({
		baseUrl: plane.ricGatewayUrl,
		accessToken,
		fetchFn: event.fetch ?? fetch,
		allowedOrigins
	});
	if (!catalogResult.ok) {
		logger.warn('showrunner_catalog_failed', {
			class: catalogResult.class,
			status: catalogResult.status
		});
		return failure(catalogResult.class, catalogResult.status, catalogResult.message);
	}

	let selection: ShowrunnerSelection | null = null;
	try {
		selection = resolveSelection(event.cookies.get(STUDIO_SHOWRUNNER_COOKIE));
	} catch (error) {
		// A tampered selection is cleared; the catalog read itself is safe.
		event.cookies.delete(STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
	}

	// The binding probe runs against the same resolved plane. A failed probe is
	// data (the bound row reads `listed` with the class), never a catalog error.
	const binding = await fetchShowrunnerBinding({
		baseUrl: plane.showrunnerBaseUrl,
		accessToken,
		fetchFn: event.fetch ?? fetch,
		allowedOrigins
	});
	const mapped = mapCatalogRows({ rows: catalogResult.rows, binding, selection });

	logger.info('showrunner_catalog_read', {
		env: event.locals.studioEnv ?? 'unknown',
		rows: mapped.showrunners.length,
		probe: mapped.probe.status,
		probeClass: mapped.probe.class ?? null
	});

	return json(
		{
			ok: true,
			source: 'live',
			catalogSource: 'gateway',
			env: event.locals.studioEnv ?? null,
			showrunners: mapped.showrunners,
			total: catalogResult.total,
			coverage: mapped.coverage,
			probe: mapped.probe,
			note: mapped.note
		},
		{ headers: NO_STORE }
	);
};
