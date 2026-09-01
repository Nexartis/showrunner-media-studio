import { expect, test } from '@playwright/test';
import sharp from 'sharp';

test('creates a linked 30 second micro-drama clip with a visual reference', async ({
	page
}, testInfo) => {
	test.setTimeout(60_000);
	const projectId = `micro-${testInfo.project.name}-${Date.now()}`;
	await page.goto(`/?project=${projectId}`);
	await expect(page.getByRole('button', { name: 'Micro-drama' })).toBeEnabled();
	await page.getByRole('button', { name: 'Micro-drama' }).click();
	await expect(page.getByText('30 seconds', { exact: true })).toBeVisible();
	await expect(page.getByLabel(/What happens in this clip/)).toHaveValue('');
	await expect(page.getByText('Signal hit · 120 BPM', { exact: true })).toHaveCount(0);
	await expect(page.getByText('Complete the highlighted direction and rights.')).toBeVisible();
	await expect(page.getByLabel('I approve one $0 fixture generation')).toBeDisabled();
	await page.getByLabel('Episode title').fill('The Last Signal');

	const png = await sharp({
		create: {
			width: 640,
			height: 480,
			channels: 4,
			background: { r: 90, g: 30, b: 180, alpha: 0.7 }
		}
	})
		.png()
		.toBuffer();
	await page.locator('input[type="file"]').setInputFiles({
		name: 'hero-character.png',
		mimeType: 'image/png',
		buffer: png
	});
	await expect(page.getByText('hero-character.png', { exact: true })).toBeVisible();
	await expect(page.locator('.reference-tile img')).toHaveCount(1);
	await page.getByText('Confirm rights', { exact: true }).click();
	await page.getByLabel('Rights basis for hero-character.png').selectOption('licensed');
	await page
		.getByLabel('I confirm our license covers worldwide use and provider processing.')
		.check();
	const heroRole = page.getByLabel('Use hero-character.png as');
	await expect(heroRole).toHaveValue('character');
	await heroRole.selectOption('prop');
	await expect(heroRole).toHaveValue('prop');

	const linkedClipsUrl = '**/api/projects/*/linked-clips';
	await page.route(linkedClipsUrl, async (route) => {
		await route.fulfill({
			status: 503,
			contentType: 'application/json',
			body: JSON.stringify({ message: 'Shared clip link is temporarily unavailable.' })
		});
	});
	const nextClip = page.getByRole('button', { name: '+ Next clip' });
	await nextClip.click();
	await expect(page).not.toHaveURL(/[?&]project=clip-/u);
	await expect(page.getByRole('link', { name: 'Clip 2' })).toHaveCount(0);
	await expect(nextClip).toBeEnabled();
	await page.unroute(linkedClipsUrl);

	await nextClip.click();
	await expect(page).toHaveURL(/[?&]project=clip-/u);
	await expect(page.getByRole('link', { name: 'Clip 2' })).toHaveClass(/active/u);
	await expect(page.getByText('30 seconds', { exact: true })).toBeVisible();
	await expect(page.getByText('hero-character.png', { exact: true })).toBeVisible();
	await expect(page.getByLabel('Use hero-character.png as')).toHaveValue('prop');
});
