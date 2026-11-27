// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	PERCENT_TOTAL_UNITS,
	REGISTRY_SHARE_TOTAL,
	SplitShareError,
	splitSheetToRegistryShares,
	sumRegistryShares
} from '../../src/lib/server/showrunner-delivery/split-shares.ts';

function percentageOf(share: { percentage: number }, total = 100): number {
	return (share.percentage / total) * 100;
}

function sheetOf(percentages: number[]) {
	return splitSheetToRegistryShares(percentages.map((percentage) => ({ percentage })));
}

function codeOf(run: () => unknown): string {
	try {
		run();
	} catch (error) {
		if (error instanceof SplitShareError) return error.code;
		throw error;
	}
	throw new Error('expected the split conversion to refuse');
}

describe('split sheet integer shares', () => {
	it('sums to exactly 100 for every awkward well-formed split', () => {
		const cases: number[][] = [
			[100],
			[50, 50],
			[99.9999, 0.0001],
			[0.0001, 0.0001, 99.9998],
			[33.3333, 33.3333, 33.3334],
			[12.5, 12.5, 75],
			[10.101, 20.202, 30.303, 39.394],
			[1.1111, 2.2222, 3.3333, 4.4444, 5.5555, 6.6667, 76.6668],
			[11.1111, 11.1111, 11.1111, 11.1111, 11.1111, 11.1111, 11.1111, 11.1111, 11.1112],
			[
				7.6923, 7.6923, 7.6923, 7.6923, 7.6923, 7.6923, 7.6923, 7.6923, 7.6923, 7.6923, 7.6923,
				7.6923, 7.6924
			]
		];
		for (const percentages of cases) {
			const sheet = sheetOf(percentages);
			expect(sheet.totalUnits).toBe(PERCENT_TOTAL_UNITS);
			expect(sheet.totalIntegerShares).toBe(REGISTRY_SHARE_TOTAL);
			expect(sumRegistryShares(sheet.shares)).toBe(REGISTRY_SHARE_TOTAL);
			expect(sheet.shares).toHaveLength(percentages.length);
			for (const share of sheet.shares) {
				expect(Number.isInteger(share.integerShare)).toBe(true);
				expect(share.integerShare).toBeGreaterThanOrEqual(0);
				expect(share.integerShare).toBeLessThanOrEqual(REGISTRY_SHARE_TOTAL);
				expect(Math.abs(share.integerShare - share.percentage)).toBeLessThanOrEqual(1);
			}
		}
	});

	it('splits 100 ways of 1% into one share each', () => {
		const sheet = sheetOf(Array.from({ length: 100 }, () => 1));
		expect(sheet.shares.map((share) => share.integerShare)).toEqual(Array(100).fill(1));
		expect(sumRegistryShares(sheet.shares)).toBe(100);
	});

	it('awards the Hamilton remainder seats by largest remainder', () => {
		const sheet = sheetOf([33.3333, 33.3333, 33.3334]);
		expect(sheet.shares.map((share) => share.integerShare)).toEqual([33, 33, 34]);
		expect(sheet.shares[2].remainderUnits).toBeGreaterThan(sheet.shares[0].remainderUnits);
	});

	it('breaks a remainder tie by the original allocation order', () => {
		const sheet = sheetOf([12.5, 12.5, 75]);
		expect(sheet.shares.map((share) => share.integerShare)).toEqual([13, 12, 75]);
		expect(sheet.shares[0].remainderUnits).toBe(sheet.shares[1].remainderUnits);
	});

	it('keeps zero and tiny allocations from stealing a whole share', () => {
		const sheet = sheetOf([99.9999, 0.0001, 0, 0]);
		expect(sheet.shares.map((share) => share.integerShare)).toEqual([100, 0, 0, 0]);
		expect(sumRegistryShares(sheet.shares)).toBe(100);
	});

	it('preserves order and creator metadata on every integer share', () => {
		const sheet = splitSheetToRegistryShares([
			{ percentage: 20, creatorDid: 'did:creator:one', creatorEmail: 'ONE@Example.test' },
			{ percentage: 30, creatorDid: 'did:creator:two' },
			{ percentage: 50, creatorEmail: 'three@example.test' }
		]);
		expect(sheet.shares.map((share) => share.index)).toEqual([0, 1, 2]);
		expect(sheet.shares.map((share) => share.creatorDid)).toEqual([
			'did:creator:one',
			'did:creator:two',
			undefined
		]);
		expect(sheet.shares[0].creatorEmail).toBe('ONE@Example.test');
		expect(sheet.shares[0].percentage).toBe(20);
		expect(percentageOf(sheet.shares[0], 100)).toBe(20);
	});

	it('refuses an empty sheet', () => {
		expect(codeOf(() => splitSheetToRegistryShares([]))).toBe('split_integer_total_unbalanced');
	});

	it('refuses a total above or below 100%', () => {
		expect(codeOf(() => sheetOf([50, 50.0001]))).toBe('split_integer_total_unbalanced');
		expect(codeOf(() => sheetOf([49.9999, 50]))).toBe('split_integer_total_unbalanced');
	});

	it('refuses malformed corrections instead of rounding them', () => {
		expect(codeOf(() => sheetOf([-1, 101]))).toBe('split_entry_invalid');
		expect(codeOf(() => sheetOf([Number.NaN]))).toBe('split_entry_invalid');
		expect(codeOf(() => sheetOf([Number.POSITIVE_INFINITY, 0]))).toBe('split_entry_invalid');
		expect(codeOf(() => sheetOf([12.34567, 87.65433]))).toBe('split_entry_invalid');
	});
});
