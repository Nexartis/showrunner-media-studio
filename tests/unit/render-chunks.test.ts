// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	concatPlan,
	createRenderManifest,
	isComplete,
	markChunkComplete,
	nextChunk,
	planRenderChunks,
	renderManifestSchema,
	RENDER_CHUNK_MANIFEST_INVALID,
	RENDER_CHUNK_PLAN_INVALID,
	RENDER_CHUNK_SHA_CONFLICT,
	type RenderManifest
} from '../../src/lib/dj-mix/render-chunks.ts';

const sha = (seed: string) => seed.repeat(64).slice(0, 64);

describe('planRenderChunks', () => {
	it('partitions 30:00 at 30fps (54,000 frames) exactly into 9 chunks', () => {
		const plan = planRenderChunks({ totalFrames: 54_000, fps: 30, chunkFrames: 6_000 });
		expect(plan).toHaveLength(9);
		expect(plan.map((chunk) => chunk.index)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
		expect(plan[0]).toMatchObject({
			startFrame: 0,
			endFrame: 6_000,
			frameCount: 6_000,
			startSeconds: 0,
			durationSeconds: 200
		});
		expect(plan[8]).toMatchObject({
			startFrame: 48_000,
			endFrame: 54_000,
			frameCount: 6_000,
			startSeconds: 1_600,
			durationSeconds: 200
		});
		expect(plan.reduce((sum, chunk) => sum + chunk.frameCount, 0)).toBe(54_000);
	});

	it('partitions 30:00 into 6 five-minute chunks with no gaps or overlaps', () => {
		const plan = planRenderChunks({ totalFrames: 54_000, fps: 30, chunkFrames: 9_000 });
		expect(plan).toHaveLength(6);
		expect(plan.every((chunk) => chunk.frameCount === 9_000)).toBe(true);
		for (let index = 1; index < plan.length; index += 1)
			expect(plan[index].startFrame).toBe(plan[index - 1].endFrame);
		expect(plan[plan.length - 1].endFrame).toBe(54_000);
	});

	it('keeps the last chunk exact for a non-divisible total', () => {
		const plan = planRenderChunks({ totalFrames: 1_000, fps: 25, chunkFrames: 300 });
		expect(plan.map((chunk) => chunk.frameCount)).toEqual([300, 300, 300, 100]);
		expect(plan.map((chunk) => [chunk.startFrame, chunk.endFrame])).toEqual([
			[0, 300],
			[300, 600],
			[600, 900],
			[900, 1_000]
		]);
		expect(plan[3].durationSeconds).toBe(4);
		expect(plan[3].endFrame).toBe(1_000);
	});

	it('declares xfade overlap while still covering every frame', () => {
		const plan = planRenderChunks({
			totalFrames: 1_000,
			fps: 30,
			chunkFrames: 300,
			overlapFrames: 30
		});
		expect(plan.map((chunk) => [chunk.startFrame, chunk.endFrame])).toEqual([
			[0, 330],
			[300, 630],
			[600, 930],
			[900, 1_000]
		]);
		expect(plan.map((chunk) => chunk.frameCount)).toEqual([330, 330, 330, 100]);
		for (let index = 1; index < plan.length; index += 1) {
			const overlap = plan[index - 1].endFrame - plan[index].startFrame;
			expect(overlap).toBe(30);
		}
		expect(plan[0].startFrame).toBe(0);
		expect(plan[plan.length - 1].endFrame).toBe(1_000);
	});

	it('refuses invalid plan inputs with render_chunk_plan_invalid', () => {
		const invalid = [
			{ totalFrames: 0, fps: 30, chunkFrames: 10 },
			{ totalFrames: 100, fps: 0, chunkFrames: 10 },
			{ totalFrames: 100, fps: 30, chunkFrames: 0 },
			{ totalFrames: 100.5, fps: 30, chunkFrames: 10 },
			{ totalFrames: 100, fps: 30, chunkFrames: 10, overlapFrames: -1 },
			{ totalFrames: 100, fps: 30, chunkFrames: 10, overlapFrames: 10 }
		];
		for (const input of invalid)
			expect(() => planRenderChunks(input)).toThrow(RENDER_CHUNK_PLAN_INVALID);
	});
});

describe('render manifest resume', () => {
	const manifest = () =>
		createRenderManifest({
			plan: planRenderChunks({ totalFrames: 54_000, fps: 30, chunkFrames: 9_000 }),
			fps: 30,
			totalFrames: 54_000
		});

	it('starts at chunk 0 and resumes at the first incomplete chunk', () => {
		const empty = manifest();
		expect(renderManifestSchema.safeParse(empty).success).toBe(true);
		expect(nextChunk(empty)?.index).toBe(0);
		expect(isComplete(empty)).toBe(false);
		const first = markChunkComplete(empty, 0, sha('a'));
		const second = markChunkComplete(first, 1, sha('b'));
		expect(nextChunk(second)?.index).toBe(2);
		expect(second.completed).toEqual([0, 1]);
		expect(isComplete(second)).toBe(false);
	});

	it('is complete only when every chunk index is recorded, then nextChunk is null', () => {
		let current = manifest();
		for (let index = 0; index < 6; index += 1)
			current = markChunkComplete(current, index, sha(String(index)));
		expect(current.completed).toEqual([0, 1, 2, 3, 4, 5]);
		expect(isComplete(current)).toBe(true);
		expect(nextChunk(current)).toBeNull();
	});

	it('is idempotent for the same index and sha, and does not mutate the input', () => {
		const empty = manifest();
		const completed = markChunkComplete(empty, 0, sha('a'));
		const again = markChunkComplete(completed, 0, sha('a'));
		expect(again).toEqual(completed);
		expect(empty.completed).toEqual([]);
		expect(completed.completed).toEqual([0]);
		expect(completed.chunks[0].sha256).toBe(sha('a'));
	});

	it('refuses a different sha for a completed chunk with render_chunk_sha_conflict', () => {
		const completed = markChunkComplete(manifest(), 0, sha('a'));
		expect(() => markChunkComplete(completed, 0, sha('b'))).toThrow(
			RENDER_CHUNK_SHA_CONFLICT
		);
	});

	it('refuses unknown indexes and malformed digests as manifest invalid', () => {
		const empty = manifest();
		expect(() => markChunkComplete(empty, 99, sha('a'))).toThrow(RENDER_CHUNK_MANIFEST_INVALID);
		expect(() => markChunkComplete(empty, 0, 'not-a-sha')).toThrow(RENDER_CHUNK_MANIFEST_INVALID);
	});

	it('refuses a malformed manifest and a plan that does not end exactly at totalFrames', () => {
		const empty = manifest();
		expect(() =>
			nextChunk({ ...empty, schemaVersion: 2 } as unknown as RenderManifest)
		).toThrow(RENDER_CHUNK_MANIFEST_INVALID);
		const shortPlan = planRenderChunks({ totalFrames: 54_000, fps: 30, chunkFrames: 9_000 }).slice(
			0,
			5
		);
		expect(() =>
			createRenderManifest({ plan: shortPlan, fps: 30, totalFrames: 54_000 })
		).toThrow(RENDER_CHUNK_MANIFEST_INVALID);
	});
});

describe('concatPlan', () => {
	const completedManifest = () => {
		const plan = planRenderChunks({ totalFrames: 1_000, fps: 30, chunkFrames: 300 });
		let current = createRenderManifest({ plan, fps: 30, totalFrames: 1_000 });
		for (const chunk of plan) current = markChunkComplete(current, chunk.index, sha('c'));
		return current;
	};

	it('returns chunks in index order with the stream-copy caveat', () => {
		const result = concatPlan(completedManifest(), { strategy: 'copy' });
		expect(result.strategy).toBe('copy');
		expect(result.chunks.map((chunk) => chunk.index)).toEqual([0, 1, 2, 3]);
		expect(result.note).toContain('-c copy');
		expect(result.note).toContain('identical');
	});

	it('documents reencode as the fallback when chunk parameters differ', () => {
		const result = concatPlan(completedManifest(), { strategy: 'reencode' });
		expect(result.strategy).toBe('reencode');
		expect(result.note).toContain('Reencode');
		expect(result.chunks).toHaveLength(4);
	});

	it('mentions declared xfade overlap once in the concat note', () => {
		const plan = planRenderChunks({
			totalFrames: 1_000,
			fps: 30,
			chunkFrames: 300,
			overlapFrames: 30
		});
		const result = concatPlan(
			createRenderManifest({ plan, fps: 30, totalFrames: 1_000 }),
			{ strategy: 'copy' }
		);
		expect(result.note).toContain('30 frames');
		expect(result.note).toContain('xfade');
	});

	it('refuses an unknown concat strategy', () => {
		expect(() =>
			concatPlan(completedManifest(), { strategy: 'stream' as 'copy' })
		).toThrow(RENDER_CHUNK_MANIFEST_INVALID);
	});
});
