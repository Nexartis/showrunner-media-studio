// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	ASSEMBLY_REFUSAL_CODES,
	DjSetsAssemblyError,
	DJ_SETS_ASSEMBLY_PLAN_SCHEMA,
	defaultMaxFillClipFrames,
	planAssembly,
	type AssemblyInput,
	type AssemblyPlan,
	type AssemblyRefusalCode
} from '../../src/lib/dj-mix/assembly.ts';

function expectRefusal(input: AssemblyInput, code: AssemblyRefusalCode): DjSetsAssemblyError {
	try {
		planAssembly(input);
	} catch (error) {
		expect(error).toBeInstanceOf(DjSetsAssemblyError);
		const refusal = error as DjSetsAssemblyError;
		expect(refusal.code).toBe(code);
		expect(ASSEMBLY_REFUSAL_CODES).toContain(refusal.code);
		expect(refusal.detail).toBeTypeOf('object');
		return refusal;
	}
	throw new Error(`planAssembly accepted input that should refuse with ${code}`);
}

function expectFrameExact(plan: AssemblyPlan, targetFrames: number) {
	let cursor = 0;
	for (const segment of plan.segments) {
		expect(Number.isInteger(segment.startFrame)).toBe(true);
		expect(Number.isInteger(segment.frameCount)).toBe(true);
		expect(segment.frameCount).toBeGreaterThan(0);
		expect(segment.startFrame).toBe(cursor);
		cursor += segment.frameCount;
	}
	expect(cursor).toBe(targetFrames);
	expect(plan.targetFrames).toBe(targetFrames);
	expect(plan.placedFrames + plan.fillFrames).toBe(targetFrames);
	const placed = plan.segments
		.filter((segment) => segment.kind === 'placed')
		.reduce((sum, segment) => sum + segment.frameCount, 0);
	const filled = plan.segments
		.filter((segment) => segment.kind === 'fill')
		.reduce((sum, segment) => sum + segment.frameCount, 0);
	expect(placed).toBe(plan.placedFrames);
	expect(filled).toBe(plan.fillFrames);
}

function collectNumbers(value: unknown, path = 'plan'): Array<{ path: string; value: number }> {
	if (typeof value === 'number') return [{ path, value }];
	if (Array.isArray(value))
		return value.flatMap((entry, index) => collectNumbers(entry, `${path}[${index}]`));
	if (value && typeof value === 'object')
		return Object.entries(value).flatMap(([key, entry]) => collectNumbers(entry, `${path}.${key}`));
	return [];
}

const COMPILATION: AssemblyInput = {
	targetSeconds: 1_800,
	fps: 30,
	clips: [
		{ id: 'a', durationSeconds: 100, sha256: 'a'.repeat(64) },
		{ id: 'b', durationSeconds: 100 },
		{ id: 'c', durationSeconds: 100 }
	],
	fillStrategy: 'generate'
};

describe('planAssembly target exactness', () => {
	it('fills a short ordered collection to the exact target frame', () => {
		const plan = planAssembly(COMPILATION);
		expect(plan.schema).toBe(DJ_SETS_ASSEMBLY_PLAN_SCHEMA);
		expect(plan.targetFrames).toBe(54_000);
		expect(plan.placedFrames).toBe(9_000);
		expect(plan.fillFrames).toBe(45_000);
		expect(plan.fillJobs).toBe(155);
		expect(plan.trimmedFrames).toBe(0);
		expectFrameExact(plan, 54_000);
		const placed = plan.segments.filter((segment) => segment.kind === 'placed');
		expect(placed.map((segment) => segment.clipId)).toEqual(['a', 'b', 'c']);
		expect(placed.map((segment) => segment.startFrame)).toEqual([0, 3_000, 6_000]);
		expect(plan.segments[0]).toMatchObject({ sha256: 'a'.repeat(64) });
		expect(plan.segments[1]).toMatchObject({ sha256: null });
	});

	it('can fill a collection with no clips at all', () => {
		const plan = planAssembly({ targetSeconds: 10, fps: 30, clips: [], fillStrategy: 'generate' });
		expect(plan.placedFrames).toBe(0);
		expect(plan.fillFrames).toBe(300);
		expect(plan.fillJobs).toBe(2);
		expectFrameExact(plan, 300);
	});

	it('reports the Comfy 233-frame @24fps limit converted to the target fps', () => {
		expect(defaultMaxFillClipFrames(24)).toBe(233);
		expect(defaultMaxFillClipFrames(30)).toBe(291);
		expect(defaultMaxFillClipFrames(60)).toBe(582);
		expect(planAssembly(COMPILATION).maxFillClipFrames).toBe(291);
	});

	it('emits only integer frames and never a floating second field', () => {
		const plan = planAssembly(COMPILATION);
		for (const entry of collectNumbers(plan))
			expect(Number.isInteger(entry.value), `${entry.path} = ${entry.value}`).toBe(true);
		expect(JSON.stringify(plan)).not.toContain('targetSeconds');
		expect(JSON.stringify(plan)).not.toContain('durationSeconds');
	});
});

describe('planAssembly overrun policy', () => {
	it('trims the last clip when trim is the declared strategy', () => {
		const plan = planAssembly({
			targetSeconds: 100,
			fps: 30,
			clips: [
				{ id: 'a', durationSeconds: 60 },
				{ id: 'b', durationSeconds: 50 }
			],
			fillStrategy: 'trim'
		});
		expect(plan.targetFrames).toBe(3_000);
		expect(plan.trimmedFrames).toBe(300);
		expect(plan.placedFrames).toBe(3_000);
		expect(plan.fillFrames).toBe(0);
		expect(plan.omittedClipIds).toEqual([]);
		expect(plan.segments.at(-1)).toMatchObject({ kind: 'placed', clipId: 'b', frameCount: 1_200 });
		expectFrameExact(plan, 3_000);
	});

	it('omits a final clip trimmed to zero at an exact boundary', () => {
		const plan = planAssembly({
			targetSeconds: 100,
			fps: 30,
			clips: [
				{ id: 'a', durationSeconds: 100 },
				{ id: 'b', durationSeconds: 50 }
			],
			fillStrategy: 'trim'
		});
		expect(plan.trimmedFrames).toBe(1_500);
		expect(plan.omittedClipIds).toEqual(['b']);
		expect(plan.segments).toHaveLength(1);
		expectFrameExact(plan, 3_000);
	});

	it('refuses an overrun when trim is not allowed', () => {
		const error = expectRefusal(
			{
				targetSeconds: 100,
				fps: 30,
				clips: [
					{ id: 'a', durationSeconds: 60 },
					{ id: 'b', durationSeconds: 50 }
				]
			},
			'dj_sets_target_overrun'
		);
		expect(error.detail.overrunFrames).toBe(300);
	});

	it('refuses an overrun larger than the last clip even under trim', () => {
		expectRefusal(
			{
				targetSeconds: 100,
				fps: 30,
				clips: [
					{ id: 'a', durationSeconds: 100 },
					{ id: 'b', durationSeconds: 100 },
					{ id: 'c', durationSeconds: 10 }
				],
				fillStrategy: 'trim'
			},
			'dj_sets_target_overrun'
		);
	});
});

describe('planAssembly gap policy', () => {
	it('refuses a gap under the fail strategy', () => {
		const error = expectRefusal(
			{ targetSeconds: 100, fps: 30, clips: [{ id: 'a', durationSeconds: 10 }] },
			'dj_sets_target_gap_unfilled'
		);
		expect(error.detail.gapFrames).toBe(2_700);
		expect(error.detail.fillStrategy).toBe('fail');
	});

	it('refuses a gap under the trim strategy', () => {
		expectRefusal(
			{
				targetSeconds: 100,
				fps: 30,
				clips: [{ id: 'a', durationSeconds: 10 }],
				fillStrategy: 'trim'
			},
			'dj_sets_target_gap_unfilled'
		);
	});

	it('splits a gap into balanced fill segments each within the limit', () => {
		const plan = planAssembly(COMPILATION);
		const fills = plan.segments.filter((segment) => segment.kind === 'fill');
		const sizes = fills.map((segment) => segment.frameCount);
		expect(sizes).toHaveLength(155);
		expect(Math.max(...sizes)).toBeLessThanOrEqual(291);
		expect(Math.min(...sizes)).toBeGreaterThanOrEqual(290);
		expect(Math.max(...sizes) - Math.min(...sizes)).toBeLessThanOrEqual(1);
		expect(fills.every((segment) => segment.strategy === 'generate')).toBe(true);
		expect(
			fills.map((segment) => (segment.kind === 'fill' ? segment.jobIndex : null))
		).toEqual(Array.from({ length: 155 }, (_, index) => index));
	});

	it('honours an explicit maxFillClipFrames across consecutive windows', () => {
		const plan = planAssembly({
			targetSeconds: 100,
			fps: 30,
			clips: [{ id: 'a', durationSeconds: 10 }],
			fillStrategy: 'generate',
			maxFillClipFrames: 100
		});
		const fills = plan.segments.filter((segment) => segment.kind === 'fill');
		expect(fills).toHaveLength(27);
		expect(fills.every((segment) => segment.frameCount === 100)).toBe(true);
		expect(plan.fillJobs).toBe(27);
		expect(plan.maxFillClipFrames).toBe(100);
		expectFrameExact(plan, 3_000);
	});

	it('refuses a fill split that cannot satisfy minFillSeconds', () => {
		const error = expectRefusal(
			{
				targetSeconds: 200,
				fps: 30,
				clips: [{ id: 'a', durationSeconds: 100 }],
				fillStrategy: 'generate',
				minFillSeconds: 200
			},
			'dj_sets_fill_unplannable'
		);
		expect(error.detail.gapFrames).toBe(3_000);
		expect(error.detail.minFillFrames).toBe(6_000);
	});

	it('refuses a gap smaller than minFillSeconds', () => {
		expectRefusal(
			{
				targetSeconds: 100,
				fps: 30,
				clips: [{ id: 'a', durationSeconds: 99.9 }],
				fillStrategy: 'generate',
				minFillSeconds: 1
			},
			'dj_sets_fill_unplannable'
		);
	});

	it('fills with looped placed material and reports no generation jobs', () => {
		const plan = planAssembly({
			targetSeconds: 100,
			fps: 30,
			clips: [{ id: 'a', durationSeconds: 50 }],
			fillStrategy: 'loop'
		});
		const fills = plan.segments.filter((segment) => segment.kind === 'fill');
		expect(fills.length).toBeGreaterThan(0);
		expect(plan.fillJobs).toBe(0);
		for (const fill of fills) {
			expect(fill.kind).toBe('fill');
			if (fill.kind !== 'fill') continue;
			expect(fill.strategy).toBe('loop');
			expect(fill.jobIndex).toBeNull();
			expect(fill.sourceClipId).toBe('a');
		}
		expectFrameExact(plan, 3_000);
	});

	it('refuses a loop fill when there is nothing to loop', () => {
		expectRefusal(
			{ targetSeconds: 10, fps: 30, clips: [], fillStrategy: 'loop' },
			'dj_sets_fill_unplannable'
		);
	});
});

describe('planAssembly determinism and validation', () => {
	it('is deterministic across repeated calls', () => {
		const first = planAssembly(COMPILATION);
		const second = planAssembly({ ...COMPILATION, clips: COMPILATION.clips!.map((clip) => ({ ...clip })) });
		expect(second).toEqual(first);
		expect(JSON.stringify(second)).toBe(JSON.stringify(first));
	});

	it('refuses malformed input with explicit classes', () => {
		expectRefusal(
			{ targetSeconds: 100, fps: 29.97, clips: [] },
			'dj_sets_invalid_input'
		);
		expectRefusal(
			{
				targetSeconds: 100,
				fps: 30,
				clips: [
					{ id: 'a', durationSeconds: 10 },
					{ id: 'a', durationSeconds: 10 }
				]
			},
			'dj_sets_invalid_input'
		);
		expectRefusal(
			{ targetSeconds: 100, fps: 30, clips: [{ id: 'a', durationSeconds: 0.01 }] },
			'dj_sets_invalid_input'
		);
		expectRefusal({ targetSeconds: 0, fps: 30, clips: [] }, 'dj_sets_invalid_input');
		expectRefusal(
			{ targetSeconds: 100, fps: 30, clips: [], fillStrategy: 'generate', maxFillClipFrames: 2.5 },
			'dj_sets_invalid_input'
		);
		expectRefusal(
			{ targetSeconds: 100, fps: 30, clips: [], fillStrategy: 'shuffle' as never },
			'dj_sets_invalid_input'
		);
	});
});

describe('planCompilationSet', () => {
	it('splits a source longer than the target across comps instead of trimming', async () => {
		const { planCompilationSet, DJ_SETS_COMPILATION_SET_SCHEMA } = await import(
			'../../src/lib/dj-mix/assembly.ts'
		);
		const set = planCompilationSet({
			targetSeconds: 1800,
			fps: 30,
			fillStrategy: 'generate',
			minFillSeconds: 0,
			clips: [
				{ id: 'long', durationSeconds: 3000, sha256: 'a'.repeat(64) },
				{ id: 'short', durationSeconds: 600 }
			]
		});
		expect(set.schema).toBe(DJ_SETS_COMPILATION_SET_SCHEMA);
		expect(set.sourceFrames).toBe((3000 + 600) * 30);
		expect(set.comps.length).toBeGreaterThanOrEqual(2);
		for (const comp of set.comps) {
			expect(comp.plan.trimmedFrames).toBe(0);
			expect(comp.plan.segments.reduce((sum, segment) => sum + segment.frameCount, 0)).toBe(
				set.targetFrames
			);
		}
		const splits = set.comps.flatMap((comp) =>
			comp.plan.segments.filter(
				(segment) => segment.kind === 'placed' && segment.clipId === 'long'
			)
		);
		expect(splits.length).toBeGreaterThan(1);
		expect(splits[0]).toMatchObject({ sourceStartFrame: 0, frameCount: set.targetFrames });
		expect(set.splitClips).toEqual([
			{ clipId: 'long', pieces: 2, sourceFrames: 3000 * 30 }
		]);
		// 90,000 + 18,000 frames is exactly two targets, so there is no tail.
		expect(set.comps).toHaveLength(2);
		expect(set.comps.at(-1)?.plan.segments.some((segment) => segment.kind === 'fill')).toBe(false);
	});

	it('packs short clips into exactly-sized comps and uses generate fill for the tail', async () => {
		const { planCompilationSet } = await import('../../src/lib/dj-mix/assembly.ts');
		const set = planCompilationSet({
			targetSeconds: 60,
			fps: 30,
			fillStrategy: 'generate',
			minFillSeconds: 0,
			clips: [
				{ id: 'a', durationSeconds: 30 },
				{ id: 'b', durationSeconds: 40 },
				{ id: 'c', durationSeconds: 20 }
			]
		});
		expect(set.comps).toHaveLength(2);
		const [first, second] = set.comps;
		expect(first.plan.segments.filter((segment) => segment.kind === 'fill')).toHaveLength(0);
		const fills = second.plan.segments.filter((segment) => segment.kind === 'fill');
		// A 30 s tail exceeds one 9.7 s Comfy job, so it becomes several jobs.
		expect(fills.length).toBeGreaterThan(1);
		expect(fills[0]).toMatchObject({ strategy: 'generate', jobIndex: 0 });
		expect(fills.map((segment) => segment.kind === 'fill' && segment.jobIndex)).toEqual(
			fills.map((_, index) => index)
		);
		expect(set.splitClips).toEqual([{ clipId: 'b', pieces: 2, sourceFrames: 40 * 30 }]);
	});

	it('keeps trim an explicit single-comp path', async () => {
		const { planCompilationSet } = await import('../../src/lib/dj-mix/assembly.ts');
		const set = planCompilationSet({
			targetSeconds: 60,
			fps: 30,
			fillStrategy: 'trim',
			clips: [{ id: 'long', durationSeconds: 90 }]
		});
		expect(set.comps).toHaveLength(1);
		expect(set.comps[0].plan.trimmedFrames).toBe(30 * 30);
		expect(set.splitClips).toEqual([]);
	});

	it('refuses a tail smaller than the configured minimum fill', async () => {
		const { planCompilationSet } = await import('../../src/lib/dj-mix/assembly.ts');
		expect(() =>
			planCompilationSet({
				targetSeconds: 60,
				fps: 30,
				fillStrategy: 'generate',
				minFillSeconds: 5,
				clips: [
					{ id: 'a', durationSeconds: 30 },
					{ id: 'b', durationSeconds: 29 }
				]
			})
		).toThrow(DjSetsAssemblyError);
	});
});
