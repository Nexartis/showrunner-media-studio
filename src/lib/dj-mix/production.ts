// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
import { assetProvenanceRefSchema } from './provenance.ts';

const seconds = z.number().finite().min(0);
const id = z.string().trim().min(1).max(80);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const coordinate = z.number().finite().min(-2).max(3);
const color = z.string().regex(/^#[a-fA-F0-9]{6}$/);
export const productionClockSchema = z.enum(['recording', 'program']);
const keyframe = z.object({ timeSeconds: seconds, x: coordinate, y: coordinate }).strict();
const timed = {
	id,
	clock: productionClockSchema.default('recording'),
	startSeconds: seconds,
	endSeconds: z.number().finite().positive(),
	fadeInSeconds: seconds.max(30).default(0),
	fadeOutSeconds: seconds.max(30).default(0)
};
const source = {
	filePath: z
		.string()
		.min(1)
		.max(4096)
		.refine((path) => !path.includes('\0'), 'Invalid media path'),
	sha256: hash,
	byteLength: z.number().int().positive(),
	sourceDurationSeconds: z.number().finite().positive(),
	inSeconds: seconds.default(0)
};
export const productionVideoClipSchema = z
	.object({
		...timed,
		...source,
		sourceDurationSeconds: z.number().finite().positive().optional(),
		kind: z.enum(['image', 'video']),
		fit: z.enum(['contain', 'cover']).default('contain'),
		loop: z.boolean().default(false),
		x: coordinate.default(0.5),
		y: coordinate.default(0.5),
		width: z.number().finite().min(0.01).max(2).default(1),
		height: z.number().finite().min(0.01).max(2).default(1),
		opacity: z.number().finite().min(0).max(1).default(1),
		keyframes: z.array(keyframe).max(64).default([]),
		provenanceRefs: z.array(assetProvenanceRefSchema).max(32).optional()
	})
	.strict()
	.superRefine((clip, context) => {
		clip.provenanceRefs?.forEach((ref, index) => {
			if (ref.outputSha256 !== clip.sha256)
				context.addIssue({
					code: 'custom',
					path: ['provenanceRefs', index, 'outputSha256'],
					message: 'Provenance must bind to this clip’s exact asset SHA256'
				});
		});
	});
export const productionAudioClipSchema = z
	.object({
		...timed,
		...source,
		gainDb: z.number().finite().min(-60).max(12).default(0),
		duckRecordingDb: z.number().finite().min(-60).max(0).default(0),
		duckAttackSeconds: seconds.max(5).default(0.1),
		duckReleaseSeconds: seconds.max(5).default(0.2)
	})
	.strict();
export const productionTextSchema = z
	.object({
		...timed,
		text: z.string().trim().min(1).max(8000),
		role: z.enum(['label', 'callout', 'credit']).default('label'),
		x: coordinate.default(0.5),
		y: coordinate.default(0.5),
		fontSize: z.number().int().min(12).max(240).default(48),
		color: color.default('#ffffff'),
		opacity: z.number().finite().min(0).max(1).default(1),
		keyframes: z.array(keyframe).max(64).default([])
	})
	.strict();
export const productionLyricSchema = z
	.object({
		id,
		trackId: id,
		sourceVersionId: z.string().min(1).max(300),
		sourceSha256: hash,
		snapshotSha256: hash,
		startSeconds: seconds,
		endSeconds: z.number().finite().positive(),
		sourceLanguage: z.enum(['es', 'en']),
		sourceText: z.string().trim().min(1).max(4000),
		translationLanguage: z.enum(['es', 'en']),
		translatedText: z.string().trim().min(1).max(4000),
		// Confirmed means both performed line timing and authored translation were reviewed.
		review: z.enum(['candidate', 'confirmed']).default('candidate')
	})
	.strict()
	.refine((line) => line.sourceLanguage !== line.translationLanguage, {
		message: 'A bilingual line requires different source and translation languages',
		path: ['translationLanguage']
	});
export const productionDesignContextSchema = z
	.object({
		universe: z.string().max(4000).default(''),
		tone: z.string().max(2000).default(''),
		visualStyle: z.string().max(4000).default(''),
		continuity: z.string().max(4000).default(''),
		characters: z
			.array(
				z
					.object({ name: z.string().trim().min(1).max(200), description: z.string().max(2000) })
					.strict()
			)
			.max(32)
			.default([]),
		motifs: z.array(z.string().trim().min(1).max(500)).max(32).default([]),
		avoid: z.array(z.string().trim().min(1).max(500)).max(32).default([]),
		lyricApproach: z.enum(['motif-led', 'literal']).default('motif-led'),
		generationRoute: z
			.object({
				provider: z.enum(['unselected', 'aethr', 'fal', 'comfy']).default('unselected'),
				accountRef: z.string().max(200).default(''),
				modelId: z.string().max(300).default(''),
				workflowId: z.string().max(300).default('')
			})
			.strict()
			.default({ provider: 'unselected', accountRef: '', modelId: '', workflowId: '' }),
		references: z
			.array(
				z
					.object({
						assetId: z.string().regex(/^asset-[a-f0-9]{64}$/),
						sha256: hash,
						role: z.enum(['character', 'style', 'environment', 'community', 'branding']),
						note: z.string().max(2000).default(''),
						selected: z.boolean().default(false)
					})
					.strict()
					.refine(
						(ref) => ref.assetId === 'asset-' + ref.sha256,
						'Reference asset id must bind its exact hash'
					)
			)
			.max(32)
			.default([]),
		chapterIntentions: z
			.array(
				z
					.object({
						trackId: id,
						intention: z.string().max(4000),
						review: z.enum(['candidate', 'confirmed']).default('candidate')
					})
					.strict()
			)
			.max(500)
			.default([]),
		review: z.enum(['candidate', 'confirmed']).default('candidate')
	})
	.strict();
export type ProductionDesignContext = z.infer<typeof productionDesignContextSchema>;
export function createProductionDesignContext(): ProductionDesignContext {
	return productionDesignContextSchema.parse({});
}
export const productionTransitionTreatments = [
	'cut',
	'match-cut',
	'dissolve',
	'diffusion-bridge',
	'fade-through'
] as const;
const productionAnnotationSchema = z
	.object({
		id,
		kind: z.enum(['note', 'mood', 'transition', 'performance']),
		clock: productionClockSchema.default('recording'),
		startSeconds: seconds,
		endSeconds: z.number().finite().positive().optional(),
		text: z.string().trim().min(1).max(4000),
		review: z.enum(['candidate', 'confirmed']).default('candidate'),
		transitionIntent: z
			.object({
				binding: z.string().min(1).max(2048),
				treatment: z.enum(productionTransitionTreatments)
			})
			.strict()
			.optional()
	})
	.strict()
	.refine(
		(note) =>
			!note.transitionIntent ||
			(note.kind === 'transition' && note.clock === 'program' && note.endSeconds === undefined),
		{
			path: ['transitionIntent'],
			message: 'A transition decision must identify a program-clock point'
		}
	);
export const djMixProductionSchema = z
	.object({
		sourceSha256: hash,
		program: z
			.object({
				prerollSeconds: seconds.max(300).default(0),
				postrollSeconds: seconds.max(300).default(0)
			})
			.strict()
			.default({ prerollSeconds: 0, postrollSeconds: 0 }),
		videoLayers: z
			.array(
				z
					.object({
						id,
						name: z.string().trim().min(1).max(200),
						enabled: z.boolean().default(true),
						clips: z.array(productionVideoClipSchema).max(128).default([])
					})
					.strict()
			)
			.max(8)
			.default([]),
		audioLayers: z
			.array(
				z
					.object({
						id,
						name: z.string().trim().min(1).max(200),
						enabled: z.boolean().default(true),
						clips: z.array(productionAudioClipSchema).max(128).default([])
					})
					.strict()
			)
			.max(8)
			.default([]),
		textOverlays: z.array(productionTextSchema).max(128).default([]),
		lyrics: z.array(productionLyricSchema).max(2048).default([]),
		lyricsEnabled: z.boolean().default(true),
		designContext: productionDesignContextSchema.optional(),
		annotations: z.array(productionAnnotationSchema).max(4096).default([])
	})
	.strict();
export type DjMixProduction = z.infer<typeof djMixProductionSchema>;
export type ProductionVideoClip = z.infer<typeof productionVideoClipSchema>;
export type ProductionAudioClip = z.infer<typeof productionAudioClipSchema>;
export type ProductionText = z.infer<typeof productionTextSchema>;
export type ProductionLyric = z.infer<typeof productionLyricSchema>;
export type ProductionClock = z.infer<typeof productionClockSchema>;

/** Conservative geometry shared by picture coverage and transition review. */
export function isOpaqueFullFrameProductionClip(clip: ProductionVideoClip): boolean {
	const coversFrame = ({ x, y }: Pick<ProductionVideoClip, 'x' | 'y'>) =>
		Math.abs(x - 0.5) <= (clip.width - 1) / 2 && Math.abs(y - 0.5) <= (clip.height - 1) / 2;
	return (
		clip.fit === 'cover' &&
		clip.width >= 1 &&
		clip.height >= 1 &&
		clip.opacity === 1 &&
		coversFrame(clip) &&
		clip.keyframes.every(coversFrame)
	);
}

export interface ProductionContext {
	audio: {
		sources: Array<{ sha256: string; durationSeconds: number; startOffsetSeconds: number }>;
	};
	tracks: Array<{
		id: string;
		libraryTrackRef?: {
			versionId: string;
			sourceSha256: string;
			snapshotSha256: string;
			snapshot: { lyrics: string };
		};
	}>;
}
/** Source-relative annotations never change; only compiled program positions include preroll. */
export function productionProgramSeconds(
	production: DjMixProduction,
	timeSeconds: number,
	clock: ProductionClock = 'recording'
): number {
	return timeSeconds + (clock === 'recording' ? production.program.prerollSeconds : 0);
}
export function productionDuration(
	production: DjMixProduction | undefined,
	recordingDuration: number
): number {
	return (
		recordingDuration +
		(production?.program.prerollSeconds ?? 0) +
		(production?.program.postrollSeconds ?? 0)
	);
}
export function createDjMixProduction(sourceSha256: string): DjMixProduction {
	return djMixProductionSchema.parse({ sourceSha256 });
}
export function productionRecordingSeconds(
	production: DjMixProduction,
	programSeconds: number
): number {
	return programSeconds - production.program.prerollSeconds;
}
/** Position keyframes are clip-relative; the same linear interpolation drives export. */
export function productionPosition(
	clip: {
		x: number;
		y: number;
		startSeconds: number;
		keyframes: Array<{ timeSeconds: number; x: number; y: number }>;
	},
	clockSeconds: number
) {
	const t = clockSeconds - clip.startSeconds;
	const points = clip.keyframes;
	if (!points.length) return { x: clip.x, y: clip.y };
	if (t <= points[0].timeSeconds) return { x: points[0].x, y: points[0].y };
	for (let i = 1; i < points.length; i++)
		if (t <= points[i].timeSeconds) {
			const a = points[i - 1],
				b = points[i],
				fraction = (t - a.timeSeconds) / (b.timeSeconds - a.timeSeconds);
			return { x: a.x + (b.x - a.x) * fraction, y: a.y + (b.y - a.y) * fraction };
		}
	return { x: points.at(-1)!.x, y: points.at(-1)!.y };
}
export function productionOpacity(
	clip: {
		startSeconds: number;
		endSeconds: number;
		opacity?: number;
		fadeInSeconds: number;
		fadeOutSeconds: number;
	},
	clockSeconds: number
): number {
	if (clockSeconds < clip.startSeconds || clockSeconds >= clip.endSeconds) return 0;
	const incoming = clip.fadeInSeconds
		? Math.min(1, (clockSeconds - clip.startSeconds) / clip.fadeInSeconds)
		: 1;
	const outgoing = clip.fadeOutSeconds
		? Math.min(1, (clip.endSeconds - clockSeconds) / clip.fadeOutSeconds)
		: 1;
	return (clip.opacity ?? 1) * Math.max(0, Math.min(incoming, outgoing));
}
export function productionDuckDb(production: DjMixProduction, programSeconds: number): number {
	let attenuation = 0;
	for (const layer of production.audioLayers)
		if (layer.enabled)
			for (const clip of layer.clips) {
				const start = productionProgramSeconds(production, clip.startSeconds, clip.clock),
					end = productionProgramSeconds(production, clip.endSeconds, clip.clock);
				if (
					programSeconds < start - clip.duckAttackSeconds ||
					programSeconds > end + clip.duckReleaseSeconds
				)
					continue;
				const fraction =
					programSeconds < start && clip.duckAttackSeconds
						? (programSeconds - start + clip.duckAttackSeconds) / clip.duckAttackSeconds
						: programSeconds > end && clip.duckReleaseSeconds
							? 1 - (programSeconds - end) / clip.duckReleaseSeconds
							: 1;
				attenuation = Math.min(attenuation, clip.duckRecordingDb * Math.max(0, fraction));
			}
	return attenuation === 0 ? 0 : attenuation;
}
export function productionIssues(
	production: DjMixProduction,
	context: ProductionContext,
	options: { verifyLyricBindings?: boolean; verifyChapterBindings?: boolean } = {}
): Array<{ path: (string | number)[]; message: string }> {
	const issues: Array<{ path: (string | number)[]; message: string }> = [];
	const add = (path: (string | number)[], message: string) => issues.push({ path, message });
	const recording = context.audio.sources[0];
	if (
		context.audio.sources.length !== 1 ||
		recording?.startOffsetSeconds !== 0 ||
		recording.sha256 !== production.sourceSha256
	)
		add(
			['sourceSha256'],
			'Production layers must bind the single unchanged recording at offset zero'
		);
	if (!recording) return issues;
	const programEnd = productionDuration(production, recording.durationSeconds);
	const ids = new Set<string>();
	function unique(value: string, path: (string | number)[]) {
		if (ids.has(value)) add(path, 'Duplicate production id');
		ids.add(value);
	}
	function timing(
		clip: {
			id: string;
			clock?: ProductionClock;
			startSeconds: number;
			endSeconds: number;
			fadeInSeconds?: number;
			fadeOutSeconds?: number;
			keyframes?: Array<{ timeSeconds: number }>;
		},
		path: (string | number)[]
	) {
		unique(clip.id, [...path, 'id']);
		const limit = clip.clock === 'program' ? programEnd : recording.durationSeconds;
		if (clip.endSeconds <= clip.startSeconds || clip.endSeconds > limit + 0.000001)
			add(path, 'Layer timing must be a positive range inside its declared clock');
		const duration = clip.endSeconds - clip.startSeconds;
		if ((clip.fadeInSeconds ?? 0) + (clip.fadeOutSeconds ?? 0) > duration)
			add(path, 'Fades must fit inside the clip');
		for (let i = 0; i < (clip.keyframes?.length ?? 0); i++) {
			const frame = clip.keyframes![i];
			if (
				frame.timeSeconds > duration ||
				(i > 0 && frame.timeSeconds <= clip.keyframes![i - 1].timeSeconds)
			)
				add([...path, 'keyframes', i], 'Keyframes must increase within the clip-relative duration');
		}
	}
	for (const type of ['videoLayers', 'audioLayers'] as const) {
		production[type].forEach((layer, li) => {
			unique(layer.id, [type, li, 'id']);
			layer.clips.forEach((clip, ci) => {
				const path = [type, li, 'clips', ci];
				timing(clip, path);
				const duration = clip.endSeconds - clip.startSeconds;
				if (type === 'audioLayers' || ('kind' in clip && clip.kind === 'video')) {
					if (
						clip.sourceDurationSeconds === undefined ||
						clip.inSeconds >= clip.sourceDurationSeconds ||
						(!('loop' in clip && clip.loop) &&
							clip.inSeconds + duration > clip.sourceDurationSeconds + 0.001)
					)
						add(path, 'Media range exceeds its admitted source; looping must be explicit');
				} else if (clip.inSeconds !== 0) add(path, 'Image in-point must be zero');
			});
		});
	}
	const intentionTracks = new Set<string>();
	(options.verifyChapterBindings === false
		? []
		: (production.designContext?.chapterIntentions ?? [])
	).forEach((item, index) => {
		if (
			!context.tracks.some((track) => track.id === item.trackId) ||
			intentionTracks.has(item.trackId)
		)
			add(
				['designContext', 'chapterIntentions', index],
				'Chapter intention must reference a unique known track'
			);
		intentionTracks.add(item.trackId);
	});
	production.textOverlays.forEach((item, index) => timing(item, ['textOverlays', index]));
	production.lyrics.forEach((line, index) => {
		timing(line, ['lyrics', index]);
		if (options.verifyLyricBindings === false) return;
		const ref = context.tracks.find((track) => track.id === line.trackId)?.libraryTrackRef;
		if (
			!ref ||
			ref.versionId !== line.sourceVersionId ||
			ref.sourceSha256 !== line.sourceSha256 ||
			ref.snapshotSha256 !== line.snapshotSha256
		)
			add(['lyrics', index], 'Lyrics must bind the exact linked music version and snapshot');
		else if (!ref.snapshot.lyrics.includes(line.sourceText))
			add(
				['lyrics', index, 'sourceText'],
				'Source lyric text is absent from the pinned music snapshot'
			);
	});
	production.annotations.forEach((item, index) => {
		unique(item.id, ['annotations', index, 'id']);
		const limit = item.clock === 'program' ? programEnd : recording.durationSeconds;
		if (
			item.startSeconds > limit ||
			(item.endSeconds !== undefined &&
				(item.endSeconds <= item.startSeconds || item.endSeconds > limit))
		)
			add(['annotations', index], 'Annotation must stay inside its declared clock');
	});
	return issues;
}
