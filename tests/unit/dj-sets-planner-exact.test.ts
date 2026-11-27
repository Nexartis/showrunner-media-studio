// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	CompilationFitError,
	planCompilationFit,
	type CompilationFitPlan
} from '../../src/lib/dj-mix/compilation-fit.ts';

const TARGET_MINUTES = [30, 60, 90] as const;

function refusalCode(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof CompilationFitError) return error.code;
		throw error;
	}
	throw new Error('expected the planner to refuse');
}

function assertExactPlan(plan: CompilationFitPlan, targetSeconds: number, fps: number): void {
	const targetFrames = Math.round(targetSeconds * fps);
	expect(plan.fps).toBe(fps);
	expect(plan.targetFrames).toBe(targetFrames);
	expect(plan.totalFrames).toBe(targetFrames);
	expect(plan.segments.reduce((sum, segment) => sum + segment.frameCount, 0)).toBe(targetFrames);

	let cursor = 0;
	for (const segment of plan.segments) {
		expect(segment.frameCount).toBeGreaterThan(0);
		expect(segment.startFrame).toBe(cursor);
		cursor += segment.frameCount;
	}
	expect(cursor).toBe(targetFrames);
}

describe('DJ Sets planner — exact 30/60/90 minute targets', () => {
	it('hits 30, 60 and 90 minutes frame-exactly at 30 fps', () => {
		for (const minutes of TARGET_MINUTES) {
			const plan = planCompilationFit({
				targetSeconds: minutes * 60,
				fps: 30,
				clips: [
					{ id: 'a', durationSeconds: 120 },
					{ id: 'b', durationSeconds: 90 },
					{ id: 'c', durationSeconds: 60 }
				],
				bumpers: [
					{ id: 'bumper-300', durationSeconds: 300 },
					{ id: 'bumper-120', durationSeconds: 120 }
				]
			});
			assertExactPlan(plan, minutes * 60, 30);
			expect(plan.pauseFrames).toBe(3);
			expect(plan.fadeFrames).toBe(15);
		}
	});

	it('keeps the exact target at 24 fps and 60 fps', () => {
		for (const fps of [24, 60]) {
			for (const minutes of TARGET_MINUTES) {
				const plan = planCompilationFit({
					targetSeconds: minutes * 60,
					fps,
					clips: [{ id: 'only', durationSeconds: 45 }]
				});
				assertExactPlan(plan, minutes * 60, fps);
				expect(plan.pauseFrames).toBe(Math.round(0.1 * fps));
				expect(plan.fadeFrames).toBe(Math.round(0.5 * fps));
			}
		}
	});

	it('places a pause after every clip that is followed by another segment', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [
				{ id: 'a', durationSeconds: 100 },
				{ id: 'b', durationSeconds: 100 },
				{ id: 'c', durationSeconds: 100 },
				{ id: 'd', durationSeconds: 100 }
			]
		});
		const clipIndexes = plan.segments
			.map((segment, index) => (segment.kind === 'clip' ? index : -1))
			.filter((index) => index >= 0);
		expect(clipIndexes).toHaveLength(4);
		for (const index of clipIndexes) {
			expect(plan.segments[index + 1]?.kind).toBe('pause');
			expect(plan.segments[index + 1]?.frameCount).toBe(3);
		}
	});

	it('uses real bumpers in caller order, then a single generated fill', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [{ id: 'a', durationSeconds: 600 }],
			bumpers: [
				{ id: 'short', durationSeconds: 120 },
				{ id: 'too-long', durationSeconds: 1500 },
				{ id: 'long', durationSeconds: 300 }
			]
		});
		assertExactPlan(plan, 1800, 30);
		const usedBumpers = plan.segments
			.filter((segment) => segment.kind === 'bumper')
			.map((segment) => segment.id);
		expect(usedBumpers).toEqual(['short', 'long']);

		const generatedIndex = plan.segments.findIndex((segment) => segment.kind === 'generated');
		expect(generatedIndex).toBe(plan.segments.length - 1);
		expect(
			plan.segments
				.slice(generatedIndex)
				.some((segment) => segment.kind === 'bumper' || segment.kind === 'clip')
		).toBe(false);
		expect(plan.generatedSeconds).toBeGreaterThan(0);
		expect(plan.generatedSeconds).toBeCloseTo(plan.segments[generatedIndex].frameCount / 30, 6);
		expect(plan.warnings.join(' ')).toContain('generated_bumper_used');
	});

	it('uses each original premiere bumper at its own duration in an exact broadcast slot', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [{ id: 'first', durationSeconds: 700 }, { id: 'second', durationSeconds: 1000 }],
			bumpers: [
				{ id: 'short-ident', durationSeconds: 15 },
				{ id: 'long-ident', durationSeconds: 22 },
				{ id: 'unused-ident', durationSeconds: 19 }
			],
			premiereClipIds: ['first', 'second'],
			worldPremiereBumperByClipId: { first: 'short-ident', second: 'long-ident' },
			worldPremiereBumperIds: ['short-ident', 'long-ident', 'unused-ident'],
			broadcast: {
				showId: 'comp-01',
				items: [
					{ id: 'first', kind: 'clip' },
					{ id: 'unused-ident', kind: 'bumper' },
					{ id: 'second', kind: 'clip' }
				]
			}
		});
		assertExactPlan(plan, 1800, 30);
		expect(plan.segments.filter(({ kind }) => kind !== 'pause' && kind !== 'generated')
			.map(({ id, frameCount }) => [id, frameCount])).toEqual([
			['short-ident', 450], ['first', 21000], ['long-ident', 660], ['second', 30000]
		]);
	});

	it('intersperses bumpers between clips, not only at the tail', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [
				{ id: 'a', durationSeconds: 300 },
				{ id: 'b', durationSeconds: 300 }
			],
			bumpers: [{ id: 'bumper-1', durationSeconds: 60 }]
		});
		assertExactPlan(plan, 1800, 30);
		const kinds = plan.segments.map((segment) => segment.kind);
		const bumperIndex = kinds.indexOf('bumper');
		expect(bumperIndex).toBeGreaterThan(kinds.indexOf('clip'));
		expect(plan.segments.slice(bumperIndex).some((segment) => segment.kind === 'clip')).toBe(true);
	});

	it('never trims a source that is longer than a 60 or 90 minute target', () => {
		expect(
			refusalCode(() =>
				planCompilationFit({
					targetSeconds: 3600,
					fps: 30,
					clips: [{ id: 'long-60', durationSeconds: 3601 }]
				})
			)
		).toBe('compilation_clip_exceeds_target');
		expect(
			refusalCode(() =>
				planCompilationFit({
					targetSeconds: 5400,
					fps: 30,
					clips: [{ id: 'long-90', durationSeconds: 5401 }]
				})
			)
		).toBe('compilation_clip_exceeds_target');
	});

	it('counts pause frames toward the over-target refusal (never trims)', () => {
		for (const minutes of TARGET_MINUTES) {
			const half = (minutes * 60) / 2 - 0.05;
			try {
				planCompilationFit({
					targetSeconds: minutes * 60,
					fps: 30,
					clips: [
						{ id: 'left', durationSeconds: half },
						{ id: 'right', durationSeconds: half }
					]
				});
				throw new Error(`expected ${minutes}m plan to refuse`);
			} catch (error) {
				expect(error).toBeInstanceOf(CompilationFitError);
				expect((error as CompilationFitError).code).toBe('compilation_over_target');
				expect((error as CompilationFitError).detail.overflowFrames).toBe(1);
			}
		}
	});

	it('absorbs a remainder smaller than a pause into the generated bumper', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [{ id: 'tail', durationSeconds: 1799.9 }]
		});
		assertExactPlan(plan, 1800, 30);
		const generated = plan.segments.at(-1);
		expect(generated?.kind).toBe('generated');
		expect(generated?.frameCount).toBe(3);
		expect(generated?.durationSeconds).toBeCloseTo(0.1, 6);
		expect(generated?.id).toContain('100ms');
		expect(plan.segments.at(-2)?.kind).toBe('clip');
	});

	it('adds a pause before a generated remainder that can hold one', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [{ id: 'tail', durationSeconds: 1799.5 }]
		});
		assertExactPlan(plan, 1800, 30);
		expect(plan.segments.at(-2)?.kind).toBe('pause');
		expect(plan.segments.at(-2)?.frameCount).toBe(3);
		expect(plan.segments.at(-1)?.kind).toBe('generated');
		expect(plan.segments.at(-1)?.frameCount).toBe(12);
	});

	it('reports pause/fade metadata while preserving source frame counts', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [
				{ id: 'a', durationSeconds: 100.25 },
				{ id: 'b', durationSeconds: 200.75 }
			],
			pauseSeconds: 0.2,
			fadeSeconds: 0.75
		});
		assertExactPlan(plan, 1800, 30);
		expect(plan.pauseFrames).toBe(6);
		expect(plan.fadeFrames).toBe(23);
		const placed = plan.segments.filter((segment) => segment.kind === 'clip');
		expect(placed.map((segment) => segment.frameCount)).toEqual([
			Math.round(100.25 * 30),
			Math.round(200.75 * 30)
		]);
	});

	it('rotates recent and classic interludes, protects premieres, and signs off on a 120-minute boundary', () => {
		const clips = Array.from({ length: 13 }, (_, index) => ({
			id: `video-${index + 1}`, durationSeconds: 400
		}));
		const bumpers = ['recent-a', 'recent-b', 'recent-c', 'classic', 'premiere']
			.map((id) => ({ id, durationSeconds: 20 }));
		const plan = planCompilationFit({
			targetSeconds: 7200,
			fps: 30,
			clips,
			bumpers,
			newestBumperPool: 3,
			premiereClipIds: ['video-1'],
			worldPremiereBumperId: 'premiere',
			broadcast: { showId: 'comp-01' }
		});
		assertExactPlan(plan, 7200, 30);
		const sequence = plan.segments.filter((segment) => segment.kind !== 'pause');
		expect(sequence[0]?.role).toBe('intro');
		expect(sequence[1]?.id).toBe('premiere');
		expect(sequence[2]?.id).toBe('video-1');
		expect(sequence.filter((segment) => segment.kind === 'bumper').slice(0, 5)
			.map(({ id }) => id)).toEqual(['premiere', 'recent-a', 'recent-b', 'recent-c', 'classic']);
		expect(sequence.at(-1)).toMatchObject({ role: 'end', durationSeconds: 15, startFrame: 215550 });
		expect(plan.warnings.join(' ')).not.toContain('broadcast_bumper_cadence');
	});

	it('preserves authored bumper placement and reserves the premiere ident once', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [{ id: 'a', durationSeconds: 800 }, { id: 'b', durationSeconds: 920 }],
			bumpers: [{ id: 'user', durationSeconds: 20 }, { id: 'premiere', durationSeconds: 12 }],
			premiereClipIds: ['a'],
			worldPremiereBumperId: 'premiere',
			broadcast: { showId: 'comp-01', items: [
				{ id: 'a', kind: 'clip' }, { id: 'user', kind: 'bumper' },
				{ id: 'premiere', kind: 'bumper' }, { id: 'b', kind: 'clip' }
			] }
		});
		assertExactPlan(plan, 1800, 30);
		expect(plan.segments.filter((segment) => ['clip', 'bumper'].includes(segment.kind))
			.map(({ id }) => id)).toEqual(['premiere', 'a', 'user', 'b']);
	});

	it('defaults to the operator pause (0.1 s) and fade (0.5 s)', () => {
		const plan = planCompilationFit({
			targetSeconds: 1800,
			fps: 30,
			clips: [{ id: 'a', durationSeconds: 60 }]
		});
		expect(plan.pauseFrames).toBe(3);
		expect(plan.fadeFrames).toBe(15);
	});
});
