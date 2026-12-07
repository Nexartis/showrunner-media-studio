// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { isLocalRuntime } from '$lib/config/runtime';
import { refusalBody } from '$lib/server/api-response';
import { logger } from '$lib/server/logger';
import type { RemotePlane } from '$lib/server/studio-env';
import {
	crossEnvDataplaneRefusal,
	fetchShowrunnerBinding,
	planeOrigins,
	resolvePlaneForLocals,
	runtimeEnvForEvent
} from '$lib/server/showrunner-binding';
import {
	directoryEntryFromSites,
	fetchShowrunnerDirectory,
	resolveShowrunnerSite
} from '$lib/server/showrunner-directory';
import {
	clearLegacySelection,
	clearSelection,
	resolveSelection,
	selectionMatchesBinding,
	ShowrunnerSelectionError,
	STUDIO_SHOWRUNNER_COOKIE,
	type ShowrunnerSelection
} from '$lib/server/showrunner-selection';

const NO_STORE = { 'cache-control': 'no-store' } as const;

function failure(
	errorClass: string,
	status: number,
	message: string,
	extra: Record<string, unknown> = {}
): Response {
	return json(
		{ ...refusalBody(errorClass, message), status, ...extra },
		{ status, headers: NO_STORE }
	);
}

/**
 * GET /api/showrunner/binding
 *
 * Bearer-only proxy to the selected Showrunner's `showrunner-session-binding/1`
 * receiver. The selection (showrunner DID + slug) is re-resolved through the
 * gateway directory on every read; the site origin is derived and validated,
 * never stored. The token and the actor email never enter a log line.
 */
export const GET: RequestHandler = async (event) => {
	const runtime = runtimeEnvForEvent(event);

	if (isLocalRuntime(runtime)) {
		return failure(
			'showrunner_binding_unavailable',
			404,
			'The local sidecar has no remote Showrunner binding receiver.',
			{ sub_reason: 'receiver_absent' }
		);
	}

	const crossEnv = crossEnvDataplaneRefusal(event.locals);
	if (crossEnv) return failure(crossEnv.error, 409, crossEnv.message);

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
			'Sign in with a bearer token to read the Showrunner binding.'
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

	clearLegacySelection(event.cookies);

	let selection: ShowrunnerSelection | null;
	try {
		selection = resolveSelection(event.cookies.get(STUDIO_SHOWRUNNER_COOKIE));
	} catch (error) {
		clearSelection(event.cookies);
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
		return failure('showrunner_selection_invalid', 400, error.message);
	}
	if (!selection) {
		return failure(
			'showrunner_unselected',
			409,
			'Select a Showrunner before checking its binding.'
		);
	}

	const allowedOrigins = planeOrigins(plane);
	const fetchFn = event.fetch ?? fetch;
	const directory = await fetchShowrunnerDirectory({
		baseUrl: plane.ricGatewayUrl,
		accessToken,
		fetchFn,
		allowedOrigins
	});
	if (!directory.ok) {
		logger.warn('showrunner_directory_failed', {
			class: directory.class,
			status: directory.status
		});
		return failure(directory.class, directory.status, directory.message);
	}
	const entry = directoryEntryFromSites(directory.rows, selection.did);
	if (!entry) {
		return failure(
			'showrunner_unresolved',
			409,
			'The selected Showrunner is not in this environment directory.'
		);
	}
	const site = resolveShowrunnerSite(entry, event.url.searchParams.get('siteSlug'));
	if (!site.ok) {
		return failure(site.class, 409, site.message);
	}

	const result = await fetchShowrunnerBinding({
		baseUrl: site.site.siteOrigin,
		accessToken,
		fetchFn,
		allowedOrigins: [site.site.siteOrigin]
	});

	if (!result.ok) {
		logger.warn('showrunner_binding_probe_failed', {
			class: result.class,
			status: result.status
		});
		return json(
			{
				...refusalBody(result.class, result.message),
				status: result.status,
				...(result.subReason ? { sub_reason: result.subReason } : {}),
				checkedAt: result.checkedAt
			},
			{ status: result.status, headers: NO_STORE }
		);
	}

	if (!selectionMatchesBinding(selection, result.binding, site.site.siteDid)) {
		return failure(
			'selection_binding_mismatch',
			409,
			'The selected Showrunner does not match the signed-in tenant binding.'
		);
	}

	logger.info('showrunner_binding_probe_ok', {
		authenticated: result.binding.authenticated,
		membershipStatus: result.binding.membershipStatus,
		ownerFallback: result.binding.ownerFallback
	});

	// The contract is returned top-level, exactly as the tenant defined it. The
	// bearer token is never part of the body.
	return json({ ...result.binding, checkedAt: result.checkedAt }, { headers: NO_STORE });
};
