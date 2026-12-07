// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	CompilationFitError,
	planCompilationFit
} from '../../src/lib/dj-mix/compilation-fit.ts';

const TARGET = 1800;
const FPS = 30;
const TARGET_FRAMES = TARGET * FPS;

describe('compilation fit planner', () => {
	it('fills to exactly 30:00 with a generated AIMVS bumper, preserving clip lengths', () => {
		const clips = [
			{ id: 'a', durationSeconds: 600 },
			{ id: 'b', durationSeconds: 500 },
			{ id: 'c', durationSeconds: 400 }
		];
		const plan = planCompilationFit({ targetSeconds: TARGET, fps: FPS, clips });
		expect(plan.totalFrames).toBe(TARGET_FRAMES);
		expect(plan.segments.reduce((sum, segment) => sum + segment.frameCount, 0)).toBe(TARGET_FRAMES);
		const placed = plan.segments.filter((segment) => segment.kind === 'clip');
		expect(placed.map((segment) => segment.frameCount)).toEqual([18000, 15000, 12000]);
		expect(plan.segments.some((segment) => segment.kind === 'generated')).toBe(true);
		expect(plan.generatedSeconds).toBeGreaterThan(0);
	});

	it('inserts a 0.1 s pause (3 frames) between clips', () => {
		const plan = planCompilationFit({
			targetSeconds: TARGET,
			fps: FPS,
			clips: [
				{ id: 'a', durationSeconds: 100 },
				{ id: 'b', durationSeconds: 100 }
			]
		});
		const pauses = plan.segments.filter((segment) => segment.kind === 'pause');
		expect(pauses.length).toBeGreaterThanOrEqual(1);
		expect(pauses[0].frameCount).toBe(3);
	});

	it('uses real bumpers before generating a remainder', () => {
		const plan = planCompilationFit({
			targetSeconds: TARGET,
			fps: FPS,
			clips: [{ id: 'a', durationSeconds: 600 }],
			bumpers: [
				{ id: 'bumper-1', durationSeconds: 300 },
				{ id: 'bumper-2', durationSeconds: 120 }
			]
		});
		expect(plan.totalFrames).toBe(TARGET_FRAMES);
		const bumpers = plan.segments.filter((segment) => segment.kind === 'bumper');
		expect(bumpers.length).toBeGreaterThanOrEqual(1);
		expect(bumpers[0].id).toBe('bumper-1');
	});

	it('refuses to overrun rather than cutting a clip', () => {
		expect(() =>
			planCompilationFit({
				targetSeconds: TARGET,
				fps: FPS,
				clips: [
					{ id: 'a', durationSeconds: 900 },
					{ id: 'b', durationSeconds: 900 }
				]
			})
		).toThrowError(CompilationFitError);
		try {
			planCompilationFit({
				targetSeconds: TARGET,
				fps: FPS,
				clips: [
					{ id: 'a', durationSeconds: 900 },
					{ id: 'b', durationSeconds: 900 }
				]
			});
		} catch (error) {
			expect((error as CompilationFitError).code).toBe('compilation_over_target');
		}
	});

	it('refuses a clip longer than the target (never trims)', () => {
		try {
			planCompilationFit({
				targetSeconds: TARGET,
				fps: FPS,
				clips: [{ id: 'long', durationSeconds: 3044 }]
			});
			throw new Error('expected refusal');
		} catch (error) {
			expect(error).toBeInstanceOf(CompilationFitError);
			expect((error as CompilationFitError).code).toBe('compilation_clip_exceeds_target');
		}
	});

	it('refuses an empty compilation', () => {
		try {
			planCompilationFit({ targetSeconds: TARGET, fps: FPS, clips: [] });
			throw new Error('expected refusal');
		} catch (error) {
			expect((error as CompilationFitError).code).toBe('compilation_empty');
		}
	});
});
