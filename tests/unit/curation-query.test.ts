// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import type { CurationItem } from '../../src/lib/curation/contracts.ts';
import { filterAndSort } from '../../src/lib/curation/query.ts';

function makeItem(overrides: Partial<CurationItem> & { id: string }): CurationItem {
	return {
		path: `/media/${overrides.id}.mp4`,
		title: overrides.id,
		artist: 'Unknown',
		durationSeconds: 0,
		width: 1920,
		height: 1080,
		fps: 30,
		createdAt: '2026-01-01T00:00:00.000Z',
		safety: 'unknown',
		...overrides
	};
}

const fixtures: CurationItem[] = [
	makeItem({
		id: 'a',
		title: 'Sunset Mix',
		artist: 'DJ Nova',
		label: 'Night Label',
		platform: 'youtube',
		genre: 'House',
		durationSeconds: 120,
		createdAt: '2026-01-03T00:00:00.000Z',
		safety: 'clear',
		tags: ['sunset', 'chill']
	}),
	makeItem({
		id: 'b',
		title: 'Late Night',
		artist: 'DJ Nova',
		label: 'Dawn',
		platform: 'vimeo',
		genre: 'Techno',
		durationSeconds: 240,
		createdAt: '2026-01-01T00:00:00.000Z',
		safety: 'needs_review',
		tags: ['night']
	}),
	makeItem({
		id: 'c',
		title: 'Sunrise',
		artist: 'Aria',
		platform: 'youtube',
		genre: 'House',
		durationSeconds: 60,
		createdAt: '2026-01-02T00:00:00.000Z',
		safety: 'clear'
	}),
	makeItem({
		id: 'd',
		title: 'Untitled',
		artist: 'Zed',
		durationSeconds: 180,
		createdAt: '2026-01-04T00:00:00.000Z',
		safety: 'blocked'
	}),
	makeItem({
		id: 'e',
		title: 'Café Nights',
		artist: 'Bella',
		label: 'Night Label',
		platform: 'vimeo',
		genre: 'ambient',
		durationSeconds: 300,
		createdAt: '2026-01-05T00:00:00.000Z',
		safety: 'unknown',
		tags: ['Chill']
	})
];

describe('filterAndSort', () => {
	it('searches title, artist, label, genre and tags case-insensitively', () => {
		expect(filterAndSort(fixtures, { q: 'SUNSET' }).items.map((item) => item.id)).toEqual(['a']);
		expect(filterAndSort(fixtures, { q: 'dawn' }).items.map((item) => item.id)).toEqual(['b']);
		expect(filterAndSort(fixtures, { q: 'house' }).items.map((item) => item.id)).toEqual([
			'a',
			'c'
		]);
		expect(filterAndSort(fixtures, { q: 'chill' }).items.map((item) => item.id)).toEqual([
			'e',
			'a'
		]);
		expect(filterAndSort(fixtures, { q: 'café' }).items.map((item) => item.id)).toEqual(['e']);
		expect(filterAndSort(fixtures, { q: 'nova house' }).items.map((item) => item.id)).toEqual([
			'a'
		]);
	});

	it('applies safety, genre and platform filters', () => {
		expect(filterAndSort(fixtures, { safety: 'needs_review' }).items.map((item) => item.id)).toEqual([
			'b'
		]);
		expect(filterAndSort(fixtures, { genre: 'HOUSE' }).items.map((item) => item.id)).toEqual([
			'a',
			'c'
		]);
		expect(filterAndSort(fixtures, { platform: 'vimeo' }).items.map((item) => item.id)).toEqual([
			'e',
			'b'
		]);
		expect(
			filterAndSort(fixtures, { genre: 'house', platform: 'youtube' }).items.map((item) => item.id)
		).toEqual(['a', 'c']);
	});

	it('sorts deterministically with an ascending id tiebreak', () => {
		expect(filterAndSort(fixtures, { sort: 'recent' }).items.map((item) => item.id)).toEqual([
			'e',
			'd',
			'a',
			'c',
			'b'
		]);
		expect(filterAndSort(fixtures, { sort: 'title' }).items.map((item) => item.id)).toEqual([
			'e',
			'b',
			'c',
			'a',
			'd'
		]);
		expect(filterAndSort(fixtures, { sort: 'title', dir: 'desc' }).items.map((item) => item.id)).toEqual([
			'd',
			'a',
			'c',
			'b',
			'e'
		]);
		expect(filterAndSort(fixtures, { sort: 'duration' }).items.map((item) => item.id)).toEqual([
			'e',
			'b',
			'd',
			'a',
			'c'
		]);
		expect(filterAndSort(fixtures, { sort: 'safety' }).items.map((item) => item.id)).toEqual([
			'a',
			'c',
			'b',
			'd',
			'e'
		]);

		const tied = [
			makeItem({ id: 'z', title: 'Same' }),
			makeItem({ id: 'a', title: 'Same' })
		];
		expect(filterAndSort(tied, { sort: 'title', dir: 'desc' }).items.map((item) => item.id)).toEqual([
			'a',
			'z'
		]);
	});

	it('paginates after filtering while reporting the pre-pagination total', () => {
		const result = filterAndSort(fixtures, { sort: 'recent', offset: 1, limit: 2 });
		expect(result.items.map((item) => item.id)).toEqual(['d', 'a']);
		expect(result.total).toBe(5);
		expect(result.offset).toBe(1);
		expect(result.limit).toBe(2);
	});

	it('reports facet counts over the filtered set', () => {
		const all = filterAndSort(fixtures);
		expect(all.facets.safety).toEqual({ clear: 2, needs_review: 1, blocked: 1, unknown: 1 });
		expect(all.facets.genre).toEqual([
			{ value: 'House', count: 2 },
			{ value: 'ambient', count: 1 },
			{ value: 'Techno', count: 1 }
		]);
		expect(all.facets.platform).toEqual([
			{ value: 'vimeo', count: 2 },
			{ value: 'youtube', count: 2 }
		]);

		const house = filterAndSort(fixtures, { genre: 'house' });
		expect(house.facets.safety).toEqual({ clear: 2, needs_review: 0, blocked: 0, unknown: 0 });
		expect(house.facets.genre).toEqual([{ value: 'House', count: 2 }]);
	});

	it('does not mutate the input array', () => {
		const input = [...fixtures];
		filterAndSort(input, { sort: 'title', dir: 'desc' });
		expect(input.map((item) => item.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
	});
});
