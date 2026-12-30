// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { describe, expect, it } from 'vitest';
import {
	formatCustodyHistory,
	formatDraftFreshness
} from '../../src/lib/show-compiler/draft-freshness';

const unknown = Object.freeze({ airingCount: 0, neverAired: false, daysSinceLastAired: null });
const fresh = Object.freeze({ ...unknown, neverAired: true });
const repeat = Object.freeze({ ...unknown, airingCount: 2, daysSinceLastAired: 0 });
const rested = Object.freeze({ ...repeat, daysSinceLastAired: 30 });

describe('airing evidence labels', () => {
	it('requires explicit confirmation before showing Never aired in custody', () => {
		expect(formatCustodyHistory(unknown)).toBe('History unknown');
		expect(formatCustodyHistory(fresh)).toBe('Never aired');
		expect(formatCustodyHistory(repeat)).toBe('Aired 2×');
	});

	it('omits counts for absent or incomplete history', () => {
		expect(formatDraftFreshness([])).toBe('History unknown');
		expect(formatDraftFreshness([unknown, unknown], 30)).toBe('History unknown');
		expect(formatDraftFreshness([{ ...repeat, daysSinceLastAired: null }])).toBe('History unknown');
	});

	it('reports only confirmed tracks and identifies gaps', () => {
		expect(formatDraftFreshness([repeat, unknown])).toBe('History unknown for 1 of 2 tracks');
		const slots = Object.freeze([fresh, rested, unknown]);
		expect(formatDraftFreshness(slots)).toBe(
			'1 confirmed fresh · History unknown for 1 of 3 tracks'
		);
		expect(formatDraftFreshness(slots, 30)).toBe(
			'1 confirmed never-aired · 1 confirmed rested (30d+) · History unknown for 1 of 3 tracks'
		);
	});

	it('preserves exact counts and thresholds when every slot has evidence', () => {
		expect(formatDraftFreshness([repeat, rested])).toBe('0 fresh');
		expect(formatDraftFreshness([fresh, repeat])).toBe('1 fresh');
		expect(formatDraftFreshness([repeat, rested], 31)).toBe('0 never-aired, 0 rested (31d+)');
		expect(formatDraftFreshness([fresh, rested], 30)).toBe('1 never-aired, 1 rested (30d+)');
	});

	it('rejects contradictory and invalid values', () => {
		for (const item of [
			{ ...fresh, airingCount: 1 },
			{ ...fresh, lastAiredAt: '2025-01-01T00:00:00Z' },
			{ ...repeat, lastAiredAt: 'invalid' },
			{ ...repeat, lastAiredAt: '2999-01-01T00:00:00Z' },
			{ ...repeat, airingCount: -1 },
			{ ...repeat, airingCount: 1.5 }
		]) {
			expect(formatCustodyHistory(item)).toBe('History unknown');
			expect(formatDraftFreshness([item], 30)).toBe('History unknown');
		}
		for (const item of [
			{ ...fresh, daysSinceLastAired: 1 },
			{ ...repeat, daysSinceLastAired: -1 },
			{ ...repeat, daysSinceLastAired: Number.NaN }
		]) {
			expect(formatDraftFreshness([item])).toBe('History unknown');
		}
	});
});
