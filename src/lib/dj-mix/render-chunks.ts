// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

/**
 * Pure chunked/resumable render planning.
 *
 * No I/O, no clock, no randomness: the same inputs always produce the same
 * partition and the same next action, so a killed render can be resumed from a
 * persisted {@link RenderManifest} alone.
 */

export const RENDER_CHUNK_PLAN_INVALID = 'render_chunk_plan_invalid';
export const RENDER_CHUNK_MANIFEST_INVALID = 'render_chunk_manifest_invalid';
export const RENDER_CHUNK_SHA_CONFLICT = 'render_chunk_sha_conflict';

const SHA256_PATTERN = /^[a-f0-9]{64}$/u;

const sha256Schema = z.string().regex(SHA256_PATTERN);

const manifestChunkSchema = z
	.object({
		index: z.number().int().nonnegative(),
		startFrame: z.number().int().nonnegative(),
		endFrame: z.number().int().positive(),
		sha256: sha256Schema.optional()
	})
	.strict();

/**
 * A render manifest is the resume token: chunks describe the ordered partition
 * and `completed` names the chunk indexes already rendered (with their digest).
 */
export const renderManifestSchema = z
	.object({
		schemaVersion: z.literal(1),
		totalFrames: z.number().int().positive(),
		fps: z.number().finite().positive(),
		chunks: z.array(manifestChunkSchema).min(1),
		completed: z.array(z.number().int().nonnegative())
	})
	.strict()
	.superRefine((manifest, ctx) => {
		const known = new Set<number>();
		for (const chunk of manifest.chunks) {
			if (known.has(chunk.index)) {
				ctx.addIssue({ code: 'custom', message: 'duplicate_chunk_index' });
				return;
			}
			if (chunk.endFrame <= chunk.startFrame) {
				ctx.addIssue({ code: 'custom', message: 'empty_chunk' });
				return;
			}
			known.add(chunk.index);
		}
		if (manifest.completed.some((index) => !known.has(index))) {
			ctx.addIssue({ code: 'custom', message: 'completed_unknown_chunk' });
		}
	});

export type RenderManifestChunk = z.infer<typeof manifestChunkSchema>;
export type RenderManifest = z.infer<typeof renderManifestSchema>;

export interface PlanRenderChunksInput {
	readonly totalFrames: number;
	readonly fps: number;
	/** Frames advanced per chunk. With overlap this is the stride, not the span. */
	readonly chunkFrames: number;
	/** Declared xfade overlap, in frames, shared by adjacent chunks. */
	readonly overlapFrames?: number;
}

export interface RenderChunk {
	readonly index: number;
	readonly startFrame: number;
	readonly endFrame: number;
	readonly frameCount: number;
	readonly startSeconds: number;
	readonly durationSeconds: number;
}

export interface CreateRenderManifestInput {
	readonly plan: readonly RenderChunk[];
	readonly fps: number;
	readonly totalFrames: number;
}

export interface ConcatPlan {
	readonly strategy: 'copy' | 'reencode';
	readonly chunks: readonly RenderManifestChunk[];
	readonly note: string;
}

function fail(code: string): never {
	throw new Error(code);
}

function assertPlanInput(input: PlanRenderChunksInput): {
	totalFrames: number;
	fps: number;
	chunkFrames: number;
	overlapFrames: number;
} {
	const { totalFrames, fps, chunkFrames, overlapFrames = 0 } = input;
	if (!Number.isSafeInteger(totalFrames) || totalFrames < 1) fail(RENDER_CHUNK_PLAN_INVALID);
	if (!Number.isFinite(fps) || fps <= 0) fail(RENDER_CHUNK_PLAN_INVALID);
	if (!Number.isSafeInteger(chunkFrames) || chunkFrames < 1) fail(RENDER_CHUNK_PLAN_INVALID);
	if (
		!Number.isSafeInteger(overlapFrames) ||
		overlapFrames < 0 ||
		overlapFrames >= chunkFrames
	)
		fail(RENDER_CHUNK_PLAN_INVALID);
	return { totalFrames, fps, chunkFrames, overlapFrames };
}

/**
 * Build an exact, ordered partition of `[0, totalFrames)`.
 *
 * Without overlap, chunk N ends where chunk N+1 starts (`next.startFrame ===
 * prev.endFrame`). With `overlapFrames`, chunk N and N+1 share exactly that
 * many frames for an xfade; `chunkFrames` remains the stride so every
 * non-final chunk spans `chunkFrames + overlapFrames`. The final chunk always
 * ends at `totalFrames`, so the last chunk is exact.
 */
export function planRenderChunks(input: PlanRenderChunksInput): RenderChunk[] {
	const { totalFrames, fps, chunkFrames, overlapFrames } = assertPlanInput(input);
	const plan: RenderChunk[] = [];
	for (
		let index = 0, startFrame = 0;
		startFrame < totalFrames;
		index += 1, startFrame += chunkFrames
	) {
		const endFrame = Math.min(startFrame + chunkFrames + overlapFrames, totalFrames);
		const frameCount = endFrame - startFrame;
		plan.push({
			index,
			startFrame,
			endFrame,
			frameCount,
			startSeconds: startFrame / fps,
			durationSeconds: frameCount / fps
		});
	}
	return plan;
}

function assertManifest(manifest: RenderManifest): void {
	const parsed = renderManifestSchema.safeParse(manifest);
	if (!parsed.success) fail(RENDER_CHUNK_MANIFEST_INVALID);
}

/**
 * Assemble a manifest from a plan produced by {@link planRenderChunks}.
 * Refuses plans that are not a contiguous ordered partition ending exactly at
 * `totalFrames` (overlap is allowed but gaps are not).
 */
export function createRenderManifest(input: CreateRenderManifestInput): RenderManifest {
	const { plan, fps, totalFrames } = input;
	if (
		!Array.isArray(plan) ||
		plan.length < 1 ||
		!Number.isFinite(fps) ||
		fps <= 0 ||
		!Number.isSafeInteger(totalFrames) ||
		totalFrames < 1
	)
		fail(RENDER_CHUNK_MANIFEST_INVALID);
	let expectedStart = 0;
	for (let position = 0; position < plan.length; position += 1) {
		const chunk = plan[position];
		if (
			chunk.index !== position ||
			chunk.startFrame !== expectedStart ||
			chunk.endFrame <= chunk.startFrame ||
			chunk.frameCount !== chunk.endFrame - chunk.startFrame ||
			chunk.startSeconds !== chunk.startFrame / fps ||
			chunk.durationSeconds !== chunk.frameCount / fps
		)
			fail(RENDER_CHUNK_MANIFEST_INVALID);
		const next = plan[position + 1];
		if (next) {
			// No gaps (next may touch or overlap) and forward progress.
			if (next.startFrame > chunk.endFrame || next.startFrame <= chunk.startFrame)
				fail(RENDER_CHUNK_MANIFEST_INVALID);
			expectedStart = next.startFrame;
		}
	}
	const last = plan[plan.length - 1];
	if (last.endFrame !== totalFrames) fail(RENDER_CHUNK_MANIFEST_INVALID);
	return {
		schemaVersion: 1,
		totalFrames,
		fps,
		chunks: plan.map(({ index, startFrame, endFrame }) => ({ index, startFrame, endFrame })),
		completed: []
	};
}

function completedSet(manifest: RenderManifest): Set<number> {
	return new Set(manifest.completed);
}

/** The lowest-index chunk not yet completed, or null when the render is done. */
export function nextChunk(manifest: RenderManifest): RenderManifestChunk | null {
	assertManifest(manifest);
	const done = completedSet(manifest);
	for (const chunk of manifest.chunks) if (!done.has(chunk.index)) return chunk;
	return null;
}

/**
 * Record a completed chunk without mutating the input.
 *
 * Idempotent: re-marking the same index with the same sha256 returns the same
 * manifest content (a no-op). A different sha256 for an already-completed
 * chunk refuses `render_chunk_sha_conflict` — a chunk is rendered once.
 */
export function markChunkComplete(
	manifest: RenderManifest,
	index: number,
	sha256: string
): RenderManifest {
	assertManifest(manifest);
	if (!Number.isSafeInteger(index) || index < 0) fail(RENDER_CHUNK_MANIFEST_INVALID);
	if (!sha256Schema.safeParse(sha256).success) fail(RENDER_CHUNK_MANIFEST_INVALID);
	const position = manifest.chunks.findIndex((chunk) => chunk.index === index);
	if (position < 0) fail(RENDER_CHUNK_MANIFEST_INVALID);
	const existing = manifest.chunks[position];
	if (manifest.completed.includes(index)) {
		if (existing.sha256 === sha256) return manifest;
		if (existing.sha256 !== undefined) fail(RENDER_CHUNK_SHA_CONFLICT);
	}
	const chunks = manifest.chunks.map((chunk, at) =>
		at === position ? { ...chunk, sha256 } : chunk
	);
	const completed = [...manifest.completed, index].sort((a, b) => a - b);
	return { ...manifest, chunks, completed };
}

/** True when every planned chunk index is present in `completed`. */
export function isComplete(manifest: RenderManifest): boolean {
	assertManifest(manifest);
	if (manifest.completed.length !== manifest.chunks.length) return false;
	const done = completedSet(manifest);
	return manifest.chunks.every((chunk) => done.has(chunk.index));
}

/**
 * Ordered concat recipe handed to the encoder. The note is part of the
 * contract, not decoration: stream-copy concat is only valid when every chunk
 * was encoded with identical parameters.
 */
export function concatPlan(
	manifest: RenderManifest,
	options: { readonly strategy: 'copy' | 'reencode' }
): ConcatPlan {
	assertManifest(manifest);
	const { strategy } = options;
	if (strategy !== 'copy' && strategy !== 'reencode') fail(RENDER_CHUNK_MANIFEST_INVALID);
	const chunks = [...manifest.chunks].sort((a, b) => a.index - b.index);
	let overlapFrames = 0;
	for (let at = 1; at < chunks.length; at += 1)
		overlapFrames = Math.max(overlapFrames, chunks[at - 1].endFrame - chunks[at].startFrame);
	const overlapNote = overlapFrames
		? ` Adjacent chunks share ${overlapFrames} frames; encode that declared xfade once, never twice.`
		: '';
	const note =
		strategy === 'copy'
			? '`-c copy` concat requires identical codec, resolution, frame rate, pixel format, and time base across all chunks; reencode when any differ.' +
				overlapNote
			: 'Reencode concat normalizes chunk parameters; still apply any declared xfade overlap once.' +
				overlapNote;
	return { strategy, chunks, note };
}
