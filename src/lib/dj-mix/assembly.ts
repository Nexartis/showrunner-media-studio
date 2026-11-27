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
	/** Frame offset inside the source clip (0 unless the source was split). */
	readonly sourceStartFrame: number;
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

export interface FillPlan {
	readonly segments: FillSegment[];
	readonly fillFrames: number;
	readonly jobCount: number;
}

/**
 * Split one gap into generate/loop fill segments no larger than the generator
 * ceiling. Pure and shared by the single-comp and multi-comp planners so a
 * gap can never be planned two different ways.
 */
export function planFillSegments(input: {
	startFrame: number;
	gapFrames: number;
	fillStrategy: 'generate' | 'loop';
	maxFillClipFrames: number;
	minFillFrames: number;
	lastPlacedClipId: string | null;
	jobIndexOffset?: number;
}): FillPlan {
	if (input.gapFrames < 1) return { segments: [], fillFrames: 0, jobCount: 0 };
	if (input.fillStrategy === 'loop' && !input.lastPlacedClipId)
		refusal(
			'dj_sets_fill_unplannable',
			'A loop fill needs at least one placed clip to repeat.',
			{ gapFrames: input.gapFrames, fillStrategy: input.fillStrategy }
		);
	const pieces = Math.ceil(input.gapFrames / input.maxFillClipFrames);
	const base = Math.floor(input.gapFrames / pieces);
	const extra = input.gapFrames - base * pieces;
	if (base < input.minFillFrames)
		refusal(
			'dj_sets_fill_unplannable',
			`A ${input.gapFrames}-frame gap cannot be split into ${pieces} fill job(s) of at least ${input.minFillFrames} frames each.`,
			{
				gapFrames: input.gapFrames,
				pieces,
				minFillFrames: input.minFillFrames,
				maxFillClipFrames: input.maxFillClipFrames,
				smallestPieceFrames: base
			}
		);
	const segments: FillSegment[] = [];
	let cursor = input.startFrame;
	let jobCount = 0;
	for (let index = 0; index < pieces; index += 1) {
		const frameCount = base + (index < extra ? 1 : 0);
		if (input.fillStrategy === 'generate') {
			segments.push({
				kind: 'fill',
				startFrame: cursor,
				frameCount,
				strategy: 'generate',
				jobIndex: (input.jobIndexOffset ?? 0) + jobCount,
				sourceClipId: null
			});
			jobCount += 1;
		} else {
			segments.push({
				kind: 'fill',
				startFrame: cursor,
				frameCount,
				strategy: 'loop',
				jobIndex: null,
				sourceClipId: input.lastPlacedClipId
			});
		}
		cursor += frameCount;
	}
	return { segments, fillFrames: cursor - input.startFrame, jobCount };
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
			frameCount: clip.frames,
			sourceStartFrame: 0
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
		const fill = planFillSegments({
			startFrame: cursor,
			gapFrames: targetFrames - cursor,
			fillStrategy,
			maxFillClipFrames,
			minFillFrames,
			lastPlacedClipId
		});
		segments.push(...fill.segments);
		fillJobs = fill.jobCount;
		cursor += fill.fillFrames;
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

export const DJ_SETS_COMPILATION_SET_SCHEMA = 'aimvs-dj-sets-compilation-set/v1' as const;

export interface CompilationSetComp {
	readonly index: number;
	readonly plan: AssemblyPlan;
}

export interface CompilationSplit {
	readonly clipId: string;
	readonly pieces: number;
	readonly sourceFrames: number;
}

export interface CompilationSet {
	readonly schema: typeof DJ_SETS_COMPILATION_SET_SCHEMA;
	readonly fps: number;
	readonly targetFrames: number;
	readonly comps: readonly CompilationSetComp[];
	/** Clips whose source spans more than one comp (split, never trimmed). */
	readonly splitClips: readonly CompilationSplit[];
	readonly sourceFrames: number;
	readonly placedFrames: number;
	readonly fillJobs: number;
}

/**
 * Plan an ordered collection across as many exactly-target compilations as it
 * needs.
 *
 * The rule that matters: a source longer than the target is SPLIT across comps,
 * never trimmed. Every comp is frame-exact; a short tail is closed with the
 * configured fill (generate by default). `trim` delegates to the single-comp
 * planner because trim is an explicit operator choice, never a silent one.
 */
export function planCompilationSet(input: AssemblyInput): CompilationSet {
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
	if (fillStrategy === 'trim') {
		const plan = planAssembly(input);
		return Object.freeze({
			schema: DJ_SETS_COMPILATION_SET_SCHEMA,
			fps,
			targetFrames: plan.targetFrames,
			comps: Object.freeze([{ index: 1, plan }]),
			splitClips: Object.freeze([]),
			sourceFrames: plan.placedFrames + plan.trimmedFrames,
			placedFrames: plan.placedFrames,
			fillJobs: plan.fillJobs
		});
	}
	const targetFrames = Math.round(targetSeconds * fps);
	if (!Number.isSafeInteger(targetFrames) || targetFrames < 1)
		refusal('dj_sets_invalid_input', 'Target resolves to no whole frames.', {
			targetSeconds,
			fps,
			targetFrames
		});
	const maxFillClipFrames = parsed.data.maxFillClipFrames ?? defaultMaxFillClipFrames(fps);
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
		return { id: clip.id, sha256: clip.sha256 ?? null, frames };
	});
	const sourceFrames = clipFrames.reduce((sum, clip) => sum + clip.frames, 0);
	const piecesByClip = new Map<string, number>();
	const comps: CompilationSetComp[] = [];
	let clipIndex = 0;
	let cursorInClip = 0;
	let jobOffset = 0;
	let placedTotal = 0;
	let fillTotal = 0;

	while (clipIndex < clipFrames.length || comps.length === 0) {
		const segments: AssemblySegment[] = [];
		let cursor = 0;
		let lastPlacedClipId: string | null = null;
		while (cursor < targetFrames && clipIndex < clipFrames.length) {
			const clip = clipFrames[clipIndex];
			const available = clip.frames - cursorInClip;
			const take = Math.min(available, targetFrames - cursor);
			segments.push({
				kind: 'placed',
				clipId: clip.id,
				sha256: clip.sha256,
				startFrame: cursor,
				frameCount: take,
				sourceStartFrame: cursorInClip
			});
			piecesByClip.set(clip.id, (piecesByClip.get(clip.id) ?? 0) + 1);
			lastPlacedClipId = clip.id;
			if (take < available) {
				cursorInClip += take;
			} else {
				clipIndex += 1;
				cursorInClip = 0;
			}
			cursor += take;
		}
		const placedFrames = cursor;
		let fillFrames = 0;
		let fillJobs = 0;
		if (cursor < targetFrames) {
			if (fillStrategy === 'fail')
				refusal(
					'dj_sets_target_gap_unfilled',
					`Comp ${comps.length + 1} leaves a ${targetFrames - cursor}-frame gap and fail cannot fill it.`,
					{ targetFrames, placedFrames, gapFrames: targetFrames - cursor, fillStrategy }
				);
			const fill = planFillSegments({
				startFrame: cursor,
				gapFrames: targetFrames - cursor,
				fillStrategy,
				maxFillClipFrames,
				minFillFrames,
				lastPlacedClipId,
				jobIndexOffset: jobOffset
			});
			segments.push(...fill.segments);
			fillFrames = fill.fillFrames;
			fillJobs = fill.jobCount;
			cursor += fill.fillFrames;
		}
		if (cursor !== targetFrames)
			refusal(
				'dj_sets_target_duration_mismatch',
				`Comp ${comps.length + 1} covers ${cursor} frames, expected ${targetFrames}.`,
				{ targetFrames, segmentFrames: cursor, placedFrames, fillFrames }
			);
		placedTotal += placedFrames;
		fillTotal += fillFrames;
		jobOffset += fillJobs;
		comps.push({
			index: comps.length + 1,
			plan: Object.freeze({
				schema: DJ_SETS_ASSEMBLY_PLAN_SCHEMA,
				fps,
				targetFrames,
				maxFillClipFrames,
				minFillFrames,
				placedFrames,
				fillFrames,
				trimmedFrames: 0,
				omittedClipIds: Object.freeze([]),
				fillJobs,
				segments: Object.freeze(segments)
			})
		});
	}

	return Object.freeze({
		schema: DJ_SETS_COMPILATION_SET_SCHEMA,
		fps,
		targetFrames,
		comps: Object.freeze(comps),
		splitClips: Object.freeze(
			[...piecesByClip.entries()]
				.filter(([, pieces]) => pieces > 1)
				.map(([clipId, pieces]) => ({
					clipId,
					pieces,
					sourceFrames: clipFrames.find((clip) => clip.id === clipId)?.frames ?? 0
				}))
		),
		sourceFrames,
		placedFrames: placedTotal,
		fillJobs: fillTotal > 0 ? jobOffset : 0
	});
}
