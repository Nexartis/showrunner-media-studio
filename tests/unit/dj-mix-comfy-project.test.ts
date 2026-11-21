// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, it, expect, vi } from 'vitest';
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { createDjMixComfyProjectService } from '../../src/lib/server/dj-mix-comfy-project';
import { createDjMixComfyService } from '../../src/lib/server/dj-mix-comfy';
import {
	DEFAULT_COMFY_WORKFLOWS,
	COMFY_COMPUTE_COST
} from '../../src/lib/server/dj-mix-comfy-registry';
import { librarySnapshotSha256 } from '../../src/lib/server/library-connector';
import type { ControlPlaneStore } from '../../src/lib/server/local-sqlite/contracts';
import type { ComfyCompileInput, ComfyJob } from '../../src/lib/dj-mix/comfy';
const sha = 'a'.repeat(64),
	workflow = DEFAULT_COMFY_WORKFLOWS[0].view;
const recipe = {
	prompt:
		'{{track.title}} / {{track.artist}} / {{track.bpm}} / {{track.musicPrompt}} / {{project.title}}',
	negativePrompt: '{{track.lyrics}}',
	providerId: 'comfy',
	modelId: workflow.modelId,
	workflowId: workflow.id,
	workflowSha256: workflow.workflowSha256,
	seed: 42,
	parameters: {
		promptSchedule: [
			{ seconds: 0, prompt: '{{track.title}} sunrise' },
			{ seconds: 1, prompt: '{{track.title}} moonlight' }
		]
	}
};
async function fixture() {
	const root = await mkdtemp(join(tmpdir(), 'aimvs-comfy-project-'));
	const snapshot = {
		title: 'Library title',
		artist: 'Library artist',
		genre: 'Organic house',
		bpm: 121,
		key: 'Am',
		metadataSources: { prompt: 'source' },
		prompt: 'Original music direction {{literal}}',
		lyrics: 'Original lyrics',
		generationProvenance: {},
		redactedMetadataPaths: [],
		visualRecipe: structuredClone(recipe),
		selectedVersionId: 'v1',
		versions: [{ id: 'v1' }]
	};
	const ref = {
		libraryId: 'solunaria-local',
		trackId: 'library-track',
		versionId: 'v1',
		sourceSha256: sha,
		sourceRevision: 3,
		snapshotSha256: librarySnapshotSha256(snapshot),
		snapshot
	};
	const spec = {
		schemaVersion: 1,
		state: 'draft',
		title: 'First Mix',
		artist: 'Solunaria',
		audio: {
			sources: [
				{
					id: 'audio',
					filePath: '/source.wav',
					sha256: sha,
					byteLength: 1,
					durationSeconds: 10,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 't1',
				index: 1,
				startSeconds: 0,
				endSeconds: 10,
				title: 'Coast',
				artist: 'Solunaria',
				bpm: 123,
				libraryTrackRef: ref
			}
		],
		branding: {},
		output: {},
		visualRecipeDefaults: {
			...recipe,
			prompt: 'PROJECT DEFAULT',
			negativePrompt: ''
		}
	};
	const record = {
		projectId: 'mix',
		schema: 'aimvs-dj-mix-draft/v1',
		revision: 2,
		sha256: sha,
		spec
	};
	const getProject = vi.fn((id: string) => ({
		id,
		tenantRef: 'tenant-a',
		name: id
	}));
	const getLatestSpec = vi.fn(() => record);
	const store = { getProject, getLatestSpec } as unknown as ControlPlaneStore;
	const asset = {
		id: 'seed',
		label: 'Seed',
		kind: 'image' as const,
		filePath: '/admitted.png',
		sha256: sha,
		byteLength: 12,
		width: 512,
		height: 288
	};
	const verifyAsset = vi.fn(async () => asset);
	const real = createDjMixComfyService({
		journalRoot: root,
		runtime: async () => undefined,
		importAsset: async () => asset
	});
	const engine = {
		capabilities: vi.fn(async () => ({
			ok: true as const,
			runtime: {
				configured: false,
				kind: null,
				reachable: false,
				reason: 'fixture'
			},
			workflows: [{ ...workflow, status: 'unverified' as const, reason: 'fixture' }]
		})),
		compile: vi.fn((i: ComfyCompileInput) => real.compile(i)),
		submit: vi.fn(
			async (i: {
				input: ComfyCompileInput;
				compiledDigest: string;
				operationId: string;
				acceptUnquotedCost: boolean;
			}) => {
				if (real.compile(i.input).digest !== i.compiledDigest)
					throw new Error('comfy_compile_conflict');
				return {
					id: 'job',
					operationId: i.operationId,
					projectId: i.input.projectId,
					revision: i.input.revision,
					trackId: i.input.trackId,
					compiledDigest: i.compiledDigest,
					status: 'queued' as const,
					cost: COMFY_COMPUTE_COST
				};
			}
		),
		list: vi.fn<(i: { projectId: string }) => Promise<ComfyJob[]>>(async () => []),
		poll: vi.fn(async () => ({ id: 'job' }) as ComfyJob),
		cancel: vi.fn(async () => ({ id: 'job' }) as ComfyJob)
	};
	const options = {
		store,
		tenantRef: 'tenant-a',
		sourceRoots: [],
		artifactRoot: root,
		settingsRoot: root,
		environment: {},
		verifyAsset,
		importAsset: async () => asset,
		engine
	};
	const service = createDjMixComfyProjectService(options);
	const request = {
		projectId: 'mix',
		expectedRevision: 2,
		trackId: 't1',
		seedAssetId: 'seed',
		workflowId: workflow.id,
		workflowVersion: workflow.version,
		frames: 16,
		fps: 8,
		width: 512,
		height: 288
	};
	return {
		root,
		snapshot,
		ref,
		spec,
		record,
		store,
		getProject,
		getLatestSpec,
		asset,
		verifyAsset,
		engine,
		options,
		service,
		request
	};
}
describe('Comfy saved project facade', () => {
	it('resolves the saved library snapshot with exact track/project bindings and freezes provenance into the compile digest', async () => {
		const f = await fixture();
		const compiled = await f.service.compile({
			...f.request,
			prompt: 'CLIENT OVERRIDE'
		});
		expect(compiled.prompt).toBe(
			'Coast / Solunaria / 123 / Original music direction {{literal}} / First Mix'
		);
		expect(compiled.negativePrompt).toBe('Original lyrics');
		const input = f.engine.compile.mock.calls[0][0];
		expect(input.resolvedRecipe.bindings).toMatchObject({
			'track.title': 'Coast',
			'track.bpm': 123
		});
		expect(input.resolvedRecipe.source).toBe('library-track');
		expect(input.resolvedRecipe.projectSha256).toBe(sha);
		expect(input.resolvedRecipe.libraryTrackRef).toEqual(f.ref);
		expect(input.promptSchedule).toEqual([
			{ seconds: 0, prompt: 'Coast sunrise' },
			{ seconds: 1, prompt: 'Coast moonlight' }
		]);
		expect(input.seedNumber).toBe(42);
		expect(f.snapshot.prompt).toBe('Original music direction {{literal}}');
	});
	it('uses whole track override before library and project recipes', async () => {
		const f = await fixture();
		Object.assign(f.spec.tracks[0], {
			visualRecipeOverride: {
				...recipe,
				prompt: 'TRACK OVERRIDE',
				negativePrompt: '',
				parameters: {}
			}
		});
		expect((await f.service.compile(f.request)).prompt).toBe('TRACK OVERRIDE');
		expect(f.engine.compile.mock.calls[0][0].resolvedRecipe.source).toBe('track-override');
	});
	it('blocks stale revisions and tampered snapshot hashes before touching the engine or admitted asset', async () => {
		const f = await fixture();
		await expect(f.service.compile({ ...f.request, expectedRevision: 1 })).rejects.toMatchObject({
			code: 'expected_project_revision_mismatch'
		});
		f.ref.snapshotSha256 = 'b'.repeat(64);
		await expect(f.service.compile(f.request)).rejects.toMatchObject({
			code: 'library_snapshot_digest_mismatch'
		});
		expect(f.engine.capabilities).not.toHaveBeenCalled();
		expect(f.engine.compile).not.toHaveBeenCalled();
		expect(f.verifyAsset).not.toHaveBeenCalled();
	});
	it('blocks unresolved metadata and saved graph hash changes without compiling or submitting', async () => {
		const f = await fixture();
		f.snapshot.visualRecipe.prompt = '{{bad.token}}';
		f.ref.snapshotSha256 = librarySnapshotSha256(f.snapshot);
		await expect(f.service.compile(f.request)).rejects.toMatchObject({
			code: 'visual_recipe_bindings_unresolved'
		});
		expect(f.engine.capabilities).not.toHaveBeenCalled();
		f.snapshot.visualRecipe.prompt = 'Plain coast';
		f.snapshot.visualRecipe.workflowSha256 = 'b'.repeat(64);
		f.ref.snapshotSha256 = librarySnapshotSha256(f.snapshot);
		await expect(f.service.compile(f.request)).rejects.toMatchObject({
			code: 'comfy_workflow_digest_mismatch'
		});
		expect(f.engine.compile).not.toHaveBeenCalled();
		expect(f.engine.submit).not.toHaveBeenCalled();
	});
	it('submits only a reviewed compiled digest with stable operation ID and explicit unquoted-cost acknowledgement', async () => {
		const f = await fixture();
		const compiled = await f.service.compile(f.request);
		await expect(
			f.service.submit({
				...f.request,
				operationId: 'stable',
				compiledDigest: compiled.digest,
				acceptUnquotedCost: true
			})
		).resolves.toMatchObject({ status: 'queued' });
		expect(f.engine.submit).toHaveBeenCalledWith(
			expect.objectContaining({
				operationId: 'stable',
				compiledDigest: compiled.digest,
				acceptUnquotedCost: true,
				input: expect.objectContaining({
					revision: 2,
					workflowSha256: workflow.workflowSha256
				})
			})
		);
		await expect(
			f.service.submit({
				...f.request,
				operationId: 'stable',
				compiledDigest: compiled.digest,
				acceptUnquotedCost: false
			})
		).rejects.toMatchObject({ code: 'comfy_submission_invalid' });
		f.spec.title = 'Edited mix';
		await expect(
			f.service.submit({
				...f.request,
				operationId: 'stable',
				compiledDigest: compiled.digest,
				acceptUnquotedCost: true
			})
		).rejects.toThrow('comfy_compile_conflict');
	});
	it('refuses another project job before polling or canceling and permits its owned job', async () => {
		const f = await fixture();
		const job = {
			id: 'mine',
			projectId: 'mix',
			status: 'queued',
			cost: COMFY_COMPUTE_COST
		} as ComfyJob;
		f.engine.list.mockImplementation(async ({ projectId }) => (projectId === 'mix' ? [job] : []));
		await expect(f.service.poll({ projectId: 'other', jobId: 'mine' })).rejects.toMatchObject({
			code: 'comfy_job_not_found'
		});
		await expect(f.service.cancel({ projectId: 'other', jobId: 'mine' })).rejects.toMatchObject({
			code: 'comfy_job_not_found'
		});
		expect(f.engine.poll).not.toHaveBeenCalled();
		expect(f.engine.cancel).not.toHaveBeenCalled();
		await f.service.poll({ projectId: 'mix', jobId: 'mine' });
		expect(f.engine.poll).toHaveBeenCalledWith({ jobId: 'mine' });
	});
	it('isolates on-disk job journals by tenant even when project IDs match', async () => {
		const f = await fixture();
		const hash = createHash('sha256').update('tenant-a').digest('hex');
		const dir = join(f.root, 'comfy-jobs', hash, 'dj-mix-comfy');
		await mkdir(dir, { recursive: true });
		const job = {
			id: 'comfy-' + 'a'.repeat(32),
			projectId: 'mix',
			status: 'queued',
			cost: COMFY_COMPUTE_COST
		};
		await writeFile(join(dir, job.id + '.json'), JSON.stringify({ job }));
		const a = createDjMixComfyProjectService({
			...f.options,
			engine: undefined
		});
		expect(await a.list({ projectId: 'mix' })).toHaveLength(1);
		const store = {
			getProject: () => ({ id: 'mix', tenantRef: 'tenant-b', name: 'Mix' }),
			getLatestSpec: () => f.record
		} as unknown as ControlPlaneStore;
		const b = createDjMixComfyProjectService({
			...f.options,
			store,
			tenantRef: 'tenant-b',
			engine: undefined
		});
		expect(await b.list({ projectId: 'mix' })).toEqual([]);
	});
});

describe('saved story shot handoff', () => {
	it('uses exact compiled story prompt without modifying the saved recipe and blocks partial/stale binding', async () => {
		const f = await fixture();
		const { djMixDraftSchema } = await import('../../src/lib/dj-mix/contracts');
		const { compileSavedDjMixStory } = await import('../../src/lib/server/dj-mix-story');
		Object.assign(f.snapshot.versions[0], { sha256: sha });
		f.ref.snapshotSha256 = librarySnapshotSha256(f.snapshot);
		Object.assign(f.spec, {
			storyPlan: {
				sourceSha256: sha,
				direction: 'Coastal voyage',
				continuity: 'Same vessel',
				beats: [
					{
						id: 'opening',
						title: 'Opening',
						trackId: 't1',
						startSeconds: 0,
						endSeconds: 10,
						prompt: 'The sail slowly becomes woven moonlight.',
						startState: 'Cream sail',
						endState: 'Woven moonlight',
						camera: 'Fixed',
						continuityMode: 'independent',
						review: 'confirmed'
					}
				]
			}
		});
		const saved = {
			record: { projectId: 'mix', revision: 2, sha256: sha },
			draft: djMixDraftSchema.parse(f.spec),
			project: {} as never
		};
		const compiledStory = compileSavedDjMixStory(saved);
		const compiled = await f.service.compile({
			...f.request,
			storyBeatId: 'opening',
			storyCompiledSha256: compiledStory.compiledSha256
		});
		expect(compiled.prompt).toContain('The sail slowly becomes woven moonlight.');
		expect(compiled.context).toMatchObject({
			storyBinding: {
				audioStartSeconds: 0,
				audioEndSeconds: 2,
				sourceSha256: sha,
				beatId: 'opening'
			}
		});
		expect(f.snapshot.visualRecipe.prompt).toBe(recipe.prompt);
		expect(f.engine.compile.mock.calls[0][0].promptSchedule).toBeUndefined();
		await expect(f.service.compile({ ...f.request, storyBeatId: 'opening' })).rejects.toMatchObject(
			{ code: 'comfy_story_binding_invalid' }
		);
		await expect(
			f.service.compile({
				...f.request,
				storyBeatId: 'opening',
				storyCompiledSha256: 'b'.repeat(64)
			})
		).rejects.toMatchObject({ code: 'story_compilation_stale' });
		await expect(
			f.service.compile({
				...f.request,
				storyBeatId: 'opening',
				storyCompiledSha256: compiledStory.compiledSha256,
				storyOffsetSeconds: 4
			})
		).rejects.toMatchObject({ code: 'comfy_continuity_provenance_unavailable' });
	});
});

describe('verified story continuation clock', () => {
	it('accepts verified end-frame lineage and rejects another recording or nonadjacent parent', async () => {
		const f = await fixture();
		const { djMixDraftSchema } = await import('../../src/lib/dj-mix/contracts');
		const { compileSavedDjMixStory } = await import('../../src/lib/server/dj-mix-story');
		Object.assign(f.snapshot.versions[0], { sha256: sha });
		f.ref.snapshotSha256 = librarySnapshotSha256(f.snapshot);
		Object.assign(f.spec, {
			storyPlan: {
				sourceSha256: sha,
				direction: 'Voyage',
				continuity: 'Same sail',
				beats: [
					{
						id: 'opening',
						title: 'Opening',
						trackId: 't1',
						startSeconds: 0,
						endSeconds: 10,
						prompt: 'Sail becomes woven light.',
						startState: 'Sail',
						endState: 'Woven light',
						camera: 'Fixed',
						continuityMode: 'independent',
						review: 'confirmed'
					}
				]
			}
		});
		const story = compileSavedDjMixStory({
			record: { projectId: 'mix', revision: 2, sha256: sha },
			draft: djMixDraftSchema.parse(f.spec),
			project: {} as never
		});
		const extractionRef = {
			id: 'prov-' + 'c'.repeat(64),
			sha256: 'c'.repeat(64),
			outputSha256: sha,
			kind: 'frame-extraction' as const
		};
		const generationRef = {
			id: 'prov-' + 'd'.repeat(64),
			sha256: 'd'.repeat(64),
			outputSha256: 'b'.repeat(64),
			kind: 'generation' as const
		};
		const seed = { ...f.asset, provenanceRefs: [extractionRef] };
		const parent = {
			...f.asset,
			id: 'parent',
			kind: 'video' as const,
			sha256: 'b'.repeat(64),
			sourceDurationSeconds: 4,
			provenanceRefs: [generationRef]
		};
		const previous = {
			planContentSha256: story.planContentSha256 as string | undefined,
			sourceSha256: sha,
			beatId: 'opening',
			audioEndSeconds: 4,
			trimDurationSeconds: 4
		};
		const getProvenance = async (id: string) =>
			id === extractionRef.id
				? ({
						ref: extractionRef,
						record: {
							kind: 'frame-extraction',
							output: { sha256: sha },
							extraction: {
								parentAssetId: parent.id,
								parentSha256: parent.sha256,
								frameIndex: 95,
								timeSeconds: 95 / 24,
								fps: 24
							}
						}
					} as never)
				: ({
						ref: generationRef,
						record: {
							kind: 'generation',
							output: { sha256: parent.sha256 },
							generation: { context: { input: { context: { storyBinding: previous } } } }
						}
					} as never);
		const service = createDjMixComfyProjectService({
			...f.options,
			verifyAsset: async (id: string) => (id === parent.id ? parent : seed),
			getProvenance
		});
		const request = {
			...f.request,
			storyBeatId: 'opening',
			storyCompiledSha256: story.compiledSha256,
			storyOffsetSeconds: 4
		};
		expect((await service.compile(request)).context?.storyBinding).toMatchObject({
			parentBeatId: 'opening',
			audioStartSeconds: 4,
			audioEndSeconds: 6
		});
		previous.planContentSha256 = 'f'.repeat(64);
		await expect(service.compile(request)).rejects.toMatchObject({
			code: 'comfy_continuity_clock_mismatch'
		});
		previous.planContentSha256 = undefined;
		await expect(service.compile(request)).rejects.toMatchObject({
			code: 'comfy_continuity_clock_mismatch'
		});
		previous.planContentSha256 = story.planContentSha256;
		previous.audioEndSeconds = 3;
		await expect(service.compile(request)).rejects.toMatchObject({
			code: 'comfy_continuity_clock_mismatch'
		});
		previous.audioEndSeconds = 4;
		previous.sourceSha256 = 'e'.repeat(64);
		await expect(service.compile(request)).rejects.toMatchObject({
			code: 'comfy_continuity_clock_mismatch'
		});
	});
});
