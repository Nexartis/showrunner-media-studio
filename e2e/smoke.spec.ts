// SPDX-License-Identifier: MIT
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('Showrunner dev link opens sign-in on Development', async ({ page }) => {
	const site = 'https://dev.musicvideoshow.ai';
	const response = await page.goto(`/?station=connect&site=${encodeURIComponent(site)}`);
	expect(response?.status()).toBe(200);
	const dialog = page.getByTestId('desktop-showrunner-connect-modal');
	await expect(dialog).toBeVisible();
	await expect(dialog.getByRole('radio', { name: 'Development' })).toBeChecked();
	await expect(dialog.getByLabel('Showrunner URL (optional)')).toHaveValue(site);
	await expect(dialog.getByRole('button', { name: 'Send Magic Link' })).toBeVisible();
});

test('local studio shell and health are ready', async ({ page, request }, testInfo) => {
	test.setTimeout(45_000);
	await page.goto(`/?project=smoke-${testInfo.project.name}-${Date.now()}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Create your next clip');
	await expect(page.getByText(/Runtime (checked|needs attention|unavailable)/)).toBeVisible();
	await expect(page.getByRole('button', { name: 'Micro-drama' })).toBeEnabled({ timeout: 15_000 });
	await expect(
		page.getByRole('button', { name: /Share this workspace|Connect shared editing/ }).first()
	).toBeVisible({ timeout: 10_000 });
	await page.getByText('Direct the details', { exact: true }).click();
	await page.getByRole('button', { name: 'Build a 30s arc' }).click();
	await expect(page.getByText('30 seconds', { exact: true })).toBeVisible();
	await expect(page.getByText('Maximum Seedance 2.5 length.')).toBeVisible();
	await page.getByText('Exact request', { exact: true }).click();
	await expect(page.getByText('Seedance 2.5 · 30s', { exact: true })).toBeVisible();
	const timingPlan = page.getByRole('textbox', { name: /Stage plan/ });
	await timingPlan.fill('0–15s — signal builds · then make it magical · 15–30s — ident holds');
	await expect(page.getByRole('alert', { name: 'Prompt directions to correct' })).toContainText(
		'then make it magical'
	);
	await expect(page.getByRole('button', { name: 'Create fixture candidate · $0' })).toBeDisabled();
	await page.getByRole('button', { name: 'Build a 30s arc' }).click();
	await expect(page.getByRole('alert', { name: 'Prompt directions to correct' })).toHaveCount(0);
	const health = await request.get('/api/health');
	expect(health.ok()).toBeTruthy();
	expect((await health.json()).data.service).toBe('musicvideoshow-media-studio');
	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
});
