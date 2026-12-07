// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { join } from 'node:path';
import type {
	GenerationProvenanceInput,
	AssetProvenanceRef,
	AssetProvenanceRecord
} from '../dj-mix/provenance';
import { createHash } from 'node:crypto';
import { resolveStoryGenerationBinding } from './dj-mix-story';
import { z } from 'zod';
import { compileVisualRecipe, resolveVisualRecipe } from '../dj-mix/visual-recipe';
import type { ComfyCompileInput } from '../dj-mix/comfy';
import { createDjMixDraftService } from './dj-mix-drafts';
import { createDjMixComfyService } from './dj-mix-comfy';
import { createProviderSettingsService, readProviderCredential } from './provider-settings';
import { librarySnapshotSha256 } from './library-connector';
import { DjMixImportError, type DjMixImportedAsset, type DjMixImportSource } from './dj-mix-import';
import type { ControlPlaneStore } from './local-sqlite/contracts';

export const djMixComfyRequestSchema = z.object({
	projectId: z.string().min(1).max(128),
	expectedRevision: z.number().int().positive(),
	trackId: z.string().min(1).max(80),
	seedAssetId: z.string().min(1).max(200),
	endSeedAssetId: z.string().min(1).max(200).optional(),
	storyBeatId: z.string().min(1).max(200).optional(),
	storyCompiledSha256: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.optional(),
	storyOffsetSeconds: z.number().finite().min(0).optional(),
	workflowId: z.string().min(1).max(300),
	workflowVersion: z.string().min(1).max(100),
	frames: z.number().int().min(1).max(240),
	fps: z.number().int().min(1).max(60),
	width: z.number().int().min(64).max(2048),
	height: z.number().int().min(64).max(2048)
});
export type DjMixComfyRequest = z.infer<typeof djMixComfyRequestSchema>;
export const djMixComfySubmitSchema = djMixComfyRequestSchema.extend({
	operationId: z.string().min(1).max(200),
	compiledDigest: z.string().regex(/^[a-f0-9]{64}$/),
	acceptUnquotedCost: z.literal(true)
});
export interface DjMixComfyProjectOptions {
	store: ControlPlaneStore;
	tenantRef: string;
	sourceRoots: readonly string[];
	artifactRoot: string;
	settingsRoot: string;
	environment: Record<string, unknown>;
	verifyAsset(id: string): Promise<DjMixImportedAsset>;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
	recordGenerationProvenance?(input: GenerationProvenanceInput): Promise<DjMixImportedAsset>;
	getProvenance?(id: string): Promise<{ ref: AssetProvenanceRef; record: AssetProvenanceRecord }>;
	engine?: ReturnType<typeof createDjMixComfyService>;
}
function fail(code: string, message: string, status = 400): never {
	throw new DjMixImportError(code, message, status);
}
export function createDjMixComfyProjectService(options: DjMixComfyProjectOptions) {
	const drafts = createDjMixDraftService(options.store, options.tenantRef, options.sourceRoots);
	const settings = createProviderSettingsService({
		root: options.settingsRoot,
		environment: options.environment
	});
	const engine =
		options.engine ??
		createDjMixComfyService({
			journalRoot: join(
				options.artifactRoot,
				'comfy-jobs',
				createHash('sha256').update(options.tenantRef).digest('hex')
			),
			importAsset: options.importAsset,
			recordGenerationProvenance: options.recordGenerationProvenance,
			runtime: async () => {
				if (!settings.selection('comfy').enabled) return undefined;
				const apiKey = await readProviderCredential('comfy', options.environment);
				return apiKey
					? {
							kind: 'cloud' as const,
							baseUrl: 'https://cloud.comfy.org',
							apiKey
						}
					: undefined;
			}
		});
	async function checked(value: unknown): Promise<ComfyCompileInput> {
		const parsed = djMixComfyRequestSchema.safeParse(value);
		if (!parsed.success)
			fail(
				'comfy_project_request_invalid',
				'Select a saved project, track, seed and supported workflow settings.'
			);
		const input = parsed.data;
		const saved = drafts.get(input.projectId);
		if (saved.record.revision !== input.expectedRevision)
			fail(
				'expected_project_revision_mismatch',
				'Save and recompile the current project before generating.',
				409
			);
		const selected = saved.draft.production?.designContext?.generationRoute;
		const route = selected?.provider ?? 'unselected';
		if (route !== 'unselected' && route !== 'comfy')
			fail(
				'generation_route_mismatch',
				'This endpoint uses Comfy. Use the explicitly selected provider bridge instead.',
				409
			);
		if (selected?.workflowId && selected.workflowId !== input.workflowId)
			fail(
				'generation_workflow_mismatch',
				'The requested workflow differs from the saved design selection.',
				409
			);
		const hasStory =
			input.storyBeatId !== undefined ||
			input.storyCompiledSha256 !== undefined ||
			input.storyOffsetSeconds !== undefined;
		if (hasStory && (!input.storyBeatId || !input.storyCompiledSha256))
			fail(
				'comfy_story_binding_invalid',
				'Select both the story beat and exact compiled story digest.'
			);
		const storyBinding = hasStory
			? resolveStoryGenerationBinding(saved, {
					storyBeatId: input.storyBeatId!,
					storyCompiledSha256: input.storyCompiledSha256!,
					trackId: input.trackId,
					frames: input.frames,
					fps: input.fps,
					storyOffsetSeconds: input.storyOffsetSeconds
				})
			: undefined;
		const track = saved.draft.tracks.find((t) => t.id === input.trackId);
		if (!track) fail('comfy_track_not_found', 'The selected track is not in this project.', 404);
		const reference = track.libraryTrackRef;
		if (reference && librarySnapshotSha256(reference.snapshot) !== reference.snapshotSha256)
			fail(
				'library_snapshot_digest_mismatch',
				'The saved library snapshot has changed. Refresh its link before compiling.',
				409
			);
		const resolved = resolveVisualRecipe({
			trackOverride: track.visualRecipeOverride,
			libraryRecipe: reference?.snapshot.visualRecipe,
			projectDefault: saved.draft.visualRecipeDefaults
		});
		if (!resolved.recipe)
			fail('visual_recipe_required', 'Save a visual recipe for this track before compiling.');
		const recipe = resolved.recipe;
		if (recipe.providerId !== 'comfy')
			fail('visual_recipe_provider_mismatch', 'Choose a Comfy workflow recipe before compiling.');
		if (recipe.workflowId && recipe.workflowId !== input.workflowId)
			fail(
				'visual_recipe_workflow_mismatch',
				'Selected workflow differs from the saved visual recipe.',
				409
			);
		const context = {
			track: {
				title: track.title,
				artist: track.artist,
				genre: reference?.snapshot.genre ?? saved.draft.genre,
				bpm: track.bpm ?? reference?.snapshot.bpm,
				key: track.key ?? reference?.snapshot.key,
				musicPrompt: reference?.snapshot.prompt,
				lyrics: reference?.snapshot.lyrics
			},
			project: { title: saved.draft.title }
		};
		const compiled = compileVisualRecipe({ recipe: recipe, ...context });
		if (!compiled.ok || !compiled.prompt)
			fail('visual_recipe_bindings_unresolved', compiled.errors.join('; '));
		const catalog = await engine.capabilities();
		const workflow = catalog.workflows.find(
			(w) => w.id === input.workflowId && w.version === input.workflowVersion
		);
		if (!workflow)
			fail(
				'comfy_workflow_not_registered',
				'The selected workflow version is not registered.',
				409
			);
		if (selected?.modelId && selected.modelId !== workflow.modelId)
			fail(
				'generation_model_mismatch',
				'The workflow model differs from the saved design selection.',
				409
			);
		if (recipe.workflowSha256 && recipe.workflowSha256 !== workflow.workflowSha256)
			fail(
				'comfy_workflow_digest_mismatch',
				'The saved recipe refers to a different workflow graph. Review and save the updated recipe.',
				409
			);
		const seed = await options.verifyAsset(input.seedAssetId);
		if (seed.kind !== 'image') fail('comfy_seed_invalid', 'Choose an admitted seed image.');
		const endSeed = input.endSeedAssetId
			? await options.verifyAsset(input.endSeedAssetId)
			: undefined;
		if (endSeed && endSeed.kind !== 'image')
			fail('comfy_end_seed_invalid', 'Choose an admitted ending image.');
		if (storyBinding?.continuityMode === 'bridge' && (!workflow.endSeedRequired || !endSeed))
			fail(
				'comfy_story_bridge_inputs_required',
				'A story bridge needs the registered first/last workflow and an admitted ending image.'
			);
		if (
			storyBinding &&
			(storyBinding.continuityMode === 'continue' || (input.storyOffsetSeconds ?? 0) > 0)
		) {
			if (!options.getProvenance)
				fail(
					'comfy_continuity_provenance_unavailable',
					'Verified frame provenance is required for a story continuation.',
					409
				);
			const parentBeatId = 'parentBeatId' in storyBinding ? storyBinding.parentBeatId : undefined;
			if (typeof parentBeatId !== 'string')
				fail(
					'comfy_continuity_parent_missing',
					'The compiled story does not identify the preceding beat.',
					409
				);
			let matching = false;
			for (const ref of seed.provenanceRefs ?? []) {
				if (ref.kind !== 'frame-extraction') continue;
				const extracted = await options.getProvenance(ref.id);
				if (
					extracted.record.kind !== 'frame-extraction' ||
					extracted.record.output.sha256 !== seed.sha256 ||
					extracted.ref.sha256 !== ref.sha256
				)
					fail(
						'comfy_continuity_provenance_mismatch',
						'The clean frame does not bind its admitted source bytes.',
						409
					);
				const e = extracted.record.extraction,
					parent = await options.verifyAsset(e.parentAssetId);
				if (parent.kind !== 'video' || parent.sha256 !== e.parentSha256)
					fail('comfy_continuity_parent_changed', 'The preceding video source changed.', 409);
				for (const origin of parent.provenanceRefs ?? []) {
					if (origin.kind !== 'generation') continue;
					const generated = await options.getProvenance(origin.id);
					if (
						generated.record.kind !== 'generation' ||
						generated.record.output.sha256 !== parent.sha256 ||
						generated.ref.sha256 !== origin.sha256
					)
						fail(
							'comfy_continuity_provenance_mismatch',
							'The parent generation does not bind its admitted video.',
							409
						);
					const context = generated.record.generation.context;
					const priorInput = context.input as
						{ context?: { storyBinding?: Record<string, unknown> } } | undefined;
					const previous = priorInput?.context?.storyBinding;
					const tolerance = 1 / storyBinding.outputFps + 1e-6;
					if (
						previous &&
						previous.sourceSha256 === storyBinding.sourceSha256 &&
						typeof previous.planContentSha256 === 'string' &&
						previous.planContentSha256 === storyBinding.planContentSha256 &&
						previous.beatId === parentBeatId &&
						typeof previous.audioEndSeconds === 'number' &&
						Number.isFinite(previous.audioEndSeconds) &&
						typeof previous.trimDurationSeconds === 'number' &&
						Number.isFinite(previous.trimDurationSeconds) &&
						e.fps &&
						Math.abs(previous.audioEndSeconds - storyBinding.audioStartSeconds) <= tolerance &&
						Math.abs(e.timeSeconds + 1 / e.fps - previous.trimDurationSeconds) <=
							Math.max(tolerance, 1 / e.fps + 1e-6)
					)
						matching = true;
				}
			}
			if (!matching)
				fail(
					'comfy_continuity_clock_mismatch',
					'Choose a verified clean end frame from the preceding story generation on this same recording clock.',
					409
				);
		}
		let promptSchedule: Array<{ seconds: number; prompt: string }> | undefined;
		if (!storyBinding && recipe.parameters?.promptSchedule !== undefined) {
			const points = z
				.array(
					z
						.object({
							seconds: z.number().min(0),
							prompt: z.string().min(1).max(20000)
						})
						.strict()
				)
				.min(1)
				.max(64)
				.safeParse(recipe.parameters.promptSchedule);
			if (!points.success)
				fail(
					'comfy_prompt_schedule_invalid',
					'Prompt journey requires time and prompt for every point.'
				);
			promptSchedule = points.data.map((point) => {
				const rendered = compileVisualRecipe({
					recipe: { ...recipe, prompt: point.prompt },
					...context
				});
				if (!rendered.ok || !rendered.prompt)
					fail('comfy_prompt_schedule_bindings_unresolved', rendered.errors.join('; '));
				return { seconds: point.seconds, prompt: rendered.prompt };
			});
		}
		return {
			projectId: input.projectId,
			revision: input.expectedRevision,
			trackId: track.id,
			workflowId: workflow.id,
			workflowVersion: workflow.version,
			workflowSha256: workflow.workflowSha256,
			frames: input.frames,
			fps: input.fps,
			width: input.width,
			height: input.height,
			seed,
			...(endSeed ? { endSeed } : {}),
			...(storyBinding ? { context: { storyBinding } } : {}),
			resolvedRecipe: {
				prompt: storyBinding ? storyBinding.prompt : compiled.prompt,
				negativePrompt: compiled.negativePrompt,
				bindings: compiled.bindings,
				source: resolved.source,
				recipe: recipe,
				projectSha256: saved.record.sha256,
				...(reference ? { libraryTrackRef: reference } : {})
			},
			...(promptSchedule ? { promptSchedule } : {}),
			...(recipe.seed !== undefined ? { seedNumber: recipe.seed } : {})
		};
	}
	async function ownedJob(projectId: string, jobId: string) {
		drafts.get(projectId);
		if (!(await engine.list({ projectId })).some((job) => job.id === jobId))
			fail('comfy_job_not_found', 'No workflow job belongs to this project with that ID.', 404);
	}
	return {
		capabilities: () => engine.capabilities(),
		async compile(input: unknown) {
			return engine.compile(await checked(input));
		},
		async submit(input: unknown) {
			const parsed = djMixComfySubmitSchema.safeParse(input);
			if (!parsed.success)
				fail(
					'comfy_submission_invalid',
					'A compiled digest, stable operation ID and compute-cost acknowledgement are required.'
				);
			return engine.submit({
				input: await checked(parsed.data),
				operationId: parsed.data.operationId,
				compiledDigest: parsed.data.compiledDigest,
				acceptUnquotedCost: parsed.data.acceptUnquotedCost
			});
		},
		async list(input: { projectId: string }) {
			drafts.get(input.projectId);
			return engine.list(input);
		},
		async poll(input: { projectId: string; jobId: string }) {
			await ownedJob(input.projectId, input.jobId);
			return engine.poll({ jobId: input.jobId });
		},
		async cancel(input: { projectId: string; jobId: string }) {
			await ownedJob(input.projectId, input.jobId);
			return engine.cancel({ jobId: input.jobId });
		}
	};
}
