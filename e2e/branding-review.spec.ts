// SPDX-License-Identifier: MIT
import { expect, test, type Page } from '@playwright/test';

const shaOne = 'a'.repeat(64);
const shaTwo = 'b'.repeat(64);

function item(overrides: Record<string, unknown> = {}, index = 0): Record<string, unknown> {
	const name = index === 0 ? 'One.mp4' : 'Two.mp4';
	return {
		sourceSha256: index === 0 ? shaOne : shaTwo,
		fileName: name,
		filePath: `/intake/${name}`,
		byteLength: 1000,
		durationSeconds: 90,
		width: 1920,
		height: 1080,
		codec: 'h264',
		modifiedAt: '2026-11-12T20:00:00.000Z',
		isTest: false,
		probeError: null,
		brandedPath: null,
		label: {
			title: index === 0 ? 'Gold Hour' : 'In The Hours Between',
			artist: index === 0 ? 'Blake Brody' : 'Veil Of Aurora',
			handle: index === 0 ? 'X: @blakebrody' : '',
			platform: 'X',
			template: 'aimvs-music-video-v1'
		},
		saved: false,
		decision: 'pending',
		researchStatus: 'pending',
		research: null,
		note: '',
		reviewerName: '',
		updatedAt: null,
		...overrides
	};
}

function summary(items: Array<Record<string, unknown>>) {
	return {
		total: items.length,
		approved: items.filter((row) => row.decision === 'approved').length,
		pending: items.filter((row) => row.decision === 'pending').length,
		needsCorrection: 0,
		held: 0,
		verified: items.filter((row) => row.researchStatus === 'verified').length,
		needsReview: items.filter((row) => row.researchStatus === 'needs_review').length,
		unverified: items.filter((row) => row.researchStatus === 'unverified').length,
		unavailable: items.filter((row) => row.researchStatus === 'unavailable').length,
		test: 0
	};
}

async function installRoutes(page: Page) {
	let items = [
		item(
			{
				brandedPath: '_branded/One__music-video.mp4',
				contextFlags: ['vertical_aspect'],
				researchStatus: 'verified',
				research: {
					status: 'verified',
					researchStatus: 'verified',
					dossier: {
						slug: '010-blake-brody-gold-hour',
						title: 'Blake Brody — Gold Hour',
						href: 'http://127.0.0.1:5175/research/doc/010-blake-brody-gold-hour',
						researchStatus: 'verified'
					},
					sources: [
						{
							label: 'DistroKid — Gold Hour',
							url: 'https://distrokid.com/hyperfollow/blakebrody/gold-hour'
						}
					],
					conflictNotes: [],
					excerpt: 'Gold Hour is credited to Blake Brody.',
					checkedAt: '2026-11-12T20:00:00.000Z'
				}
			},
			0
		),
		item(
			{
				researchStatus: 'unverified',
				research: {
					status: 'unverified',
					researchStatus: 'unverified',
					dossier: null,
					sources: [],
					conflictNotes: [],
					excerpt: '',
					checkedAt: '2026-11-12T20:00:00.000Z'
				}
			},
			1
		)
	];
	let jobStatus = 'running';
	const validationRequests: Array<Record<string, unknown>> = [];

	await page.route('**/api/branding/review', async (route) => {
		if (route.request().method() === 'GET') {
			await route.fulfill({
				json: {
					ok: true,
					root: '/intake',
					manifestPath: '/intake/_label-manifest.json',
					items,
					summary: summary(items)
				}
			});
			return;
		}
		const body = (await route.request().postDataJSON()) as Record<string, unknown>;
		items = items.map((row) =>
			row.sourceSha256 === body.sourceSha256
				? {
						...row,
						label: {
							title: body.title,
							artist: body.artist,
							handle: body.handle,
							platform: body.platform,
							template: body.template
						},
						decision: body.decision,
						note: body.note,
						reviewerName: body.reviewerName,
						saved: true,
						updatedAt: '2026-11-12T20:05:00.000Z'
					}
				: row
		);
		await route.fulfill({
			json: {
				ok: true,
				saved: items.find((row) => row.sourceSha256 === body.sourceSha256)
			}
		});
	});

	await page.route('**/api/branding/validate', async (route) => {
		validationRequests.push((await route.request().postDataJSON()) as Record<string, unknown>);
		items = items.map((row) => ({
			...row,
			researchStatus: 'needs_review',
			research: {
				status: 'needs_review',
				researchStatus: 'needs_review',
				dossier: {
					slug: 'dossier',
					title: `${row.label.artist} dossier`,
					href: 'http://127.0.0.1:5175/research/doc/dossier',
					researchStatus: 'needs_review'
				},
				sources: [{ label: 'Source', url: 'https://example.com/source' }],
				conflictNotes: ['Identity review remains open.'],
				excerpt: 'Research evidence.',
				checkedAt: '2026-11-12T20:01:00.000Z'
			}
		}));
		await route.fulfill({ json: { ok: true, items, summary: summary(items) } });
	});

	await page.route('**/api/branding/research', async (route) => {
		await route.fulfill({
			json: { ok: true, topicId: 'topic_123', href: 'http://127.0.0.1:5175/research/topic_123' }
		});
	});

	await page.route('**/api/branding/rebrand', async (route) => {
		await route.fulfill({
			status: 202,
			json: {
				ok: true,
				job: {
					id: 'brand-test',
					status: 'running',
					itemCount: 1,
					manifestPath: '/jobs/brand-test/manifest.json',
					outDir: '/intake/_branded_curated_test',
					resultsPath: '/jobs/brand-test/results.json',
					logPath: '/jobs/brand-test/brand.log',
					startedAt: '2026-11-12T20:02:00.000Z'
				}
			}
		});
	});

	await page.route('**/api/branding/jobs/brand-test', async (route) => {
		jobStatus = 'completed';
		await route.fulfill({
			json: {
				ok: true,
				job: {
					id: 'brand-test',
					status: jobStatus,
					itemCount: 1,
					completed: 1,
					failed: 0,
					progress: 1,
					manifestPath: '/jobs/brand-test/manifest.json',
					outDir: '/intake/_branded_curated_test',
					resultsPath: '/jobs/brand-test/results.json',
					logPath: '/jobs/brand-test/brand.log',
					startedAt: '2026-11-12T20:02:00.000Z'
				}
			}
		});
	});

	return { validationRequests };
}

test('curator validates, corrects and rebrands incoming labels', async ({ page }) => {
	const { validationRequests } = await installRoutes(page);
	await page.goto('/?station=branding');
	await expect(page.getByRole('heading', { name: 'Label Review' })).toBeVisible();
	await expect(page.getByLabel('One.mp4 title')).toHaveValue('Gold Hour');
	await expect(page.getByText('Verified', { exact: true }).first()).toBeVisible();

	await page.getByTestId('branding-more-menu-btn').click();
	await page.getByRole('menuitem', { name: /Validate all/i }).click();
	await expect(page.getByText('Needs review', { exact: true }).first()).toBeVisible();
	expect(validationRequests).toHaveLength(1);

	await page.getByLabel('One.mp4 decision').selectOption('approved');
	const rebrandBtn = page.getByRole('button', { name: /Re-brand all approved \(1\)/ });
	await expect(rebrandBtn).toBeEnabled();

	await rebrandBtn.click();
	await expect(page.getByText(/Re-brand job brand-test/)).toBeVisible();
	await expect(page.getByText(/completed/)).toBeVisible({ timeout: 15_000 });
	await expect(page.getByText('/intake/_branded_curated_test')).toBeVisible();
});

test('curator sees the empty-intake guidance instead of a blank canvas', async ({ page }) => {
	await page.route('**/api/branding/review', async (route) => {
		await route.fulfill({
			json: {
				ok: true,
				root: '',
				manifestPath: null,
				items: [],
				summary: summary([])
			}
		});
	});
	await page.goto('/?station=branding');
	await expect(page.getByText(/No incoming videos were found/)).toBeVisible();
});

test('reviewer filters automated flags, rejects, reloads and reopens the same video', async ({
	page
}) => {
	await installRoutes(page);
	await page.goto('/?station=branding');
	await page.getByLabel('Sort review queue').selectOption('priority');
	await page.getByLabel('Filter by QC flag').selectOption('vertical_aspect');
	const rows = page.locator('[data-oaei-target="branding-queue-item"]');
	await expect(rows).toHaveCount(1);
	await expect(rows.first()).toContainText('Gold Hour');
	await page.getByRole('button', { name: 'Reject', exact: true }).click();
	await expect(rows).toHaveCount(0);
	await page.reload();
	const queue = page.getByRole('complementary', { name: 'Incoming videos queue' });
	await queue.getByRole('tab', { name: /Rejected/ }).click();
	await expect(rows).toHaveCount(1);
	await expect(rows.first()).toContainText('Gold Hour');
	await page.getByRole('button', { name: 'Reopen', exact: true }).click();
	await expect(rows).toHaveCount(0);
	await queue.getByRole('tab', { name: /Needs review/ }).click();
	await expect(rows).toHaveCount(2);
});

test('saved weekend resumes without a decision and preserves conflicting notes', async ({
	page
}) => {
	await installRoutes(page);
	const fixture = {
		researchStatus: 'needs_review',
		brandedPath: 'cut.mp4',
		previewSha256: 'e'.repeat(64),
		analysis: { safetyStatus: 'clear', safetyReasons: [] },
		contextFlags: [],
		saved: true,
		updatedAt: 'v1'
	};
	const rows = [
		item({ ...fixture, weekendPosition: 2 }),
		item(
			{
				...fixture,
				weekendPosition: 1,
				creditNameReview: true,
				creditProfile: 'Example Artist',
				creditSheetName: 'exampleartist'
			},
			1
		)
	];
	const writes: Record<string, unknown>[] = [];
	await page.route('**/api/branding/review', async (route) => {
		if (route.request().method() === 'PUT') {
			writes.push(route.request().postDataJSON());
			rows[0] = { ...rows[0], updatedAt: 'v2', note: 'Other reviewer', decision: 'held' };
			await route.fulfill({
				status: 409,
				json: { error: 'branding_review_stale', message: 'Another reviewer saved this video.' }
			});
			return;
		}
		await route.fulfill({
			json: {
				ok: true,
				items: rows,
				summary: summary(rows),
				weekend: { id: '00000000-0000-4000-8000-000000000001', total: 2, missing: [] }
			}
		});
	});
	await page.goto('/?station=branding');
	await expect(page.getByLabel('Two.mp4 title')).toHaveValue('In The Hours Between');
	await expect(page.getByLabel('Weekend progress')).toContainText('Example Artist / exampleartist');
	await expect(page.locator('.video-frame')).toBeInViewport();
	await expect(page.getByLabel('Auto-play', { exact: true })).not.toBeChecked();
	await page.getByRole('button', { name: 'Next only' }).click();
	await expect(page.getByLabel('One.mp4 title')).toBeVisible();
	await expect(page.locator('.video-frame')).toBeInViewport();
	await page.reload();
	await expect(page.getByLabel('One.mp4 title')).toBeVisible();
	expect(writes).toHaveLength(0);
	await page.keyboard.press('t');
	await expect(page.getByLabel('One.mp4 note')).toHaveValue(/\[.*\]/);
	await page.getByLabel('One.mp4 note').fill('Check end card');
	await page.getByRole('button', { name: 'Reload and keep my note separately' }).click();
	await expect(page.getByLabel('Recovered note')).toHaveValue('Check end card');
	await expect(page.getByLabel('Two.mp4 title')).toBeVisible();
	expect(writes).toHaveLength(1);
	expect(writes[0]).toMatchObject({
		expectedPreviewSha256: 'e'.repeat(64),
		expectedUpdatedAt: 'v1',
		decision: 'pending'
	});
});
