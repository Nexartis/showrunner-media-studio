// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { createDjSetsAgentService, localEditorOrigin } from '../../scripts/dj-sets-mcp.mjs';

describe('standalone DJ Sets Operator MCP', () => {
	let http: Server;
	let base: string;
	const requests: Array<{ route: string; method: string; body: Record<string, unknown> }> = [];
	const bumper = (id: string) => ({ id, name: id, kind: 'bumper', durationSeconds: 15 });
	const clip = (id: string, name = id) => ({ id, name, kind: 'clip', durationSeconds: 90, artist: 'Café Quasar' });
	const station = (id: string) => ({ ...bumper(id), sha256: 'a'.repeat(64) });
	const saved = { revision: 7, comps: [
		{ id: 'comp-01', title: 'One', items: [bumper('first'), clip('video'), bumper('last')], premiereChoices: { video: 'premiere' } },
		{ id: 'comp-02', title: 'Two', clipIds: ['placed'] }
	] };
	const catalog = {
		items: [...['first', 'last', 'replacement'].map(bumper), ...['opening', 'ending', 'premiere', 'ident-two', 'station'].map(station),
			clip('video'), clip('long', 'A long and complete video name'), clip('extra'), clip('placed'), { ...clip('flagged'), safety: 'blocked' }],
		programmeMedia: { premiereIds: ['premiere', 'ident-two'], bookends: { 'comp-01': { intro: 'opening', end: 'ending' } } }
	};
	beforeAll(async () => {
		http = createServer(async (req, res) => {
			let raw = '';
			for await (const chunk of req) raw += chunk;
			const body = raw ? JSON.parse(raw) : {};
			requests.push({ route: req.url ?? '', method: req.method ?? '', body });
			res.setHeader('content-type', 'application/json');
			if (req.url === '/api/state' && req.method === 'GET') return res.end(JSON.stringify(saved));
			if (req.url === '/api/catalog') return res.end(JSON.stringify(catalog));
			if (req.url === '/api/plan' && req.method === 'POST') {
				return res.end(JSON.stringify({ plan: { editableItems: body.items }, refusal: null }));
			}
			if (req.url === '/api/plan' && req.method === 'GET') return res.end(JSON.stringify({
				revision: 7, comps: saved.comps.map((comp) => ({ compId: comp.id, plan: { digest: 'a'.repeat(64) } }))
			}));
			if (req.url === '/api/programming-audit') return res.end(JSON.stringify({ revision: 7, ok: false, issues: ['unreviewed composition'] }));
			if (req.url === '/api/render' && body.revision !== 7) {
				res.writeHead(409); return res.end(JSON.stringify({ error: 'state_revision_mismatch', revision: 7 }));
			}
			return res.end(JSON.stringify({ ok: true, body }));
		});
		await new Promise<void>((done) => http.listen(0, '127.0.0.1', done));
		base = 'http://127.0.0.1:' + (http.address() as { port: number }).port;
	});
	afterAll(async () => { await new Promise<void>((done) => http.close(() => done())); });

	it('rejects arbitrary destinations and unconfirmed mutations before network calls', async () => {
		expect(() => localEditorOrigin('https://example.com')).toThrow('dj_sets_editor_origin_invalid');
		expect(() => localEditorOrigin('http://127.0.0.1:8089/path')).toThrow('dj_sets_editor_origin_invalid');
		const service = createDjSetsAgentService(base);
		const count = requests.length;
		await expect(service.invoke('dj_sets_render', {
			compId: 'comp-02', expectedRevision: 7, expectedDigest: 'a'.repeat(64)
		})).rejects.toThrow();
		await expect(service.invoke('dj_sets_save_compilation', {
			confirm: false, expectedRevision: 7, compilation: { id: 'comp-02' }
		})).rejects.toThrow();
		expect(requests).toHaveLength(count);
	});

	it('uses the creation action only with an explicit title, revision and confirmation', async () => {
		const service = createDjSetsAgentService(base);
		const count = requests.length;
		await expect(service.invoke('dj_sets_create_compilation', {
			expectedRevision: 7, title: 'New lineup'
		})).rejects.toThrow();
		expect(requests).toHaveLength(count);
		await service.invoke('dj_sets_create_compilation', {
			confirm: true, expectedRevision: 7, title: ' New lineup '
		});
		expect(requests.at(-1)).toEqual({
			route: '/api/compilations', method: 'POST', body: { revision: 7, title: 'New lineup' }
		});
	});

	it('saves exactly one compilation with revision fencing and preserves its peers', async () => {
		const service = createDjSetsAgentService(base);
		await expect(service.invoke('dj_sets_save_compilation', {
			confirm: true, expectedRevision: 6, compilation: { id: 'comp-02', title: 'New' }
		})).rejects.toThrow('state_revision_mismatch');
		await service.invoke('dj_sets_save_compilation', {
			confirm: true, expectedRevision: 7, compilation: { id: 'comp-02', title: 'New' }
		});
		expect(requests.at(-1)).toEqual({
			route: '/api/state', method: 'PUT',
			body: { revision: 7, comps: [saved.comps[0], { id: 'comp-02', title: 'New' }] }
		});
	});

	it('pins the exact render digest and preserves a canonical HTTP refusal', async () => {
		const service = createDjSetsAgentService(base);
		await service.invoke('dj_sets_render', {
			confirm: true, compId: 'comp-02', expectedRevision: 7, expectedDigest: 'a'.repeat(64)
		});
		expect(requests.at(-1)?.body).toEqual({
			revision: 7, comps: ['comp-02'], expectedDigests: { 'comp-02': 'a'.repeat(64) },
			purpose: 'broadcast', audio: true, video: false, target: 'broadcast'
		});
		await expect(service.invoke('dj_sets_render', {
			confirm: true, compId: 'comp-02', expectedRevision: 6, expectedDigest: 'a'.repeat(64)
		})).rejects.toMatchObject({ status: 409, code: 'state_revision_mismatch' });
	});

	it('replaces one slot without moving an existing bumper and saves only with current confirmation', async () => {
		const service = createDjSetsAgentService(base);
		const input = { compId: 'comp-01', expectedRevision: 7, index: 0, currentBumperId: 'first' };
		await expect(service.invoke('dj_sets_bumper_options', { compId: 'comp-01' })).resolves.toMatchObject({
			revision: 7, slots: [{ index: 0, currentBumperId: 'first' }, { index: 2, currentBumperId: 'last' }],
			choices: [{ id: 'first' }, { id: 'last' }, { id: 'replacement' }, { id: 'station' }]
		});
		const start = requests.length;
		await expect(service.invoke('dj_sets_replace_bumper', { ...input, replacementId: 'last' })).resolves.toMatchObject({
			saved: false, plan: { editableItems: [{ id: 'last' }, { id: 'video' }, { id: 'last' }] }
		});
		await expect(service.invoke('dj_sets_replace_bumper', { ...input, replacementId: 'opening' })).rejects.toThrow('bumper_replacement_unavailable');
		await expect(service.invoke('dj_sets_replace_bumper', { ...input, index: 1, replacementId: 'last' })).rejects.toThrow('bumper_slot_changed');
		await expect(service.invoke('dj_sets_replace_bumper', { ...input, expectedRevision: 6, replacementId: 'last', confirm: true })).rejects.toThrow('state_revision_mismatch');
		expect(requests.slice(start).some(({ method }) => method === 'PUT')).toBe(false);
		await expect(service.invoke('dj_sets_replace_bumper', { ...input, replacementId: 'last', confirm: true })).resolves.toMatchObject({ saved: true });
		expect(requests.at(-1)).toMatchObject({
			route: '/api/state', method: 'PUT',
			body: { revision: 7, comps: [{ items: [{ id: 'last' }, { id: 'video' }, { id: 'last' }] }, saved.comps[1]] }
		});
	});

	it('searches by media role across titles and artist names, and fences a video replacement', async () => {
		const service = createDjSetsAgentService(base);
		const input = { compId: 'comp-01', target: { kind: 'playlist', index: 1 } };
		await expect(service.invoke('dj_sets_replacement_options', { ...input, query: 'quasar complete cafe' })).resolves.toMatchObject({
			revision: 7, currentId: 'video', kind: 'clip', total: 1, nextOffset: null, choices: [{ id: 'long' }]
		});
		await expect(service.invoke('dj_sets_replacement_options', { ...input, limit: 1 })).resolves.toMatchObject({
			total: 4, nextOffset: 1, choices: [{ id: 'long' }]
		});
		await expect(service.invoke('dj_sets_replacement_options', { ...input, limit: 1, offset: 1 })).resolves.toMatchObject({
			total: 4, nextOffset: 2, choices: [{ id: 'extra' }]
		});
		const change = { ...input, expectedRevision: 7, currentId: 'video', replacementId: 'long' };
		const start = requests.length;
		await expect(service.invoke('dj_sets_replace_item', { ...change, currentId: 'extra' })).rejects.toThrow('replacement_slot_changed');
		await expect(service.invoke('dj_sets_replace_item', { ...change, expectedRevision: 6, confirm: true })).rejects.toThrow('state_revision_mismatch');
		await expect(service.invoke('dj_sets_replace_item', { ...change, replacementId: 'last' })).rejects.toThrow('replacement_unavailable');
		await expect(service.invoke('dj_sets_replace_item', { ...change, replacementId: 'flagged' })).resolves.toMatchObject({
			saved: false, compilation: { clipIds: ['flagged'] }
		});
		await expect(service.invoke('dj_sets_replace_item', { ...change, replacementId: 'placed' })).resolves.toMatchObject({
			saved: false, compilation: { clipIds: ['placed'] }
		});
		await expect(service.invoke('dj_sets_replace_item', change)).resolves.toMatchObject({
			saved: false, compilation: { clipIds: ['long'], premiereChoices: {},
				items: [{ id: 'first' }, { id: 'long' }, { id: 'last' }] }
		});
		expect(requests.slice(start).some(({ method }) => method === 'PUT')).toBe(false);
		await expect(service.invoke('dj_sets_replace_item', { ...change, confirm: true })).resolves.toMatchObject({ saved: true });
		expect(requests.at(-1)?.body).toMatchObject({ revision: 7, comps: [{ clipIds: ['long'] }, saved.comps[1]] });
	});

	it('uses the same search and preview contract for premiere idents and bookends', async () => {
		const service = createDjSetsAgentService(base);
		const input = { compId: 'comp-01', expectedRevision: 7 };
		const target = { kind: 'premiere', clipId: 'video' };
		await expect(service.invoke('dj_sets_replacement_options', { compId: input.compId, target })).resolves.toMatchObject({
			currentId: 'premiere', choices: [{ id: 'ident-two' }]
		});
		await expect(service.invoke('dj_sets_replace_item', {
			...input, target, currentId: 'premiere', replacementId: 'ident-two'
		})).resolves.toMatchObject({ saved: false, compilation: { premiereChoices: { video: 'ident-two' }, items: saved.comps[0].items } });
		await expect(service.invoke('dj_sets_replace_item', {
			...input, target: { kind: 'opening' }, currentId: 'opening', replacementId: 'ending'
		})).rejects.toThrow('replacement_unavailable');
		await expect(service.invoke('dj_sets_replace_item', {
			...input, target: { kind: 'signoff' }, currentId: 'ending', replacementId: 'station'
		})).resolves.toMatchObject({ saved: false, compilation: { bookends: { intro: 'opening', end: 'station' } } });
		await expect(service.invoke('dj_sets_replace_item', {
			...input, target: { kind: 'opening' }, currentId: 'opening', replacementId: null
		})).resolves.toMatchObject({ saved: false, compilation: { bookends: { intro: null, end: 'ending' } } });
		await expect(service.invoke('dj_sets_replace_item', {
			...input, target, currentId: 'premiere', replacementId: null
		})).rejects.toThrow('replacement_unavailable');
	});

	it('initializes over real stdio, advertises bumper actions and reads one saved compilation', async () => {
		const transport = new StdioClientTransport({
			command: process.execPath, args: ['scripts/dj-sets-mcp.mjs'],
			env: { PATH: process.env.PATH ?? '', DJ_SETS_EDITOR_URL: base }, stderr: 'pipe'
		});
		const client = new Client({ name: 'dj-sets-test', version: '1.0.0' });
		try {
			await client.connect(transport);
			const listed = await client.listTools();
			expect(listed.tools.map(({ name }) => name)).toEqual(expect.arrayContaining([
				'dj_sets_bumper_options', 'dj_sets_replace_bumper', 'dj_sets_replacement_options', 'dj_sets_replace_item',
				'dj_sets_render_queue_list', 'dj_sets_remove_render_job', 'dj_sets_export_showrunner_playlist'
			]));
			expect(listed.tools.find(({ name }) => name === 'dj_sets_render')?.inputSchema.required)
				.toEqual(expect.arrayContaining(['confirm', 'expectedRevision', 'expectedDigest']));
			const result = await client.callTool({ name: 'dj_sets_inspect', arguments: { compId: 'comp-02' } });
			const content = result.content as Array<{ type: string; text: string }>;
			expect(JSON.parse(content[0].text)).toMatchObject({
				revision: 7, compilation: { id: 'comp-02', title: 'Two' }
			});
			const audit = await client.callTool({ name: 'dj_sets_programming_audit', arguments: {} });
			expect(JSON.parse((audit.content as Array<{ text: string }>)[0].text).issues).toHaveLength(1);
		} finally { await client.close(); }
	}, 15000);
});
