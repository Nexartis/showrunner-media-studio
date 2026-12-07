// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

it('preserves audio custody and cache failure codes through the MCP transport', async () => {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-mcp-audio-errors-'));
	const artifactRoot = join(root, 'artifacts');
	const sourcePath = join(root, 'recording.wav');
	const bytes = Buffer.alloc(44 + 1600);
	bytes.write('RIFF');
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.write('WAVEfmt ', 8);
	bytes.writeUInt32LE(16, 16);
	bytes.writeUInt16LE(1, 20);
	bytes.writeUInt16LE(1, 22);
	bytes.writeUInt32LE(8000, 24);
	bytes.writeUInt32LE(16000, 28);
	bytes.writeUInt16LE(2, 32);
	bytes.writeUInt16LE(16, 34);
	bytes.write('data', 36);
	bytes.writeUInt32LE(1600, 40);
	writeFileSync(sourcePath, bytes);
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control.db'),
		sourceRoots: [root]
	});
	const sourceSha = 'a'.repeat(40);
	const app = createMediaStudioMcpApplication({
		store,
		sourceSha,
		tenantRef: 'test',
		artifactRoot,
		sourceRoots: [root]
	});
	const server = createMediaStudioMcpServer({ application: app, sourceSha });
	const client = new Client({ name: 'audio-errors-qa', version: '1' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	try {
		await app.mediaDjMixAudioImport({
			projectId: 'audio-errors',
			title: 'Audio errors',
			artist: 'QA',
			sourcePath
		});
		const before = await app.mediaDjMixDraftGet({ projectId: 'audio-errors' });
		await server.connect(serverTransport);
		await client.connect(clientTransport);
		// A structurally invalid cached artifact must retain its actionable classification.
		const analysisId = 'b'.repeat(64);
		mkdirSync(join(artifactRoot, 'audio-analysis'), { recursive: true });
		writeFileSync(join(artifactRoot, 'audio-analysis', analysisId + '.json'), '{}');
		const cases: Array<{ name: string; arguments: Record<string, unknown>; code: string }> = [
			{
				name: 'media_dj_mix_audio_analysis_get',
				arguments: { projectId: 'audio-errors', analysisId },
				code: 'audio_analysis_invalid'
			}
		];
		// Mutate the admitted source after import: both analysis paths must refuse custody drift.
		chmodSync(before.draft.audio.sources[0].filePath, 0o600);
		writeFileSync(
			before.draft.audio.sources[0].filePath,
			Buffer.concat([bytes, Buffer.from('changed')])
		);
		cases.push(
			{
				name: 'media_dj_mix_audio_analyze',
				arguments: { projectId: 'audio-errors', expectedRevision: 1 },
				code: 'audio_analysis_source_hash_mismatch'
			},
			{
				name: 'media_dj_mix_audio_detail',
				arguments: { projectId: 'audio-errors', startSeconds: 0, endSeconds: 0.05 },
				code: 'audio_detail_source_hash_mismatch'
			}
		);
		for (const request of cases) {
			const result = await client.callTool({ name: request.name, arguments: request.arguments });
			expect(result.isError).toBe(true);
			const text = (result.content as Array<{ type: string; text?: string }>).find(
				(item) => item.type === 'text'
			)!.text!;
			expect(JSON.parse(text)).toMatchObject({
				ok: false,
				sourceSha,
				error: { code: request.code, retryable: false }
			});
		}
		expect((await app.mediaDjMixDraftGet({ projectId: 'audio-errors' })).record).toEqual(
			before.record
		);
	} finally {
		await client.close();
		await server.close();
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
});
