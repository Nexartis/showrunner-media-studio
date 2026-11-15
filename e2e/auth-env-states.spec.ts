// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Environment + Showrunner auth state matrix.
 *
 * Runs with the three-plane harness (`playwright.auth.config.ts`): projects
 * local (5176), dev (5186), prod (5187) and the loopback stub on 5190. Under
 * the default Playwright config every test self-skips, so `pnpm run test:e2e`
 * keeps its existing behaviour.
 *
 * KNOWN HARNESS BLOCKER (2026-11-14, reported, never weakened):
 * `playwright.auth.config.ts` currently pins `testMatch` to
 * `/auth-harness.spec.ts/`, so this file is NOT collected by
 * `pnpm exec playwright test --config playwright.auth.config.ts` (an explicit
 * file argument still returns "No tests found"). The cross-plane proof below
 * is written at full strength for the moment that match is widened.
 *
 * App→stub is ALSO blocked: the Vite dev server composes
 * `{...$env/dynamic/private, ...event.platform.env}` so the wrangler platform
 * vars shadow the harness loopback env, and the app reaches
 * `https://dev-sentinel.ocmeregistry.com` instead of the stub. Measured:
 * `POST /api/auth/start-login` → 200 `{success:true,pollReady:false}` (the
 * route's neutral anti-enumeration catch), i.e. no transaction was minted.
 * The stub also serves a catalog/binding contract the app rejects.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type TestInfo } from '@playwright/test';
import { MEMBER_EMAIL, createToken } from '../tests/harness/ed25519.mjs';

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

function cookieMap(cookies: Array<{ name: string; value: string }>): Record<string, string> {
	return Object.fromEntries(cookies.map((cookie) => [cookie.name, cookie.value]));
}

test.describe('environment + Showrunner auth states', () => {
	test.beforeEach(async ({ request }, testInfo) => {
		test.skip(!isHarnessProject(testInfo), 'runs under playwright.auth.config.ts only');
		const reset = await request.post(`${STUB_ORIGIN}/__control/reset`);
		expect(reset.ok()).toBeTruthy();
	});

	test('app→stub: real auth routes mint a dev session and the catalog reads with the bearer', async ({
		request
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane !== 'dev', 'the dev project proves the app→stub path');

		const started = await request.post('/api/auth/start-login', {
			data: { email: MEMBER_EMAIL }
		});
		expect(started.status()).toBe(200);
		expect(await started.json()).toMatchObject({ success: true, pollReady: true });

		const poll = await request.post('/api/auth/poll');
		expect(poll.status()).toBe(200);
		expect(await poll.json()).toMatchObject({ status: 'completed' });

		const claim = await request.post('/api/auth/claim', { data: {} });
		expect(claim.status()).toBe(200);
		expect(await claim.json()).toMatchObject({ success: true });

		const token = createToken('dev', MEMBER_EMAIL);
		const catalog = await request.get('/api/showrunners', {
			headers: { authorization: `Bearer ${token}` }
		});
		expect(catalog.status()).toBe(200);
		const body = await catalog.json();
		expect(body).toMatchObject({ ok: true, source: 'live', env: 'dev' });
		expect(body.showrunners.length).toBeGreaterThan(0);
		expect(body.showrunners[0].did).toContain('dev-01');

		const log = await (await request.get(`${STUB_ORIGIN}/__control/requests`)).json();
		const devCatalog = log.requests.find(
			(entry: { path: string }) => entry.path === '/dev/gateway/api/showrunners'
		);
		expect(devCatalog).toMatchObject({ hadAuthorization: true });
		expect(JSON.stringify(log)).not.toContain(token);
	});

	test('signed-out Command shows the sign-in panel and local-first stations still load', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar is the synthetic-operator path');

		await page.goto('/?station=command');
		await expect(page.getByTestId('sign-in-panel')).toBeVisible();
		await expect(
			page.getByRole('heading', { name: 'Sign in for Showrunner' })
		).toBeVisible();
		await expect(page.getByLabel('Work email')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
		await expect(page.getByRole('link', { name: 'Open the full sign-in page' })).toHaveAttribute(
			'href',
			'/auth'
		);

		for (const station of ['Compilation', 'Intake', 'Branding Review', 'Review', 'Clip Studio']) {
			await page.getByRole('button', { name: station, exact: true }).click();
			await expect(page.locator('.master-viewport')).toBeVisible();
			await expect(page.getByTestId('sign-in-panel')).toHaveCount(0);
		}
	});

	test('the environment badge is server-rendered for the resolved plane', async ({
		request
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		const expected = plane === 'local' ? 'LOCAL' : plane === 'prod' ? 'PROD' : 'DEV';

		const response = await request.get('/');
		expect(response.status()).toBe(200);
		const html = await response.text();
		expect(html).toContain('data-testid="env-badge"');
		expect(html).toMatch(new RegExp(`env-badge[^>]*>\\s*${expected}`, 'u'));
		if (plane === 'local') {
			expect(html).not.toContain('data-testid="env-switcher"');
			expect(html).toContain('Local workspace');
		}
	});

	test('the picker renders the exact provenance values from the live catalog', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local preview catalog has no selectable remote row');

		// Complete the real passwordless transaction against the stub through
		// the same browser cookie jar the page will use.
		const started = await page.request.post('/api/auth/start-login', {
			data: { email: MEMBER_EMAIL }
		});
		expect(started.status()).toBe(200);
		expect(await started.json()).toMatchObject({ success: true, pollReady: true });
		expect((await page.request.post('/api/auth/poll')).status()).toBe(200);
		expect((await page.request.post('/api/auth/claim', { data: {} })).status()).toBe(200);

		await page.goto('/?station=command');
		await expect(page.getByTestId('showrunner-picker')).toBeVisible();

		const rows = page.getByTestId('showrunner-row');
		await expect(rows.first()).toBeVisible();
		const labels = await page.getByTestId('provenance-chip').allTextContents();
		expect(
			labels.every((label) =>
				[
					/^Member · checked \d{2}:\d{2} UTC$/,
					/^Site owner$/,
					/^Not a member$/,
					/^Not checked$/,
					/^Not reachable from this studio$/,
					/^Couldn't check — .+\. \((probe_error|showrunner_binding_[a-z_]+)\)$/
				].some((pattern) => pattern.test(label))
			)
		).toBe(true);
		await expect(page.getByTestId('picker-coverage')).toContainText(
			'This list does not establish complete coverage.'
		);
		await expect(page.getByTestId('picker-count')).toContainText('Showing');

		const axe = await new AxeBuilder({ page })
			.include('[data-testid="showrunner-picker"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze();
		expect(axe.violations).toEqual([]);
	});

	test('the switcher cancel changes nothing', async ({ page, context }, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local badge is static and has no switcher');

		await page.goto('/');
		await context.addCookies([
			{ name: 'access_token', value: 'seeded-access', url: page.url() },
			{ name: 'refresh_token', value: 'seeded-refresh', url: page.url() }
		]);
		await page.getByTestId('env-badge').click();
		await expect(page.getByTestId('env-switcher')).toBeVisible();
		await expect(page.getByTestId('env-transition')).toHaveText(
			plane === 'dev' ? 'DEV → PROD' : 'PROD → DEV'
		);
		const before = cookieMap(await context.cookies());
		await page.getByTestId('env-cancel').click();
		await expect(page.getByTestId('env-switcher')).toBeHidden();
		const after = cookieMap(await context.cookies());
		// Cancel has zero effect: no environment or selection cookie appears, and
		// no session cookie is added or removed by the dialog itself.
		expect(after.studio_env_v1).toBe(before.studio_env_v1);
		expect(after.studio_showrunner_v1).toBe(before.studio_showrunner_v1);
		expect(after.access_token).toBe(before.access_token);
	});

	test('the switcher confirms, sets the env cookie and clears the session', async ({
		page,
		context
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local badge is static and has no switcher');

		const origin = `http://localhost:${plane === 'dev' ? 5186 : 5187}`;
		await page.goto(`${origin}/`);
		await context.addCookies([
			{ name: 'access_token', value: 'seeded-access', url: origin },
			{ name: 'refresh_token', value: 'seeded-refresh', url: origin }
		]);

		await page.getByTestId('env-badge').click();
		if (plane === 'dev') {
			await expect(page.getByTestId('env-confirm')).toBeDisabled();
			await page.getByTestId('env-confirm-input').fill('prod');
		}
		await expect(page.getByTestId('env-confirm')).toBeEnabled();
		const switchResponse = page.waitForResponse((response) =>
			response.url().endsWith('/api/studio-env')
		);
		await page.getByTestId('env-confirm').click();
		expect((await switchResponse).status()).toBe(200);
		await page.waitForLoadState('load');

		const after = cookieMap(await context.cookies());
		expect(after.studio_env_v1).toBe(plane === 'dev' ? 'prod' : 'dev');
		expect(after.access_token).toBeUndefined();
		expect(after.refresh_token).toBeUndefined();

		const next = await page.request.get(`${origin}/api/showrunners`, { maxRedirects: 0 });
		expect(next.status()).toBe(401);
	});

	test('the dialogs pass axe with contrast enabled', async ({ page }, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local badge is static');

		await page.goto('/');
		await page.getByTestId('env-badge').click();
		await expect(page.getByTestId('env-switcher')).toBeVisible();

		const results = await new AxeBuilder({ page })
			.include('[data-testid="env-switcher"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze();
		expect(results.violations).toEqual([]);
	});
});
