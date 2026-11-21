import { mergeDefinedRuntimeEnv } from '$lib/config/runtime';
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Magic-link landing.
 *
 * SDK 1.10 `handleMagicLink()` builds its client from `platform.env`, so this
 * implementation uses `SentinelClient` directly with the selected plane.
 */
import * as privateEnv from '$app/env/private';
import { redirect, type RequestEvent } from '@sveltejs/kit';
import { SentinelClient } from '@nexartis/sentinel-sdk/core';
import { setSessionCookies } from '@nexartis/sentinel-sdk/sveltekit';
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

function clearLoginCookies(event: RequestEvent): void {
	event.cookies.delete('claim_transaction_id', { path: '/' });
	event.cookies.delete('login_transaction_id', { path: '/' });
	event.cookies.delete('login_client_token', { path: '/' });
	event.cookies.delete('login_remember_me', { path: '/' });
	event.cookies.delete('login_redirect_to', { path: '/' });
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

	let completed: boolean;
	try {
		const result = await client.completePasswordless(token);
		completed = result.code === 0 || result.success === true;
	} catch {
		throw redirect(302, '/auth?error=magic_link_failed');
	}
	if (!completed) throw redirect(302, '/auth?error=magic_link_failed');

	const transactionId = event.cookies.get('login_transaction_id');
	const clientToken = event.cookies.get('login_client_token');
	const rememberMe = event.cookies.get('login_remember_me') === 'true';
	if (!transactionId || !clientToken) {
		// Different browser from the one that started the login.
		throw redirect(302, '/auth?success=magic_link_clicked');
	}

	let claimed: { code?: number; success?: boolean; access_token?: string; refresh_token?: string };
	try {
		claimed = await client.claimTokens(transactionId, clientToken);
	} catch {
		throw redirect(302, '/auth?error=claim_failed');
	}
	if (
		!(claimed.code === 0 || claimed.success === true) ||
		!claimed.access_token ||
		!claimed.refresh_token
	) {
		throw redirect(302, '/auth?error=no_tokens');
	}

	setSessionCookies(event.cookies, claimed.access_token, claimed.refresh_token, rememberMe);
	clearLoginCookies(event);
	throw redirect(303, safeRedirectPath(runtime.SENTINEL_POST_AUTH_REDIRECT));
};
