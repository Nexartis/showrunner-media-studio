// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, writeFile, rename, symlink, unlink, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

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
		} finally { await rm(external, { recursive: true, force: true }); }
	});
	it('serves canonical shared UI resources', async () => {
		for (const path of ['/tokens.css', '/dj-sets-ui.css', '/dj-sets-ui.js']) expect((await fetch(base + path)).status).toBe(200);
	});
});
