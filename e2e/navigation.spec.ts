// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('default desk opens the consolidated 5-station AIMVS Media Studio shell', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator('#studio-boot')).toHaveCount(0);
	const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
	for (const label of [
		'Inbox & Sync',
		'Brand & Label',
		'Show Compiler',
		'Master & Deliver',
		'Research & SIGNAL'
	]) {
		await expect(nav.getByRole('button', { name: label, exact: true })).toBeVisible({
			timeout: 15_000
		});
	}
	await expect(
		page
			.getByRole('complementary', { name: 'Studio navigation rail' })
			.getByRole('button', { name: 'Settings', exact: true })
	).toBeVisible({ timeout: 15_000 });
	await expect(nav.getByRole('button', { name: 'Show Compiler', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(nav.getByRole('button', { name: 'Roadmap' })).toHaveCount(0);
	await expect(nav.getByRole('button', { name: 'Team' })).toHaveCount(0);
	await expect(nav.getByRole('button', { name: 'Split Sheets' })).toHaveCount(0);
});

test('legacy routes resolve to the canonical station URLs', async ({ page }) => {
	await page.goto('/showrunner');
	await expect(page.getByText('SUBMISSIONS', { exact: true })).toBeVisible();

	await page.goto('/review');
	await expect(page.getByRole('heading', { name: 'Candidate Review' })).toBeVisible();

	await page.goto('/?station=home');
	await expect(
		page.getByRole('heading', { name: 'Every video. One broadcast. Ready to air.' })
	).toBeVisible({ timeout: 15_000 });

	await page.goto('/studio/compilation');
	await expect(page).toHaveURL(/[?&]station=compiler\b|\/$/);
	await expect(page.getByRole('heading', { name: 'Show Compiler' })).toBeVisible();
});

test('command palette searches and opens a station', async ({ page }) => {
	await page.goto('/');
	await expect(
		page.getByRole('navigation', { name: 'Showrunner workstation stations' })
	).toBeVisible({ timeout: 15_000 });
	await page.getByTestId('sidebar-palette-button').click();
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
	await page.getByLabel('Search stations, views and actions').fill('Brand & Label');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: /Label review/i })).toBeVisible();
});

test('Alt+digit hotkeys use the physical key code on macOS', async ({ page }) => {
	await page.goto('/');
	await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
	const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
	await expect(nav).toBeVisible({ timeout: 15_000 });
	// Option+Digit2 yields ™ as event.key on macOS; the handler must read
	// KeyboardEvent.code instead.
	await page.keyboard.press('Alt+Digit2');
	await expect(page).toHaveURL(/[?&]station=branding\b/);
	await expect(nav.getByRole('button', { name: 'Brand & Label', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await page.keyboard.press('Alt+Digit4');
	await expect(page).toHaveURL(/[?&]station=master\b/);
	await expect(nav.getByRole('button', { name: 'Master & Deliver', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
});

test('command palette actions navigate without a full document reload', async ({ page }) => {
	let loads = 0;
	page.on('load', () => {
		loads += 1;
	});
	await page.goto('/?station=inbox');
	await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
	await expect(
		page.getByRole('navigation', { name: 'Showrunner workstation stations' })
	).toBeVisible({ timeout: 15_000 });
	const baselineLoads = loads;
	const baselineBoots = await page.evaluate(
		() => (window as Window & { __studioBoots?: number }).__studioBoots ?? 0
	);
	await page.getByTestId('sidebar-palette-button').click();
	await page.getByLabel('Search stations, views and actions').fill('Master & Deliver');
	await page.keyboard.press('Enter');
	await expect(page).toHaveURL(/[?&]station=master\b/);
	const afterBoots = await page.evaluate(
		() => (window as Window & { __studioBoots?: number }).__studioBoots ?? 0
	);
	expect(afterBoots).toBe(baselineBoots);
	expect(loads).toBe(baselineLoads);
});

test('unknown station falls back to a clean URL and a visible notice', async ({ page }) => {
	await page.goto('/?station=nonexistent-station');
	await expect(page.getByRole('status').filter({ hasText: 'Unknown station' })).toBeVisible();
	await expect(page).not.toHaveURL(/station=nonexistent-station/);
	await expect(
		page
			.getByRole('navigation', { name: 'Showrunner workstation stations' })
			.getByRole('button', { name: 'Show Compiler', exact: true })
	).toHaveAttribute('aria-current', 'page');
});

test('permanent in-flow navigation rail stays visible without occluding workspace and toggles expanded mode', async ({
	page
}) => {
	await page.goto('/');
	await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
	const rail = page.getByRole('complementary', { name: 'Studio navigation rail' });
	await expect(rail).toBeVisible();

	// Moving pointer into the workspace canvas keeps the rail visible and in-flow (zero occlusion)
	await page.mouse.move(640, 320);
	await page.waitForTimeout(300);
	await expect(rail).toBeVisible();

	const collapsedBox = await rail.boundingBox();
	const viewportBox = await page.locator('main.master-viewport').boundingBox();
	expect(collapsedBox).not.toBeNull();
	expect(viewportBox).not.toBeNull();
	if (collapsedBox && viewportBox && viewportBox.width > 768) {
		expect(Math.round(collapsedBox.x + collapsedBox.width)).toBeLessThanOrEqual(
			Math.ceil(viewportBox.x) + 1
		);
	}

	// Expand/collapse toggle changes rail width cleanly in-flow without hiding navigation
	const toggleBtn = page.getByTestId('sidebar-toggle-button');
	if (await toggleBtn.isVisible().catch(() => false)) {
		await toggleBtn.click();
		if (collapsedBox) {
			await expect
				.poll(async () => Math.round((await rail.boundingBox())?.width ?? 0), { timeout: 5_000 })
				.not.toBe(Math.round(collapsedBox.width));
		}
		await page.getByTestId('sidebar-toggle-button').click();
	}
});
