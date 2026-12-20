// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Authoritative OCME Creator DID Social Media Resolver.
// Resolves `did:webvh:<SCID>:did.ocmeregistry.com:creator:<id>` documents directly
// from the registry's public `did.json` endpoint and extracts only creator-declared
// social media handles from `creatorData.socialMedia`. Never guesses handles from
// web search when a creator DID has no social links.

import {
	CANONICAL_PROD_DID_DOMAIN,
	DEV_DID_DOMAIN,
	LEGACY_PROD_DID_DOMAIN,
	parseOcmeWebvhDid
} from '../did/ocme-did';
import {
	normalizeAttributionHandle,
	rankSocialHandles,
	type CreatorHandleCandidate
} from './creator-attributions';

const TRUSTED_DID_HOSTS = new Set([
	CANONICAL_PROD_DID_DOMAIN,
	LEGACY_PROD_DID_DOMAIN,
	DEV_DID_DOMAIN
]);

const DID_SOCIAL_PLATFORM_MAP: Record<string, string> = {
	x: 'X',
	twitter: 'X',
	youtube: 'YT',
	yt: 'YT',
	instagram: 'IG',
	ig: 'IG',
	tiktok: 'TikTok',
	suno: 'Suno',
	udio: 'Udio'
};

export interface DidSocialResolution {
	creatorDid: string;
	resolvedUrl: string | null;
	status: 'resolved_with_handles' | 'resolved_empty' | 'invalid_did' | 'fetch_error';
	creatorName: string;
	primaryHandle: string;
	primaryPlatform: string;
	allHandles: CreatorHandleCandidate[];
	website: string;
	error?: string;
}

const CACHE_TTL_MS = 10 * 60_000;
const resolutionCache = new Map<string, { at: number; value: DidSocialResolution }>();

export function clearDidSocialCache(): void {
	resolutionCache.clear();
}

/**
 * Convert an OCME creator DID into its canonical HTTPS `did.json` URL.
 * Only trusted OCME registry hosts are accepted to prevent SSRF.
 */
export function buildCreatorDidDocumentUrl(creatorDid: string): string | null {
	const parsed = parseOcmeWebvhDid(creatorDid);
	if (!parsed || parsed.isSiteDid || parsed.entityType !== 'creator') return null;
	if (!TRUSTED_DID_HOSTS.has(parsed.domain)) return null;
	if (!/^[A-Za-z0-9._-]+$/u.test(parsed.entityId)) return null;
	const host =
		parsed.domain === LEGACY_PROD_DID_DOMAIN ? CANONICAL_PROD_DID_DOMAIN : parsed.domain;
	return `https://${host}/creator/${encodeURIComponent(parsed.entityId)}/did.json`;
}

/**
 * Extract creator-declared social handles exclusively from `creatorData.socialMedia`
 * in a resolved OCME creator DID document.
 */
export function extractSocialHandlesFromDidDocument(doc: unknown): {
	creatorName: string;
	primaryHandle: string;
	primaryPlatform: string;
	allHandles: CreatorHandleCandidate[];
	website: string;
} {
	if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
		return { creatorName: '', primaryHandle: '', primaryPlatform: 'X', allHandles: [], website: '' };
	}
	const record = doc as Record<string, unknown>;
	const creatorData =
		record.creatorData && typeof record.creatorData === 'object' && !Array.isArray(record.creatorData)
			? (record.creatorData as Record<string, unknown>)
			: null;
	if (!creatorData) {
		return { creatorName: '', primaryHandle: '', primaryPlatform: 'X', allHandles: [], website: '' };
	}

	const creatorName = typeof creatorData.name === 'string' ? creatorData.name.trim() : '';
	const website = typeof creatorData.website === 'string' ? creatorData.website.trim() : '';
	const rawSocial =
		creatorData.socialMedia &&
		typeof creatorData.socialMedia === 'object' &&
		!Array.isArray(creatorData.socialMedia)
			? (creatorData.socialMedia as Record<string, unknown>)
			: null;

	if (!rawSocial) {
		return { creatorName, primaryHandle: '', primaryPlatform: 'X', allHandles: [], website };
	}

	const candidates: CreatorHandleCandidate[] = [];
	for (const [rawKey, rawVal] of Object.entries(rawSocial)) {
		if (typeof rawVal !== 'string') continue;
		const trimmed = rawVal.trim();
		if (!trimmed) continue;
		const mappedPlatform = DID_SOCIAL_PLATFORM_MAP[rawKey.trim().toLowerCase()];
		if (!mappedPlatform) continue;
		const normalized = normalizeAttributionHandle(trimmed, mappedPlatform);
		if (!normalized) continue;
		candidates.push({
			handle: normalized.handle,
			platform: normalized.platform
		});
	}

	const ranked = rankSocialHandles(candidates);
	return {
		creatorName,
		primaryHandle: ranked[0]?.handle ?? '',
		primaryPlatform: ranked[0]?.platform ?? 'X',
		allHandles: ranked,
		website
	};
}

/**
 * Resolve authoritative social media handles directly from an OCME creator DID.
 * Returns `resolved_empty` (with empty handle) when the DID has no social media
 * entries so callers leave the handle blank for manual entry or "Find Handle".
 */
export async function resolveCreatorSocialsFromDid(
	creatorDid: string,
	options: {
		fetchFn?: typeof fetch;
		bypassCache?: boolean;
		timeoutMs?: number;
	} = {}
): Promise<DidSocialResolution> {
	const trimmedDid = String(creatorDid || '').trim();
	const resolvedUrl = buildCreatorDidDocumentUrl(trimmedDid);
	if (!resolvedUrl) {
		return {
			creatorDid: trimmedDid,
			resolvedUrl: null,
			status: 'invalid_did',
			creatorName: '',
			primaryHandle: '',
			primaryPlatform: 'X',
			allHandles: [],
			website: ''
		};
	}

	const now = Date.now();
	if (!options.bypassCache) {
		const cached = resolutionCache.get(resolvedUrl);
		if (cached && now - cached.at < CACHE_TTL_MS) {
			return cached.value;
		}
	}

	const fetchImpl = options.fetchFn ?? fetch;
	const timeoutMs = options.timeoutMs ?? 8_000;
	try {
		const response = await fetchImpl(resolvedUrl, {
			method: 'GET',
			headers: {
				accept: 'application/did+json, application/json',
				'user-agent': 'ShowrunnerMediaStudio/1.0'
			},
			signal: AbortSignal.timeout(timeoutMs)
		});
		if (!response.ok) {
			return {
				creatorDid: trimmedDid,
				resolvedUrl,
				status: 'fetch_error',
				creatorName: '',
				primaryHandle: '',
				primaryPlatform: 'X',
				allHandles: [],
				website: '',
				error: `HTTP ${response.status}`
			};
		}
		const doc = (await response.json()) as unknown;
		const extracted = extractSocialHandlesFromDidDocument(doc);
		const result: DidSocialResolution = {
			creatorDid: trimmedDid,
			resolvedUrl,
			status: extracted.allHandles.length > 0 ? 'resolved_with_handles' : 'resolved_empty',
			creatorName: extracted.creatorName,
			primaryHandle: extracted.primaryHandle,
			primaryPlatform: extracted.primaryPlatform,
			allHandles: extracted.allHandles.map((c) => ({ ...c, sourceUrl: resolvedUrl })),
			website: extracted.website
		};
		resolutionCache.set(resolvedUrl, { at: now, value: result });
		return result;
	} catch (cause) {
		return {
			creatorDid: trimmedDid,
			resolvedUrl,
			status: 'fetch_error',
			creatorName: '',
			primaryHandle: '',
			primaryPlatform: 'X',
			allHandles: [],
			website: '',
			error: cause instanceof Error ? cause.message : String(cause)
		};
	}
}
