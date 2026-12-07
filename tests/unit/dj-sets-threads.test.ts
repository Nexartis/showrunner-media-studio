// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import { deriveThreadKey, orderByThreads } from '../../src/lib/dj-mix/threads.ts';

describe('thread-woven ordering', () => {
	it('round-robins across artist threads so each thread recurs', () => {
		const items = [
			{ id: 'a1', artist: 'A' },
			{ id: 'a2', artist: 'A' },
			{ id: 'b1', artist: 'B' },
			{ id: 'b2', artist: 'B' },
			{ id: 'c1', artist: 'C' }
		];
		const ordered = orderByThreads(items);
		expect(new Set(ordered.map((item) => item.id)).size).toBe(items.length);
		// No artist repeats back-to-back while another artist remains.
		for (let index = 1; index < ordered.length; index += 1) {
			expect(ordered[index].artist).not.toBe(ordered[index - 1].artist);
		}
	});

	it('derives the thread from the filename prefix when artist is unknown', () => {
		expect(deriveThreadKey({ id: 'x', name: 'BchCityAngel_Fire_To_Valhalla.mp4' })).toBe(
			'BchCityAngel'
		);
		expect(deriveThreadKey({ id: 'x', name: 'CodySavage_Storm_Chaser.mp4' })).toBe('CodySavage');
	});

	it('is deterministic and preserves every item', () => {
		const items = [
			{ id: '1', artist: 'Saints' },
			{ id: '2', artist: 'Zenith' },
			{ id: '3', artist: 'Saints' },
			{ id: '4', artist: 'Zenith' }
		];
		const first = orderByThreads(items).map((item) => item.id);
		const second = orderByThreads(items).map((item) => item.id);
		expect(first).toEqual(second);
		expect(first.sort()).toEqual(['1', '2', '3', '4']);
	});
});
