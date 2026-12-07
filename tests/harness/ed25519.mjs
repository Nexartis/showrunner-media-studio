// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Deterministic Ed25519 plane signers for the three-plane auth harness.
 *
 * Each plane (dev, prod) owns an Ed25519 keypair derived from a fixed seed, so
 * the stub process and the Playwright test process produce the SAME keys with
 * no key material crossing the loopback boundary. The two planes share ONE
 * `kid` but sign with DIFFERENT keys — the sharp cross-environment case the
 * harness exists to prove: a dev-issued token must be refused by the prod
 * receiver even though both tokens name the same key id.
 *
 * Tokens carry the exact Sentinel access-claim shape understood by
 * `@nexartis/sentinel-sdk`'s JWKS verifier:
 *
 *   iss=nexartis, aud=nexartis, sub, email, jti, iat, exp, roles[]
 *
 * No live issuer, no network, no TLS: only `node:crypto`.
 */
import {
	createHash,
	createPrivateKey,
	createPublicKey,
	randomUUID,
	sign,
	verify
} from 'node:crypto';

/** @typedef {'dev' | 'prod'} Plane */
/** @typedef {{ kty: string, crv: string, kid: string, use: string, alg: string, x: string }} PublicJwk */
/**
 * @typedef {object} PlaneKeys
 * @property {Plane} plane
 * @property {string} kid
 * @property {import('node:crypto').KeyObject} privateKey
 * @property {import('node:crypto').KeyObject} publicKey
 * @property {PublicJwk} jwk
 */
/**
 * @typedef {object} SentinelClaims
 * @property {'nexartis'} iss
 * @property {'nexartis'} aud
 * @property {string} sub
 * @property {string} email
 * @property {string} jti
 * @property {number} iat
 * @property {number} exp
 * @property {string[]} roles
 */
/**
 * @typedef {object} MintOptions
 * @property {string} [sub]
 * @property {string} [email]
 * @property {string[]} [roles]
 * @property {string} [jti]
 * @property {number} [iat]
 * @property {number} [ttlSeconds]
 */
/**
 * @typedef {object} VerifyResult
 * @property {boolean} valid
 * @property {string} [reason]
 * @property {SentinelClaims} [payload]
 */

/** Planes the harness serves. */
export const PLANES = Object.freeze(/** @type {Plane[]} */ (['dev', 'prod']));

/** One key id in BOTH planes; only the key material differs. */
export const PLANE_KID = 'studio-auth-harness-ed25519-1';

/** Sentinel's fixed service tuple. Key separation is the only env separation. */
export const SENTINEL_ISSUER = 'nexartis';
export const SENTINEL_AUDIENCE = 'nexartis';

/** Membership fixtures shared by both planes (same identities, same emails). */
export const MEMBER_EMAIL = 'member@studio.test';
export const OUTSIDER_EMAIL = 'outsider@studio.test';
export const OWNER_EMAIL = 'owner@studio.test';

/**
 * @typedef {object} MembershipFixture
 * @property {string} role
 * @property {'member' | 'none'} membershipStatus
 * @property {boolean} ownerFallback
 */
/** @type {Record<string, MembershipFixture>} */
export const MEMBERSHIP_FIXTURES = Object.freeze({
	[MEMBER_EMAIL]: { role: 'member', membershipStatus: 'active', ownerFallback: false },
	[OUTSIDER_EMAIL]: { role: 'viewer', membershipStatus: 'none', ownerFallback: false },
	[OWNER_EMAIL]: { role: 'owner', membershipStatus: 'active', ownerFallback: true }
});

/** DER prefix for PKCS#8-wrapped Ed25519 raw private seeds (RFC 8410). */
const PKCS8_ED25519_PREFIX = Buffer.from('302e020100300506032b657004220420', 'hex');

/**
 * @param {unknown} value
 * @returns {Plane}
 */
function assertPlane(value) {
	if (value !== 'dev' && value !== 'prod') {
		throw new TypeError(`Unknown harness plane ${JSON.stringify(value)}; expected "dev" or "prod"`);
	}
	return value;
}

/**
 * A fixed 32-byte seed per plane. Deterministic by construction: every process
 * that imports this module derives the same keypair.
 * @param {Plane} plane
 * @returns {Buffer}
 */
function seedFor(plane) {
	return createHash('sha256')
		.update(`nexartis-media-studio-auth-harness/v1/${plane}/${PLANE_KID}`, 'utf8')
		.digest();
}

/** @type {Map<Plane, PlaneKeys>} */
const keyCache = new Map();

/**
 * The plane keypair (cached per process).
 * @param {Plane} plane
 * @returns {PlaneKeys}
 */
export function planeKeys(plane) {
	const resolved = assertPlane(plane);
	const cached = keyCache.get(resolved);
	if (cached) return cached;

	const privateKey = createPrivateKey({
		key: Buffer.concat([PKCS8_ED25519_PREFIX, seedFor(resolved)]),
		format: 'der',
		type: 'pkcs8'
	});
	const publicKey = createPublicKey(privateKey);
	const exported = /** @type {{ x?: string }} */ (publicKey.export({ format: 'jwk' }));
	if (typeof exported.x !== 'string' || exported.x.length === 0) {
		throw new Error(`ed25519_public_key_export_failed:${resolved}`);
	}

	const entry = {
		plane: resolved,
		kid: PLANE_KID,
		privateKey,
		publicKey,
		jwk: {
			kty: 'OKP',
			crv: 'Ed25519',
			kid: PLANE_KID,
			use: 'sig',
			alg: 'EdDSA',
			x: exported.x
		}
	};
	keyCache.set(resolved, entry);
	return entry;
}

/**
 * The JWKS document served at `/:plane/.well-known/jwks.json`.
 * @param {Plane} plane
 * @returns {{ keys: PublicJwk[] }}
 */
export function jwksFor(plane) {
	return { keys: [planeKeys(plane).jwk] };
}

/**
 * Deterministic identity for an email (same in both planes, so only the
 * signature can distinguish a dev-issued token from a prod-issued one).
 * @param {string} email
 * @returns {{ sub: string, did: string }}
 */
export function identityFor(email) {
	const digest = createHash('sha256').update(email.toLowerCase(), 'utf8').digest('hex');
	return { sub: `user-${digest.slice(0, 16)}`, did: `did:nexartis:${digest.slice(0, 24)}` };
}

/**
 * @param {string} email
 * @returns {MembershipFixture}
 */
export function fixtureForEmail(email) {
	return (
		MEMBERSHIP_FIXTURES[email] ?? {
			role: 'viewer',
			membershipStatus: 'none',
			ownerFallback: false
		}
	);
}

/**
 * @param {string | Buffer} value
 * @returns {string}
 */
function base64url(value) {
	return Buffer.from(value).toString('base64url');
}

/**
 * Mint a Sentinel-shaped EdDSA JWT for one plane.
 * @param {unknown} plane
 * @param {MintOptions} [options]
 * @returns {{ token: string, header: { alg: string, typ: string, kid: string }, payload: SentinelClaims }}
 */
export function signJwt(plane, options = {}) {
	const keys = planeKeys(assertPlane(plane));
	const email = options.email ?? MEMBER_EMAIL;
	const identity = identityFor(email);
	const iat = options.iat ?? Math.floor(Date.now() / 1000);
	const ttlSeconds = options.ttlSeconds ?? 600;

	/** @type {SentinelClaims} */
	const payload = {
		iss: SENTINEL_ISSUER,
		aud: SENTINEL_AUDIENCE,
		sub: options.sub ?? identity.sub,
		email,
		jti: options.jti ?? randomUUID(),
		iat,
		exp: iat + ttlSeconds,
		roles: [...(options.roles ?? [fixtureForEmail(email).role])]
	};
	const header = { alg: 'EdDSA', typ: 'JWT', kid: keys.kid };
	const signingInput = `${base64url(JSON.stringify(header))}.${base64url(JSON.stringify(payload))}`;
	const signature = sign(null, Buffer.from(signingInput, 'ascii'), keys.privateKey);
	return { token: `${signingInput}.${base64url(signature)}`, header, payload };
}

/**
 * Mint a token for one plane, returning only the compact JWT.
 * @param {unknown} plane
 * @param {string} [email]
 * @param {MintOptions} [options]
 * @returns {string}
 */
export function createToken(plane, email = MEMBER_EMAIL, options = {}) {
	return signJwt(plane, { ...options, email }).token;
}

/**
 * @param {string} segment
 * @returns {unknown}
 */
function decodeJson(segment) {
	try {
		return JSON.parse(Buffer.from(segment, 'base64url').toString('utf8'));
	} catch {
		return null;
	}
}

/**
 * Verify a token against ONE plane's key, mirroring the Sentinel JWKS verifier
 * (alg EdDSA, shared kid, signature, shape, exp). Never throws.
 * @param {unknown} plane
 * @param {string} token
 * @param {number} [nowSeconds]
 * @returns {VerifyResult}
 */
export function verifyJwt(plane, token, nowSeconds = Math.floor(Date.now() / 1000)) {
	const keys = planeKeys(assertPlane(plane));
	if (typeof token !== 'string') return { valid: false, reason: 'malformed_token' };

	const parts = token.split('.');
	if (parts.length !== 3) return { valid: false, reason: 'malformed_token' };

	const header = /** @type {{ alg?: unknown, kid?: unknown }} */ (decodeJson(parts[0]) ?? {});
	if (header.alg !== 'EdDSA') return { valid: false, reason: 'unsupported_alg' };
	if (header.kid !== keys.kid) return { valid: false, reason: 'unknown_kid' };

	const signatureValid = verify(
		null,
		Buffer.from(`${parts[0]}.${parts[1]}`, 'ascii'),
		keys.publicKey,
		Buffer.from(parts[2], 'base64url')
	);
	if (!signatureValid) return { valid: false, reason: 'signature_invalid' };

	const payload = /** @type {Record<string, unknown> | null} */ (decodeJson(parts[1]));
	if (!payload) return { valid: false, reason: 'payload_unparseable' };
	if (payload.iss !== SENTINEL_ISSUER || payload.aud !== SENTINEL_AUDIENCE) {
		return { valid: false, reason: 'claims_invalid' };
	}
	if (
		typeof payload.sub !== 'string' ||
		typeof payload.email !== 'string' ||
		typeof payload.jti !== 'string' ||
		typeof payload.iat !== 'number' ||
		typeof payload.exp !== 'number' ||
		!Array.isArray(payload.roles)
	) {
		return { valid: false, reason: 'claims_invalid' };
	}
	if (nowSeconds >= payload.exp) return { valid: false, reason: 'token_expired' };

	return { valid: true, payload: /** @type {SentinelClaims} */ (payload) };
}
