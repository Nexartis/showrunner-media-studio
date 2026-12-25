// SPDX-License-Identifier: MIT
/**
 * Environment + Showrunner auth state matrix.
 *
 * Runs with the three-plane harness (`playwright.auth.config.ts`): projects
 * local (5176), dev (5186), prod (5187) and the loopback stub on 5190. Under
 * the default Playwright config every test self-skips, so `pnpm run test:e2e`
 * keeps its existing behaviour.
 *
 * The picker UX tests intercept the two browser calls the picker owns
 * (`/api/showrunners`, `/api/showrunner/select`) and serve the approved
 * publish-safe directory fixture (7 showrunners / 9 active sites, one archived
 * row included to prove it never renders). That keeps the component contract
 * deterministic while the parallel server lane lands the same shapes; the app
 * still authenticates through the real app→stub path.
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route, type TestInfo } from '@playwright/test';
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

/* -------------------------------------------------------------------------- */
/* Publish-safe directory fixture (7 showrunners / 9 active sites)            */
/* -------------------------------------------------------------------------- */

const site = (
	showrunnerSlug: string,
	siteSlug: string,
	overrides: Record<string, unknown> = {}
): Record<string, unknown> => ({
	siteDid: `did:webvh:registry:showrunner:${showrunnerSlug}:site:${siteSlug}`,
	siteSlug,
	name: `${siteSlug} site`,
	domain: `${siteSlug}.showrunner.link`,
	siteOrigin: `https://${siteSlug}.showrunner.link`,
	addressState: 'ready',
	...overrides
});

const DIRECTORY = {
	ok: true,
	source: 'live',
	env: 'dev',
	showrunners: [
		{
			did: 'did:webvh:showrunner:solo',
			slug: 'solo',
			name: 'Solo Showrunner',
			description: 'One addressed site',
			logoUrl: null,
			sites: [site('solo', 'main', { name: 'Solo Main' })],
			addressable: true,
			provenance: 'selectable'
		},
		{
			did: 'did:webvh:showrunner:multi',
			slug: 'multi',
			name: 'Multi Showrunner',
			description: 'Two addressed sites',
			logoUrl: null,
			sites: [
				site('multi', 'rehearsal', {
					name: 'Rehearsal',
					domain: 'rehearsal.showrunner.link',
					siteOrigin: 'https://rehearsal.showrunner.link'
				}),
				site('multi', 'main-stage', {
					name: 'Main Stage',
					domain: 'main.showrunner.link',
					siteOrigin: 'https://main.showrunner.link'
				}),
				site('multi', 'no-domain', {
					name: 'No Domain',
					domain: '',
					siteOrigin: '',
					addressState: 'missing'
				}),
				site('multi', 'archived-site', {
					name: 'Archived Site',
					status: 'archived'
				})
			],
			addressable: true,
			provenance: 'selectable'
		},
		{
			did: 'did:webvh:showrunner:studio-two',
			slug: 'studio-two',
			name: 'Studio Two',
			description: 'One addressed site',
			logoUrl: null,
			sites: [site('studio-two', 'live', { name: 'Live Room' })],
			addressable: true,
			provenance: 'selectable'
		},
		{
			did: 'did:webvh:showrunner:domainless',
			slug: 'domainless',
			name: 'Domainless Showrunner',
			description: 'No public address',
			logoUrl: null,
			sites: [
				site('domainless', 'pending', { domain: '', siteOrigin: '', addressState: 'missing' })
			],
			addressable: false,
			provenance: 'listed'
		},
		{
			did: 'did:webvh:showrunner:invalid-host',
			slug: 'invalid-host',
			name: 'Invalid Host Showrunner',
			description: 'Invalid address',
			logoUrl: null,
			sites: [site('invalid-host', 'bad', { domain: 'bad host', addressState: 'invalid' })],
			addressable: false,
			provenance: 'listed'
		},
		{
			did: 'did:webvh:showrunner:missing-pair',
			slug: 'missing-pair',
			name: 'Missing Pair Showrunner',
			description: 'Two addressless sites',
			logoUrl: null,
			sites: [
				site('missing-pair', 'one', { domain: '', siteOrigin: '', addressState: 'missing' }),
				site('missing-pair', 'two', { domain: '', siteOrigin: '', addressState: 'missing' })
			],
			addressable: false,
			provenance: 'listed'
		},
		{
			did: 'did:webvh:showrunner:empty',
			slug: 'empty',
			name: 'Empty Showrunner',
			description: 'No active site',
			logoUrl: null,
			sites: [],
			addressable: false,
			provenance: 'listed'
		}
	],
	total: 7,
	coverage: { total: 7, addressable: 3, listed: 4 },
	note: 'Directory is active-only.'
};

function bindingFor(did: string, siteDid: string) {
	return {
		ok: true,
		schemaVersion: 'showrunner-session-binding/1',
		authenticated: true,
		actorId: 'did:webvh:actor:test',
		sub: 'sub-test',
		email: MEMBER_EMAIL,
		did,
		siteDid,
		role: 'member',
		membershipStatus: 'active',
		ownerFallback: false,
		resolvedAt: '2026-11-14T23:46:00.000Z',
		source: 'sentinel-validate'
	};
}

function selectSuccess(body: { did: string; siteSlug?: string }) {
	const row = DIRECTORY.showrunners.find((entry) => entry.did === body.did);
	const sites = (row?.sites ?? []) as Array<Record<string, unknown>>;
	const chosen =
		sites.find((entry) => entry.siteSlug === body.siteSlug && entry.addressState === 'ready') ??
		sites.find((entry) => entry.addressState === 'ready');
	return {
		ok: true,
		selection: { did: row?.did ?? body.did, slug: row?.slug ?? 'unknown' },
		site: {
			siteDid: String(chosen?.siteDid ?? ''),
			siteSlug: String(chosen?.siteSlug ?? ''),
			siteOrigin: String(chosen?.siteOrigin ?? '')
		},
		binding: bindingFor(String(row?.did ?? body.did), String(chosen?.siteDid ?? ''))
	};
}

interface DirectoryHarness {
	selectBodies: string[];
	bindingCalls: number;
}

interface DirectoryOptions {
	/** Override one select response (called before the default success). */
	select?: (route: Route) => Promise<boolean>;
	/** Delay the directory response so the checking status is observable. */
	directoryDelayMs?: number;
}

async function stubDirectory(
	page: Page,
	options: DirectoryOptions = {}
): Promise<DirectoryHarness> {
	const harness: DirectoryHarness = { selectBodies: [], bindingCalls: 0 };
	await page.route('**/api/showrunners', async (route) => {
		if (options.directoryDelayMs) {
			await new Promise((resolve) => setTimeout(resolve, options.directoryDelayMs));
		}
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(DIRECTORY)
		});
	});
	await page.route('**/api/showrunner/binding', async (route) => {
		harness.bindingCalls += 1;
		await route.fulfill({
			status: 404,
			contentType: 'application/json',
			body: JSON.stringify({ ok: false, error: 'receiver_absent' })
		});
	});
	await page.route('**/api/showrunner/select', async (route) => {
		const raw = route.request().postData() ?? '{}';
		harness.selectBodies.push(raw);
		if (options.select && (await options.select(route))) return;
		const body = JSON.parse(raw) as { did: string; siteSlug?: string };
		await new Promise((resolve) => setTimeout(resolve, 250));
		await route.fulfill({
			status: 200,
			contentType: 'application/json',
			body: JSON.stringify(selectSuccess(body))
		});
	});
	return harness;
}

async function signIn(page: Page): Promise<void> {
	const started = await page.request.post('/api/auth/start-login', {
		data: { email: MEMBER_EMAIL }
	});
	expect(started.status()).toBe(200);
	expect(await started.json()).toMatchObject({ success: true, pollReady: true });
	expect((await page.request.post('/api/auth/poll')).status()).toBe(200);
	expect((await page.request.post('/api/auth/claim', { data: {} })).status()).toBe(200);
}

async function openPicker(page: Page): Promise<void> {
	await signIn(page);
	await page.goto('/?station=command');
	await expect(page.getByTestId('showrunner-picker')).toBeVisible();
	await expect(page.getByTestId('showrunner-row').first()).toBeVisible();
}

function rowFor(page: Page, name: string) {
	return page.getByTestId('showrunner-row').filter({ hasText: name });
}

/* -------------------------------------------------------------------------- */
/* Matrix                                                                      */
/* -------------------------------------------------------------------------- */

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
		// HARNESS CONTRACT GAP (reported, not edited here): the shared stub serves
		// no `/gateway/api/sites` directory yet, so the v2 app route classifies
		// `directory_error`. The owner of tests/harness must add it; until then the
		// live-directory proofs below stay skipped rather than asserting a gap.
		const directoryProbe = await request.get(`${STUB_ORIGIN}/dev/gateway/api/sites`);
		test.skip(
			directoryProbe.status() === 404,
			'stub /gateway/api/sites directory is not implemented yet (required stub change reported)'
		);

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
		expect(body.showrunners.some((row: { did: string }) => row.did.includes('dev-01'))).toBe(true);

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
		await expect(page.getByRole('heading', { name: 'Sign in for Showrunner' })).toBeVisible();
		await expect(page.getByLabel('Work email')).toBeVisible();
		await expect(page.getByRole('button', { name: 'Email me a sign-in link' })).toBeVisible();
		await expect(page.getByRole('link', { name: 'Open the full sign-in page' })).toHaveAttribute(
			'href',
			'/auth'
		);

		// Inbox submissions require sign-in. The local ingest view remains available.
		await expect(page.getByRole('tab', { name: 'Submissions' })).toHaveAttribute(
			'aria-selected',
			'true'
		);
		await page.getByRole('tab', { name: 'Ingest', exact: true }).click();
		await expect(page.getByTestId('sign-in-panel')).toHaveCount(0);

		for (const station of [
			'Show Compiler',
			'Brand & Label',
			'Research & SIGNAL',
			'Master & Deliver',
			'Settings'
		]) {
			await page.getByRole('button', { name: station, exact: true }).click();
			await expect(page.locator('.master-viewport')).toBeVisible();
			await expect(page.getByTestId('sign-in-panel')).toHaveCount(0);
		}
	});

	test('navigation keeps keyboard focus and saves the rail layout locally across reloads', async ({
		page
	}) => {
		const changes: string[] = [];
		page.on('request', (request) => {
			const { pathname } = new URL(request.url());
			if (
				request.method() !== 'GET' &&
				['/api/studio-env', '/api/showrunner/select'].includes(pathname)
			) {
				changes.push(pathname);
			}
		});

		await page.goto('/?station=command');
		await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
		const rail = page.getByRole('complementary', { name: 'Studio navigation rail' });
		const toggle = rail.getByTestId('sidebar-toggle-button');
		await expect(toggle).toHaveCount(1);
		await expect(toggle).toHaveAccessibleName('Collapse navigation rail');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await toggle.press('Enter');
		await expect(toggle).toHaveAccessibleName('Expand navigation rail');
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await expect(toggle).toBeFocused();
		await expect(rail).toHaveAttribute('data-sidebar-state', 'collapsed');

		await page.reload();
		await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
		await expect(toggle).toHaveAttribute('aria-expanded', 'false');
		await toggle.press('Space');
		await expect(toggle).toHaveAccessibleName('Collapse navigation rail');
		await expect(toggle).toHaveAttribute('aria-expanded', 'true');
		await expect(toggle).toBeFocused();
		await page.reload();
		await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
		await expect(rail).toHaveAttribute('data-sidebar-state', 'expanded');
		expect(changes).toEqual([]);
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

	test('the live catalog renders within the approved chip vocabulary', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local preview catalog has no remote picker');
		const directoryProbe = await page.request.get(`${STUB_ORIGIN}/${plane}/gateway/api/sites`);
		test.skip(
			directoryProbe.status() === 404,
			'stub /gateway/api/sites directory is not implemented yet (required stub change reported)'
		);

		await openPicker(page);
		await expect(page.getByTestId('picker-coverage')).toContainText(
			'This list does not establish complete coverage.'
		);
		await expect(page.getByTestId('picker-count')).toContainText('Showing');

		const labels = await page.getByTestId('provenance-chip').allTextContents();
		expect(labels.length).toBeGreaterThan(0);
		expect(
			labels.every((label) =>
				['Membership not checked', 'No public address'].includes(label.trim())
			)
		).toBe(true);
	});

	test('the picker lists every Showrunner with the two list chips and no probe', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		const harness = await stubDirectory(page);
		await openPicker(page);

		await expect(page.getByTestId('showrunner-row')).toHaveCount(7);
		await expect(page.getByTestId('picker-count')).toContainText('Showing 7 of 7');

		const selectableRows = page.locator('[data-testid="showrunner-row"][data-selectable="true"]');
		const listedRows = page.locator('[data-testid="showrunner-row"][data-selectable="false"]');
		await expect(selectableRows).toHaveCount(3);
		await expect(listedRows).toHaveCount(4);

		for (const rowName of ['Solo Showrunner', 'Multi Showrunner', 'Studio Two']) {
			await expect(rowFor(page, rowName).getByTestId('provenance-chip')).toHaveText(
				'Membership not checked'
			);
		}
		for (const rowName of [
			'Domainless Showrunner',
			'Invalid Host Showrunner',
			'Missing Pair Showrunner',
			'Empty Showrunner'
		]) {
			await expect(rowFor(page, rowName).getByTestId('provenance-chip')).toHaveText(
				'No public address'
			);
		}

		// Site tokens: 1 site · domain / N sites; the archived site never counts.
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('site-token')).toHaveText(
			'1 site · main.showrunner.link'
		);
		await expect(rowFor(page, 'Multi Showrunner').getByTestId('site-token')).toHaveText('3 sites');
		await expect(rowFor(page, 'Multi Showrunner')).not.toContainText('Archived Site');

		// The domainless row carries the dedicated reason and never a Retry.
		await expect(rowFor(page, 'Domainless Showrunner')).toContainText(
			'This Showrunner has no active site with a public address, so Studio cannot operate it. Its owner must add a custom domain in the Registry.'
		);
		await expect(page.getByTestId('probe-retry')).toHaveCount(0);

		// No probe happens on list render — neither a binding read nor a select.
		expect(harness.bindingCalls).toBe(0);
		expect(harness.selectBodies).toHaveLength(0);
	});

	test('a single-site Showrunner probes once on selection and shows the member chip', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		const harness = await stubDirectory(page);
		await openPicker(page);
		expect(harness.selectBodies).toHaveLength(0);

		await rowFor(page, 'Solo Showrunner').getByRole('radio').click();

		const checking = page.getByTestId('picker-checking');
		await expect(checking).toContainText('Checking membership at Solo Main…');
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('provenance-chip')).toHaveText(
			/^Member · checked \d{2}:\d{2} UTC$/u
		);

		expect(harness.selectBodies).toHaveLength(1);
		expect(JSON.parse(harness.selectBodies[0])).toEqual({
			did: 'did:webvh:showrunner:solo',
			siteSlug: 'main'
		});

		await page.getByRole('button', { name: 'Close', exact: true }).click();
		const badge = page.getByTestId('showrunner-badge');
		await expect(badge).toContainText('Solo Showrunner');
		await expect(badge).not.toContainText('Solo Main');
		await expect(badge).toBeFocused();
	});

	test('a multi-site Showrunner opens the site step, focuses it and Back keeps the search', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		const harness = await stubDirectory(page);
		await openPicker(page);

		await page.getByTestId('picker-search').fill('multi');
		await expect(page.getByTestId('picker-count')).toContainText('Showing 1 of 7');
		await rowFor(page, 'Multi Showrunner').getByRole('radio').click();

		await expect(page.getByRole('heading', { name: 'Choose the site' })).toBeVisible();
		await expect(page.getByTestId('site-row')).toHaveCount(3);
		await expect(page.getByTestId('site-row').first().getByRole('radio')).toBeFocused();

		const siteRows = page.getByTestId('site-row');
		await expect(siteRows.nth(0)).toContainText('main-stage');
		await expect(siteRows.nth(1)).toContainText('rehearsal');
		await expect(siteRows.nth(2)).toContainText('no-domain');
		await expect(siteRows.nth(0).getByTestId('site-chip')).toHaveText('Ready');
		await expect(siteRows.nth(2).getByTestId('site-chip')).toHaveText('No public address');
		await expect(page.getByTestId('site-row').filter({ hasText: 'archived-site' })).toHaveCount(0);

		await page.getByTestId('site-back').click();
		await expect(page.getByTestId('picker-search')).toHaveValue('multi');
		await expect(page.getByTestId('showrunner-row')).toHaveCount(1);

		await rowFor(page, 'Multi Showrunner').getByRole('radio').click();
		await page.getByTestId('site-row').nth(1).getByRole('radio').click();
		await expect(page.getByTestId('provenance-chip')).toHaveText(
			/^Member · checked \d{2}:\d{2} UTC$/u
		);
		expect(JSON.parse(harness.selectBodies[0])).toEqual({
			did: 'did:webvh:showrunner:multi',
			siteSlug: 'rehearsal'
		});

		await page.getByRole('button', { name: 'Close', exact: true }).click();
		const badge = page.getByTestId('showrunner-badge');
		await expect(badge).toContainText('Multi Showrunner');
		await expect(badge).toContainText('Rehearsal');
		await expect(badge).toContainText(plane === 'prod' ? 'PROD' : 'DEV');
	});

	test('a failed check keeps the selection, shows Retry and blocks operate', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		let attempt = 0;
		const harness = await stubDirectory(page, {
			select: async (route) => {
				attempt += 1;
				if (attempt === 1) {
					await route.fulfill({
						status: 502,
						contentType: 'application/json',
						body: JSON.stringify({
							ok: false,
							error: 'probe_error',
							message: 'The site did not answer.',
							probe_class: 'probe_error'
						})
					});
					return true;
				}
				return false;
			}
		});
		await openPicker(page);

		await rowFor(page, 'Solo Showrunner').getByRole('radio').click();
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('provenance-chip')).toHaveText(
			"Couldn't check — Showrunner did not respond"
		);
		// The raw class is never in the visible label; it rides the chip title.
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('provenance-chip')).toHaveAttribute(
			'title',
			'probe_error'
		);
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('probe-retry')).toBeVisible();
		await expect(page.getByTestId('showrunner-badge')).toContainText('Choose Showrunner');

		await rowFor(page, 'Solo Showrunner').getByTestId('probe-retry').click();
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('provenance-chip')).toHaveText(
			/^Member · checked \d{2}:\d{2} UTC$/u
		);
		expect(harness.selectBodies).toHaveLength(2);
	});

	test('membership_denied renders "Not a member", keeps the selection and offers no Retry', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		await stubDirectory(page, {
			select: async (route) => {
				await route.fulfill({
					status: 403,
					contentType: 'application/json',
					body: JSON.stringify({
						ok: false,
						error: 'membership_denied',
						message: 'Not a member of this Showrunner.',
						probe_class: 'membership_denied'
					})
				});
				return true;
			}
		});
		await openPicker(page);

		await rowFor(page, 'Solo Showrunner').getByRole('radio').click();
		await expect(rowFor(page, 'Solo Showrunner').getByTestId('provenance-chip')).toHaveText(
			'Not a member'
		);
		await expect(page.getByTestId('probe-retry')).toHaveCount(0);
		await expect(page.getByTestId('showrunner-badge')).toContainText('Choose Showrunner');
	});

	test('blocked rows are focusable with aria-disabled and a described reason', async ({
		page
	}, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		await stubDirectory(page);
		await openPicker(page);

		const radio = rowFor(page, 'Domainless Showrunner').getByRole('radio');
		await radio.focus();
		await expect(radio).toBeFocused();
		await expect(radio).toHaveAttribute('aria-disabled', 'true');
		const describedBy = await radio.getAttribute('aria-describedby');
		expect(describedBy).toBeTruthy();
		await expect(page.locator(`#${describedBy}`)).toContainText(
			'Its owner must add a custom domain in the Registry.'
		);
		await expect(rowFor(page, 'Domainless Showrunner').getByTestId('probe-retry')).toHaveCount(0);
	});

	test('both auth dialogs pass axe with contrast enabled', async ({ page }, testInfo) => {
		const plane = harnessPlane(testInfo);
		test.skip(plane === 'local', 'the local sidecar has no remote picker');
		await stubDirectory(page);
		await openPicker(page);

		const pickerAxe = await new AxeBuilder({ page })
			.include('[data-testid="showrunner-picker"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze();
		expect(pickerAxe.violations).toEqual([]);

		await page.getByRole('button', { name: 'Close', exact: true }).click();
		await page.getByTestId('env-badge').click();
		await expect(page.getByTestId('env-switcher')).toBeVisible();
		await expect(page.getByTestId('env-switcher')).toContainText(
			'The target plane has its own Showrunner catalog.'
		);

		const switcherAxe = await new AxeBuilder({ page })
			.include('[data-testid="env-switcher"]')
			.withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
			.analyze();
		expect(switcherAxe.violations).toEqual([]);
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
});
