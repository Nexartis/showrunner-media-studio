// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	splitSheetToRegistryShares,
	type RegistryShareSheet
} from '../server/showrunner-delivery/split-shares.ts';
import type { DjMixSplitSheet } from './split-sheet.ts';

export type DeliverableSplitSheet = DjMixSplitSheet & {
	status?: 'declared' | 'unresolved';
};

/**
 * Final-energy split-sheet exports for DJ Sets finalize.
 *
 * The percent sheet is the human document; the Registry file is the same
 * allocation expressed as integer shares through a second Hamilton pass at the
 * Registry scale. Both are derived from ONE computed split sheet, so the CSV,
 * the JSON and the Registry integers can never disagree.
 *
 * An unresolved split sheet is exported as an explicitly unresolved document
 * (status + refusal field). It is never rendered as a zeroed allocation.
 */

export const DJ_SETS_REGISTRY_SHARES_SCHEMA = 'aimvs-dj-sets-registry-shares/v1';
export const SPLIT_SHEET_CSV_COLUMNS = [
	'status',
	'creator_name',
	'creator_did',
	'roles',
	'share_percent',
	'weighted_seconds',
	'track_indexes',
	'registry_integer_share',
	'note'
] as const;

export type DjSetsSplitExportErrorCode = 'dj_sets_split_registry_unresolved';

export class DjSetsSplitExportError extends Error {
	readonly code: DjSetsSplitExportErrorCode;

	constructor(code: DjSetsSplitExportErrorCode, message: string) {
		super(`${message} (${code})`);
		this.name = 'DjSetsSplitExportError';
		this.code = code;
	}
}

export interface DjSetsRegistryShare {
	index: number;
	creatorName: string;
	creatorDid?: string;
	roles: string[];
	percentage: number;
	units: number;
	integerShare: number;
	remainderUnits: number;
}

export interface DjSetsRegistrySharesFile {
	schema: typeof DJ_SETS_REGISTRY_SHARES_SCHEMA;
	status: 'declared' | 'unresolved';
	title: string;
	artist: string;
	totalUnits: number;
	totalIntegerShares: number;
	shares: DjSetsRegistryShare[];
	refusal?: DjSetsSplitExportErrorCode;
}

const INTEGER_SHARES_UNRESOLVED: DjSetsSplitExportErrorCode = 'dj_sets_split_registry_unresolved';

function isDeclared(sheet: DeliverableSplitSheet): boolean {
	return sheet.status === 'declared' && sheet.balanced && sheet.entries.length > 0;
}

/** Refuse any downstream step that needs a final, balanced split sheet. */
export function assertDeliverableSplitSheet(sheet: DeliverableSplitSheet): void {
	if (!isDeclared(sheet)) {
		throw new DjSetsSplitExportError(
			INTEGER_SHARES_UNRESOLVED,
			'The split sheet is unresolved; declare every creator split before delivery'
		);
	}
}

function registrySheet(sheet: DeliverableSplitSheet): RegistryShareSheet {
	return splitSheetToRegistryShares(
		sheet.entries.map((entry) => ({
			percentage: entry.sharePercent,
			...(entry.creatorDid === undefined ? {} : { creatorDid: entry.creatorDid })
		}))
	);
}

/** The Registry integer-share file. Unresolved sheets export a loud document. */
export function compileRegistrySharesFile(sheet: DeliverableSplitSheet): DjSetsRegistrySharesFile {
	if (!isDeclared(sheet)) {
		return {
			schema: DJ_SETS_REGISTRY_SHARES_SCHEMA,
			status: 'unresolved',
			title: sheet.title,
			artist: sheet.artist,
			totalUnits: 0,
			totalIntegerShares: 0,
			shares: [],
			refusal: INTEGER_SHARES_UNRESOLVED
		};
	}
	const registry = registrySheet(sheet);
	return {
		schema: DJ_SETS_REGISTRY_SHARES_SCHEMA,
		status: 'declared',
		title: sheet.title,
		artist: sheet.artist,
		totalUnits: registry.totalUnits,
		totalIntegerShares: registry.totalIntegerShares,
		shares: registry.shares.map((share) => {
			const entry = sheet.entries[share.index];
			return {
				index: share.index,
				creatorName: entry.creatorName,
				...(share.creatorDid === undefined || share.creatorDid === null
					? {}
					: { creatorDid: share.creatorDid }),
				roles: [...entry.roles],
				percentage: share.percentage,
				units: share.units,
				integerShare: share.integerShare,
				remainderUnits: share.remainderUnits
			};
		})
	};
}

function csvCell(value: string | number | undefined): string {
	const text = value === undefined ? '' : String(value);
	return /[",\r\n]/u.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

/**
 * The human split sheet as RFC-4180 CSV. Rows carry the Registry integer share
 * so a reviewer can reconcile the percent document against Registry shares in
 * one table. An unresolved sheet produces one explicit `unresolved` row.
 */
export function compileSplitSheetCsv(sheet: DeliverableSplitSheet): string {
	const rows: Array<Array<string | number | undefined>> = [
		[...SPLIT_SHEET_CSV_COLUMNS]
	];
	if (!isDeclared(sheet)) {
		rows.push([
			'unresolved',
			'',
			'',
			'',
			'',
			'',
			'',
			'',
			sheet.warnings.join(' | ')
		]);
	} else {
		const registry = compileRegistrySharesFile(sheet);
		for (const share of registry.shares) {
			const entry = sheet.entries[share.index];
			rows.push([
				'declared',
				entry.creatorName,
				entry.creatorDid,
				entry.roles.join(';'),
				entry.sharePercent,
				entry.weightedSeconds,
				entry.trackIndexes.join(';'),
				share.integerShare
			]);
		}
	}
	return rows.map((row) => row.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
