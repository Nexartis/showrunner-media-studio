// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { isLocalRuntime } from '$lib/config/runtime';
import { refusalBody } from '$lib/server/api-response';
import { logger } from '$lib/server/logger';
import {
	bindingProvenance,
	crossEnvDataplaneRefusal,
	fetchShowrunnerBinding,
	planeOrigins,
	resolvePlaneForLocals,
	runtimeEnvForEvent
} from '$lib/server/showrunner-binding';
import {
	resolveSelection,
	selectionMatchesBinding,
	STUDIO_SHOWRUNNER_COOKIE,
	ShowrunnerSelectionError,
	type ShowrunnerSelection
} from '$lib/server/showrunner-selection';
import { fetchLiveShowrunnerCommand } from '$lib/server/showrunner-live';
import type { RemotePlane } from '$lib/server/studio-env';
import { requireLocalControlPlane } from '../../local/_control-plane';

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

function writeClosed(): Response {
	return json(
		{
			...refusalBody(
				'write_path_not_open',
				'Showrunner write paths are closed in this release; the Command surface is read-only.'
			),
			status: 409,
			reason: 'release_1_read_only'
		},
		{ status: 409, headers: NO_STORE }
	);
}

/**
 * GET /api/showrunner/command
 *
 * Local keeps the loopback control-plane gate and the labelled preview/live
 * relay. Cloud requires the caller's bearer and a selection that matches the
 * live tenant binding; reads use the resolved plane's Showrunner base URL and
 * never fall back to a cookie.
 */
export const GET: RequestHandler = async (event) => {
	const runtime = runtimeEnvForEvent(event);

	if (isLocalRuntime(runtime)) {
		const context = requireLocalControlPlane(event);
		if (context instanceof Response) return context;
		try {
			const result = await fetchLiveShowrunnerCommand({
				mode: 'local',
				fetchFn: event.fetch ?? fetch
			});
			return json(
				{ ok: result.source === 'live', live: result.source === 'live', ...result },
				{ headers: NO_STORE }
			);
		} catch (error) {
			logger.warn('showrunner_command_failed', {
				reason: error instanceof Error ? error.name : 'unknown'
			});
			return failure(
				'showrunner_unreachable',
				502,
				'The live Showrunner command could not be read.',
				{
					source: 'preview',
					live: false,
					items: [],
					teamPreview: true,
					checkedAt: new Date().toISOString()
				}
			);
		}
	}

	const crossEnv = crossEnvDataplaneRefusal(event.locals);
	if (crossEnv) return failure(crossEnv.error, 409, crossEnv.message);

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
			'Sign in with a bearer token to read the live Showrunner.'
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

	let selection: ShowrunnerSelection | null;
	try {
		selection = resolveSelection(event.cookies.get(STUDIO_SHOWRUNNER_COOKIE));
	} catch (error) {
		event.cookies.delete(STUDIO_SHOWRUNNER_COOKIE, { path: '/' });
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
		selection = null;
	}
	if (!selection) {
		return failure(
			'showrunner_unselected',
			409,
			'Select a Showrunner before reading its live command surface.'
		);
	}

	const binding = await fetchShowrunnerBinding({
		baseUrl: plane.showrunnerBaseUrl,
		accessToken,
		fetchFn: event.fetch ?? fetch,
		allowedOrigins: planeOrigins(plane)
	});
	if (!binding.ok) {
		logger.warn('showrunner_command_binding_failed', {
			class: binding.class,
			status: binding.status
		});
		return json(
			{
				...refusalBody(binding.class, binding.message),
				status: binding.status,
				...(binding.subReason ? { sub_reason: binding.subReason } : {}),
				probe_class: binding.class,
				checkedAt: binding.checkedAt
			},
			{ status: binding.status, headers: NO_STORE }
		);
	}

	if (!selectionMatchesBinding(selection, binding.binding)) {
		return failure(
			'selection_binding_mismatch',
			409,
			'The selected Showrunner does not match the signed-in tenant binding.'
		);
	}
	if (bindingProvenance(binding.binding) === 'none') {
		return failure(
			'membership_denied',
			403,
			'The signed-in account has no membership in the selected Showrunner.'
		);
	}

	try {
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			baseUrl: plane.showrunnerBaseUrl,
			accessToken,
			fetchFn: event.fetch ?? fetch
		});
		return json(
			{ ok: result.source === 'live', live: result.source === 'live', ...result },
			{ headers: NO_STORE }
		);
	} catch (error) {
		logger.warn('showrunner_command_failed', {
			reason: error instanceof Error ? error.name : 'unknown'
		});
		return failure(
			'showrunner_unreachable',
			502,
			'The live Showrunner command could not be read.',
			{
				source: 'preview',
				live: false,
				items: [],
				teamPreview: true,
				checkedAt: new Date().toISOString()
			}
		);
	}
};

/**
 * Release 1 has no Showrunner write path: playlist/team/branding mutations are
 * disabled with a classified reason, never faked and never sent upstream.
 */
export const POST: RequestHandler = () => writeClosed();
export const PUT: RequestHandler = () => writeClosed();
export const PATCH: RequestHandler = () => writeClosed();
export const DELETE: RequestHandler = () => writeClosed();
