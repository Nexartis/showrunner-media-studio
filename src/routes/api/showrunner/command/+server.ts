// SPDX-License-Identifier: MIT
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
	directoryEntryFromSites,
	fetchShowrunnerDirectory,
	resolveShowrunnerSite
} from '$lib/server/showrunner-directory';
import {
	clearLegacySelection,
	clearSelection,
	resolveSelection,
	selectionMatchesBinding,
	STUDIO_SHOWRUNNER_COOKIE,
	ShowrunnerSelectionError,
	type ShowrunnerSelection
} from '$lib/server/showrunner-selection';
import { buildDesktopAuthHeaders, ensureFreshDesktopSession } from '$lib/server/local-showrunner-session';
import { fetchLiveShowrunnerCommand, resolveLocalShowrunnerSession } from '$lib/server/showrunner-live';
import { fetchUnifiedMultiSourceCatalog } from '$lib/server/multi-source-catalog';
import { createShowrunnerBrandedClient, ShowrunnerBrandedError } from '$lib/server/showrunner-branded';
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

async function brandedView(url: URL, options: Parameters<typeof createShowrunnerBrandedClient>[0]) {
	try {
		const client = createShowrunnerBrandedClient(options);
		if (url.searchParams.get('view') === 'branded-file') {
			const upstream = await client.download({
				contentDid: url.searchParams.get('contentDid') ?? undefined,
				mediaDid: url.searchParams.get('mediaDid') ?? undefined,
				filename: url.searchParams.get('filename') ?? undefined
			});
			const headers = new Headers(NO_STORE);
			headers.set('content-type', upstream.headers.get('content-type') ?? 'application/octet-stream');
			const disposition = upstream.headers.get('content-disposition');
			headers.set('content-disposition', disposition?.replace(/^inline\b/iu, 'attachment') ?? 'attachment');
			const length = upstream.headers.get('content-length');
			if (length && /^\d+$/u.test(length)) headers.set('content-length', length);
			return new Response(upstream.body, { headers });
		}
		const list = await client.list({
			q: (url.searchParams.get('q') ?? '').trim(),
			kind: url.searchParams.get('kind') ?? '',
			offset: Number(url.searchParams.get('offset') ?? 0)
		});
		const kind = url.searchParams.get('kind');
		return json({ ok: true, ...list, items: list.items.filter((item) => !kind || item.kind === kind) }, { headers: NO_STORE });
	} catch (error) {
		if (error instanceof ShowrunnerBrandedError) return failure(error.code, error.status, error.message);
		throw error;
	}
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
 * relay. Cloud requires the caller's bearer and a selection; the site is
 * re-resolved from the gateway directory and the probe/live reads use that
 * validated origin. Cloud never falls back to `SHOWRUNNER_BASE_URL`.
 */
export const GET: RequestHandler = async (event) => {
	const runtime = runtimeEnvForEvent(event);
	const branded = ['branded-library', 'branded-file'].includes(event.url.searchParams.get('view') ?? '');

	if (isLocalRuntime(runtime)) {
		const context = requireLocalControlPlane(event);
		if (context instanceof Response) return context;
		if (branded) {
			const connection = resolveLocalShowrunnerSession();
			if (!connection.ok) return failure(connection.code, 401, connection.message);
			let brandedHeaders: Record<string, string> = { cookie: connection.cookie };
			if ('storedSession' in connection && connection.storedSession) {
				const ensured = await ensureFreshDesktopSession({
					session: connection.storedSession,
					fetchFn: event.fetch
				});
				brandedHeaders = buildDesktopAuthHeaders(ensured.ok ? ensured.session : connection.storedSession);
			}
			return brandedView(event.url, { baseUrl: connection.baseUrl, headers: brandedHeaders, fetchFn: event.fetch });
		}
		try {
			const sourceFilter = event.url.searchParams.get('source')?.trim() || null;
			const result = await fetchUnifiedMultiSourceCatalog({
				sourceFilter,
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
		event.locals.authSource === 'bearer' || event.locals.authSource === 'session-cookie';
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
			'Select a Showrunner before reading its live command surface.'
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

	const binding = await fetchShowrunnerBinding({
		baseUrl: site.site.siteOrigin,
		accessToken,
		fetchFn,
		allowedOrigins: [site.site.siteOrigin]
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

	if (!selectionMatchesBinding(selection, binding.binding, site.site.siteDid)) {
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

	if (branded) return brandedView(event.url, {
		baseUrl: site.site.siteOrigin, headers: { authorization: `Bearer ${accessToken}` }, fetchFn
	});
	try {
		const result = await fetchLiveShowrunnerCommand({
			mode: 'cloud',
			baseUrl: site.site.siteOrigin,
			accessToken,
			fetchFn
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
