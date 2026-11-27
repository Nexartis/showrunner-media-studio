// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { CurationItem, CurationQuery, CurationSafety, CurationSort } from './contracts';

/**
 * Pure filter/search/sort over the curation read model.
 *
 * Every comparison is case-insensitive and locale-independent (code-unit
 * ordering after NFC + lowercase), and every sort ends with an ascending id
 * tiebreak, so the same input array always produces the same order.
 */

export interface CurationFacetValue {
	value: string;
	count: number;
}

export interface CurationFacets {
	safety: Record<CurationSafety, number>;
	genre: CurationFacetValue[];
	platform: CurationFacetValue[];
}

export interface CurationFilterResult {
	items: CurationItem[];
	/** Filtered count before limit/offset are applied. */
	total: number;
	facets: CurationFacets;
	offset: number;
	limit: number | null;
}

const SAFETY_RANK: Record<CurationSafety, number> = {
	clear: 0,
	needs_review: 1,
	blocked: 2,
	unknown: 3
};

const DEFAULT_DIRECTION: Record<CurationSort, 'asc' | 'desc'> = {
	recent: 'desc',
	title: 'asc',
	artist: 'asc',
	duration: 'desc',
	safety: 'asc'
};

export function normalizeCurationText(value: string | undefined): string {
	if (!value) return '';
	return value.normalize('NFC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

function searchTerms(query: string | undefined): string[] {
	const normalized = normalizeCurationText(query);
	return normalized.length > 0 ? normalized.split(' ') : [];
}

function matchesSearch(item: CurationItem, terms: readonly string[]): boolean {
	if (terms.length === 0) return true;
	const haystack = normalizeCurationText(
		[item.title, item.artist, item.label ?? '', item.genre ?? '', ...(item.tags ?? [])].join(' ')
	);
	return terms.every((term) => haystack.includes(term));
}

function matchesFilters(item: CurationItem, query: CurationQuery): boolean {
	if (query.safety && (item.safety ?? 'unknown') !== query.safety) return false;
	if (query.genre && normalizeCurationText(item.genre) !== normalizeCurationText(query.genre)) {
		return false;
	}
	if (query.platform && normalizeCurationText(item.platform) !== normalizeCurationText(query.platform)) {
		return false;
	}
	return true;
}

function compareNumber(left: number, right: number): number {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

function compareText(left: string, right: string): number {
	const a = normalizeCurationText(left);
	const b = normalizeCurationText(right);
	if (a < b) return -1;
	if (a > b) return 1;
	return 0;
}

function primaryComparison(
	left: CurationItem,
	right: CurationItem,
	sort: CurationSort
): number {
	switch (sort) {
		case 'recent': {
			const leftTime = Date.parse(left.createdAt);
			const rightTime = Date.parse(right.createdAt);
			return compareNumber(
				Number.isNaN(leftTime) ? 0 : leftTime,
				Number.isNaN(rightTime) ? 0 : rightTime
			);
		}
		case 'title':
			return compareText(left.title, right.title);
		case 'artist':
			return compareText(left.artist, right.artist);
		case 'duration':
			return compareNumber(left.durationSeconds, right.durationSeconds);
		case 'safety':
			return compareNumber(
				SAFETY_RANK[left.safety ?? 'unknown'],
				SAFETY_RANK[right.safety ?? 'unknown']
			);
	}
}

function sortComparison(
	left: CurationItem,
	right: CurationItem,
	sort: CurationSort,
	direction: 'asc' | 'desc'
): number {
	const primary = primaryComparison(left, right, sort);
	if (primary !== 0) return direction === 'desc' ? -primary : primary;
	return compareText(left.id, right.id);
}

function addFacetValue(
	values: Map<string, CurationFacetValue>,
	rawValue: string | undefined
): void {
	if (!rawValue) return;
	const trimmed = rawValue.trim();
	if (!trimmed) return;
	const key = normalizeCurationText(trimmed);
	if (!key) return;
	const existing = values.get(key);
	if (existing) {
		existing.count += 1;
		// Keep the lexicographically smallest original spelling so facet output is
		// independent of inventory iteration order.
		if (trimmed < existing.value) existing.value = trimmed;
		return;
	}
	values.set(key, { value: trimmed, count: 1 });
}

function facetValues(values: Map<string, CurationFacetValue>): CurationFacetValue[] {
	return [...values.values()].sort(
		(left, right) => right.count - left.count || compareText(left.value, right.value)
	);
}

export function filterAndSort(items: readonly CurationItem[], query: CurationQuery = {}): CurationFilterResult {
	const terms = searchTerms(query.q);
	const filtered = items.filter((item) => matchesSearch(item, terms) && matchesFilters(item, query));

	const sort = query.sort ?? 'recent';
	const direction = query.dir ?? DEFAULT_DIRECTION[sort];
	const ordered = [...filtered].sort((left, right) =>
		sortComparison(left, right, sort, direction)
	);

	const safety: Record<CurationSafety, number> = {
		clear: 0,
		needs_review: 0,
		blocked: 0,
		unknown: 0
	};
	const genres = new Map<string, CurationFacetValue>();
	const platforms = new Map<string, CurationFacetValue>();
	for (const item of filtered) {
		safety[item.safety ?? 'unknown'] += 1;
		addFacetValue(genres, item.genre);
		addFacetValue(platforms, item.platform);
	}

	const offset = query.offset ?? 0;
	const limit = query.limit ?? null;
	const page =
		limit === null ? ordered.slice(offset) : ordered.slice(offset, offset + limit);

	return {
		items: page,
		total: ordered.length,
		facets: {
			safety,
			genre: facetValues(genres),
			platform: facetValues(platforms)
		},
		offset,
		limit
	};
}
