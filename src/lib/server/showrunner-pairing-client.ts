// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

/**
 * 1-Click Ephemeral AEAD Pairing Client for AIMVS Showrunner Media Studio <-> Showrunner Cubi v2.
 *
 * Security invariants:
 * - Zero secrets in query parameters: `#k` travels strictly in URL `#fragment` client-side.
 * - Strict URL & SSRF validation via `validateDesktopShowrunnerUrl`.
 * - Trusted origin gating: canonical Showrunner/OCME hosts, `SHOWRUNNER_ALLOWED_ORIGINS`,
 *   or persisted `pairedShowrunnerOrigins` are auto-trusted; custom origins require explicit
 *   operator confirmation (`allowCustomOrigin: true`).
 * - Decrypts AES-256-GCM (12-byte IV, 16-byte trailing auth tag) and verifies `siteOrigin`
 *   match and `issuedAt` freshness window (`<= 5 min`, `>= -60s`).
 */

import { createDecipheriv, randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
	readStoredDesktopSession,
	resolveDesktopIntakeRoot,
	selectDesktopShowrunner,
	toPublicDesktopSession,
	validateDesktopShowrunnerUrl,
	writeStoredDesktopSession,
	type PublicDesktopShowrunnerSession,
	type StoredDesktopShowrunnerSession
} from './local-showrunner-session';
import { parseExtraShowrunnerOrigins, PLANE_ORIGINS, type SelectableEnv } from './studio-env';

export const PAIR_CODE_RE = /^pair_[a-f0-9]{48,64}$/u;
export const EPHEMERAL_KEY_B64URL_RE = /^[A-Za-z0-9_-]{43}=?$/u;
const STANDARD_B64_RE = /^[A-Za-z0-9+/]+={0,2}$/u;
const MAX_PAIR_AGE_MS = 5 * 60_000;
const MAX_FUTURE_SKEW_MS = 60_000;
const MAX_CIPHERTEXT_B64_CHARS = 32_768;

export interface DecryptedShowrunnerPairingPayload {
	accessToken: string;
	refreshToken: string | null;
	siteOrigin: string;
	creatorEmail: string;
	issuedAt: number;
}

export type CompleteShowrunnerPairingResult =
	| {
			ok: true;
			siteOrigin: string;
			email: string;
			session: PublicDesktopShowrunnerSession;
			bindingWarning?: string;
	  }
	| {
			ok: false;
			code: string;
			status: number;
			message: string;
	  };

function resolveTrustedOriginsPath(explicitPath?: string): string {
	if (explicitPath?.trim()) return explicitPath.trim();
	const sessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH?.trim();
	if (sessionPath) return join(dirname(sessionPath), 'trusted-showrunner-origins.json');
	const dbPath = process.env.MEDIA_STUDIO_DB_PATH?.trim();
	if (dbPath) return join(dirname(dbPath), 'trusted-showrunner-origins.json');
	return join(dirname(resolveDesktopIntakeRoot()), 'trusted-showrunner-origins.json');
}

export function readPairedShowrunnerOrigins(filePath?: string): string[] {
	const target = resolveTrustedOriginsPath(filePath);
	if (!existsSync(target)) return [];
	try {
		const raw = JSON.parse(readFileSync(target, 'utf8')) as unknown;
		if (!Array.isArray(raw)) return [];
		return raw.filter((v): v is string => typeof v === 'string' && v.startsWith('http'));
	} catch {
		return [];
	}
}

export function addPairedShowrunnerOrigin(origin: string, filePath?: string): void {
	const validated = validateDesktopShowrunnerUrl(origin);
	if (!validated.ok) return;
	const target = resolveTrustedOriginsPath(filePath);
	const current = new Set(readPairedShowrunnerOrigins(target));
	current.add(validated.origin);
	mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
	const tmp = `${target}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	writeFileSync(tmp, `${JSON.stringify([...current], null, 2)}\n`, { mode: 0o600 });
	try {
		chmodSync(tmp, 0o600);
	} catch {
		// best-effort on non-POSIX
	}
	renameSync(tmp, target);
}

export function isCanonicalShowrunnerOrigin(rawOrigin: string): boolean {
	try {
		const parsed = new URL(rawOrigin);
		const host = parsed.hostname.toLowerCase();
		if (host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]') {
			return parsed.protocol === 'http:' || parsed.protocol === 'https:';
		}
		if (parsed.protocol !== 'https:') return false;
		if (PLANE_ORIGINS.prod.has(parsed.origin) || PLANE_ORIGINS.dev.has(parsed.origin)) {
			return true;
		}
		return (
			host === 'musicvideoshow.ai' ||
			host.endsWith('.musicvideoshow.ai') ||
			host === 'showrunner.link' ||
			host.endsWith('.showrunner.link') ||
			host.endsWith('.theric.link')
		);
	} catch {
		return false;
	}
}

export function isTrustedShowrunnerOrigin(
	rawOrigin: string,
	trustedOriginsPath?: string
): boolean {
	if (isCanonicalShowrunnerOrigin(rawOrigin)) return true;
	const extraEnv = parseExtraShowrunnerOrigins(process.env.SHOWRUNNER_ALLOWED_ORIGINS);
	if (extraEnv.includes(rawOrigin)) return true;
	const persisted = readPairedShowrunnerOrigins(trustedOriginsPath);
	return persisted.includes(rawOrigin);
}

function decodeBase64Url32(raw: string): Buffer {
	if (!EPHEMERAL_KEY_B64URL_RE.test(raw)) {
		throw new Error('Invalid pairing decryption key format.');
	}
	const buf = Buffer.from(raw, 'base64url');
	if (buf.length !== 32) {
		throw new Error('Pairing key must be 32 bytes.');
	}
	return buf;
}

function decodeStrictBase64(raw: string, maxChars: number): Buffer {
	if (typeof raw !== 'string' || !raw || raw.length > maxChars || !STANDARD_B64_RE.test(raw)) {
		throw new Error('Invalid base64 encoding in pairing exchange response.');
	}
	return Buffer.from(raw, 'base64');
}

export function decryptShowrunnerPairingPayload(
	ciphertextB64: string,
	ivB64: string,
	ephemeralKeyB64Url: string
): DecryptedShowrunnerPairingPayload {
	const key = decodeBase64Url32(ephemeralKeyB64Url);
	const iv = decodeStrictBase64(ivB64, 64);
	if (iv.length !== 12) {
		throw new Error('Invalid pairing IV length.');
	}
	const combined = decodeStrictBase64(ciphertextB64, MAX_CIPHERTEXT_B64_CHARS);
	if (combined.length <= 16) {
		throw new Error('Invalid pairing ciphertext payload.');
	}
	const ciphertext = combined.subarray(0, combined.length - 16);
	const authTag = combined.subarray(combined.length - 16);

	const decipher = createDecipheriv('aes-256-gcm', key, iv);
	decipher.setAuthTag(authTag);
	const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
	const parsed = JSON.parse(plaintext) as Record<string, unknown>;

	const accessToken = typeof parsed.accessToken === 'string' ? parsed.accessToken.trim() : '';
	if (!accessToken) {
		throw new Error('Decrypted pairing payload is missing accessToken.');
	}
	const refreshToken =
		typeof parsed.refreshToken === 'string' && parsed.refreshToken.trim()
			? parsed.refreshToken.trim()
			: null;
	const siteOrigin = typeof parsed.siteOrigin === 'string' ? parsed.siteOrigin.trim() : '';
	if (!siteOrigin) {
		throw new Error('Decrypted pairing payload is missing siteOrigin.');
	}
	const creatorEmailRaw =
		typeof parsed.creatorEmail === 'string'
			? parsed.creatorEmail
			: typeof parsed.email === 'string'
				? parsed.email
				: '';
	const issuedAt = typeof parsed.issuedAt === 'number' ? parsed.issuedAt : Number.NaN;
	if (!Number.isFinite(issuedAt)) {
		throw new Error('Decrypted pairing payload is missing issuedAt.');
	}

	return {
		accessToken,
		refreshToken,
		siteOrigin,
		creatorEmail: creatorEmailRaw.trim(),
		issuedAt
	};
}

function inferPlaneFromOrigin(origin: string): SelectableEnv {
	try {
		const url = new URL(origin);
		const host = url.hostname.toLowerCase();
		if (
			host.startsWith('dev.') ||
			host.includes('-dev.') ||
			host === 'localhost' ||
			host === '127.0.0.1' ||
			host === '::1'
		) {
			return 'dev';
		}
		if (PLANE_ORIGINS.dev.has(url.origin)) return 'dev';
		return 'prod';
	} catch {
		return 'prod';
	}
}

export async function completeShowrunnerPairing(input: {
	siteUrl: string;
	pairCode: string;
	ephemeralKey: string;
	allowCustomOrigin?: boolean;
	sessionPath?: string;
	trustedOriginsPath?: string;
	fetchFn?: typeof fetch;
	nowMs?: number;
}): Promise<CompleteShowrunnerPairingResult> {
	const validated = validateDesktopShowrunnerUrl(input.siteUrl);
	if (!validated.ok) {
		return {
			ok: false,
			code: 'invalid_showrunner_url',
			status: 400,
			message: validated.message
		};
	}

	const pairCode = (input.pairCode ?? '').trim();
	if (!PAIR_CODE_RE.test(pairCode)) {
		return {
			ok: false,
			code: 'invalid_pair_code',
			status: 400,
			message: 'Invalid pairing code format.'
		};
	}

	const ephemeralKey = (input.ephemeralKey ?? '').trim();
	if (!EPHEMERAL_KEY_B64URL_RE.test(ephemeralKey)) {
		return {
			ok: false,
			code: 'invalid_ephemeral_key',
			status: 400,
			message: 'Invalid ephemeral pairing key format.'
		};
	}

	const alreadyTrusted = isTrustedShowrunnerOrigin(validated.origin, input.trustedOriginsPath);
	if (!alreadyTrusted && !input.allowCustomOrigin) {
		return {
			ok: false,
			code: 'untrusted_custom_origin',
			status: 403,
			message: `Custom Showrunner domain ${validated.origin} requires explicit confirmation before pairing.`
		};
	}

	const fetchFn = input.fetchFn ?? fetch;
	let exchangeRes: Response;
	try {
		exchangeRes = await fetchFn(`${validated.origin}/api/studio/pair/exchange`, {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ pairCode }),
			redirect: 'error',
			signal: AbortSignal.timeout(10_000)
		});
	} catch (err) {
		return {
			ok: false,
			code: 'pairing_exchange_unreachable',
			status: 502,
			message: `Could not reach ${validated.origin}/api/studio/pair/exchange: ${
				err instanceof Error ? err.message : String(err)
			}`
		};
	}

	const exchangeJson = (await exchangeRes.json().catch(() => ({}))) as {
		ok?: boolean;
		siteOrigin?: string;
		ciphertextB64?: string;
		ivB64?: string;
		error?: string;
		message?: string;
	};
	if (
		!exchangeRes.ok ||
		!exchangeJson.ok ||
		!exchangeJson.ciphertextB64 ||
		!exchangeJson.ivB64
	) {
		return {
			ok: false,
			code: exchangeJson.error || 'pairing_exchange_failed',
			status: exchangeRes.status >= 400 ? exchangeRes.status : 502,
			message:
				exchangeJson.message ||
				exchangeJson.error ||
				'Pairing code was rejected, already used, or expired.'
		};
	}

	if (exchangeJson.siteOrigin) {
		const normalizedReturned = validateDesktopShowrunnerUrl(exchangeJson.siteOrigin);
		if (!normalizedReturned.ok || normalizedReturned.origin !== validated.origin) {
			return {
				ok: false,
				code: 'pairing_origin_mismatch',
				status: 403,
				message: 'Pairing exchange response origin did not match the target Showrunner site.'
			};
		}
	}

	let decrypted: DecryptedShowrunnerPairingPayload;
	try {
		decrypted = decryptShowrunnerPairingPayload(
			exchangeJson.ciphertextB64,
			exchangeJson.ivB64,
			ephemeralKey
		);
	} catch (err) {
		return {
			ok: false,
			code: 'pairing_decrypt_failed',
			status: 400,
			message: err instanceof Error ? err.message : 'Failed to decrypt pairing payload.'
		};
	}

	const decryptedOrigin = validateDesktopShowrunnerUrl(decrypted.siteOrigin);
	if (!decryptedOrigin.ok || decryptedOrigin.origin !== validated.origin) {
		return {
			ok: false,
			code: 'pairing_payload_origin_mismatch',
			status: 403,
			message: 'Decrypted pairing payload origin did not match the expected Showrunner site.'
		};
	}

	const nowMs = input.nowMs ?? Date.now();
	const ageMs = nowMs - decrypted.issuedAt;
	if (ageMs > MAX_PAIR_AGE_MS || ageMs < -MAX_FUTURE_SKEW_MS) {
		return {
			ok: false,
			code: 'pairing_payload_expired',
			status: 410,
			message: 'Pairing payload timestamp is expired or invalid. Please click Pair again.'
		};
	}

	if (!alreadyTrusted && input.allowCustomOrigin) {
		addPairedShowrunnerOrigin(validated.origin, input.trustedOriginsPath);
	}

	const existing = readStoredDesktopSession(input.sessionPath);
	const nowIso = new Date(nowMs).toISOString();
	const nextSession: StoredDesktopShowrunnerSession = {
		schemaVersion: 1,
		plane: inferPlaneFromOrigin(validated.origin),
		email: decrypted.creatorEmail || existing?.email || 'showrunner-operator',
		accessToken: decrypted.accessToken,
		refreshToken: decrypted.refreshToken ?? existing?.refreshToken ?? '',
		showrunnerDid: existing?.showrunnerBaseUrl === validated.origin ? existing.showrunnerDid : null,
		showrunnerSlug:
			existing?.showrunnerBaseUrl === validated.origin
				? existing.showrunnerSlug
				: validated.host,
		showrunnerName:
			existing?.showrunnerBaseUrl === validated.origin
				? existing.showrunnerName
				: validated.host,
		siteDid: existing?.showrunnerBaseUrl === validated.origin ? existing.siteDid ?? null : null,
		siteSlug: existing?.showrunnerBaseUrl === validated.origin ? existing.siteSlug : null,
		siteLabel:
			existing?.showrunnerBaseUrl === validated.origin
				? existing.siteLabel
				: validated.host,
		showrunnerBaseUrl: validated.origin,
		role: existing?.showrunnerBaseUrl === validated.origin ? existing.role : null,
		sources: existing?.sources,
		connectedAt: existing?.connectedAt ?? nowIso,
		updatedAt: nowIso
	};
	writeStoredDesktopSession(nextSession, input.sessionPath);

	const selected = await selectDesktopShowrunner({
		showrunnerBaseUrl: validated.origin,
		sessionPath: input.sessionPath,
		fetchFn
	});

	if (selected.ok) {
		return {
			ok: true,
			siteOrigin: validated.origin,
			email: nextSession.email,
			session: selected.session
		};
	}

	// Token is stored; if binding probe couldn't complete (e.g. offline test or legacy endpoint),
	// return stored public session with a clear bindingWarning instead of dropping credentials.
	return {
		ok: true,
		siteOrigin: validated.origin,
		email: nextSession.email,
		session: toPublicDesktopSession(nextSession),
		bindingWarning: selected.message
	};
}
