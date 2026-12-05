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
		'Research & SIGNAL',
		'Settings'
	]) {
		await expect(nav.getByRole('button', { name: label, exact: true })).toBeVisible({
			timeout: 15_000
		});
	}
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
	await page.getByRole('button', { name: 'Open command palette' }).click();
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
	await page.getByLabel('Search stations and actions').fill('Brand & Label');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'Label review' })).toBeVisible();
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
	await page.getByRole('button', { name: 'Open command palette' }).click();
	await page.getByLabel('Search stations and actions').fill('Master & Deliver');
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

test('permanent in-flow top navigation bar stays visible without occluding subnav and toggles compact mode', async ({
	page
}) => {
	await page.goto('/');
	await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
	const dockStage = page.locator('.dock-stage');
	await expect(dockStage).toHaveAttribute('data-dock-state', 'docked');

	// Moving pointer into the workspace canvas keeps the docked bar visible and in-flow (zero occlusion)
	await page.mouse.move(640, 320);
	await page.waitForTimeout(400);
	await expect(dockStage).toHaveAttribute('data-dock-state', 'docked');

	// Verify the dock sits strictly above the active viewport (no overlap with StationSubnav)
	const dockBox = await dockStage.boundingBox();
	const viewportBox = await page.locator('main.master-viewport').boundingBox();
	expect(dockBox).not.toBeNull();
	expect(viewportBox).not.toBeNull();
	if (dockBox && viewportBox) {
		expect(Math.round(dockBox.y + dockBox.height)).toBeLessThanOrEqual(Math.ceil(viewportBox.y) + 1);
	}

	// Compact toggle shrinks the bar cleanly in-flow without hiding navigation
	const compactBtn = page.getByTestId('dock-compact-button');
	await compactBtn.click();
	await expect(dockStage).toHaveAttribute('data-dock-state', 'compact');
	const compactBox = await dockStage.boundingBox();
	if (dockBox && compactBox) {
		expect(compactBox.height).toBeLessThan(dockBox.height);
	}
	await compactBtn.click();
	await expect(dockStage).toHaveAttribute('data-dock-state', 'docked');
});
