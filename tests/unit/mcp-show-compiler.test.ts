// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';

import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine.ts';
import { SHOW_COMPILER_ACTION_SCHEMAS } from '../../src/lib/show-compiler/operator-actions.ts';

const tempDirs: string[] = [];
const stores: Array<{ close(): void }> = [];
const sourceSha = 'b'.repeat(40);

afterEach(async () => {
	while (stores.length) stores.pop()!.close();
	while (tempDirs.length) await rm(tempDirs.pop()!, { recursive: true, force: true });
});

async function setupMcpWithShowCompiler() {
	const dir = await mkdtemp(join(tmpdir(), 'mcp-show-compiler-'));
	tempDirs.push(dir);
	const draftsDir = join(dir, 'dj-sets-drafts-v2');
	const clipAPath = join(dir, 'clip-a.mp4');
	const clipBPath = join(dir, 'clip-b.mp4');
	const bumperPath = join(dir, 'bumper-a.mp4');
	const clipABytes = Buffer.from('clip-a-media-bytes');
	const clipBBytes = Buffer.from('clip-b-media-bytes');
	const bumperBytes = Buffer.from('bumper-a-media-bytes');
	await writeFile(clipAPath, clipABytes);
	await writeFile(clipBPath, clipBBytes);
	await writeFile(bumperPath, bumperBytes);

	const sha = (buf: Buffer) => createHash('sha256').update(buf).digest('hex');

	const engine = createShowCompilerEngine({
		out: draftsDir,
		repoRoot: process.cwd(),
		baseApiPath: '/api/local/show-compiler'
	});
	// Seed drafts directory via POST /init then populate catalog + initial comp
	await engine.handle(new Request('http://127.0.0.1/api/local/show-compiler/init', { method: 'POST' }), 'init');

	await writeFile(
		join(draftsDir, 'catalog-v2.json'),
		JSON.stringify(
			{
				schema: 'aimvs-catalog/v1',
				items: [
					{
						id: clipAPath,
						path: clipAPath,
						name: 'Clip A',
						title: 'Clip A',
						kind: 'clip',
						durationSeconds: 180,
						sha256: sha(clipABytes),
						contentDid: 'did:webvh:aimvs:content:clip-a',
						creatorDid: 'did:webvh:aimvs:creator:artist-a',
						creatorName: 'Artist A'
					},
					{
						id: clipBPath,
						path: clipBPath,
						name: 'Clip B',
						title: 'Clip B',
						kind: 'clip',
						durationSeconds: 200,
						sha256: sha(clipBBytes),
						contentDid: 'did:webvh:aimvs:content:clip-b',
						creatorDid: 'did:webvh:aimvs:creator:artist-b',
						creatorName: 'Artist B'
					},
					{
						id: bumperPath,
						path: bumperPath,
						name: 'Bumper A',
						title: 'Bumper A',
						kind: 'bumper',
						durationSeconds: 10,
						sha256: sha(bumperBytes)
					}
				]
			},
			null,
			2
		)
	);
	await writeFile(
		join(draftsDir, 'state-v2.json'),
		JSON.stringify(
			{
				schema: 'aimvs-editor-state/v1',
				revision: 1,
				comps: [
					{
						id: 'comp-01',
						name: 'Weekly Broadcast 1',
						title: 'Weekly Broadcast 1',
						clipIds: [clipAPath],
						items: [{ id: clipAPath, kind: 'clip' }],
						explicitStationCues: true
					}
				]
			},
			null,
			2
		)
	);

	const store = createLocalSqliteControlPlaneStore({
		path: join(dir, 'control-plane.db'),
		artifactRoot: join(dir, 'artifacts')
	});
	stores.push(store);

	const application = createMediaStudioMcpApplication({
		store,
		sourceSha,
		tenantRef: 'local-musicvideoshow',
		artifactRoot: join(dir, 'artifacts'),
		showCompilerEngine: engine
	});
	const server = createMediaStudioMcpServer({ application, sourceSha });
	const client = new Client({ name: 'test-client', version: '1.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

	async function callTool(name: string, args: Record<string, unknown> = {}) {
		const raw = await client.callTool({ name, arguments: args }, CallToolResultSchema);
		const blocks = Array.isArray(raw.content) ? (raw.content as Array<{ type?: string; text?: string }>) : [];
		const textBlock = blocks.find((entry) => entry.type === 'text');
		const payload = textBlock?.text ? JSON.parse(textBlock.text) : null;
		return { isError: Boolean(raw.isError), payload };
	}

	return { client, callTool, clipAPath, clipBPath, bumperPath };
}

describe('unified MCP server — 18 Show Compiler (dj_sets_*) OAEI tools', () => {
	it('registers all 18 dj_sets_* tools alongside core media_* and showrunner_* tools', async () => {
		const { client } = await setupMcpWithShowCompiler();
		const { tools } = await client.listTools();
		const names = new Set(tools.map((tool) => tool.name));
		for (const actionName of Object.keys(SHOW_COMPILER_ACTION_SCHEMAS)) {
			expect(names.has(actionName)).toBe(true);
		}
		expect(names.has('media_capabilities_get')).toBe(true);
		expect(names.has('showrunner_content_list')).toBe(true);
	});

	it('executes the end-to-end Show Compiler OAEI loop with optimistic revision fencing', async () => {
		const { callTool, clipAPath, clipBPath } = await setupMcpWithShowCompiler();

		// 1. Inspect saved state + compiled plan
		const inspect = await callTool('dj_sets_inspect', { compId: 'comp-01' });
		expect(inspect.isError).toBe(false);
		expect(inspect.payload.revision).toBe(1);
		expect(inspect.payload.compilation.id).toBe('comp-01');
		const compDigest = inspect.payload.status.plan.digest as string;
		expect(compDigest).toMatch(/^[a-f0-9]{64}$/u);

		// 2. Programming audit (read-only)
		const audit = await callTool('dj_sets_programming_audit', {});
		expect(audit.isError).toBe(false);
		expect(audit.payload.ok).toBe(true);

		// 3. Create new compilation with confirm:true, and verify stale revision is refused
		const staleCreate = await callTool('dj_sets_create_compilation', {
			confirm: true,
			expectedRevision: 99,
			title: 'Should Refuse'
		});
		expect(staleCreate.isError).toBe(true);

		const created = await callTool('dj_sets_create_compilation', {
			confirm: true,
			expectedRevision: 1,
			title: 'Weekend Broadcast 2'
		});
		expect(created.isError).toBe(false);
		expect(created.payload.revision).toBe(2);
		expect(created.payload.compilation.id).toBe('comp-02');

		// 4. Query replacement options for slot 0 of comp-01
		const options = await callTool('dj_sets_replacement_options', {
			compId: 'comp-01',
			target: { kind: 'playlist', index: 0 }
		});
		expect(options.isError).toBe(false);
		expect(options.payload.revision).toBe(2);
		expect(options.payload.currentId).toBe(clipAPath);
		expect(options.payload.choices.some((c: { id: string }) => c.id === clipBPath)).toBe(true);

		// 5. Dry-run replace_item (confirm omitted -> saved: false, revision stays 2)
		const dryRun = await callTool('dj_sets_replace_item', {
			compId: 'comp-01',
			target: { kind: 'playlist', index: 0 },
			expectedRevision: 2,
			currentId: clipAPath,
			replacementId: clipBPath
		});
		expect(dryRun.isError).toBe(false);
		expect(dryRun.payload.saved).toBe(false);
		expect(dryRun.payload.changed).toBe(true);

		// 6. Confirmed replace_item (confirm: true -> saved: true, revision increments to 3)
		const confirmed = await callTool('dj_sets_replace_item', {
			compId: 'comp-01',
			target: { kind: 'playlist', index: 0 },
			expectedRevision: 2,
			currentId: clipAPath,
			replacementId: clipBPath,
			confirm: true
		});
		expect(confirmed.isError).toBe(false);
		expect(confirmed.payload.saved).toBe(true);
		expect(confirmed.payload.revision).toBe(3);

		// 7. Export Showrunner playlist at updated revision + digest:
		// Returns registered track list + unregistered works cleanly without refusing non-production fixtures.
		const afterInspect = await callTool('dj_sets_inspect', { compId: 'comp-01' });
		const newDigest = afterInspect.payload.status.plan.digest as string;
		const playlist = await callTool('dj_sets_export_showrunner_playlist', {
			compId: 'comp-01',
			expectedRevision: 3,
			expectedDigest: newDigest
		});
		expect(playlist.isError).toBe(false);
		expect(playlist.payload).toMatchObject({
			ok: true,
			schema: 'aimvs-showrunner-track-list/v1',
			compId: 'comp-01',
			revision: 3
		});

		// 8. Preview updated compilation + render queue list (read-only)
		const preview = await callTool('dj_sets_preview', {
			compilation: afterInspect.payload.compilation,
			expectedRevision: 3
		});
		expect(preview.isError).toBe(false);
		expect(preview.payload.plan.digest).toBe(newDigest);

		const queue = await callTool('dj_sets_render_queue_list', {});
		expect(queue.isError).toBe(false);
		expect(Array.isArray(queue.payload.jobs)).toBe(true);
	});
});
