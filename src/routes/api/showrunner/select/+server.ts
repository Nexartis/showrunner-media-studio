// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';

import { isLocalRuntime } from '$lib/config/runtime';
import { refusalBody } from '$lib/server/api-response';
import { readBoundedJson } from '$lib/server/local-request-guard';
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
 * Body: `{ did, slug, siteDid }`. The selection is an operator choice, never an
 * address: the server re-reads the tenant binding for the resolved plane and
 * refuses unless the named Showrunner is exactly the bound one. The client's
 * `siteDid` is never trusted for routing — it is only compared.
 *
 * Refusals:
 *   - `authentication_required` (401) — no bearer;
 *   - `cross_env_dataplane_refused` (409) — a dev deployment on the prod plane;
 *   - `showrunner_selection_invalid` (400) — malformed identifiers;
 *   - `selection_binding_mismatch` (409) — not the bound Showrunner;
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
		event.locals.authSource === 'bearer' ||
		event.locals.authSource === 'session-cookie';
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

	let body: unknown;
	try {
		body = await readBoundedJson(event.request, MAX_SELECT_BODY_BYTES);
	} catch {
		return failure(
			'showrunner_selection_invalid',
			400,
			'Provide {"did","slug","siteDid"} as JSON.'
		);
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return failure('showrunner_selection_invalid', 400, 'The selection body must be an object.');
	}
	const record = body as Record<string, unknown>;
	const candidate = {
		did: boundedString(record.did),
		slug: boundedString(record.slug),
		siteDid: boundedString(record.siteDid)
	};

	let selection: ShowrunnerSelection;
	try {
		const serialized = serializeSelection(candidate);
		const parsed = resolveSelection(serialized);
		if (!parsed) throw new ShowrunnerSelectionError('showrunner_selection_invalid', 'Empty selection.');
		selection = parsed;
	} catch (error) {
		if (!(error instanceof ShowrunnerSelectionError)) throw error;
		return failure('showrunner_selection_invalid', 400, error.message);
	}

	const binding = await fetchShowrunnerBinding({
		baseUrl: plane.showrunnerBaseUrl,
		accessToken,
		fetchFn: event.fetch ?? fetch,
		allowedOrigins: planeOrigins(plane)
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

	event.cookies.set(STUDIO_SHOWRUNNER_COOKIE, serializeSelection(selection), {
		...SELECTION_COOKIE_OPTIONS
	});

	logger.info('showrunner_selected', {
		env: event.locals.studioEnv ?? 'unknown',
		provenance: bindingProvenance(binding.binding)
	});

	return json(
		{ ok: true, selection, binding: binding.binding },
		{ headers: NO_STORE }
	);
};
