import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test('completes the zero-cost local fixture path with measured media truth', async ({
	page
}, testInfo) => {
	test.setTimeout(120_000);
	const browserErrors: string[] = [];
	let sawExpectedKrakenBlocker = false;
	page.on('console', (message) => {
		if (message.type() === 'error') browserErrors.push(message.text());
	});
	page.on('pageerror', (error) => browserErrors.push(error.message));
	page.on('response', (response) => {
		if (new URL(response.url()).pathname === '/api/kraken/token' && response.status() === 503) {
			sawExpectedKrakenBlocker = true;
		}
	});
	const projectId = `e2e-${testInfo.project.name}-${Date.now()}`;
	await page.addInitScript(() => {
		Object.defineProperty(window, 'indexedDB', { configurable: true, value: undefined });
	});
	await page.goto(`/?project=${projectId}`);

	await expect(page.getByRole('heading', { name: 'Create your next clip' })).toBeVisible();
	await expect(
		page.getByRole('button', { name: /Share this workspace|Connect shared editing/ }).first()
	).toBeVisible({ timeout: 10_000 });
	const approval = page.getByLabel('I approve one $0 fixture generation');
	await approval.check();
	const channelMarkRole = page.getByLabel('Use Channel mark · approved violet as');
	await channelMarkRole.selectOption('style');
	await expect(approval).not.toBeChecked();
	await approval.check();
	const channelMark = page
		.locator('.reference-tile')
		.filter({ hasText: 'Channel mark · approved violet' });
	await channelMark.getByText('Rights cleared', { exact: true }).click();
	await channelMark
		.getByLabel('Rights basis for Channel mark · approved violet')
		.selectOption('licensed');
	await expect(approval).not.toBeChecked();
	await approval.check();
	const createFixture = page.getByRole('button', { name: 'Create fixture candidate · $0' });
	await expect(createFixture).toBeEnabled();
	await createFixture.click();
	await expect(page.getByText('Queued', { exact: true }).first()).toBeVisible();
	const candidate = page.getByLabel('Measured generation delivery candidate');
	const checkProgress = page.getByRole('button', { name: 'Check progress' });
	await expect
		.poll(
			async () => {
				if (await candidate.isVisible()) return true;
				if (await checkProgress.isEnabled()) await checkProgress.click();
				return candidate.isVisible();
			},
			{ timeout: 90_000, intervals: [500, 1_000, 2_000] }
		)
		.toBe(true);
	await expect(page.getByText('MEASURED DELIVERY · QC PASSED')).toBeVisible();
	await expect(page.getByText('Passed', { exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'Approve exact candidate' }).click();
	await expect(page.getByText('Approved', { exact: true })).toBeVisible({ timeout: 15_000 });
	await page.getByRole('button', { name: 'Hand off approved master' }).click();
	await expect(page.getByText('Visible', { exact: true })).toBeVisible({ timeout: 15_000 });

	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
	expect(sawExpectedKrakenBlocker).toBe(true);
	expect(
		browserErrors.filter(
			(message) =>
				message !==
				'Failed to load resource: the server responded with a status of 503 (Service Unavailable)'
		)
	).toEqual([]);
});
