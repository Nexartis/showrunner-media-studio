// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Three-plane auth/env harness — deterministic, no credentials, no live issuers.
 *
 * Topology (four processes, one shared stub):
 *
 *   project "local"  -> vite dev :5176   ENVIRONMENT=local      MEDIA_STUDIO_RUNTIME=local
 *   project "dev"    -> vite dev :5186   ENVIRONMENT=dev        MEDIA_STUDIO_RUNTIME=cloudflare
 *   project "prod"   -> vite dev :5187   ENVIRONMENT=prod       MEDIA_STUDIO_RUNTIME=cloudflare
 *   stub             -> node :5190       /dev/* and /prod/* plane roots (tests/harness/remote-planes.mjs)
 *
 * How the stub is started: it is the FIRST entry of the `webServer` array, not a
 * `globalSetup`. Playwright starts webServer plugins BEFORE globalSetups, so a
 * setup-phase port probe would always see the stub already bound; running it as
 * a webServer also gives it readiness polling and deterministic teardown.
 *
 * Port free-check: every server uses `reuseExistingServer: false`, the Vite
 * servers use `--strictPort`, and the stub exits with `port_in_use` on
 * EADDRINUSE. A busy port is a loud startup failure, never a silent rebind.
 *
 * Why `CLOUDFLARE_ENV` is present beside the per-server env:
 * in `vite dev` the Cloudflare adapter emulates `event.platform.env` from
 * `wrangler.jsonc` (`getPlatformProxy`), and `hooks.server.ts` composes
 * `{ ...$env/dynamic/private, ...event.platform.env }` — so the platform layer
 * wins. `CLOUDFLARE_ENV=dev|prod` selects the matching wrangler environment,
 * which is what makes the dev/prod servers actually resolve to dev/prod.
 *
 * Why the loopback Sentinel / RIC / Showrunner values are inert today:
 * they are carried in `$env/dynamic/private` exactly as the harness contract
 * specifies, but the platform layer shadows them, and `studio-env.ts` refuses
 * non-https / non-allowlisted origins. The stub is therefore exercised at the
 * plane boundary by the spec's direct requests; when the test-only plane
 * allowance lands, the app will reach the same stub through this env with no
 * config change here. Documented, not hidden.
 */
import { defineConfig, devices } from '@playwright/test';

const STUB_ORIGIN = 'http://127.0.0.1:5190';
const LOCAL_ORIGIN = 'http://127.0.0.1:5176';
const DEV_ORIGIN = 'http://127.0.0.1:5186';
const PROD_ORIGIN = 'http://127.0.0.1:5187';

const VITE = 'pnpm exec vite dev --host 127.0.0.1';

/**
 * The remote-plane env for a cloud plane. Values are the harness contract:
 * every remote host points at the loopback stub's plane root.
 * @param {'dev' | 'prod'} plane
 * @param {string} origin
 * @param {string} tenantRef
 */
function cloudPlaneEnv(plane, origin, tenantRef) {
	return {
		CLOUDFLARE_ENV: plane,
		ENVIRONMENT: plane,
		MEDIA_STUDIO_RUNTIME: 'cloudflare',
		MEDIA_STUDIO_TENANT_REF: tenantRef,
		VITE_BASE_URL: origin,
		SENTINEL_API_URL: `${STUB_ORIGIN}/${plane}`,
		SENTINEL_JWKS_URL: `${STUB_ORIGIN}/${plane}/.well-known/jwks.json`,
		RIC_GATEWAY_URL: `${STUB_ORIGIN}/${plane}/gateway`,
		SHOWRUNNER_BASE_URL: `${STUB_ORIGIN}/${plane}/showrunner`
	};
}

export default defineConfig({
	testDir: './e2e',
	// This config owns ONE spec set; the default config still owns the rest.
	testMatch: /(auth-harness|auth-env-states)\.spec\.ts/u,
	fullyParallel: false,
	workers: 1,
	retries: 0,
	failOnFlakyTests: true,
	expect: { timeout: 10_000 },
	reporter: 'list',
	use: { trace: 'retain-on-failure' },
	webServer: [
		{
			command: 'node tests/harness/remote-planes.mjs',
			url: `${STUB_ORIGIN}/dev/.well-known/jwks.json`,
			reuseExistingServer: false,
			timeout: 30_000
		},
		{
			command: `${VITE} --port 5176 --strictPort`,
			url: `${LOCAL_ORIGIN}/api/health`,
			reuseExistingServer: false,
			timeout: 120_000,
			env: {
				ENVIRONMENT: 'local',
				MEDIA_STUDIO_RUNTIME: 'local',
				MEDIA_STUDIO_TENANT_REF: 'local-musicvideoshow',
				VITE_BASE_URL: LOCAL_ORIGIN
			}
		},
		{
			command: `${VITE} --port 5186 --strictPort`,
			url: `${DEV_ORIGIN}/api/health`,
			reuseExistingServer: false,
			timeout: 120_000,
			env: cloudPlaneEnv('dev', DEV_ORIGIN, 'aimvs-dev')
		},
		{
			command: `${VITE} --port 5187 --strictPort`,
			url: `${PROD_ORIGIN}/api/health`,
			reuseExistingServer: false,
			timeout: 120_000,
			env: cloudPlaneEnv('prod', PROD_ORIGIN, 'aimvs')
		}
	],
	projects: [
		{
			name: 'local',
			use: { ...devices['Desktop Chrome'], baseURL: LOCAL_ORIGIN }
		},
		{
			name: 'dev',
			use: { ...devices['Desktop Chrome'], baseURL: DEV_ORIGIN }
		},
		{
			name: 'prod',
			use: { ...devices['Desktop Chrome'], baseURL: PROD_ORIGIN }
		}
	]
});
