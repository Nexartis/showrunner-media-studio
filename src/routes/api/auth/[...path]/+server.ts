import { mergeDefinedRuntimeEnv } from '$lib/config/runtime';
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Auth API routes.
 *
 * The SDK 1.10 `createAuthHandlers()` factory reads its Sentinel host from
 * `event.platform.env` and does not accept per-request config, so this route
 * implements the same endpoint contract with `SentinelClient` directly, bound
 * to the selected remote plane. That is what lets one deployment serve a dev
 * session and a prod session without mutating `platform.env`.
 */
import * as privateEnv from '$app/env/private';
import { json, redirect, type RequestEvent, type RequestHandler } from '@sveltejs/kit';
import { SentinelClient } from '@nexartis/sentinel-sdk/core';
import {
	COOKIE_NAMES,
	clearAuthCookies,
	setSessionCookies
} from '@nexartis/sentinel-sdk/sveltekit';
import {
	STUDIO_ENV_COOKIE,
	isStudioEnvError,
	resolveStudioContext,
	type RemotePlane
} from '$lib/server/studio-env';

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const EMAIL_MAX_LENGTH = 254;
const LOGIN_COOKIE_MAX_AGE = 600;

// Secure cookies are mandatory over https; the Vite dev server runs over
// loopback http, so the flag follows the transport in development only.
const SECURE_COOKIE = !import.meta.env.DEV;

const LOGIN_COOKIE_OPTIONS = {
	path: '/',
	httpOnly: true,
	secure: SECURE_COOKIE,
	sameSite: 'lax' as const,
	maxAge: LOGIN_COOKIE_MAX_AGE
};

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

function envString(runtime: Record<string, unknown>, key: string): string | undefined {
	const value = runtime[key];
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function clearLoginCookies(event: RequestEvent): void {
	event.cookies.delete('claim_transaction_id', { path: '/' });
	event.cookies.delete('login_transaction_id', { path: '/' });
	event.cookies.delete('login_client_token', { path: '/' });
	event.cookies.delete('login_remember_me', { path: '/' });
	event.cookies.delete('login_redirect_to', { path: '/' });
}

function hasControlOrWhitespace(value: string): boolean {
	for (const character of value) {
		const code = character.codePointAt(0) ?? 0;
		if (code < 0x20 || code === 0x7f || /\s/u.test(character)) return true;
	}
	return false;
}

function isSafeRelativePath(path: string): boolean {
	if (!path.startsWith('/')) return false;
	if (/^[/\\]{2}/u.test(path)) return false;
	if (/^\/[a-z][a-z0-9+.-]*:/iu.test(path)) return false;
	if (hasControlOrWhitespace(path)) return false;
	return true;
}

function safeRedirectPath(raw: string | undefined, fallback: string): string {
	const value = (raw ?? '').trim();
	return value && isSafeRelativePath(value) ? value : fallback;
}

function validateEmail(value: unknown): string | null {
	if (typeof value !== 'string') return null;
	const email = value.trim();
	if (!email || email.length > EMAIL_MAX_LENGTH) return null;
	if (!EMAIL_REGEX.test(email)) return null;
	return email;
}

function envErrorResponse(error: unknown): Response {
	const code = isStudioEnvError(error) ? error.code : 'env_unsupported';
	const status = code === 'env_unknown' ? 400 : 500;
	return json(
		{
			success: false,
			error: code,
			message: error instanceof Error ? error.message : String(error)
		},
		{ status }
	);
}

interface ResolvedAuth {
	runtime: Record<string, unknown>;
	plane: RemotePlane;
	client: SentinelClient;
}

function resolveAuth(event: RequestEvent): ResolvedAuth | Response {
	const runtime = runtimeEnv(event);
	let context;
	try {
		context = resolveStudioContext(runtime, event.cookies.get(STUDIO_ENV_COOKIE));
	} catch (error) {
		return envErrorResponse(error);
	}
	if (context.deploymentEnv === 'local' || !context.plane) {
		// Local is the synthetic-operator path; it must never call Sentinel.
		return json({ success: false, error: 'auth_local_unsupported' }, { status: 404 });
	}
	return {
		runtime,
		plane: context.plane,
		client: new SentinelClient(
			{ apiUrl: context.plane.sentinelApiUrl, baseUrl: baseUrl(event, runtime) },
			event.fetch
		)
	};
}

async function handleStartLogin(event: RequestEvent, auth: ResolvedAuth): Promise<Response> {
	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return json({ success: false, error: 'Invalid request body' }, { status: 400 });
	}
	const email = validateEmail(body.email);
	if (!email) {
		return json({ success: false, error: 'A valid email is required' }, { status: 400 });
	}
	const rememberMe = body.rememberMe === true;
	const redirectTo = typeof body.redirectTo === 'string' ? body.redirectTo : undefined;
	const redirectContext =
		typeof body.redirectContext === 'string' ? body.redirectContext : undefined;

	try {
		const result = await auth.client.startLogin(email, {
			...(rememberMe ? { rememberMe } : {}),
			...(redirectContext ? { redirectContext } : {})
		});
		const cookiesSet = Boolean(
			(result.code === 0 || result.success) && result.transactionId && result.clientToken
		);
		if (cookiesSet) {
			event.cookies.set('login_transaction_id', result.transactionId!, LOGIN_COOKIE_OPTIONS);
			event.cookies.set('login_client_token', result.clientToken!, LOGIN_COOKIE_OPTIONS);
			event.cookies.set('login_remember_me', rememberMe ? 'true' : 'false', LOGIN_COOKIE_OPTIONS);
			if (redirectTo) {
				const safe = safeRedirectPath(redirectTo, '/');
				if (safe !== '/') {
					event.cookies.set('login_redirect_to', safe, LOGIN_COOKIE_OPTIONS);
				}
			}
		} else {
			clearLoginCookies(event);
		}
		// Always the same response: never enumerate registered emails.
		return json({
			success: true,
			message: 'If this email is registered, you will receive a magic link shortly.',
			pollReady: cookiesSet
		});
	} catch {
		clearLoginCookies(event);
		return json({
			success: true,
			message: 'If this email is registered, you will receive a magic link shortly.',
			pollReady: false
		});
	}
}

async function handlePoll(event: RequestEvent, auth: ResolvedAuth): Promise<Response> {
	const transactionId = event.cookies.get('login_transaction_id');
	const clientToken = event.cookies.get('login_client_token');
	if (!transactionId) {
		return json({ status: 'expired' }, { status: 400 });
	}
	try {
		const result = await auth.client.pollStatus(transactionId, clientToken);
		if (result.code === 0 || result.success) {
			if (result.status === 'completed') {
				event.cookies.set('claim_transaction_id', transactionId, {
					...LOGIN_COOKIE_OPTIONS,
					maxAge: 60
				});
				return json({ status: 'completed', redirectTo: '/api/auth/claim' });
			}
			return json({ status: result.status === 'pending' ? 'pending' : 'expired' });
		}
		return json({ status: 'error' }, { status: 400 });
	} catch {
		return json({ status: 'error' }, { status: 502 });
	}
}

function postClaimRedirect(event: RequestEvent, runtime: Record<string, unknown>): string {
	const requested = event.cookies.get('login_redirect_to');
	event.cookies.delete('login_redirect_to', { path: '/' });
	return safeRedirectPath(
		requested,
		safeRedirectPath(envString(runtime, 'SENTINEL_POST_AUTH_REDIRECT'), '/')
	);
}

async function handleClaim(
	event: RequestEvent,
	auth: ResolvedAuth,
	method: string
): Promise<Response> {
	const transactionId = event.cookies.get('claim_transaction_id');
	const clientToken = event.cookies.get('login_client_token');
	const rememberMe = event.cookies.get('login_remember_me') === 'true';

	if (!transactionId || !clientToken) {
		if (method === 'GET') throw redirect(302, '/auth?error=no_transaction');
		return json({ success: false, error: 'No login transaction' }, { status: 400 });
	}

	try {
		const result = await auth.client.claimTokens(transactionId, clientToken);
		if ((result.code === 0 || result.success) && result.access_token && result.refresh_token) {
			const destination = postClaimRedirect(event, auth.runtime);
			if (SECURE_COOKIE) {
				setSessionCookies(event.cookies, result.access_token, result.refresh_token, rememberMe);
			} else {
				event.cookies.set(COOKIE_NAMES.ACCESS_TOKEN, result.access_token, {
					path: '/',
					httpOnly: true,
					secure: false,
					sameSite: 'lax',
					maxAge: 60 * 15
				});
				event.cookies.set(COOKIE_NAMES.REFRESH_TOKEN, result.refresh_token, {
					path: '/',
					httpOnly: true,
					secure: false,
					sameSite: 'lax',
					maxAge: rememberMe ? 60 * 60 * 24 * 7 : 60 * 60 * 2
				});
			}
			clearLoginCookies(event);
			if (method === 'GET') throw redirect(303, destination);
			return json({ success: true, redirectTo: destination });
		}
	} catch (error) {
		if (error instanceof Response) throw error;
	}
	if (method === 'GET') throw redirect(302, '/auth?error=claim_failed');
	return json({ success: false, error: 'Failed to claim session' }, { status: 400 });
}

async function handleLogout(event: RequestEvent): Promise<Response> {
	clearAuthCookies(event.cookies);
	clearLoginCookies(event);
	throw redirect(303, '/auth');
}

async function handleRefresh(event: RequestEvent, auth: ResolvedAuth): Promise<Response> {
	const refreshToken = event.cookies.get(COOKIE_NAMES.REFRESH_TOKEN);
	if (!refreshToken) return json({ success: false, error: 'No refresh token' }, { status: 401 });
	try {
		const result = await auth.client.refreshToken(refreshToken);
		if ((result.code === 0 || result.success) && result.access_token) {
			event.cookies.set(COOKIE_NAMES.ACCESS_TOKEN, result.access_token, {
				path: '/',
				httpOnly: true,
				secure: SECURE_COOKIE,
				sameSite: 'lax',
				maxAge: 60 * 15
			});
			if (result.refresh_token) {
				event.cookies.set(COOKIE_NAMES.REFRESH_TOKEN, result.refresh_token, {
					path: '/',
					httpOnly: true,
					secure: SECURE_COOKIE,
					sameSite: 'lax',
					maxAge: 60 * 60 * 24 * 7
				});
			}
			return json({ success: true });
		}
		return json({ success: false, error: 'Refresh token expired' }, { status: 401 });
	} catch {
		return json({ success: false, error: 'Refresh failed' }, { status: 502 });
	}
}

async function handleRegister(event: RequestEvent, auth: ResolvedAuth): Promise<Response> {
	let body: Record<string, unknown>;
	try {
		body = (await event.request.json()) as Record<string, unknown>;
	} catch {
		return json({ success: false, error: 'Invalid request body' }, { status: 400 });
	}
	const email = validateEmail(body.email);
	if (!email) return json({ success: false, error: 'A valid email is required' }, { status: 400 });
	const redirectContext =
		typeof body.redirectContext === 'string' ? body.redirectContext : undefined;
	try {
		await auth.client.register(email, redirectContext ? { redirectContext } : undefined);
	} catch {
		// Registration never enumerates either.
	}
	return json({
		success: true,
		message:
			'If this email is not already registered, you will receive a verification link shortly.'
	});
}

async function handleVerify(event: RequestEvent, auth: ResolvedAuth): Promise<Response> {
	let body: { token?: unknown };
	try {
		body = (await event.request.json()) as { token?: unknown };
	} catch {
		return json({ success: false, error: 'Invalid request body' }, { status: 400 });
	}
	if (typeof body.token !== 'string' || !body.token.trim()) {
		return json({ success: false, error: 'Verification token is required' }, { status: 400 });
	}
	try {
		const result = await auth.client.verifyEmail(body.token.trim());
		return json(result);
	} catch {
		return json({ success: false, error: 'Verification failed' }, { status: 502 });
	}
}

async function route(event: RequestEvent, method: 'GET' | 'POST'): Promise<Response> {
	const auth = resolveAuth(event);
	if (auth instanceof Response) return auth;
	const path = event.params.path ?? '';

	if (method === 'GET') {
		if (path === 'claim') return handleClaim(event, auth, 'GET');
		if (path === 'logout') return handleLogout(event);
		return json({ error: 'Not found' }, { status: 404 });
	}

	switch (path) {
		case 'start-login':
			return handleStartLogin(event, auth);
		case 'poll':
			return handlePoll(event, auth);
		case 'claim':
			return handleClaim(event, auth, 'POST');
		case 'logout':
			return handleLogout(event);
		case 'refresh':
			return handleRefresh(event, auth);
		case 'register':
			return handleRegister(event, auth);
		case 'verify':
			return handleVerify(event, auth);
		default:
			return json({ error: 'Not found' }, { status: 404 });
	}
}

export const GET: RequestHandler = (event) => route(event, 'GET');
export const POST: RequestHandler = (event) => route(event, 'POST');
