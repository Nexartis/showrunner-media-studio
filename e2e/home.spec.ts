// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

function brandItem(index: number, approved: boolean, researchStatus: string) {
	return {
		sourceSha256: String(index).padStart(64, 'a'),
		fileName: `Video-${index}.mp4`,
		label: {
			title: `Video ${index}`,
			artist: `Creator ${index}`,
			handle: '',
			platform: 'X',
			template: 'aimvs-music-video-v1'
		},
		isTest: false,
		decision: approved ? 'approved' : 'pending',
		researchStatus,
		research:
			researchStatus === 'verified'
				? {
						dossier: {
							title: `Creator ${index} — Video ${index}`,
							href: 'http://127.0.0.1:5175/research/doc/creator'
						},
						sources: [{ label: 'Source', url: 'https://example.com/source' }]
					}
				: null
	};
}

async function installHomeRoutes(page: Page) {
	const items = Array.from({ length: 25 }, (_, index) =>
		brandItem(index + 1, index < 3, index < 3 ? 'verified' : index < 6 ? 'needs_review' : 'unverified')
	);
	const draft = {
		schemaVersion: 1,
		state: 'draft',
		title: 'Weekly broadcast draft',
		clips: [
			{
				id: 'clip-one',
				contentDid: 'did:content:one',
				title: 'Video 1',
				artist: 'Creator 1',
				creatorDid: 'did:creator:one',
				handle: '',
				handleColor: '#ffffff',
				color: '#1e293b',
				durationSeconds: 30,
				sourceDurationSeconds: 30,
				filePath: '/intake/Video-1.mp4',
				sourceSha256: 'a'.repeat(64),
				originalFilePath: '/intake/Video-1.mp4',
				originalSha256: 'a'.repeat(64),
				sourceKind: 'existing-approved',
				overlayPolicy: 'preserve-source',
				reviewStatus: 'hold',
				holdReasons: ['Creator identity requires review'],
				metadataEvidence: {}
			}
		],
		audioTracks: [],
		encoder: 'mac-hardware-h264',
		loudnessNormalize: true,
		brandingPolicy: 'preserve-source',
		note: 'Held'
	};

	await page.route('**/api/branding/review', async (route) => {
		await route.fulfill({
			json: {
				ok: true,
				root: '/intake',
				manifestPath: '/intake/_label-manifest.json',
				items,
				summary: {
					total: 25,
					approved: 3,
					pending: 22,
					needsCorrection: 0,
					held: 0,
					verified: 3,
					needsReview: 3,
					unverified: 19,
					unavailable: 0,
					test: 0
				}
			}
		});
	});
	await page.route('**/api/local/compilations**', async (route) => {
		const url = new URL(route.request().url());
		if (url.searchParams.has('projectId')) {
			await route.fulfill({
				json: {
					ok: true,
					draft,
					record: { projectId: 'weekly-home', revision: 3, sha256: 'b'.repeat(64) }
				}
			});
			return;
		}
		await route.fulfill({
			json: {
				ok: true,
				drafts: [
					{
						projectId: 'weekly-home',
						title: 'Weekly broadcast draft',
						revision: 3,
						clipCount: 1,
						durationSeconds: 30,
						holdCount: 1
					}
				]
			}
		});
	});
	await page.route('**/api/branding/rebrand', async (route) => {
		await route.fulfill({ json: { ok: true, jobs: [] } });
	});
	await page.route('**/api/health', async (route) => {
		await route.fulfill({
			json: {
				data: {
					runtime: 'local',
					environment: 'local',
					checkedAt: '2026-11-12T20:00:00.000Z',
					capabilities: { hardwareAcceleration: 'videotoolbox' }
				}
			}
		});
	});
}

test('home summarizes the weekly show and routes into the production flow', async ({ page }) => {
	await installHomeRoutes(page);
	await page.goto('/');
	await expect(
		page.getByRole('heading', { name: 'Every video. One broadcast. Ready to air.' })
	).toBeVisible({ timeout: 15_000 });
	await expect(page.getByText('3 of 25 labels approved')).toBeVisible();
	await expect(page.getByRole('region', { name: 'Current weekly compilation' })).toContainText(
		'Weekly broadcast draft'
	);
	await expect(page.getByRole('region', { name: 'Current weekly compilation' })).toContainText(
		'1 holds'
	);
	await expect(page.getByRole('region', { name: 'Next actions' })).toContainText(
		'Review 25 incoming labels'
	);
	const accessibility = await new AxeBuilder({ page }).analyze();
	expect(accessibility.violations).toEqual([]);
	await page.getByRole('button', { name: 'Review incoming labels' }).click();
	await expect(page.getByRole('heading', { name: 'Label review' })).toBeVisible();
});
