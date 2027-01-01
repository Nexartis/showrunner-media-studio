// SPDX-License-Identifier: MIT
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
	test('checks 21 live operator schemas and walks five stations with simulated compiler edits and accessibility checks', async ({
		page,
		request
	}) => {
		test.setTimeout(60_000);

		// 1. Live backend contract: /api/local/show-compiler/operator-actions returns all operator schemas
		const actionsRes = await request.get('/api/local/show-compiler/operator-actions');
		expect(actionsRes.ok()).toBe(true);
		const actionsBody = await actionsRes.json();
		const reads = [
			'inspect',
			'list_catalog',
			'programming_audit',
			'bumper_options',
			'replacement_options',
			'preview',
			'render_status',
			'render_queue_list',
			'search_showrunner_library',
			'showrunner_download_status',
			'export_showrunner_playlist'
		];
		const writes: Record<string, string[]> = {
			sync_local: ['confirm'],
			save_corrections: ['confirm', 'expectedRevision', 'updates'],
			replace_bumper: ['compId', 'expectedRevision', 'index', 'currentBumperId', 'replacementId'],
			replace_item: ['compId', 'target', 'expectedRevision', 'currentId', 'replacementId'],
			create_compilation: ['confirm', 'expectedRevision', 'title'],
			save_compilation: ['confirm', 'expectedRevision', 'compilation'],
			render: ['confirm', 'expectedRevision', 'compId', 'expectedDigest'],
			remove_render_job: ['log', 'confirm'],
			download_showrunner_video: ['key', 'confirm'],
			prepare_delivery: ['confirm', 'expectedRevision', 'compId']
		};
		const names = actionsBody.actions.map((action: { name: string }) => action.name);
		expect(names.sort()).toEqual(
			[...reads, ...Object.keys(writes)].map((id) => 'dj_sets_' + id).sort()
		);
		for (const action of actionsBody.actions) {
			const id = action.name.slice('dj_sets_'.length);
			expect(action.annotations.readOnlyHint, action.name).toBe(reads.includes(id));
			expect(action.inputSchema.additionalProperties, action.name).toBe(false);
			if (writes[id]) {
				expect(action.inputSchema.required, action.name).toEqual(
					expect.arrayContaining(writes[id])
				);
			}
		}

		const fixture = createShowCompilerFixture();
		await fixture.install(page);

		// 2. Open the Show Compiler directly
		await page.goto('/?station=compiler');
		const nav = page.getByRole('navigation', { name: 'Showrunner workstation stations' });
		await expect(nav.getByRole('button', { name: 'Show Compiler', exact: true })).toHaveAttribute(
			'aria-current',
			'page'
		);
		// Show Compiler loads in Strip view by default; switch to List view for cue-row inspection
		await expect(page.locator('.strip-card', { hasText: 'Neon Signal' })).toBeVisible({
			timeout: 15_000
		});
		await page.getByTestId('compiler-layout-list').click();
		await expect(page.locator('.cue-row', { hasText: 'Neon Signal' })).toBeVisible({
			timeout: 15_000
		});

		// 3. Running Order CRUD: add catalog clip -> autosave -> verify optimistic revision update
		await page
			.locator('.catalog-row', { hasText: 'Solar Echo' })
			.getByRole('button', { name: 'Add to order' })
			.click();
		await expect
			.poll(() => fixture.savedUpdates.length, { timeout: 5_000 })
			.toBeGreaterThanOrEqual(1);
		expect(fixture.savedUpdates[0]).toMatchObject({ revision: 1 });

		// 4. Open Metadata Corrections drawer via cue overflow menu & close
		const neonRow = page.locator('.cue-row', { hasText: 'Neon Signal' });
		await neonRow.getByRole('button', { name: 'More cue actions' }).dispatchEvent('click');
		await page.getByRole('menuitem', { name: /Full metadata inspector/i }).dispatchEvent('click');
		const drawer = page.getByRole('dialog', { name: 'Media metadata editor' });
		await expect(drawer).toBeVisible();
		await drawer.getByRole('button', { name: 'Close inspector' }).click();

		// 5. Open unified Agent OS Co-Drive rail inside Show Compiler
		const codriveTrigger = page.getByTestId('dock-codrive-button');
		await codriveTrigger.click();
		const codriveRail = page.getByTestId('agent-codrive-rail');
		await expect(codriveRail).toBeVisible();

		// 6. Axe accessibility on ShowCompilerWorkspace with Co-Drive open
		const compilerA11y = await new AxeBuilder({ page }).analyze();
		expect(compilerA11y.violations).toEqual([]);
		await codriveRail.getByRole('button', { name: 'Close Co-Drive' }).click();

		// 7. Live cross-actor revision sync (simulating external MCP agent edit)
		fixture.bumpExternalRevision('MCP Agent Updated Broadcast');
		await page.evaluate(() => window.dispatchEvent(new Event('focus')));
		await expect(page.locator('.comp-title-input')).toHaveValue('MCP Agent Updated Broadcast', {
			timeout: 10_000
		});

		// 8. Station 4 -> Station 5: Master & Deliver + Axe a11y
		await nav.getByRole('button', { name: 'Master & Deliver', exact: true }).click();
		await expect(page).toHaveURL(/[?&]station=master\b/);
		await expect(page.getByRole('heading', { name: 'Master and Deliver' })).toBeVisible();
		await page.getByRole('tab', { name: /Broadcast & Sync/ }).click();
		await expect(
			page.getByRole('heading', { name: /Broadcast Wheels and Delivery/i })
		).toBeVisible();

		const masterA11y = await new AxeBuilder({ page }).analyze();
		expect(masterA11y.violations).toEqual([]);

		// 9. Walk Inbox & Sync, Brand & Label, Research & SIGNAL & Settings cleanly
		await nav.getByRole('button', { name: 'Inbox & Sync', exact: true }).click();
		const inboxTabs = page.getByRole('tablist', { name: 'Inbox and Sync views' });
		await expect(inboxTabs.getByRole('tab', { name: 'Submissions' })).toBeVisible();
		await page.getByRole('link', { name: 'Studio home' }).click();
		await expect(
			page.getByRole('heading', { name: 'Turn submissions into a show.' })
		).toBeVisible();

		await nav.getByRole('button', { name: 'Brand & Label', exact: true }).click();
		await expect(page.getByRole('heading', { name: /Label Review/i })).toBeVisible();

		await nav.getByRole('button', { name: 'Research & SIGNAL', exact: true }).click();
		await expect(page).toHaveURL(/[?&]station=signal\b/);

		await page
			.getByRole('complementary', { name: 'Studio navigation rail' })
			.getByRole('button', { name: 'Settings', exact: true })
			.click();
		await expect(page).toHaveURL(/[?&]station=settings\b/);
	});
});
