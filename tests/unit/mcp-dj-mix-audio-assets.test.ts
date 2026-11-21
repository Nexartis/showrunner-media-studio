// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
it('advertises additional-audio admission and preserves classified errors through stdio protocol without creating projects', async () => {
	const root = mkdtempSync(join(tmpdir(), 'audio-bin-mcp-'));
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'state.db') });
	const sourceSha = 'a'.repeat(40),
		app = createMediaStudioMcpApplication({
			store,
			sourceSha,
			tenantRef: 'test',
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [root]
		});
	const server = createMediaStudioMcpServer({ application: app, sourceSha });
	const client = new Client({ name: 'audio-bin-qa', version: '1' });
	const [a, b] = InMemoryTransport.createLinkedPair();
	try {
		await server.connect(b);
		await client.connect(a);
		expect((await client.listTools()).tools.map((t) => t.name)).toContain(
			'media_dj_mix_audio_asset_import'
		);
		const result = await client.callTool({
			name: 'media_dj_mix_audio_asset_import',
			arguments: { sourcePath: join(root, 'not-audio.mp4') }
		});
		expect(result.isError).toBe(true);
		expect(JSON.stringify(result)).toContain('dj_mix_audio_asset_type_unsupported');
		expect(store.getProject('not-audio')).toBeUndefined();
	} finally {
		await client.close();
		await server.close();
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
});
