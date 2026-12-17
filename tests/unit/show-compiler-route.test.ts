// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openBrandingReviewStore } from '$lib/server/branding-reviews';

import { createShowCompilerEngine } from '$lib/server/show-compiler/engine';
import { GET as routeGet } from '../../src/routes/api/local/show-compiler/[...path]/+server';

const tempDirs: string[] = [];

afterEach(async () => {
	vi.unstubAllEnvs();
	while (tempDirs.length) {
		const dir = tempDirs.pop()!;
		await rm(dir, { recursive: true, force: true });
	}
});

async function setupFixture() {
	const dir = await mkdtemp(join(tmpdir(), 'show-compiler-engine-'));
	tempDirs.push(dir);
	const clipPath = join(dir, 'clip-a.mp4');
	const bumperPath = join(dir, 'bumper-a.mp4');
	const outsidePath = join(dir, 'secret-unlisted.mp4');
	const clipBytes = Buffer.from('0123456789abcdef-clip-a');
	const bumperBytes = Buffer.from('0123456789abcdef-bumper-a');
	await writeFile(clipPath, clipBytes);
	await writeFile(bumperPath, bumperBytes);
	await writeFile(outsidePath, 'secret');

	const clipSha = createHash('sha256').update(clipBytes).digest('hex');
	const bumperSha = createHash('sha256').update(bumperBytes).digest('hex');

	const catalog = {
		schema: 'aimvs-catalog/v1',
		items: [
			{
				id: clipPath,
				path: clipPath,
				name: 'Clip A',
				title: 'Clip A',
				kind: 'clip',
				durationSeconds: 180,
				sha256: clipSha,
				contentDid: 'did:webvh:aimvs:content:clip-a',
				creatorDid: 'did:webvh:aimvs:creator:artist-a',
				creatorName: 'Artist A'
			},
			{
				id: bumperPath,
				path: bumperPath,
				name: 'Bumper A',
				title: 'Bumper A',
				kind: 'bumper',
				durationSeconds: 10,
				sha256: bumperSha
			}
		]
	};
	const state = {
		schema: 'aimvs-editor-state/v1',
		revision: 1,
		comps: [
			{
				id: 'comp-01',
				name: 'Weekly Show 1',
				title: 'Weekly Show 1',
				clipIds: [clipPath],
				items: [{ id: clipPath, kind: 'clip' }],
				explicitStationCues: true
			}
		]
	};
	await writeFile(join(dir, 'catalog-v2.json'), JSON.stringify(catalog, null, 2));
	await writeFile(join(dir, 'state-v2.json'), JSON.stringify(state, null, 2));

	const engine = createShowCompilerEngine({
		out: dir,
		repoRoot: process.cwd(),
		baseApiPath: '/api/local/show-compiler'
	});
	return { dir, clipPath, bumperPath, outsidePath, clipSha, engine };
}

it('quick-tag updates the configured branding store outside the compiler output layout', async () => {
	const { engine, dir, clipPath, clipSha } = await setupFixture();
	const dbPath = join(dir, 'configured', 'brand-label.db');
	vi.stubEnv('MEDIA_STUDIO_BRANDING_DB_PATH', dbPath);
	const store = openBrandingReviewStore();
	try {
		store.upsert({
			sourceSha256: clipSha,
			sourcePath: clipPath,
			title: 'Fixture clip',
			artist: 'Fixture artist',
			handle: '',
			platform: 'X',
			template: 'collection-standard',
			decision: 'pending',
			note: '',
			reviewerName: '',
			researchStatus: 'pending',
			research: {},
			contentTags: []
		});
		const response = await engine.handle(...req('quick-tag', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ itemId: clipPath, tags: ['bumper'] })
		}));
		expect(response.status).toBe(200);
		expect(store.get(clipSha)).toMatchObject({ template: 'bumper', contentTags: ['bumper'] });
	} finally {
		store.close();
	}
});

function req(subPath: string, init: RequestInit = {}): [Request, string] {
	return [new Request(`http://127.0.0.1:5176/api/local/show-compiler/${subPath}`, init), subPath];
}

describe('show-compiler SvelteKit engine & route', () => {
	it('serves catalog, state, plan, programming-audit, operator-actions, and render-queue', async () => {
		const { engine } = await setupFixture();

		const catalogRes = await engine.handle(...req('catalog'));
		expect(catalogRes.status).toBe(200);
		const catalog = await catalogRes.json();
		expect(catalog.items).toHaveLength(2);

		const stateRes = await engine.handle(...req('state'));
		expect(stateRes.status).toBe(200);
		expect((await stateRes.json()).revision).toBe(1);

		const planRes = await engine.handle(...req('plan'));
		expect(planRes.status).toBe(200);
		const planBody = await planRes.json();
		expect(planBody.schema).toBe('aimvs-editor-plan-status/v1');
		expect(planBody.comps).toHaveLength(1);
		expect(planBody.comps[0].planned).toBe(true);

		const auditRes = await engine.handle(...req('programming-audit'));
		expect(auditRes.status).toBe(200);
		expect((await auditRes.json()).ok).toBe(true);

		const actionsRes = await engine.handle(...req('operator-actions'));
		expect(actionsRes.status).toBe(200);
		const actions = await actionsRes.json();
		expect(actions.actions).toHaveLength(21);

		const queueRes = await engine.handle(...req('render-queue'));
		expect(queueRes.status).toBe(200);
		expect((await queueRes.json()).jobs).toEqual([]);
	});

	it('creates compilations with revision fencing and supports optimistic state updates + 409 conflicts', async () => {
		const { engine, clipPath, bumperPath } = await setupFixture();

		const staleCreate = await engine.handle(
			...req('compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Show 2', revision: 99 })
			})
		);
		expect(staleCreate.status).toBe(409);

		const createdRes = await engine.handle(
			...req('compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Show 2', revision: 1 })
			})
		);
		expect(createdRes.status).toBe(201);
		const created = await createdRes.json();
		expect(created.revision).toBe(2);
		expect(created.compilation.id).toBe('comp-02');

		const state = await (await engine.handle(...req('state'))).json();
		const comp01 = state.comps[0];
		const updatedComp01 = {
			...comp01,
			items: [
				{ id: bumperPath, kind: 'bumper', role: 'intro' },
				{ id: clipPath, kind: 'clip' }
			]
		};
		const saveRes = await engine.handle(
			...req('state', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: 2,
					updates: [{ before: comp01, after: updatedComp01 }]
				})
			})
		);
		expect(saveRes.status).toBe(200);
		expect((await saveRes.json()).revision).toBe(3);

		// Re-sending stale `before` triggers 409 state_edit_conflict
		const conflictRes = await engine.handle(
			...req('state', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: 2,
					updates: [{ before: comp01, after: updatedComp01 }]
				})
			})
		);
		expect(conflictRes.status).toBe(409);
		expect((await conflictRes.json()).error).toBe('state_edit_conflict');
	});

	it('stamps server-owned sha256 on corrections and refuses stale revisions', async () => {
		const { engine, clipPath, clipSha } = await setupFixture();

		const putRes = await engine.handle(
			...req('corrections', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: 0,
					entries: {
						[clipPath]: {
							creatorName: 'Updated Artist',
							sha256: 'f'.repeat(64)
						}
					}
				})
			})
		);
		expect(putRes.status).toBe(200);
		const saved = await putRes.json();
		expect(saved.revision).toBe(1);
		expect(saved.entries[clipPath].creatorName).toBe('Updated Artist');
		expect(saved.entries[clipPath].sha256).toBe(clipSha);

		const staleRes = await engine.handle(
			...req('corrections', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ revision: 0, entries: {} })
			})
		);
		expect(staleRes.status).toBe(409);
		expect((await staleRes.json()).error).toBe('corrections_revision_mismatch');
	});

	it('rebuilds a 24-bit render and reuses current float audio only in the requested output', async () => {
		const { dir, engine } = await setupFixture();
		const plan = (await (await engine.handle(...req('plan'))).json()).comps[0].plan;
		const compDir = join(dir, 'review-renders', 'comp-01');
		await mkdir(compDir, { recursive: true });
		const draft = join(compDir, 'dj-sets-comp-01-v2.mp4');
		await writeFile(draft, 'fixture');
		await writeFile(join(compDir, 'render-plan.json'), JSON.stringify(plan));
		const info = await stat(draft);
		const setFormat = async (pcm: object) => writeFile(
			join(compDir, 'compilation.json'),
			JSON.stringify({
				pcm,
				planDigest: plan.digest,
				targetFrames: plan.targetFrames,
				totalFrames: plan.totalFrames,
				artifact: { bytes: info.size, mtimeMs: info.mtimeMs }
			})
		);
		const steps = async () => {
			const res = await engine.handle(...req('render', {
				method: 'POST',
				body: JSON.stringify({ compId: 'comp-01', purpose: 'review', dryRun: true, audio: true })
			}));
			expect(res.status).toBe(200);
			return (await res.json()).jobs[0].steps.map((step: { kind: string }) => step.kind);
		};
		const audio = join(compDir, 'programme-audio.wav');
		await writeFile(audio, 'fixture');
		await setFormat({ format: 'pcm_s24le' });
		expect(await steps()).toEqual(['render', 'master']);
		await setFormat({ format: 'pcm_f32le', version: 2 });
		expect(await steps()).toEqual(['master']);
		await rm(audio);
		expect(await steps()).toEqual(['render', 'master']);
	});

	it('previews plans, runs render dryRun, enforces Range streaming on catalog media, and blocks showrunner-cache static reads', async () => {
		const { engine, clipPath, bumperPath, outsidePath } = await setupFixture();

		const planStatus = await (await engine.handle(...req('plan'))).json();
		const digest = planStatus.comps[0].plan.digest;

		const dryRunRes = await engine.handle(
			...req('render', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					compId: 'comp-01',
					revision: 1,
					expectedDigests: { 'comp-01': digest },
					dryRun: true,
					audio: true
				})
			})
		);
		expect(dryRunRes.status).toBe(200);
		const dryRun = await dryRunRes.json();
		expect(dryRun.dryRun).toBe(true);
		expect(dryRun.jobs[0].steps.length).toBeGreaterThan(0);

		const rangeRes = await engine.handle(
			...req(`media?path=${encodeURIComponent(clipPath)}`, {
				headers: { range: 'bytes=0-3' }
			})
		);
		expect(rangeRes.status).toBe(206);
		expect(rangeRes.headers.get('content-range')).toBe('bytes 0-3/23');
		expect(await rangeRes.text()).toBe('0123');

		const forbiddenMedia = await engine.handle(...req(`media?path=${encodeURIComponent(outsidePath)}`));
		expect(forbiddenMedia.status).toBe(403);

		// Cataloged media removed from disk returns 404 (offline), not 403
		await rm(bumperPath);
		const offlineMedia = await engine.handle(...req(`media?path=${encodeURIComponent(bumperPath)}`));
		expect(offlineMedia.status).toBe(404);

		const forbiddenCache = await engine.handle(...req('files/showrunner-cache/library-index.json'));
		expect(forbiddenCache.status).toBe(403);
	});

	it('refuses unauthenticated / non-local requests at the SvelteKit route guard', async () => {
		const res = await routeGet({
			request: new Request('https://studio.musicvideoshow.ai/api/local/show-compiler/plan'),
			url: new URL('https://studio.musicvideoshow.ai/api/local/show-compiler/plan'),
			params: { path: 'plan' },
			locals: { user: null },
			platform: undefined
		} as never);
		expect([401, 503]).toContain(res.status);
	});

	it('initializes an empty drafts workspace idempotently via POST /init', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'show-compiler-init-'));
		tempDirs.push(dir);
		const engine = createShowCompilerEngine({
			out: dir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		const initFirst = await engine.handle(...req('init', { method: 'POST' }));
		expect(initFirst.status).toBe(201);
		expect(await initFirst.json()).toMatchObject({
			ok: true,
			initialized: true,
			alreadyExists: false,
			out: dir,
			revision: 0
		});

		const stateRes = await engine.handle(...req('state'));
		expect(stateRes.status).toBe(200);
		expect(await stateRes.json()).toMatchObject({
			revision: 0,
			comps: [],
			out: dir
		});

		const createRes = await engine.handle(
			...req('compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'First Show', revision: 0 })
			})
		);
		expect(createRes.status).toBe(201);

		const initSecond = await engine.handle(...req('init', { method: 'POST' }));
		expect(initSecond.status).toBe(200);
		expect(await initSecond.json()).toMatchObject({
			ok: true,
			initialized: false,
			alreadyExists: true,
			out: dir,
			revision: 1
		});
	});

	it('cold-starts cleanly on a brand-new empty directory across all read and mutation endpoints with zero 404/500 crashes', async () => {
		const parentDir = await mkdtemp(join(tmpdir(), 'show-compiler-cold-start-'));
		tempDirs.push(parentDir);
		const dir = join(parentDir, 'fresh-dj-sets-out');
		const engine = createShowCompilerEngine({
			out: dir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		// Concurrent initial boot reads (mirrors ShowCompilerWorkspace.loadAll())
		const [stateRes, catalogRes, planRes, auditRes, analyticsRes] = await Promise.all([
			engine.handle(...req('state')),
			engine.handle(...req('catalog')),
			engine.handle(...req('plan')),
			engine.handle(...req('programming-audit')),
			engine.handle(...req('analytics'))
		]);
		expect(stateRes.status).toBe(200);
		expect(catalogRes.status).toBe(200);
		expect(planRes.status).toBe(200);
		expect(auditRes.status).toBe(200);
		expect(analyticsRes.status).toBe(200);

		const stateBody = await stateRes.json();
		expect(stateBody).toMatchObject({ schema: 'aimvs-dj-sets-state/v2', revision: 0, comps: [], out: dir });
		const catalogBody = await catalogRes.json();
		expect(catalogBody).toMatchObject({ schema: 'aimvs-dj-sets-catalog/v2', items: [] });
		const planBody = await planRes.json();
		expect(planBody).toMatchObject({ revision: 0, comps: [] });

		// Mutations directly on fresh workspace (also verify a second uninitialized engine instance per mutation)
		const createA = await engine.handle(
			...req('compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Show A', revision: 0 })
			})
		);
		expect(createA.status).toBe(201);
		const createB = await engine.handle(
			...req('compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'Show B', revision: 1 })
			})
		);
		expect(createB.status).toBe(201);

		const reorderRes = await engine.handle(
			...req('compilations/reorder', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ order: ['comp-02', 'comp-01'], revision: 2 })
			})
		);
		expect(reorderRes.status).toBe(200);

		const moveCueRes = await engine.handle(
			...req('compilations/move-cue', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					fromCompId: 'comp-01',
					fromIndex: 0,
					toCompId: 'comp-02',
					toIndex: 0,
					revision: 3
				})
			})
		);
		expect(moveCueRes.status).toBe(400);
		expect((await moveCueRes.json()).error).toBe('cue_index_out_of_range');

		const saveRes = await engine.handle(
			...req('state', {
				method: 'PUT',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					revision: 3,
					comps: [
						{ id: 'comp-02', name: 'Show B', title: 'Show B Renamed', clipIds: [], items: [], explicitStationCues: true },
						{ id: 'comp-01', name: 'Show A', title: 'Show A', clipIds: [], items: [], explicitStationCues: true }
					]
				})
			})
		);
		expect(saveRes.status).toBe(200);

		const postPlanRes = await engine.handle(
			...req('plan', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					id: 'comp-01',
					name: 'Show A',
					title: 'Show A',
					clipIds: [],
					items: [],
					explicitStationCues: true,
					expectedRevision: 4
				})
			})
		);
		expect(postPlanRes.status).toBe(200);

		const deliveryRes = await engine.handle(
			...req('delivery-package', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ compId: 'comp-01', revision: 4 })
			})
		);
		expect(deliveryRes.status).toBe(409);
		expect((await deliveryRes.json()).error).toBe('delivery_master_not_current');

		const renderRes = await engine.handle(
			...req('render', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ compId: 'comp-01', revision: 4, dryRun: true })
			})
		);
		expect(renderRes.status).toBe(422);
		expect((await renderRes.json()).error).toBe('render_plan_refused');

		const deleteRes = await engine.handle(...req('compilations?compId=comp-02&revision=4', { method: 'DELETE' }));
		expect(deleteRes.status).toBe(200);

		// Also verify a brand-new engine where the VERY FIRST request is a write (POST /compilations)
		const dir2 = join(parentDir, 'fresh-write-first');
		const engine2 = createShowCompilerEngine({
			out: dir2,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});
		const firstWrite = await engine2.handle(
			...req('compilations', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ title: 'First Cold Write', revision: 0 })
			})
		);
		expect(firstWrite.status).toBe(201);
	});
});
