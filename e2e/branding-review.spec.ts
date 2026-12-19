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

test('filters distinguish open corrections, missing renders and excluded media', async ({
	page
}) => {
	const rows = [
		item({ decision: 'needs_correction', brandedPath: '_branded/One.mp4' }),
		item({}, 1)
	];
	await page.route('**/api/branding/review', (route) =>
		route.fulfill({
			json: {
				ok: true,
				items: rows,
				summary: { ...summary(rows), needsCorrection: 1 },
				excluded: { audioOnly: 5, previewOnly: 1 }
			}
		})
	);
	await page.goto('/?station=branding');
	const filters = page.getByRole('group', { name: 'Filter queue' });
	await expect(page.getByText(/5 audio only · 1 preview only/)).toBeVisible();
	await filters.getByRole('button', { name: /Corrections/ }).click();
	await expect(page.getByLabel('One.mp4 title')).toHaveValue('Gold Hour');
	await expect(page.getByText('Showing 1 of 2')).toBeVisible();
	await filters.getByRole('button', { name: /Awaiting render/ }).click();
	await expect(page.getByLabel('Two.mp4 title')).toHaveValue('In The Hours Between');
	await expect(page.getByText('Showing 1 of 2')).toBeVisible();
});

test('invalid render selectors cannot expand to the whole approved library', async ({
	baseURL,
	request
}) => {
	for (const data of [
		{ sourceShas: [] },
		{ includePending: true },
		{ sourceShas: ['bad'] },
		{ sourceSha: shaOne }
	]) {
		const response = await request.post('/api/branding/rebrand', {
			data,
			headers: { origin: new URL(baseURL!).origin }
		});
		expect(response.status()).toBe(400);
		expect((await response.json()).error).toBe('branding_selection_invalid');
	}
});
