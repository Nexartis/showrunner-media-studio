// SPDX-License-Identifier: MIT
/**
 * Video DID binding — Media Studio twin of the Registry contract.
 *
 * OWNER: `Nexartis/ocmeregistry-com` →
 * `src/lib/services/did/video-did-binding.ts`. This file is a generated twin:
 * a change there MUST be copied here in the same wave (generated-twin law) and
 * the golden digest test must stay green in both repos.
 *
 * A record binds, at a known revision, the video's bytes (sha256), human
 * identity (title / artist / label / duration), provenance, and split-sheet
 * allocations. When both the content DID and its creator DID are known the
 * record is `bound` and projects to the Registry `VideoDidDocument`; before
 * that it is `pending` and can never be presented as a final DID document.
 *
 * The digest is a persisted identity byte: canonicalization and the golden
 * `sha256:0fc6ceb1…` fixture are frozen. Do not swap in JCS.
 */

import { z } from 'zod';
import {
	areWebvhDidsEquivalent,
	isCanonicalContentDid,
	isCanonicalCreatorDid
} from './ocme-did.ts';

export const VIDEO_DID_BINDING_SCHEMA = 'ocme-video-did-binding/v1';
export const VIDEO_DID_BINDING_RECORD_SCHEMA = 'ocme-video-did-binding-record/v1';
export const VIDEO_DID_DOCUMENT_CONTEXT = [
	'https://www.w3.org/ns/did/v1',
	'https://w3id.org/security/v1'
] as const;
export const SPLIT_PERCENT_TOTAL_TOLERANCE = 0.0001;
/** Legacy Registry integer shares sum to 100; extended basis-point sheets sum to 10,000. */
export const REGISTRY_INTEGER_SHARE_TOTAL = 100;
export const VALID_VIDEO_SHARE_SCALES = [100, 10_000] as const;
export type VideoShareScale = (typeof VALID_VIDEO_SHARE_SCALES)[number];
export const MAX_REGISTRY_INTEGER_SHARE_TOTAL = 10_000;
export const DURATION_TOLERANCE_SECONDS = 1;

const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/;

export const videoDidSha256Schema = z.string().regex(/^[a-f0-9]{64}$/);

const allocationSchema = z.object({
	creatorDid: z.string().min(1),
	creatorName: z.string().min(1),
	creatorEmail: z.string().email().optional(),
	roles: z.array(z.string().min(1)).min(1),
	integerShare: z.number().int().min(0).max(MAX_REGISTRY_INTEGER_SHARE_TOTAL),
	percent: z.number().finite().min(0).max(100)
});

const provenanceSchema = z.object({
	pipeline: z.string().min(1),
	originApp: z.string().min(1).optional(),
	source: z.enum(['curation_analysis', 'render', 'upload', 'import']),
	generatedBy: z.string().min(1),
	generatedAt: z.iso.datetime(),
	analysisSha256: videoDidSha256Schema.optional(),
	sourceSha256s: z.array(videoDidSha256Schema).max(20_000).optional(),
	derivedFrom: z.string().min(1).nullable().optional(),
	mediaDid: z.string().min(1).nullable().optional()
});

const splitsSchema = z.object({
	splitSheetDid: z.string().min(1).nullable().optional(),
	shareScale: z.union([z.literal(100), z.literal(10_000)]).optional(),
	totalPercent: z.number().finite().min(0).max(100),
	totalIntegerShares: z.number().int().min(0).max(MAX_REGISTRY_INTEGER_SHARE_TOTAL),
	allocations: z.array(allocationSchema).min(1)
});

export const videoDidBindingBodySchema = z.object({
	schema: z.literal(VIDEO_DID_BINDING_SCHEMA),
	title: z.string().min(1),
	artist: z.string().min(1),
	label: z.string().min(1).optional(),
	durationSeconds: z.number().finite().positive(),
	sha256: videoDidSha256Schema,
	revision: z.number().int().min(1),
	boundAt: z.iso.datetime(),
	provenance: provenanceSchema,
	splits: splitsSchema
});

const didProofEntrySchema = z.record(z.string(), z.unknown());

export const videoDidDocumentSchema = z.object({
	'@context': z.array(z.string().min(1)).min(1),
	id: z.string().min(1),
	controller: z.string().min(1),
	alsoKnownAs: z.array(z.string().min(1)).optional(),
	/** Single DataIntegrityProof or Lane PQ-H hybrid proof array (`[eddsa-jcs-2022, ocme-mldsa65-jcs-2026]`). */
	proof: z.union([didProofEntrySchema, z.array(didProofEntrySchema).min(1)]).optional(),
	videoBinding: videoDidBindingBodySchema,
	videoBindingDigest: z.string().regex(DIGEST_PATTERN)
});

export const videoDidBindingRecordSchema = z.object({
	schema: z.literal(VIDEO_DID_BINDING_RECORD_SCHEMA),
	contract: z.literal(VIDEO_DID_BINDING_SCHEMA),
	subject: z.object({
		draftDid: z.string().min(1),
		sha256: videoDidSha256Schema,
		contentDid: z.string().min(1).nullable(),
		creatorDid: z.string().min(1).nullable(),
		mediaDid: z.string().min(1).nullable().optional()
	}),
	bindingState: z.enum(['pending', 'bound']),
	binding: videoDidBindingBodySchema,
	bindingDigest: z.string().regex(DIGEST_PATTERN)
});

export type VideoDidAllocation = z.infer<typeof allocationSchema>;
export type VideoDidProvenance = z.infer<typeof provenanceSchema>;
export type VideoDidSplits = z.infer<typeof splitsSchema>;
export type VideoDidBindingBody = z.infer<typeof videoDidBindingBodySchema>;
export type VideoDidDocument = z.infer<typeof videoDidDocumentSchema>;
export type VideoDidBindingRecord = z.infer<typeof videoDidBindingRecordSchema>;

export const VIDEO_DID_REFUSAL_CODES = [
	'did_doc_missing',
	'did_doc_invalid',
	'did_doc_sha_mismatch',
	'did_doc_split_mismatch',
	'did_doc_stale_revision',
	'did_doc_digest_mismatch',
	'did_doc_creator_mismatch',
	'did_doc_identity_mismatch',
	'did_doc_duration_mismatch',
	'did_doc_unbound'
] as const;
export type VideoDidRefusalCode = (typeof VIDEO_DID_REFUSAL_CODES)[number];

export interface VideoDidRefusal {
	code: VideoDidRefusalCode;
	message: string;
	details?: Record<string, unknown>;
}

export class VideoDidBindingError extends Error {
	readonly refusals: VideoDidRefusal[];

	constructor(refusals: VideoDidRefusal | VideoDidRefusal[]) {
		const all = Array.isArray(refusals) ? refusals : [refusals];
		super(all.map((refusal) => `${refusal.code}: ${refusal.message}`).join('; '));
		this.name = 'VideoDidBindingError';
		this.refusals = all;
	}

	get code(): VideoDidRefusalCode {
		return this.refusals[0]?.code ?? 'did_doc_invalid';
	}
}

export function canonicalBindingJson(value: unknown): string {
	if (value === undefined) return 'null';
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map((item) => canonicalBindingJson(item)).join(',')}]`;
	const record = value as Record<string, unknown>;
	return `{${Object.keys(record)
		.sort()
		.filter((key) => record[key] !== undefined)
		.map((key) => `${JSON.stringify(key)}:${canonicalBindingJson(record[key])}`)
		.join(',')}}`;
}

async function sha256Hex(input: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(input));
	return Array.from(new Uint8Array(digest))
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
}

export async function computeVideoBindingDigest(body: VideoDidBindingBody): Promise<string> {
	return `sha256:${await sha256Hex(canonicalBindingJson(body))}`;
}

/** The Media Studio provisional creator key for a not-yet-registered creator. */
export function provisionalCreatorDid(creatorName: string): string {
	const slug = creatorName
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return `urn:ocme:creator:${slug || 'unknown'}`;
}

function isContentDid(did: string): boolean {
	return isCanonicalContentDid(did);
}

function isCreatorDid(did: string): boolean {
	return isCanonicalCreatorDid(did);
}

function roundPercent(value: number): number {
	return Math.round(value * 10_000) / 10_000;
}

export interface BuildVideoDidBindingRecordInput {
	draftDid: string;
	sha256: string;
	contentDid?: string | null;
	creatorDid?: string | null;
	mediaDid?: string | null;
	title: string;
	artist: string;
	label?: string;
	durationSeconds: number;
	revision: number;
	boundAt: string;
	provenance: VideoDidProvenance;
	splitSheetDid?: string | null;
	shareScale?: VideoShareScale;
	allocations: Array<{
		creatorDid?: string | null;
		creatorName: string;
		creatorEmail?: string;
		roles: string[];
		integerShare: number;
		percent: number;
	}>;
}

/**
 * Build a binding record at the moment the content sha256 is known.
 * Provisional creator keys are deterministic from the name so a later real DID
 * is a revision bump, never a different allocation set.
 */
export async function buildVideoDidBindingRecord(
	input: BuildVideoDidBindingRecordInput
): Promise<VideoDidBindingRecord> {
	const contentDid = input.contentDid?.trim() || null;
	const creatorDid = input.creatorDid?.trim() || null;
	if (contentDid !== null && !isContentDid(contentDid)) {
		throw new VideoDidBindingError({
			code: 'did_doc_invalid',
			message: 'A supplied content DID must be a did:webvh content DID',
			details: { contentDid }
		});
	}
	if (creatorDid !== null && !isCreatorDid(creatorDid)) {
		throw new VideoDidBindingError({
			code: 'did_doc_creator_mismatch',
			message: 'A supplied creator DID must be a did:webvh creator DID',
			details: { creatorDid }
		});
	}

	const allocations = input.allocations.map((allocation) => ({
		creatorDid: allocation.creatorDid?.trim() || provisionalCreatorDid(allocation.creatorName),
		creatorName: allocation.creatorName.trim(),
		...(allocation.creatorEmail === undefined
			? {}
			: { creatorEmail: allocation.creatorEmail.trim().toLowerCase() }),
		roles: allocation.roles.map((role) => role.trim()).filter(Boolean),
		integerShare: allocation.integerShare,
		percent: allocation.percent
	}));
	const integerTotal = allocations.reduce((sum, allocation) => sum + allocation.integerShare, 0);
	const expectedIntegerTotal: VideoShareScale =
		input.shareScale ?? (integerTotal === 10_000 ? 10_000 : REGISTRY_INTEGER_SHARE_TOTAL);
	if (
		!(VALID_VIDEO_SHARE_SCALES as readonly number[]).includes(expectedIntegerTotal) ||
		integerTotal !== expectedIntegerTotal
	) {
		throw new VideoDidBindingError({
			code: 'did_doc_split_mismatch',
			message: `Registry integer shares must sum to ${expectedIntegerTotal}`,
			details: { expected: expectedIntegerTotal, actual: integerTotal }
		});
	}
	const percentTotal = roundPercent(
		allocations.reduce((sum, allocation) => sum + allocation.percent, 0)
	);
	if (Math.abs(percentTotal - 100) > SPLIT_PERCENT_TOTAL_TOLERANCE) {
		throw new VideoDidBindingError({
			code: 'did_doc_split_mismatch',
			message: 'Allocation percentages must sum to 100 within the split-sheet tolerance',
			details: {
				expected: 100,
				actual: percentTotal,
				tolerance: SPLIT_PERCENT_TOTAL_TOLERANCE
			}
		});
	}

	const binding = videoDidBindingBodySchema.parse({
		schema: VIDEO_DID_BINDING_SCHEMA,
		title: input.title,
		artist: input.artist,
		...(input.label === undefined || input.label.trim() === ''
			? {}
			: { label: input.label.trim() }),
		durationSeconds: input.durationSeconds,
		sha256: input.sha256,
		revision: input.revision,
		boundAt: input.boundAt,
		provenance: input.provenance,
		splits: {
			...(input.splitSheetDid === undefined || input.splitSheetDid === null
				? {}
				: { splitSheetDid: input.splitSheetDid }),
			...(expectedIntegerTotal === 10_000 ? { shareScale: 10_000 as const } : {}),
			totalPercent: percentTotal,
			totalIntegerShares: integerTotal,
			allocations
		}
	});

	return videoDidBindingRecordSchema.parse({
		schema: VIDEO_DID_BINDING_RECORD_SCHEMA,
		contract: VIDEO_DID_BINDING_SCHEMA,
		subject: {
			draftDid: input.draftDid,
			sha256: input.sha256,
			contentDid,
			creatorDid,
			...(input.mediaDid === undefined || input.mediaDid === null
				? {}
				: { mediaDid: input.mediaDid })
		},
		bindingState: contentDid !== null && creatorDid !== null ? 'bound' : 'pending',
		binding,
		bindingDigest: await computeVideoBindingDigest(binding)
	});
}

/** Project a bound record to the Registry DID document; pending records refuse. */
export function toVideoDidDocument(record: VideoDidBindingRecord): VideoDidDocument {
	if (record.bindingState !== 'bound' || !record.subject.contentDid || !record.subject.creatorDid) {
		throw new VideoDidBindingError({
			code: 'did_doc_unbound',
			message: 'The record has no content DID and creator DID; it is not a final DID document',
			details: { draftDid: record.subject.draftDid }
		});
	}
	return {
		'@context': [...VIDEO_DID_DOCUMENT_CONTEXT],
		id: record.subject.contentDid,
		controller: record.subject.creatorDid,
		...(record.subject.mediaDid ? { alsoKnownAs: [record.subject.mediaDid] } : {}),
		videoBinding: record.binding,
		videoBindingDigest: record.bindingDigest
	};
}

export function splitAllocationSignature(splits: VideoDidSplits): string {
	return canonicalBindingJson({
		totalPercent: roundPercent(splits.totalPercent),
		totalIntegerShares: splits.totalIntegerShares,
		allocations: splits.allocations
			.map((allocation) => ({
				creatorDid: allocation.creatorDid.trim(),
				creatorName: allocation.creatorName.trim(),
				...(allocation.creatorEmail === undefined
					? {}
					: { creatorEmail: allocation.creatorEmail.trim().toLowerCase() }),
				roles: [...allocation.roles]
					.map((role) => role.trim())
					.filter(Boolean)
					.sort(),
				integerShare: allocation.integerShare,
				percent: roundPercent(allocation.percent)
			}))
			.sort((left, right) => canonicalBindingJson(left).localeCompare(canonicalBindingJson(right)))
	});
}

export interface ExpectedVideoBinding {
	sha256?: string;
	creatorDid?: string;
	contentDid?: string;
	revision?: number;
	splits?: VideoDidSplits;
	analysisSha256?: string;
	requireBound?: boolean;
}

/** Verify a binding record against what the pipeline actually holds. */
export async function verifyVideoDidBindingRecord(
	record: unknown,
	expected: ExpectedVideoBinding = {}
): Promise<VideoDidRefusal[]> {
	const parsed = videoDidBindingRecordSchema.safeParse(record);
	if (!parsed.success) {
		return [
			{
				code: 'did_doc_invalid',
				message: 'The record does not match the video DID binding contract',
				details: { issues: parsed.error.issues.map((issue) => issue.path.join('.')) }
			}
		];
	}
	const value = parsed.data;
	const refusals: VideoDidRefusal[] = [];

	const recomputed = await computeVideoBindingDigest(value.binding);
	if (recomputed !== value.bindingDigest) {
		refusals.push({
			code: 'did_doc_digest_mismatch',
			message: 'The binding digest does not match the binding bytes',
			details: { declared: value.bindingDigest, recomputed }
		});
	}
	if (value.binding.sha256 !== value.subject.sha256) {
		refusals.push({
			code: 'did_doc_sha_mismatch',
			message: 'The binding sha256 disagrees with the record subject',
			details: { subject: value.subject.sha256, binding: value.binding.sha256 }
		});
	}
	if (value.bindingState === 'bound' && (!value.subject.contentDid || !value.subject.creatorDid)) {
		refusals.push({
			code: 'did_doc_unbound',
			message: 'A bound record must carry both a content DID and a creator DID'
		});
	}
	if (expected.requireBound === true && value.bindingState !== 'bound') {
		refusals.push({
			code: 'did_doc_unbound',
			message: 'The pipeline step requires a bound DID document',
			details: { draftDid: value.subject.draftDid }
		});
	}

	const binding = value.binding;
	if (
		expected.contentDid !== undefined &&
		!areWebvhDidsEquivalent(expected.contentDid, value.subject.contentDid)
	) {
		refusals.push({
			code: 'did_doc_identity_mismatch',
			message: 'The record content DID is not the expected content DID',
			details: { expected: expected.contentDid, actual: value.subject.contentDid }
		});
	}
	if (
		expected.creatorDid !== undefined &&
		!areWebvhDidsEquivalent(expected.creatorDid, value.subject.creatorDid)
	) {
		refusals.push({
			code: 'did_doc_creator_mismatch',
			message: 'The record creator DID is not the expected creator DID',
			details: { expected: expected.creatorDid, actual: value.subject.creatorDid }
		});
	}
	if (expected.sha256 !== undefined && expected.sha256 !== binding.sha256) {
		refusals.push({
			code: 'did_doc_sha_mismatch',
			message: 'The bound SHA-256 does not match the expected content digest',
			details: { expected: expected.sha256, actual: binding.sha256 }
		});
	}
	if (
		expected.analysisSha256 !== undefined &&
		expected.analysisSha256 !== binding.sha256 &&
		!(binding.provenance.sourceSha256s ?? []).includes(expected.analysisSha256)
	) {
		refusals.push({
			code: 'did_doc_sha_mismatch',
			message: 'The local analysis record digest is not bound by this record',
			details: {
				analysisSha256: expected.analysisSha256,
				bound: binding.sha256,
				provenanceSource: binding.provenance.sourceSha256s ?? []
			}
		});
	}
	if (expected.revision !== undefined && binding.revision < expected.revision) {
		refusals.push({
			code: 'did_doc_stale_revision',
			message: 'The binding revision is older than the expected revision',
			details: { expected: expected.revision, actual: binding.revision }
		});
	}
	if (expected.splits !== undefined) {
		if (splitAllocationSignature(expected.splits) !== splitAllocationSignature(binding.splits)) {
			refusals.push({
				code: 'did_doc_split_mismatch',
				message: 'The bound split sheet does not match the expected allocations',
				details: {
					expectedTotalIntegerShares: expected.splits.totalIntegerShares,
					actualTotalIntegerShares: binding.splits.totalIntegerShares,
					expectedTotalPercent: roundPercent(expected.splits.totalPercent),
					actualTotalPercent: roundPercent(binding.splits.totalPercent)
				}
			});
		}
	}
	const integerTotal = binding.splits.allocations.reduce(
		(sum, allocation) => sum + allocation.integerShare,
		0
	);
	const expectedScale: VideoShareScale =
		binding.splits.shareScale ??
		(binding.splits.totalIntegerShares === 10_000 ? 10_000 : REGISTRY_INTEGER_SHARE_TOTAL);
	if (integerTotal !== expectedScale || binding.splits.totalIntegerShares !== expectedScale) {
		refusals.push({
			code: 'did_doc_split_mismatch',
			message: 'The bound allocations do not sum to the Registry integer-share total',
			details: { expected: expectedScale, actual: integerTotal }
		});
	}
	return refusals;
}

export function didDocMissingRefusal(sha256: string): VideoDidRefusal {
	return {
		code: 'did_doc_missing',
		message: 'No video DID binding record exists for these bytes',
		details: { sha256 }
	};
}
