// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Three-plane auth/env harness smoke suite.
 *
 * Runs ONLY under `playwright.auth.config.ts` (projects: local, dev, prod).
 * Under the default `playwright.config.ts` every test here is skipped, so
 * `pnpm run test:e2e` keeps its existing behaviour and test set.
 *
 * Asserted here (smoke, no credentials, no live issuers):
 *   - the resolved plane answers `/api/health`;
 *   - the cloud planes refuse a bearerless API call with a JSON 401, never a
 *     302-to-HTML login redirect;
 *   - dev and prod share one `kid` but sign with different keys, so a
 *     dev-minted token is refused by the prod session-binding route and
 *     accepted by dev (and the reverse);
 *   - the membership fixtures are member / non-member / owner-fallback;
 *   - the stub never records the Authorization value, only its presence.
 *
 * The full UI state matrix (catalog/provenance/switcher) lands with the UI
 * lane; this file is the deterministic transport proof it builds on.
 */
import { expect, test, type TestInfo } from '@playwright/test';
import {
	MEMBER_EMAIL,
	OUTSIDER_EMAIL,
	OWNER_EMAIL,
	PLANE_KID,
	PLANES,
	createToken,
	jwksFor,
	verifyJwt
} from '../tests/harness/ed25519.mjs';

const STUB_ORIGIN = 'http://127.0.0.1:5190';
const HARNESS_PROJECTS = ['local', 'dev', 'prod'] as const;
type HarnessPlane = (typeof HARNESS_PROJECTS)[number];

function isHarnessProject(testInfo: TestInfo): boolean {
	return HARNESS_PROJECTS.some((candidate) => candidate === testInfo.project.name);
}

function harnessPlane(testInfo: TestInfo): HarnessPlane {
	test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
	return HARNESS_PROJECTS.find((candidate) => candidate === testInfo.project.name) ?? 'local';
}

function bearer(token: string): Record<string, string> {
	return { authorization: `Bearer ${token}` };
}

test.describe('three-plane auth harness', () => {
	test.beforeEach(async ({ request }, testInfo) => {
		// Guard before touching the stub: under the default Playwright config the
		// stub is not running, and this suite must stay green there.
		test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
		const reset = await request.post(`${STUB_ORIGIN}/__control/reset`);
		expect(reset.ok()).toBeTruthy();
	});

	test('the resolved plane answers /api/health', async ({ request }, testInfo) => {
		const plane = harnessPlane(testInfo);
		const response = await request.get('/api/health');

		expect(response.status()).toBe(200);
		const body = await response.json();
		expect(body.ok).toBe(true);
		expect(body.data.service).toBe('musicvideoshow-media-studio');
		expect(body.data.environment).toBe(plane);
		expect(body.data.runtime).toBe(plane === 'local' ? 'local' : 'cloudflare');
	});

	test('cloud APIs refuse a bearerless request with JSON 401, never a redirect', async ({
		request
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar is the synthetic-operator path');

		const response = await request.get('/api/showrunners', { maxRedirects: 0 });

		expect(response.status()).toBe(401);
		expect(response.status()).not.toBe(302);
		expect(response.headers()['content-type']).toContain('application/json');
		expect(response.headers().location).toBeUndefined();

		const raw = await response.text();
		expect(raw.trimStart().startsWith('<')).toBe(false);
		expect(JSON.parse(raw)).toMatchObject({ error: 'authentication_required' });
	});

	test('plane keys are separated even though the kid is shared', async ({ request }, testInfo) => {
		test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
		const devToken = createToken('dev', MEMBER_EMAIL);
		const prodToken = createToken('prod', MEMBER_EMAIL);

		// Same kid, different key material: the sharp cross-env case.
		expect(jwksFor('dev').keys[0].kid).toBe(PLANE_KID);
		expect(jwksFor('prod').keys[0].kid).toBe(PLANE_KID);
		expect(jwksFor('dev').keys[0].x).not.toBe(jwksFor('prod').keys[0].x);

		// Local verification mirrors the receiver.
		expect(verifyJwt('dev', devToken).valid).toBe(true);
		expect(verifyJwt('prod', devToken).valid).toBe(false);
		expect(verifyJwt('prod', prodToken).valid).toBe(true);
		expect(verifyJwt('dev', prodToken).valid).toBe(false);

		const devAccept = await request.get(`${STUB_ORIGIN}/dev/showrunner/api/session-binding`, {
			headers: bearer(devToken)
		});
		expect(devAccept.status()).toBe(200);
		expect((await devAccept.json()).membershipStatus).toBe('active');
		expect(devAccept.headers()['cache-control']).toContain('no-store');

		const prodRefuse = await request.get(`${STUB_ORIGIN}/prod/showrunner/api/session-binding`, {
			headers: bearer(devToken)
		});
		expect(prodRefuse.status()).toBe(401);
		expect(await prodRefuse.json()).toMatchObject({
			error: 'unauthorized',
			reason: 'signature_invalid'
		});

		const prodAccept = await request.get(`${STUB_ORIGIN}/prod/showrunner/api/session-binding`, {
			headers: bearer(prodToken)
		});
		expect(prodAccept.status()).toBe(200);

		const devRefuse = await request.get(`${STUB_ORIGIN}/dev/showrunner/api/session-binding`, {
			headers: bearer(prodToken)
		});
		expect(devRefuse.status()).toBe(401);
	});

	test('session binding reports member, non-member and owner-fallback honestly', async ({
		request
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote plane');
		const bindingUrl = `${STUB_ORIGIN}/${plane}/showrunner/api/session-binding`;

		const member = await request.get(bindingUrl, {
			headers: bearer(createToken(plane, MEMBER_EMAIL))
		});
		expect(member.status()).toBe(200);
		expect(await member.json()).toMatchObject({
			authenticated: true,
			membershipStatus: 'active',
			ownerFallback: false,
			role: 'member',
			siteDid: plane === 'dev' ? 'did:showrunner:aimvs-dev' : 'did:showrunner:aimvs'
		});

		const outsider = await request.get(bindingUrl, {
			headers: bearer(createToken(plane, OUTSIDER_EMAIL))
		});
		expect(outsider.status()).toBe(200);
		expect(await outsider.json()).toMatchObject({
			authenticated: true,
			membershipStatus: 'none',
			ownerFallback: false
		});

		// Owner fallback is never rendered as membership.
		const owner = await request.get(bindingUrl, {
			headers: bearer(createToken(plane, OWNER_EMAIL))
		});
		expect(owner.status()).toBe(200);
		expect(await owner.json()).toMatchObject({
			authenticated: true,
			membershipStatus: 'active',
			ownerFallback: true,
			role: 'owner'
		});

		const anonymous = await request.get(bindingUrl);
		expect(anonymous.status()).toBe(401);
		expect(anonymous.headers()['www-authenticate']).toBe('Bearer');
	});

	test('sentinel auth routes mint a plane-signed token with the exact claim shape', async ({
		request
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar never calls Sentinel');

		const startLogin = await request.post(`${STUB_ORIGIN}/${plane}/api/auth/start-login`, {
			data: { email: MEMBER_EMAIL }
		});
		expect(startLogin.status()).toBe(200);
		const started = await startLogin.json();
		expect(started.success).toBe(true);
		expect(typeof started.transactionId).toBe('string');

		const poll = await request.post(`${STUB_ORIGIN}/${plane}/sentinel/auth/poll`, {
			data: { transactionId: started.transactionId }
		});
		expect(poll.status()).toBe(200);
		expect(await poll.json()).toMatchObject({ success: true, status: 'completed' });

		const claim = await request.post(`${STUB_ORIGIN}/${plane}/api/auth/claim`, {
			data: { email: MEMBER_EMAIL, transactionId: started.transactionId }
		});
		expect(claim.status()).toBe(200);
		const claimed = await claim.json();
		expect(typeof claimed.access_token).toBe('string');

		const validated = await request.post(`${STUB_ORIGIN}/${plane}/api/auth/validate`, {
			data: { token: claimed.access_token }
		});
		expect(validated.status()).toBe(200);
		const validation = await validated.json();
		expect(validation.valid).toBe(true);
		expect(validation.claims).toMatchObject({
			iss: 'nexartis',
			aud: 'nexartis',
			email: MEMBER_EMAIL
		});
		expect(Array.isArray(validation.claims.roles)).toBe(true);
		expect(typeof validation.claims.jti).toBe('string');
		expect(validation.claims.exp).toBeGreaterThan(validation.claims.iat);

		// The claimed token is a real plane token: accepted by its plane only.
		const binding = await request.get(`${STUB_ORIGIN}/${plane}/showrunner/api/session-binding`, {
			headers: bearer(claimed.access_token)
		});
		expect(binding.status()).toBe(200);
		const otherPlane = PLANES.find((candidate) => candidate !== plane);
		expect(verifyJwt(otherPlane ?? 'dev', claimed.access_token).valid).toBe(false);
	});

	test('the stub records authorization presence and never the token value', async ({
		request
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'source-plane stub check');

		const token = createToken(plane, MEMBER_EMAIL);
		const binding = await request.get(`${STUB_ORIGIN}/${plane}/showrunner/api/session-binding`, {
			headers: bearer(token)
		});
		expect(binding.status()).toBe(200);
		await request.get(`${STUB_ORIGIN}/${plane}/gateway/api/showrunners`);

		const logResponse = await request.get(`${STUB_ORIGIN}/__control/requests`);
		expect(logResponse.status()).toBe(200);
		const log = await logResponse.json();
		expect(Array.isArray(log.requests)).toBe(true);

		const bindingRow = log.requests.find(
			(/** @type {{ path: string }} */ row) =>
				row.path === `/${plane}/showrunner/api/session-binding`
		);
		expect(bindingRow).toMatchObject({ method: 'GET', status: 200, hadAuthorization: true });
		const catalogRow = log.requests.find(
			(/** @type {{ path: string }} */ row) => row.path === `/${plane}/gateway/api/showrunners`
		);
		expect(catalogRow).toMatchObject({ method: 'GET', status: 200, hadAuthorization: false });

		for (const row of log.requests) {
			expect(typeof row.hadAuthorization).toBe('boolean');
			expect(row).not.toHaveProperty('authorization');
			expect(row).not.toHaveProperty('headers');
		}
		const serialised = JSON.stringify(log);
		expect(serialised).not.toContain(token);
		expect(serialised).not.toContain(token.split('.')[2]);
	});

	test('each plane serves its own JWKS under the shared kid', async ({ request }, testInfo) => {
		test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
		const dev = await (await request.get(`${STUB_ORIGIN}/dev/.well-known/jwks.json`)).json();
		const prod = await (await request.get(`${STUB_ORIGIN}/prod/.well-known/jwks.json`)).json();

		for (const document of [dev, prod]) {
			expect(document.keys).toHaveLength(1);
			expect(document.keys[0]).toMatchObject({
				kty: 'OKP',
				crv: 'Ed25519',
				use: 'sig',
				alg: 'EdDSA',
				kid: PLANE_KID
			});
			expect(typeof document.keys[0].x).toBe('string');
		}
		expect(dev.keys[0].x).not.toBe(prod.keys[0].x);
	});

	test('the catalog fixtures differ per plane', async ({ request }, testInfo) => {
		test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
		const dev = await (await request.get(`${STUB_ORIGIN}/dev/gateway/api/showrunners`)).json();
		const prod = await (await request.get(`${STUB_ORIGIN}/prod/gateway/api/showrunners`)).json();

		const dids = (body: { data?: { showrunners?: Array<{ did: string }> } }) =>
			(body.data?.showrunners ?? []).map((row) => row.did);
		expect(dids(dev).length).toBeGreaterThan(0);
		expect(dids(prod).length).toBeGreaterThan(0);
		expect(dids(dev)).not.toEqual(dids(prod));
	});

	test('a control scenario overrides one plane without touching the other', async ({
		request
	}, testInfo) => {
		test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
		const applied = await request.post(`${STUB_ORIGIN}/__control/scenario`, {
			data: {
				plane: 'dev',
				path: '/gateway/api/showrunners',
				status: 503,
				body: { error: 'upstream_unavailable' }
			}
		});
		expect(applied.status()).toBe(200);

		const forced = await request.get(`${STUB_ORIGIN}/dev/gateway/api/showrunners`);
		expect(forced.status()).toBe(503);
		expect(await forced.json()).toMatchObject({ error: 'upstream_unavailable' });

		const untouched = await request.get(`${STUB_ORIGIN}/prod/gateway/api/showrunners`);
		expect(untouched.status()).toBe(200);
	});
});
