// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
import { libraryTrackRefSchema, visualRecipeSchema } from './visual-recipe.ts';
import { musicalTimingSchema } from './musical-timing.ts';
import { storyPlanSchema } from './story.ts';
import { assetProvenanceRefSchema } from './provenance.ts';
import { transitionTiming } from './transition-timing.ts';
import { encodedAssemblySchema } from './encoded-assembly.ts';
import { djMixProductionSchema, productionIssues } from './production.ts';

import type { MediaCompilationTransitionType } from '../media/compilation';

export const DJ_MIX_DRAFT_SCHEMA = 'aimvs-dj-mix-draft/v1';
export const DJ_MIX_SPLIT_SHEET_SCHEMA = 'aimvs-dj-mix-split-sheet/v1';
export const DJ_MIX_BRANDING_SCHEMA = 'aimvs-dj-mix-branding/v1';

const credit = z.string().trim().min(1).max(300);
const hexColor = z.string().regex(/^#[a-fA-F0-9]{6}$/);
const sha256 = z.string().regex(/^[a-f0-9]{64}$/);

/**
 * Visual regions reuse the video-editing clip vocabulary. The transition enum is
 * declared here rather than aliased to MEDIA_COMPILATION_TRANSITIONS because this
 * surface additionally supports `none`, `rectcrop`, `distance` and the
 * vert/horz open+close family; every shared value is still a valid
 * MediaCompilationTransitionType (see DjMixVisualSharedTransitionType).
 */
export const DJ_MIX_VISUAL_TRANSITIONS = [
	'none',
	'fade',
	'fadeblack',
	'fadewhite',
	'dissolve',
	'wipeleft',
	'wiperight',
	'slideleft',
	'slideright',
	'circlecrop',
	'rectcrop',
	'distance',
	'pixelize',
	'radial',
	'smoothleft',
	'smoothright',
	'circleopen',
	'circleclose',
	'vertopen',
	'vertclose',
	'horzopen',
	'horzclose'
] as const;

export type DjMixVisualTransitionType = (typeof DJ_MIX_VISUAL_TRANSITIONS)[number];

/** The transitions this surface shares with the compilation model stay assignable there. */
export type DjMixVisualSharedTransitionType = Extract<
	DjMixVisualTransitionType,
	MediaCompilationTransitionType
>;

export const DJ_MIX_VISUAL_KINDS = ['video', 'image', 'color'] as const;
export const DJ_MIX_VISUAL_FITS = ['cover', 'contain'] as const;

export const djMixVisualRegionSchema = z.object({
	id: z.string().min(1).max(80),
	trackId: z.string().min(1).max(80).optional(),
	storyBeatId: z.string().min(1).max(80).optional(),
	provenanceRefs: z.array(assetProvenanceRefSchema).max(32).optional(),
	startSeconds: z.number().min(0),
	endSeconds: z.number().positive(),
	kind: z.enum(DJ_MIX_VISUAL_KINDS),
	filePath: z.string().min(1).max(4096).optional(),
	sha256: z
		.string()
		.regex(/^[a-f0-9]{64}$/)
		.optional(),
	byteLength: z.number().int().positive().optional(),
	sourceDurationSeconds: z.number().positive().optional(),
	inSeconds: z.number().min(0).default(0),
	fit: z.enum(DJ_MIX_VISUAL_FITS).default('cover'),
	loop: z.boolean().default(true),
	transitionToNext: z
		.object({
			type: z.enum(DJ_MIX_VISUAL_TRANSITIONS),
			align: z.enum(['start', 'midpoint', 'end']).optional(),
			durationSeconds: z.number().min(0).max(5)
		})
		.optional(),
	card: z.enum(['track', 'none']).default('track')
});

export type DjMixVisualKind = (typeof DJ_MIX_VISUAL_KINDS)[number];
export type DjMixVisualFit = (typeof DJ_MIX_VISUAL_FITS)[number];
export type DjMixVisualRegion = z.infer<typeof djMixVisualRegionSchema>;

export const DJ_MIX_SPLIT_ROLES = [
	'artist',
	'producer',
	'remixer',
	'vocalist',
	'songwriter',
	'engineer',
	'other'
] as const;

export const djMixSplitSchema = z.object({
	creatorName: credit,
	creatorDid: z.string().min(1).max(300).optional(),
	role: z.enum(DJ_MIX_SPLIT_ROLES).default('artist'),
	sharePercent: z.number().min(0).max(100)
});

export const djMixTrackSchema = z
	.object({
		id: z.string().min(1).max(80),
		index: z.number().int().positive(),
		startSeconds: z.number().min(0),
		endSeconds: z.number().positive(),
		title: credit,
		artist: credit,
		label: z.string().max(200).default(''),
		bpm: z.number().min(20).max(400).optional(),
		key: z.string().max(32).optional(),
		isrc: z.string().max(32).optional(),
		artworkPath: z.string().min(1).optional(),
		links: z.array(z.string().max(500)).max(16).default([]),
		notes: z.string().max(2000).optional(),
		splits: z.array(djMixSplitSchema).max(32).default([]),
		libraryTrackRef: libraryTrackRefSchema.optional(),
		visualRecipeOverride: visualRecipeSchema.optional()
	})
	.refine((track) => track.endSeconds > track.startSeconds, {
		message: 'Track end must be after track start',
		path: ['endSeconds']
	});

export const djMixAudioSourceSchema = z.object({
	id: z.string().min(1).max(80),
	filePath: z.string().min(1).max(4096),
	sha256,
	byteLength: z.number().int().positive(),
	durationSeconds: z.number().positive(),
	sampleRate: z.number().int().positive(),
	channels: z.number().int().min(1).max(8),
	bitDepth: z.number().int().min(0),
	codec: z.string().min(1).max(64),
	startOffsetSeconds: z.number().min(0)
});

export const djMixBrandingSchema = z.object({
	labelName: z.string().max(200).default(''),
	catalogNumber: z.string().max(80).default(''),
	stationName: z.string().max(120).default('The AI Music Video Show'),
	stationTagline: z.string().max(160).default('Human DJs Meet AI VJs'),
	logoPath: z.string().min(1).optional(),
	primaryColor: hexColor.default('#0f172a'),
	accentColor: hexColor.default('#ff6b81'),
	lowerThirdStyle: z.enum(['clean', 'panel', 'edge']).default('panel'),
	creditsLine: z.string().max(500).default(''),
	watermark: z.boolean().default(true),
	explicit: z.boolean().default(false),
	stationBug: z
		.object({
			filePath: z.string().min(1).max(4096),
			position: z.enum(['top-left', 'top-right', 'bottom-left', 'bottom-right']),
			height: z.number().min(16).max(240),
			opacity: z.number().min(0).max(1).optional()
		})
		.optional()
});

export const djMixOutputSchema = z.object({
	preset: z.enum(['landscape', 'vertical', 'square']).default('landscape'),
	width: z.number().int().positive().default(1920),
	height: z.number().int().positive().default(1080),
	fps: z.number().int().min(1).max(60).default(30),
	encoder: z.enum(['mac-hardware-h264', 'software-h264']).default('mac-hardware-h264'),
	videoBitrate: z.string().max(32).default('8M'),
	chapters: z.boolean().default(true),
	variants: z
		.array(z.enum(['full', 'per-track', 'social-vertical', 'tracklist-info']))
		.default(['full'])
});

export const djMixDraftSchema = z
	.object({
		schemaVersion: z.literal(1),
		state: z.literal('draft'),
		title: z.string().trim().min(1).max(200),
		artist: credit,
		genre: z.string().max(120).default(''),
		description: z.string().max(20000).default(''),
		recordedAt: z.string().max(40).optional(),
		audio: z.object({
			joinMode: z.enum(['concat', 'crossfade']).default('concat'),
			normalize: z.boolean().default(false),
			crossfadeSeconds: z.number().min(0).max(30).default(0),
			sources: z.array(djMixAudioSourceSchema).min(1).max(64),
			loudnessTargetLufs: z.number().min(-40).max(0).default(-14),
			targetStandard: z.enum(['streaming', 'broadcast-tv']).default('streaming')
		}),
		tracks: z.array(djMixTrackSchema).min(1).max(500),
		visualRecipeDefaults: visualRecipeSchema.optional(),
		musicalTiming: musicalTimingSchema.optional(),
		production: djMixProductionSchema.optional(),
		storyPlan: storyPlanSchema.optional(),
		encodedAssembly: encodedAssemblySchema.optional(),
		visual: z
			.object({
				background: z
					.object({
						kind: z.literal('color'),
						color: hexColor.optional()
					})
					.optional(),
				regions: z.array(djMixVisualRegionSchema).optional(),
				reactivity: z
					.object({
						analysisId: sha256,
						analysisSha256: sha256,
						preset: z.enum(['amber-glow', 'pulse']),
						intensity: z.number().min(0).max(1)
					})
					.optional()
			})
			.optional(),
		branding: djMixBrandingSchema,
		intro: z
			.object({
				templateId: z.string().min(1).max(120),
				durationSeconds: z.number().positive().max(120)
			})
			.optional(),
		outro: z
			.object({
				templateId: z.string().min(1).max(120),
				durationSeconds: z.number().positive().max(120)
			})
			.optional(),
		output: djMixOutputSchema,
		tracklistImport: z
			.object({
				format: z.enum(['json', 'cue', 'txt', 'xml', 'paste']),
				sourcePath: z.string().min(1).max(4096).optional(),
				importedAt: z.string().max(40).optional()
			})
			.optional(),
		note: z.string().max(4000).default('')
	})
	.superRefine((draft, ctx) => {
		if (draft.production)
			for (const issue of productionIssues(draft.production, draft))
				ctx.addIssue({
					code: 'custom',
					path: ['production', ...issue.path],
					message: issue.message
				});
		const sourceIds = new Set<string>();
		let expectedOffset = 0;
		draft.audio.sources.forEach((source, index) => {
			if (sourceIds.has(source.id)) {
				ctx.addIssue({
					code: 'custom',
					message: 'Duplicate audio source id',
					path: ['audio', 'sources', index, 'id']
				});
			}
			sourceIds.add(source.id);
			if (Math.abs(source.startOffsetSeconds - expectedOffset) > 0.001) {
				ctx.addIssue({
					code: 'custom',
					message: 'Audio source offsets must be contiguous',
					path: ['audio', 'sources', index, 'startOffsetSeconds']
				});
			}
			expectedOffset += source.durationSeconds;
		});
		const duration = expectedOffset;
		const assembly = draft.encodedAssembly;
		if (
			assembly &&
			(draft.audio.sources.length !== 1 ||
				assembly.programAudioSha256 !== draft.audio.sources[0]?.sha256 ||
				draft.audio.normalize ||
				draft.audio.joinMode !== 'concat' ||
				draft.output.fps !== assembly.fps ||
				Math.abs(duration - assembly.frameCount / assembly.fps) > 1 / assembly.fps ||
				(draft.production?.program.prerollSeconds ?? 0) !== 0 ||
				(draft.production?.program.postrollSeconds ?? 0) !== 0)
		)
			ctx.addIssue({
				code: 'custom',
				path: ['encodedAssembly'],
				message:
					'Encoded assembly must bind the complete, unnormalized saved program audio and frame clock.'
			});
		if (
			draft.storyPlan &&
			(draft.audio.sources.length !== 1 ||
				draft.storyPlan.sourceSha256 !== draft.audio.sources[0]?.sha256)
		)
			ctx.addIssue({
				code: 'custom',
				path: ['storyPlan', 'sourceSha256'],
				message: 'Story plan must bind to the single recorded master SHA256'
			});
		if (draft.musicalTiming) {
			const map = draft.musicalTiming;
			if (draft.audio.sources.length !== 1 || map.sourceSha256 !== draft.audio.sources[0]?.sha256)
				ctx.addIssue({
					code: 'custom',
					path: ['musicalTiming', 'sourceSha256'],
					message: 'Musical timing must bind to the single recorded master SHA256'
				});
			map.segments.forEach((segment, i) =>
				segment.anchors.forEach((anchor, j) => {
					if (anchor.timeSeconds > duration)
						ctx.addIssue({
							code: 'custom',
							path: ['musicalTiming', 'segments', i, 'anchors', j, 'timeSeconds'],
							message: 'Musical anchor exceeds the recorded master'
						});
				})
			);
			map.markers.forEach((marker, i) => {
				if (marker.timeSeconds > duration)
					ctx.addIssue({
						code: 'custom',
						path: ['musicalTiming', 'markers', i, 'timeSeconds'],
						message: 'Musical marker exceeds the recorded master'
					});
			});
		}

		const trackIds = new Set<string>();
		const indexes = new Set<number>();
		draft.tracks.forEach((track, index) => {
			if (trackIds.has(track.id)) {
				ctx.addIssue({
					code: 'custom',
					message: 'Duplicate track id',
					path: ['tracks', index, 'id']
				});
			}
			trackIds.add(track.id);
			if (indexes.has(track.index)) {
				ctx.addIssue({
					code: 'custom',
					message: 'Duplicate track index',
					path: ['tracks', index, 'index']
				});
			}
			indexes.add(track.index);
			if (track.endSeconds > duration + 0.001) {
				ctx.addIssue({
					code: 'custom',
					message: 'Track ends after the audio master',
					path: ['tracks', index, 'endSeconds']
				});
			}
			const previous = draft.tracks[index - 1];
			if (previous && track.startSeconds < previous.endSeconds - 0.001) {
				ctx.addIssue({
					code: 'custom',
					message: 'Tracks must be ordered and must not overlap',
					path: ['tracks', index, 'startSeconds']
				});
			}
			const splitTotal = track.splits.reduce((sum, split) => sum + split.sharePercent, 0);
			if (track.splits.length > 0 && Math.abs(splitTotal - 100) > 0.01) {
				ctx.addIssue({
					code: 'custom',
					message: 'Track split shares must total 100 percent',
					path: ['tracks', index, 'splits']
				});
			}
		});

		const regions = draft.visual?.regions ?? [];
		regions.forEach((region, index) => {
			if (region.provenanceRefs?.some((ref) => ref.outputSha256 !== region.sha256))
				ctx.addIssue({
					code: 'custom',
					path: ['visual', 'regions', index, 'provenanceRefs'],
					message: 'Provenance must bind to this region’s exact asset SHA256'
				});
			if (
				region.storyBeatId &&
				!draft.storyPlan?.beats.some((beat) => beat.id === region.storyBeatId)
			)
				ctx.addIssue({
					code: 'custom',
					path: ['visual', 'regions', index, 'storyBeatId'],
					message: 'Visual region references a missing story beat'
				});
		});
		if (regions.length > 0) {
			regions.forEach((region, index) => {
				const path = ['visual', 'regions', index] as const;

				if (region.endSeconds <= region.startSeconds) {
					ctx.addIssue({
						code: 'custom',
						message: 'Visual region end must be after its start',
						path: [...path, 'endSeconds']
					});
				}

				if (region.kind === 'color') {
					for (const field of [
						'filePath',
						'sha256',
						'byteLength',
						'sourceDurationSeconds'
					] as const) {
						if (region[field] !== undefined) {
							ctx.addIssue({
								code: 'custom',
								message: 'Color regions must not carry media custody fields',
								path: [...path, field]
							});
						}
					}
				} else {
					for (const field of [
						'filePath',
						'sha256',
						'byteLength',
						'sourceDurationSeconds'
					] as const) {
						if (region[field] === undefined) {
							ctx.addIssue({
								code: 'custom',
								message:
									'Media regions require custody fields (filePath, sha256, byteLength, sourceDurationSeconds)',
								path: [...path, field]
							});
						}
					}
				}

				if (
					region.kind === 'video' &&
					region.sourceDurationSeconds !== undefined &&
					region.inSeconds >= region.sourceDurationSeconds
				) {
					ctx.addIssue({
						code: 'custom',
						message: 'Video in-point must fall before the source ends',
						path: [...path, 'inSeconds']
					});
				}

				if (region.kind === 'image' && region.inSeconds !== 0) {
					ctx.addIssue({
						code: 'custom',
						message: 'Image regions must start at in-point 0',
						path: [...path, 'inSeconds']
					});
				}
			});

			const first = regions[0];
			if (first && first.startSeconds > 0.001) {
				ctx.addIssue({
					code: 'custom',
					message: 'Visual regions must start at 0 and tile the audio master',
					path: ['visual', 'regions', 0, 'startSeconds']
				});
			}

			regions.forEach((region, index) => {
				if (index === 0) return;
				const previous = regions[index - 1];
				if (previous && Math.abs(region.startSeconds - previous.endSeconds) > 0.001) {
					ctx.addIssue({
						code: 'custom',
						message: 'Visual regions must tile without gaps or overlaps',
						path: ['visual', 'regions', index, 'startSeconds']
					});
				}
			});

			const last = regions.at(-1);
			if (last && Math.abs(last.endSeconds - duration) > 0.001) {
				ctx.addIssue({
					code: 'custom',
					message: 'Visual regions must cover the full audio master',
					path: ['visual', 'regions', regions.length - 1, 'endSeconds']
				});
			}

			regions.forEach((region, index) => {
				const transition = region.transitionToNext;
				if (!transition) return;
				const timing = transitionTiming(
					region.endSeconds,
					transition.durationSeconds,
					transition.align,
					draft.output.fps
				);
				const incoming = regions[index - 1]?.transitionToNext;
				if (
					incoming &&
					incoming.type !== 'none' &&
					incoming.durationSeconds > 0 &&
					transition.type !== 'none' &&
					transition.durationSeconds > 0
				) {
					const prior = transitionTiming(
						region.startSeconds,
						incoming.durationSeconds,
						incoming.align,
						draft.output.fps
					);
					if (prior.endSeconds > timing.startSeconds + 0.001)
						ctx.addIssue({
							code: 'custom',
							path: ['visual', 'regions', index, 'transitionToNext'],
							message: 'Adjacent transition windows must not overlap'
						});
				}

				if (index === regions.length - 1) {
					ctx.addIssue({
						code: 'custom',
						message: 'The last visual region cannot carry a transition',
						path: ['visual', 'regions', index, 'transitionToNext']
					});
					return;
				}
				const next = regions[index + 1];
				const currentDuration = region.endSeconds - region.startSeconds;
				const nextDuration = next ? next.endSeconds - next.startSeconds : 0;
				const maxTransition = Math.min(currentDuration, nextDuration);
				if (transition.durationSeconds > maxTransition + 0.001) {
					ctx.addIssue({
						code: 'custom',
						message: 'Transition duration must not exceed either adjacent region duration',
						path: ['visual', 'regions', index, 'transitionToNext', 'durationSeconds']
					});
				}
			});
		}
	});

export type DjMixSplit = z.infer<typeof djMixSplitSchema>;
export type DjMixTrack = z.infer<typeof djMixTrackSchema>;
export type DjMixAudioSource = z.infer<typeof djMixAudioSourceSchema>;
export type DjMixBranding = z.infer<typeof djMixBrandingSchema>;
export type DjMixOutput = z.infer<typeof djMixOutputSchema>;
export type DjMixDraft = z.infer<typeof djMixDraftSchema>;

export function djMixDuration(draft: Pick<DjMixDraft, 'audio'>): number {
	const last = draft.audio.sources.at(-1);
	return last ? last.startOffsetSeconds + last.durationSeconds : 0;
}

export function djMixTrackDuration(track: Pick<DjMixTrack, 'startSeconds' | 'endSeconds'>): number {
	return Math.max(0, track.endSeconds - track.startSeconds);
}
