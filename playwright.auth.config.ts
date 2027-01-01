// SPDX-License-Identifier: MIT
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
 * Each Vite process selects its deployment environment through its own env
 * and, for cloud planes, `CLOUDFLARE_ENV`. `MEDIA_STUDIO_AUTH_HARNESS_PLANE`
 * also selects an isolated SvelteKit output directory in studio.config.ts.
 * SvelteKit writes development env values into generated modules, so sharing
 * those files lets the last server startup overwrite the other planes.
 *
 * The loopback Sentinel / RIC / Showrunner values reach the shared stub through
 * studio-env.ts's existing import.meta.env.DEV allowance. The app→stub test
 * exercises login, claim and directory requests through the real app routes.
 * Built deployments retain the HTTPS and plane-origin validation.
 */
import { defineConfig, devices } from '@playwright/test';

const STUB_ORIGIN = 'http://127.0.0.1:5190';
const LOCAL_ORIGIN = 'http://127.0.0.1:5176';
const DEV_ORIGIN = 'http://127.0.0.1:5186';
const PROD_ORIGIN = 'http://127.0.0.1:5187';

const VITE = 'pnpm exec vite dev --host 127.0.0.1 --bypass-lock';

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
		MEDIA_STUDIO_AUTH_HARNESS_PLANE: plane,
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
	globalSetup: './tests/harness/browser-ready.ts',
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
				MEDIA_STUDIO_AUTH_HARNESS_PLANE: 'local',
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
