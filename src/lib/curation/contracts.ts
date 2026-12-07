// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

/**
 * Video curation contracts.
 *
 * `CurationItem` is the read model the curation page filters, searches and
 * orders. `CurationSequence` is the durable order document; its `revision`
 * field is the optimistic-concurrency fence every save must present.
 */

export const CURATION_SAFETY_STATES = ['clear', 'needs_review', 'blocked', 'unknown'] as const;
export type CurationSafety = (typeof CURATION_SAFETY_STATES)[number];

export const CURATION_SORTS = ['recent', 'title', 'artist', 'duration', 'safety'] as const;
export type CurationSort = (typeof CURATION_SORTS)[number];

export const CURATION_DIRECTIONS = ['asc', 'desc'] as const;
export type CurationDirection = (typeof CURATION_DIRECTIONS)[number];

export const CURATION_SEQUENCE_ID_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/u;
export const CURATION_SEQUENCE_MAX_ITEMS = 10_000;
export const CURATION_ITEM_MAX_TAGS = 64;

const isoDateTime = z
	.string()
	.trim()
	.refine((value) => !Number.isNaN(Date.parse(value)), {
		message: 'Expected an ISO-8601 timestamp'
	});

const optionalText = (max: number) => z.string().trim().min(1).max(max).optional();

export const curationSafetySchema = z.enum(CURATION_SAFETY_STATES);

export const curationItemSchema = z.object({
	id: z.string().trim().min(1).max(200),
	path: z.string().min(1),
	title: z.string().trim().min(1).max(500),
	artist: z.string().trim().min(1).max(300),
	label: optionalText(300),
	platform: optionalText(120),
	genre: optionalText(120),
	durationSeconds: z.number().finite().min(0),
	width: z.number().int().min(0),
	height: z.number().int().min(0),
	fps: z.number().finite().min(0),
	sha256: z
		.string()
		.regex(/^[a-f0-9]{64}$/u, { message: 'Expected a lowercase hex sha256 digest' })
		.optional(),
	safety: curationSafetySchema.optional(),
	branding: optionalText(300),
	createdAt: isoDateTime,
	tags: z.array(z.string().trim().min(1).max(80)).max(CURATION_ITEM_MAX_TAGS).optional()
});

export type CurationItem = z.infer<typeof curationItemSchema>;

export const curationQuerySchema = z.object({
	q: z.string().trim().max(300).optional(),
	sort: z.enum(CURATION_SORTS).optional(),
	dir: z.enum(CURATION_DIRECTIONS).optional(),
	safety: curationSafetySchema.optional(),
	genre: z.string().trim().min(1).max(120).optional(),
	platform: z.string().trim().min(1).max(120).optional(),
	limit: z.number().int().min(0).max(10_000).optional(),
	offset: z.number().int().min(0).max(10_000_000).optional()
});

export type CurationQuery = z.infer<typeof curationQuerySchema>;

export const CURATION_SEQUENCE_SCHEMA_VERSION = 1 as const;

export const curationSequenceSchema = z.object({
	schemaVersion: z.literal(CURATION_SEQUENCE_SCHEMA_VERSION),
	id: z.string().regex(CURATION_SEQUENCE_ID_PATTERN, {
		message: 'Sequence id must be a lowercase slug (letters, digits, dash or underscore)'
	}),
	name: z.string().trim().min(1).max(300),
	items: z.array(z.string().min(1).max(200)).max(CURATION_SEQUENCE_MAX_ITEMS),
	revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
	updatedAt: isoDateTime
});

export type CurationSequence = z.infer<typeof curationSequenceSchema>;

/** The editable half of a sequence. `revision` and `updatedAt` are server-owned. */
export const curationSequenceDraftSchema = z.object({
	id: z.string().regex(CURATION_SEQUENCE_ID_PATTERN, {
		message: 'Sequence id must be a lowercase slug (letters, digits, dash or underscore)'
	}),
	name: z.string().trim().min(1).max(300),
	items: z.array(z.string().min(1).max(200)).max(CURATION_SEQUENCE_MAX_ITEMS)
});

export type CurationSequenceDraft = z.infer<typeof curationSequenceDraftSchema>;

export const curationSequenceSaveRequestSchema = z.object({
	expectedRevision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
	sequence: curationSequenceDraftSchema
});

export type CurationSequenceSaveRequest = z.infer<typeof curationSequenceSaveRequestSchema>;
