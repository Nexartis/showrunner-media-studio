// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	buildVideoDidBindingRecord,
	computeVideoBindingDigest,
	toVideoDidDocument,
	type VideoDidDocument
} from '../../src/lib/did/video-did-binding.ts';
import {
	loadDidDoc,
	mergeCreatorCorrection,
	type DidDocFetchRequest
} from '../../src/lib/did/did-doc-loader.ts';

const CONTENT_DID = 'did:webvh:dev.ocmeregistry.com:content:0000000000000001';
const OTHER_CONTENT_DID = 'did:webvh:dev.ocmeregistry.com:content:0000000000000002';
const CREATOR_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000823738';
const NEW_CREATOR_DID = 'did:webvh:dev.ocmeregistry.com:creator:0000000000823739';
const MEDIA_DID = 'did:webvh:dev.ocmeregistry.com:media:0000000000000009';
const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);

async function validDocument(): Promise<VideoDidDocument> {
	const record = await buildVideoDidBindingRecord({
		draftDid: 'dj-sets:did-doc-loader:r1',
		sha256: SHA_A,
		contentDid: CONTENT_DID,
		creatorDid: CREATOR_DID,
		mediaDid: MEDIA_DID,
		title: 'Solunaria — Luz De Invierno',
		artist: 'LunaVega',
		label: 'AIMVS Records',
		durationSeconds: 259.27,
		revision: 1,
		boundAt: '2026-11-26T12:00:00.000Z',
		provenance: {
			pipeline: 'dj-sets',
			source: 'curation_analysis',
			generatedBy: 'media-studio',
			generatedAt: '2026-11-26T12:00:00.000Z',
			analysisSha256: SHA_A
		},
		allocations: [
			{
				creatorDid: CREATOR_DID,
				creatorName: 'LunaVega',
				roles: ['primary'],
				integerShare: 60,
				percent: 60
			},
			{
				creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:0000000000823740',
				creatorName: 'Sol',
				roles: ['featured'],
				integerShare: 40,
				percent: 40
			}
		]
	});
	return toVideoDidDocument(record);
}

describe('loadDidDoc', () => {
	it('accepts a valid document from a fixture', async () => {
		const document = await validDocument();
		const loaded = await loadDidDoc({ fixture: document });

		expect(loaded.source).toBe('fixture');
		expect(loaded.document).toEqual(document);
		expect(loaded.contentDid).toBe(CONTENT_DID);
		expect(loaded.creatorDid).toBe(CREATOR_DID);
		expect(loaded.sha256).toBe(SHA_A);
		expect(loaded.digest).toBe(document.videoBindingDigest);
	});

	it('accepts a valid document through the injected Registry fetch seam', async () => {
		const document = await validDocument();
		const requests: DidDocFetchRequest[] = [];
		const fetchFn = async (request: DidDocFetchRequest) => {
			requests.push(request);
			return document;
		};

		const loaded = await loadDidDoc({ fetchFn, sha256: SHA_A });

		expect(loaded.source).toBe('fetch');
		expect(loaded.contentDid).toBe(CONTENT_DID);
		expect(requests).toEqual([{ sha256: SHA_A }]);
	});

	it('accepts a valid document read from a path', async () => {
		const root = mkdtempSync(join(tmpdir(), 'did-doc-loader-'));
		try {
			const path = join(root, 'document.json');
			writeFileSync(path, JSON.stringify(await validDocument()), 'utf8');

			const loaded = await loadDidDoc({ path });

			expect(loaded.source).toBe('path');
			expect(loaded.path).toBe(path);
			expect(loaded.contentDid).toBe(CONTENT_DID);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('projects a persisted binding record read from a path', async () => {
		const root = mkdtempSync(join(tmpdir(), 'did-doc-loader-'));
		try {
			const record = await buildVideoDidBindingRecord({
				draftDid: 'dj-sets:did-doc-loader:r1',
				sha256: SHA_A,
				contentDid: CONTENT_DID,
				creatorDid: CREATOR_DID,
				title: 'Solunaria — Luz De Invierno',
				artist: 'LunaVega',
				durationSeconds: 259.27,
				revision: 1,
				boundAt: '2026-11-26T12:00:00.000Z',
				provenance: {
					pipeline: 'dj-sets',
					source: 'render',
					generatedBy: 'media-studio',
					generatedAt: '2026-11-26T12:00:00.000Z'
				},
				allocations: [
					{ creatorName: 'LunaVega', roles: ['primary'], integerShare: 100, percent: 100 }
				]
			});
			const path = join(root, 'binding-record.json');
			writeFileSync(path, JSON.stringify(record), 'utf8');

			const loaded = await loadDidDoc({ path, sha256: SHA_A });

			expect(loaded.document.id).toBe(CONTENT_DID);
			expect(loaded.document.controller).toBe(CREATOR_DID);
			expect(loaded.sha256).toBe(SHA_A);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('refuses a missing document', async () => {
		await expect(loadDidDoc({ fixture: null })).rejects.toMatchObject({ code: 'did_doc_missing' });
		await expect(
			loadDidDoc({ fetchFn: async () => null, sha256: SHA_A })
		).rejects.toMatchObject({ code: 'did_doc_missing' });
	});

	it('refuses when no source is provided', async () => {
		await expect(loadDidDoc({})).rejects.toMatchObject({ code: 'did_doc_missing' });
	});

	it('refuses a document bound to different bytes', async () => {
		const document = await validDocument();
		await expect(loadDidDoc({ fixture: document, sha256: SHA_B })).rejects.toMatchObject({
			code: 'did_doc_sha_mismatch'
		});
	});

	it('refuses a document for a different content DID', async () => {
		const document = await validDocument();
		await expect(
			loadDidDoc({ fixture: document, contentId: OTHER_CONTENT_DID })
		).rejects.toMatchObject({ code: 'did_doc_invalid' });
	});

	it('refuses a malformed document', async () => {
		await expect(loadDidDoc({ fixture: {} })).rejects.toMatchObject({ code: 'did_doc_invalid' });
	});

	it('refuses a tampered binding digest', async () => {
		const document = await validDocument();
		await expect(
			loadDidDoc({
				fixture: { ...document, videoBindingDigest: `sha256:${'0'.repeat(64)}` }
			})
		).rejects.toMatchObject({ code: 'did_doc_invalid' });
	});

	it('refuses an ambiguous source', async () => {
		const document = await validDocument();
		await expect(
			loadDidDoc({ fixture: document, fetchFn: async () => document })
		).rejects.toMatchObject({ code: 'did_doc_invalid' });
	});
});

describe('mergeCreatorCorrection', () => {
	it('applies a creator name + DID correction, recomputes the digest and revalidates', async () => {
		const original = await validDocument();
		const snapshot = structuredClone(original);

		const corrected = await mergeCreatorCorrection(original, {
			creatorName: 'LunaVega (corrected)',
			creatorDid: NEW_CREATOR_DID
		});

		expect(original).toEqual(snapshot);
		expect(corrected.controller).toBe(NEW_CREATOR_DID);
		const primary = corrected.videoBinding.splits.allocations.find((allocation) =>
			allocation.roles.includes('primary')
		);
		expect(primary?.creatorDid).toBe(NEW_CREATOR_DID);
		expect(primary?.creatorName).toBe('LunaVega (corrected)');
		expect(corrected.videoBindingDigest).not.toBe(original.videoBindingDigest);
		expect(corrected.videoBindingDigest).toBe(
			await computeVideoBindingDigest(corrected.videoBinding)
		);

		const reloaded = await loadDidDoc({
			fixture: corrected,
			sha256: SHA_A,
			contentId: CONTENT_DID
		});
		expect(reloaded.creatorDid).toBe(NEW_CREATOR_DID);
	});

	it('accepts a LoadedDidDoc as the correction input', async () => {
		const loaded = await loadDidDoc({ fixture: await validDocument() });
		const corrected = await mergeCreatorCorrection(loaded, {
			creatorName: 'LunaVega (corrected)'
		});
		expect(corrected.videoBinding.splits.allocations[0].creatorName).toBe('LunaVega (corrected)');
	});

	it('refuses a creator DID that is not a did: identifier', async () => {
		const document = await validDocument();
		await expect(
			mergeCreatorCorrection(document, { creatorDid: 'not-a-did' })
		).rejects.toMatchObject({ code: 'did_doc_correction_invalid' });
	});

	it('refuses a did: identifier that is not a creator DID', async () => {
		const document = await validDocument();
		await expect(
			mergeCreatorCorrection(document, { creatorDid: 'did:example:not-a-creator' })
		).rejects.toMatchObject({ code: 'did_doc_correction_invalid' });
	});

	it('refuses an empty creator name', async () => {
		const document = await validDocument();
		await expect(
			mergeCreatorCorrection(document, { creatorName: '   ' })
		).rejects.toMatchObject({ code: 'did_doc_correction_invalid' });
	});
});
