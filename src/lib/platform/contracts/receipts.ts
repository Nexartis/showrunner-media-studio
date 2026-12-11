// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

export type ReceiptErrorCode =
	| 'receipt_canonicalization_failed'
	| 'receipt_sign_failed';

export class ReceiptError extends Error {
	readonly code: ReceiptErrorCode;
	constructor(code: ReceiptErrorCode, message: string) {
		super(message);
		this.name = 'ReceiptError';
		this.code = code;
	}
}

export interface ReceiptEnvelope {
	schema_version: 1;
	receipt_id: string;
	issued_at_ms: number;
	signer_did: string;
	signer_pubkey_b64: string;
	signer_key_ref: string;
	payload_hash_alg: 'sha256';
	payload_hash: string;
	signature_alg: 'ed25519';
	signature_b64: string;
}

function canon(value: unknown): string {
	if (value === null) return 'null';
	const t = typeof value;
	if (t === 'boolean') return value ? 'true' : 'false';
	if (t === 'number') {
		const n = value as number;
		if (!Number.isFinite(n)) {
			throw new ReceiptError(
				'receipt_canonicalization_failed',
				`non-finite number in payload (${String(n)}) — illegal JSON`
			);
		}
		return JSON.stringify(n);
	}
	if (t === 'string') return JSON.stringify(value);
	if (t === 'bigint' || t === 'symbol' || t === 'function' || t === 'undefined') {
		throw new ReceiptError('receipt_canonicalization_failed', `unsupported JSON type in payload: ${t}`);
	}
	if (Array.isArray(value)) {
		return `[${value.map((v) => canon(v)).join(',')}]`;
	}
	const obj = value as Record<string, unknown>;
	const keys = Object.keys(obj)
		.filter((k) => obj[k] !== undefined)
		.sort();
	const parts: string[] = [];
	for (const k of keys) {
		parts.push(`${JSON.stringify(k)}:${canon(obj[k])}`);
	}
	return `{${parts.join(',')}}`;
}

/**
 * RFC 8785 (subset) JSON Canonicalization Scheme — sorts keys ASC by UTF-16.
 */
export function canonicaliseJson(value: unknown): string {
	try {
		return canon(value);
	} catch (err) {
		if (err instanceof ReceiptError) throw err;
		const m = err instanceof Error ? err.message : String(err);
		throw new ReceiptError('receipt_canonicalization_failed', `payload did not round-trip through JCS: ${m}`);
	}
}

const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Coin an `rc-` prefixed Crockford Base32 ULID receipt identifier.
 */
export function coinReceiptId(now = Date.now()): string {
	const bytes = new Uint8Array(16);
	let ts = Math.max(0, Math.floor(now)) % 2 ** 48;
	for (let i = 5; i >= 0; i--) {
		bytes[i] = ts & 0xff;
		ts = Math.floor(ts / 256);
	}
	const rand = new Uint8Array(10);
	if (!globalThis.crypto?.getRandomValues) {
		throw new ReceiptError(
			'receipt_sign_failed',
			'globalThis.crypto.getRandomValues is unavailable — coinReceiptId requires a CSPRNG'
		);
	}
	globalThis.crypto.getRandomValues(rand);
	for (let i = 0; i < 10; i++) {
		bytes[6 + i] = rand[i] ?? 0;
	}
	let acc = 0n;
	for (const b of bytes) acc = (acc << 8n) + BigInt(b);
	acc <<= 2n;
	let out = '';
	for (let i = 25; i >= 0; i--) {
		const idx = Number(acc & 31n);
		out = (CROCKFORD[idx] ?? '0') + out;
		acc >>= 5n;
	}
	return `rc-${out}`;
}
