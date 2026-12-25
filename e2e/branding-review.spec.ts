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
	let putCounter = 0;
	const validationRequests: Array<Record<string, unknown>> = [];
	const putRequests: Array<Record<string, unknown>> = [];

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
		putRequests.push(body);
		putCounter += 1;
		const updatedAt = `2026-11-12T20:05:${String(putCounter).padStart(2, '0')}.000Z`;
		let matchedRow: Record<string, unknown> | undefined;
		items = items.map((row) => {
			if (row.sourceSha256 !== body.sourceSha256) return row;
			matchedRow = {
				...row,
				label: {
					title: body.title,
					artist: body.artist,
					handle: body.handle ?? '',
					platform: body.platform ?? 'X',
					template: body.template ?? 'aimvs-music-video-v1'
				},
				decision: body.decision ?? row.decision,
				note: body.note ?? '',
				reviewerName: body.reviewerName ?? 'Curator',
				isPremiere: Boolean(body.isPremiere),
				contentTags: Array.isArray(body.contentTags) ? body.contentTags : [],
				dismissedFlags: Array.isArray(body.dismissedFlags) ? body.dismissedFlags : [],
				saved: true,
				updatedAt
			};
			return matchedRow;
		});
		await route.fulfill({
			json: {
				ok: true,
				saved: {
					sourceSha256: body.sourceSha256,
					sourcePath: body.sourcePath ?? matchedRow?.filePath ?? '/intake/One.mp4',
					title: body.title,
					artist: body.artist,
					handle: body.handle ?? '',
					platform: body.platform ?? 'X',
					template: body.template ?? 'aimvs-music-video-v1',
					decision: body.decision ?? 'pending',
					note: body.note ?? '',
					reviewerName: body.reviewerName ?? 'Curator',
					researchStatus: matchedRow?.researchStatus ?? 'pending',
					research: matchedRow?.research ?? {},
					isPremiere: Boolean(body.isPremiere),
					contentTags: Array.isArray(body.contentTags) ? body.contentTags : [],
					dismissedFlags: Array.isArray(body.dismissedFlags) ? body.dismissedFlags : [],
					updatedAt
				}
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

	return { validationRequests, putRequests };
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

test('promoteToStationAsset preserves unsaved edits on other rows and unsaved handle on promoted row', async ({
	page
}) => {
	const { putRequests } = await installRoutes(page);
	const promoteUpdatedAt = '2026-11-12T20:10:00.000Z';

	await page.route('**/api/branding/promote-station-asset', async (route) => {
		const body = (await route.request().postDataJSON()) as Record<string, unknown>;
		await route.fulfill({
			json: {
				ok: true,
				stationAsset: {
					id: 'station-asset-001',
					title: body.title,
					removedBrandedDuplicates: 0
				},
				saved: {
					sourceSha256: body.sourceSha256,
					sourcePath: body.sourcePath,
					title: body.title,
					artist: body.artist,
					handle: 'X: @blakebrody',
					platform: 'X',
					template: 'bumper',
					decision: 'held',
					note: 'Moved to unbranded Station Assets',
					reviewerName: body.reviewerName ?? 'Curator',
					isPremiere: false,
					contentTags: ['bumper'],
					dismissedFlags: [],
					updatedAt: promoteUpdatedAt
				}
			}
		});
	});

	await page.goto('/?station=branding');
	await expect(page.getByLabel('One.mp4 title')).toHaveValue('Gold Hour');

	// Select row 2 and enter an unsaved title edit (hold PUT in-flight? no, block autosave flush on row 2 by editing while active, then verify row 2 stays dirty if PUT fails or before flush).
	// Wait: selecting row 1 flushes pending autosave on row 2, so instead make row 1 active, edit row 2 via rapid edit or simulate another dirty row:
	// First edit row 2 title and cancel its autosave by rejecting PUT for shaTwo once so row 2 stays explicitly dirty.
	let blockRowTwoPut = true;
	await page.route('**/api/branding/review', async (route) => {
		if (route.request().method() === 'PUT') {
			const body = (await route.request().postDataJSON()) as Record<string, unknown>;
			if (body.sourceSha256 === shaTwo && blockRowTwoPut) {
				await route.fulfill({
					status: 409,
					json: { ok: false, message: 'Simulated conflict keeping row 2 dirty' }
				});
				return;
			}
		}
		await route.fallback();
	});

	const queueRail = page.getByRole('complementary', { name: 'Incoming videos queue' });
	await queueRail.getByRole('button', { name: /In The Hours Between/i }).click();
	await expect(page.getByLabel('Two.mp4 title')).toHaveValue('In The Hours Between');
	await page.getByLabel('Two.mp4 title').fill('In The Hours Between (Unsaved Draft)');

	// Switch back to row 1 (attempts flush on row 2 which fails with 409, leaving row 2 dirty)
	const rowTwo409 = page.waitForResponse(
		(res) => res.url().includes('/api/branding/review') && res.status() === 409
	);
	await queueRail.getByRole('button', { name: /Gold Hour/i }).click();
	await rowTwo409;
	await expect(page.getByLabel('One.mp4 title')).toHaveValue('Gold Hour');

	// Edit handle on row 1 right before promoting (non-promoted field)
	await page.getByLabel('One.mp4 handle').fill('X: @blakebrody_new');
	await page.getByRole('button', { name: /QC & SIGNAL details/i }).click();
	await page.getByRole('button', { name: 'Move to Unbranded Asset' }).first().click();

	// Wait for promote toast
	await expect(page.getByText(/Moved "Gold Hour" to unbranded Station Assets/)).toBeVisible();

	// Promoted row preserves the unsaved client handle and schedules autosave against the new updatedAt
	await expect
		.poll(() =>
			putRequests.find(
				(req) =>
					req.sourceSha256 === shaOne &&
					req.handle === 'X: @blakebrody_new' &&
					req.expectedUpdatedAt === promoteUpdatedAt
			)
		)
		.toBeTruthy();

	// Switch to row 2 and verify its unsaved edit was NOT wiped by promoteToStationAsset
	blockRowTwoPut = false;
	await queueRail.getByRole('button', { name: /In The Hours Between \(Unsaved Draft\)/i }).click();
	await expect(page.getByLabel('Two.mp4 title')).toHaveValue('In The Hours Between (Unsaved Draft)');
});

test('analyzeVideos preserves dirty rows and baselines newly discovered clean rows', async ({
	page
}) => {
	const shaThree = 'c'.repeat(64);
	await installRoutes(page);

	// Block automatic PUT for row 1 while we trigger Analyze QC so row 1 stays dirty
	await page.route('**/api/branding/review', async (route) => {
		if (route.request().method() === 'PUT') {
			await route.fulfill({ status: 409, json: { ok: false, message: 'Keep dirty for test' } });
			return;
		}
		await route.fallback();
	});

	await page.route('**/api/branding/analyze', async (route) => {
		const analyzedRows = [
			item(
				{
					sourceSha256: shaOne,
					analysis: {
						safetyStatus: 'safe',
						safetyReasons: ['Verified visual QC frame sweep']
					}
				},
				0
			),
			item({ sourceSha256: shaTwo }, 1),
			item(
				{
					sourceSha256: shaThree,
					fileName: 'Three.mp4',
					filePath: '/intake/Three.mp4',
					label: {
						title: 'Midnight Pulse',
						artist: 'Nova Echo',
						handle: 'X: @novaecho',
						platform: 'X',
						template: 'aimvs-music-video-v1'
					}
				},
				1
			)
		];
		await route.fulfill({
			json: {
				ok: true,
				analyzedCount: 3,
				cachedCount: 0,
				warnings: [],
				items: analyzedRows,
				summary: summary(analyzedRows)
			}
		});
	});

	await page.goto('/?station=branding');
	await expect(page.getByLabel('One.mp4 title')).toHaveValue('Gold Hour');
	await page.getByLabel('One.mp4 title').fill('Gold Hour (Edited Title)');

	await page.getByTestId('branding-more-menu-btn').click();
	await page.getByRole('menuitem', { name: /Analyze QC/i }).click();
	await expect(page.getByText(/QC complete \(3 fresh, 0 cached\)/)).toBeVisible();

	// Row 1 retains its unsaved title edit while receiving updated QC evidence
	await expect(page.getByLabel('One.mp4 title')).toHaveValue('Gold Hour (Edited Title)');
	await page.getByRole('button', { name: /QC & SIGNAL details/i }).click();
	await expect(page.getByText(/Verified visual QC frame sweep/)).toBeVisible();

	// Newly discovered row 3 appears cleanly in the queue
	await expect(
		page
			.getByRole('complementary', { name: 'Incoming videos queue' })
			.getByRole('button', { name: /Midnight Pulse/i })
	).toBeVisible();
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
