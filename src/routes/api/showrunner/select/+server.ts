// SPDX-License-Identifier: MIT
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { isLocalRuntime } from '$lib/config/runtime';
import { areWebvhDidsEquivalent } from '$lib/did/ocme-did';
import { refusalBody } from '$lib/server/api-response';
import { readBoundedJson } from '$lib/server/local-request-guard';
import { logger } from '$lib/server/logger';
import {
	bindingProvenance,
	crossEnvDataplaneRefusal,
	fetchShowrunnerBinding,
	fetchShowrunnerCatalog,
	planeOrigins,
	resolvePlaneForLocals,
	runtimeEnvForEvent
} from '$lib/server/showrunner-binding';
import {
	fetchShowrunnerDirectory,
	mergeShowrunnerDirectory,
	resolveShowrunnerSite
} from '$lib/server/showrunner-directory';
import {
	clearLegacySelection,
	isShowrunnerDid,
	SELECTION_COOKIE_OPTIONS,
	selectionMatchesBinding,
	serializeSelection,
	ShowrunnerSelectionError,
	STUDIO_SHOWRUNNER_COOKIE,
	type ShowrunnerSelection
} from '$lib/server/showrunner-selection';
import type { RemotePlane } from '$lib/server/studio-env';

const MAX_SELECT_BODY_BYTES = 2048;
const NO_STORE = { 'cache-control': 'no-store' } as const;
const ADDRESS_KEYS = new Set(['siteOrigin', 'origin', 'url']);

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

function boundedString(value: unknown): string {
	return typeof value === 'string' ? value.trim() : '';
}

/**
 * POST /api/showrunner/select
 *
 * Body: `{ did, siteSlug? }`. The selection is an operator choice, never an
 * address: the server re-reads the gateway directory for the resolved plane,
 * derives and validates the chosen site's origin, and probes the tenant binding
 * at that origin. A supplied address in the body is refused; the client's
 * `siteSlug` is honoured only when it belongs to this Showrunner.
 *
 * Refusals:
 *   - `authentication_required` (401) — no bearer;
 *   - `cross_env_dataplane_refused` (409) — a dev deployment on the prod plane;
 *   - `showrunner_selection_invalid` (400) — malformed identifiers/address;
 *   - `showrunner_unresolved` (409) — not an active Showrunner in this env;
 *   - `site_address_missing` / `site_address_invalid` (409) — no usable site;
 *   - `selection_binding_mismatch` (409) — the probe answers for another site;
 *   - `membership_denied` (403) — bound, but the caller is not a member.
 */
export const POST: RequestHandler = async (event) => {
	const runtime = runtimeEnvForEvent(event);

	if (isLocalRuntime(runtime)) {
		return failure(
			'showrunner_binding_unavailable',
			404,
			'The local sidecar has no remote Showrunner binding to select from.',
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
			'Sign in with a bearer token to select a Showrunner.'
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

	let body: unknown;
	try {
		body = await readBoundedJson(event.request, MAX_SELECT_BODY_BYTES);
	} catch {
		return failure(
			'showrunner_selection_invalid',
			400,
			'Provide {"did","siteSlug"} as JSON.'
		);
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return failure('showrunner_selection_invalid', 400, 'The selection body must be an object.');
	}
	const record = body as Record<string, unknown>;
	for (const key of ADDRESS_KEYS) {
		if (key in record) {
			return failure(
				'showrunner_selection_invalid',
				400,
				'The selection body must not carry a site address.'
			);
		}
	}
	const did = boundedString(record.did);
	if (!isShowrunnerDid(did)) {
		return failure('showrunner_selection_invalid', 400, 'The selection did must be a DID.');
	}
	const requestedSiteSlug = boundedString(record.siteSlug);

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
	const entry = merged.showrunners.find((row) => areWebvhDidsEquivalent(row.did, did));
	if (!entry) {
		return failure(
			'showrunner_unresolved',
			409,
			'The selected Showrunner is not in this environment directory.'
		);
	}

	const site = resolveShowrunnerSite(entry, requestedSiteSlug);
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
		logger.warn('showrunner_selection_binding_failed', {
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

	let selection: ShowrunnerSelection;
	try {
		selection = {
			did: entry.did,
			slug: entry.slug
		};
		serializeSelection(selection);
	} catch (error) {
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
		return failure('showrunner_selection_invalid', 400, error.message);
	}

	if (!areWebvhDidsEquivalent(binding.binding.siteDid, site.site.siteDid)) {
		return failure(
			'selection_binding_mismatch',
			409,
			'The live binding answered for a different site than the one selected.'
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

	event.cookies.set(STUDIO_SHOWRUNNER_COOKIE, serializeSelection(selection), {
		...SELECTION_COOKIE_OPTIONS
	});

	logger.info('showrunner_selected', {
		env: event.locals.studioEnv ?? 'unknown',
		provenance: bindingProvenance(binding.binding)
	});

	return json(
		{
			ok: true,
			selection,
			site: {
				siteDid: site.site.siteDid,
				siteSlug: site.site.siteSlug,
				siteOrigin: site.site.siteOrigin
			},
			binding: binding.binding
		},
		{ headers: NO_STORE }
	);
};
