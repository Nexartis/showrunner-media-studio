// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile, rename, symlink, stat, unlink, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';
import { readSavedProduction } from '../../scripts/dj-sets-production-gate.mts';

describe('DJ Sets editor isolated HTTP boundary', () => {
	let root: string;
	let out: string;
	let source: string;
	let base: string;
	let child: ChildProcess;
	let catalog: { items: Array<Record<string, unknown>> };
	beforeAll(async () => {
		root = await mkdtemp(join(tmpdir(), 'aimvs-editor-test-'));
		out = root;
		source = join(out, 'source.mp4');
		await writeFile(source, '0123456789');
		catalog = { items: [{ id: 'clip-1', kind: 'clip', path: source, sha256: 'a'.repeat(64), durationSeconds: 10 }] };
		await writeFile(join(out, 'catalog-v2.json'), JSON.stringify(catalog));
		await writeFile(join(out, 'state-v2.json'), JSON.stringify({ revision: 1, comps: [{ id: 'comp-01', name: 'One', title: 'One', targetMinutes: 30, clipIds: ['clip-1'] }] }));
		const socket = createServer();
		socket.listen(0, '127.0.0.1');
		await once(socket, 'listening');
		const port = (socket.address() as { port: number }).port;
		await new Promise<void>((done) => socket.close(() => done()));
		base = 'http://127.0.0.1:' + port;
		child = spawn(process.execPath, ['scripts/dj-sets-editor-server.mjs', out, String(port)], {
			cwd: resolve('.'), env: { ...process.env, DJ_SETS_REVIEW_ONLY: '0', DJ_SETS_APPROVAL_PENDING: '0' }, stdio: ['ignore', 'pipe', 'pipe']
		});
		let error = '';
		child.stderr?.on('data', (data) => { error += data; });
		await new Promise<void>((done, reject) => {
			const timeout = setTimeout(() => reject(new Error('Server startup timeout: ' + error)), 10000);
			child.stdout?.on('data', (data) => { if (String(data).includes('editor on')) { clearTimeout(timeout); done(); } });
			child.once('exit', (code) => { clearTimeout(timeout); reject(new Error('Server exit ' + code + ': ' + error)); });
		});
	}, 15000);
	afterAll(async () => {
		if (child && child.exitCode === null) { const exited = once(child, 'exit'); child.kill('SIGTERM'); await exited; }
		if (root) await rm(root, { recursive: true, force: true });
	});
	const json = async (path: string, body: unknown) => fetch(base + path, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

	it('serializes simultaneous correction saves and binds source digest by item ID', async () => {
		const replies = await Promise.all(['First', 'Second'].map((artist) => json('/api/corrections', { revision: 0, entries: { 'clip-1': { artist, sha256: 'b'.repeat(64) } } })));
		expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
		const result = await (await fetch(base + '/api/corrections')).json();
		expect(result.revision).toBe(1);
		expect(result.entries['clip-1'].sha256).toBe('a'.repeat(64));
		expect(['First', 'Second']).toContain(result.entries['clip-1'].artist);
	});
	it('serializes state revisions without losing the winner', async () => {
		const original = await (await fetch(base + '/api/state')).json();
		const replies = await Promise.all(['First', 'Second'].map((title) => json('/api/state', { ...original, comps: [{ ...original.comps[0], title }] })));
		expect(replies.map((r) => r.status).sort()).toEqual([200, 409]);
		expect((await (await fetch(base + '/api/state')).json()).revision).toBe(2);
	});
	it('autosaves the exact working compilation and refuses to overwrite a competing update', async () => {
		const original = await (await fetch(base + '/api/state')).json();
		const before = original.comps[0];
		const after = { ...before, title: 'My autosaved order', explicitStationCues: true,
			items: [{ id: 'clip-1', kind: 'clip' }] };
		const accepted = await json('/api/state', { revision: original.revision, updates: [{ before, after }] });
		expect(accepted.status).toBe(200);
		const { revision, saved } = await accepted.json();
		expect(saved).toEqual([expect.objectContaining({ title: after.title, explicitStationCues: true, items: after.items })]);
		const refused = await json('/api/state', { revision: original.revision, updates: [{ before, after: { ...after, title: 'Competing edit' } }] });
		expect(refused.status).toBe(409);
		expect(await refused.json()).toMatchObject({ error: 'state_edit_conflict', revision,
			conflicts: [{ id: after.id, latest: saved[0] }] });
		expect(await (await fetch(base + '/api/state')).json()).toMatchObject({ revision, comps: saved });
	});
	it('derives runtime from whole selected cues and preserves optional legacy target metadata', async () => {
		const state = await (await fetch(base + '/api/state')).json();
		const comp = { ...state.comps[0], targetMinutes: 47.349 / 60 };
		const preview = await fetch(base + '/api/plan', {
			method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(comp)
		});
		expect(preview.status).toBe(200);
		expect((await preview.json()).plan).toMatchObject({ targetFrames: 300, totalFrames: 300 });
		expect((await json('/api/state', { ...state, comps: [comp] })).status).toBe(200);
		const saved = await (await fetch(base + '/api/state')).json();
		expect(saved.comps[0].targetMinutes).toBe(1420 / 1800);
		expect((await (await fetch(base + '/api/plan')).json()).comps[0]).toMatchObject({
			runtimeSeconds: 10, targetSeconds: 10, fillSeconds: 0, over: false
		});
		const withoutTarget = { ...saved.comps[0] };
		delete withoutTarget.targetMinutes;
		expect((await json('/api/state', { ...saved, comps: [withoutTarget] })).status).toBe(200);
		const untargeted = await (await fetch(base + '/api/state')).json();
		expect(untargeted.comps[0]).not.toHaveProperty('targetMinutes');
		expect((await (await fetch(base + '/api/plan')).json()).comps[0].runtimeSeconds).toBe(10);
		const invalid = await json('/api/state', { ...untargeted, comps: [{ ...comp, targetMinutes: '30' }] });
		expect(invalid.status).toBe(400);
		expect(await invalid.json()).toMatchObject({ error: 'invalid_target_runtime' });
	});
	it('supports suffix and HEAD ranges and rejects malformed or empty ranges', async () => {
		const url = base + '/media?path=' + encodeURIComponent(source);
		const suffix = await fetch(url, { headers: { Range: 'bytes=-3' } });
		expect(suffix.status).toBe(206);
		expect(await suffix.text()).toBe('789');
		const head = await fetch(url, { method: 'HEAD', headers: { Range: 'bytes=0-2' } });
		expect(head.headers.get('content-length')).toBe('3');
		expect(await head.text()).toBe('');
		for (const range of ['bytes=-0', 'bytes=-', 'bytes=10-', 'bytes=3-1', 'bytes=0-1,3-4']) {
			expect((await fetch(url, { headers: { Range: range } })).status).toBe(416);
		}
	});
	it('only serves a registered Showrunner preview while the preview file still matches', async () => {
		const catalogFile = join(out, 'catalog-v2.json');
		const original = await readFile(catalogFile);
		const cache = join(out, 'showrunner-cache');
		const cloudKey = 'b'.repeat(64);
		const sha256 = 'a'.repeat(64);
		const path = join(cache, `${cloudKey}-${sha256}-browser.mp4`);
		await mkdir(cache, { recursive: true });
		await writeFile(path, 'original preview');
		const info = await stat(path);
		const url = base + '/media?' + new URLSearchParams({ path });
		const requestPreview = () => fetch(url, { headers: { Range: 'bytes=0-7' } });
		try {
			await writeFile(catalogFile, JSON.stringify({ items: [{
				...catalog.items[0], cloudKey, sha256,
				browserPreview: { path, bytes: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs }
			}] }));
			const first = await requestPreview();
			expect(first.status).toBe(206);
			expect(await first.text()).toBe('original');
			await writeFile(path, 'replaced preview');
			expect((await requestPreview()).status).toBe(403);
			await unlink(path);
			expect((await requestPreview()).status).toBe(403);
		} finally {
			await writeFile(catalogFile, original);
		}
	});
	it('invalidates cached JSON after an atomic catalog replacement', async () => {
		expect((await (await fetch(base + '/api/catalog')).json()).items).toHaveLength(1);
		await writeFile(join(out, 'next.json'), JSON.stringify({ ...catalog, label: 'updated' }));
		await rename(join(out, 'next.json'), join(out, 'catalog-v2.json'));
		expect((await (await fetch(base + '/api/catalog')).json()).label).toBe('updated');
	});
	it('rejects cross-origin writes and unexpected host headers', async () => {
		expect((await fetch(base + '/api/state', { method: 'PUT', headers: { Origin: 'https://other.example' }, body: '{}' })).status).toBe(403);
		const status = await new Promise<number | undefined>((done, reject) => {
			const req = request(base + '/api/state', { headers: { Host: 'other.example' } }, (res) => { res.resume(); done(res.statusCode); });
			req.on('error', reject); req.end();
		});
		expect(status).toBe(403);
	});
	it('refuses a source symlink swapped after catalog admission and a static symlink escape', async () => {
		const url = base + '/media?path=' + encodeURIComponent(source);
		expect((await fetch(url)).status).toBe(200);
		const external = await mkdtemp(join(tmpdir(), 'aimvs-outside-test-'));
		try {
			const secret = join(external, 'outside.txt');
			await writeFile(secret, 'outside');
			await unlink(source);
			await symlink(secret, source);
			expect((await fetch(url)).status).toBe(403);
			await symlink(secret, join(out, 'escape.txt'));
			expect((await fetch(base + '/escape.txt')).status).toBe(403);
		} finally {
			await unlink(source);
			await writeFile(source, '0123456789');
			await rm(external, { recursive: true, force: true });
		}
	});
	it('serves canonical shared UI resources', async () => {
		for (const path of ['/tokens.css', '/dj-sets-ui.css', '/dj-sets-ui.js', '/dj-sets-runtime.mjs']) expect((await fetch(base + path)).status).toBe(200);
	});
	it('surfaces baked station cuts and refuses render before creating any job', async () => {
		const bumperPath = join(out, 'snowball.mp4');
		await writeFile(bumperPath, 'fixture');
		await writeFile(join(out, 'snowball.json'), JSON.stringify({
			sha256: 'c'.repeat(64), frameCount: 450,
			sourceCuts: [
				{ path: 'snowball.mov', sha256: 'd'.repeat(64), sourceStartSeconds: 0, outputFrames: 360 },
				{ path: 'unrequested-promo.mp4', sha256: 'e'.repeat(64), sourceStartSeconds: 1.3, outputFrames: 90 }
			]
		}));
		await writeFile(join(out, 'next.json'), JSON.stringify({ items: [
			...catalog.items, { id: 'snowball', kind: 'bumper', name: 'Snowball opener', path: bumperPath, sha256: 'c'.repeat(64), durationSeconds: 15 }
		] }));
		await rename(join(out, 'next.json'), join(out, 'catalog-v2.json'));
		const state = await (await fetch(base + '/api/state')).json();
		expect((await json('/api/state', { ...state, comps: [{
			...state.comps[0], targetMinutes: 30, items: [{ id: 'snowball', kind: 'bumper' }, { id: 'clip-1', kind: 'clip' }]
		}] })).status).toBe(200);
		const audited = await (await fetch(base + '/api/programming-audit')).json();
		expect(audited.issues).toEqual(expect.arrayContaining([
			expect.objectContaining({ code: 'station_composite_forbidden', compIds: ['comp-01'] })
		]));
		expect(audited.assets.find(({ id }: { id: string }) => id === 'snowball').sourceCuts).toHaveLength(2);
		const plan = await (await fetch(base + '/api/plan')).json();
		const post = (body: object) => fetch(base + '/api/render', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify(body)
		});
		const unfenced = await post({ comps: ['comp-01'], revision: plan.revision });
		expect(unfenced.status).toBe(400);
		expect((await unfenced.json()).error).toBe('render_plan_digest_required');
		const stale = await post({ comps: ['comp-01'], revision: plan.revision, expectedDigests: { 'comp-01': 'f'.repeat(64) } });
		expect(stale.status).toBe(409);
		expect((await stale.json()).error).toBe('render_plan_changed');
		const refused = await post({ comps: ['comp-01'], revision: plan.revision, expectedDigests: { 'comp-01': plan.comps[0].plan.digest } });
		expect(refused.status).toBe(409);
		expect(await refused.json()).toMatchObject({ error: 'programming_audit_failed' });
		const { actions } = await fetch(base + '/api/operator-actions').then((r) => r.json());
		expect(actions).toEqual(expect.arrayContaining([
			expect.objectContaining({ name: 'dj_sets_bumper_options' }),
			expect.objectContaining({ name: 'dj_sets_replace_bumper' })
		]));
	});

	it('appends one blank compilation at the fenced revision and preserves the rest of the lineup', async () => {
		const state = await (await fetch(base + '/api/state')).json();
		const create = (title: string) => fetch(base + '/api/compilations', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ title, revision: state.revision })
		});
		expect((await create('   ')).status).toBe(400);
		const responses = await Promise.all([create(' First draft '), create('Second draft')]);
		expect(responses.map(({ status }) => status).sort()).toEqual([201, 409]);
		const result = await responses.find(({ status }) => status === 201)!.json();
		const refusal = await responses.find(({ status }) => status === 409)!.json();
		const { compilation, revision } = result;
		expect(compilation).toMatchObject({ id: 'comp-02', clipIds: [], items: [], explicitStationCues: true });
		expect(['First draft', 'Second draft']).toContain(compilation.title);
		expect(compilation.name).toBe(compilation.title);
		expect(refusal).toMatchObject({ error: 'state_revision_mismatch', revision });
		expect(await (await fetch(base + '/api/state')).json()).toEqual({
			...state, revision, comps: [...state.comps, compilation]
		});
		const plans = await (await fetch(base + '/api/plan')).json();
		expect(plans.comps.find(({ compId }: { compId: string }) => compId === compilation.id)).toMatchObject({
			plan: null, refusal: { code: 'compilation_empty' }
		});
		expect(plans.programming.planRefusals).not.toContainEqual(expect.objectContaining({ compId: compilation.id }));
		const render = await fetch(base + '/api/render', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ comps: [compilation.id], revision, dryRun: true })
		});
		expect(render.status).toBe(422);
		expect(await render.json()).toMatchObject({ refused: [{ compId: compilation.id, code: 'compilation_empty' }] });
	});

	it('keeps intentional repeat cues in the saved order and production render plan', async () => {
		const state = await (await fetch(base + '/api/state')).json();
		const before = state.comps.find(({ id }: { id: string }) => id === 'comp-02');
		const cue = { id: 'clip-1', kind: 'clip' };
		const after = { ...before, items: [cue, cue], clipIds: [cue.id, cue.id] };
		expect((await json('/api/state', { revision: state.revision, updates: [{ before, after }] })).status).toBe(200);
		const status = await (await fetch(base + '/api/plan')).json();
		const { plan } = status.comps.find(({ compId }: { compId: string }) => compId === after.id);
		expect(status.programming.issues).toContainEqual(expect.objectContaining({
			code: 'programming_source_repeated', severity: 'warning', compId: after.id
		}));
		expect(plan.segments.filter(({ kind }: { kind: string }) => kind === 'clip')).toMatchObject([
			{ id: cue.id, startFrame: 0 }, { id: cue.id, startFrame: 303 }
		]);
		const render = await fetch(base + '/api/render', {
			method: 'POST', headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ compId: after.id, revision: status.revision, expectedDigests: { [after.id]: plan.digest }, dryRun: true })
		});
		expect(render.status).toBe(200);
		const production = await readSavedProduction(out);
		expect(production.requirePlan(after.id, { expectedDigest: plan.digest }).plan.digest).toBe(plan.digest);
	});

});
