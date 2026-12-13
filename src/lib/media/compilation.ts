// SPDX-License-Identifier: MIT
import { z } from 'zod';
import { hasOriginControlChars } from '../origin-attribution.ts';

export const MEDIA_COMPILATION_TRANSITIONS = [
	'circleopen',
	'circleclose',
	'circlecrop',
	'dissolve',
	'smoothleft',
	'smoothright',
	'smoothup',
	'smoothdown',
	'fade',
	'fadeblack',
	'fadewhite',
	'wipeleft',
	'wiperight',
	'wipeup',
	'wipedown',
	'slideleft',
	'slideright',
	'slideup',
	'slidedown',
	'pixelize',
	'radial',
	'hblur'
] as const;

export type MediaCompilationTransitionType = (typeof MEDIA_COMPILATION_TRANSITIONS)[number];

export interface MutationContext {
	idempotencyKey: string;
	correlationId: string;
	expectedProjectRevision?: number;
}

export interface MediaCompilationTransitionInput {
	type: MediaCompilationTransitionType;
	durationSeconds: number;
}

export interface MediaCompilationLabelInput {
	headline: string;
	byline?: string;
	position?: 'bottom-left' | 'center' | 'bottom-right' | 'top-left';
	isPremiere?: boolean;
}

export interface MediaCompilationOriginOverlayInterval {
	kind: 'opening' | 'closing';
	startSeconds: number;
	endSeconds: number;
}

export interface MediaCompilationOriginOverlayInput {
	headline: string;
	byline: string;
	licenseLine: string;
	safeArea: 'broadcast';
	position: 'bottom-left';
	box: { x: number; y: number; width: number; height: number };
	intervals: readonly MediaCompilationOriginOverlayInterval[];
}

export interface MediaCompilationStationBugInput {
	filePath: string;
	position?: 'top-right' | 'top-left' | 'bottom-right' | 'bottom-left';
	height?: number;
}

export interface MediaCompilationAudioTrackInput {
	id: string;
	filePath: string;
	role: 'voiceover' | 'music' | 'sfx' | 'ambience';
	volume?: number;
	duckMusic?: boolean;
}

export interface MediaCompilationSegmentInput {
	id: string;
	title: string;
	creatorDid: string;
	durationSeconds: number;
	filePath?: string;
	label?: MediaCompilationLabelInput;
	originOverlay?: MediaCompilationOriginOverlayInput;
	transitionToNext?: MediaCompilationTransitionInput;
}

export interface MediaCompilationPlanSegment {
	index: number;
	id: string;
	title: string;
	creatorDid: string;
	filePath: string;
	startTime: number;
	endTime: number;
	durationSeconds: number;
	label?: MediaCompilationLabelInput;
	originOverlay?: MediaCompilationOriginOverlayInput;
	transitionToNext?: MediaCompilationTransitionInput;
}

export interface MediaCompilationRenderPlan {
	compilationId: string;
	projectId: string;
	title: string;
	transitionType: MediaCompilationTransitionType;
	transitionDurationSeconds: number;
	totalDurationSeconds: number;
	segments: readonly MediaCompilationPlanSegment[];
	encoder?: 'software-h264' | 'mac-hardware-h264' | 'prores';
	loudnessNormalize?: boolean;
	targetLufs?: number;
	targetStandard?: 'streaming' | 'broadcast-tv';
	aspectRatio?: '16:9' | '9:16' | '1:1';
	reframeMode?: 'center-crop' | 'fit-pad';
	width?: number;
	height?: number;
	stationBug?: MediaCompilationStationBugInput;
	audioTracks?: readonly MediaCompilationAudioTrackInput[];
	truePeakDbtp?: number;
}

function dimensionSchema(name: string) {
	// `assertDimension` semantics in the native renderer: even, bounded, and a
	// safe integer. The filtergraph interpolates these numbers directly, so a
	// non-integer or oversized value must never reach it.
	return z
		.number()
		.int()
		.refine(Number.isSafeInteger, `${name} must be a safe integer`)
		.min(64, `${name} must be at least 64`)
		.max(7680, `${name} must be at most 7680`)
		.refine((value) => value % 2 === 0, `${name} must be even`);
}

const transitionSchema = z.object({
	type: z.enum(MEDIA_COMPILATION_TRANSITIONS),
	durationSeconds: z.number().finite().positive().max(3600)
});

const labelSchema = z.object({
	headline: z.string().trim().min(1).max(160),
	byline: z.string().max(160).optional(),
	position: z.enum(['bottom-left', 'center', 'bottom-right', 'top-left']).optional(),
	isPremiere: z.boolean().optional()
});

export const originOverlaySchema = z.object({
	headline: z
		.string()
		.trim()
		.min(1)
		.max(320)
		.refine((v) => !hasOriginControlChars(v), 'Control characters are not allowed'),
	byline: z
		.string()
		.trim()
		.min(1)
		.max(400)
		.refine((v) => !hasOriginControlChars(v), 'Control characters are not allowed'),
	licenseLine: z
		.string()
		.trim()
		.min(1)
		.max(400)
		.refine((v) => !hasOriginControlChars(v), 'Control characters are not allowed'),
	safeArea: z.literal('broadcast'),
	position: z.literal('bottom-left'),
	box: z.object({
		x: z.number().finite().min(0).max(1),
		y: z.number().finite().min(0).max(1),
		width: z.number().finite().positive().max(1),
		height: z.number().finite().positive().max(1)
	}),
	intervals: z
		.array(
			z
				.object({
					kind: z.enum(['opening', 'closing']),
					startSeconds: z.number().finite().min(0),
					endSeconds: z.number().finite().positive()
				})
				.refine((iv) => iv.endSeconds > iv.startSeconds, 'Origin overlay interval end must exceed start')
		)
		.min(1)
		.max(4)
});

const stationBugSchema = z.object({
	filePath: z.string().min(1),
	position: z.enum(['top-right', 'top-left', 'bottom-right', 'bottom-left']).optional(),
	height: z.number().int().min(16).max(2160).refine((value) => value % 2 === 0, 'height must be even').optional()
});

const audioTrackSchema = z.object({
	id: z.string().trim().min(1).max(200),
	filePath: z.string().min(1),
	role: z.enum(['voiceover', 'music', 'sfx', 'ambience']),
	volume: z.number().finite().min(0).max(2).optional(),
	duckMusic: z.boolean().optional()
});

const planSegmentSchema = z.object({
	index: z.number().int().min(0),
	id: z.string().trim().min(1).max(200),
	title: z.string().trim().min(1).max(200),
	creatorDid: z.string().trim().min(1).max(500),
	filePath: z.string().min(1),
	startTime: z.number().finite().min(0),
	endTime: z.number().finite().min(0),
	durationSeconds: z.number().finite().positive().max(86_400),
	label: labelSchema.optional(),
	originOverlay: originOverlaySchema.optional(),
	transitionToNext: transitionSchema.optional()
});

/**
 * Strict boundary for a render plan that reaches an ffmpeg filtergraph. The
 * renderer interpolates transition names, dimensions, durations, and labels
 * into a command, so the route parses untrusted JSON through this schema before
 * any renderer call.
 */
export const mediaCompilationRenderPlanSchema = z
	.object({
		compilationId: z.string().regex(/^media-compilation-[a-f0-9]{32}$/),
		projectId: z.string().trim().min(1).max(200),
		title: z.string().trim().min(1).max(300),
		transitionType: z.enum(MEDIA_COMPILATION_TRANSITIONS),
		transitionDurationSeconds: z.number().finite().min(0).max(3600),
		totalDurationSeconds: z.number().finite().positive().max(86_400),
		segments: z.array(planSegmentSchema).min(1).max(200),
		encoder: z.enum(['software-h264', 'mac-hardware-h264', 'prores']).optional(),
		loudnessNormalize: z.boolean().optional(),
		targetLufs: z.number().finite().min(-30).max(-9).optional(),
		truePeakDbtp: z.number().finite().min(-6).max(0).optional(),
		targetStandard: z.enum(['streaming', 'broadcast-tv']).optional(),
		aspectRatio: z.enum(['16:9', '9:16', '1:1']).optional(),
		reframeMode: z.enum(['center-crop', 'fit-pad']).optional(),
		width: dimensionSchema('width').optional(),
		height: dimensionSchema('height').optional(),
		stationBug: stationBugSchema.optional(),
		audioTracks: z.array(audioTrackSchema).max(16).optional()
	})
	.superRefine((plan, ctx) => {
		plan.segments.forEach((segment, position) => {
			// The renderer maps `segment.index` to an ffmpeg input ordinal, and the
			// inputs are appended in array order. Only a contiguous 0..n-1 index
			// can express the plan the caller described.
			if (segment.index !== position) {
				ctx.addIssue({
					code: 'custom',
					path: ['segments', position, 'index'],
					message: 'Segment indices must be contiguous, starting at 0'
				});
			}
			if (segment.endTime < segment.startTime) {
				ctx.addIssue({
					code: 'custom',
					path: ['segments', position, 'endTime'],
					message: 'Segment endTime must not precede startTime'
				});
			}
			if (segment.originOverlay) {
				let prevEnd = -1;
				for (const [ivIdx, iv] of segment.originOverlay.intervals.entries()) {
					if (iv.endSeconds > segment.durationSeconds) {
						ctx.addIssue({
							code: 'custom',
							path: ['segments', position, 'originOverlay', 'intervals', ivIdx, 'endSeconds'],
							message: 'Origin overlay interval cannot exceed segment duration'
						});
					}
					if (iv.startSeconds < prevEnd) {
						ctx.addIssue({
							code: 'custom',
							path: ['segments', position, 'originOverlay', 'intervals', ivIdx, 'startSeconds'],
							message: 'Origin overlay intervals must not overlap'
						});
					}
					prevEnd = iv.endSeconds;
				}
			}
			if (position < plan.segments.length - 1) {
				if (!segment.transitionToNext) {
					ctx.addIssue({
						code: 'custom',
						path: ['segments', position, 'transitionToNext'],
						message: 'Every segment boundary needs an explicit transition'
					});
					return;
				}
				const next = plan.segments[position + 1];
				if (
					segment.transitionToNext.durationSeconds >= segment.durationSeconds ||
					segment.transitionToNext.durationSeconds >= next.durationSeconds
				) {
					ctx.addIssue({
						code: 'custom',
						path: ['segments', position, 'transitionToNext', 'durationSeconds'],
						message: 'Transition duration must be shorter than both neighbouring segments'
					});
				}
			} else if (segment.transitionToNext) {
				ctx.addIssue({
					code: 'custom',
					path: ['segments', position, 'transitionToNext'],
					message: 'The last segment cannot carry a transition'
				});
			}
		});
	});

export type MediaCompilationRenderPlanInput = z.input<typeof mediaCompilationRenderPlanSchema>;

export type MediaCompilationRenderPlanParseResult =
	| { success: true; plan: MediaCompilationRenderPlan }
	| { success: false; message: string };

export function parseMediaCompilationRenderPlan(
	value: unknown
): MediaCompilationRenderPlanParseResult {
	const parsed = mediaCompilationRenderPlanSchema.safeParse(value);
	if (!parsed.success) {
		const first = parsed.error.issues[0];
		const path = first?.path.length ? `${first.path.join('.')}: ` : '';
		return { success: false, message: `${path}${first?.message ?? 'invalid render plan'}` };
	}
	return { success: true, plan: parsed.data };
}

export interface MediaCompilationRenderArtifact {
	artifactUri: string;
	byteLength: number;
	sha256: string;
}

/**
 * Durable render port. `media_compilation_render` fails closed with
 * `production_adapter_unavailable` until an operator binds one, because a
 * compilation must never be reported `completed` without a backing artifact.
 */
export interface MediaCompilationRenderPort {
	render(plan: MediaCompilationRenderPlan): Promise<MediaCompilationRenderArtifact>;
}

export interface MediaMasterPublishPort {
	publish(input: MutationContext & {
		projectId: string;
		compilationId?: string;
		contentTitle?: string;
		creatorDid?: string;
		format?: string;
		genre?: string;
		isPremiere?: boolean;
	}): Promise<Record<string, unknown>>;
}

export * from '../showrunner/contracts.ts';
