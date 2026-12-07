// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	DJ_MIX_SPLIT_SHEET_SCHEMA,
	djMixDuration,
	djMixTrackDuration,
	type DjMixDraft
} from './contracts.ts';

type SplitRole =
	'artist' | 'producer' | 'remixer' | 'vocalist' | 'songwriter' | 'engineer' | 'other';

export class DjMixSplitSheetError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(message);
		this.name = 'DjMixSplitSheetError';
		this.code = code;
	}
}

export interface DjMixSplitSheetOptions {
	showrunnerFeePercent?: number;
}

export interface DjMixSplitSheetEntry {
	creatorName: string;
	creatorDid?: string;
	roles: SplitRole[];
	sharePercent: number;
	weightedSeconds: number;
	trackIndexes: number[];
}

export interface DjMixSplitSheet {
	schema: 'aimvs-dj-mix-split-sheet/v1';
	title: string;
	artist: string;
	durationSeconds: number;
	showrunnerFeePercent: number;
	entries: DjMixSplitSheetEntry[];
	totalPercent: number;
	balanced: boolean;
	warnings: string[];
}

interface AggregatedCreator {
	creatorName: string;
	creatorDid?: string;
	roles: SplitRole[];
	weightedSeconds: number;
	trackIndexes: Set<number>;
}

interface PendingEntry {
	creatorName: string;
	creatorDid?: string;
	roles: SplitRole[];
	weightedSeconds: number;
	trackIndexes: number[];
	idealUnits: number;
	units: number;
}

const SHARE_UNITS_PER_PERCENT = 10_000;
const TOTAL_TARGET_UNITS = 100 * SHARE_UNITS_PER_PERCENT;
const TOTAL_TOLERANCE_UNITS = 1;

function roundTo(value: number, decimals: number): number {
	const factor = 10 ** decimals;
	return Math.round(value * factor) / factor;
}

function compareCreatorNames(left: string, right: string): number {
	if (left < right) return -1;
	if (left > right) return 1;
	return 0;
}

function fractionalUnits(units: number): number {
	return units - Math.floor(units);
}

/**
 * Largest-remainder (Hamilton) allocation at 4 decimal places.
 *
 * Each entry carries an exact `idealUnits` value (percent × 10,000). The
 * allocation floors every entry, then hands the leftover units to the largest
 * fractional remainders, so the returned unit total equals the rounded target
 * and the rendered shares always add up exactly.
 */
function allocateUnits(entries: PendingEntry[]): number {
	if (entries.length === 0) return 0;

	const targetUnits = Math.round(entries.reduce((sum, entry) => sum + entry.idealUnits, 0));
	let allocatedUnits = 0;
	for (const entry of entries) {
		entry.units = Math.floor(entry.idealUnits);
		allocatedUnits += entry.units;
	}

	const byRemainder = [...entries].sort((left, right) => {
		const remainderDelta = fractionalUnits(right.idealUnits) - fractionalUnits(left.idealUnits);
		if (remainderDelta !== 0) return remainderDelta;
		const shareDelta = right.idealUnits - left.idealUnits;
		if (shareDelta !== 0) return shareDelta;
		return compareCreatorNames(left.creatorName, right.creatorName);
	});

	let remainingUnits = targetUnits - allocatedUnits;
	let cursor = 0;
	while (remainingUnits > 0) {
		byRemainder[cursor % byRemainder.length].units += 1;
		cursor += 1;
		remainingUnits -= 1;
	}

	return targetUnits;
}

export function computeDjMixSplitSheet(
	draft: DjMixDraft,
	options: DjMixSplitSheetOptions = {}
): DjMixSplitSheet {
	const showrunnerFeePercent = options.showrunnerFeePercent ?? 0;
	if (
		typeof showrunnerFeePercent !== 'number' ||
		!Number.isFinite(showrunnerFeePercent) ||
		showrunnerFeePercent < 0 ||
		showrunnerFeePercent > 100
	) {
		throw new DjMixSplitSheetError(
			'dj_mix_split_fee_invalid',
			`Showrunner fee percent must be a number between 0 and 100 (received ${String(
				showrunnerFeePercent
			)}) (dj_mix_split_fee_invalid)`
		);
	}

	const durationSeconds = djMixDuration(draft);
	const warnings: string[] = [];
	const aggregated = new Map<string, AggregatedCreator>();

	for (const track of draft.tracks) {
		if (track.splits.length === 0) {
			throw new DjMixSplitSheetError(
				'dj_mix_split_missing',
				`Track ${track.index} must have at least one split entry (dj_mix_split_missing)`
			);
		}

		const splitTotal = track.splits.reduce((sum, split) => sum + split.sharePercent, 0);
		if (Math.abs(splitTotal - 100) > 0.01) {
			throw new DjMixSplitSheetError(
				'dj_mix_split_share_invalid',
				`Track ${track.index} split shares total ${splitTotal}, expected 100 (dj_mix_split_share_invalid)`
			);
		}

		const trackDuration = djMixTrackDuration(track);

		for (const split of track.splits) {
			const key = `${split.creatorName}\u0000${split.creatorDid ?? ''}`;
			let creator = aggregated.get(key);
			if (!creator) {
				creator = {
					creatorName: split.creatorName,
					...(split.creatorDid !== undefined ? { creatorDid: split.creatorDid } : {}),
					roles: [],
					weightedSeconds: 0,
					trackIndexes: new Set<number>()
				};
				aggregated.set(key, creator);
			}

			if (!creator.roles.includes(split.role)) {
				creator.roles.push(split.role);
			}
			// Real contributed seconds: the creator's declared share of the
			// track's duration. The showrunner fee is allocated separately and
			// must never be baked into a creator's second weight.
			creator.weightedSeconds += (split.sharePercent * trackDuration) / 100;
			creator.trackIndexes.add(track.index);
		}
	}

	const creatorScale = (100 - showrunnerFeePercent) / 100;
	const pending: PendingEntry[] = [];

	for (const creator of aggregated.values()) {
		const idealPercent =
			durationSeconds > 0 ? (creator.weightedSeconds / durationSeconds) * 100 * creatorScale : 0;
		pending.push({
			creatorName: creator.creatorName,
			...(creator.creatorDid !== undefined ? { creatorDid: creator.creatorDid } : {}),
			roles: creator.roles,
			weightedSeconds: creator.weightedSeconds,
			trackIndexes: [...creator.trackIndexes].sort((left, right) => left - right),
			idealUnits: idealPercent * SHARE_UNITS_PER_PERCENT,
			units: 0
		});
	}

	if (showrunnerFeePercent > 0) {
		pending.push({
			creatorName: 'Showrunner',
			roles: ['other'],
			// The fee entry's seconds are the covered seconds attributed to the
			// fee, not a creator weight and not an identity claim.
			weightedSeconds: (showrunnerFeePercent / 100) * durationSeconds,
			trackIndexes: [],
			idealUnits: showrunnerFeePercent * SHARE_UNITS_PER_PERCENT,
			units: 0
		});
		warnings.push(
			`showrunner_fee_included:${roundTo(showrunnerFeePercent, 4)}% curatorial fee withheld`
		);
	}

	const totalUnits = allocateUnits(pending);

	pending.sort(
		(left, right) =>
			right.units - left.units || compareCreatorNames(left.creatorName, right.creatorName)
	);

	const entries: DjMixSplitSheetEntry[] = pending.map((entry) => ({
		creatorName: entry.creatorName,
		...(entry.creatorDid !== undefined ? { creatorDid: entry.creatorDid } : {}),
		roles: entry.roles,
		sharePercent: entry.units / SHARE_UNITS_PER_PERCENT,
		weightedSeconds: roundTo(entry.weightedSeconds, 3),
		trackIndexes: entry.trackIndexes
	}));

	const totalPercent = roundTo(totalUnits / SHARE_UNITS_PER_PERCENT, 4);
	if (Math.abs(totalUnits - TOTAL_TARGET_UNITS) > TOTAL_TOLERANCE_UNITS) {
		throw new DjMixSplitSheetError(
			'dj_mix_split_total_unbalanced',
			`Split sheet total ${totalPercent} does not balance to 100 (dj_mix_split_total_unbalanced)`
		);
	}

	return {
		schema: DJ_MIX_SPLIT_SHEET_SCHEMA,
		title: draft.title,
		artist: draft.artist,
		durationSeconds,
		showrunnerFeePercent,
		entries,
		totalPercent,
		balanced: true,
		warnings
	};
}
