import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
	testDir: './e2e',
	// The three-plane auth matrix runs under playwright.auth.config.ts.
	testIgnore: /auth-(harness|env-states)\.spec\.ts/u,
	fullyParallel: false,
	// One local sidecar owns the control-plane DB and native renderer; cap the
	// workers so project-mode and station tests do not starve each other.
	workers: 1,
	retries: process.env.CI ? 2 : 1,
	expect: { timeout: 15_000 },
	reporter: process.env.CI ? [['html', { open: 'never' }], ['list']] : 'list',
	use: { baseURL: 'http://127.0.0.1:5176', trace: 'on-first-retry' },
	webServer: {
		command: 'pnpm exec vite dev --host 127.0.0.1 --port 5176 --strictPort',
		url: 'http://127.0.0.1:5176/api/health',
		reuseExistingServer: !process.env.CI,
		env: {
			ENVIRONMENT: 'local',
			// Exercise desktop SSR in dev. The auth harness covers the cloud planes.
			STUDIO_ADAPTER: 'node',
			MEDIA_STUDIO_RUNTIME: 'local',
			MEDIA_STUDIO_TENANT_REF: 'local-musicvideoshow',
			VITE_BASE_URL: 'http://127.0.0.1:5176',
			SENTINEL_API_URL: 'https://dev-sentinel.ocmeregistry.com',
			RIC_GATEWAY_URL: 'https://gateway-dev.theric.link',
			KRAKEN_URL: 'wss://kraken-dev.helixpods.ai',
			KRAKEN_API_URL: 'https://kraken-dev.helixpods.ai',
			KRAKEN_APP_ID: 'musicvideoshow-media-studio',
			MAX_DAILY_SPEND_USD: '0'
		}
	},
	projects: [
		{ name: 'desktop-chromium', use: { ...devices['Desktop Chrome'] } },
		{ name: 'mobile-chromium', use: { ...devices['Pixel 7'] } }
	]
});
