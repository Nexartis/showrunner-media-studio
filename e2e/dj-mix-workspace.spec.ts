// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, test } from '@playwright/test';
import { djMixDraftSchema } from '../src/lib/dj-mix/contracts';

// Wire-only fixture: all DJ API requests are intercepted; production data is never changed.
test('opens a saved DJ recording and preserves unsaved edits when station navigation is declined', async ({
	page
}) => {
	const projectId = 'qa-dj-navigation';
	const sha256 = 'a'.repeat(64);
	const draft = djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Isolated DJ recording',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: '/e2e/recording.wav',
					sha256,
					byteLength: 100,
					durationSeconds: 60,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{ id: 'track-1', index: 1, startSeconds: 0, endSeconds: 60, title: 'QA track', artist: 'QA' }
		],
		branding: {},
		output: {}
	});
	const mutations: string[] = [];
	await page.route('**/api/local/dj-mix**', async (route) => {
		const request = route.request();
		if (request.method() !== 'GET') {
			mutations.push(request.method() + ' ' + request.url());
			await route.fulfill({ status: 409, json: { ok: false, error: 'fixture_mutation_refused' } });
			return;
		}
		const url = new URL(request.url());
		const body = url.pathname.endsWith('/assets')
			? { ok: true, assets: [] }
			: url.pathname.endsWith('/generation')
				? { ok: true, available: false, models: [], reason: 'isolated_fixture' }
				: url.searchParams.has('projectId')
					? { ok: true, draft, record: { projectId, revision: 3, sha256 } }
					: {
							ok: true,
							drafts: [
								{
									projectId,
									title: draft.title,
									revision: 3,
									sha256,
									trackCount: 1,
									durationSeconds: 60
								}
							]
						};
		await route.fulfill({ json: body });
	});
	await page.route('**/api/compilation/stream**', (route) =>
		route.fulfill({ status: 404, body: 'Fixture has no playable media' })
	);
	await page.goto('/?station=dj-mix');
	const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
	await expect(nav.getByRole('button', { name: 'DJ Mix', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await page.getByLabel('DJ MIX', { exact: true }).selectOption(projectId);
	await page.getByRole('button', { name: 'Open', exact: true }).click();
	await expect(page.getByText('r3 · Saved', { exact: true })).toBeVisible();
	await page
		.getByRole('group', { name: 'Inspector panels' })
		.getByRole('button', { name: 'Project', exact: true })
		.click();
	const title = page.getByLabel('Title', { exact: true });
	await expect(title).toHaveValue(draft.title);
	await title.fill('Retained local DJ edit');
	await title.blur();
	await expect(page.getByText('r3 · Unsaved changes', { exact: true })).toBeVisible();
	await Promise.all([
		page.waitForEvent('dialog').then(async (confirmation) => {
			expect(confirmation.message()).toContain('unsaved draft edits');
			await confirmation.dismiss();
		}),
		nav.getByRole('button', { name: 'Home', exact: true }).click()
	]);
	await expect(nav.getByRole('button', { name: 'DJ Mix', exact: true })).toHaveAttribute(
		'aria-current',
		'page'
	);
	await expect(title).toHaveValue('Retained local DJ edit');
	await expect(
		page.getByText('Stayed in the editor. Your unsaved edits are preserved.')
	).toBeVisible();
	expect(mutations).toEqual([]);
	const recovery = await page.evaluate(
		(id) => JSON.parse(localStorage.getItem('aimvs:dj-recovery:' + id)!),
		projectId
	);
	expect(recovery).toMatchObject({ baseRevision: 3, draft: { title: 'Retained local DJ edit' } });
});
