// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { z } from 'zod';
import {
	djMixDraftSchema,
	djMixDuration,
	type DjMixDraft,
	type DjMixVisualRegion
} from '../dj-mix/contracts.ts';
import type { ComfyJob } from '../dj-mix/comfy.ts';
import type { createDjMixImportService } from './dj-mix-import.ts';
import { transitionTiming } from '../dj-mix/transition-timing.ts';
import { compileDjMixStory } from '../dj-mix/story.ts';
import { createDjMixDraftService, DjMixDraftError } from './dj-mix-drafts.ts';
import { librarySnapshotSha256 } from './library-connector.ts';
import type { ControlPlaneStore } from './local-sqlite/contracts.ts';

export const djMixStoryCompileRequestSchema = z
	.object({
		projectId: z.string().min(1).max(128),
		expectedRevision: z.number().int().positive()
	})
	.strict();
type SavedDraft = ReturnType<ReturnType<typeof createDjMixDraftService>['get']>;
function canonical(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
	return (
		'{' +
		Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => a.localeCompare(b))
			.map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
			.join(',') +
		'}'
	);
}
export function compileSavedDjMixStory(saved: SavedDraft) {
	for (const track of saved.draft.tracks) {
		const ref = track.libraryTrackRef;
		if (!ref) continue;
		if (
			librarySnapshotSha256(ref.snapshot) !== ref.snapshotSha256 ||
			!ref.snapshot.versions.some((v) => v.id === ref.versionId && v.sha256 === ref.sourceSha256)
		)
			throw new DjMixDraftError(
				'story_source_context_changed',
				'A pinned track context or audio version changed. Refresh and recompile.',
				409
			);
	}
	const plan = compileDjMixStory(saved.draft);
	const bound = {
		projectId: saved.record.projectId,
		revision: saved.record.revision,
		sha256: saved.record.sha256,
		plan
	};
	return {
		...bound,
		planContentSha256: createHash('sha256').update(canonical(plan)).digest('hex'),
		compiledSha256: createHash('sha256').update(canonical(bound)).digest('hex')
	};
}
export type SavedDjMixStoryCompilation = ReturnType<typeof compileSavedDjMixStory>;
export function createDjMixStoryService(options: {
	store: ControlPlaneStore;
	tenantRef: string;
	sourceRoots: readonly string[];
}) {
	const drafts = createDjMixDraftService(options.store, options.tenantRef, options.sourceRoots);
	return {
		compile(value: unknown) {
			const input = djMixStoryCompileRequestSchema.safeParse(value);
			if (!input.success)
				throw new DjMixDraftError(
					'story_compile_request_invalid',
					'Select a saved project and exact revision.'
				);
			const saved = drafts.get(input.data.projectId);
			if (saved.record.revision !== input.data.expectedRevision)
				throw new DjMixDraftError(
					'expected_project_revision_mismatch',
					'Save and compile the current project revision.',
					409
				);
			return compileSavedDjMixStory(saved);
		}
	};
}
/** Paid generation must consume the same reviewed saved script the operator saw. */
export function resolveStoryGenerationBinding(
	saved: SavedDraft,
	input: {
		storyBeatId: string;
		storyCompiledSha256: string;
		trackId: string;
		frames: number;
		fps: number;
		storyOffsetSeconds?: number;
	}
) {
	const compiled = compileSavedDjMixStory(saved);
	if (compiled.compiledSha256 !== input.storyCompiledSha256)
		throw new DjMixDraftError(
			'story_compilation_stale',
			'The script, audio, source context or timing changed. Recompile before generation.',
			409
		);
	const beat = compiled.plan.beats.find((b) => b.id === input.storyBeatId);
	if (!beat || beat.trackId !== input.trackId)
		throw new DjMixDraftError(
			'story_beat_missing',
			'The requested story beat does not belong to this mix track.'
		);
	if (!beat.ready)
		throw new DjMixDraftError(
			'story_beat_not_ready',
			'Confirm the story and its musical cues before generating.'
		);
	const offset = input.storyOffsetSeconds ?? 0;
	const generatedDurationSeconds = input.frames / input.fps;
	if (
		!Number.isFinite(offset) ||
		offset < 0 ||
		offset >= beat.durationSeconds ||
		!Number.isFinite(generatedDurationSeconds) ||
		generatedDurationSeconds <= 0
	)
		throw new DjMixDraftError(
			'story_generation_range_invalid',
			'Choose a continuation offset inside this story beat.'
		);
	const audioStartSeconds = beat.startSeconds + offset;
	const audioEndSeconds = Math.min(beat.endSeconds, audioStartSeconds + generatedDurationSeconds);
	const startFrame = Math.round(audioStartSeconds * compiled.plan.outputFps);
	const endFrame = Math.round(audioEndSeconds * compiled.plan.outputFps);
	if (endFrame <= startFrame)
		throw new DjMixDraftError(
			'story_generation_range_invalid',
			'The continuation interval is shorter than an export frame.'
		);
	return {
		schema: 'aimvs-dj-mix-story-binding/v1' as const,
		compiledSha256: compiled.compiledSha256,
		planContentSha256: compiled.planContentSha256,
		sourceSha256: compiled.plan.sourceSha256,
		beatId: beat.id,
		trackId: beat.trackId,
		audioStartSeconds,
		audioEndSeconds,
		startFrame,
		endFrame,
		outputFps: compiled.plan.outputFps,
		generatedDurationSeconds,
		trimDurationSeconds: audioEndSeconds - audioStartSeconds,
		prompt: beat.prompt,
		continuityMode: beat.continuityMode,
		parentBeatId:
			offset > 0 ? beat.id : compiled.plan.beats[compiled.plan.beats.indexOf(beat) - 1]?.id,
		startState: beat.startState,
		endState: beat.endState,
		context: beat.context
	};
}

export const djMixStoryPlaceRequestSchema = z
	.object({
		projectId: z.string().min(1).max(128),
		expectedRevision: z.number().int().positive(),
		jobId: z.string().min(1).max(200),
		operationId: z.string().min(1).max(200).optional()
	})
	.strict();
export type DjMixStoryPlaceRequest = z.infer<typeof djMixStoryPlaceRequestSchema>;
const placementBindingSchema = z.object({
	schema: z.literal('aimvs-dj-mix-story-binding/v1'),
	planContentSha256: z.string().regex(/^[a-f0-9]{64}$/),
	sourceSha256: z.string().regex(/^[a-f0-9]{64}$/),
	beatId: z.string(),
	trackId: z.string(),
	audioStartSeconds: z.number().finite().nonnegative(),
	audioEndSeconds: z.number().finite().positive(),
	startFrame: z.number().int().nonnegative(),
	endFrame: z.number().int().positive(),
	outputFps: z.number().positive(),
	trimDurationSeconds: z.number().finite().positive()
});
/** Replace only the selected audio interval. Audio and all other edit layers stay unchanged. */
export function placeStoryRegion(draft: DjMixDraft, region: DjMixVisualRegion): DjMixDraft {
	const existing = draft.visual?.regions?.length
		? draft.visual.regions
		: [
				{
					id: 'story-background',
					startSeconds: 0,
					endSeconds: djMixDuration(draft),
					kind: 'color' as const,
					inSeconds: 0,
					fit: 'cover' as const,
					loop: false,
					card: 'none' as const
				}
			];
	const pieces: DjMixVisualRegion[] = [];
	const origins = new Map<string, DjMixVisualRegion>();
	for (const prior of existing) origins.set(prior.id, prior);
	for (const prior of existing) {
		if (prior.endSeconds <= region.startSeconds || prior.startSeconds >= region.endSeconds) {
			pieces.push({ ...prior });
			continue;
		}
		if (prior.startSeconds < region.startSeconds) {
			const left = { ...prior, endSeconds: region.startSeconds };
			delete left.transitionToNext;
			pieces.push(left);
		}
		if (prior.endSeconds > region.endSeconds) {
			const id =
				'tail-' +
				createHash('sha256')
					.update(prior.id + '\0' + region.id)
					.digest('hex')
					.slice(0, 48);
			origins.set(id, prior);
			pieces.push({
				...prior,
				id,
				startSeconds: region.endSeconds
			});
		}
	}
	pieces.push(region);
	pieces.sort((a, b) => a.startSeconds - b.startSeconds);
	for (let i = 0; i < pieces.length; i++) {
		const part = pieces[i],
			next = pieces[i + 1];
		if (
			!next ||
			next.id === region.id ||
			(part.transitionToNext &&
				part.transitionToNext.durationSeconds >
					Math.min(part.endSeconds - part.startSeconds, next.endSeconds - next.startSeconds))
		)
			delete part.transitionToNext;
	}
	const pre = (previous: DjMixVisualRegion | undefined, boundary: number) =>
		previous?.transitionToNext && previous.transitionToNext.type !== 'none'
			? transitionTiming(
					boundary,
					previous.transitionToNext.durationSeconds,
					previous.transitionToNext.align,
					draft.output.fps
				).incomingPre
			: 0;
	for (let i = 0; i < pieces.length; i++) {
		const part = pieces[i],
			prior = origins.get(part.id);
		if (!prior || part.kind !== 'video') continue;
		const oldIndex = existing.indexOf(prior);
		part.inSeconds =
			prior.inSeconds +
			(part.startSeconds - prior.startSeconds) +
			pre(existing[oldIndex - 1], prior.startSeconds) -
			pre(pieces[i - 1], part.startSeconds);
		if (part.loop && part.sourceDurationSeconds) part.inSeconds %= part.sourceDurationSeconds;
	}
	return djMixDraftSchema.parse({ ...draft, visual: { ...draft.visual, regions: pieces } });
}
export function createDjMixStoryPlacementService(options: {
	store: ControlPlaneStore;
	tenantRef: string;
	sourceRoots: readonly string[];
	imports: Pick<ReturnType<typeof createDjMixImportService>, 'verifyAsset' | 'getProvenance'>;
	listJobs(input: { projectId: string }): Promise<ComfyJob[]>;
}) {
	const drafts = createDjMixDraftService(options.store, options.tenantRef, options.sourceRoots);
	return {
		async place(value: unknown) {
			const parsed = djMixStoryPlaceRequestSchema.safeParse(value);
			if (!parsed.success)
				throw new DjMixDraftError(
					'story_placement_request_invalid',
					'Choose a saved project revision and a completed story job.'
				);
			const input = parsed.data,
				saved = drafts.get(input.projectId);
			if (saved.record.revision !== input.expectedRevision)
				throw new DjMixDraftError(
					'expected_project_revision_mismatch',
					'The timeline changed. Reload it before placing this candidate.',
					409
				);
			const job = (await options.listJobs({ projectId: input.projectId })).find(
				(j) => j.id === input.jobId && j.projectId === input.projectId
			);
			if (!job || job.status !== 'ready_for_review' || !job.asset)
				throw new DjMixDraftError(
					'story_candidate_not_ready',
					'This project has no completed candidate for that job.',
					409
				);
			const asset = await options.imports.verifyAsset(job.asset.id);
			if (asset.kind !== 'video' || !asset.sourceDurationSeconds)
				throw new DjMixDraftError(
					'story_candidate_not_video',
					'Story placement requires a verified video candidate.'
				);
			let binding: z.infer<typeof placementBindingSchema> | undefined;
			let jobRef: NonNullable<typeof asset.provenanceRefs>[number] | undefined;
			for (const ref of asset.provenanceRefs ?? []) {
				if (ref.kind !== 'generation') continue;
				const evidence = await options.imports.getProvenance(ref.id),
					record = evidence.record;
				if (record.kind !== 'generation' || record.generation.jobId !== job.id) continue;
				if (
					evidence.ref.sha256 !== ref.sha256 ||
					record.output.sha256 !== asset.sha256 ||
					record.output.assetId !== asset.id ||
					record.generation.projectId !== input.projectId ||
					record.generation.compiledDigest !== job.compiledDigest
				)
					throw new DjMixDraftError(
						'story_candidate_provenance_mismatch',
						'The candidate provenance does not match this job and asset.',
						409
					);
				const context = record.generation.context.input as
					{ context?: { storyBinding?: unknown } } | undefined;
				const frozen = placementBindingSchema.safeParse(context?.context?.storyBinding);
				if (frozen.success) {
					binding = frozen.data;
					jobRef = ref;
					break;
				}
			}
			if (!binding || !jobRef)
				throw new DjMixDraftError(
					'story_candidate_binding_missing',
					'This candidate has no verified audio-bound story provenance. Generate it from the saved Story panel.',
					409
				);
			const compiled = compileSavedDjMixStory(saved),
				beat = compiled.plan.beats.find((b) => b.id === binding!.beatId);
			if (
				binding.planContentSha256 !== compiled.planContentSha256 ||
				binding.sourceSha256 !== compiled.plan.sourceSha256 ||
				!beat?.ready ||
				beat.trackId !== binding.trackId ||
				job.trackId !== binding.trackId ||
				binding.outputFps !== compiled.plan.outputFps
			)
				throw new DjMixDraftError(
					'story_candidate_stale',
					'The source context, script or musical timing changed. Review and regenerate this candidate.',
					409
				);
			if (
				binding.audioEndSeconds <= binding.audioStartSeconds ||
				binding.audioStartSeconds < beat.startSeconds - 1e-6 ||
				binding.audioEndSeconds > beat.endSeconds + 1e-6 ||
				Math.abs(
					binding.trimDurationSeconds - (binding.audioEndSeconds - binding.audioStartSeconds)
				) > 1e-6 ||
				Math.round(binding.audioStartSeconds * binding.outputFps) !== binding.startFrame ||
				Math.round(binding.audioEndSeconds * binding.outputFps) !== binding.endFrame ||
				binding.endFrame <= binding.startFrame
			)
				throw new DjMixDraftError(
					'story_candidate_range_invalid',
					'Candidate timing is inconsistent with the reviewed story.',
					409
				);
			if (asset.sourceDurationSeconds + 1e-6 < binding.trimDurationSeconds)
				throw new DjMixDraftError(
					'story_candidate_too_short',
					'The candidate is shorter than its bound audio interval. It cannot be stretched or looped automatically.',
					409
				);
			const region: DjMixVisualRegion = {
				id: 'story-' + createHash('sha256').update(job.id).digest('hex').slice(0, 40),
				trackId: binding.trackId,
				storyBeatId: binding.beatId,
				startSeconds: binding.audioStartSeconds,
				endSeconds: binding.audioEndSeconds,
				kind: 'video',
				filePath: asset.filePath,
				sha256: asset.sha256,
				byteLength: asset.byteLength,
				sourceDurationSeconds: asset.sourceDurationSeconds,
				inSeconds: 0,
				fit: 'cover',
				loop: false,
				card: 'none',
				provenanceRefs: [jobRef]
			};
			const already = saved.draft.visual?.regions?.find((r) => r.id === region.id);
			if (already && canonical(already) === canonical(region)) return saved;
			if (already)
				throw new DjMixDraftError(
					'story_candidate_already_edited',
					'This candidate was already placed and edited. Choose another candidate or remove that placement first.',
					409
				);
			return drafts.save({
				projectId: input.projectId,
				expectedRevision: input.expectedRevision,
				draft: placeStoryRegion(saved.draft, region)
			});
		}
	};
}
