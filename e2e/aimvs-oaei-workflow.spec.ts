// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page, type Route } from '@playwright/test';

const CLIP_A_ID = '/mock/library/clip-a.mp4';
const CLIP_B_ID = '/mock/library/clip-b.mp4';
const BUMPER_A_ID = '/mock/library/bumper-a.mp4';
const DIGEST_A = 'a'.repeat(64);
const DIGEST_B = 'b'.repeat(64);

interface MockComp {
	id: string;
	name: string;
	title: string;
	clipIds: string[];
	items: Array<{ id: string; kind: 'clip' | 'bumper'; role?: 'intro' | 'end' | 'premiere' }>;
	explicitStationCues: boolean;
}

function createShowCompilerFixture() {
	let revision = 1;
	let forceNextSaveConflict = false;
	const comps: MockComp[] = [
		{
			id: 'comp-01',
			name: 'Weekly Broadcast 1',
			title: 'Weekly Broadcast 1',
			clipIds: [CLIP_A_ID],
			items: [{ id: CLIP_A_ID, kind: 'clip' }],
			explicitStationCues: true
		}
	];
	const catalog = {
		items: [
			{
				id: CLIP_A_ID,
				path: CLIP_A_ID,
				name: 'Clip A',
				title: 'Neon Signal',
				artist: 'Artist Alpha',
				creatorName: 'Artist Alpha',
				creatorDid: 'did:webvh:aimvs:creator:alpha',
				contentDid: 'did:webvh:aimvs:content:clip-a',
				kind: 'clip' as const,
				durationSeconds: 185,
				sha256: '1'.repeat(64)
			},
			{
				id: CLIP_B_ID,
				path: CLIP_B_ID,
				name: 'Clip B',
				title: 'Solar Echo',
				artist: 'Artist Beta',
				creatorName: 'Artist Beta',
				creatorDid: 'did:webvh:aimvs:creator:beta',
				contentDid: 'did:webvh:aimvs:content:clip-b',
				kind: 'clip' as const,
				durationSeconds: 210,
				sha256: '2'.repeat(64)
			},
			{
				id: BUMPER_A_ID,
				path: BUMPER_A_ID,
				name: 'Bumper A',
				title: 'Station Ident',
				kind: 'bumper' as const,
				durationSeconds: 8,
				sha256: '3'.repeat(64)
			}
		]
	};
	const corrections: {
		schema: string;
		revision: number;
		updatedAt: string | null;
		entries: Record<string, Record<string, unknown>>;
	} = {
		schema: 'aimvs-dj-sets-corrections/v1',
		revision: 0,
		updatedAt: null,
		entries: {}
	};
	const savedUpdates: Array<Record<string, unknown>> = [];

	function buildPlanStatus() {
		return {
			schema: 'aimvs-editor-plan-status/v1',
			revision,
			fps: 30,
			reviewOnly: false,
			approvalPending: false,
			programming: { ok: true, issues: [] },
			comps: comps.map((comp) => {
				const totalSeconds = comp.items.reduce((sum, item) => {
					const found = catalog.items.find((entry) => entry.id === item.id);
					return sum + (found?.durationSeconds ?? 180);
				}, 0);
				return {
					compId: comp.id,
					name: comp.name,
					title: comp.title,
					runtimeSeconds: totalSeconds,
					targetSeconds: 3600,
					plan: {
						digest: comp.items.length > 1 ? DIGEST_B : DIGEST_A,
						title: comp.title,
						fps: 30,
						totalFrames: totalSeconds * 30,
						targetFrames: 3600 * 30,
						sourceSeconds: totalSeconds,
						productionMedia: true,
						segments: comp.items.map((item, idx) => ({
							id: item.id,
							kind: item.kind,
							role: item.role,
							startFrame: idx * 300,
							frameCount: 300,
							durationSeconds: 185
						}))
					},
					refusal: null,
					rendered: true,
					renderedPlan: null,
					technicalIssues: [],
					deliveryReadiness: { ok: true, ready: true, issues: [] },
					renderJob: null,
					reviewRender: null,
					broadcastMaster: {
						integratedLufs: -23.0,
						truePeakDbtp: -1.5,
						profileCurrent: true,
						bound: true
					},
					matchesRender: true,
					planned: true,
					exact: true
				};
			})
		};
	}

	async function install(page: Page) {
		await page.route('**/api/local/show-compiler/**', async (route: Route) => {
			const url = new URL(route.request().url());
			const method = route.request().method();
			const sub = url.pathname.replace(/^.*\/api\/local\/show-compiler\//, '');

			// Keep real /operator-actions live so we test the real backend contract
			if (sub === 'operator-actions') {
				await route.continue();
				return;
			}
			if (sub === 'state' && method === 'GET') {
				await route.fulfill({
					json: {
						schema: 'aimvs-dj-sets-state/v2',
						revision,
						out: '/mock/dj-sets-drafts-v2',
						comps
					}
				});
				return;
			}
			if (sub === 'state' && method === 'PUT') {
				const body = (await route.request().postDataJSON()) as {
					revision: number;
					updates?: Array<{ before: MockComp; after: MockComp }>;
				};
				savedUpdates.push(body);
				if (forceNextSaveConflict) {
					forceNextSaveConflict = false;
					await route.fulfill({
						status: 409,
						json: {
							ok: false,
							error: 'state_edit_conflict',
							revision,
							conflicts: [{ id: comps[0].id, latest: comps[0] }]
						}
					});
					return;
				}
				for (const upd of body.updates ?? []) {
					const idx = comps.findIndex((c) => c.id === upd.after.id);
					if (idx >= 0) comps[idx] = upd.after;
				}
				revision += 1;
				await route.fulfill({ json: { ok: true, revision, saved: comps } });
				return;
			}
			if (sub === 'catalog' && method === 'GET') {
				await route.fulfill({ json: catalog });
				return;
			}
			if (sub === 'corrections' && method === 'GET') {
				await route.fulfill({ json: corrections });
				return;
			}
			if (sub === 'corrections' && method === 'PUT') {
				const body = (await route.request().postDataJSON()) as {
					entries: Record<string, Record<string, unknown> | null>;
				};
				for (const [id, entry] of Object.entries(body.entries)) {
					if (entry === null) delete corrections.entries[id];
					else corrections.entries[id] = entry;
				}
				corrections.revision += 1;
				corrections.updatedAt = new Date().toISOString();
				await route.fulfill({ json: { ok: true, ...corrections } });
				return;
			}
			if (sub === 'plan' && method === 'GET') {
				await route.fulfill({ json: buildPlanStatus() });
				return;
			}
			if (sub === 'plan' && method === 'POST') {
				const summary = buildPlanStatus().comps[0];
				await route.fulfill({
					json: {
						plan: summary.plan,
						refusal: null,
						revision,
						technicalIssues: [],
						programming: { ok: true, issues: [] },
						deliveryReadiness: { ok: true, issues: [] }
					}
				});
				return;
			}
			if (sub === 'programming-audit' && method === 'GET') {
				await route.fulfill({ json: { ok: true, revision, issues: [] } });
				return;
			}
			if (sub === 'render-queue' && method === 'GET') {
				await route.fulfill({ json: { ok: true, jobs: [] } });
				return;
			}
			if (sub === 'showrunner-playlist' && method === 'GET') {
				await route.fulfill({
					json: {
						ok: true,
						compId: 'comp-01',
						title: comps[0].title,
						revision,
						digest: DIGEST_A,
						entries: [
							{
								order: 1,
								title: 'Neon Signal',
								creatorName: 'Artist Alpha',
								handle: '@alpha',
								contentDid: 'did:webvh:aimvs:content:clip-a'
							}
						],
						omitted: [],
						timecodedProgramme: [
							{
								order: 1,
								kind: 'clip',
								title: 'Neon Signal',
								creatorName: 'Artist Alpha',
								startSeconds: 0,
								durationSeconds: 185
							}
						],
						wheel: null
					}
				});
				return;
			}
			if (sub === 'delivery-package' && method === 'POST') {
				await route.fulfill({
					json: {
						ok: true,
						compId: 'comp-01',
						version: 'pkg-20261202-abcdef123456',
						directory: '/mock/dj-sets-drafts-v2/deliveries/comp-01/pkg-20261202',
						manifestPath: '/mock/dj-sets-drafts-v2/deliveries/comp-01/pkg-20261202/manifest.json',
						masterPath: '/mock/dj-sets-drafts-v2/deliveries/comp-01/pkg-20261202/master.mp4',
						cueSheetPath: '/mock/dj-sets-drafts-v2/deliveries/comp-01/pkg-20261202/cues.csv',
						sha256: 'e'.repeat(64)
					}
				});
				return;
			}
			await route.continue();
		});
	}

	return {
		install,
		savedUpdates,
		bumpExternalRevision(newTitle: string) {
			comps[0] = { ...comps[0], title: newTitle, name: newTitle };
			revision += 1;
			return revision;
		},
		armSaveConflict() {
			forceNextSaveConflict = true;
		}
	};
}

test.describe('AIMVS Media Studio — End-to-End 5-Station & OAEI Workflow', () => {
	test('walks all 5 stations, verifies 18 operator actions, OAEI Co-Pilot L1-L3 guardrails, cross-actor sync, delivery, and a11y', async ({
		page,
		request
	}) => {
		test.setTimeout(60_000);

		// 1. Live backend contract: /api/local/show-compiler/operator-actions returns all 18 schemas
		const actionsRes = await request.get('/api/local/show-compiler/operator-actions');
		expect(actionsRes.ok()).toBe(true);
		const actionsBody = await actionsRes.json();
		expect(actionsBody.actions).toHaveLength(18);

		const fixture = createShowCompilerFixture();
		await fixture.install(page);

		// 2. Boot into default Station 4 (Show Compiler)
		await page.goto('/');
		const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
		await expect(nav.getByRole('button', { name: 'Show Compiler', exact: true })).toHaveAttribute(
			'aria-current',
			'page'
		);
		await expect(page.locator('.cue-row', { hasText: 'Neon Signal' })).toBeVisible({
			timeout: 15_000
		});

		// 3. Running Order CRUD: add catalog clip -> autosave -> verify optimistic revision update
		await page
			.locator('.catalog-row', { hasText: 'Solar Echo' })
			.getByRole('button', { name: 'Add to order' })
			.click();
		await expect.poll(() => fixture.savedUpdates.length, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
		expect(fixture.savedUpdates[0]).toMatchObject({ revision: 1 });

		// 4. Open Metadata Corrections drawer & close
		await page
			.locator('.cue-row', { hasText: 'Neon Signal' })
			.getByRole('button', { name: 'Inspect metadata' })
			.click();
		const drawer = page.getByRole('complementary', { name: 'Media metadata and review drawer' });
		await expect(drawer).toBeVisible();
		await drawer.getByRole('button', { name: 'Close drawer' }).click();

		// 5. Open OAEI Director Co-Pilot inside Show Compiler (real /api/agent/chat)
		const directorToggle = page.getByRole('button', { name: 'Director', exact: true });
		await directorToggle.click();
		await expect(directorToggle).toHaveAttribute('aria-pressed', 'true');
		const copilot = page.getByRole('complementary', { name: 'AI Master Director & Flow Co-Pilot' });
		await expect(copilot).toBeVisible();

		// 5a. Read-only guardrail + OAEI L3 evidence (unattested KYM + real requestId)
		await copilot.getByRole('button', { name: /Evidence|L3/i }).click();
		await copilot.getByRole('textbox').fill('what are your capabilities?');
		await copilot.getByRole('textbox').press('Enter');
		await expect(copilot).toContainText(/Read-only response/i);
		await expect(copilot).toContainText(/unattested/i);

		// 5b. OAEI proposal -> opens Programming Audit modal cleanly
		await copilot.getByRole('textbox').fill('open programming audit');
		await copilot.getByRole('textbox').press('Enter');
		await expect(page.getByRole('dialog', { name: 'Programming audit' })).toBeVisible();
		await page.getByRole('dialog', { name: 'Programming audit' }).getByRole('button', { name: 'Close' }).click();

		// 5c. Operator-gated export guardrail -> opens Review Render modal, never auto-starts render
		await copilot.getByRole('textbox').fill('render master');
		await copilot.getByRole('textbox').press('Enter');
		await expect(page.getByRole('dialog', { name: 'Render compilation' })).toBeVisible();
		await page
			.getByRole('dialog', { name: 'Render compilation' })
			.getByRole('button', { name: 'Close' })
			.click();

		// 6. Axe accessibility on ShowCompilerWorkspace with OAEI Co-Pilot open
		const compilerA11y = await new AxeBuilder({ page })
			.disableRules(['color-contrast', 'region'])
			.analyze();
		expect(compilerA11y.violations).toEqual([]);

		// 7. Live cross-actor revision sync (simulating external MCP agent edit)
		fixture.bumpExternalRevision('MCP Agent Updated Broadcast');
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect(page.locator('.status-banner')).toContainText('Synced external update (r3)');
		await expect(page.locator('.comp-title-input')).toHaveValue('MCP Agent Updated Broadcast');

		// 8. Non-destructive conflict preservation when dirty
		fixture.armSaveConflict();
		await page.locator('.comp-title-input').fill('Operator Local Unsaved Edit');
		await page.locator('.comp-title-input').blur();
		await expect(page.getByRole('button', { name: 'Review save conflict' })).toBeVisible({
			timeout: 5_000
		});
		await page.getByRole('button', { name: 'Review save conflict' }).click();
		await expect(page.getByRole('dialog', { name: 'Save conflict' })).toBeVisible();
		await page.getByRole('dialog', { name: 'Save conflict' }).getByRole('button', { name: 'Close' }).click();
		// Accept clean navigation to Station 5 even with dirty state
		page.once('dialog', (dialog) => dialog.accept());

		// 9. Station 5: Master & Deliver -> prepare versioned delivery package + Axe a11y
		await nav.getByRole('button', { name: 'Master & Deliver', exact: true }).click();
		await expect(page).toHaveURL(/[?&]station=master\b/);
		await expect(page.getByRole('tab', { name: 'Broadcast Wheels & Delivery' })).toBeVisible();
		await page.getByRole('button', { name: 'Prepare Delivery Package', exact: true }).click();
		await expect(page.getByRole('status')).toContainText('pkg-20261202');

		const masterA11y = await new AxeBuilder({ page })
			.disableRules(['color-contrast', 'region'])
			.analyze();
		expect(masterA11y.violations).toEqual([]);

		// 10. Walk Stations 1, 2, 3 & Settings cleanly
		await nav.getByRole('button', { name: 'Inbox & Sync', exact: true }).click();
		await expect(page.getByRole('tab', { name: 'Submissions' })).toBeVisible();
		await page.getByRole('tab', { name: 'Weekly Overview' }).click();
		await expect(
			page.getByRole('heading', { name: 'Every video. One broadcast. Ready to air.' })
		).toBeVisible();

		await nav.getByRole('button', { name: 'Brand & Label', exact: true }).click();
		await expect(page.getByRole('tab', { name: 'Branding Review & SIGNAL' })).toBeVisible();
		await page.getByRole('tab', { name: 'Overlay & Template Designer' }).click();

		await nav.getByRole('button', { name: 'Library & Curation', exact: true }).click();
		await expect(page.getByRole('tab', { name: 'Local Curation' })).toBeVisible();
		await page.getByRole('tab', { name: 'Showrunner Branded Library' }).click();

		await nav.getByRole('button', { name: 'Settings', exact: true }).click();
		await expect(page).toHaveURL(/[?&]station=settings\b/);
	});
});
