// SPDX-License-Identifier: MIT
import { z } from 'zod';
import { MEDIA_COMPILATION_TRANSITIONS } from '../media/compilation';
import { originAttributionSchema, validateOriginAttribution } from '../origin-attribution';

export const COMPILATION_DRAFT_SCHEMA = 'aimvs-compilation-draft/v1';
const isCleanSingleLineText = (v: string) =>
	v === v.trim() &&
	Array.from(v).every(
		(character) => character.charCodeAt(0) >= 32 && character.charCodeAt(0) !== 127
	);
const credit = z
	.string()
	.min(1)
	.max(160)
	.refine(isCleanSingleLineText, 'Credit must be clean, single-line text');
const optionalCredit = z
	.string()
	.max(160)
	.refine((v) => v === '' || isCleanSingleLineText(v), 'Credit must be clean, single-line text');
const sha = z.string().regex(/^[a-f0-9]{64}$/);
export const FINAL_REVIEW_SCHEMA = 'aimvs-final-review/v1';
const reviewerSchema = z.object({
	role: z.enum(['operator', 'curator']),
	reviewerName: z.string().trim().min(1).max(120),
	decision: z.enum(['pending', 'approved', 'needs_work']),
	note: z.string().max(2000).default(''),
	decidedAt: z.string().datetime().nullable().optional()
});
export const finalReviewSchema = z.object({
	schemaVersion: z.literal(1),
	operator: reviewerSchema,
	curator: reviewerSchema,
	holdResolutions: z
		.array(
			z.object({
				clipId: z.string().min(1),
				reason: z.string().min(1),
				resolvedBy: z.enum(['operator', 'curator']),
				note: z.string().max(2000).default(''),
				resolvedAt: z.string().datetime()
			})
		)
		.default([]),
	audioMastering: z.object({
		loudnessNormalize: z.boolean().default(true),
		targetLufs: z.number().min(-30).max(-9).default(-14),
		targetStandard: z.enum(['streaming', 'broadcast-tv']).default('streaming'),
		truePeakDbtp: z.number().min(-6).max(0).default(-2),
		encoder: z.enum(['mac-hardware-h264', 'software-h264', 'prores']).default('mac-hardware-h264')
	}),
	overlays: z.object({
		mode: z.enum(['preserve-source', 'add-labels']).default('preserve-source'),
		position: z.enum(['bottom-left', 'center', 'bottom-right', 'top-left']).default('bottom-left'),
		showPremiere: z.boolean().default(true)
	}),
	playlist: z.object({
		title: z.string().trim().min(1).max(200),
		description: z.string().max(2000).default(''),
		genre: z.string().max(80).default('AI Music Video'),
		publishToBroadcaster: z.boolean().default(false),
		channelId: z.string().max(200).optional(),
		broadcasterDid: z.string().max(300).optional()
	}),
	notes: z.string().max(4000).default('')
}).superRefine((review, ctx) => {
	for (const role of ['operator', 'curator'] as const) {
		if (review[role].decision === 'approved' && !review[role].decidedAt) {
			ctx.addIssue({
				code: 'custom',
				path: [role, 'decidedAt'],
				message: 'An approval requires a decision timestamp.'
			});
		}
	}
});
export type FinalReview = z.infer<typeof finalReviewSchema>;
export type FinalReviewApproval = z.infer<typeof reviewerSchema>;
export const compilationClipSchema = z
	.object({
		id: z.string().min(1),
		contentDid: z.string().min(1),
		title: credit,
		artist: optionalCredit.default(''),
		creatorDid: z.string().min(1),
		handle: z
			.string()
			.max(160)
			.refine(
				(v) => v === '' || /^X: @[A-Za-z0-9_]{1,15}$/.test(v),
				'Use X: @handle or leave blank for review'
			)
			.default(''),
		xHandle: z
			.string()
			.max(160)
			.refine(
				(v) => v === '' || /^@?[A-Za-z0-9_]{1,15}$/.test(v),
				'Use @handle or leave blank'
			)
			.optional(),
		originAttribution: originAttributionSchema.nullable().optional(),
		custodianName: z.string().max(160).nullable().optional(),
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
	.passthrough()
	.superRefine((clip, ctx) => {
		const hasOrigin = clip.originAttribution !== undefined && clip.originAttribution !== null;
		if (hasOrigin) {
			const res = validateOriginAttribution(clip.originAttribution);
			if (!res.ok) {
				ctx.addIssue({
					code: 'custom',
					path: ['originAttribution'],
					message: res.error
				});
			}
		} else if (clip.artist.trim().length === 0) {
			ctx.addIssue({
				code: 'custom',
				path: ['artist'],
				message: 'Artist is required when originAttribution is omitted'
			});
		}
	});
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
					duckMusic: z.boolean().optional(),
					// Custody digest recorded when the track is first saved. The
					// finalize gate refuses an audio source whose digest was never
					// recorded, so existence alone can never pass.
					sourceSha256: sha.optional()
				})
				.passthrough()
		),
		encoder: z.enum(['mac-hardware-h264', 'software-h264', 'prores']),
		loudnessNormalize: z.boolean(),
		brandingPolicy: z.literal('preserve-source'),
		note: z.string(),
		finalReview: finalReviewSchema.optional()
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
/**
 * Records custody digests for newly saved audio tracks. The draft module is
 * shared with the browser, so the caller injects the file digest reader (the
 * server save path passes its sha256 file helper). An already-recorded digest
 * is custody evidence and is never overwritten by a later save.
 */
export async function recordAudioSourceDigests(
	draft: CompilationDraft,
	readDigest: (path: string) => Promise<string>
): Promise<CompilationDraft> {
	if (draft.audioTracks.length === 0) return draft;
	let changed = false;
	const audioTracks = await Promise.all(
		draft.audioTracks.map(async (track) => {
			if (track.sourceSha256 !== undefined) return track;
			const digest = await readDigest(track.filePath);
			if (!/^[a-f0-9]{64}$/u.test(digest)) {
				throw new Error(`audio_source_digest_invalid:${track.id}`);
			}
			changed = true;
			return { ...track, sourceSha256: digest };
		})
	);
	return changed ? { ...draft, audioTracks } : draft;
}

export function compilationDuration(draft: Pick<CompilationDraft, 'clips'>): number {
	return draft.clips.reduce(
		(sum, c, i) =>
			sum +
			c.durationSeconds -
			(i < draft.clips.length - 1 ? (c.transitionToNext?.durationSeconds ?? 0) : 0),
		0
	);
}
