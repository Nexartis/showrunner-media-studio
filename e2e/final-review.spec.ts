// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, test, type Page, type Route } from '@playwright/test';

const sha = 'a'.repeat(64);
const projectId = 'qa-final-review';

function draft() {
	return {
		schemaVersion: 1,
		state: 'draft',
		title: 'QA final review',
		clips: [
			{
				id: 'clip-one',
				contentDid: 'did:content:one',
				title: 'Gold Hour',
				artist: 'Blake Brody',
				creatorDid: 'did:creator:one',
				handle: 'X: @blakebrody',
				handleColor: '#ffffff',
				color: '#1e293b',
				durationSeconds: 30,
				sourceDurationSeconds: 60,
				filePath: '/e2e/one.mp4',
				sourceSha256: sha,
				originalFilePath: '/e2e/one.mp4',
				originalSha256: sha,
				sourceKind: 'existing-approved',
				overlayPolicy: 'preserve-source',
				reviewStatus: 'hold',
				holdReasons: ['Creator identity requires review'],
				metadataEvidence: { clearance: 'unverified' }
			}
		],
		audioTracks: [],
		encoder: 'mac-hardware-h264',
		loudnessNormalize: true,
		brandingPolicy: 'preserve-source',
		note: 'Held draft'
	};
}

async function installRoutes(page: Page) {
	let revision = 1;
	let stored = draft();
	const saves: Array<Record<string, unknown>> = [];
	const finalizations: Array<Record<string, unknown>> = [];

	await page.route('**/api/local/compilations**', async (route: Route) => {
		const method = route.request().method();
		const url = new URL(route.request().url());
		if (method === 'GET') {
			if (url.searchParams.has('projectId')) {
				await route.fulfill({
					json: {
						ok: true,
						draft: stored,
						record: { projectId, revision, sha256: sha }
					}
				});
				return;
			}
			await route.fulfill({
				json: {
					ok: true,
					drafts: [
						{
							projectId,
							title: stored.title,
							revision,
							clipCount: 1,
							durationSeconds: 30,
							holdCount: 1
						}
					]
				}
			});
			return;
		}
		if (method === 'PUT') {
			const body = (await route.request().postDataJSON()) as {
				expectedRevision: number;
				draft: ReturnType<typeof draft> & { finalReview?: unknown };
			};
			saves.push(body);
			stored = body.draft;
			revision = body.expectedRevision + 1;
			await route.fulfill({
				json: {
					ok: true,
					draft: stored,
					record: { projectId, revision, sha256: sha }
				}
			});
			return;
		}
		await route.fulfill({ status: 405, body: 'method not allowed' });
	});

	await page.route('**/api/compilation/finalize', async (route) => {
		finalizations.push((await route.request().postDataJSON()) as Record<string, unknown>);
		await route.fulfill({
			json: {
				ok: true,
				projectId,
				revision,
				artifact: {
					outputPath: '/tmp/qa-final/output.mp4',
					sha256: 'c'.repeat(64),
					byteLength: 123456,
					totalDurationSeconds: 30
				},
				playlistHandoff: {
					schema: 'aimvs-showrunner-playlist-handoff/v1',
					saveCompilation: { title: stored.title, items: [] }
				},
				handoffPath: '/tmp/qa-final/showrunner-playlist-handoff.json',
				playlist: {
					status: 'handoff_ready',
					requires: ['showrunner_session'],
					message: 'ready'
				}
			}
		});
	});

	return { saves, finalizations };
}

test('final review is blocked until both roles approve and every hold is resolved', async ({
	page
}) => {
	await installRoutes(page);
	await page.goto(`/?station=compilation&projectId=${projectId}`);
	await expect(page.getByRole('button', { name: 'Final review' })).toBeVisible();
	await page.getByRole('button', { name: 'Final review' }).click();

	await expect(
		page.getByRole('dialog', { name: 'Final review and export approval' })
	).toBeVisible();
	await expect(page.getByRole('status').filter({ hasText: 'BLOCKED' })).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Finalize and prepare OCME handoff' })
	).toBeDisabled();

	await page.getByLabel('operator decision').selectOption('approved');
	await page.getByLabel('curator decision').selectOption('approved');
	await expect(
		page.getByRole('button', { name: 'Finalize and prepare OCME handoff' })
	).toBeDisabled();

	await page.getByRole('button', { name: 'Resolve as Operator' }).click();
	await expect(
		page.getByRole('status').filter({ hasText: 'READY FOR FINAL EXPORT' })
	).toBeVisible();
	await expect(
		page.getByRole('button', { name: 'Finalize and prepare OCME handoff' })
	).toBeEnabled();
});

async function finalizeWithPlaylist(page: Page, playlist: Record<string, unknown>) {
	await page.route('**/api/compilation/finalize', async (route) => {
		await route.fulfill({
			json: {
				ok: true,
				projectId,
				revision: 1,
				artifact: {
					outputPath: '/tmp/qa-final/output.mp4',
					sha256: 'c'.repeat(64),
					byteLength: 123456,
					totalDurationSeconds: 30
				},
				playlistHandoff: { schema: 'aimvs-showrunner-playlist-handoff/v1' },
				handoffPath: '/tmp/qa-final/showrunner-playlist-handoff.json',
				playlist
			}
		});
	});
}

async function runFinalExport(page: Page) {
	await page.goto(`/?station=compilation&projectId=${projectId}`);
	await page.getByRole('button', { name: 'Final review' }).click();
	await page.getByLabel('operator decision').selectOption('approved');
	await page.getByLabel('curator decision').selectOption('approved');
	await page.getByRole('button', { name: 'Resolve as Operator' }).click();
	await page.getByLabel('Target LUFS').fill('-16');
	await page.getByRole('button', { name: 'Finalize and prepare OCME handoff' }).click();
}

test('handoff headline says pending for a pending playlist, not blocked', async ({ page }) => {
	await installRoutes(page);
	await finalizeWithPlaylist(page, { status: 'pending', requires: [], message: 'pending' });
	await runFinalExport(page);

	const result = page.locator('.result[role="status"]');
	await expect(result).toContainText('OCME playlist handoff pending');
	await expect(result).not.toContainText('OCME playlist handoff blocked');
});

test('blocked handoff names a Showrunner session when no requirement is returned', async ({
	page
}) => {
	await installRoutes(page);
	await finalizeWithPlaylist(page, { status: 'blocked', requires: [], message: 'blocked' });
	await runFinalExport(page);

	const result = page.locator('.result[role="status"]');
	await expect(result).toContainText('OCME playlist handoff blocked');
	await expect(result).toContainText('requires the operator to open a Showrunner session');
	await expect(result).not.toContainText('requires:');
});

test('final review saves approvals, renders the wheel and emits the OCME playlist handoff', async ({
	page
}) => {
	const { saves, finalizations } = await installRoutes(page);
	await page.goto(`/?station=compilation&projectId=${projectId}`);
	await page.getByRole('button', { name: 'Final review' }).click();
	await page.getByLabel('operator decision').selectOption('approved');
	await page.getByLabel('curator decision').selectOption('approved');
	await page.getByRole('button', { name: 'Resolve as Operator' }).click();
	await page.getByLabel('Target LUFS').fill('-16');
	await page.getByRole('button', { name: 'Finalize and prepare OCME handoff' }).click();

	await expect(
		page
			.getByRole('status')
			.filter({ hasText: 'Master wheel rendered · OCME playlist handoff ready' })
	).toBeVisible();
	await expect(page.getByText('output.mp4')).toBeVisible();
	expect(saves.length).toBeGreaterThanOrEqual(2);
	expect(saves.at(-1)?.draft).toMatchObject({
		finalReview: {
			operator: { decision: 'approved' },
			curator: { decision: 'approved' }
		}
	});
	expect(finalizations).toHaveLength(1);
	expect(finalizations[0]).toMatchObject({
		projectId,
		finalReview: { audioMastering: { targetLufs: -16 } }
	});
});
