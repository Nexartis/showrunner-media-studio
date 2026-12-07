import { mergeDefinedRuntimeEnv } from '$lib/config/runtime';
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Post-verification session establishment.
 *
 * SDK 1.10 `handleVerified()` builds its client from `platform.env`, so this
 * implementation resolves the selected plane and validates the short-lived
 * verification token against that plane directly.
 */
import * as privateEnv from '$app/env/private';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { validateToken } from '@nexartis/sentinel-sdk/core';
import { COOKIE_NAMES, COOKIE_OPTIONS, setSessionCookies } from '@nexartis/sentinel-sdk/sveltekit';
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

function hasControlOrWhitespace(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f || /\s/u.test(character)) return true;
	}
	return false;
}

function safeRedirectPath(raw: unknown): string {
	const value = typeof raw === 'string' ? raw.trim() : '';
	if (!value.startsWith('/')) return '/';
	if (/^[/\\]{2}/u.test(value)) return '/';
	if (hasControlOrWhitespace(value)) return '/';
	return value;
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
	const accessToken = event.cookies.get(COOKIE_NAMES.VERIFY_ACCESS_TOKEN);
	const refreshToken = event.cookies.get(COOKIE_NAMES.VERIFY_REFRESH_TOKEN);
	const destination = safeRedirectPath(event.url.searchParams.get('redirect'));

	if (!accessToken || !refreshToken) {
		clearVerifyCookies(event);
		throw redirect(302, '/auth?error=invalid_verification');
	}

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

	const config = {
		apiUrl: context.plane.sentinelApiUrl,
		baseUrl: baseUrl(event, runtime)
	};

	let decoded: Awaited<ReturnType<typeof validateToken>>;
	try {
		decoded = await validateToken(accessToken, event.fetch, config);
	} catch {
		// Transient failure — preserve the short-lived cookies so the user can
		// retry inside the TTL without restarting the whole flow.
		throw redirect(302, '/auth?error=verification_error');
	}

	if (!decoded) {
		clearVerifyCookies(event);
		throw redirect(302, '/auth?error=invalid_verification');
	}

	clearVerifyCookies(event);
	// Email verification proves device trust, so the session is remembered.
	setSessionCookies(event.cookies, accessToken, refreshToken, true);
	throw redirect(303, destination);
};
