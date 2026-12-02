// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Showrunner Workspace & Workflow Automation E2E', () => {
	test('renders Showrunner Workspace with stations, KPIs, and automation controls', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/studio/showrunner', { waitUntil: 'networkidle' });

		// 1. Single shell navigation and the Command workspace
		await expect(
			page.getByRole('banner').getByRole('link', { name: 'Media Studio' })
		).toBeVisible();
		await expect(
			page.getByRole('navigation', { name: 'Showrunner workstation stations' })
		).toBeVisible();

		// 2. KPI metrics banner
		await expect(page.locator('.kpi-card', { hasText: 'SUBMISSIONS' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'PENDING REVIEW' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'DOWNLOAD QUEUE' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'SPLIT SHEETS' })).toContainText('LOCKED');
		await expect(page.locator('.kpi-card', { hasText: 'SPLIT SHEETS' })).toContainText(
			'Awaiting OCME identity evidence'
		);
		await expect(page.locator('.kpi-card', { hasText: 'TEAM CAPACITY' })).toBeVisible();

		// 3. Real compilation workflow entry point — no simulated packaging claim
		await expect(page.locator('.one-click-bar')).toContainText('REAL OPERATOR WORKFLOW');
		await expect(
			page.getByRole('button', { name: /Open Real Compilation Workstation/ })
		).toBeVisible();
		await expect(page.getByRole('button', { name: /1-Click Package & Publish/ })).toHaveCount(0);

		// 4. Submissions filtering & honest empty state (zero preview stubs)
		const searchInput = page.locator('input[placeholder*="Search by title"]');
		if (await searchInput.isVisible()) {
			await searchInput.fill('Zarthion');
			await expect(page.locator('.data-table')).not.toContainText('Zarthion');
			await searchInput.fill('');
		}

		// 5. Team Management Tab (honest empty state — zero fabricated team members)
		const teamTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Team' });
		await teamTabBtn.click();
		await expect(page.locator('.team-grid')).toBeAttached();
		await expect(page.locator('.team-grid')).not.toContainText('Alex Vance');
		await expect(page.locator('.team-grid')).not.toContainText('Elena Rostova');

		// 6. Downloads Queue Tab
		const dlTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Download' });
		await dlTabBtn.click();
		await expect(
			page.getByRole('heading', {
				name: 'Download queue (Showrunner transfer not configured)'
			})
		).toBeVisible();

		// 7. Split Sheets remain locked until authoritative identity evidence exists
		const splitsTabBtn = page.locator('.showrunner-tabs .tab-btn', { hasText: 'Split Sheets' });
		await splitsTabBtn.click();
		await expect(page.locator('.panel-section')).toContainText('LOCKED');
		await expect(page.locator('.panel-section')).toContainText(
			'Resolve authoritative OCME Showrunner and Creator identity bindings'
		);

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
		await expect(page.getByText('SUBMISSIONS', { exact: true })).toBeVisible();
		await expect(
			page.getByRole('navigation', { name: 'Showrunner workstation stations' })
		).toBeVisible();
	});

	test('tab selection is a URL param and back/forward restores the tab', async ({ page }) => {
		await page.goto('/?station=intake');
		await expect(page.locator('.ingest-grid')).toBeVisible();
		await page.locator('.showrunner-tabs .tab-btn', { hasText: 'Team' }).click();
		await expect(page).toHaveURL(/[?&]tab=team\b/);
		await expect(page.locator('.team-grid')).toBeAttached();
		await page.goBack();
		await expect(page.locator('.ingest-grid')).toBeVisible();
	});

	test('intake refuses admission when no source file is chosen', async ({ page }) => {
		await page.goto('/?station=intake');
		await page.locator('#work-title').fill('Neon Horizon');
		await page.locator('#artist-name').fill('CyberDreamer');
		await page.locator('#creator-email').fill('creator@example.com');
		await page.locator('#creator-did').fill('did:webvh:prod.example.com:creator:demo');
		await page.getByRole('button', { name: /Admit source to local custody/ }).click();
		await expect(page.locator('.ingest-notice')).toContainText('intake_source_required');
	});

	test('intake streams the selected file to the local custody route', async ({ page }) => {
		let capturedHeaders: Record<string, string> = {};
		let capturedBody: Buffer | null = null;
		await page.route('**/api/local/intake/source/stream', async (route) => {
			const request = route.request();
			capturedHeaders = request.headers();
			capturedBody = request.postDataBuffer();
			await route.fulfill({
				status: 201,
				contentType: 'application/json',
				body: JSON.stringify({
					ok: true,
					data: {
						sourceFileName: 'demo.mp4',
						sourceSha256: 'a'.repeat(64),
						sourceByteLength: 12,
						sourceMediaType: 'video/mp4',
						probe: { width: 1920, height: 1080, framesPerSecond: 24 }
					}
				})
			});
		});
		await page.goto('/?station=intake');
		await page.locator('#work-title').fill('Neon Horizon');
		await page.locator('#artist-name').fill('CyberDreamer');
		await page.locator('#creator-email').fill('creator@example.com');
		await page.locator('#creator-did').fill('did:webvh:prod.example.com:creator:demo');
		await page.locator('#source-file').setInputFiles({
			name: 'demo.mp4',
			mimeType: 'video/mp4',
			buffer: Buffer.from('fake-mp4-12')
		});
		await page.getByRole('button', { name: /Admit source to local custody/ }).click();
		await expect(page.locator('.ingest-notice')).toContainText('intake_source_admitted');
		await expect(page.locator('.ingest-notice')).toContainText('1920×1080 24fps');
		await expect(page.getByRole('button', { name: 'Open Label Review' })).toBeEnabled();
		expect(capturedHeaders['x-source-file-name']).toBe('demo.mp4');
		expect(capturedHeaders['x-source-sha256']).toMatch(/^[a-f0-9]{64}$/);
		expect(capturedBody?.toString()).toBe('fake-mp4-12');
	});

	test('downloads tab states that no Showrunner transfer is configured and carries no preview stubs', async ({
		page
	}) => {
		await page.goto('/studio/showrunner');
		await page.locator('.showrunner-tabs .tab-btn', { hasText: 'Download' }).click();
		await expect(
			page.getByRole('heading', {
				name: 'Download queue (Showrunner transfer not configured)'
			})
		).toBeVisible();
		await expect(page.locator('.panel-section')).not.toContainText('Preview entry');
		await expect(page.locator('.panel-section')).not.toContainText('SHA:');
	});

	test('submissions show an explicit empty/no-match state with a working clear-filters action', async ({
		page
	}) => {
		await page.goto('/?station=command');
		const search = page.locator('input[placeholder*="Search by title"]');
		await expect(search).toBeVisible();
		await search.fill('no-such-submission-title');
		await expect(page.locator('.submissions-empty')).toContainText(
			'No submissions match these filters.'
		);
		await page.getByRole('button', { name: 'Clear filters' }).click();
		await expect(search).toHaveValue('');
		await expect(page.locator('.submissions-empty')).toBeVisible();
	});
});
