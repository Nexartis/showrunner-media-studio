// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
import { MEDIA_COMPILATION_TRANSITIONS } from '../media/compilation';

export const COMPILATION_DRAFT_SCHEMA = 'aimvs-compilation-draft/v1';
const credit = z
	.string()
	.min(1)
	.max(160)
	.refine(
		(v) =>
			v === v.trim() &&
			Array.from(v).every(
				(character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127
			),
		'Credit must be clean, single-line text'
	);
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const compilationClipSchema = z
	.object({
		id: z.string().min(1),
		contentDid: z.string().min(1),
		title: credit,
		artist: credit,
		creatorDid: z.string().min(1),
		handle: z
			.string()
			.max(160)
			.refine(
				(v) => v === '' || /^X: @[A-Za-z0-9_]{1,15}$/.test(v),
				'Use X: @handle or leave blank for review'
			),
		handleColor: z.string().regex(/^#[a-fA-F0-9]{6}$/),
		color: z.string().regex(/^#[a-fA-F0-9]{6}$/),
		durationSeconds: z.number().positive(),
		sourceDurationSeconds: z.number().positive(),
		filePath: z.string().min(1),
		sourceSha256: sha,
		originalFilePath: z.string().min(1),
		originalSha256: sha,
		sourceKind: z.enum(['existing-approved', 'original']),
		overlayPolicy: z.literal('preserve-source'),
		reviewStatus: z.literal('hold'),
		holdReasons: z.array(z.string().min(1)).min(1),
		metadataEvidence: z.record(z.string(), z.unknown()),
		isPremiere: z.boolean().optional(),
		transitionToNext: z
			.object({
				type: z.enum(MEDIA_COMPILATION_TRANSITIONS),
				durationSeconds: z.number().positive()
			})
			.optional()
	})
	.passthrough();
export const compilationDraftSchema = z
	.object({
		schemaVersion: z.literal(1),
		state: z.literal('draft'),
		title: z.string().trim().min(1).max(200),
		clips: z.array(compilationClipSchema).min(1).max(200),
		audioTracks: z.array(
			z
				.object({
					id: z.string().min(1),
					role: z.enum(['voiceover', 'music', 'sfx', 'ambience']),
					title: z.string().optional(),
					filePath: z.string().min(1),
					volume: z.number().min(0).max(2),
					muted: z.boolean().optional(),
					duckMusic: z.boolean().optional()
				})
				.passthrough()
		),
		encoder: z.enum(['mac-hardware-h264', 'software-h264', 'prores']),
		loudnessNormalize: z.boolean(),
		brandingPolicy: z.literal('preserve-source'),
		note: z.string()
	})
	.passthrough()
	.superRefine((draft, ctx) => {
		const ids = new Set<string>();
		const contents = new Set<string>();
		draft.clips.forEach((clip, i) => {
			if (ids.has(clip.id) || contents.has(clip.contentDid))
				ctx.addIssue({ code: 'custom', message: 'Duplicate clip or content', path: ['clips', i] });
			ids.add(clip.id);
			contents.add(clip.contentDid);
			if (clip.durationSeconds > clip.sourceDurationSeconds)
				ctx.addIssue({
					code: 'custom',
					message: 'Trim exceeds source duration',
					path: ['clips', i, 'durationSeconds']
				});
			if (
				clip.transitionToNext &&
				(i === draft.clips.length - 1 ||
					clip.transitionToNext.durationSeconds >=
						Math.min(clip.durationSeconds, draft.clips[i + 1].durationSeconds))
			)
				ctx.addIssue({
					code: 'custom',
					message: 'Transition must join two clips and fit both durations',
					path: ['clips', i, 'transitionToNext']
				});
		});
	});
export type CompilationDraft = z.infer<typeof compilationDraftSchema>;
export type CompilationDraftClip = z.infer<typeof compilationClipSchema>;
export function compilationDuration(draft: Pick<CompilationDraft, 'clips'>): number {
	return draft.clips.reduce(
		(sum, c, i) =>
			sum +
			c.durationSeconds -
			(i < draft.clips.length - 1 ? (c.transitionToNext?.durationSeconds ?? 0) : 0),
		0
	);
}
