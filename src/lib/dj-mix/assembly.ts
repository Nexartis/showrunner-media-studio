// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

export const DJ_SETS_ASSEMBLY_PLAN_SCHEMA = 'aimvs-dj-sets-assembly-plan/v1' as const;

export const ASSEMBLY_REFUSAL_CODES = [
	'dj_sets_invalid_input',
	'dj_sets_target_overrun',
	'dj_sets_target_gap_unfilled',
	'dj_sets_target_duration_mismatch',
	'dj_sets_fill_unplannable'
] as const;

export type AssemblyRefusalCode = (typeof ASSEMBLY_REFUSAL_CODES)[number];

export class DjSetsAssemblyError extends Error {
	readonly code: AssemblyRefusalCode;
	readonly detail: Readonly<Record<string, number | string | null>>;

	constructor(
		code: AssemblyRefusalCode,
		message: string,
		detail: Record<string, number | string | null> = {}
	) {
		super(message);
		this.name = 'DjSetsAssemblyError';
		this.code = code;
		this.detail = Object.freeze({ ...detail });
	}
}

const finiteNumber = z.number().refine(Number.isFinite, 'must be a finite number');
const sha256 = z.string().regex(/^[a-f0-9]{64}$/u);

const assemblyClipSchema = z.object({
	id: z.string().min(1).max(128),
	durationSeconds: finiteNumber.refine((value) => value > 0, 'must be positive'),
	sha256: sha256.optional()
});

const assemblyInputSchema = z.object({
	targetSeconds: finiteNumber.refine((value) => value > 0, 'must be positive'),
	fps: z.number().int().min(1).max(240),
	clips: z.array(assemblyClipSchema),
	fillStrategy: z.enum(['generate', 'loop', 'trim', 'fail']).optional().default('fail'),
	minFillSeconds: finiteNumber.refine((value) => value >= 0, 'must be >= 0').optional().default(0),
	maxFillClipFrames: z.number().int().min(1).max(1_000_000).optional()
});

export type AssemblyInput = z.input<typeof assemblyInputSchema>;
export type AssemblyFillStrategy = z.infer<typeof assemblyInputSchema>['fillStrategy'];

export interface PlacedSegment {
	readonly kind: 'placed';
	readonly clipId: string;
	readonly sha256: string | null;
	readonly startFrame: number;
	readonly frameCount: number;
}

export interface FillSegment {
	readonly kind: 'fill';
	readonly startFrame: number;
	readonly frameCount: number;
	readonly strategy: 'generate' | 'loop';
	/** Generation job ordinal for `generate` fills, `null` for `loop` fills. */
	readonly jobIndex: number | null;
	/** Looped source clip for `loop` fills, `null` for `generate` fills. */
	readonly sourceClipId: string | null;
}

export type AssemblySegment = PlacedSegment | FillSegment;

export interface AssemblyPlan {
	readonly schema: typeof DJ_SETS_ASSEMBLY_PLAN_SCHEMA;
	readonly fps: number;
	readonly targetFrames: number;
	readonly maxFillClipFrames: number;
	readonly minFillFrames: number;
	readonly placedFrames: number;
	readonly fillFrames: number;
	readonly trimmedFrames: number;
	readonly omittedClipIds: readonly string[];
	readonly fillJobs: number;
	readonly segments: readonly AssemblySegment[];
}

export const DEFAULT_COMFY_FILL_FRAMES = 233;
export const DEFAULT_COMFY_FILL_FPS = 24;

export function defaultMaxFillClipFrames(fps: number): number {
	return Math.max(
		1,
		Math.floor((DEFAULT_COMFY_FILL_FRAMES * fps) / DEFAULT_COMFY_FILL_FPS)
	);
}

function refusal(
	code: AssemblyRefusalCode,
	message: string,
	detail: Record<string, number | string | null> = {}
): never {
	throw new DjSetsAssemblyError(code, message, detail);
}

/**
 * Deterministic, frame-exact assembly planner. All arithmetic is integer frames;
 * nothing in the returned plan is a floating-point second. Pure: no I/O, no clock,
 * no randomness.
 */
export function planAssembly(input: AssemblyInput): AssemblyPlan {
	const parsed = assemblyInputSchema.safeParse(input);
	if (!parsed.success) {
		const issue = parsed.error.issues[0];
		refusal(
			'dj_sets_invalid_input',
			`Invalid assembly input: ${issue ? `${issue.path.join('.') || '(root)'} ${issue.message}` : 'unknown issue'}`,
			{ path: issue ? issue.path.join('.') : null }
		);
	}
	const { targetSeconds, fps, clips, fillStrategy, minFillSeconds } = parsed.data;
	const maxFillClipFrames = parsed.data.maxFillClipFrames ?? defaultMaxFillClipFrames(fps);
	const targetFrames = Math.round(targetSeconds * fps);
	if (!Number.isSafeInteger(targetFrames) || targetFrames < 1)
		refusal('dj_sets_invalid_input', 'Target resolves to no whole frames.', {
			targetSeconds,
			fps,
			targetFrames
		});
	const minFillFrames = Math.ceil(minFillSeconds * fps);

	const seen = new Set<string>();
	const clipFrames = clips.map((clip) => {
		if (seen.has(clip.id))
			refusal('dj_sets_invalid_input', `Duplicate clip id: ${clip.id}.`, { clipId: clip.id });
		seen.add(clip.id);
		const frames = Math.round(clip.durationSeconds * fps);
		if (frames < 1)
			refusal(
				'dj_sets_invalid_input',
				`Clip ${clip.id} resolves to no whole frames at ${fps} fps.`,
				{ clipId: clip.id, durationSeconds: clip.durationSeconds, fps, frames }
			);
		return { ...clip, frames };
	});

	const totalFrames = clipFrames.reduce((sum, clip) => sum + clip.frames, 0);
	let trimmedFrames = 0;
	if (totalFrames > targetFrames) {
		const overrunFrames = totalFrames - targetFrames;
		if (fillStrategy !== 'trim')
			refusal(
				'dj_sets_target_overrun',
				`Ordered clips overrun the target by ${overrunFrames} frames and trim is not allowed.`,
				{ targetFrames, clipFrames: totalFrames, overrunFrames, fillStrategy }
			);
		const last = clipFrames.at(-1);
		if (!last || overrunFrames > last.frames)
			refusal(
				'dj_sets_target_overrun',
				`Overrun of ${overrunFrames} frames exceeds the last clip and cannot be trimmed.`,
				{
					targetFrames,
					clipFrames: totalFrames,
					overrunFrames,
					lastClipId: last?.id ?? null,
					lastClipFrames: last?.frames ?? 0
				}
			);
		last.frames -= overrunFrames;
		trimmedFrames = overrunFrames;
	}

	const segments: AssemblySegment[] = [];
	const omittedClipIds: string[] = [];
	let lastPlacedClipId: string | null = null;
	let cursor = 0;
	for (const clip of clipFrames) {
		if (clip.frames < 1) {
			omittedClipIds.push(clip.id);
			continue;
		}
		segments.push({
			kind: 'placed',
			clipId: clip.id,
			sha256: clip.sha256 ?? null,
			startFrame: cursor,
			frameCount: clip.frames
		});
		lastPlacedClipId = clip.id;
		cursor += clip.frames;
	}
	const placedFrames = cursor;

	let fillJobs = 0;
	if (cursor < targetFrames) {
		if (fillStrategy === 'fail' || fillStrategy === 'trim')
			refusal(
				'dj_sets_target_gap_unfilled',
				`Ordered clips leave a ${targetFrames - cursor}-frame gap and ${fillStrategy} cannot fill it.`,
				{ targetFrames, placedFrames, gapFrames: targetFrames - cursor, fillStrategy }
			);
		const gapFrames = targetFrames - cursor;
		if (fillStrategy === 'loop' && !lastPlacedClipId)
			refusal(
				'dj_sets_fill_unplannable',
				'A loop fill needs at least one placed clip to repeat.',
				{ targetFrames, placedFrames, gapFrames, fillStrategy }
			);
		const pieces = Math.ceil(gapFrames / maxFillClipFrames);
		const base = Math.floor(gapFrames / pieces);
		const extra = gapFrames - base * pieces;
		if (base < minFillFrames)
			refusal(
				'dj_sets_fill_unplannable',
				`A ${gapFrames}-frame gap cannot be split into ${pieces} fill job(s) of at least ${minFillFrames} frames each.`,
				{
					gapFrames,
					pieces,
					minFillFrames,
					maxFillClipFrames,
					smallestPieceFrames: base
				}
			);
		for (let index = 0; index < pieces; index += 1) {
			const frameCount = base + (index < extra ? 1 : 0);
			if (fillStrategy === 'generate') {
				segments.push({
					kind: 'fill',
					startFrame: cursor,
					frameCount,
					strategy: 'generate',
					jobIndex: fillJobs,
					sourceClipId: null
				});
				fillJobs += 1;
			} else {
				segments.push({
					kind: 'fill',
					startFrame: cursor,
					frameCount,
					strategy: 'loop',
					jobIndex: null,
					sourceClipId: lastPlacedClipId
				});
			}
			cursor += frameCount;
		}
	}
	const fillFrames = cursor - placedFrames;

	if (cursor !== targetFrames || placedFrames + fillFrames !== targetFrames)
		refusal(
			'dj_sets_target_duration_mismatch',
			`Planned segments cover ${cursor} frames, expected ${targetFrames}.`,
			{ targetFrames, segmentFrames: cursor, placedFrames, fillFrames }
		);

	return Object.freeze({
		schema: DJ_SETS_ASSEMBLY_PLAN_SCHEMA,
		fps,
		targetFrames,
		maxFillClipFrames,
		minFillFrames,
		placedFrames,
		fillFrames,
		trimmedFrames,
		omittedClipIds: Object.freeze([...omittedClipIds]),
		fillJobs,
		segments: Object.freeze(segments)
	});
}
