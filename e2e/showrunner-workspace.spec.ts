// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Showrunner Workspace & Workflow Automation E2E', () => {
	test('renders Showrunner Workspace with stations, KPIs, and automation controls', async ({ page }) => {
		test.setTimeout(45_000);
		await page.goto('/studio/showrunner', { waitUntil: 'networkidle' });

		// 1. Station branding and hardware badges
		await expect(page.locator('.station-brand')).toContainText('SHOWRUNNER MEDIA STUDIO');
		await expect(page.locator('.hardware-tags')).toContainText('APPLE SILICON VIDEOTOOLBOX ACCELERATED');
		await expect(page.locator('.hardware-tags')).toContainText('W3C DID:WEBVH NATIVE');

		// 2. KPI metrics banner
		await expect(page.locator('.kpi-card', { hasText: 'SUBMISSIONS' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'PENDING REVIEW' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'DOWNLOAD QUEUE' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'SPLIT SHEETS' })).toContainText('100%');
		await expect(page.locator('.kpi-card', { hasText: 'TEAM CAPACITY' })).toBeVisible();

		// 3. 1-Click Smart Mode Selector
		const primeMode = page.locator('.mode-chip', { hasText: 'Prime' });
		const teaserMode = page.locator('.mode-chip', { hasText: 'Teaser' });
		const ambientMode = page.locator('.mode-chip', { hasText: 'Ambient' });
		const showcaseMode = page.locator('.mode-chip', { hasText: 'Showcase' });

		await expect(primeMode).toBeVisible();
		await expect(primeMode).toHaveClass(/active/);
		await expect(teaserMode).toBeVisible();
		await expect(ambientMode).toBeVisible();
		await expect(showcaseMode).toBeVisible();

		await teaserMode.click();
		await expect(teaserMode).toHaveClass(/active/);

		const oneClickBtn = page.getByRole('button', { name: /1-Click Package & Publish/ });
		await expect(oneClickBtn).toBeVisible();

		// 4. Submissions filtering & search
		const searchInput = page.locator('input[placeholder*="Search by title"]');
		if (await searchInput.isVisible()) {
			await searchInput.fill('Zarthion');
			await expect(page.locator('.data-table')).toContainText('Zarthion');
			await searchInput.fill('');
		}

		// 5. Team Management Tab & Auto-Distribution
		const teamTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Team' });
		await teamTabBtn.click();
		await expect(page.locator('.team-grid')).toContainText('Alex Vance');
		await expect(page.locator('.team-grid')).toContainText('Elena Rostova');

		// 6. Downloads Queue Tab
		const dlTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Download' });
		await dlTabBtn.click();
		await expect(page.locator('.downloads-list')).toBeVisible();

		// 7. Split Sheets Tab & 100% Balanced Proof
		const splitsTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Split Sheets' });
		await splitsTabBtn.click();
		await expect(page.locator('.panel-section')).toContainText('100%');

		// 8. Ingest Tab
		const ingestTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Intake' });
		await ingestTabBtn.click();
		await expect(page.locator('.ingest-grid')).toBeVisible();

		// 9. Accessibility conformance
		const accessibility = await new AxeBuilder({ page })
			.disableRules(['color-contrast', 'region'])
			.analyze();
		expect(accessibility.violations).toEqual([]);
	});

	test('direct route /showrunner mounts Showrunner Workspace cleanly', async ({ page }) => {
		test.setTimeout(30_000);
		await page.goto('/showrunner');
		await expect(page.locator('.station-brand')).toContainText('SHOWRUNNER MEDIA STUDIO');
		await expect(page.locator('.hardware-tags')).toContainText('APPLE SILICON VIDEOTOOLBOX ACCELERATED');
	});
});
