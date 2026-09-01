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

	await expect(
		page.getByRole('heading', { name: 'Production control for every bumper' })
	).toBeVisible();
	await expect(page.getByRole('region', { name: 'Shared proposal status' })).toContainText(
		/Shared proposal connected|Working offline|Shared access revoked|Shared editing setup required/,
		{ timeout: 10_000 }
	);
	await page.getByLabel('I approve one $0 fixture generation').check();
	const createFixture = page.getByRole('button', { name: 'Create fixture candidate · $0' });
	await expect(createFixture).toBeEnabled();
	await createFixture.click();
	await expect(page.getByText('Queued', { exact: true }).first()).toBeVisible();
	await page.getByRole('button', { name: 'Check progress' }).click();

	await expect(page.getByLabel('Measured generation delivery candidate')).toBeVisible({
		timeout: 90_000
	});
	await expect(page.getByText('MEASURED DELIVERY · QC PASSED')).toBeVisible();
	await expect(page.getByText('Passed', { exact: true })).toBeVisible();

	await page.getByRole('button', { name: 'Approve exact candidate' }).click();
	await expect(page.getByText('Approved', { exact: true })).toBeVisible();
	await page.getByRole('button', { name: 'Hand off approved master' }).click();
	await expect(page.getByText('Visible', { exact: true })).toBeVisible();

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
