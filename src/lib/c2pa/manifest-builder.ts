// SPDX-License-Identifier: MIT
/**
 * MUSICVIDEOSHOW MEDIA STUDIO — C2PA 2.4 dual-binding manifest builder
 * (REQ-M3.1, ADR-2026-09-15 §C2PA).
 *
 * Provenance has two binding layers, and they fail in opposite directions:
 *
 *   HARD binding  — a SHA-256 over the asset's ISO-BMFF box range(s), recorded
 *                   in a `c2pa.hash.bmff.v2` assertion with explicit
 *                   `exclusions`. Byte-exact: any re-mux invalidates it. That is
 *                   the point — it proves the bytes are the bytes.
 *   SOFT binding  — a `c2pa.soft-binding` assertion carrying a resolution URI.
 *                   Survives re-encoding, because it is resolved against a
 *                   fingerprint/watermark service rather than the bytes.
 *
 * A manifest carrying only one of the two is half-provenance: hard-only dies on
 * the first transcode, soft-only proves nothing about the master. This module
 * REQUIRES both, which is what "dual-binding" means here.
 *
 * C2PA manifests are CBOR; this module carries a deterministic (RFC 8949 §4.2.1
 * canonical-form, integer-only subset — non-integer numbers are refused rather
 * than mis-encoded) CBOR encoder so the produced claim is byte-stable and
 * independently re-encodable without a dependency. Signing (`c2pa.signature`)
 * is the caller's concern — this module emits an unsigned claim and the exact
 * digest it commits to.
 */

import { assertHonestClaimLanguage } from '../qc/broadcast-receipt.ts';

/** Classified C2PA refusals — loud, stable codes, never silent. */
export const C2paErrorCode = {
	CLAIM_LANGUAGE_REFUSED: 'c2pa_claim_language_refused',
	INVALID_ASSET: 'c2pa_invalid_asset',
	INVALID_BMFF: 'c2pa_invalid_bmff',
	MISSING_DUAL_BINDING: 'c2pa_missing_dual_binding',
	HARD_BINDING_MISMATCH: 'c2pa_hard_binding_mismatch',
	INVALID_SOFT_BINDING_URI: 'c2pa_invalid_soft_binding_uri',
	CRYPTO_UNAVAILABLE: 'c2pa_crypto_unavailable',
	UNSUPPORTED_VALUE: 'c2pa_unsupported_cbor_value'
} as const;

export type C2paErrorCodeValue = (typeof C2paErrorCode)[keyof typeof C2paErrorCode];

export class C2paError extends Error {
	readonly code: C2paErrorCodeValue;

	constructor(message: string, code: C2paErrorCodeValue) {
		super(message);
		this.name = 'C2paError';
		this.code = code;
	}
}

// ─── deterministic CBOR (RFC 8949 §4.2.1 canonical form) ────────────────────

function encodeHead(majorType: number, argument: number): Uint8Array {
	if (!Number.isInteger(argument) || argument < 0) {
		throw new C2paError(
			`CBOR head argument must be a non-negative integer, got ${argument}`,
			C2paErrorCode.UNSUPPORTED_VALUE
		);
	}
	const major = majorType << 5;
	if (argument < 24) return new Uint8Array([major | argument]);
	if (argument <= 0xff) return new Uint8Array([major | 24, argument]);
	if (argument <= 0xffff)
		return new Uint8Array([major | 25, (argument >> 8) & 0xff, argument & 0xff]);
	if (argument <= 0xffffffff) {
		return new Uint8Array([
			major | 26,
			(argument >>> 24) & 0xff,
			(argument >>> 16) & 0xff,
			(argument >>> 8) & 0xff,
			argument & 0xff
		]);
	}
	throw new C2paError(
		`CBOR argument ${argument} exceeds 32-bit range`,
		C2paErrorCode.UNSUPPORTED_VALUE
	);
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
	const total = parts.reduce((sum, part) => sum + part.length, 0);
	const out = new Uint8Array(total);
	let offset = 0;
	for (const part of parts) {
		out.set(part, offset);
		offset += part.length;
	}
	return out;
}

/**
 * Canonical-form CBOR encoding.
 *
 * Map keys are ordered by encoded-key length then bytewise (RFC 8949 §4.2.1),
 * so the same logical claim always serializes to identical bytes — a property
 * the hard-binding digest depends on.
 */
export function cborEncode(value: unknown): Uint8Array {
	if (value === null) return new Uint8Array([0xf6]);
	if (value === undefined) {
		throw new C2paError(
			'CBOR has no undefined value; omit the field instead',
			C2paErrorCode.UNSUPPORTED_VALUE
		);
	}
	if (typeof value === 'boolean') return new Uint8Array([value ? 0xf5 : 0xf4]);
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) {
			throw new C2paError(
				`CBOR cannot encode non-finite number ${value}`,
				C2paErrorCode.UNSUPPORTED_VALUE
			);
		}
		if (Number.isInteger(value) && value >= 0) return encodeHead(0, value);
		if (Number.isInteger(value) && value < 0) return encodeHead(1, -value - 1);
		// Non-integer numbers are REFUSED rather than encoded as float64: RFC 8949
		// §4.2.1 canonical form requires the shortest float that round-trips, and a
		// always-float64 encoder would silently produce non-canonical bytes for
		// 1.5-style values. The C2PA claim subset carries none (timestamps are
		// strings), so refusing is the honest boundary.
		throw new C2paError(
			`Non-integer number ${value} is not encodable in the canonical CBOR subset — use a string`,
			C2paErrorCode.UNSUPPORTED_VALUE
		);
	}
	if (typeof value === 'string') {
		const utf8 = new TextEncoder().encode(value);
		return concatBytes([encodeHead(3, utf8.length), utf8]);
	}
	if (value instanceof Uint8Array) {
		return concatBytes([encodeHead(2, value.length), value]);
	}
	if (Array.isArray(value)) {
		return concatBytes([encodeHead(4, value.length), ...value.map((item) => cborEncode(item))]);
	}
	if (typeof value === 'object') {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, item]) => item !== undefined)
			.map(([key, item]) => [cborEncode(key), cborEncode(item)] as const);
		// Canonical ordering: by encoded key length, then bytewise.
		entries.sort((left, right) => {
			if (left[0].length !== right[0].length) return left[0].length - right[0].length;
			for (let i = 0; i < left[0].length; i += 1) {
				if (left[0][i] !== right[0][i]) return left[0][i] - right[0][i];
			}
			return 0;
		});
		return concatBytes([encodeHead(5, entries.length), ...entries.flatMap(([k, v]) => [k, v])]);
	}
	throw new C2paError(
		`Unsupported CBOR value type: ${typeof value}`,
		C2paErrorCode.UNSUPPORTED_VALUE
	);
}

// ─── ISO-BMFF box walking + hard binding ────────────────────────────────────

export interface BmffBox {
	type: string;
	/** Byte offset of the box's first byte in the asset. */
	offset: number;
	/** Total box size in bytes, header included. */
	size: number;
	/** 8, 12 (uuid) or 16 (largesize) header bytes. */
	headerSize: number;
	uuid?: Uint8Array;
}

const MAX_BOX_DEPTH = 64;

/**
 * Walk the top-level ISO-BMFF boxes.
 *
 * Refuses anything that is not a well-formed box stream (`c2pa_invalid_bmff`)
 * rather than silently hashing a truncated view — a mis-parsed box list would
 * produce a hard binding that "verifies" against the wrong byte range.
 */
export function parseBmffBoxes(bytes: Uint8Array, offset = 0, end?: number, depth = 0): BmffBox[] {
	if (!(bytes instanceof Uint8Array)) {
		throw new C2paError('BMFF asset must be a byte array', C2paErrorCode.INVALID_ASSET);
	}
	if (depth > MAX_BOX_DEPTH) {
		throw new C2paError('BMFF box nesting exceeds the depth limit', C2paErrorCode.INVALID_BMFF);
	}
	const limit = end ?? bytes.length;
	const boxes: BmffBox[] = [];
	let cursor = offset;
	while (cursor + 8 <= limit) {
		const view = new DataView(bytes.buffer, bytes.byteOffset + cursor, limit - cursor);
		const size32 = view.getUint32(0, false);
		const type = String.fromCharCode(
			bytes[cursor + 4],
			bytes[cursor + 5],
			bytes[cursor + 6],
			bytes[cursor + 7]
		);
		if (!/^[\x20-\x7e]{4}$/.test(type)) {
			throw new C2paError(`Invalid BMFF box type at offset ${cursor}`, C2paErrorCode.INVALID_BMFF);
		}
		let headerSize = 8;
		let size = size32;
		if (size32 === 1) {
			if (cursor + 16 > limit) {
				throw new C2paError(
					`Truncated largesize box at offset ${cursor}`,
					C2paErrorCode.INVALID_BMFF
				);
			}
			const large = new DataView(bytes.buffer, bytes.byteOffset + cursor, 16).getBigUint64(
				8,
				false
			);
			if (large > BigInt(Number.MAX_SAFE_INTEGER)) {
				throw new C2paError(
					`BMFF box size too large at offset ${cursor}`,
					C2paErrorCode.INVALID_BMFF
				);
			}
			size = Number(large);
			headerSize = 16;
		} else if (size32 === 0) {
			// Box extends to the end of the enclosing range.
			size = limit - cursor;
		}
		const uuidOffset = cursor + headerSize;
		const uuid =
			type === 'uuid' && uuidOffset + 16 <= limit
				? bytes.slice(uuidOffset, uuidOffset + 16)
				: undefined;
		if (uuid) headerSize += 16;
		if (size < headerSize || cursor + size > limit) {
			throw new C2paError(
				`BMFF box '${type}' at offset ${cursor} declares size ${size}, which exceeds the asset`,
				C2paErrorCode.INVALID_BMFF
			);
		}
		boxes.push({ type, offset: cursor, size, headerSize, uuid });
		cursor += size;
	}
	if (cursor !== limit) {
		throw new C2paError(
			`BMFF box stream ends at ${cursor} but the asset extends to ${limit} — trailing bytes are not a box`,
			C2paErrorCode.INVALID_BMFF
		);
	}
	return boxes;
}

export interface HashExclusion {
	/** `uuid` excludes one box by its 16-byte extended type. */
	kind: 'uuid' | 'box-type' | 'range';
	uuid?: Uint8Array;
	type?: string;
	offset?: number;
	length?: number;
}

export interface HardBinding {
	algorithm: 'sha256';
	/** `c2pa.hash.bmff.v2`-style exclusion records. */
	exclusions: HashExclusion[];
	/** Hex SHA-256 over the included byte ranges. */
	digest: string;
}

function hex(bytes: Uint8Array): string {
	return Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
}

function sha256(bytes: Uint8Array): Promise<Uint8Array> {
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) {
		throw new C2paError(
			'WebCrypto SubtleCrypto is unavailable — the hard binding cannot be computed',
			C2paErrorCode.CRYPTO_UNAVAILABLE
		);
	}
	return subtle.digest('SHA-256', bytes as unknown as BufferSource).then((d) => new Uint8Array(d));
}

function excludedRanges(
	boxes: BmffBox[],
	exclusions: readonly HashExclusion[]
): Array<[number, number]> {
	const ranges: Array<[number, number]> = [];
	for (const exclusion of exclusions) {
		if (exclusion.kind === 'uuid') {
			if (!exclusion.uuid || exclusion.uuid.length !== 16) {
				throw new C2paError('A uuid exclusion requires a 16-byte uuid', C2paErrorCode.INVALID_BMFF);
			}
			for (const box of boxes) {
				if (box.type === 'uuid' && box.uuid && hex(box.uuid) === hex(exclusion.uuid)) {
					ranges.push([box.offset, box.size]);
				}
			}
		} else if (exclusion.kind === 'box-type') {
			for (const box of boxes) {
				if (box.type === exclusion.type) ranges.push([box.offset, box.size]);
			}
		} else {
			if (!Number.isInteger(exclusion.offset) || !Number.isInteger(exclusion.length)) {
				throw new C2paError(
					'A range exclusion requires integer offset and length',
					C2paErrorCode.INVALID_BMFF
				);
			}
			ranges.push([exclusion.offset as number, exclusion.length as number]);
		}
	}
	return ranges.sort((a, b) => a[0] - b[0]);
}

/**
 * Compute the hard binding over an ISO-BMFF asset with exclusions.
 *
 * The C2PA `uuid` box carrying the manifest MUST be excluded — a manifest that
 * hashes itself can never verify. Callers are expected to pass that exclusion;
 * this function does not assume it silently.
 */
export async function computeHardBinding(input: {
	bytes: Uint8Array;
	exclusions?: readonly HashExclusion[];
	boxes?: BmffBox[];
}): Promise<HardBinding> {
	const boxes = input.boxes ?? parseBmffBoxes(input.bytes);
	const exclusions = input.exclusions ?? [];
	const ranges = excludedRanges(boxes, exclusions);

	// Build the included byte stream (asset minus exclusions), in file order.
	const parts: Uint8Array[] = [];
	let cursor = 0;
	for (const [offset, length] of ranges) {
		if (offset < cursor) {
			throw new C2paError(
				'Overlapping hash exclusions are not supported',
				C2paErrorCode.INVALID_BMFF
			);
		}
		if (offset > input.bytes.length || offset + length > input.bytes.length) {
			throw new C2paError('A hash exclusion extends past the asset', C2paErrorCode.INVALID_BMFF);
		}
		if (offset > cursor) parts.push(input.bytes.slice(cursor, offset));
		cursor = offset + length;
	}
	if (cursor < input.bytes.length) parts.push(input.bytes.slice(cursor));

	const digest = await sha256(concatBytes(parts));
	return { algorithm: 'sha256', exclusions: [...exclusions], digest: hex(digest) };
}

// ─── manifest assembly ──────────────────────────────────────────────────────

/** C2PA 2.4 soft-binding assertion label. */
export const SOFT_BINDING_LABEL = 'c2pa.soft-binding';
/** C2PA 2.4 BMFF hard-binding assertion label. */
export const BMFF_HASH_LABEL = 'c2pa.hash.bmff.v2';

export interface SoftBinding {
	/** Resolution endpoint the verifier calls when the hard binding fails. */
	resolutionUri: string;
	/** Algorithm the service extracts (e.g. a MERT neural embedding). */
	algorithm: string;
	/** Opaque service-side identifier for this asset's soft fingerprint. */
	value: string;
}

export interface C2paManifestInput {
	/** Asset locator (e.g. `media://sha256/<hex>`). */
	assetLocator: string;
	assetBytes: Uint8Array;
	/** `uuid` of the C2PA box to exclude from the hard binding. */
	manifestBoxUuid?: Uint8Array;
	softBinding: SoftBinding;
	/** Claim generator string, e.g. `OCMECreatorCubicle/1.0`. */
	claimGenerator: string;
	/** ISO-8601 creation timestamp; injected so the claim is reproducible. */
	createdAt: string;
	/** Optional human-readable title. */
	title?: string;
}

export interface C2paManifest {
	/** `c2pa.claim.v2` claim body. */
	claim: Record<string, unknown>;
	/** Assertion label → decoded assertion value. */
	assertions: Record<string, unknown>;
	hardBinding: HardBinding;
	softBinding: SoftBinding;
	/** Canonical CBOR of `{ claim, assertions }` — the bytes a signature covers. */
	claimCbor: Uint8Array;
	/** SHA-256 hex of `claimCbor`, the digest a signature should cover. */
	claimDigest: string;
}

const URI_RE = /^https?:\/\/[^\s]+$/i;

/**
 * Build a C2PA 2.4 dual-binding manifest.
 *
 * Refuses when either binding is absent or malformed: soft-binding URI must be
 * an absolute http(s) URL, and the hard binding must hash a non-empty asset.
 */
export async function buildC2paManifest(input: C2paManifestInput): Promise<C2paManifest> {
	if (!(input.assetBytes instanceof Uint8Array) || input.assetBytes.length === 0) {
		throw new C2paError('A non-empty asset is required', C2paErrorCode.INVALID_ASSET);
	}
	if (!input.assetLocator || typeof input.assetLocator !== 'string') {
		throw new C2paError('An asset locator is required', C2paErrorCode.INVALID_ASSET);
	}
	if (!input.softBinding || typeof input.softBinding.resolutionUri !== 'string') {
		throw new C2paError(
			'A soft binding is required (dual binding is mandatory)',
			C2paErrorCode.MISSING_DUAL_BINDING
		);
	}
	if (!URI_RE.test(input.softBinding.resolutionUri)) {
		throw new C2paError(
			`Soft binding resolution URI must be an absolute http(s) URL, got ${JSON.stringify(input.softBinding.resolutionUri)}`,
			C2paErrorCode.INVALID_SOFT_BINDING_URI
		);
	}
	if (!input.softBinding.algorithm || !input.softBinding.value) {
		throw new C2paError(
			'Soft binding requires algorithm and value',
			C2paErrorCode.MISSING_DUAL_BINDING
		);
	}
	if (!input.claimGenerator) {
		throw new C2paError('A claim generator is required', C2paErrorCode.MISSING_DUAL_BINDING);
	}
	try {
		assertHonestClaimLanguage(
			[input.claimGenerator, input.assetLocator, input.title ?? '', input.softBinding.resolutionUri].join(
				' '
			)
		);
	} catch {
		throw new C2paError(
			'Claim language refused: a manifest is not published, registered, paid, or trusted',
			C2paErrorCode.CLAIM_LANGUAGE_REFUSED
		);
	}

	const boxes = parseBmffBoxes(input.assetBytes);
	const exclusions: HashExclusion[] = [];
	if (input.manifestBoxUuid) {
		if (input.manifestBoxUuid.length !== 16) {
			throw new C2paError('manifestBoxUuid must be 16 bytes', C2paErrorCode.INVALID_BMFF);
		}
		exclusions.push({ kind: 'uuid', uuid: input.manifestBoxUuid });
	}
	const hardBinding = await computeHardBinding({ bytes: input.assetBytes, exclusions, boxes });

	const assertions: Record<string, unknown> = {
		[BMFF_HASH_LABEL]: {
			algorithm: hardBinding.algorithm,
			digest: hardBinding.digest,
			exclusions: hardBinding.exclusions.map((exclusion) => {
				if (exclusion.kind === 'uuid')
					return { type: 'uuid', uuid: hex(exclusion.uuid ?? new Uint8Array(0)) };
				if (exclusion.kind === 'box-type') return { type: exclusion.type };
				return { offset: exclusion.offset, length: exclusion.length };
			})
		},
		[SOFT_BINDING_LABEL]: {
			algorithm: input.softBinding.algorithm,
			value: input.softBinding.value,
			resolutionUri: input.softBinding.resolutionUri
		},
		'c2pa.actions.v2': {
			actions: [
				{
					action: 'c2pa.created',
					digitalSourceType:
						'http://cv.iptc.org/newscodes/digitalsourcetype/trainedAlgorithmicMedia'
				}
			]
		}
	};

	const claim = {
		'@context': 'https://c2pa.org/specifications/specifications/2.4/context.json',
		claim_generator: input.claimGenerator,
		'c2pa.claim.v2': {
			asset: input.assetLocator,
			created: input.createdAt,
			...(input.title ? { title: input.title } : {}),
			box_count: boxes.length,
			assertions: Object.keys(assertions).sort()
		}
	};

	const claimCbor = cborEncode({ claim, assertions });
	const claimDigest = hex(await sha256(claimCbor));

	return { claim, assertions, hardBinding, softBinding: input.softBinding, claimCbor, claimDigest };
}

/**
 * Recompute the hard binding over an asset and compare it to a manifest's
 * recorded digest. A mismatch is a `false` verdict (the caller decides whether
 * to fall back to soft-binding resolution), never a throw — a modified asset is
 * the expected real-world case, not an error.
 */
export async function verifyHardBinding(input: {
	bytes: Uint8Array;
	manifest: Pick<C2paManifest, 'hardBinding'>;
}): Promise<boolean> {
	const recomputed = await computeHardBinding({
		bytes: input.bytes,
		exclusions: input.manifest.hardBinding.exclusions
	});
	return recomputed.digest === input.manifest.hardBinding.digest;
}
