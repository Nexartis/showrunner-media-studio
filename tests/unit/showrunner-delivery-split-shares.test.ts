// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	PERCENT_TOTAL_UNITS,
	REGISTRY_SHARE_TOTAL,
	SplitShareError,
	type SplitShareErrorCode,
	splitSheetToRegistryShares,
	sumRegistryShares
} from '../../src/lib/server/showrunner-delivery/split-shares.ts';

function codeOf(run: () => unknown): SplitShareErrorCode | 'no_error' {
	try {
		run();
		return 'no_error';
	} catch (error) {
		if (error instanceof SplitShareError) return error.code;
		throw error;
	}
}

describe('split sheet -> Registry integer shares', () => {
	it('balances a three-way equal split with Hamilton largest remainder', () => {
		const sheet = splitSheetToRegistryShares([
			{ percentage: 33.3333, creatorDid: 'did:creator:a' },
			{ percentage: 33.3333, creatorDid: 'did:creator:b' },
			{ percentage: 33.3334, creatorDid: 'did:creator:c' }
		]);

		expect(sheet.shares.map((share) => share.integerShare)).toEqual([33, 33, 34]);
		expect(sheet.totalUnits).toBe(PERCENT_TOTAL_UNITS);
		expect(sheet.totalIntegerShares).toBe(REGISTRY_SHARE_TOTAL);
		expect(sumRegistryShares(sheet.shares)).toBe(100);
	});

	it('balances a seven-way awkward split to exactly 100', () => {
		const sevenWay = [
			14.2857, 14.2857, 14.2857, 14.2857, 14.2857, 14.2857, 14.2858
		];
		const sheet = splitSheetToRegistryShares(
			sevenWay.map((percentage, index) => ({ percentage, creatorEmail: `seven-${index}@example.test` }))
		);

		expect(sheet.shares.map((share) => share.integerShare)).toEqual([15, 14, 14, 14, 14, 14, 15]);
		expect(sumRegistryShares(sheet.shares)).toBe(100);
		expect(sheet.shares.every((share, index) => share.index === index)).toBe(true);
		expect(sheet.shares[6].creatorEmail).toBe('seven-6@example.test');
	});

	it('always sums to exactly 100 for a table of awkward well-formed sheets', () => {
		const sheets: number[][] = [
			[50, 50],
			[12.3456, 7.6544, 30, 10, 40],
			[0.0001, 99.9999],
			[33.3333, 33.3333, 33.3334],
			[1.1111, 2.2222, 3.3333, 4.4444, 5.5555, 6.6667, 76.6668],
			[99.9999, 0.0001]
		];

		for (const percentages of sheets) {
			const sheet = splitSheetToRegistryShares(
				percentages.map((percentage) => ({ percentage }))
			);
			expect(sumRegistryShares(sheet.shares)).toBe(100);
			expect(sheet.totalUnits).toBe(PERCENT_TOTAL_UNITS);
		}
	});

	it('keeps zero allocations at zero while the positive shares absorb the remainder', () => {
		const withZero = splitSheetToRegistryShares([
			{ percentage: 100 },
			{ percentage: 0 },
			{ percentage: 0 }
		]);
		expect(withZero.shares.map((share) => share.integerShare)).toEqual([100, 0, 0]);

		const tinyShare = splitSheetToRegistryShares([
			{ percentage: 0.0001 },
			{ percentage: 99.9999 }
		]);
		expect(tinyShare.shares.map((share) => share.integerShare)).toEqual([0, 100]);
		expect(sumRegistryShares(tinyShare.shares)).toBe(100);
	});

	it('refuses an empty split sheet', () => {
		expect(codeOf(() => splitSheetToRegistryShares([]))).toBe('split_integer_total_unbalanced');
	});

	it('refuses percentages that do not balance to 1,000,000 units', () => {
		expect(
			codeOf(() =>
				splitSheetToRegistryShares([
					{ percentage: 33.3333 },
					{ percentage: 33.3333 },
					{ percentage: 33.3333 }
				])
			)
		).toBe('split_integer_total_unbalanced');

		expect(
			codeOf(() =>
				splitSheetToRegistryShares([
					{ percentage: 60 },
					{ percentage: 39.9999 }
				])
			)
		).toBe('split_integer_total_unbalanced');
	});

	it('refuses malformed entries instead of rounding them silently', () => {
		expect(codeOf(() => splitSheetToRegistryShares([{ percentage: -1 }, { percentage: 101 }]))).toBe(
			'split_entry_invalid'
		);
		expect(
			codeOf(() =>
				splitSheetToRegistryShares([
					{ percentage: 12.34567 },
					{ percentage: 87.65433 }
				])
			)
		).toBe('split_entry_invalid');
		expect(
			codeOf(() => splitSheetToRegistryShares([{ percentage: Number.NaN }]))
		).toBe('split_entry_invalid');
	});
});
