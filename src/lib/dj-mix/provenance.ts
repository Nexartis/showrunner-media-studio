// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const id = z.string().min(1).max(300);
const metadata = z
	.record(z.string(), z.unknown())
	.refine((value) => JSON.stringify(value).length <= 200000, 'Metadata exceeds size limit');
export const musicalContextSchema = z
	.object({
		versionId: id,
		sourceSha256: hash,
		arrangementReview: z
			.object({
				versionId: id,
				phrasesVerified: z.boolean(),
				introBars: z.number().int().min(0).max(4096),
				outroBars: z.number().int().min(0).max(4096)
			})
			.strict()
			.optional(),
		versionLineage: z
			.object({
				sourceVersionId: id.optional(),
				label: z.string().max(1000).optional(),
				kind: z.string().max(100).optional(),
				masteringStatus: z.string().max(100).optional(),
				settings: metadata.optional()
			})
			.strict()
			.optional(),
		warnings: z.array(z.string().max(1000)).max(16).default([])
	})
	.strict()
	.superRefine((value, context) => {
		if (value.arrangementReview && value.arrangementReview.versionId !== value.versionId)
			context.addIssue({
				code: 'custom',
				path: ['arrangementReview', 'versionId'],
				message: 'Arrangement review belongs to another audio version'
			});
	});
export type MusicalContext = z.infer<typeof musicalContextSchema>;

export const assetProvenanceRefSchema = z
	.object({
		id: z.string().regex(/^prov-[a-f0-9]{64}$/),
		sha256: hash,
		outputSha256: hash,
		kind: z.enum(['generation', 'frame-extraction', 'editorial-motion'])
	})
	.strict()
	.refine(
		(value) => value.id === 'prov-' + value.sha256,
		'Provenance identity must match its digest'
	);
export type AssetProvenanceRef = z.infer<typeof assetProvenanceRefSchema>;
const output = z
	.object({
		assetId: z.string().regex(/^asset-[a-f0-9]{64}$/),
		sha256: hash,
		byteLength: z.number().int().positive()
	})
	.strict();
const generation = z
	.object({
		jobId: id,
		provider: z.literal('comfy'),
		providerJobId: id.optional(),
		projectId: id,
		revision: z.number().int().nonnegative(),
		trackId: id,
		compiledDigest: hash,
		workflowId: id,
		workflowVersion: id,
		workflowSha256: hash,
		context: z.record(z.string(), z.unknown()),
		redactedPaths: z.array(z.string()).max(10000)
	})
	.strict();
const extraction = z
	.object({
		parentAssetId: z.string().regex(/^asset-[a-f0-9]{64}$/),
		parentSha256: hash,
		parentProvenanceRefs: z.array(assetProvenanceRefSchema).max(32).optional(),
		frameIndex: z.number().int().nonnegative(),
		timeSeconds: z.number().finite().nonnegative(),
		fps: z.number().finite().positive().optional(),
		operationDigest: hash,
		toolVersion: z.string().min(1).max(2000)
	})
	.strict();
const position = z.number().finite().min(0).max(1);
const zoom = z.number().finite().min(1).max(1.5);
export const editorialMotionSettingsSchema = z
	.object({
		frames: z.number().int().min(24).max(3600),
		fps: z.union([z.literal(24), z.literal(25), z.literal(30)]),
		width: z
			.number()
			.int()
			.min(64)
			.max(1920)
			.refine((value) => value % 2 === 0),
		height: z
			.number()
			.int()
			.min(64)
			.max(1080)
			.refine((value) => value % 2 === 0),
		movement: z
			.object({
				startZoom: zoom.default(1),
				endZoom: zoom.default(1.06),
				startX: position.default(0.5),
				endX: position.default(0.5),
				startY: position.default(0.5),
				endY: position.default(0.5)
			})
			.strict()
			.default({ startZoom: 1, endZoom: 1.06, startX: 0.5, endX: 0.5, startY: 0.5, endY: 0.5 }),
		sourceAttribution: z.string().trim().min(1).max(8000)
	})
	.strict();
const editorialMotion = editorialMotionSettingsSchema
	.extend({
		parentAssetId: z.string().regex(/^asset-[a-f0-9]{64}$/),
		parentSha256: hash,
		parentProvenanceRefs: z.array(assetProvenanceRefSchema).max(32).optional(),
		operationDigest: hash,
		toolVersion: z.string().min(1).max(2000)
	})
	.strict()
	.refine((value) => value.frames / value.fps <= 120, 'Motion is limited to 120 seconds');
export const assetProvenanceRecordSchema = z.discriminatedUnion('kind', [
	z
		.object({
			schema: z.literal('aimvs-dj-mix-provenance/v1'),
			kind: z.literal('generation'),
			output,
			generation
		})
		.strict(),
	z
		.object({
			schema: z.literal('aimvs-dj-mix-provenance/v1'),
			kind: z.literal('frame-extraction'),
			output,
			extraction
		})
		.strict(),
	z
		.object({
			schema: z.literal('aimvs-dj-mix-provenance/v1'),
			kind: z.literal('editorial-motion'),
			output,
			motion: editorialMotion
		})
		.strict()
]);
export type AssetProvenanceRecord = z.infer<typeof assetProvenanceRecordSchema>;
export interface GenerationProvenanceInput {
	assetId: string;
	jobId: string;
	providerJobId?: string;
	projectId: string;
	revision: number;
	trackId: string;
	compiledDigest: string;
	workflowId: string;
	workflowVersion: string;
	workflowSha256: string;
	context: { compiled: unknown; input: unknown; workflowGraph: unknown };
}
export interface FrameExtractionProvenanceInput {
	assetId: string;
	parentAssetId: string;
	parentSha256: string;
	frameIndex: number;
	timeSeconds: number;
	fps?: number;
	operationDigest: string;
	toolVersion: string;
}

export type EditorialMotionProvenanceInput = Omit<
	z.infer<typeof editorialMotion>,
	'parentProvenanceRefs'
> & { assetId: string };
