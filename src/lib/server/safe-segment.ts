// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/**
 * One identifier contract for project ids, tenant refs, job ids and other
 * path/URL segments. A per-route copy of this regex is a drift risk; every
 * caller imports this module instead.
 */
export const SAFE_SEGMENT_PATTERN = /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/;

/** Reference-image asset ids are content-derived: `ref-` + 32 hex chars. */
export const REFERENCE_ASSET_ID_PATTERN = /^ref-[a-f0-9]{32}$/;

export function isSafeSegment(value: string): boolean {
	return SAFE_SEGMENT_PATTERN.test(value);
}
