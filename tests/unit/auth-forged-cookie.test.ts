// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createAuthHandle } from '$lib/auth/hooks';
import { __resetJwksCacheForTests } from '@nexartis/sentinel-sdk/core';

const API_URL = 'https://dev-sentinel.ocmeregistry.com/api';
const KID = 'sentinel-test-kid';

function base64Url(bytes: Uint8Array): string {
	let binary = '';
	for (const byte of bytes) binary += String.fromCharCode(byte);
	return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/u, '');
}

function base64UrlJson(value: unknown): string {
	return base64Url(new TextEncoder().encode(JSON.stringify(value)));
}

async function generateKeyPair(): Promise<CryptoKeyPair> {
	return (await crypto.subtle.generateKey({ name: 'Ed25519' }, true, [
		'sign',
		'verify'
	])) as CryptoKeyPair;
}

async function publicJwk(publicKey: CryptoKey): Promise<Record<string, unknown>> {
	const jwk = (await crypto.subtle.exportKey('jwk', publicKey)) as Record<string, unknown>;
	return { ...jwk, kid: KID, alg: 'EdDSA', use: 'sig', key_ops: ['verify'] };
}

interface Claims {
	iss: string;
	aud: string;
	sub: string;
	email: string;
	roles?: string[];
	platform_admin?: boolean | string;
	jti: string;
	iat: number;
	exp: number;
}

function claims(overrides: Partial<Claims> = {}): Claims {
	const now = Math.floor(Date.now() / 1000);
	return {
		iss: 'nexartis',
		aud: 'nexartis',
		sub: 'operator-1',
		email: 'operator@example.com',
		roles: ['operator'],
		jti: 'jti-1',
		iat: now,
		exp: now + 3600,
		...overrides
	};
}

function header(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return { alg: 'EdDSA', kid: KID, typ: 'JWT', ...overrides };
}

async function signToken(
	privateKey: CryptoKey,
	tokenHeader: Record<string, unknown>,
	payload: Claims | Record<string, unknown>
): Promise<string> {
	const headerPart = base64UrlJson(tokenHeader);
	const payloadPart = base64UrlJson(payload);
	const signature = new Uint8Array(
		await crypto.subtle.sign('Ed25519', privateKey, new TextEncoder().encode(`${headerPart}.${payloadPart}`))
	);
	return `${headerPart}.${payloadPart}.${base64Url(signature)}`;
}

function jwksFetch(jwk: Record<string, unknown>): typeof globalThis.fetch {
	return (async () =>
		new Response(JSON.stringify({ keys: [jwk] }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		})) as unknown as typeof globalThis.fetch;
}

interface FakeOptions {
	url?: string;
	accessToken?: string;
	bearerToken?: string;
	fetchFn?: typeof globalThis.fetch;
}

function fakeEvent(options: FakeOptions = {}): { event: RequestEvent; cookieJar: Map<string, string> } {
	const cookieJar = new Map<string, string>();
	if (options.accessToken) cookieJar.set('access_token', options.accessToken);
	const url = options.url ?? 'https://studio.example/studio';
	const headers = new Headers();
	if (options.bearerToken) headers.set('authorization', `Bearer ${options.bearerToken}`);
	const event = {
		url: new URL(url),
		request: new Request(url, { headers }),
		cookies: {
			get: (name: string) => cookieJar.get(name),
			getAll: () => [...cookieJar].map(([name, value]) => ({ name, value })),
			set: (name: string, value: string) => {
				cookieJar.set(name, value);
			},
			delete: (name: string) => {
				cookieJar.delete(name);
			}
		},
		fetch: options.fetchFn ?? (async () => new Response('not found', { status: 404 })),
		platform: { env: {} },
		locals: {},
		params: {},
		route: { id: null },
		isDataRequest: false,
		isSubRequest: false,
		getClientAddress: () => '127.0.0.1',
		setHeaders: () => {}
	} as unknown as RequestEvent;
	return { event, cookieJar };
}

async function runHandle(
	jwksUrl: string,
	options: FakeOptions
): Promise<{ response: Response; locals: App.Locals }> {
	__resetJwksCacheForTests();
	const handle = createAuthHandle({
		apiUrl: API_URL,
		jwksUrl,
		baseUrl: 'https://studio.example'
	});
	const { event } = fakeEvent(options);
	const response = await handle({
		event,
		resolve: async () => new Response('page', { status: 200 })
	});
	return { response, locals: event.locals as App.Locals };
}

describe('auth handle rejects forged session cookies', () => {
	beforeEach(() => {
		__resetJwksCacheForTests();
	});

	it('accepts a real Ed25519-signed token (positive control)', async () => {
		const pair = await generateKeyPair();
		const token = await signToken(pair.privateKey, header(), claims());
		const { response, locals } = await runHandle('https://auth.test/positive/jwks.json', {
			accessToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(response.status).toBe(200);
		expect(locals.user?.isAuthenticated).toBe(true);
		expect(locals.user?.email).toBe('operator@example.com');
		expect(locals.user?.roles).toEqual(['operator']);
		expect(locals.accessToken).toBe(token);
		expect(locals.authSource).toBe('session-cookie');
	});

	it('rejects a tampered payload that escalates roles to owner', async () => {
		const pair = await generateKeyPair();
		const headerPart = base64UrlJson(header());
		const signedPayloadPart = base64UrlJson(claims());
		const signature = new Uint8Array(
			await crypto.subtle.sign(
				'Ed25519',
				pair.privateKey,
				new TextEncoder().encode(`${headerPart}.${signedPayloadPart}`)
			)
		);
		const tamperedPayloadPart = base64UrlJson(claims({ roles: ['owner'] }));
		const token = `${headerPart}.${tamperedPayloadPart}.${base64Url(signature)}`;

		const { response, locals } = await runHandle('https://auth.test/tampered/jwks.json', {
			url: 'https://studio.example/api/projects',
			accessToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(locals.user).toBeNull();
		expect(response.status).toBe(401);
	});

	it('rejects a token signed by a foreign key that reuses the same kid', async () => {
		const trusted = await generateKeyPair();
		const foreign = await generateKeyPair();
		const token = await signToken(foreign.privateKey, header(), claims());
		const { response, locals } = await runHandle('https://auth.test/foreign/jwks.json', {
			url: 'https://studio.example/api/projects',
			accessToken: token,
			fetchFn: jwksFetch(await publicJwk(trusted.publicKey))
		});
		expect(locals.user).toBeNull();
		expect(response.status).toBe(401);
	});

	it('rejects alg:none', async () => {
		const pair = await generateKeyPair();
		const token = `${base64UrlJson(header({ alg: 'none' }))}.${base64UrlJson(claims())}.`;
		const { response, locals } = await runHandle('https://auth.test/none/jwks.json', {
			url: 'https://studio.example/api/projects',
			accessToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(locals.user).toBeNull();
		expect(response.status).toBe(401);
	});

	it('rejects HS256 (a symmetric algorithm can never be verified from JWKS)', async () => {
		const pair = await generateKeyPair();
		const token = `${base64UrlJson(header({ alg: 'HS256' }))}.${base64UrlJson(claims())}.c2lnbmF0dXJl`;
		const { response, locals } = await runHandle('https://auth.test/hs256/jwks.json', {
			url: 'https://studio.example/api/projects',
			accessToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(locals.user).toBeNull();
		expect(response.status).toBe(401);
	});

	it('rejects truncated and opaque tokens', async () => {
		const pair = await generateKeyPair();
		const jwk = await publicJwk(pair.publicKey);
		for (const [index, token] of ['a-b-c.d-e-f', 'opaque-token'].entries()) {
			const { response, locals } = await runHandle(`https://auth.test/opaque-${index}/jwks.json`, {
				url: 'https://studio.example/api/projects',
				accessToken: token,
				fetchFn: jwksFetch(jwk)
			});
			expect(locals.user).toBeNull();
			expect(response.status).toBe(401);
		}
	});

	it('returns 401 JSON for an unauthenticated API path, never a 302', async () => {
		const { response } = await runHandle('https://auth.test/api/jwks.json', {
			url: 'https://studio.example/api/projects'
		});
		expect(response.status).toBe(401);
		expect(response.headers.get('content-type')).toContain('application/json');
		expect(response.headers.get('location')).toBeNull();
	});

	it('leaves a page usable signed out (no app-wide page gate)', async () => {
		const { response, locals } = await runHandle('https://auth.test/page/jwks.json', {
			url: 'https://studio.example/studio'
		});
		expect(response.status).toBe(200);
		expect(locals.user).toBeNull();
	});

	it('authenticates a verified bearer token with authSource=bearer', async () => {
		const pair = await generateKeyPair();
		const token = await signToken(pair.privateKey, header(), claims());
		const { response, locals } = await runHandle('https://auth.test/bearer/jwks.json', {
			url: 'https://studio.example/api/projects',
			bearerToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(response.status).toBe(200);
		expect(locals.user?.isAuthenticated).toBe(true);
		expect(locals.authSource).toBe('bearer');
	});

	it('rejects a forged bearer token on an API path', async () => {
		const trusted = await generateKeyPair();
		const foreign = await generateKeyPair();
		const token = await signToken(foreign.privateKey, header(), claims());
		const { response, locals } = await runHandle('https://auth.test/bearer-forged/jwks.json', {
			url: 'https://studio.example/api/projects',
			bearerToken: token,
			fetchFn: jwksFetch(await publicJwk(trusted.publicKey))
		});
		expect(locals.user).toBeNull();
		expect(response.status).toBe(401);
	});

	it('maps bearer platform_admin=true and normalizes roles to lowercase', async () => {
		const pair = await generateKeyPair();
		const payload: Record<string, unknown> = {
			...claims({ roles: [' Showrunner ', 'OWNER', 'owner', '  '] }),
			platform_admin: true
		};
		const token = await signToken(pair.privateKey, header(), payload);
		const { response, locals } = await runHandle('https://auth.test/bearer-admin/jwks.json', {
			url: 'https://studio.example/api/projects',
			bearerToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(response.status).toBe(200);
		expect(locals.authSource).toBe('bearer');
		expect(locals.user?.platformAdmin).toBe(true);
		expect(locals.user?.roles).toEqual(['showrunner', 'owner', 'admin']);
	});

	it('maps bearer platform_admin=true when roles claim is omitted', async () => {
		const pair = await generateKeyPair();
		const base = claims();
		const payload: Record<string, unknown> = {
			iss: base.iss,
			aud: base.aud,
			sub: base.sub,
			email: base.email,
			jti: base.jti,
			iat: base.iat,
			exp: base.exp,
			platform_admin: true
		};
		const token = await signToken(pair.privateKey, header(), payload);
		const { response, locals } = await runHandle('https://auth.test/bearer-admin-only/jwks.json', {
			url: 'https://studio.example/api/projects',
			bearerToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(response.status).toBe(200);
		expect(locals.authSource).toBe('bearer');
		expect(locals.user?.platformAdmin).toBe(true);
		expect(locals.user?.roles).toEqual(['admin']);
	});

	it('rejects bearer token with non-boolean platform_admin fail-closed', async () => {
		const pair = await generateKeyPair();
		const token = await signToken(
			pair.privateKey,
			header(),
			claims({ roles: ['operator'], platform_admin: 'true' })
		);
		const { response, locals } = await runHandle('https://auth.test/bearer-bad-admin/jwks.json', {
			url: 'https://studio.example/api/projects',
			bearerToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(locals.user).toBeNull();
		expect(response.status).toBe(401);
	});

	it('normalizes session-cookie roles to lowercase and propagates platformAdmin', async () => {
		const pair = await generateKeyPair();
		const token = await signToken(
			pair.privateKey,
			header(),
			claims({ roles: [' OWNER ', 'Showrunner'], platform_admin: true })
		);
		const { response, locals } = await runHandle('https://auth.test/cookie-admin/jwks.json', {
			url: 'https://studio.example/api/projects',
			accessToken: token,
			fetchFn: jwksFetch(await publicJwk(pair.publicKey))
		});
		expect(response.status).toBe(200);
		expect(locals.authSource).toBe('session-cookie');
		expect(locals.user?.platformAdmin).toBe(true);
		expect(locals.user?.roles).toEqual(['owner', 'showrunner', 'admin']);
	});
});
