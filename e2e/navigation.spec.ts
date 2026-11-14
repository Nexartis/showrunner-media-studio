// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('default home is the weekly production desk with the focused nav', async ({ page }) => {
	await page.goto('/');
	await expect(
		page.getByRole('heading', { name: 'Every video. One broadcast. Ready to air.' })
	).toBeVisible({ timeout: 15_000 });
	await expect(page.locator('#studio-boot')).toHaveCount(0);
	const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
	for (const label of [
		'Home',
		'Branding Review',
		'Compilation',
		'Intake',
		'Downloads',
		'Review',
		'Command',
		'Clip Studio',
		'Settings'
	]) {
		await expect(nav.getByRole('button', { name: label, exact: true })).toBeVisible();
	}
	await expect(nav.getByRole('button', { name: 'Roadmap' })).toHaveCount(0);
	await expect(nav.getByRole('button', { name: 'Team' })).toHaveCount(0);
	await expect(nav.getByRole('button', { name: 'Split Sheets' })).toHaveCount(0);
});

test('legacy routes resolve to the canonical station URLs', async ({ page }) => {
	await page.goto('/showrunner');
	await expect(page.getByText('SUBMISSIONS', { exact: true })).toBeVisible();

	await page.goto('/review');
	await expect(page.getByRole('heading', { name: 'Processed candidate review' })).toBeVisible();

	await page.goto('/studio/compilation');
	await expect(page).toHaveURL(/[?&]station=compilation\b/);
	await expect(page.getByLabel('Saved weekly draft')).toBeVisible();
	await expect(page.locator('.monitor-screen')).toBeVisible();
});

test('command palette searches and opens a station', async ({ page }) => {
	await page.goto('/');
	await expect(
		page.getByRole('heading', { name: 'Every video. One broadcast. Ready to air.' })
	).toBeVisible({ timeout: 15_000 });
	await page.getByRole('button', { name: 'Open command palette' }).click();
	await expect(page.getByRole('dialog', { name: 'Command palette' })).toBeVisible();
	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
	await page.getByLabel('Search stations and actions').fill('branding');
	await page.keyboard.press('Enter');
	await expect(page.getByRole('heading', { name: 'Label review' })).toBeVisible();
});
