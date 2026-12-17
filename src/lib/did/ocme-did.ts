// SPDX-License-Identifier: MIT
/**
 * OCME Platform — Canonical `did:webvh` v1.0 & Wave-2 Equivalence Helpers.
 *
 * Single source of truth in Showrunner Media Studio for:
 *   - SCID-first (`did:webvh:{scid}:{domain}:{entity}:{id}`) and legacy
 *     (`did:webvh:{domain}:{entity}:{id}`) dual-read parsing & validation.
 *   - 7- and 8-segment Showrunner site DIDs
 *     (`did:webvh:[{scid}:]{domain}:showrunner:{srSlug}:site:{siteSlug}`).
 *   - Base58btc sha2-256 multihash SCID verification (`0x12 0x20` + 32 bytes,
 *     case-sensitive — SCIDs are NEVER lowercased).
 *   - Wave-2 production dual-domain equivalence:
 *       `did.ocmeregistry.com` (canonical) <-> `prod.ocmeregistry.com` (legacy alias)
 *     while keeping `dev.ocmeregistry.com` and `local-did.ocmeregistry.com`
 *     strictly isolated and rejecting apex `ocmeregistry.com` / `www.ocmeregistry.com`.
 *   - Safe legacy fallback derivation (stripping SCID before changing entity
 *     type or appending `:site:`, so a content/parent SCID is never grafted onto
 *     a distinct media/site entity).
 *   - Lossless filename DID encoding/decoding for SCID-first downloads and disk hygiene.
 */

export const CANONICAL_PROD_DID_DOMAIN = 'did.ocmeregistry.com';
export const LEGACY_PROD_DID_DOMAIN = 'prod.ocmeregistry.com';
export const DEV_DID_DOMAIN = 'dev.ocmeregistry.com';
export const LOCAL_DID_DOMAIN = 'local-did.ocmeregistry.com';

export const PRODUCTION_DID_DOMAINS: ReadonlySet<string> = new Set([
	CANONICAL_PROD_DID_DOMAIN,
	LEGACY_PROD_DID_DOMAIN
]);

export const FORBIDDEN_APEX_DID_DOMAINS: ReadonlySet<string> = new Set([
	'ocmeregistry.com',
	'www.ocmeregistry.com'
]);

/** Multihash prefix bytes for sha2-256: code 0x12, digest length 32 (0x20). */
const SCID_MULTIHASH_CODE = 0x12;
const SCID_MULTIHASH_DIGEST_LENGTH = 0x20;
const SCID_MULTIHASH_BYTES = 34;

const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const BASE58_MAP = new Map<string, number>(
	Array.from(BASE58_ALPHABET).map((ch, idx) => [ch, idx])
);

const DID_DOMAIN_PATTERN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/u;
const GENERAL_DID_DOMAIN_PATTERN = /^[a-z0-9.-]+$/u;
const ENTITY_SEGMENT_PATTERN = /^[a-z][a-z0-9-]{0,31}$/u;
const ID_SEGMENT_PATTERN = /^[A-Za-z0-9._~%-]+$/u;
const SITE_SLUG_PATTERN = /^[a-z0-9][a-z0-9_-]{0,63}$/u;
const BASIC_DID_PATTERN = /^did:[a-z0-9-]+:[^\s]+$/u;
const OCME_LEGACY_EXTERNAL_DID_PATTERN = /^did:ocme:external:[A-Za-z0-9._-]+$/u;

export const SUPPORTED_OCME_ENTITY_SEGMENTS: ReadonlySet<string> = new Set([
	'creator',
	'content',
	'media',
	'splitsheet',
	'split-sheet',
	'playlist',
	'broadcast',
	'broadcaster',
	'showrunner',
	'show',
	'episode',
	'channel',
	'member',
	'cube',
	'license',
	'receipt',
	'play-record',
	'playrecord',
	'collection'
]);

export type DidPlane = 'prod' | 'dev' | 'local';

export interface ParsedOcmeWebvhDid {
	readonly raw: string;
	readonly scid: string | null;
	readonly domain: string;
	readonly entityType: string;
	readonly entityId: string;
	readonly siteSlug: string | null;
	readonly isSiteDid: boolean;
	readonly isScidFirst: boolean;
}

/**
 * Decode a raw base58btc (or `z`-prefixed multibase base58btc) string into bytes.
 * Returns null if the string is empty or contains non-base58btc characters.
 */
export function decodeBase58Btc(raw: string): Uint8Array | null {
	if (typeof raw !== 'string' || raw.length === 0) return null;
	const input = raw.startsWith('z') ? raw.slice(1) : raw;
	if (input.length === 0) return null;

	const bytes: number[] = [0];
	for (let i = 0; i < input.length; i += 1) {
		const val = BASE58_MAP.get(input[i]!);
		if (val === undefined) return null;
		let carry = val;
		for (let j = 0; j < bytes.length; j += 1) {
			carry += bytes[j]! * 58;
			bytes[j] = carry & 0xff;
			carry >>= 8;
		}
		while (carry > 0) {
			bytes.push(carry & 0xff);
			carry >>= 8;
		}
	}

	// Preserve leading base58 '1' zero bytes (without an extra trailing 0 for all-'1' inputs)
	let leadingZeros = 0;
	while (leadingZeros < input.length && input[leadingZeros] === '1') {
		leadingZeros += 1;
	}
	if (leadingZeros === input.length) {
		return new Uint8Array(leadingZeros);
	}

	const out = new Uint8Array(leadingZeros + bytes.length);
	for (let i = 0; i < bytes.length; i += 1) {
		out[leadingZeros + i] = bytes[bytes.length - 1 - i]!;
	}
	return out;
}

/**
 * True when `value` is a valid DIF did:webvh v1.0 base58btc sha2-256 multihash
 * SCID segment (`0x12 0x20` + 32 digest bytes = 34 bytes total).
 * Accepts raw base58btc (`Qm…`) or `z`-prefixed multibase. Case-sensitive.
 */
export function isScidSegment(value: string): boolean {
	if (typeof value !== 'string' || value.length < 44 || value.length > 50) return false;
	const bytes = decodeBase58Btc(value);
	if (!bytes) return false;
	return (
		bytes.length === SCID_MULTIHASH_BYTES &&
		bytes[0] === SCID_MULTIHASH_CODE &&
		bytes[1] === SCID_MULTIHASH_DIGEST_LENGTH
	);
}

/** True when `domain` is one of the two production OCME Registry DID domains. */
export function isProductionDidDomain(domain: string | null | undefined): boolean {
	if (typeof domain !== 'string') return false;
	return PRODUCTION_DID_DOMAINS.has(domain.trim().toLowerCase());
}

/** True when `domain` is the development OCME Registry DID domain. */
export function isDevDidDomain(domain: string | null | undefined): boolean {
	if (typeof domain !== 'string') return false;
	return domain.trim().toLowerCase() === DEV_DID_DOMAIN;
}

/**
 * True when `domain` is a valid DID host segment (not apex `ocmeregistry.com`
 * or `www.ocmeregistry.com`). Allows env-prefixed `*.ocmeregistry.com` and
 * general dotted hostnames used in test fixtures (e.g. `registry.example`).
 */
export function isValidDidDomain(domain: string | null | undefined): boolean {
	if (typeof domain !== 'string') return false;
	const lowered = domain.trim().toLowerCase();
	if (!lowered || FORBIDDEN_APEX_DID_DOMAINS.has(lowered)) return false;
	return DID_DOMAIN_PATTERN.test(lowered);
}

/**
 * Parse a standard (5/6-segment) or Showrunner site (7/8-segment) OCME `did:webvh` DID.
 *
 * Preserves case of SCID, entity ID, and site slug; normalizes method and domain
 * to lowercase for comparison while rejecting apex `ocmeregistry.com` domains and
 * malformed SCIDs.
 */
export function parseOcmeWebvhDid(raw: string | null | undefined): ParsedOcmeWebvhDid | null {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const parts = trimmed.split(':');
	if (parts[0] !== 'did' || parts[1] !== 'webvh') return null;

	// Standard 5-segment legacy: did:webvh:{domain}:{entity}:{id}
	if (parts.length === 5) {
		const [, , rawDomain, rawEntity, rawId] = parts;
		const domain = rawDomain!.toLowerCase();
		const entityType = rawEntity!.toLowerCase();
		if (
			!GENERAL_DID_DOMAIN_PATTERN.test(domain) ||
			FORBIDDEN_APEX_DID_DOMAINS.has(domain) ||
			!ENTITY_SEGMENT_PATTERN.test(entityType) ||
			!rawId ||
			!ID_SEGMENT_PATTERN.test(rawId)
		) {
			return null;
		}
		return {
			raw: trimmed,
			scid: null,
			domain,
			entityType: entityType === 'split-sheet' ? 'splitsheet' : entityType,
			entityId: rawId,
			siteSlug: null,
			isSiteDid: false,
			isScidFirst: false
		};
	}

	// Standard 6-segment SCID-first: did:webvh:{scid}:{domain}:{entity}:{id}
	if (parts.length === 6) {
		const [, , rawScid, rawDomain, rawEntity, rawId] = parts;
		if (!isScidSegment(rawScid!)) return null;
		const domain = rawDomain!.toLowerCase();
		const entityType = rawEntity!.toLowerCase();
		if (
			!GENERAL_DID_DOMAIN_PATTERN.test(domain) ||
			FORBIDDEN_APEX_DID_DOMAINS.has(domain) ||
			!ENTITY_SEGMENT_PATTERN.test(entityType) ||
			!rawId ||
			!ID_SEGMENT_PATTERN.test(rawId)
		) {
			return null;
		}
		return {
			raw: trimmed,
			scid: rawScid!,
			domain,
			entityType: entityType === 'split-sheet' ? 'splitsheet' : entityType,
			entityId: rawId,
			siteSlug: null,
			isSiteDid: false,
			isScidFirst: true
		};
	}

	// Showrunner site 7-segment legacy: did:webvh:{domain}:showrunner:{srSlug}:site:{siteSlug}
	if (parts.length === 7) {
		const [, , rawDomain, rawEntity, rawSrSlug, rawSiteKw, rawSiteSlug] = parts;
		const domain = rawDomain!.toLowerCase();
		const srSlug = rawSrSlug!.toLowerCase();
		const siteSlug = rawSiteSlug!.toLowerCase();
		if (
			!GENERAL_DID_DOMAIN_PATTERN.test(domain) ||
			FORBIDDEN_APEX_DID_DOMAINS.has(domain) ||
			rawEntity!.toLowerCase() !== 'showrunner' ||
			rawSiteKw!.toLowerCase() !== 'site' ||
			!SITE_SLUG_PATTERN.test(srSlug) ||
			!SITE_SLUG_PATTERN.test(siteSlug)
		) {
			return null;
		}
		return {
			raw: trimmed,
			scid: null,
			domain,
			entityType: 'showrunner',
			entityId: srSlug,
			siteSlug,
			isSiteDid: true,
			isScidFirst: false
		};
	}

	// Showrunner site 8-segment SCID-first: did:webvh:{scid}:{domain}:showrunner:{srSlug}:site:{siteSlug}
	if (parts.length === 8) {
		const [, , rawScid, rawDomain, rawEntity, rawSrSlug, rawSiteKw, rawSiteSlug] = parts;
		if (!isScidSegment(rawScid!)) return null;
		const domain = rawDomain!.toLowerCase();
		const srSlug = rawSrSlug!.toLowerCase();
		const siteSlug = rawSiteSlug!.toLowerCase();
		if (
			!GENERAL_DID_DOMAIN_PATTERN.test(domain) ||
			FORBIDDEN_APEX_DID_DOMAINS.has(domain) ||
			rawEntity!.toLowerCase() !== 'showrunner' ||
			rawSiteKw!.toLowerCase() !== 'site' ||
			!SITE_SLUG_PATTERN.test(srSlug) ||
			!SITE_SLUG_PATTERN.test(siteSlug)
		) {
			return null;
		}
		return {
			raw: trimmed,
			scid: rawScid!,
			domain,
			entityType: 'showrunner',
			entityId: srSlug,
			siteSlug,
			isSiteDid: true,
			isScidFirst: true
		};
	}

	return null;
}

/** Extract the DID registry domain from a legacy or SCID-first `did:webvh` DID. */
export function extractDidDomain(did: string | null | undefined): string | null {
	const parsed = parseOcmeWebvhDid(did);
	return parsed ? parsed.domain : null;
}

/**
 * True when `did` belongs to the given Studio plane:
 *   - `prod`: `did.ocmeregistry.com` OR `prod.ocmeregistry.com` (never dev)
 *   - `dev`: `dev.ocmeregistry.com` (never prod)
 *   - `local`: `local-did.ocmeregistry.com`, `local`, or `dev.ocmeregistry.com`
 */
export function didMatchesPlane(did: string | null | undefined, plane: DidPlane): boolean {
	const domain = extractDidDomain(did);
	if (!domain) return false;
	if (plane === 'prod') return isProductionDidDomain(domain);
	if (plane === 'dev') return isDevDidDomain(domain);
	return domain === LOCAL_DID_DOMAIN || domain === 'local' || isDevDidDomain(domain);
}

/**
 * Version-stable SCID-free canonical join form (preserves exact domain).
 * Returns non-parseable strings trimmed and unchanged.
 */
export function canonicalizeDidForJoin(did: string): string {
	if (typeof did !== 'string') return did;
	const trimmed = did.trim();
	if (!trimmed) return trimmed;
	const parsed = parseOcmeWebvhDid(trimmed);
	if (!parsed) return trimmed;
	if (parsed.isSiteDid && parsed.siteSlug) {
		return `did:webvh:${parsed.domain}:showrunner:${parsed.entityId}:site:${parsed.siteSlug}`;
	}
	return `did:webvh:${parsed.domain}:${parsed.entityType}:${parsed.entityId}`;
}

/**
 * Wave-2 canonical equivalence form:
 *   - Strips SCID segment (version-stable across SCID re-mints).
 *   - Aliases `prod.ocmeregistry.com` -> `did.ocmeregistry.com`.
 *   - Preserves `dev.ocmeregistry.com`, `local-did.ocmeregistry.com`, and all
 *     other domains unchanged (strict environment isolation).
 */
export function canonicalizeDidForEquivalence(did: string): string {
	if (typeof did !== 'string') return did;
	const trimmed = did.trim();
	if (!trimmed) return trimmed;
	const parsed = parseOcmeWebvhDid(trimmed);
	if (!parsed) return trimmed;
	const domain = parsed.domain === LEGACY_PROD_DID_DOMAIN ? CANONICAL_PROD_DID_DOMAIN : parsed.domain;
	if (parsed.isSiteDid && parsed.siteSlug) {
		return `did:webvh:${domain}:showrunner:${parsed.entityId}:site:${parsed.siteSlug}`;
	}
	const canonicalEntity =
		parsed.entityType === 'split-sheet'
			? 'splitsheet'
			: parsed.entityType === 'play-record'
				? 'playrecord'
				: parsed.entityType;
	return `did:webvh:${domain}:${canonicalEntity}:${parsed.entityId}`;
}

/**
 * O(1) lookup key for `Map` / `Set` structures indexing OCME DIDs across
 * SCID-first re-mints and `prod.ocmeregistry.com` <-> `did.ocmeregistry.com`.
 * Returns `''` for nullish or blank inputs.
 */
export function didEquivalenceKey(did: string | null | undefined): string {
	if (typeof did !== 'string') return '';
	const trimmed = did.trim();
	if (!trimmed) return '';
	return canonicalizeDidForEquivalence(trimmed);
}

/**
 * Fail-closed equivalence check for two DID strings across SCID-first re-mints
 * and `prod.ocmeregistry.com` <-> `did.ocmeregistry.com`.
 *
 * - Returns `false` if either input is empty, non-string, or not a DID.
 * - If either side parses as a full OCME `did:webvh` DID, BOTH sides must parse
 *   and resolve to the exact same Wave-2 equivalence form (preventing malformed
 *   strings or cross-environment `dev` vs `prod` DIDs from ever matching).
 * - Synthetic non-OCME DIDs used in local/unit fixtures (e.g. `did:webvh:showrunner:gold-hour`,
 *   `did:ocme:external:123`) match only on exact trimmed equality.
 */
export function areWebvhDidsEquivalent(
	a: string | null | undefined,
	b: string | null | undefined
): boolean {
	if (typeof a !== 'string' || typeof b !== 'string') return false;
	const left = a.trim();
	const right = b.trim();
	if (!left || !right) return false;
	if (!BASIC_DID_PATTERN.test(left) || !BASIC_DID_PATTERN.test(right)) return false;

	const leftParsed = parseOcmeWebvhDid(left);
	const rightParsed = parseOcmeWebvhDid(right);
	if (leftParsed || rightParsed) {
		if (!leftParsed || !rightParsed) return false;
		return canonicalizeDidForEquivalence(left) === canonicalizeDidForEquivalence(right);
	}

	return left === right;
}

/**
 * Return ordered SQL / cache lookup candidates for a DID so exact queries on
 * persisted legacy `prod.ocmeregistry.com`, canonical `did.ocmeregistry.com`,
 * or SCID-first rows all resolve consistently.
 */
export function didLookupCandidates(did: string | null | undefined): string[] {
	if (typeof did !== 'string') return [];
	const trimmed = did.trim();
	if (!trimmed) return [];
	const seen = new Set<string>([trimmed]);
	const parsed = parseOcmeWebvhDid(trimmed);
	if (parsed) {
		const joinForm = canonicalizeDidForJoin(trimmed);
		seen.add(joinForm);
		const equivForm = canonicalizeDidForEquivalence(trimmed);
		seen.add(equivForm);
		if (isProductionDidDomain(parsed.domain)) {
			const tail =
				parsed.isSiteDid && parsed.siteSlug
					? `showrunner:${parsed.entityId}:site:${parsed.siteSlug}`
					: `${parsed.entityType}:${parsed.entityId}`;
			seen.add(`did:webvh:${CANONICAL_PROD_DID_DOMAIN}:${tail}`);
			seen.add(`did:webvh:${LEGACY_PROD_DID_DOMAIN}:${tail}`);
			if (parsed.scid) {
				seen.add(`did:webvh:${parsed.scid}:${CANONICAL_PROD_DID_DOMAIN}:${tail}`);
				seen.add(`did:webvh:${parsed.scid}:${LEGACY_PROD_DID_DOMAIN}:${tail}`);
			}
		}
	}
	return [...seen];
}

/**
 * Strict canonical Content DID validator (Gateway #537 parity):
 * accepts legacy `did:webvh:{domain}:content:{id}` or SCID-first
 * `did:webvh:{scid}:{domain}:content:{id}`, rejecting malformed SCIDs,
 * apex `ocmeregistry.com`, provisional `content:<uuid>` IDs, and extra segments.
 */
export function isCanonicalContentDid(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const parsed = parseOcmeWebvhDid(value);
	return Boolean(parsed && !parsed.isSiteDid && parsed.entityType === 'content' && parsed.domain.includes('.'));
}

/** Strict canonical Creator DID validator (bare/SCID-first `did:webvh` or `did:ocme:external:*`). */
export function isCanonicalCreatorDid(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const trimmed = value.trim();
	if (OCME_LEGACY_EXTERNAL_DID_PATTERN.test(trimmed)) return true;
	const parsed = parseOcmeWebvhDid(trimmed);
	return Boolean(parsed && !parsed.isSiteDid && parsed.entityType === 'creator' && parsed.domain.includes('.'));
}

/** Strict canonical Media DID validator (bare or SCID-first `did:webvh`). */
export function isCanonicalMediaDid(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const parsed = parseOcmeWebvhDid(value);
	return Boolean(parsed && !parsed.isSiteDid && parsed.entityType === 'media' && parsed.domain.includes('.'));
}

/** Strict canonical Broadcaster DID validator (bare or SCID-first `did:webvh`). */
export function isCanonicalBroadcasterDid(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const parsed = parseOcmeWebvhDid(value);
	return Boolean(
		parsed && !parsed.isSiteDid && parsed.entityType === 'broadcaster' && parsed.domain.includes('.')
	);
}

/** Strict canonical Showrunner Site DID validator (7-seg legacy or 8-seg SCID-first). */
export function isShowrunnerSiteDid(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const parsed = parseOcmeWebvhDid(value);
	return Boolean(parsed && parsed.isSiteDid && parsed.domain.includes('.'));
}

/** General dual-read resolvable OCME DID validator (standard entities, site DIDs, or `did:ocme:external:*`). */
export function isResolvableOcmeDid(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const trimmed = value.trim();
	if (OCME_LEGACY_EXTERNAL_DID_PATTERN.test(trimmed)) return true;
	const parsed = parseOcmeWebvhDid(trimmed);
	if (!parsed || !parsed.domain.includes('.')) return false;
	if (parsed.isSiteDid) return true;
	return SUPPORTED_OCME_ENTITY_SEGMENTS.has(parsed.entityType);
}

/**
 * Safely derive a fallback media DID from a content DID ONLY when the upstream
 * catalog/Showrunner did not provide an explicit `mediaDid`.
 *
 * Strips any content SCID first (`canonicalizeDidForJoin`) so a content DID's
 * genesis SCID is NEVER forged onto a media DID.
 */
export function deriveFallbackMediaDid(contentDid: string | null | undefined): string {
	if (typeof contentDid !== 'string') return '';
	const trimmed = contentDid.trim();
	if (!trimmed) return '';
	const parsed = parseOcmeWebvhDid(trimmed);
	if (parsed && !parsed.isSiteDid && parsed.entityType === 'content') {
		return `did:webvh:${parsed.domain}:media:${parsed.entityId}`;
	}
	return trimmed.replace(':content:', ':media:');
}

/**
 * Safely derive a fallback Showrunner site DID from a parent Showrunner DID +
 * site slug ONLY when `/api/session-binding` did not supply an authoritative `siteDid`.
 *
 * Strips any parent SCID first so the parent showrunner's SCID is NEVER forged
 * onto a child site DID.
 */
export function deriveFallbackSiteDid(
	showrunnerDid: string | null | undefined,
	siteSlug: string | null | undefined
): string {
	const sr = typeof showrunnerDid === 'string' ? showrunnerDid.trim() : '';
	const slug = typeof siteSlug === 'string' ? siteSlug.trim().toLowerCase() : '';
	if (!sr || !slug) return '';
	const parsed = parseOcmeWebvhDid(sr);
	if (parsed) {
		if (parsed.isSiteDid) return parsed.raw;
		if (parsed.entityType === 'showrunner') {
			return `did:webvh:${parsed.domain}:showrunner:${parsed.entityId}:site:${slug}`;
		}
	}
	return `${sr}:site:${slug}`;
}

/**
 * Derive parent Showrunner DID from a Showrunner site DID.
 * Preserves SCID-free canonical parent form when `stripScid` is true, or preserves
 * the raw prefix matching `musicvideoshow-ai/src/lib/utils/showrunner-did.ts`.
 */
export function deriveParentShowrunnerDidFromSiteDid(
	siteDid: string | null | undefined,
	options: { stripScid?: boolean } = {}
): string | null {
	if (typeof siteDid !== 'string') return null;
	const parsed = parseOcmeWebvhDid(siteDid);
	if (!parsed || !parsed.isSiteDid) return null;
	if (!options.stripScid && parsed.scid) {
		return `did:webvh:${parsed.scid}:${parsed.domain}:showrunner:${parsed.entityId}`;
	}
	return `did:webvh:${parsed.domain}:showrunner:${parsed.entityId}`;
}

/**
 * Encode a Content DID for lossless inclusion as a filename prefix.
 *
 * Replaces `:` with `_` without truncating SCID-first DIDs (which are ~115–135
 * characters long; legacy 96-character truncation sliced off the content ID).
 * Bounded at 180 characters to leave safe room for `__<title>.<ext>` under the
 * 255-byte POSIX/NTFS filename limit.
 */
export function encodeContentDidForFileName(did: string): string {
	return did
		.trim()
		.replace(/[^a-zA-Z0-9._-]+/gu, '_')
		.replace(/^_+|_+$/gu, '')
		.slice(0, 180);
}

/**
 * Extract the canonical `did:webvh` Content DID encoded into a local intake
 * filename (produced by Showrunner Downloads or manual exports).
 *
 * Supports BOTH:
 *   - SCID-first: `did_webvh_<scid>_<domain>_content_<id>__<title>.mp4`
 *   - Legacy:     `did_webvh_<domain>_content_<id>__<title>.mp4`
 *   - Short form: `upload-<id>__<title>.mp4` (defaults to `did.ocmeregistry.com`)
 */
export function extractContentDidFromEncodedFileName(baseFileName: string): string | null {
	const name = baseFileName.trim();
	if (!name) return null;

	// Strip title suffix (`__<title>.<ext>`) or extension if present so underscores
	// inside the title never bleed into the content ID.
	const head = name.split('__')[0]?.replace(/\.[a-z0-9]{2,5}$/iu, '') ?? name;

	// 1. SCID-first: did_webvh_<scid>_<domain>_content_<id>
	const scidMatch = /^did_webvh_([A-Za-z0-9]+)_([a-z0-9.-]+)_content_([A-Za-z0-9._-]+)$/u.exec(head);
	if (scidMatch && isScidSegment(scidMatch[1]!) && isValidDidDomain(scidMatch[2]!)) {
		return `did:webvh:${scidMatch[1]}:${scidMatch[2]!.toLowerCase()}:content:${scidMatch[3]}`;
	}

	// 2. Legacy domain-first: did_webvh_<domain>_content_<id>
	const legacyMatch = /^did_webvh_([a-z0-9.-]+)_content_([A-Za-z0-9._-]+)$/u.exec(head);
	if (legacyMatch && isValidDidDomain(legacyMatch[1]!)) {
		return `did:webvh:${legacyMatch[1]!.toLowerCase()}:content:${legacyMatch[2]}`;
	}

	// 3. Fallback: did_webvh_<domain>_content_<id> with non-__ separator
	const looseScidMatch = /^did_webvh_([A-Za-z0-9]+)_([a-z0-9.-]+)_content_([A-Za-z0-9-]+)/u.exec(name);
	if (looseScidMatch && isScidSegment(looseScidMatch[1]!) && isValidDidDomain(looseScidMatch[2]!)) {
		return `did:webvh:${looseScidMatch[1]}:${looseScidMatch[2]!.toLowerCase()}:content:${looseScidMatch[3]}`;
	}

	const looseLegacyMatch = /^did_webvh_([a-z0-9.-]+)_content_([A-Za-z0-9-]+)/u.exec(name);
	if (looseLegacyMatch && isValidDidDomain(looseLegacyMatch[1]!)) {
		return `did:webvh:${looseLegacyMatch[1]!.toLowerCase()}:content:${looseLegacyMatch[2]}`;
	}

	// 4. Bare upload-<hash> token anywhere in filename -> canonical production domain (Wave-2 equivalent to prod.ocmeregistry.com)
	const uploadMatch = /upload-([A-Za-z0-9]+)/u.exec(name);
	if (uploadMatch) {
		return `did:webvh:${CANONICAL_PROD_DID_DOMAIN}:content:upload-${uploadMatch[1]}`;
	}

	return null;
}
