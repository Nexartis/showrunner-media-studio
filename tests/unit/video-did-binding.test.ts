// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	buildVideoDidBindingRecord,
	computeVideoBindingDigest,
	provisionalCreatorDid,
	splitAllocationSignature,
	toVideoDidDocument,
	VIDEO_DID_BINDING_RECORD_SCHEMA,
	VIDEO_DID_BINDING_SCHEMA,
	verifyVideoDidBindingRecord,
	type BuildVideoDidBindingRecordInput
} from '../../src/lib/did/video-did-binding.ts';

const CONTENT_DID = 'did:webvh:dev.ocmeregistry.com:content:0000000000000001';
const CREATOR_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000823738';
const COLLAB_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000823739';
const SPLIT_SHEET_DID = 'did:webvh:dev.ocmeregistry.com:splitsheet:0000000000000042';
const SHA = 'a'.repeat(64);

function fixture(
	overrides: Partial<BuildVideoDidBindingRecordInput> = {}
): BuildVideoDidBindingRecordInput {
	return {
		draftDid: 'dj-sets:fixture:r3',
		sha256: SHA,
		contentDid: CONTENT_DID,
		creatorDid: CREATOR_DID,
		mediaDid: 'did:webvh:dev.ocmeregistry.com:media:0000000000000009',
		title: 'Solunaria — Luz De Invierno',
		artist: 'LunaVega',
		label: 'AIMVS Records',
		durationSeconds: 259.27,
		revision: 3,
		boundAt: '2026-11-26T12:00:00.000Z',
		splitSheetDid: SPLIT_SHEET_DID,
		provenance: {
			pipeline: 'dj-sets',
			originApp: 'musicvideoshow-ai',
			source: 'curation_analysis',
			generatedBy: 'media-studio',
			generatedAt: '2026-11-26T12:00:00.000Z',
			analysisSha256: SHA
		},
		allocations: [
			{
				creatorDid: CREATOR_DID,
				creatorName: 'LunaVega',
				creatorEmail: 'luna@example.com',
				roles: ['primary'],
				integerShare: 60,
				percent: 60
			},
			{
				creatorDid: COLLAB_DID,
				creatorName: 'Sol',
				roles: ['featured', 'primary'],
				integerShare: 40,
				percent: 40
			}
		],
		...overrides
	};
}

describe('video DID binding twin', () => {
	it('matches the Registry golden digest byte-for-byte', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		expect(record.bindingDigest).toBe(
			'sha256:0fc6ceb1f94b0d1cd133f31fc140069fc58d257b3b3317296ca94b04b8ced268'
		);
	});

	it('builds a bound record and projects a DID document', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		expect(record.schema).toBe(VIDEO_DID_BINDING_RECORD_SCHEMA);
		expect(record.contract).toBe(VIDEO_DID_BINDING_SCHEMA);
		expect(record.bindingState).toBe('bound');
		const document = toVideoDidDocument(record);
		expect(document.id).toBe(CONTENT_DID);
		expect(document.controller).toBe(CREATOR_DID);
		expect(document.videoBindingDigest).toBe(record.bindingDigest);
	});

	it('builds a pending record with deterministic provisional creator keys', async () => {
		const record = await buildVideoDidBindingRecord(
			fixture({
				contentDid: null,
				creatorDid: null,
				allocations: [
					{ creatorName: 'Aster', roles: ['artist'], integerShare: 50, percent: 50 },
					{ creatorName: 'Borealis', roles: ['artist'], integerShare: 50, percent: 50 }
				]
			})
		);
		expect(record.bindingState).toBe('pending');
		expect(record.binding.splits.allocations.map((allocation) => allocation.creatorDid)).toEqual([
			provisionalCreatorDid('Aster'),
			provisionalCreatorDid('Borealis')
		]);
		expect(() => toVideoDidDocument(record)).toThrowError(
			expect.objectContaining({ code: 'did_doc_unbound' })
		);
	});

	it('refuses unbalanced integer shares', async () => {
		await expect(
			buildVideoDidBindingRecord(
				fixture({
					allocations: [
						{ creatorName: 'A', roles: ['artist'], integerShare: 60, percent: 60 },
						{ creatorName: 'B', roles: ['artist'], integerShare: 30, percent: 40 }
					]
				})
			)
		).rejects.toMatchObject({ code: 'did_doc_split_mismatch' });
	});

	it('refuses a percent total outside tolerance', async () => {
		await expect(
			buildVideoDidBindingRecord(
				fixture({
					allocations: [
						{ creatorName: 'A', roles: ['artist'], integerShare: 50, percent: 50 },
						{ creatorName: 'B', roles: ['artist'], integerShare: 50, percent: 49.9 }
					]
				})
			)
		).rejects.toMatchObject({ code: 'did_doc_split_mismatch' });
	});

	it('refuses an invalid supplied content DID', async () => {
		await expect(
			buildVideoDidBindingRecord(fixture({ contentDid: CREATOR_DID }))
		).rejects.toMatchObject({ code: 'did_doc_invalid' });
	});
});

describe('verifyVideoDidBindingRecord', () => {
	it('accepts a consistent record', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		expect(await verifyVideoDidBindingRecord(record, { sha256: SHA, revision: 3 })).toEqual([]);
	});

	it('reports sha, split, revision and digest drift at once', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		const other = await buildVideoDidBindingRecord(
			fixture({
				sha256: 'b'.repeat(64),
				allocations: [{ creatorName: 'A', roles: ['artist'], integerShare: 100, percent: 100 }]
			})
		);
		const tampered = { ...record, bindingDigest: other.bindingDigest };
		const refusals = await verifyVideoDidBindingRecord(tampered, {
			sha256: 'c'.repeat(64),
			revision: 4,
			splits: other.binding.splits
		});
		expect(refusals.map((refusal) => refusal.code).sort()).toEqual([
			'did_doc_digest_mismatch',
			'did_doc_sha_mismatch',
			'did_doc_split_mismatch',
			'did_doc_stale_revision'
		]);
	});

	it('refuses a pending record when the step requires a bound document', async () => {
		const record = await buildVideoDidBindingRecord(
			fixture({ contentDid: null, creatorDid: null })
		);
		const refusals = await verifyVideoDidBindingRecord(record, { requireBound: true });
		expect(refusals.map((refusal) => refusal.code)).toContain('did_doc_unbound');
	});

	it('accepts a binding revision newer than the draft revision', async () => {
		const record = await buildVideoDidBindingRecord(fixture({ revision: 5 }));
		expect(await verifyVideoDidBindingRecord(record, { revision: 3 })).toEqual([]);
	});

	it('detects tampered binding bytes', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		const tampered = { ...record, binding: { ...record.binding, title: 'Rewritten' } };
		const refusals = await verifyVideoDidBindingRecord(tampered);
		expect(refusals.map((refusal) => refusal.code)).toContain('did_doc_digest_mismatch');
	});

	it('keeps split signatures allocation-order insensitive', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		const reordered = await buildVideoDidBindingRecord(
			fixture({ allocations: [...fixture().allocations].reverse() })
		);
		expect(splitAllocationSignature(reordered.binding.splits)).toBe(
			splitAllocationSignature(record.binding.splits)
		);
	});

	it('recomputes the same digest from canonical bytes', async () => {
		const record = await buildVideoDidBindingRecord(fixture());
		expect(await computeVideoBindingDigest(record.binding)).toBe(record.bindingDigest);
	});
});
