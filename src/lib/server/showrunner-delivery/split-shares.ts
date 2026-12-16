// SPDX-License-Identifier: MIT
/**
 * DJ-mix split sheet -> Registry integer shares.
 *
 * A split sheet arrives expressed as percentages with four decimal places
 * (33.3333%). Those are first materialised at the 1,000,000-unit scale
 * (100% = 1,000,000 units), then a SECOND Hamilton largest-remainder pass
 * converts the unit percentages into REGISTRY INTEGER SHARES that sum to
 * exactly 100. The second pass is required because Registry shares are
 * integers; distributing directly from raw percentages loses the guarantee
 * that the final shares balance.
 *
 * Everything here is pure. Refusals are loud and classified.
 */

/** Legacy Registry share total (integer percent). */
export const REGISTRY_SHARE_TOTAL = 100;
/** Migration 0076 canonical Registry basis-points share total (100% = 10,000 bps). */
export const REGISTRY_BPS_SHARE_TOTAL = 10_000;
export type RegistryShareScale = typeof REGISTRY_SHARE_TOTAL | typeof REGISTRY_BPS_SHARE_TOTAL;
/** Percentage units: 100% at four decimal places == 1,000,000 units. */
export const PERCENT_TOTAL_UNITS = 1_000_000;
/** One Registry integer share expressed in percentage units. */
export const UNITS_PER_REGISTRY_SHARE = PERCENT_TOTAL_UNITS / REGISTRY_SHARE_TOTAL;

const DECIMAL_SCALE = 10_000;
const PRECISION_EPSILON = 1e-6;

export type SplitShareErrorCode =
	| 'split_integer_total_unbalanced'
	| 'split_entry_invalid';

export interface SplitShareErrorDetails {
	readonly index?: number;
	readonly percentage?: number;
	readonly expectedUnits?: number;
	readonly actualUnits?: number;
}

export class SplitShareError extends Error {
	readonly code: SplitShareErrorCode;
	readonly details: SplitShareErrorDetails;

	constructor(code: SplitShareErrorCode, message: string, details: SplitShareErrorDetails = {}) {
		super(message);
		this.name = 'SplitShareError';
		this.code = code;
		this.details = details;
	}
}

export interface SplitSheetAllocation {
	percentage: number;
	creatorDid?: string | null;
	creatorEmail?: string | null;
}

export interface RegistryShare extends SplitSheetAllocation {
	/** Position in the supplied split sheet. */
	index: number;
	/** The allocation expressed at the 1,000,000-unit percentage scale. */
	units: number;
	/** Registry integer share; all shares sum to REGISTRY_SHARE_TOTAL. */
	integerShare: number;
	/** Fractional units left after the integer share, used by Hamilton. */
	remainderUnits: number;
}

export interface RegistryShareSheet {
	shares: RegistryShare[];
	totalUnits: number;
	totalIntegerShares: number;
}

interface WorkingShare {
	index: number;
	allocation: SplitSheetAllocation;
	units: number;
	integerShare: number;
	remainderUnits: number;
}

function toUnits(allocation: SplitSheetAllocation, index: number): number {
	const percentage = allocation.percentage;
	if (typeof percentage !== 'number' || !Number.isFinite(percentage) || percentage < 0) {
		throw new SplitShareError(
			'split_entry_invalid',
			`Split allocation at index ${index} must be a finite, non-negative percentage`,
			{ index, percentage }
		);
	}
	const scaled = percentage * DECIMAL_SCALE;
	const units = Math.round(scaled);
	if (Math.abs(scaled - units) > PRECISION_EPSILON) {
		throw new SplitShareError(
			'split_entry_invalid',
			`Split allocation at index ${index} has more than four decimal places`,
			{ index, percentage }
		);
	}
	return units;
}

/**
 * Convert a split sheet (four-decimal percentages) to Registry integer shares.
 *
 * Throws `SplitShareError('split_integer_total_unbalanced')` for an empty
 * sheet or when the 1,000,000-unit percentages do not balance to 100%.
 * Throws `SplitShareError('split_entry_invalid')` for a malformed entry.
 */
export function splitSheetToRegistryShares(
	allocations: readonly SplitSheetAllocation[],
	shareScale: RegistryShareScale = REGISTRY_SHARE_TOTAL
): RegistryShareSheet {
	if (allocations.length === 0) {
		throw new SplitShareError(
			'split_integer_total_unbalanced',
			'A split sheet must contain at least one allocation',
			{ expectedUnits: PERCENT_TOTAL_UNITS, actualUnits: 0 }
		);
	}

	const working: WorkingShare[] = allocations.map((allocation, index) => {
		const units = toUnits(allocation, index);
		const numerator = units * shareScale;
		const floor = Math.floor(numerator / PERCENT_TOTAL_UNITS);
		return {
			index,
			allocation,
			units,
			integerShare: floor,
			remainderUnits: numerator - floor * PERCENT_TOTAL_UNITS
		};
	});

	const actualUnits = working.reduce((sum, share) => sum + share.units, 0);
	if (actualUnits !== PERCENT_TOTAL_UNITS) {
		throw new SplitShareError(
			'split_integer_total_unbalanced',
			`Split sheet percentages total ${actualUnits} units; expected exactly ${PERCENT_TOTAL_UNITS}`,
			{ expectedUnits: PERCENT_TOTAL_UNITS, actualUnits }
		);
	}

	const floorTotal = working.reduce((sum, share) => sum + share.integerShare, 0);
	const seats = shareScale - floorTotal;
	if (seats < 0 || seats > working.length) {
		throw new SplitShareError(
			'split_integer_total_unbalanced',
			'Hamilton remainder seat count is outside the allocation set',
			{ expectedUnits: PERCENT_TOTAL_UNITS, actualUnits }
		);
	}

	if (seats > 0) {
		const byRemainder = [...working].sort((left, right) => {
			if (left.remainderUnits !== right.remainderUnits) {
				return right.remainderUnits - left.remainderUnits;
			}
			return left.index - right.index;
		});
		for (let seat = 0; seat < seats; seat += 1) {
			byRemainder[seat].integerShare += 1;
		}
	}

	const totalIntegerShares = working.reduce((sum, share) => sum + share.integerShare, 0);
	if (totalIntegerShares !== shareScale) {
		throw new SplitShareError(
			'split_integer_total_unbalanced',
			`Registry integer shares total ${totalIntegerShares}; expected ${shareScale}`,
			{ expectedUnits: PERCENT_TOTAL_UNITS, actualUnits }
		);
	}

	return {
		shares: working.map((share) => ({
			index: share.index,
			creatorDid: share.allocation.creatorDid,
			creatorEmail: share.allocation.creatorEmail,
			percentage: share.allocation.percentage,
			units: share.units,
			integerShare: share.integerShare,
			remainderUnits: share.remainderUnits
		})),
		totalUnits: actualUnits,
		totalIntegerShares
	};
}

/** Sum of Registry integer shares; the invariant is exactly 100. */
export function sumRegistryShares(shares: readonly RegistryShare[]): number {
	return shares.reduce((sum, share) => sum + share.integerShare, 0);
}
