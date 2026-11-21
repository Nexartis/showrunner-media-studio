// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	createMediaStudioMcpApplication,
	type MediaStudioMcpApplicationOptions
} from '../../mcp/media-studio.ts';
import {
	createLocalSqliteControlPlaneStore,
	type LocalSqliteControlPlaneStore
} from '../../src/lib/server/local-sqlite/node.ts';

const tempDirs: string[] = [];
const stores: LocalSqliteControlPlaneStore[] = [];
const sourceSha = 'a'.repeat(40);
const PROJECT_ID = 'friday-night-set';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

afterEach(() => {
	for (const store of stores.splice(0)) {
		try {
			store.close();
		} catch {
			// already closed by the test body
		}
	}
	for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function sampleDraft(filePath: string) {
	return {
		schemaVersion: 1,
		state: 'draft',
		title: 'Friday Night Set',
		artist: 'DJ Squircle',
		genre: 'House',
		description: 'Proof',
		audio: {
			joinMode: 'concat',
			crossfadeSeconds: 0,
			sources: [
				{
					id: 'source-1',
					filePath,
					sha256: SHA_A,
					byteLength: 4096,
					durationSeconds: 600,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			],
			loudnessTargetLufs: -14,
			targetStandard: 'streaming'
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 300,
				title: 'First Light',
				artist: 'Aster',
				label: 'Night Label',
				links: [],
				splits: [{ creatorName: 'Aster', role: 'artist', sharePercent: 100 }]
			},
			{
				id: 'track-2',
				index: 2,
				startSeconds: 300,
				endSeconds: 600,
				title: 'Second Wind',
				artist: 'Borealis',
				label: '',
				links: [],
				splits: [
					{ creatorName: 'Aster', role: 'producer', sharePercent: 50 },
					{ creatorName: 'Borealis', role: 'artist', sharePercent: 50 }
				]
			}
		],
		branding: {
			labelName: 'AIMVS Recordings',
			catalogNumber: 'AIMVS-DJ-001',
			stationName: 'The AI Music Video Show',
			stationTagline: 'Human DJs Meet AI VJs',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81',
			lowerThirdStyle: 'panel',
			creditsLine: 'Mixed by DJ Squircle',
			watermark: true,
			explicit: false
		},
		output: {
			preset: 'landscape',
			width: 1280,
			height: 720,
			fps: 30,
			encoder: 'mac-hardware-h264',
			videoBitrate: '4M',
			chapters: true,
			variants: ['full']
		},
		note: ''
	};
}

function harness(
	input: {
		djMixRenderPort?: MediaStudioMcpApplicationOptions['djMixRenderPort'];
		sourceRoots?: readonly string[];
	} = {}
) {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-mcp-dj-mix-'));
	tempDirs.push(root);
	const wav = join(root, 'mix.wav');
	writeFileSync(wav, '');
	const store = createLocalSqliteControlPlaneStore({
		path: join(root, 'control-plane.db'),
		sourceRoots: input.sourceRoots ?? [root]
	});
	stores.push(store);
	const application = createMediaStudioMcpApplication({
		store,
		sourceSha,
		tenantRef: 'local',
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: input.sourceRoots ?? [root],
		...(input.djMixRenderPort ? { djMixRenderPort: input.djMixRenderPort } : {})
	});
	return { root, wav, store, application };
}

describe('Media Studio MCP DJ mix tools', () => {
	it('creates revision 1 on first save and lists and reads it back', async () => {
		const { application, wav } = harness();
		const saved = await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft: sampleDraft(wav)
		});
		expect(saved.record.revision).toBe(1);
		expect(saved.replayed).toBe(false);

		const list = await application.mediaDjMixDraftList();
		expect(list.drafts).toHaveLength(1);
		expect(list.drafts[0]).toMatchObject({
			projectId: PROJECT_ID,
			title: 'Friday Night Set',
			artist: 'DJ Squircle',
			revision: 1,
			trackCount: 2,
			durationSeconds: 600
		});

		const got = await application.mediaDjMixDraftGet({ projectId: PROJECT_ID });
		expect(got.draft.title).toBe('Friday Night Set');
		expect(got.record.revision).toBe(1);
		expect(got.project).toMatchObject({ id: PROJECT_ID, tenantRef: 'local' });
	});

	it('compiles a render plan with chapters and overlays plus a balanced split sheet', async () => {
		const { application, wav } = harness();
		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft: sampleDraft(wav)
		});

		const compiled = await application.mediaDjMixCompile({
			projectId: PROJECT_ID,
			showrunnerFeePercent: 10
		});
		expect(compiled.plan.chapters).toEqual([
			{ index: 1, startSeconds: 0, endSeconds: 300, title: '1. Aster — First Light' },
			{ index: 2, startSeconds: 300, endSeconds: 600, title: '2. Borealis — Second Wind' }
		]);
		expect(compiled.plan.overlays).toHaveLength(2);
		expect(compiled.plan.overlays[0]).toMatchObject({
			trackIndex: 1,
			startSeconds: 0,
			endSeconds: 300,
			lines: ['Aster', 'First Light', 'Night Label']
		});
		expect(compiled.splitSheet.totalPercent).toBeCloseTo(100, 2);
		expect(compiled.splitSheet.entries.map((entry) => entry.creatorName)).toEqual(
			expect.arrayContaining(['Aster', 'Borealis', 'Showrunner'])
		);
		expect(compiled.youtubeDescription).toContain('00:00 Aster — First Light [Night Label]');
	});

	it('returns the declared split sheet and refuses a track with no declared splits', async () => {
		const { application, wav } = harness();
		const draft = sampleDraft(wav);
		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft
		});

		const { splitSheet } = await application.mediaDjMixSplitSheet({ projectId: PROJECT_ID });
		expect(splitSheet.totalPercent).toBeCloseTo(100, 2);
		expect(splitSheet.entries).toEqual(
			expect.arrayContaining([
				expect.objectContaining({ creatorName: 'Aster', sharePercent: 75 }),
				expect.objectContaining({ creatorName: 'Borealis', sharePercent: 25 })
			])
		);

		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 1,
			draft: {
				...draft,
				tracks: [draft.tracks[0], { ...draft.tracks[1], splits: [] }]
			}
		});

		await expect(application.mediaDjMixSplitSheet({ projectId: PROJECT_ID })).rejects.toMatchObject(
			{ code: 'dj_mix_split_missing' }
		);
	});

	it('refuses to render without a bound render port', async () => {
		const { application, wav } = harness();
		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft: sampleDraft(wav)
		});

		await expect(application.mediaDjMixRender({ projectId: PROJECT_ID })).rejects.toMatchObject({
			code: 'dj_mix_render_port_unbound'
		});
	});

	it('renders through the port and writes the four deliverable sidecars', async () => {
		const fakePort: NonNullable<MediaStudioMcpApplicationOptions['djMixRenderPort']> = async (
			plan,
			options
		) => {
			const outputPath = join(options.artifactRoot, 'dj-mixes', plan.mixId, 'output.mp4');
			mkdirSync(dirname(outputPath), { recursive: true });
			const bytes = Buffer.from('fake-mp4-bytes');
			writeFileSync(outputPath, bytes);
			return {
				artifactUri: `media-studio://dj-mixes/${plan.mixId}/output.mp4`,
				outputPath,
				planPath: join(dirname(outputPath), 'render-plan.json'),
				byteLength: bytes.byteLength,
				sha256: createHash('sha256').update(bytes).digest('hex'),
				durationSeconds: plan.durationSeconds
			};
		};
		const { application, wav } = harness({ djMixRenderPort: fakePort });
		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft: sampleDraft(wav)
		});

		const savedRecord = (await application.mediaDjMixDraftGet({ projectId: PROJECT_ID })).record;
		const result = await application.mediaDjMixRender({
			projectId: PROJECT_ID,
			expectedRevision: savedRecord.revision,
			expectedSha256: savedRecord.sha256,
			mixId: 'test-mix-001',
			showrunnerFeePercent: 10
		});

		expect(result.artifact.outputPath).toBe(
			join(tempDirs[tempDirs.length - 1], 'artifacts', 'dj-mixes', 'test-mix-001', 'output.mp4')
		);
		expect(result.artifact.sha256).toMatch(/^[a-f0-9]{64}$/);
		expect(result.artifact.byteLength).toBeGreaterThan(0);

		for (const name of [
			'split-sheet.json',
			'branding.json',
			'tracklist.json',
			'youtube-description.txt'
		]) {
			expect(result.sidecars[name]).toBeTruthy();
			expect(existsSync(result.sidecars[name])).toBe(true);
		}

		const description = readFileSync(result.sidecars['youtube-description.txt'], 'utf8');
		expect(description).toContain('00:00 Aster — First Light [Night Label]');
		expect(description).toContain('Tracklist:');
	});

	it('refuses a render against a stale digest before calling the native renderer', async () => {
		let called = false;
		const { application, wav } = harness({
			djMixRenderPort: async () => {
				called = true;
				throw new Error('must not run');
			}
		});
		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft: sampleDraft(wav)
		});
		await expect(
			application.mediaDjMixRender({
				projectId: PROJECT_ID,
				expectedRevision: 1,
				expectedSha256: '0'.repeat(64)
			})
		).rejects.toMatchObject({ code: 'expected_project_revision_mismatch' });
		expect(called).toBe(false);
	});
	it('reports live generation unavailable when no authenticated bridge is bound', async () => {
		const { application } = harness();
		expect(await application.mediaDjMixGenerationCapabilities()).toMatchObject({
			available: false,
			reason: 'generation_bridge_unbound',
			models: []
		});
	});
	it('refuses a draft save that changes audio source custody', async () => {
		const { application, wav } = harness();
		const draft = sampleDraft(wav);
		await application.mediaDjMixDraftSave({
			projectId: PROJECT_ID,
			expectedRevision: 0,
			draft
		});

		await expect(
			application.mediaDjMixDraftSave({
				projectId: PROJECT_ID,
				expectedRevision: 1,
				draft: {
					...draft,
					audio: {
						...draft.audio,
						sources: [{ ...draft.audio.sources[0], sha256: SHA_B }]
					}
				}
			})
		).rejects.toMatchObject({ code: 'dj_mix_draft_audio_immutable' });
	});
});
