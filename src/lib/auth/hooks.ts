// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { RequestEvent } from '@sveltejs/kit';
import type { Handle } from '@sveltejs/kit/hooks';
import {
	createSentinelHandle,
	setSessionCookies,
	clearAuthCookies,
	COOKIE_NAMES,
	COOKIE_OPTIONS
} from '@nexartis/sentinel-sdk/sveltekit';
import { createJwksVerifier, type SentinelHandleOptions } from '@nexartis/sentinel-sdk/core';

export { createSentinelHandle, setSessionCookies, clearAuthCookies, COOKIE_NAMES, COOKIE_OPTIONS };
export type { SentinelHandleOptions };

/** How the request proved its identity. */
export type AuthSource = 'bearer' | 'session-cookie' | 'test';

export interface AuthHandleOptions {
	apiUrl: string;
	jwksUrl: string;
	baseUrl: string;
	/**
	 * Gate authenticated API routes with a 401 JSON response (never a 302 to a
	 * login page). Pages are deliberately not gated: the local-first stations
	 * stay usable signed out. Defaults to true.
	 */
	protectedApi?: boolean;
	logger?: SentinelHandleOptions['logger'];
}

/**
 * API paths that require an authenticated principal in a cloud deployment.
 * The auth endpoints themselves must stay public (that is how a session is
 * obtained), and health is a liveness probe.
 */
export function isProtectedApiPath(pathname: string): boolean {
	if (!pathname.startsWith('/api/')) return false;
	if (pathname === '/api/auth' || pathname.startsWith('/api/auth/')) return false;
	if (pathname === '/api/health' || pathname.startsWith('/api/health/')) return false;
	// These routes own their classified refusals (and the env switch must work
	// while signed out so the operator can reach another plane's login).
	if (pathname === '/api/studio-env') return false;
	if (pathname === '/api/showrunners' || pathname.startsWith('/api/showrunners/')) return false;
	if (pathname === '/api/showrunner/binding') return false;
	if (pathname === '/api/showrunner/command') return false;
	return true;
}

function bearerToken(request: Request): string | null {
	const header = request.headers.get('authorization');
	if (!header) return null;
	const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
	return match ? match[1].trim() : null;
}

function unauthorizedJson(): Response {
	return new Response(JSON.stringify({ error: 'unauthorized' }), {
		status: 401,
		headers: { 'content-type': 'application/json' }
	});
}

type AuthLocals = App.Locals & { authSource?: AuthSource };

function normalizeRoles(rawRoles: unknown, platformAdmin: boolean): string[] {
	const roles: string[] = [];
	const seen = new Set<string>();
	if (Array.isArray(rawRoles)) {
		for (const entry of rawRoles) {
			if (typeof entry !== 'string') continue;
			const normalized = entry.trim().toLowerCase();
			if (normalized && !seen.has(normalized)) {
				seen.add(normalized);
				roles.push(normalized);
			}
		}
	}
	if (platformAdmin && !seen.has('admin')) {
		roles.push('admin');
	}
	return roles;
}

function buildVerifiedUser(payload: {
	sub: string;
	email: string;
	roles?: unknown;
	platform_admin?: unknown;
}): NonNullable<App.Locals['user']> | null {
	if (
		'platform_admin' in payload &&
		payload.platform_admin !== undefined &&
		typeof payload.platform_admin !== 'boolean'
	) {
		return null;
	}
	const platformAdmin = payload.platform_admin === true;
	return {
		isAuthenticated: true,
		id: payload.sub,
		email: payload.email,
		roles: normalizeRoles(payload.roles, platformAdmin),
		platformAdmin
	};
}

/**
 * Builds the Sentinel auth handle for ONE request.
 *
 * `apiUrl`/`jwksUrl` are explicit and come from the resolved remote plane, so
 * the same deployment can serve both a dev and a prod session without ever
 * reading `event.platform.env` for auth hosts. The SDK handle is constructed
 * per request for exactly that reason; no module singleton is shared.
 */
export function createAuthHandle(options: AuthHandleOptions): Handle {
	return async ({ event, resolve }) => {
		const locals = event.locals as AuthLocals;
		const bearer = bearerToken(event.request);

		if (bearer) {
			const verifier = createJwksVerifier({
				jwksUrl: options.jwksUrl,
				fetchFn: event.fetch
			});
			const outcome = await verifier.verify(bearer);
			if (outcome.status === 'valid') {
				const user = buildVerifiedUser(outcome.payload);
				if (user) {
					locals.user = user;
					locals.accessToken = bearer;
					locals.authSource = 'bearer';
					return resolve(event);
				}
			}
			// A stale/invalid bearer is not proof of anything; fall through to the
			// cookie session so a working session is not broken by a bad header.
		}

		const sentinelHandle = createSentinelHandle({
			apiUrl: options.apiUrl,
			jwksUrl: options.jwksUrl,
			baseUrl: options.baseUrl,
			logger: options.logger
		});

		return sentinelHandle({
			event,
			resolve: async (innerEvent: RequestEvent) => {
				const innerLocals = innerEvent.locals as AuthLocals;
				if (innerLocals.user) {
					const platformAdmin = innerLocals.user.platformAdmin === true;
					innerLocals.user = {
						...innerLocals.user,
						roles: normalizeRoles(innerLocals.user.roles, platformAdmin),
						platformAdmin
					};
					innerLocals.authSource = 'session-cookie';
				} else if (options.protectedApi !== false && isProtectedApiPath(innerEvent.url.pathname)) {
					return unauthorizedJson();
				}
				return resolve(innerEvent);
			}
		});
	};
}
