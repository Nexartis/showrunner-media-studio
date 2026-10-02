// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, test } from '@playwright/test';

test('saved weekly draft opens full-length sources and export intent remains non-mutating', async ({
	page,
	request
}) => {
	const listing = await (await request.get('/api/local/compilations')).json();
	const draft = listing.drafts?.find((item: { title: string }) =>
		item.title.startsWith('Weekend Show')
	);
	test.skip(!draft, 'No operator weekly intake has been imported in this test environment');
	const persisted = await (
		await request.get(`/api/local/compilations?projectId=${draft.projectId}`)
	).json();
	let renderRequests = 0;
	page.on('request', (request) => {
		if (request.method() === 'POST' && request.url().includes('/api/compilation/render'))
			renderRequests++;
	});
	await page.goto(`/?station=compilation&projectId=${draft.projectId}`);
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue(draft.title);
	await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
	await expect(
		page.getByRole('status').filter({ hasText: `Revision ${draft.revision} · Saved` })
	).toBeVisible();
	await expect(page.getByLabel('Song Title (Line 1)')).toHaveValue(persisted.draft.clips[0].title);
	await expect(page.getByRole('spinbutton', { name: /Duration Seconds/ })).toHaveValue(
		String(persisted.draft.clips[0].durationSeconds)
	);
	await expect(page.locator('.station-bug')).toHaveCount(0);
	await expect(page.locator('.lower-third-overlay')).toHaveCount(0);
	await page
		.getByRole('button', { name: 'Show capabilities Read-only; no render or export' })
		.click();
	await expect(page.getByText(/Read-only response: no editing, rendering/)).toBeVisible();
	await page.getByRole('button', { name: 'Final export — review held', exact: true }).click();
	await expect(page.getByRole('status').filter({ hasText: 'Final export held:' })).toBeVisible();
	expect(renderRequests).toBe(0);
	await page.reload();
	await expect(page.getByLabel('Draft title', { exact: true })).toHaveValue(draft.title);
	await expect(page.getByRole('button', { name: 'Save draft', exact: true })).toBeDisabled();
});
