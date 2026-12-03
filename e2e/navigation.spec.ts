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
		'Library & Curation',
		'Show Compiler',
		'Master & Deliver',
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
	await expect(page).toHaveURL(/[?&]station=compilation\b/);
	await expect(
		page.getByRole('combobox', { name: 'Saved compilation draft', exact: true })
	).toBeVisible();
	// The station must mount whether or not a draft exists in this environment:
	// CI starts with an empty control-plane database, a developer desk may not.
	await expect(
		page.locator('.monitor-screen, [aria-label="No compilation draft"]').first()
	).toBeVisible();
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
	await page.keyboard.press('Alt+Digit5');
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
	await page.goto('/?station=splitsheets');
	await expect(page.getByRole('status').filter({ hasText: 'Unknown station' })).toBeVisible();
	await expect(page).not.toHaveURL(/station=splitsheets/);
	await expect(
		page
			.getByRole('navigation', { name: 'Showrunner workstation stations' })
			.getByRole('button', { name: 'Show Compiler', exact: true })
	).toHaveAttribute('aria-current', 'page');
});

test('sliding top navigation dock auto-hides, reveals on top hover, magnifies, and pins', async ({
	page
}) => {
	await page.goto('/');
	await expect(page.locator('#studio-boot')).toHaveCount(0, { timeout: 15_000 });
	const dockStage = page.locator('.dock-stage');
	await expect(dockStage).toHaveAttribute('data-dock-state', 'revealed');

	// Move pointer into the workspace canvas — dock should smoothly auto-hide
	await page.mouse.move(640, 320);
	await expect(dockStage).toHaveAttribute('data-dock-state', 'hidden', { timeout: 3000 });
	await expect(page.getByTestId('dock-peek-pill')).toBeVisible();

	// Hover top edge — dock slides smoothly back out
	await page.mouse.move(640, 6);
	await expect(dockStage).toHaveAttribute('data-dock-state', 'revealed', { timeout: 2000 });
	await page.waitForTimeout(320);

	// Hovering over a station button engages magnification (--dock-mag > 0)
	const brandingBtn = page
		.getByRole('navigation', { name: 'Showrunner workstation stations' })
		.getByRole('button', { name: 'Brand & Label', exact: true });
	const box = await brandingBtn.boundingBox();
	expect(box).not.toBeNull();
	if (box) {
		await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 4 });
		const magValue = await brandingBtn.evaluate((el) =>
			Number(el.style.getPropertyValue('--dock-mag') || '0')
		);
		expect(magValue).toBeGreaterThan(0.5);
	}

	// Pin toggle locks dock open even when moving back into the canvas
	await page.getByTestId('dock-pin-button').click();
	await expect(dockStage).toHaveAttribute('data-dock-state', 'pinned');
	await page.mouse.move(640, 320);
	await page.waitForTimeout(500);
	await expect(dockStage).toHaveAttribute('data-dock-state', 'pinned');
});
