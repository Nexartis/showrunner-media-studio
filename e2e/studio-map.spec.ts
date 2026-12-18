// SPDX-License-Identifier: MIT
import { test, expect } from '@playwright/test';
const views = [
	['home', ''],
	['inbox', 'Submissions'],
	['inbox&tab=downloads', 'Downloads'],
	['inbox&tab=ingest', 'Ingest'],
	['branding', 'Review'],
	['compiler', 'Running Order'],
	['compiler&tab=review', 'Clip Review'],
	['compiler&tab=bumper', 'AI Bumper'],
	['master', 'Final Review'],
	['master&tab=splitsheets', 'Split Sheets'],
	['master&tab=wheels', 'Broadcast & Sync'],
	['signal', 'Research'],
	['signal&tab=composer', 'Composer'],
	['signal&tab=flipper', 'Flipper'],
	['settings', 'General & Account'],
	['settings&tab=automation', 'Automation'],
	['settings&tab=storage', 'Storage & NAS'],
	['settings&tab=providers', 'API Keychain'],
	['settings&tab=agent', 'Agent OS & MCP'],
	['settings&tab=runtime', 'Runtime'],
	['dj-mix', '']
] as const;
test('desktop workspace map keeps a single header and a visible current view', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'Desktop window widths');
	test.setTimeout(180000);
	await page.setViewportSize({ width: 1440, height: 910 });
	await page.emulateMedia({ reducedMotion: 'reduce' });
	const errors: string[] = [];
	page.on('pageerror', (error) => errors.push(error.message));
	for (const [key, label] of views) {
		await page.goto('/?station=' + key);
		await expect(page.locator('#studio-boot')).toHaveCount(0);
		const desk = page.locator('main.master-viewport');
		await expect(desk.locator('header.workspace-header')).toHaveCount(1);
		if (label) await expect(desk.locator('.wh-tab[aria-selected="true"]')).toContainText(label);
		else
			await expect(
				desk.getByRole('heading', {
					name: key === 'home' ? 'Production home' : 'DJ Mix Workstation'
				})
			).toBeVisible();
		const width = await desk.evaluate((el) => el.scrollWidth - el.clientWidth);
		expect.soft(width, key).toBeLessThanOrEqual(1);
	}
	expect(errors).toEqual([]);
});
test('purpose-built windows remain reachable without completing sign-in, authorizing or rendering', async ({
	page,
	isMobile
}) => {
	test.skip(isMobile, 'Desktop support windows');
	for (const [url, label] of [
		['/auth', 'Sign in without a password'],
		['/oauth/authorize', 'Authorize Agent Co-Drive Access'],
		['/dj-mix-motion', 'Still motion'],
		['/show-compiler/player', 'Back to Show Compiler']
	]) {
		await page.goto(url);
		await expect(
			page.getByRole(url.includes('player') ? 'link' : 'heading', { name: label })
		).toBeVisible();
	}
});
