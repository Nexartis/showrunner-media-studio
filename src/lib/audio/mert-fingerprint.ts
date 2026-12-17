// SPDX-License-Identifier: MIT
/**
 * MUSICVIDEOSHOW MEDIA STUDIO — MERT 256-dim neural audio fingerprint contracts
 * (REQ-M3.2, ADR-043).
 *
 * The MERT foundation encoder produces a 256-dimension semantic audio embedding
 * that survives time-stretching, pitch-shifting, and re-compression — the
 * property a perceptual soft binding needs and a byte hash cannot provide.
 *
 * EDGE CONSTRAINT (verified in architecture review, Cycle 1): the full
 * PyTorch/ONNX MERT model cannot run in a Cloudflare Worker (128 MB memory cap),
 * so extraction happens on a dedicated off-edge compute lane and only a 256-dim
 * vector crosses the boundary. This module therefore implements the CONTRACT —
 * request shape, response validation, normalization, similarity, stable id —
 * not the model. That split is deliberate and named.
 *
 * THE HARD RULE: there is NO degraded fallback. A missing extractor must refuse
 * loudly. Substituting a zero vector (or an all-ones vector) would make every
 * asset "similar" to every other and silently poison the 3-way integrity audit.
 */

/** Classified MERT refusals — loud, stable codes, never silent. */
export const MertErrorCode = {
	EXTRACTOR_UNAVAILABLE: 'mert_extractor_unavailable',
	INVALID_DIMENSION: 'mert_invalid_dimension',
	NON_FINITE_COMPONENT: 'mert_non_finite_component',
	ZERO_VECTOR: 'mert_zero_vector',
	INVALID_RESPONSE: 'mert_invalid_response',
	INVALID_REQUEST: 'mert_invalid_request',
	CRYPTO_UNAVAILABLE: 'mert_crypto_unavailable'
} as const;

export type MertErrorCodeValue = (typeof MertErrorCode)[keyof typeof MertErrorCode];

export class MertError extends Error {
	readonly code: MertErrorCodeValue;

	constructor(message: string, code: MertErrorCodeValue) {
		super(message);
		this.name = 'MertError';
		this.code = code;
	}
}

/** MERT produces a 256-dim embedding at this revision. */
export const MERT_EMBEDDING_DIM = 256;
/** The embedding model identity pinned into every fingerprint. */
export const MERT_MODEL_ID = 'm-a-p/MERT-v1-95M';
export const MERT_MODEL_REVISION = 'mert-v1.0-256d';

/** Below this cosine similarity two embeddings are treated as different works. */
export const MERT_MATCH_THRESHOLD = 0.92;

export interface MertEmbedding {
	/** Always `MERT_EMBEDDING_DIM`; validated on construction. */
	dimension: number;
	/** Unnormalized (raw pooled) embedding components. */
	vector: number[];
	model: string;
	modelRevision: string;
	/** True only when `vector` has been L2-normalized in place. */
	l2Normalized: boolean;
}

export interface MertExtractionRequest {
	schemaVersion: 'mert-extraction/v1';
	assetLocator: string;
	sampleRateHz: number;
	/** Analysis window in seconds. */
	windowSeconds: number;
	/** Fraction of the window advanced between frames. */
	hopFraction: number;
	/** Statistic pooled across frames into the single 256-dim vector. */
	pooling: 'mean' | 'max' | 'cls';
	model: string;
	modelRevision: string;
}

export interface MertExtractionResponse {
	schemaVersion: 'mert-extraction/v1';
	assetLocator: string;
	model: string;
	modelRevision: string;
	dimension: number;
	/** Raw components, JSON numbers. */
	vector: number[];
	/** Optional service-side confidence in [0,1]. */
	confidence?: number;
}

/**
 * Refuse when no extraction backend is configured. A caller MUST surface this;
 * there is no zero-vector substitute.
 */
export function assertExtractorAvailable(backend: unknown): void {
	if (!backend) {
		throw new MertError(
			'No MERT extraction backend is configured — neural fingerprints are unavailable. ' +
				'Refusing rather than substituting a placeholder vector, which would corrupt similarity matching.',
			MertErrorCode.EXTRACTOR_UNAVAILABLE
		);
	}
}

/** Validate a raw embedding vector; every deviation is a loud classified refusal. */
export function validateMertEmbedding(
	vector: unknown,
	expectedDimension: number = MERT_EMBEDDING_DIM
): number[] {
	if (!Array.isArray(vector)) {
		throw new MertError(
			'A MERT embedding must be an array of numbers',
			MertErrorCode.INVALID_DIMENSION
		);
	}
	if (vector.length !== expectedDimension) {
		throw new MertError(
			`A MERT embedding must have exactly ${expectedDimension} dimensions, got ${vector.length}`,
			MertErrorCode.INVALID_DIMENSION
		);
	}
	const out = new Array<number>(vector.length);
	let magnitude = 0;
	for (let i = 0; i < vector.length; i += 1) {
		const component = vector[i];
		if (typeof component !== 'number' || !Number.isFinite(component)) {
			throw new MertError(
				`MERT embedding component ${i} is not a finite number (got ${String(component)})`,
				MertErrorCode.NON_FINITE_COMPONENT
			);
		}
		out[i] = component;
		magnitude += component * component;
	}
	const norm = Math.sqrt(magnitude);
	if (norm === 0) {
		throw new MertError(
			'MERT embedding is the zero vector — refusing (it would match every other zero vector)',
			MertErrorCode.ZERO_VECTOR
		);
	}
	if (!Number.isFinite(norm)) {
		throw new MertError(
			'MERT embedding magnitude overflowed or is non-finite',
			MertErrorCode.NON_FINITE_COMPONENT
		);
	}
	return out;
}

/** L2-normalize a vector to unit length (idempotent on an already-unit vector). */
export function l2Normalize(vector: readonly number[]): number[] {
	const validated = validateMertEmbedding(vector);
	let sumOfSquares = 0;
	for (const component of validated) sumOfSquares += component * component;
	const magnitude = Math.sqrt(sumOfSquares);
	if (!Number.isFinite(magnitude) || magnitude === 0) {
		throw new MertError(
			'Cannot normalize vector with non-finite or zero magnitude',
			MertErrorCode.NON_FINITE_COMPONENT
		);
	}
	return validated.map((component) => component / magnitude);
}

/** Cosine similarity in [-1, 1]; refuses mismatched or degenerate inputs. */
export function cosineSimilarity(left: readonly number[], right: readonly number[]): number {
	const a = validateMertEmbedding(left);
	const b = validateMertEmbedding(right);
	if (a.length !== b.length) {
		throw new MertError(
			'Cosine similarity requires equal dimensions',
			MertErrorCode.INVALID_DIMENSION
		);
	}
	let dot = 0;
	let normA = 0;
	let normB = 0;
	for (let i = 0; i < a.length; i += 1) {
		dot += a[i] * b[i];
		normA += a[i] * a[i];
		normB += b[i] * b[i];
	}
	const denominator = Math.sqrt(normA) * Math.sqrt(normB);
	if (denominator === 0 || !Number.isFinite(denominator) || !Number.isFinite(dot)) {
		throw new MertError(
			'Cosine similarity is undefined for zero or non-finite vectors',
			denominator === 0 ? MertErrorCode.ZERO_VECTOR : MertErrorCode.NON_FINITE_COMPONENT
		);
	}
	// Clamp for floating-point excursions just outside [-1, 1].
	return Math.max(-1, Math.min(1, dot / denominator));
}

/** True when two embeddings are the same work at the pinned threshold. */
export function isMertMatch(
	left: readonly number[],
	right: readonly number[],
	threshold: number = MERT_MATCH_THRESHOLD
): boolean {
	return cosineSimilarity(left, right) >= threshold;
}

/**
 * Symmetric int8 quantization for storage (D1/KV): `[-1,1] → [-127,127]`.
 *
 * Returns the quantized bytes plus the scale needed to dequantize. Refuses an
 * out-of-range component rather than silently clamping — a clamp is a silent
 * fingerprint change.
 */
export function quantizeInt8(normalized: readonly number[]): {
	bytes: Int8Array;
	scale: number;
} {
	const vector = validateMertEmbedding(normalized);
	const scale = 127;
	const bytes = new Int8Array(vector.length);
	for (let i = 0; i < vector.length; i += 1) {
		const component = vector[i];
		if (component < -1 || component > 1) {
			throw new MertError(
				`Quantization expects an L2-normalized component in [-1,1]; component ${i} = ${component}. ` +
					'Run l2Normalize first — clamping would silently change the fingerprint.',
				MertErrorCode.INVALID_DIMENSION
			);
		}
		bytes[i] = Math.round(component * scale);
	}
	return { bytes, scale };
}

export function dequantizeInt8(bytes: Int8Array, scale = 127): number[] {
	if (!(bytes instanceof Int8Array)) {
		throw new MertError('dequantizeInt8 requires an Int8Array', MertErrorCode.INVALID_RESPONSE);
	}
	if (bytes.length !== MERT_EMBEDDING_DIM) {
		throw new MertError(
			`Quantized MERT fingerprint must be ${MERT_EMBEDDING_DIM} bytes, got ${bytes.length}`,
			MertErrorCode.INVALID_DIMENSION
		);
	}
	return Array.from(bytes, (byte) => byte / scale);
}

function hex(bytes: Uint8Array): string {
	return Array.from(bytes)
		.map((byte) => byte.toString(16).padStart(2, '0'))
		.join('');
}

/**
 * Stable fingerprint id: SHA-256 over `model|revision|int8-quantized vector`.
 *
 * Derived from the QUANTIZED bytes so the id is stable across floating-point
 * noise (the extractor is not bit-deterministic across hardware), while still
 * changing when the semantic embedding changes.
 */
export async function mertFingerprintId(embedding: {
	vector: readonly number[];
	model?: string;
	modelRevision?: string;
}): Promise<string> {
	const normalized = l2Normalize(embedding.vector);
	const { bytes } = quantizeInt8(normalized);
	const subtle = globalThis.crypto?.subtle;
	if (!subtle) {
		throw new MertError(
			'WebCrypto SubtleCrypto is unavailable — cannot derive a fingerprint id',
			MertErrorCode.CRYPTO_UNAVAILABLE
		);
	}
	const material = new Uint8Array(4 + bytes.length);
	new DataView(material.buffer).setUint32(0, bytes.length, false);
	material.set(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), 4);
	const prefix = new TextEncoder().encode(
		`${embedding.model ?? MERT_MODEL_ID}|${embedding.modelRevision ?? MERT_MODEL_REVISION}|`
	);
	const payload = new Uint8Array(prefix.length + material.length);
	payload.set(prefix, 0);
	payload.set(material, prefix.length);
	const digest = await subtle.digest('SHA-256', payload as unknown as BufferSource);
	return `mert:${hex(new Uint8Array(digest))}`;
}

/** Build the extraction request for the off-edge lane. */
export function createMertExtractionRequest(input: {
	assetLocator: string;
	sampleRateHz?: number;
	windowSeconds?: number;
	hopFraction?: number;
	pooling?: 'mean' | 'max' | 'cls';
}): MertExtractionRequest {
	if (!input.assetLocator || typeof input.assetLocator !== 'string') {
		throw new MertError('A non-empty asset locator is required', MertErrorCode.INVALID_REQUEST);
	}
	const sampleRateHz = input.sampleRateHz ?? 24000;
	const windowSeconds = input.windowSeconds ?? 10;
	const hopFraction = input.hopFraction ?? 0.5;
	if (typeof sampleRateHz !== 'number' || !Number.isFinite(sampleRateHz) || sampleRateHz <= 0) {
		throw new MertError('sampleRateHz must be a positive finite number', MertErrorCode.INVALID_REQUEST);
	}
	if (typeof windowSeconds !== 'number' || !Number.isFinite(windowSeconds) || windowSeconds <= 0) {
		throw new MertError('windowSeconds must be a positive finite number', MertErrorCode.INVALID_REQUEST);
	}
	if (typeof hopFraction !== 'number' || !Number.isFinite(hopFraction) || hopFraction <= 0 || hopFraction > 1) {
		throw new MertError('hopFraction must be in (0, 1]', MertErrorCode.INVALID_REQUEST);
	}
	return {
		schemaVersion: 'mert-extraction/v1',
		assetLocator: input.assetLocator,
		sampleRateHz,
		windowSeconds,
		hopFraction,
		pooling: input.pooling ?? 'mean',
		model: MERT_MODEL_ID,
		modelRevision: MERT_MODEL_REVISION
	};
}

/**
 * Validate an untrusted extractor response into a `MertEmbedding`.
 *
 * Refuses a schema-version drift, a model/revision mismatch, a wrong dimension,
 * a non-finite component, or a zero vector — the extractor lane is a separate
 * process, so its output is untrusted input.
 */
export function parseMertExtractionResponse(
	untrusted: unknown,
	request?: Pick<MertExtractionRequest, 'assetLocator' | 'model' | 'modelRevision'>
): MertEmbedding {
	if (!untrusted || typeof untrusted !== 'object') {
		throw new MertError('Extractor response must be an object', MertErrorCode.INVALID_RESPONSE);
	}
	const response = untrusted as Partial<MertExtractionResponse>;
	if (response.schemaVersion !== 'mert-extraction/v1') {
		throw new MertError(
			`Unexpected extractor schema version ${JSON.stringify(response.schemaVersion)}`,
			MertErrorCode.INVALID_RESPONSE
		);
	}
	if (!response.assetLocator || typeof response.assetLocator !== 'string') {
		throw new MertError(
			'Extractor response is missing assetLocator',
			MertErrorCode.INVALID_RESPONSE
		);
	}
	if (request?.assetLocator && response.assetLocator !== request.assetLocator) {
		throw new MertError(
			`Extractor response is for ${response.assetLocator}, not the requested ${request.assetLocator}`,
			MertErrorCode.INVALID_RESPONSE
		);
	}
	const model = response.model ?? MERT_MODEL_ID;
	const modelRevision = response.modelRevision ?? MERT_MODEL_REVISION;
	if (request && (model !== request.model || modelRevision !== request.modelRevision)) {
		throw new MertError(
			`Extractor returned model ${model}@${modelRevision}, expected ${request.model}@${request.modelRevision}`,
			MertErrorCode.INVALID_RESPONSE
		);
	}
	if (response.dimension !== undefined && response.dimension !== MERT_EMBEDDING_DIM) {
		throw new MertError(
			`Extractor declared dimension ${response.dimension}, expected ${MERT_EMBEDDING_DIM}`,
			MertErrorCode.INVALID_DIMENSION
		);
	}
	return {
		dimension: MERT_EMBEDDING_DIM,
		vector: validateMertEmbedding(response.vector),
		model,
		modelRevision,
		l2Normalized: false
	};
}
