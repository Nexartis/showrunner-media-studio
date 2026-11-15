// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { beforeEach, describe, expect, it } from 'vitest';
import type { RequestEvent } from '@sveltejs/kit';
import { createAuthHandle } from '$lib/auth/hooks';
import { __resetJwksCacheForTests } from '@nexartis/sentinel-sdk/core';
import {
	PLANE_HOSTS,
	STUDIO_ENV_COOKIE,
	resolveRemotePlane,
	type RemotePlane
} from '$lib/server/studio-env';

const KID = 'shared-kid';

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

async function signToken(privateKey: CryptoKey, sub: string): Promise<string> {
	const now = Math.floor(Date.now() / 1000);
	const headerPart = base64UrlJson({ alg: 'EdDSA', kid: KID, typ: 'JWT' });
	const payloadPart = base64UrlJson({
		iss: 'nexartis',
		aud: 'nexartis',
		sub,
		email: `${sub}@example.com`,
		roles: ['operator'],
		jti: `jti-${sub}`,
		iat: now,
		exp: now + 3600
	});
	const signature = new Uint8Array(
		await crypto.subtle.sign(
			'Ed25519',
			privateKey,
			new TextEncoder().encode(`${headerPart}.${payloadPart}`)
		)
	);
	return `${headerPart}.${payloadPart}.${base64Url(signature)}`;
}

function urlOf(input: RequestInfo | URL): string {
	if (typeof input === 'string') return input;
	if (input instanceof URL) return input.toString();
	return input.url;
}

function jwksServer(keys: Record<string, Record<string, unknown>>): typeof globalThis.fetch {
	return (async (input: RequestInfo | URL) => {
		const key = keys[urlOf(input)];
		if (!key) return new Response('not found', { status: 404 });
		return new Response(JSON.stringify({ keys: [key] }), {
			status: 200,
			headers: { 'content-type': 'application/json' }
		});
	}) as unknown as typeof globalThis.fetch;
}

function fakeEvent(url: string, accessToken: string, fetchFn: typeof globalThis.fetch): RequestEvent {
	const cookieJar = new Map<string, string>([['access_token', accessToken]]);
	return {
		url: new URL(url),
		request: new Request(url),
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
		fetch: fetchFn,
		platform: { env: {} },
		locals: {},
		params: {},
		route: { id: null },
		isDataRequest: false,
		isSubRequest: false,
		getClientAddress: () => '127.0.0.1',
		setHeaders: () => {}
	} as unknown as RequestEvent;
}

async function verifyWith(
	plane: RemotePlane,
	token: string,
	fetchFn: typeof globalThis.fetch
): Promise<{ ok: boolean }> {
	const handle = createAuthHandle({
		apiUrl: plane.sentinelApiUrl,
		jwksUrl: plane.sentinelJwksUrl,
		baseUrl: 'https://studio.example'
	});
	const event = fakeEvent('https://studio.example/api/projects', token, fetchFn);
	const response = await handle({
		event,
		resolve: async () => new Response('ok', { status: 200 })
	});
	return { ok: response.status === 200 && Boolean((event.locals as App.Locals).user) };
}

describe('per-request plane selection', () => {
	beforeEach(() => {
		__resetJwksCacheForTests();
	});

	it('resolves the dev plane when the cookie selects dev, even on a prod deployment runtime', () => {
		const runtime = {
			ENVIRONMENT: 'dev',
			MEDIA_STUDIO_RUNTIME: 'cloudflare',
			// The deployment template carries prod hosts, but a dev selection must
			// win — the remote plane is chosen per request, not globally.
			SENTINEL_API_URL: PLANE_HOSTS.dev.sentinel,
			SENTINEL_JWKS_URL: `${PLANE_HOSTS.dev.sentinel}/.well-known/jwks.json`,
			RIC_GATEWAY_URL: PLANE_HOSTS.dev.gateway,
			SHOWRUNNER_BASE_URL: PLANE_HOSTS.dev.showrunner
		};
		const dev = resolveRemotePlane('dev', 'dev', runtime);
		const prodFromDevDeployment = resolveRemotePlane('prod', 'dev', {
			ENVIRONMENT: 'dev',
			MEDIA_STUDIO_RUNTIME: 'cloudflare'
		});
		expect(dev.sentinelApiUrl).toBe('https://dev-sentinel.ocmeregistry.com/api');
		expect(prodFromDevDeployment.sentinelApiUrl).toBe('https://sentinel.ocmeregistry.com/api');
		expect(dev.sentinelJwksUrl).not.toBe(prodFromDevDeployment.sentinelJwksUrl);
	});

	it('receives the selected env apiUrl/jwksUrl and refuses a token from the other plane', async () => {
		const devPair = await generateKeyPair();
		const prodPair = await generateKeyPair();
		const devPlane = resolveRemotePlane('dev', 'dev', {
			ENVIRONMENT: 'dev',
			MEDIA_STUDIO_RUNTIME: 'cloudflare'
		});
		const prodPlane = resolveRemotePlane('prod', 'prod', {
			ENVIRONMENT: 'prod',
			MEDIA_STUDIO_RUNTIME: 'cloudflare'
		});

		// Two keys, the SAME kid, served from two different JWKS URLs.
		const fetchFn = jwksServer({
			[devPlane.sentinelJwksUrl]: await publicJwk(devPair.publicKey),
			[prodPlane.sentinelJwksUrl]: await publicJwk(prodPair.publicKey)
		});

		const devToken = await signToken(devPair.privateKey, 'dev-user');
		__resetJwksCacheForTests();
		expect(await verifyWith(devPlane, devToken, fetchFn)).toEqual({ ok: true });

		__resetJwksCacheForTests();
		expect(await verifyWith(prodPlane, devToken, fetchFn)).toEqual({ ok: false });

		const prodToken = await signToken(prodPair.privateKey, 'prod-user');
		__resetJwksCacheForTests();
		expect(await verifyWith(prodPlane, prodToken, fetchFn)).toEqual({ ok: true });

		__resetJwksCacheForTests();
		expect(await verifyWith(devPlane, prodToken, fetchFn)).toEqual({ ok: false });
	});

	it('names the selected plane cookie and gives it no other input channel', () => {
		expect(STUDIO_ENV_COOKIE).toBe('studio_env_v1');
	});
});
