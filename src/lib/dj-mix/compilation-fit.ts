// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Compilation "fit" planner.
 *
 * Rules (operator, 2026-11-26):
 *  - The compilation ends at EXACTLY the target (30:00).
 *  - A source video is NEVER cut short. If the selected clips cannot fit, the
 *    plan refuses and the editor moves clips to another compilation.
 *  - Gaps are filled with bumpers from the bumpers folder; any remainder no
 *    real bumper can fill becomes a generated AIMVS bumper of the exact length.
 *  - A 0.1 s pause sits between consecutive videos (explicit pause segments).
 *  - Every video fades in/out 0.5 s (a subtle dip-to-black cross dissolve).
 *
 * Pauses are explicit segments, so `sum(segment.frameCount) === targetFrames`
 * by construction and the renderer cannot drift.
 */
import { z } from 'zod';

export const COMPILATION_FIT_SCHEMA = 'aimvs-compilation-fit/v1' as const;

export const COMPILATION_FIT_REFUSALS = [
	'compilation_fit_invalid_input',
	'compilation_empty',
	'compilation_clip_exceeds_target',
	'compilation_over_target'
] as const;

export type CompilationFitRefusal = (typeof COMPILATION_FIT_REFUSALS)[number];

export class CompilationFitError extends Error {
	constructor(
		readonly code: CompilationFitRefusal,
		message: string,
		readonly detail: Record<string, unknown> = {}
	) {
		super(message);
		this.name = 'CompilationFitError';
	}
}

const finite = z.number().refine(Number.isFinite, 'must be finite');
const itemSchema = z.object({
	id: z.string().min(1).max(256),
	durationSeconds: finite.refine((value) => value > 0, 'must be positive')
});
const inputSchema = z.object({
	targetSeconds: finite.refine((value) => value > 0, 'must be positive'),
	fps: z.number().int().min(1).max(240),
	clips: z.array(itemSchema),
	bumpers: z.array(itemSchema).optional().default([]),
	pauseSeconds: finite.refine((value) => value >= 0, 'must be >= 0').optional().default(0.1),
	fadeSeconds: finite.refine((value) => value >= 0, 'must be >= 0').optional().default(0.5)
});

export type CompilationFitInput = z.input<typeof inputSchema>;

export type CompilationFitSegmentKind = 'clip' | 'bumper' | 'generated' | 'pause';

export interface CompilationFitSegment {
	readonly kind: CompilationFitSegmentKind;
	readonly id: string;
	readonly startFrame: number;
	readonly frameCount: number;
	readonly durationSeconds: number;
}

export interface CompilationFitPlan {
	readonly schema: typeof COMPILATION_FIT_SCHEMA;
	readonly fps: number;
	readonly targetFrames: number;
	readonly pauseFrames: number;
	readonly fadeFrames: number;
	readonly segments: readonly CompilationFitSegment[];
	readonly totalFrames: number;
	readonly generatedSeconds: number;
	readonly sourceSeconds: number;
	readonly warnings: readonly string[];
}

function refusal(
	code: CompilationFitRefusal,
	message: string,
	detail: Record<string, unknown> = {}
): never {
	throw new CompilationFitError(code, message, detail);
}

export function planCompilationFit(rawInput: CompilationFitInput): CompilationFitPlan {
	const parsed = inputSchema.safeParse(rawInput);
	if (!parsed.success) {
		refusal('compilation_fit_invalid_input', 'Compilation fit input is invalid', {
			issues: parsed.error.issues
		});
	}
	const input = parsed.data;
	const targetFrames = Math.round(input.targetSeconds * input.fps);
	const pauseFrames = Math.round(input.pauseSeconds * input.fps);
	const fadeFrames = Math.round(input.fadeSeconds * input.fps);
	if (targetFrames < 1) refusal('compilation_fit_invalid_input', 'Target is shorter than one frame');
	if (input.clips.length === 0) refusal('compilation_empty', 'No clips selected for this compilation');

	const clipFrames = input.clips.map((clip) => ({
		...clip,
		frames: Math.max(1, Math.round(clip.durationSeconds * input.fps))
	}));
	for (const clip of clipFrames) {
		if (clip.frames > targetFrames) {
			refusal(
				'compilation_clip_exceeds_target',
				`Clip ${clip.id} is longer than the target and cannot be cut (${clip.frames} > ${targetFrames} frames).`,
				{ clipId: clip.id, clipFrames: clip.frames, targetFrames }
			);
		}
	}

	const segments: CompilationFitSegment[] = [];
	const warnings: string[] = [];
	let total = 0;
	let sourceFrames = 0;
	const add = (kind: CompilationFitSegmentKind, id: string, frames: number) => {
		if (frames < 1) return;
		const frameCount = Math.round(frames);
		segments.push({
			kind,
			id,
			startFrame: total,
			frameCount,
			durationSeconds: frameCount / input.fps
		});
		total += frameCount;
		if (kind === 'clip' || kind === 'bumper') sourceFrames += frameCount;
	};
	const addPause = () => {
		if (pauseFrames > 0) add('pause', 'pause', pauseFrames);
	};

	for (let index = 0; index < clipFrames.length; index += 1) {
		add('clip', clipFrames[index].id, clipFrames[index].frames);
		if (index < clipFrames.length - 1) addPause();
	}

	if (total > targetFrames) {
		refusal(
			'compilation_over_target',
			`Selected clips plus pauses overrun the target by ${total - targetFrames} frames; move clips to another compilation.`,
			{ targetFrames, usedFrames: total, overflowFrames: total - targetFrames, clipCount: clipFrames.length }
		);
	}

	const bumpers = (input.bumpers ?? [])
		.map((bumper) => ({ ...bumper, frames: Math.max(1, Math.round(bumper.durationSeconds * input.fps)) }))
		.sort((left, right) => right.frames - left.frames);

	for (const bumper of bumpers) {
		const remaining = targetFrames - total;
		if (remaining <= 0) break;
		const needed = bumper.frames + pauseFrames;
		if (needed > remaining) continue;
		addPause();
		add('bumper', bumper.id, bumper.frames);
	}

	let remaining = targetFrames - total;
	let generatedSeconds = 0;
	if (remaining > 0) {
		if (remaining > pauseFrames + 1) addPause();
		remaining = targetFrames - total;
		if (remaining > 0) {
			generatedSeconds = remaining / input.fps;
			add('generated', `generated-aimvs-bumper-${Math.round(generatedSeconds * 1000)}ms`, remaining);
			warnings.push(
				`generated_bumper_used: ${generatedSeconds.toFixed(3)} s AIMVS bumper appended to reach the target`
			);
		}
	}

	if (total !== targetFrames) {
		refusal('compilation_fit_invalid_input', 'Fit plan did not reach the target exactly', {
			totalFrames: total,
			targetFrames
		});
	}

	return {
		schema: COMPILATION_FIT_SCHEMA,
		fps: input.fps,
		targetFrames,
		pauseFrames,
		fadeFrames,
		segments: Object.freeze(segments),
		totalFrames: total,
		generatedSeconds,
		sourceSeconds: sourceFrames / input.fps,
		warnings: Object.freeze(warnings)
	};
}
