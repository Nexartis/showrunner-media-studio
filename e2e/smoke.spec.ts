import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('local studio shell and health are ready', async ({ page, request }, testInfo) => {
	test.setTimeout(45_000);
	await page.goto(`/?project=smoke-${testInfo.project.name}-${Date.now()}`);
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Production control');
	await expect(page.getByText('Foundation online')).toBeVisible();
	await expect(page.getByRole('region', { name: 'Shared proposal status' })).toContainText(
		/Shared proposal connected|Working offline|Shared access revoked|Shared editing setup required/,
		{ timeout: 10_000 }
	);
	await page.getByRole('tab', { name: 'Prompt' }).click();
	await page.getByRole('button', { name: 'Build a 30s arc' }).click();
	await expect(page.getByText('30 seconds', { exact: true })).toBeVisible();
	await expect(page.getByText('Maximum Seedance 2.5 bumper length selected.')).toBeVisible();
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
