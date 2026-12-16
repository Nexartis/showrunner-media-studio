// SPDX-License-Identifier: MIT
/**
 * DID document loader + curator correction merge.
 *
 * CONSUMER CONTRACT (U2 catalog, U1 editor, split-sheet gate)
 * ----------------------------------------------------------
 * The single binding is `ocme-video-did-binding/v1`: a content DID (`document.id`)
 * plus a creator DID (`document.controller`), the exact `sha256`, the
 * title/artist/label/duration, provenance and split-sheet allocations, sealed by
 * `videoBindingDigest`.
 *
 * - **U2 catalog** (`scripts/dj-sets-editor-init.mts`): call
 *   `loadDidDoc({ sha256, fetchFn })` once per content digest while enriching.
 *   Store `contentDid`, `creatorDid` and the display fields from
 *   `document.videoBinding` on the catalog row. `fetchFn` is the injected
 *   Registry seam (MARS-3 owns that transport); without a reachable Registry the
 *   catalog omits DID fields — it never fabricates a document or a binding.
 * - **U1 editor** (`scripts/dj-sets-editor-server.mjs` / `-init.mts`): render the
 *   drawer from the catalog's DID fields. On a curator save call
 *   `mergeCreatorCorrection(document, { creatorName, creatorDid })` and persist
 *   the returned document as a NEW revision. A `did_doc_correction_invalid`
 *   refusal keeps the form open and shows the offending field.
 * - **Split-sheet gate** (`src/lib/server/showrunner-delivery/did-gate.ts`):
 *   `ensureVideoBinding` re-verifies the same schema, digest, sha256, split
 *   signature and revision before the Showrunner transport. The loader validates
 *   a document with the same rules, so what the editor displays and what the gate
 *   accepts/refuses on export can never describe different bytes.
 *
 * Refusals are classified and loud: `did_doc_missing`, `did_doc_sha_mismatch`,
 * `did_doc_invalid`, and (corrections only) `did_doc_correction_invalid`.
 * No network here — the Registry fetch is an injected seam (`fetchFn`), and tests
 * inject a `fixture` or a `path`.
 */

import { readFile } from 'node:fs/promises';

import {
	computeVideoBindingDigest,
	toVideoDidDocument,
	VideoDidBindingError,
	videoDidBindingRecordSchema,
	videoDidDocumentSchema,
	type VideoDidDocument
} from './video-did-binding.ts';
import {
	areWebvhDidsEquivalent,
	isCanonicalContentDid,
	isCanonicalCreatorDid
} from './ocme-did.ts';

export type DidDocRefusalCode =
	| 'did_doc_missing'
	| 'did_doc_sha_mismatch'
	| 'did_doc_invalid'
	| 'did_doc_correction_invalid';

export class DidDocError extends Error {
	readonly code: DidDocRefusalCode;
	readonly details: Record<string, unknown>;

	constructor(code: DidDocRefusalCode, message: string, details: Record<string, unknown> = {}) {
		super(`${code}: ${message}`);
		this.name = 'DidDocError';
		this.code = code;
		this.details = details;
	}
}

export interface DidDocFetchRequest {
	contentId?: string;
	sha256?: string;
}

/** Registry seam. Return `null` for not-found; a thrown error is an operational failure. */
export type DidDocFetcher = (request: DidDocFetchRequest) => Promise<unknown>;

export interface LoadDidDocInput {
	contentId?: string;
	sha256?: string;
	/** Read a persisted document (or binding record) from disk. */
	path?: string;
	/** Injected Registry transport (MARS-3 owns it). */
	fetchFn?: DidDocFetcher;
	/** Test/offline injection — the document value itself. */
	fixture?: unknown;
}

export interface LoadedDidDoc {
	document: VideoDidDocument;
	contentDid: string;
	creatorDid: string;
	sha256: string;
	digest: string;
	source: 'fixture' | 'path' | 'fetch';
	path?: string;
}

export interface CreatorCorrection {
	creatorName?: string;
	creatorDid?: string;
}

const DID_PATTERN = /^did:[a-z0-9-]+:[^\s]+$/i;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

/** True for any syntactically valid `did:` identifier (used by the U1 correction form). */
export function isDidIdentifier(value: string): boolean {
	return DID_PATTERN.test(value.trim());
}

function isLoadedDidDoc(value: VideoDidDocument | LoadedDidDoc): value is LoadedDidDoc {
	return (
		typeof value === 'object' &&
		value !== null &&
		'document' in value &&
		'contentDid' in value &&
		'creatorDid' in value
	);
}

async function normalizeDocument(raw: unknown): Promise<VideoDidDocument> {
	const document = videoDidDocumentSchema.safeParse(raw);
	if (document.success) return document.data;

	const record = videoDidBindingRecordSchema.safeParse(raw);
	if (record.success) {
		try {
			return toVideoDidDocument(record.data);
		} catch (error) {
			if (error instanceof VideoDidBindingError) {
				throw new DidDocError(
					'did_doc_invalid',
					'The binding record is not bound to a content DID and creator DID',
					{ reason: 'unbound', cause: error.code }
				);
			}
			throw error;
		}
	}

	throw new DidDocError(
		'did_doc_invalid',
		'The document does not match the video DID document contract',
		{
			reason: 'schema',
			issues: document.error.issues.map((issue) => issue.path.join('.'))
		}
	);
}

/** Validate identity shape, digest and any requested cross-checks; returns the digest. */
async function assertDocument(
	document: VideoDidDocument,
	expected: { contentId?: string; sha256?: string } = {}
): Promise<string> {
	if (!isCanonicalContentDid(document.id)) {
		throw new DidDocError('did_doc_invalid', 'The document id is not a content DID', {
			reason: 'content_did_shape',
			id: document.id
		});
	}
	if (!isCanonicalCreatorDid(document.controller)) {
		throw new DidDocError('did_doc_invalid', 'The document controller is not a creator DID', {
			reason: 'creator_did_shape',
			controller: document.controller
		});
	}

	const recomputed = await computeVideoBindingDigest(document.videoBinding);
	if (recomputed !== document.videoBindingDigest) {
		throw new DidDocError('did_doc_invalid', 'The binding digest does not match the binding bytes', {
			reason: 'digest_mismatch',
			declared: document.videoBindingDigest,
			recomputed
		});
	}

	if (expected.sha256 !== undefined) {
		if (!SHA256_PATTERN.test(expected.sha256)) {
			throw new DidDocError('did_doc_invalid', 'The expected sha256 is not a 64-char digest', {
				reason: 'sha256_shape',
				sha256: expected.sha256
			});
		}
		if (document.videoBinding.sha256 !== expected.sha256) {
			throw new DidDocError('did_doc_sha_mismatch', 'The document is bound to different bytes', {
				expected: expected.sha256,
				actual: document.videoBinding.sha256
			});
		}
	}

	if (expected.contentId !== undefined && !areWebvhDidsEquivalent(document.id, expected.contentId)) {
		throw new DidDocError('did_doc_invalid', 'The document id is not the requested content DID', {
			reason: 'content_did_mismatch',
			expected: expected.contentId,
			actual: document.id
		});
	}

	return recomputed;
}

/**
 * Load and validate a video DID document.
 *
 * Exactly one source is required: `fixture` (offline), `path` (disk), or
 * `fetchFn` (the injected Registry seam with `contentId` and/or `sha256`).
 * `contentId`/`sha256` also act as cross-checks for a fixture/path load.
 */
export async function loadDidDoc(input: LoadDidDocInput): Promise<LoadedDidDoc> {
	const sources: Array<LoadedDidDoc['source']> = [];
	if (input.fixture !== undefined) sources.push('fixture');
	if (input.path !== undefined) sources.push('path');
	if (input.fetchFn !== undefined) sources.push('fetch');

	if (sources.length === 0) {
		throw new DidDocError('did_doc_missing', 'No DID document source was provided', {
			reason: 'no_source'
		});
	}
	if (sources.length > 1) {
		throw new DidDocError('did_doc_invalid', 'Pass exactly one of fixture, path or fetchFn', {
			reason: 'ambiguous_source',
			sources
		});
	}

	const source = sources[0];
	let raw: unknown;

	if (source === 'fixture') {
		raw = input.fixture;
	} else if (source === 'path') {
		let text: string;
		try {
			text = await readFile(input.path as string, 'utf8');
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
				throw new DidDocError('did_doc_missing', 'No DID document exists at the given path', {
					path: input.path
				});
			}
			throw error;
		}
		try {
			raw = JSON.parse(text);
		} catch {
			throw new DidDocError('did_doc_invalid', 'The DID document at the path is not valid JSON', {
				path: input.path
			});
		}
	} else {
		if (input.contentId === undefined && input.sha256 === undefined) {
			throw new DidDocError('did_doc_missing', 'A fetch requires a contentId or sha256', {
				reason: 'no_lookup_key'
			});
		}
		raw = await (input.fetchFn as DidDocFetcher)({
			...(input.contentId === undefined ? {} : { contentId: input.contentId }),
			...(input.sha256 === undefined ? {} : { sha256: input.sha256 })
		});
	}

	if (raw === null || raw === undefined) {
		throw new DidDocError('did_doc_missing', 'No DID document was found', {
			...(input.contentId === undefined ? {} : { contentId: input.contentId }),
			...(input.sha256 === undefined ? {} : { sha256: input.sha256 })
		});
	}

	const document = await normalizeDocument(raw);
	const digest = await assertDocument(document, {
		...(input.contentId === undefined ? {} : { contentId: input.contentId }),
		...(input.sha256 === undefined ? {} : { sha256: input.sha256 })
	});

	return {
		document,
		contentDid: document.id,
		creatorDid: document.controller,
		sha256: document.videoBinding.sha256,
		digest,
		source,
		...(input.path === undefined ? {} : { path: input.path })
	};
}

/**
 * Apply a curator correction to one document and return a new, revalidated one.
 * Pure: the input document is never mutated. A `creatorDid` must be a `did:`
 * identifier and (by revalidation) a creator DID; a bad value refuses
 * `did_doc_correction_invalid`. The binding digest is recomputed because creator
 * identity is sealed inside `videoBinding`.
 */
export async function mergeCreatorCorrection(
	didDoc: VideoDidDocument | LoadedDidDoc,
	correction: CreatorCorrection
): Promise<VideoDidDocument> {
	const input = isLoadedDidDoc(didDoc) ? didDoc.document : didDoc;
	const parsed = videoDidDocumentSchema.safeParse(input);
	if (!parsed.success) {
		throw new DidDocError(
			'did_doc_invalid',
			'The supplied document does not match the video DID document contract',
			{ reason: 'schema', issues: parsed.error.issues.map((issue) => issue.path.join('.')) }
		);
	}

	const document = structuredClone(parsed.data) as VideoDidDocument;
	const creatorDid = correction.creatorDid?.trim();
	const creatorName = correction.creatorName?.trim();

	if (creatorDid !== undefined && !isDidIdentifier(creatorDid)) {
		throw new DidDocError(
			'did_doc_correction_invalid',
			'The corrected creator DID is not a did: identifier',
			{ reason: 'creator_did_shape', creatorDid }
		);
	}
	if (creatorName !== undefined && creatorName.length === 0) {
		throw new DidDocError('did_doc_correction_invalid', 'The corrected creator name is empty', {
			reason: 'creator_name_empty'
		});
	}

	const previousCreatorDid = document.controller;
	const allocations = document.videoBinding.splits.allocations;
	const boundAllocation =
		allocations.find((allocation) =>
			areWebvhDidsEquivalent(allocation.creatorDid, previousCreatorDid)
		) ?? (allocations.length === 1 ? allocations[0] : undefined);

	if (creatorName !== undefined && boundAllocation === undefined) {
		throw new DidDocError(
			'did_doc_correction_invalid',
			'No allocation is bound to the document creator; cannot correct its name',
			{ reason: 'creator_allocation_not_found', creatorDid: previousCreatorDid }
		);
	}

	if (creatorDid !== undefined) {
		document.controller = creatorDid;
		for (const allocation of allocations) {
			if (areWebvhDidsEquivalent(allocation.creatorDid, previousCreatorDid)) {
				allocation.creatorDid = creatorDid;
			}
		}
	}
	if (creatorName !== undefined && boundAllocation !== undefined) {
		boundAllocation.creatorName = creatorName;
	}

	document.videoBindingDigest = await computeVideoBindingDigest(document.videoBinding);

	try {
		await assertDocument(document);
	} catch (error) {
		if (error instanceof DidDocError) {
			throw new DidDocError(
				'did_doc_correction_invalid',
				'The corrected document is not a valid DID document',
				{ reason: error.code, details: error.details }
			);
		}
		throw error;
	}

	return document;
}
