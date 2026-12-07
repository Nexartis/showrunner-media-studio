// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { it, expect } from 'vitest';
import { createMediaStudioMcpApplication } from '../../mcp/media-studio.ts';
import { createMediaStudioMcpServer } from '../../mcp/protocol.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';
import { djMixDraftSchema, type DjMixDraft } from '../../src/lib/dj-mix/contracts.ts';
import { librarySnapshotSha256 } from '../../src/lib/server/library-connector.ts';
import { compileSavedDjMixStory } from '../../src/lib/server/dj-mix-story.ts';
const sha = 'a'.repeat(64),
	sourceSha = 'b'.repeat(64);
function fixture(): DjMixDraft {
	const snapshot = {
		title: 'Source title',
		artist: 'Solunaria',
		genre: 'Latin deep tech',
		prompt: 'Warm congas and nylon guitar',
		lyrics: 'Wheels borrow tiny stars',
		generationProvenance: { model: 'original-model', sourceGenerationId: 'original-id' },
		redactedMetadataPaths: [],
		metadataSources: { prompt: 'generation' },
		selectedVersionId: 'original',
		versions: [{ id: 'original', sha256: sourceSha, audioAvailable: false }]
	};
	const reference = {
		libraryId: 'solunaria-local',
		trackId: 'SOL-X010',
		versionId: 'original',
		sourceSha256: sourceSha,
		sourceRevision: 6,
		snapshotSha256: librarySnapshotSha256(snapshot),
		snapshot
	};
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Sailboat review',
		artist: 'Solunaria',
		audio: {
			sources: [
				{
					id: 'recording',
					filePath: '/audio/rec.wav',
					sha256: sha,
					byteLength: 4000,
					durationSeconds: 20,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'track1',
				index: 1,
				startSeconds: 0,
				endSeconds: 20,
				title: 'El Guiro Vuelve',
				artist: 'DJ Squircle',
				libraryTrackRef: reference
			}
		],
		branding: {},
		output: { fps: 30 },
		musicalTiming: {
			sourceSha256: sha,
			segments: [],
			markers: [
				{
					id: 'cue',
					timeSeconds: 10.017,
					kind: 'section',
					label: 'Reviewed section',
					review: 'confirmed'
				}
			]
		},
		storyPlan: {
			sourceSha256: sha,
			direction: 'A patient coastal voyage',
			continuity: 'Same cream sail and red hull',
			beats: [
				{
					id: 'opening',
					title: 'Paper to sail',
					trackId: 'track1',
					startSeconds: 0,
					endSeconds: 10.017,
					endCueId: 'cue',
					prompt: 'Paper fibers slowly become sailcloth. {{track.title}}',
					startState: 'Chart on table',
					endState: 'Raised cream sail',
					camera: 'Stationary',
					continuityMode: 'independent',
					review: 'confirmed'
				},
				{
					id: 'water',
					title: 'Water becomes weave',
					trackId: 'track1',
					startSeconds: 10.017,
					endSeconds: 20,
					startCueId: 'cue',
					prompt: 'Wake becomes woven ribbons',
					startState: 'Raised cream sail',
					endState: 'Woven sea',
					camera: 'Lateral drift',
					continuityMode: 'continue',
					review: 'confirmed'
				}
			]
		}
	});
}

it('exposes source-bound story, placement, provenance and continuity controls with the shared compiler and tenant/revision fences', async () => {
	const root = mkdtempSync(join(tmpdir(), 'mcp-story-')),
		audio = join(root, 'recording.wav');
	writeFileSync(audio, Buffer.alloc(4000));
	const store = createLocalSqliteControlPlaneStore({ path: join(root, 'db.sqlite') });
	const app = createMediaStudioMcpApplication({
		store,
		sourceSha: 'a'.repeat(40),
		tenantRef: 'test',
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [root]
	});
	const server = createMediaStudioMcpServer({ application: app, sourceSha: 'a'.repeat(40) }),
		client = new Client({ name: 'story-qa', version: '1' });
	const [a, b] = InMemoryTransport.createLinkedPair();
	try {
		const draft = fixture();
		draft.audio.sources[0].filePath = audio;
		await app.mediaDjMixDraftSave({ projectId: 'test', expectedRevision: 0, draft });
		const expected = compileSavedDjMixStory(await app.mediaDjMixDraftGet({ projectId: 'test' }));
		await server.connect(b);
		await client.connect(a);
		const inventory = await client.listTools();
		expect(inventory.tools.map((t) => t.name)).toEqual(
			expect.arrayContaining([
				'media_dj_mix_story_compile',
				'media_dj_mix_story_place',
				'media_dj_mix_continuity_extract',
				'media_dj_mix_provenance_get'
			])
		);
		const result = await client.callTool({
			name: 'media_dj_mix_story_compile',
			arguments: { projectId: 'test', expectedRevision: 1 }
		});
		const text = result.content as Array<{ type: string; text: string }>;
		const payload = JSON.parse(text.find((c) => c.type === 'text')!.text);
		expect(payload.ok).toBe(true);
		expect(payload.sourceSha).toBe('a'.repeat(40));
		expect(payload.compiled).toEqual(expected);
		const stale = await client.callTool({
			name: 'media_dj_mix_story_compile',
			arguments: { projectId: 'test', expectedRevision: 2 }
		});
		expect(stale.isError).toBe(true);
		const malformed = await client.callTool({
			name: 'media_dj_mix_provenance_get',
			arguments: { id: '../../outside' }
		});
		expect(malformed.isError).toBe(true);
		const foreign = createMediaStudioMcpApplication({
			store,
			sourceSha: 'a'.repeat(40),
			tenantRef: 'foreign',
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [root]
		});
		await expect(
			foreign.mediaDjMixStoryCompile({ projectId: 'test', expectedRevision: 1 })
		).rejects.toMatchObject({ code: 'dj_mix_draft_tenant_mismatch' });
	} finally {
		await client.close();
		await server.close();
		store.close();
		rmSync(root, { recursive: true, force: true });
	}
});
