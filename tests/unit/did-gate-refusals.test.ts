// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * DID gate refusals — the three operator-named failure classes:
 *  - sha mismatch (bytes / subject / expected digest disagree)
 *  - missing (no record for these bytes, or a bound record without DIDs)
 *  - invalid correction (content/creator DID or split correction is malformed)
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	buildVideoDidBindingRecord,
	didDocMissingRefusal,
	toVideoDidDocument,
	verifyVideoDidBindingRecord,
	VideoDidBindingError,
	VIDEO_DID_REFUSAL_CODES,
	type BuildVideoDidBindingRecordInput,
	type VideoDidBindingRecord
} from '../../src/lib/did/video-did-binding.ts';
import { readVideoDidBindingRecord } from '../../src/lib/did/video-did-binding-store.ts';

const SHA = 'a'.repeat(64);
const OTHER_SHA = 'b'.repeat(64);
const CONTENT_DID = 'did:webvh:dev.ocmeregistry.com:content:0000000000000001';
const CREATOR_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000000002';
const OTHER_CREATOR_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000000003';

const BASE: BuildVideoDidBindingRecordInput = {
	draftDid: 'dj-sets:qa:r1',
	sha256: SHA,
	title: 'QA binding fixture',
	artist: 'DJ Squircle',
	durationSeconds: 1800,
	revision: 1,
	boundAt: '2026-11-26T12:00:00.000Z',
	provenance: {
		pipeline: 'dj-sets',
		source: 'render',
		generatedBy: 'media-studio',
		generatedAt: '2026-11-26T12:00:00.000Z'
	},
	allocations: [{ creatorName: 'Aster', roles: ['artist'], integerShare: 100, percent: 100 }]
};

function build(overrides: Partial<BuildVideoDidBindingRecordInput> = {}) {
	return buildVideoDidBindingRecord({ ...BASE, ...overrides });
}

function codesOf(record: unknown, expected?: Parameters<typeof verifyVideoDidBindingRecord>[1]) {
	return verifyVideoDidBindingRecord(record, expected).then((refusals) =>
		refusals.map((refusal) => refusal.code)
	);
}

function clone(record: VideoDidBindingRecord): VideoDidBindingRecord {
	return structuredClone(record);
}

describe('DID gate refusals', () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'did-gate-refusals-'));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('classifies a missing record instead of returning an empty document', async () => {
		expect(VIDEO_DID_REFUSAL_CODES).toContain('did_doc_missing');
		const refusal = didDocMissingRefusal(SHA);
		expect(refusal.code).toBe('did_doc_missing');
		expect(refusal.details).toMatchObject({ sha256: SHA });

		await expect(readVideoDidBindingRecord(root, SHA)).resolves.toBeNull();
	});

	it('refuses a bound record whose content or creator DID is missing', async () => {
		const bound = await build({ contentDid: CONTENT_DID, creatorDid: CREATOR_DID });
		expect(bound.bindingState).toBe('bound');
		const contentRemoved = clone(bound);
		contentRemoved.subject.contentDid = null;
		expect(await codesOf(contentRemoved)).toContain('did_doc_unbound');

		const creatorRemoved = clone(bound);
		creatorRemoved.subject.creatorDid = null;
		expect(await codesOf(creatorRemoved)).toContain('did_doc_unbound');
	});

	it('refuses a subject/binding sha mismatch', async () => {
		const record = await build();
		const tampered = clone(record);
		tampered.subject.sha256 = OTHER_SHA;
		expect(await codesOf(tampered)).toContain('did_doc_sha_mismatch');
	});

	it('refuses when the expected artifact digest disagrees with the binding', async () => {
		const record = await build();
		expect(await codesOf(record, { sha256: OTHER_SHA })).toContain('did_doc_sha_mismatch');
	});

	it('refuses when the local analysis digest is not bound by the record', async () => {
		const record = await build();
		expect(await codesOf(record, { analysisSha256: OTHER_SHA })).toContain('did_doc_sha_mismatch');
	});

	it('refuses a content DID correction that is not a content DID', async () => {
		try {
			await build({ contentDid: CREATOR_DID });
			throw new Error('expected invalid content correction to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(VideoDidBindingError);
			expect((error as VideoDidBindingError).code).toBe('did_doc_invalid');
		}
	});

	it('refuses a creator DID correction that is not a creator DID', async () => {
		try {
			await build({ creatorDid: CONTENT_DID });
			throw new Error('expected invalid creator correction to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(VideoDidBindingError);
			expect((error as VideoDidBindingError).code).toBe('did_doc_creator_mismatch');
		}
	});

	it('refuses a corrected creator DID that disagrees with the recorded subject', async () => {
		const record = await build({ contentDid: CONTENT_DID, creatorDid: CREATOR_DID });
		expect(await codesOf(record, { creatorDid: OTHER_CREATOR_DID })).toContain(
			'did_doc_creator_mismatch'
		);
	});

	it('refuses a corrected content DID that disagrees with the recorded subject', async () => {
		const record = await build({ contentDid: CONTENT_DID, creatorDid: CREATOR_DID });
		expect(await codesOf(record, { contentDid: OTHER_SHA })).toContain('did_doc_identity_mismatch');
	});

	it('refuses a split correction that no longer sums to 100 integer shares', async () => {
		const record = await build();
		const tampered = clone(record);
		tampered.binding.splits.allocations[0].integerShare = 99;
		expect(await codesOf(tampered)).toContain('did_doc_split_mismatch');
	});

	it('refuses a binding whose stored digest does not match its bytes', async () => {
		const record = await build();
		const tampered = clone(record);
		tampered.binding.artist = 'Someone Else';
		expect(await codesOf(tampered)).toContain('did_doc_digest_mismatch');
	});

	it('refuses a record that does not match the contract instead of trusting it', async () => {
		const record = await build();
		expect(await codesOf({})).toEqual(['did_doc_invalid']);
		expect(await codesOf({ ...record, bindingState: 'final' })).toEqual(['did_doc_invalid']);
		expect(await codesOf(null)).toEqual(['did_doc_invalid']);
	});

	it('refuses a correction with an older revision', async () => {
		const record = await build({ revision: 2 });
		expect(await codesOf(record, { revision: 3 })).toContain('did_doc_stale_revision');
	});

	it('passes a fully bound, matching record and projects it to a DID document', async () => {
		const record = await build({ contentDid: CONTENT_DID, creatorDid: CREATOR_DID });
		const refusals = await verifyVideoDidBindingRecord(record, {
			sha256: SHA,
			contentDid: CONTENT_DID,
			creatorDid: CREATOR_DID,
			revision: 1,
			requireBound: true
		});
		expect(refusals).toEqual([]);

		const document = toVideoDidDocument(record);
		expect(document.id).toBe(CONTENT_DID);
		expect(document.controller).toBe(CREATOR_DID);
		expect(document.videoBinding.sha256).toBe(SHA);
		expect(document.videoBindingDigest).toBe(record.bindingDigest);
	});

	it('refuses to project a pending record as a final DID document', async () => {
		const pending = await build();
		expect(pending.bindingState).toBe('pending');
		try {
			toVideoDidDocument(pending);
			throw new Error('expected the pending record to refuse projection');
		} catch (error) {
			expect(error).toBeInstanceOf(VideoDidBindingError);
			expect((error as VideoDidBindingError).code).toBe('did_doc_unbound');
		}
	});
});
