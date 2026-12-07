// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Compilation "fit" planner — MTV-style broadcast experience.
 *
 * Rules (operator, 2026-11-26):
 *  - Mostly music videos; a bumper only every 2–3 videos.
 *  - A generated, brand-consistent AIMVC intro once per show.
 *  - The World Premiere bumper immediately before a premiere.
 *  - A short show-specific sign-off in broadcast layouts.
 *  - Mostly newest bumpers (repeatable); every ~4th interlude back-catalog.
 *  - Whole source cues in the saved order. Fixed targets serve proposal planners.
 *  - 0.1 s pause between segments; 0.5 s fade in/out.
 */
import { z } from 'zod';
import {
	BROADCAST_TRANSITION_TEMPLATE_IDS,
	TRANSITION_DIP_COLORS,
	TRANSITION_EDGE_EFFECTS,
	VISUAL_TRANSITION_EFFECT_IDS,
	resolveBoundaryTransition,
	type BroadcastTransitionTemplateId,
	type CueTransitionSpec,
	type ResolvedBoundaryTransition
} from '../show-compiler/transition-templates.ts';

export const COMPILATION_FIT_SCHEMA = 'aimvs-compilation-fit/v3' as const;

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
const transitionSpecSchema = z.object({
	templateId: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS),
	fadeOutSeconds: finite.refine((value) => value >= 0 && value <= 6, 'must be 0..6s').optional(),
	holdLastFrameSeconds: finite.refine((value) => value >= 0 && value <= 4, 'must be 0..4s').optional(),
	pauseSeconds: finite.refine((value) => value >= 0 && value <= 8, 'must be 0..8s').optional(),
	fadeInSeconds: finite.refine((value) => value >= 0 && value <= 6, 'must be 0..6s').optional(),
	audioCurve: z.enum(['tri', 'exp', 'qsin', 'log']).optional(),
	visualEffect: z.enum(VISUAL_TRANSITION_EFFECT_IDS).optional(),
	effectDurationSeconds: finite.refine((value) => value >= 0 && value <= 3, 'must be 0..3s').optional(),
	dipColor: z.enum(TRANSITION_DIP_COLORS).optional(),
	edgeEffect: z.enum(TRANSITION_EDGE_EFFECTS).optional(),
	rationale: z.string().max(400).optional(),
	source: z.enum(['auto', 'agent', 'operator']).optional()
});
const itemSchema = z.object({
	id: z.string().min(1).max(4096),
	durationSeconds: finite.refine((value) => value > 0, 'must be positive')
});
const inputSchema = z.object({
	targetSeconds: finite.refine((value) => value > 0, 'must be positive').optional(),
	fps: z.number().int().min(1).max(240),
	clips: z.array(itemSchema),
	bumpers: z.array(itemSchema).optional().default([]),
	pauseSeconds: finite.refine((value) => value >= 0, 'must be >= 0').optional().default(0.1),
	fadeSeconds: finite.refine((value) => value >= 0, 'must be >= 0').optional().default(0.5),
	defaultTransitionTemplate: z.enum(BROADCAST_TRANSITION_TEMPLATE_IDS).optional(),
	bumperEveryMin: z.number().int().min(1).max(10).optional().default(2),
	bumperEveryMax: z.number().int().min(1).max(10).optional().default(3),
	generatedMinSeconds: finite.refine((value) => value > 0, 'must be > 0').optional().default(15),
	generatedMaxSeconds: finite.refine((value) => value > 0, 'must be > 0').optional().default(45),
	newestBumperPool: z.number().int().min(1).max(50).optional().default(8),
	premiereClipIds: z.array(z.string()).optional().default([]),
	worldPremiereBumperId: z.string().optional(),
	worldPremiereBumperByClipId: z.record(z.string(), z.string()).optional(),
	worldPremiereBumperIds: z.array(z.string()).optional(),
	endBumperId: z.string().optional(),
	broadcast: z.object({
		showId: z.string().regex(/^comp-\d{2}$/u),
		items: z
			.array(
				z.object({
					id: z.string(),
					kind: z.enum(['clip', 'bumper']),
					transitionToNext: transitionSpecSchema.optional()
				})
			)
			.optional(),
		allowAuthoredStationCues: z.boolean().optional(),
		bookends: z.object({ intro: itemSchema.optional(), end: itemSchema.optional() }).optional(),
		introSeconds: finite.refine((value) => value > 0, 'must be positive').optional(),
		endSeconds: finite.refine((value) => value > 0, 'must be positive').optional()
	}).optional()
});

export type CompilationFitInput = z.input<typeof inputSchema>;

export type CompilationFitSegmentKind = 'clip' | 'bumper' | 'generated' | 'pause';

export interface CompilationFitSegment {
	readonly kind: CompilationFitSegmentKind;
	readonly role?: 'intro' | 'fill' | 'end';
	readonly id: string;
	readonly startFrame: number;
	readonly frameCount: number;
	readonly durationSeconds: number;
	readonly fadeInFrames?: number;
	readonly transitionOut?: ResolvedBoundaryTransition;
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

interface PlannedItem {
	kind: 'clip' | 'bumper';
	id: string;
	frames: number;
	transitionToNext?: CueTransitionSpec;
}

export function planCompilationFit(rawInput: CompilationFitInput): CompilationFitPlan {
	const parsed = inputSchema.safeParse(rawInput);
	if (!parsed.success) {
		refusal('compilation_fit_invalid_input', 'Compilation fit input is invalid', {
			issues: parsed.error.issues
		});
	}
	const input = parsed.data;
	const natural = input.targetSeconds === undefined;
	const bookends = input.broadcast?.bookends;
	if (natural && !input.broadcast) {
		refusal('compilation_fit_invalid_input', 'A proposal outside the broadcast editor requires a target.');
	}
	const frameCounts = [
		input.targetSeconds ?? 0, input.pauseSeconds, input.fadeSeconds,
		bookends?.intro?.durationSeconds ?? 0, bookends?.end?.durationSeconds ?? 0,
		input.generatedMinSeconds, input.generatedMaxSeconds,
		input.broadcast?.introSeconds ?? 0, input.broadcast?.endSeconds ?? 0,
		...input.clips.map(({ durationSeconds }) => durationSeconds),
		...input.bumpers.map(({ durationSeconds }) => durationSeconds)
	].map((seconds) => Math.round(seconds * input.fps));
	if (frameCounts.some((frames) => !Number.isSafeInteger(frames)) ||
		!Number.isSafeInteger(frameCounts.reduce((sum, frames) => sum + frames, 0))) {
		refusal('compilation_fit_invalid_input', 'Frame counts exceed the safe integer clock.');
	}
	let targetFrames = Math.round((input.targetSeconds ?? 0) * input.fps);
	const pauseFrames = Math.round(input.pauseSeconds * input.fps);
	const fadeFrames = Math.round(input.fadeSeconds * input.fps);
	const minGenerated = Math.max(1, Math.round((input.broadcast?.introSeconds ?? input.generatedMinSeconds) * input.fps));
	const maxGenerated = Math.max(minGenerated, Math.round(input.generatedMaxSeconds * input.fps));
	if (!natural && targetFrames < 1) refusal('compilation_fit_invalid_input', 'Target is shorter than one frame');
	if (input.clips.length === 0 && !(natural && input.broadcast?.items?.length)) {
		refusal('compilation_empty', 'Add a cue to preview this compilation.');
	}

	const clipFrames = input.clips.map((clip) => ({
		...clip,
		frames: Math.max(1, Math.round(clip.durationSeconds * input.fps))
	}));
	for (const clip of clipFrames) {
		if (!natural && clip.frames > targetFrames) {
			refusal(
				'compilation_clip_exceeds_target',
				`Clip ${clip.id} is longer than the target and cannot be cut.`,
				{ clipId: clip.id, clipFrames: clip.frames, targetFrames }
			);
		}
	}

	const bumpers = (input.bumpers ?? []).map((bumper) => ({
		id: bumper.id,
		frames: Math.max(1, Math.round(bumper.durationSeconds * input.fps))
	}));
	const byId = new Map(bumpers.map((bumper) => [bumper.id, bumper]));
	const endBumper = byId.get(input.endBumperId ?? '');
	const worldPremiereBumper = byId.get(input.worldPremiereBumperId ?? '');
	const assignedPremieres = input.worldPremiereBumperByClipId ?? {};
	const premiereBumperFor = (clipId: string) => {
		const assigned = assignedPremieres[clipId];
		return assigned && byId.has(assigned) ? byId.get(assigned) : worldPremiereBumper;
	};
	const reservedPremieres = new Set([...Object.values(assignedPremieres), ...(input.worldPremiereBumperIds ?? [])]);
	if (worldPremiereBumper) reservedPremieres.add(worldPremiereBumper.id);
	const interludePool = bumpers.filter((bumper) => bumper.id !== endBumper?.id && !reservedPremieres.has(bumper.id));
	const newestPool = interludePool.slice(0, Math.min(input.newestBumperPool, interludePool.length));
	const olderPool = interludePool.slice(newestPool.length);
	const premiereSet = new Set(input.premiereClipIds);
	const legacy = !input.broadcast && reservedPremieres.size === 0 && !endBumper;
	// Build the automatic order for shows without a saved sequence.
	const items: PlannedItem[] = [];
	let step = input.bumperEveryMin;
	let clipRun = 0;
	const showIndex = input.broadcast ? Math.max(0, Number(input.broadcast.showId.slice(5)) - 1) : 0;
	const firstClassicOffset = showIndex % 3;
	let slot = 0;
	let recentSlot = 0;
	let classicSlot = showIndex;
	for (let index = 0; index < clipFrames.length; index += 1) {
		const clip = clipFrames[index];
		const premiere = premiereSet.has(clip.id) ? premiereBumperFor(clip.id) : undefined;
		if (premiere) {
			items.push({ kind: 'bumper', ...premiere });
			clipRun = 0;
		}
		items.push({ kind: 'clip', ...clip });
		clipRun += 1;
		const next = clipFrames[index + 1];
		if (clipRun >= step && next && !premiereSet.has(next.id) && interludePool.length) {
			let bumper: { id: string; frames: number } | undefined;
			if ((slot + 1 + firstClassicOffset) % 4 === 0 && olderPool.length > 0) {
				bumper = olderPool[classicSlot++ % olderPool.length];
			} else if (newestPool.length > 0) {
				bumper = newestPool[recentSlot++ % newestPool.length];
			} else {
				bumper = olderPool[slot % olderPool.length];
			}
			if (bumper) items.push({ kind: 'bumper', ...bumper });
			clipRun = 0;
			slot += 1;
			step = step === input.bumperEveryMin ? input.bumperEveryMax : input.bumperEveryMin;
		}
	}
	if (input.broadcast?.items) {
		const clipsById = new Map(clipFrames.map((clip) => [clip.id, clip]));
		items.length = 0;
		for (const entry of input.broadcast.items) {
			if (entry.kind === 'bumper' && reservedPremieres.has(entry.id) && !input.broadcast.allowAuthoredStationCues) continue;
			const media = (entry.kind === 'clip' ? clipsById : byId).get(entry.id);
			if (!media) refusal('compilation_fit_invalid_input', `Unknown ${entry.kind}: ${entry.id}`);
			const premiere = entry.kind === 'clip' && premiereSet.has(entry.id) ? premiereBumperFor(entry.id) : undefined;
			if (premiere) items.push({ kind: 'bumper', ...premiere });
			items.push({
				kind: entry.kind,
				...media,
				...(entry.transitionToNext ? { transitionToNext: entry.transitionToNext } : {})
			});
		}
	} else if (legacy) {
		items.length = 0;
		items.push(...clipFrames.map((clip) => ({ kind: 'clip' as const, ...clip })));
		let free = targetFrames - items.reduce((sum, item) => sum + item.frames, 0) -
			pauseFrames * (items.length - 1);
		for (const bumper of bumpers) {
			const cost = bumper.frames + pauseFrames;
			if (cost > free) continue;
			const slot = items.length === clipFrames.length && clipFrames.length > 1 ? 1 : items.length;
			items.splice(slot, 0, { kind: 'bumper', ...bumper });
			free -= cost;
		}
	}
	if (endBumper && !input.broadcast) items.push({ kind: 'bumper', ...endBumper });

	const sumItems = () => items.reduce((sum, item) => sum + item.frames, 0);
	// The branded intro occupies the head; trailing bumpers are trimmed only if
	// the intro would fall below its minimum length.
	const usedFrames = () => sumItems() + pauseFrames * (items.length - 1);
	const endFrames = input.broadcast ? Math.round((input.broadcast.endSeconds ?? 15) * input.fps) : 0;
	const reservedFrames = pauseFrames + (endFrames ? endFrames + pauseFrames : 0);
	const generatedFrames = () => targetFrames - usedFrames() - reservedFrames;
	if (legacy && usedFrames() > targetFrames) {
		refusal('compilation_over_target', 'Selected clips and pauses exceed the target.', {
			targetFrames, usedFrames: usedFrames(), overflowFrames: usedFrames() - targetFrames
		});
	}

	let generated = natural ? 0 : generatedFrames();
	const warnings: string[] = [];
	while (!natural && !legacy && generated < minGenerated) {
		let dropIndex = -1;
		for (let index = items.length - 1; index >= 0; index -= 1) {
			const item = items[index];
			if (item.kind !== 'bumper') continue;
			if (endBumper && item.id === endBumper.id) continue;
			if (reservedPremieres.has(item.id)) continue;
			dropIndex = index;
			break;
		}
		if (dropIndex < 0 || input.broadcast?.items) {
			refusal('compilation_over_target', 'Clips leave no room for the branded intro and end bumper.', {
				targetFrames,
				usedFrames: usedFrames() + minGenerated + reservedFrames,
				overflowFrames: minGenerated - generated,
				clipCount: clipFrames.length
			});
		}
		items.splice(dropIndex, 1);
		generated = generatedFrames();
	}
	if (input.broadcast) {
		let consecutive = 0;
		for (const [index, item] of items.entries()) {
			consecutive = item.kind === 'clip' ? consecutive + 1 : 0;
			if (consecutive === input.bumperEveryMax + 1) {
				warnings.push(`broadcast_bumper_cadence: more than ${input.bumperEveryMax} videos before ${item.id}`);
			}
			if (item.kind === 'bumper' && items[index - 1]?.kind === 'bumper') {
				warnings.push(`broadcast_adjacent_bumpers: review transition into ${item.id}`);
			}
		}
	}
	if (!legacy && !input.broadcast && generated > maxGenerated) {
		warnings.push(`generated_intro_long: ${(generated / input.fps).toFixed(1)} s`);
	}

	const hasCustomTransitions = Boolean(
		input.defaultTransitionTemplate || items.some((item) => Boolean(item.transitionToNext))
	);
	const fallbackTemplate: BroadcastTransitionTemplateId =
		input.defaultTransitionTemplate ?? 'standard_broadcast';
	const boundaryFor = (item: PlannedItem | undefined): ResolvedBoundaryTransition | undefined => {
		if (!hasCustomTransitions) return undefined;
		return resolveBoundaryTransition(item?.transitionToNext, input.fps, fallbackTemplate);
	};
	const gapFramesAfter = (item: PlannedItem | undefined): number => {
		const boundary = boundaryFor(item);
		if (boundary && boundary.visualEffect !== 'none') return 0;
		return boundary ? boundary.holdLastFrameFrames + boundary.pauseFrames : pauseFrames;
	};
	const segments: CompilationFitSegment[] = [];
	let total = 0;
	let sourceFrames = 0;
	const add = (
		kind: CompilationFitSegmentKind,
		id: string,
		frames: number,
		role?: CompilationFitSegment['role'],
		extras?: { fadeInFrames?: number; transitionOut?: ResolvedBoundaryTransition }
	) => {
		if (frames < 1) return;
		const frameCount = Math.round(frames);
		segments.push({
			kind,
			id,
			...(role ? { role } : {}),
			startFrame: total,
			frameCount,
			durationSeconds: frameCount / input.fps,
			...(extras?.fadeInFrames !== undefined ? { fadeInFrames: extras.fadeInFrames } : {}),
			...(extras?.transitionOut ? { transitionOut: extras.transitionOut } : {})
		});
		total += frameCount;
		if (kind === 'clip' || kind === 'bumper') sourceFrames += frameCount;
	};
	const pause = (frames = pauseFrames) => add('pause', 'pause', frames);
	if (natural) {
		if (bookends?.intro) {
			add('bumper', bookends.intro.id, Math.max(1, Math.round(bookends.intro.durationSeconds * input.fps)), 'intro');
			pause();
		}
		let incomingFadeFrames: number | undefined;
		for (const [index, item] of items.entries()) {
			const hasNext = index < items.length - 1 || Boolean(bookends?.end);
			const outBoundary = hasNext ? boundaryFor(item) : undefined;
			add(item.kind, item.id, item.frames, undefined, {
				...(incomingFadeFrames !== undefined ? { fadeInFrames: incomingFadeFrames } : {}),
				...(outBoundary ? { transitionOut: outBoundary } : {})
			});
			if (index < items.length - 1) {
				pause(gapFramesAfter(item));
				incomingFadeFrames =
					outBoundary && outBoundary.visualEffect !== 'none' ? 0 : outBoundary?.fadeInFrames;
			}
		}
		if (bookends?.end) {
			const lastItem = items[items.length - 1];
			const lastBoundary = boundaryFor(lastItem);
			pause(gapFramesAfter(lastItem));
			add(
				'bumper',
				bookends.end.id,
				Math.max(1, Math.round(bookends.end.durationSeconds * input.fps)),
				'end',
				lastBoundary ? { fadeInFrames: lastBoundary.fadeInFrames } : undefined
			);
		}
		if (!Number.isSafeInteger(total) || total < 1) {
			refusal('compilation_fit_invalid_input', 'The programmed order does not fit the frame counter.');
		}
		targetFrames = total;
	} else if (input.broadcast) {
		const { showId } = input.broadcast;
		if (input.broadcast.introSeconds !== undefined && generated !== minGenerated) {
			throw Object.assign(new Error(`The saved order is ${(generated - minGenerated) / input.fps}s short of its target. Add approved programming or shorten the slot.`), {
				code: 'programming_clock_gap', detail: { missingFrames: generated - minGenerated, fps: input.fps, targetFrames }
			});
		}
		const fill = generated > maxGenerated ? generated - minGenerated - pauseFrames : 0;
		const intro = fill > 0 ? minGenerated : generated;
		add('generated', `${showId}-intro`, intro, 'intro');
		pause();
		// Put residual time at a chapter break, before a premiere ident if one
		// introduces the last video. The opening and sign-off stay short.
		let fillAt = items.map((item) => item.kind).lastIndexOf('clip');
		if (fillAt > 0 && reservedPremieres.has(items[fillAt - 1].id)) fillAt -= 1;
		for (const [index, item] of items.entries()) {
			if (fill > 0 && index === fillAt) {
				add('generated', `${showId}-fill`, fill, 'fill');
				pause();
			}
			add(item.kind, item.id, item.frames);
			pause();
		}
		add('generated', `${showId}-end`, endFrames, 'end');
		if (fill > 0) warnings.push(`generated_fill_needs_review: ${(fill / input.fps).toFixed(1)} s`);
		generated = intro + Math.max(fill, 0) + endFrames;
	} else {
		if (!legacy) {
			add('generated', `generated-aimvc-intro-${Math.round(generated / input.fps * 1000)}ms`, generated);
			pause();
		}
		for (const [index, item] of items.entries()) {
			if (index > 0) pause();
			add(item.kind, item.id, item.frames);
		}
		if (legacy) {
			if (targetFrames - total > pauseFrames + 1) pause();
			generated = targetFrames - total;
			add('generated', `generated-aimvs-bumper-${Math.round(generated / input.fps * 1000)}ms`, generated);
			if (generated) warnings.push('generated_bumper_used');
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
		generatedSeconds: generated / input.fps,
		sourceSeconds: sourceFrames / input.fps,
		warnings: Object.freeze(warnings)
	};
}
