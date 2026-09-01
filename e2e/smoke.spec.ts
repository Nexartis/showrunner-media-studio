import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test('local studio shell and health are ready', async ({ page, request }) => {
	await page.goto('/');
	await expect(page.getByRole('heading', { level: 1 })).toContainText('Production control');
	await expect(page.getByText('Foundation online')).toBeVisible();
	const health = await request.get('/api/health');
	expect(health.ok()).toBeTruthy();
	expect((await health.json()).data.service).toBe('musicvideoshow-media-studio');
	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
});
