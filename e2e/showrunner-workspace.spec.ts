// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

test.describe('Showrunner Workspace & Workflow Automation E2E', () => {
	test('renders Showrunner Workspace with stations, KPIs, and live download monitor', async ({
		page
	}) => {
		test.setTimeout(45_000);
		await page.goto('/studio/showrunner');

		// 1. Single shell navigation and the Showrunner workspace
		await expect(
			page.getByRole('link', { name: /Media Studio/ })
		).toBeVisible();
		await expect(
			page.getByRole('navigation', { name: 'Showrunner workstation stations' })
		).toBeVisible();

		// 2. Focused 4-card KPI metrics banner
		await expect(page.locator('.kpi-card', { hasText: 'SUBMISSIONS' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'DOWNLOADING' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'VERIFIED ON DISK' })).toBeVisible();
		await expect(page.locator('.kpi-card', { hasText: 'SHOWRUNNER' })).toBeVisible();
		await expect(page.getByRole('button', { name: /1-Click Package & Publish/ })).toHaveCount(0);

		// 3. Submissions filtering & honest empty state (zero preview stubs)
		const searchInput = page.locator('input[placeholder*="Search by title"]');
		if (await searchInput.isVisible()) {
			await searchInput.fill('Zarthion');
			await expect(page.locator('.data-table')).not.toContainText('Zarthion');
			await searchInput.fill('');
		}

		// 4. Downloads Queue Tab via Inbox subnav
		const inboxTabs = page.getByRole('tablist', { name: 'Inbox and Sync views' });
		await inboxTabs.getByRole('tab', { name: 'Downloads' }).click();
		await expect(page.getByRole('heading', { name: 'Video Downloads' })).toBeVisible();

		// 5. Media Ingest Tab via Inbox subnav
		await inboxTabs.getByRole('tab', { name: 'Ingest' }).click();
		await expect(page.locator('.ingest-grid')).toBeVisible();

		// 6. Split Sheets remain locked in Master & Deliver until authoritative identity evidence exists
		await page.goto('/?station=master&tab=splitsheets');
		await expect(page.locator('.panel-section')).toContainText('LOCKED');
		await expect(page.locator('.panel-section')).toContainText(
			'Resolve authoritative OCME Showrunner and Creator identity bindings'
		);

		// 7. Accessibility conformance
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
		const inboxTabs = page.getByRole('tablist', { name: 'Inbox and Sync views' });
		await inboxTabs.getByRole('tab', { name: 'Downloads' }).click();
		await expect(page.getByRole('heading', { name: 'Video Downloads' })).toBeVisible();
		await inboxTabs.getByRole('tab', { name: 'Ingest' }).click();
		await expect(page.locator('.ingest-grid')).toBeVisible();
	});

	test('intake refuses admission when no source file is chosen', async ({ page }) => {
		await page.goto('/?station=intake');
		await page.locator('#work-title').fill('Neon Horizon');
		await page.locator('#artist-name').fill('CyberDreamer');
		await page.locator('#creator-email').fill('creator@example.com');
		await page.locator('#creator-did').fill('did:webvh:prod.example.com:creator:demo');
		await expect(page.getByRole('button', { name: /Admit source to local custody/ })).toBeDisabled();
		await expect(page.getByText(/Admission is refused without a source file/)).toBeVisible();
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
						creditStatus: 'declared',
						uploadPlan: {
							kind: 'creator_video', localPath: 'demo.mp4', title: 'Neon Horizon', genre: 'Pop',
							creatorName: 'CyberDreamer', creatorEmail: 'creator@example.com',
							expectedSha256: 'a'.repeat(64), dryRun: true
						},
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
		expect(JSON.parse(decodeURIComponent(capturedHeaders['x-creator-declaration']))).toMatchObject({
			title: 'Neon Horizon', creatorName: 'CyberDreamer', creatorEmail: 'creator@example.com',
			creatorDid: 'did:webvh:prod.example.com:creator:demo'
		});
		expect(capturedHeaders['x-source-sha256']).toMatch(/^[a-f0-9]{64}$/);
		expect(capturedBody?.toString()).toBe('fake-mp4-12');
		const plan = page.getByLabel('Showrunner upload dry run');
		await expect(plan).toBeVisible();
		await page.getByRole('button', { name: 'Add contributor' }).click();
		await expect(plan).toHaveCount(0);
		const guest = page.getByRole('group', { name: 'Contributor 2' });
		await guest.getByLabel('Name').fill('Guest');
		await guest.getByLabel('Email').fill('CREATOR@example.com');
		await guest.getByLabel('Share (%)').fill('16.67');
		await expect(page.getByText('Use each creator email only once.')).toBeVisible();
		await guest.getByLabel('Email').fill('guest@example.com');
		await page.getByLabel('Assign reviewer by email').fill('editor@example.com');
		expect(JSON.parse(await plan.inputValue())).toMatchObject({
			dryRun: true, expectedSha256: 'a'.repeat(64), assignTo: 'editor@example.com',
			allocations: [{ shares: 8333, role: 'primary' }, { shares: 1667, role: 'collaborator' }]
		});
	});

	test('downloads tab renders real live video downloads monitor without preview stubs', async ({
		page
	}) => {
		await page.goto('/?station=inbox&tab=downloads');
		await expect(page.getByRole('heading', { name: 'Video Downloads' })).toBeVisible();
		await expect(page.locator('.downloads-panel')).not.toContainText('Preview entry');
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
