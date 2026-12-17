// SPDX-License-Identifier: MIT
/**
 * REQ-M3.1 / M3.2 — C2PA 2.4 dual-binding manifest + MERT 256-dim fingerprint
 * contracts (ADR-043).
 *
 * The C2PA assertions are pinned against the RFC 8949 Appendix A CBOR vectors
 * (canonical encoding) and a synthetic ISO-BMFF asset (box walking + exclusion
 * hashing). The hard binding is proven to (a) verify unchanged bytes and
 * (b) fail on any mutation — the property the whole provenance engine rests on.
 */

import { describe, expect, it } from 'vitest';

import {
	BMFF_HASH_LABEL,
	C2paError,
	C2paErrorCode,
	SOFT_BINDING_LABEL,
	buildC2paManifest,
	cborEncode,
	computeHardBinding,
	parseBmffBoxes,
	verifyHardBinding
} from '../../src/lib/c2pa/manifest-builder';
import {
	MERT_EMBEDDING_DIM,
	MERT_MATCH_THRESHOLD,
	MERT_MODEL_ID,
	MertError,
	MertErrorCode,
	assertExtractorAvailable,
	cosineSimilarity,
	createMertExtractionRequest,
	dequantizeInt8,
	isMertMatch,
	l2Normalize,
	mertFingerprintId,
	parseMertExtractionResponse,
	quantizeInt8,
	validateMertEmbedding
} from '../../src/lib/audio/mert-fingerprint';

const hex = (bytes: Uint8Array): string =>
	Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');

// ─── synthetic ISO-BMFF asset ────────────────────────────────────────────────

function makeBox(type: string, payload: Uint8Array = new Uint8Array(0)): Uint8Array {
	const total = 8 + payload.length;
	const box = new Uint8Array(total);
	new DataView(box.buffer).setUint32(0, total, false);
	for (let i = 0; i < 4; i += 1) box[4 + i] = type.charCodeAt(i);
	box.set(payload, 8);
	return box;
}

function makeUuidBox(uuid: Uint8Array, payload: Uint8Array): Uint8Array {
	const total = 24 + payload.length;
	const box = new Uint8Array(total);
	new DataView(box.buffer).setUint32(0, total, false);
	for (let i = 0; i < 4; i += 1) box[4 + i] = 'uuid'.charCodeAt(i);
	box.set(uuid, 8);
	box.set(payload, 24);
	return box;
}

const MANIFEST_UUID = new Uint8Array(16).fill(0xab);
const ftyp = makeBox('ftyp', new Uint8Array([0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]));
const free = makeBox('free');
const moov = makeBox('moov', new Uint8Array(16).fill(7));
const c2paBox = makeUuidBox(MANIFEST_UUID, new Uint8Array([1, 2, 3, 4]));
const mdat = makeBox('mdat', new Uint8Array(64).fill(0x21));

function concatAll(parts: Uint8Array[]): Uint8Array {
	const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

const ASSET = concatAll([ftyp, free, moov, c2paBox, mdat]);

const SOFT_BINDING = {
	resolutionUri: 'https://dev.ocmeregistry.com/api/v1/provenance/resolve',
	algorithm: 'mert-256',
	value: 'mert:' + 'a'.repeat(64)
};

describe('CBOR canonical encoding (RFC 8949 §4.2.1)', () => {
	it('matches the RFC 8949 Appendix A vectors', () => {
		expect(hex(cborEncode(0))).toBe('00');
		expect(hex(cborEncode(10))).toBe('0a');
		expect(hex(cborEncode(23))).toBe('17');
		expect(hex(cborEncode(24))).toBe('1818');
		expect(hex(cborEncode(-1))).toBe('20');
		expect(hex(cborEncode(''))).toBe('60');
		expect(hex(cborEncode([]))).toBe('80');
		expect(hex(cborEncode({}))).toBe('a0');
		expect(hex(cborEncode([1, 2, 3]))).toBe('83010203');
		expect(hex(cborEncode([1, [2, 3], [4, 5]]))).toBe('8301820203820405');
		expect(hex(cborEncode({ a: 1, b: [2, 3] }))).toBe('a26161016162820203');
		expect(hex(cborEncode(true))).toBe('f5');
		expect(hex(cborEncode(null))).toBe('f6');
		expect(hex(cborEncode(new Uint8Array([1, 2, 3, 4])))).toBe('4401020304');
	});

	it('sorts map keys canonically (length first, then bytewise) so bytes are stable', () => {
		expect(hex(cborEncode({ bb: 1, a: 2, aaa: 3 }))).toBe(hex(cborEncode({ aaa: 3, a: 2, bb: 1 })));
		// "a" (1 char) sorts before "bb" (2 chars) regardless of insertion order.
		expect(hex(cborEncode({ bb: 1, a: 2 })).startsWith('a26161')).toBe(true);
	});

	it('refuses non-integer numbers rather than emitting non-canonical floats', () => {
		expect(() => cborEncode(1.5)).toThrow(C2paError);
		expect(() => cborEncode(Number.NaN)).toThrow(C2paError);
		expect(() => cborEncode(undefined)).toThrow(C2paError);
	});

	it('omits undefined object members rather than encoding them', () => {
		expect(hex(cborEncode({ a: 1, b: undefined }))).toBe('a1616101');
	});
});

describe('ISO-BMFF box walking', () => {
	it('walks the top-level boxes with correct offsets and sizes', () => {
		const boxes = parseBmffBoxes(ASSET);
		expect(boxes.map((box) => box.type)).toEqual(['ftyp', 'free', 'moov', 'uuid', 'mdat']);
		expect(boxes[0].offset).toBe(0);
		expect(boxes[0].size).toBe(ftyp.length);
		expect(boxes[3].uuid && hex(boxes[3].uuid)).toBe(hex(MANIFEST_UUID));
		expect(boxes.reduce((sum, box) => sum + box.size, 0)).toBe(ASSET.length);
	});

	it('refuses trailing bytes that are not a box, and invalid box types', () => {
		expect(() => parseBmffBoxes(concatAll([ASSET, new Uint8Array([1, 2, 3])]))).toThrow(C2paError);
		const corrupt = Uint8Array.from(ASSET);
		corrupt[4] = 0x01;
		expect(() => parseBmffBoxes(corrupt)).toThrow(C2paError);
	});

	it('refuses a box whose declared size exceeds the asset', () => {
		const broken = Uint8Array.from(makeBox('free'));
		new DataView(broken.buffer).setUint32(0, 4096, false);
		expect(() => parseBmffBoxes(broken)).toThrow(C2paError);
	});

	it('correctly parses a largesize uuid box (size32 === 1) with 32-byte header', () => {
		const testUuid = new Uint8Array(16).fill(0xee);
		const payload = new Uint8Array([10, 20, 30, 40]);
		const totalSize = 32 + payload.length; // 8 (head) + 8 (largeSize) + 16 (uuid) + payload
		const box = new Uint8Array(totalSize);
		const view = new DataView(box.buffer);
		view.setUint32(0, 1, false); // size32 = 1 indicates 64-bit largesize
		for (let i = 0; i < 4; i += 1) box[4 + i] = 'uuid'.charCodeAt(i);
		view.setBigUint64(8, BigInt(totalSize), false);
		box.set(testUuid, 16);
		box.set(payload, 32);

		const parsed = parseBmffBoxes(box);
		expect(parsed).toHaveLength(1);
		expect(parsed[0].type).toBe('uuid');
		expect(parsed[0].size).toBe(totalSize);
		expect(parsed[0].headerSize).toBe(32);
		expect(parsed[0].uuid && hex(parsed[0].uuid)).toBe(hex(testUuid));
	});
});

describe('C2PA 2.4 hard binding', () => {
	it('is deterministic and excludes the manifest box', async () => {
		const withoutExclusion = await computeHardBinding({ bytes: ASSET });
		const withExclusion = await computeHardBinding({
			bytes: ASSET,
			exclusions: [{ kind: 'uuid', uuid: MANIFEST_UUID }]
		});
		expect(withoutExclusion.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(withExclusion.digest).toMatch(/^[0-9a-f]{64}$/);
		// Excluding the manifest box changes the digest — proof the exclusion is applied.
		expect(withExclusion.digest).not.toBe(withoutExclusion.digest);

		const again = await computeHardBinding({
			bytes: ASSET,
			exclusions: [{ kind: 'uuid', uuid: MANIFEST_UUID }]
		});
		expect(again.digest).toBe(withExclusion.digest);
	});

	it('equals a manual hash of the asset minus the manifest box', async () => {
		const expected = hex(
			new Uint8Array(
				await crypto.subtle.digest(
					'SHA-256',
					concatAll([ftyp, free, moov, mdat]) as unknown as BufferSource
				)
			)
		);
		const binding = await computeHardBinding({
			bytes: ASSET,
			exclusions: [{ kind: 'uuid', uuid: MANIFEST_UUID }]
		});
		expect(binding.digest).toBe(expected);
	});

	it('supports box-type and explicit range exclusions', async () => {
		const byType = await computeHardBinding({
			bytes: ASSET,
			exclusions: [{ kind: 'box-type', type: 'free' }]
		});
		const byRange = await computeHardBinding({
			bytes: ASSET,
			exclusions: [{ kind: 'range', offset: free.length && 0, length: ftyp.length + free.length }]
		});
		expect(byType.digest).not.toBe(byRange.digest);
	});

	it('refuses a malformed uuid exclusion and an out-of-bounds range', async () => {
		await expect(
			computeHardBinding({ bytes: ASSET, exclusions: [{ kind: 'uuid', uuid: new Uint8Array(8) }] })
		).rejects.toMatchObject({ code: C2paErrorCode.INVALID_BMFF });
		await expect(
			computeHardBinding({
				bytes: ASSET,
				exclusions: [{ kind: 'range', offset: 5, length: 10_000_000 }]
			})
		).rejects.toBeInstanceOf(C2paError);
	});
});

describe('C2PA 2.4 dual-binding manifest assembly', () => {
	async function build() {
		return buildC2paManifest({
			assetLocator: 'media://sha256/' + 'b'.repeat(64),
			assetBytes: ASSET,
			manifestBoxUuid: MANIFEST_UUID,
			softBinding: SOFT_BINDING,
			claimGenerator: 'OCMECreatorCubicle/1.0',
			createdAt: '2026-09-17T00:00:00Z',
			title: 'Kids TV episode 1'
		});
	}

	it('refuses a title that claims the manifest is published', async () => {
		await expect(
			buildC2paManifest({
				assetLocator: 'media://sha256/' + 'b'.repeat(64),
				assetBytes: ASSET,
				manifestBoxUuid: MANIFEST_UUID,
				softBinding: SOFT_BINDING,
				claimGenerator: 'OCMECreatorCubicle/1.0',
				createdAt: '2026-09-17T00:00:00Z',
				title: 'published master'
			})
		).rejects.toMatchObject({ code: C2paErrorCode.CLAIM_LANGUAGE_REFUSED });
	});

	it('emits BOTH bindings (dual binding is mandatory)', async () => {
		const manifest = await build();
		expect(Object.keys(manifest.assertions)).toContain(BMFF_HASH_LABEL);
		expect(Object.keys(manifest.assertions)).toContain(SOFT_BINDING_LABEL);
		expect(manifest.hardBinding.digest).toMatch(/^[0-9a-f]{64}$/);
		expect(manifest.softBinding.resolutionUri).toBe(SOFT_BINDING.resolutionUri);
		expect(manifest.claimDigest).toMatch(/^[0-9a-f]{64}$/);
		expect(manifest.claimCbor.length).toBeGreaterThan(0);
	});

	it('records the hard-binding exclusions inside the assertion', async () => {
		const manifest = await build();
		const assertion = manifest.assertions[BMFF_HASH_LABEL] as {
			algorithm: string;
			digest: string;
			exclusions: Array<Record<string, unknown>>;
		};
		expect(assertion.algorithm).toBe('sha256');
		expect(assertion.exclusions).toEqual([{ type: 'uuid', uuid: hex(MANIFEST_UUID) }]);
	});

	it('is byte-stable: identical inputs produce identical claim CBOR and digest', async () => {
		const first = await build();
		const second = await build();
		expect(hex(first.claimCbor)).toBe(hex(second.claimCbor));
		expect(first.claimDigest).toBe(second.claimDigest);
	});

	it('verifies an unchanged asset and fails a one-byte mutation', async () => {
		const manifest = await build();
		expect(await verifyHardBinding({ bytes: ASSET, manifest })).toBe(true);

		const mutated = Uint8Array.from(ASSET);
		mutated[mutated.length - 1] ^= 0x01;
		expect(await verifyHardBinding({ bytes: mutated, manifest })).toBe(false);
	});

	it('refuses a missing or malformed soft binding (never a hard-only manifest)', async () => {
		await expect(
			buildC2paManifest({
				assetLocator: 'media://x',
				assetBytes: ASSET,
				softBinding: undefined as never,
				claimGenerator: 'x/1',
				createdAt: '2026-09-17T00:00:00Z'
			})
		).rejects.toMatchObject({ code: C2paErrorCode.MISSING_DUAL_BINDING });

		await expect(
			buildC2paManifest({
				assetLocator: 'media://x',
				assetBytes: ASSET,
				softBinding: { ...SOFT_BINDING, resolutionUri: 'not-a-url' },
				claimGenerator: 'x/1',
				createdAt: '2026-09-17T00:00:00Z'
			})
		).rejects.toMatchObject({ code: C2paErrorCode.INVALID_SOFT_BINDING_URI });

		await expect(
			buildC2paManifest({
				assetLocator: 'media://x',
				assetBytes: ASSET,
				softBinding: { ...SOFT_BINDING, algorithm: '' },
				claimGenerator: 'x/1',
				createdAt: '2026-09-17T00:00:00Z'
			})
		).rejects.toBeInstanceOf(C2paError);
	});

	it('refuses an empty asset', async () => {
		await expect(
			buildC2paManifest({
				assetLocator: 'media://x',
				assetBytes: new Uint8Array(0),
				softBinding: SOFT_BINDING,
				claimGenerator: 'x/1',
				createdAt: '2026-09-17T00:00:00Z'
			})
		).rejects.toMatchObject({ code: C2paErrorCode.INVALID_ASSET });
	});
});

// ─── MERT ────────────────────────────────────────────────────────────────────

function vector(seed: number): number[] {
	return Array.from({ length: MERT_EMBEDDING_DIM }, (_, i) => Math.sin(seed + i * 0.37) + 0.1);
}

describe('MERT 256-dim embedding contract', () => {
	it('validates dimension and finiteness, refusing a zero vector', () => {
		expect(validateMertEmbedding(vector(1))).toHaveLength(MERT_EMBEDDING_DIM);
		expect(() => validateMertEmbedding(new Array(128).fill(1))).toThrow(MertError);
		expect(() => validateMertEmbedding(new Array(MERT_EMBEDDING_DIM).fill(0))).toThrow(MertError);
		expect(() =>
			validateMertEmbedding(
				Array.from({ length: MERT_EMBEDDING_DIM }, (_, i) => (i === 3 ? NaN : 1))
			)
		).toThrow(MertError);
		try {
			validateMertEmbedding(new Array(MERT_EMBEDDING_DIM).fill(0));
		} catch (error) {
			expect((error as MertError).code).toBe(MertErrorCode.ZERO_VECTOR);
		}
		// Overflow magnitude (e.g. 1e200 components) must be refused as non-finite
		expect(() =>
			validateMertEmbedding(new Array(MERT_EMBEDDING_DIM).fill(1e200))
		).toThrow(MertError);
	});

	it('L2-normalizes to unit length and is idempotent', () => {
		const normalized = l2Normalize(vector(2));
		const magnitude = Math.sqrt(normalized.reduce((sum, value) => sum + value * value, 0));
		expect(magnitude).toBeCloseTo(1, 12);
		expect(l2Normalize(normalized).map((v) => Number(v.toFixed(12)))).toEqual(
			normalized.map((v) => Number(v.toFixed(12)))
		);
	});

	it('cosine similarity is 1 for identical and ~0 for orthogonal vectors', () => {
		const a = vector(3);
		expect(cosineSimilarity(a, a)).toBeCloseTo(1, 12);
		const left = Array.from({ length: MERT_EMBEDDING_DIM }, (_, i) => (i === 0 ? 1 : 0));
		const right = Array.from({ length: MERT_EMBEDDING_DIM }, (_, i) => (i === 1 ? 1 : 0));
		expect(cosineSimilarity(left, right)).toBeCloseTo(0, 12);
	});

	it('isMertMatch applies the pinned threshold', () => {
		const a = vector(4);
		expect(isMertMatch(a, a)).toBe(true);
		// Fully negated embedding: cosine = -1, far below any match threshold.
		expect(
			isMertMatch(
				a,
				a.map((value) => -value)
			)
		).toBe(false);
		expect(MERT_MATCH_THRESHOLD).toBe(0.92);
	});

	it('quantizes to int8 and dequantizes within quantization error', () => {
		const normalized = l2Normalize(vector(5));
		const { bytes, scale } = quantizeInt8(normalized);
		expect(bytes).toHaveLength(MERT_EMBEDDING_DIM);
		const restored = dequantizeInt8(bytes, scale);
		for (let i = 0; i < normalized.length; i += 1) {
			expect(Math.abs(restored[i] - normalized[i])).toBeLessThanOrEqual(1 / scale);
		}
	});

	it('refuses to quantize an unnormalized out-of-range component (no silent clamp)', () => {
		const outOfRange = Array.from({ length: MERT_EMBEDDING_DIM }, () => 0.5);
		outOfRange[0] = 4;
		expect(() => quantizeInt8(outOfRange)).toThrow(MertError);
	});

	it('derives a stable fingerprint id that changes with the embedding', async () => {
		const a = await mertFingerprintId({ vector: vector(6) });
		const b = await mertFingerprintId({ vector: vector(6) });
		const c = await mertFingerprintId({ vector: vector(7) });
		expect(a).toMatch(/^mert:[0-9a-f]{64}$/);
		expect(a).toBe(b);
		expect(a).not.toBe(c);
	});

	it('refuses when no extraction backend is configured (no placeholder vector)', () => {
		expect(() => assertExtractorAvailable(undefined)).toThrow(MertError);
		try {
			assertExtractorAvailable(null);
		} catch (error) {
			expect((error as MertError).code).toBe(MertErrorCode.EXTRACTOR_UNAVAILABLE);
		}
		expect(() => assertExtractorAvailable({ endpoint: 'https://compute.example' })).not.toThrow();
	});
});

describe('MERT extraction request/response contract', () => {
	it('builds a well-formed request with pinned model identity', () => {
		const request = createMertExtractionRequest({ assetLocator: 'media://sha256/abc' });
		expect(request).toMatchObject({
			schemaVersion: 'mert-extraction/v1',
			assetLocator: 'media://sha256/abc',
			sampleRateHz: 24000,
			windowSeconds: 10,
			hopFraction: 0.5,
			pooling: 'mean',
			model: MERT_MODEL_ID
		});
		expect(() => createMertExtractionRequest({ assetLocator: '' })).toThrow(MertError);
		expect(() => createMertExtractionRequest({ assetLocator: 'x', hopFraction: 2 })).toThrow(
			MertError
		);
		expect(() =>
			createMertExtractionRequest({ assetLocator: 'x', sampleRateHz: Infinity })
		).toThrow(MertError);
		expect(() =>
			createMertExtractionRequest({ assetLocator: 'x', windowSeconds: Infinity })
		).toThrow(MertError);
		expect(() =>
			createMertExtractionRequest({ assetLocator: 'x', hopFraction: Infinity })
		).toThrow(MertError);
	});

	it('parses a valid untrusted response', () => {
		const request = createMertExtractionRequest({ assetLocator: 'media://sha256/abc' });
		const parsed = parseMertExtractionResponse(
			{
				schemaVersion: 'mert-extraction/v1',
				assetLocator: 'media://sha256/abc',
				model: request.model,
				modelRevision: request.modelRevision,
				dimension: MERT_EMBEDDING_DIM,
				vector: vector(8)
			},
			request
		);
		expect(parsed.dimension).toBe(MERT_EMBEDDING_DIM);
		expect(parsed.l2Normalized).toBe(false);
		expect(parsed.vector).toHaveLength(MERT_EMBEDDING_DIM);
	});

	it('refuses schema drift, asset mismatch, wrong dimension, and a zero vector', () => {
		const request = createMertExtractionRequest({ assetLocator: 'media://sha256/abc' });
		const base = {
			schemaVersion: 'mert-extraction/v1' as const,
			assetLocator: 'media://sha256/abc',
			model: request.model,
			modelRevision: request.modelRevision,
			dimension: MERT_EMBEDDING_DIM,
			vector: vector(9)
		};
		expect(() =>
			parseMertExtractionResponse({ ...base, schemaVersion: 'mert-extraction/v2' }, request)
		).toThrow(MertError);
		expect(() =>
			parseMertExtractionResponse({ ...base, assetLocator: 'media://sha256/other' }, request)
		).toThrow(MertError);
		expect(() => parseMertExtractionResponse({ ...base, dimension: 128 }, request)).toThrow(
			MertError
		);
		expect(() =>
			parseMertExtractionResponse(
				{ ...base, vector: new Array(MERT_EMBEDDING_DIM).fill(0) },
				request
			)
		).toThrow(MertError);
		expect(() => parseMertExtractionResponse({ ...base, modelRevision: 'stale' }, request)).toThrow(
			MertError
		);
	});
});
