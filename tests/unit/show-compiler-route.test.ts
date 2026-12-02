// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { createShowCompilerEngine } from '$lib/server/show-compiler/engine';
import { GET as routeGet } from '../../src/routes/api/local/show-compiler/[...path]/+server';

const tempDirs: string[] = [];

afterEach(async () => {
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
		expect(actions.actions).toHaveLength(18);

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

		const missing = await engine.handle(...req('state'));
		expect(missing.status).toBe(404);
		expect((await missing.json()).out).toBe(dir);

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
});
