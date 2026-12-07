import { mergeDefinedRuntimeEnv } from '$lib/config/runtime';
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Email verification landing.
 *
 * SDK 1.10 `handleVerifyEmail()` builds its client from `platform.env`, so this
 * implementation uses `SentinelClient` directly with the selected plane.
 */
import * as privateEnv from '$app/env/private';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { SentinelClient } from '@nexartis/sentinel-sdk/core';
import { COOKIE_NAMES, COOKIE_OPTIONS } from '@nexartis/sentinel-sdk/sveltekit';
import { STUDIO_ENV_COOKIE, isStudioEnvError, resolveStudioContext } from '$lib/server/studio-env';
import type { PageServerLoad } from './$types';

function runtimeEnv(event: RequestEvent): Record<string, unknown> {
	// Dev parity with hooks: the Vite dev server's per-process env wins so the
	// three-plane harness can point at a loopback stub. Built Workers never
	// take this path and read only their platform bindings.
	const platformEnv = (event.platform?.env ?? {}) as Record<string, unknown>;
	return (
		import.meta.env.DEV ? mergeDefinedRuntimeEnv(platformEnv, privateEnv) : platformEnv
	) as Record<string, unknown>;
}

function baseUrl(event: RequestEvent, runtime: Record<string, unknown>): string {
	const configured =
		(typeof runtime.VITE_BASE_URL === 'string' && runtime.VITE_BASE_URL.trim()) ||
		(typeof runtime.BASE_URL === 'string' && runtime.BASE_URL.trim());
	return configured || event.url.origin;
}

function clearVerifyCookies(event: RequestEvent): void {
	event.cookies.delete(COOKIE_NAMES.VERIFY_ACCESS_TOKEN, {
		path: COOKIE_OPTIONS.VERIFY_TOKEN.path
	});
	event.cookies.delete(COOKIE_NAMES.VERIFY_REFRESH_TOKEN, {
		path: COOKIE_OPTIONS.VERIFY_TOKEN.path
	});
}

export const load: PageServerLoad = async (event) => {
	const token = event.url.searchParams.get('token');
	if (!token) throw redirect(302, '/auth?error=invalid_link');

	const runtime = runtimeEnv(event);
	let context;
	try {
		context = resolveStudioContext(runtime, event.cookies.get(STUDIO_ENV_COOKIE));
	} catch (error) {
		const code = isStudioEnvError(error) ? error.code : 'env_unsupported';
		throw redirect(302, `/auth?error=${encodeURIComponent(code)}`);
	}
	if (context.deploymentEnv === 'local' || !context.plane) {
		throw redirect(302, '/auth?error=auth_local_unsupported');
	}

	const client = new SentinelClient(
		{ apiUrl: context.plane.sentinelApiUrl, baseUrl: baseUrl(event, runtime) },
		event.fetch
	);

	let result: { code?: number; success?: boolean; access_token?: string; refresh_token?: string };
	try {
		result = await client.verifyEmail(token);
	} catch {
		clearVerifyCookies(event);
		throw redirect(302, '/auth?error=verification_failed');
	}

	if (!(result.code === 0 || result.success === true)) {
		clearVerifyCookies(event);
		throw redirect(302, '/auth?error=verification_failed');
	}

	if (result.access_token && result.refresh_token) {
		event.cookies.set(
			COOKIE_NAMES.VERIFY_ACCESS_TOKEN,
			result.access_token,
			COOKIE_OPTIONS.VERIFY_TOKEN
		);
		event.cookies.set(
			COOKIE_NAMES.VERIFY_REFRESH_TOKEN,
			result.refresh_token,
			COOKIE_OPTIONS.VERIFY_TOKEN
		);
		throw redirect(303, '/auth/verified');
	}

	clearVerifyCookies(event);
	throw redirect(302, '/auth?verified=true');
};
