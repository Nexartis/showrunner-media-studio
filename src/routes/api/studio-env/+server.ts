// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { json, type RequestEvent } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { clearAuthCookies, COOKIE_NAMES } from '@nexartis/sentinel-sdk/sveltekit';

import { refusalBody } from '$lib/server/api-response';
import { readBoundedJson } from '$lib/server/local-request-guard';
import { runtimeEnvForEvent } from '$lib/server/showrunner-binding';
import { clearSelection } from '$lib/server/showrunner-selection';
import {
	STUDIO_ENV_COOKIE,
	isStudioEnvError,
	resolveDeploymentEnv,
	resolveSelectedEnv,
	type StudioEnv
} from '$lib/server/studio-env';

const MAX_ENV_BODY_BYTES = 4096;
const NO_STORE = { 'cache-control': 'no-store' } as const;
const ENV_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	secure: true,
	sameSite: 'lax' as const,
	maxAge: 60 * 60 * 24 * 30
};

function failure(errorClass: string, status: number, message: string): Response {
	return json({ ...refusalBody(errorClass, message), status }, { status, headers: NO_STORE });
}

/**
 * Same-origin mutating route. The browser's Origin is checked when present; a
 * cross-site fetch is refused before any cookie is touched.
 */
function sameOriginRefusal(event: RequestEvent): Response | null {
	const site = event.request.headers.get('sec-fetch-site');
	if (site === 'cross-site') {
		return failure('origin_mismatch', 403, 'The environment switch must be same-origin.');
	}
	const origin = event.request.headers.get('origin');
	if (origin && origin !== event.url.origin) {
		return failure('origin_mismatch', 403, 'The environment switch must be same-origin.');
	}
	return null;
}

/**
 * Clear every piece of environment-scoped state BEFORE the new selection is
 * written. SvelteKit emits Set-Cookie headers in call order, so the deletions
 * land first and a browser can never carry a dev session into prod.
 */
function clearEnvironmentScopedState(event: RequestEvent): void {
	clearAuthCookies(event.cookies);
	// Verify tokens are path-scoped to /auth in the SDK.
	event.cookies.delete(COOKIE_NAMES.VERIFY_ACCESS_TOKEN, { path: '/auth' });
	event.cookies.delete(COOKIE_NAMES.VERIFY_REFRESH_TOKEN, { path: '/auth' });
	// In-flight login state is environment-scoped too.
	for (const name of [
		'claim_transaction_id',
		'login_transaction_id',
		'login_client_token',
		'login_remember_me',
		'login_redirect_to'
	]) {
		event.cookies.delete(name, { path: '/' });
	}
	clearSelection(event.cookies);
}

/**
 * POST /api/studio-env
 *
 * Body: `{ "env": "dev" | "prod" }`. An unknown value refuses `env_unknown`
 * with NO cookie change. A valid value clears the old session, selection, and
 * environment-scoped caches in one batch, then writes `studio_env_v1`.
 */
export const POST: RequestHandler = async (event) => {
	const origin = sameOriginRefusal(event);
	if (origin) return origin;

	let deploymentEnv: StudioEnv;
	try {
		deploymentEnv = event.locals.deploymentEnv ?? resolveDeploymentEnv(runtimeEnvForEvent(event));
	} catch (error) {
		return failure(
			'env_unsupported',
			500,
			error instanceof Error ? error.message : 'The deployment environment is invalid.'
		);
	}

	if (deploymentEnv === 'local') {
		return failure(
			'env_unsupported',
			400,
			'The local sidecar does not select a remote environment.'
		);
	}

	let body: unknown;
	try {
		body = await readBoundedJson(event.request, MAX_ENV_BODY_BYTES);
	} catch {
		return failure('env_request_invalid', 400, 'The environment switch body must be JSON.');
	}
	if (!body || typeof body !== 'object' || Array.isArray(body)) {
		return failure('env_unknown', 400, 'Provide {"env":"dev"|"prod"}.');
	}
	const requested = (body as Record<string, unknown>).env;
	if (requested !== 'dev' && requested !== 'prod') {
		return failure('env_unknown', 400, 'Unknown environment; expected dev or prod.');
	}

	let resolved: ReturnType<typeof resolveSelectedEnv>;
	try {
		resolved = resolveSelectedEnv(requested, deploymentEnv);
	} catch (error) {
		if (isStudioEnvError(error)) return failure(error.code, 400, error.message);
		throw error;
	}

	// A feature deployment is pinned to the dev plane. Refuse the prod request
	// rather than silently returning a different environment.
	if (resolved === 'local' || (deploymentEnv === 'feature' && requested === 'prod')) {
		return failure(
			'env_unsupported',
			400,
			deploymentEnv === 'feature'
				? 'Feature deployments are pinned to the dev remote plane.'
				: 'The selected environment is not available on this deployment.'
		);
	}

	clearEnvironmentScopedState(event);
	event.cookies.set(STUDIO_ENV_COOKIE, resolved, ENV_COOKIE_OPTIONS);

	return json({ ok: true, env: resolved }, { headers: NO_STORE });
};
