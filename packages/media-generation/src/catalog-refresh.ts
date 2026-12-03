// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Absorbed from ClipSmith P7: pure catalog-refresh diff, merge, and summary helpers.

export interface CatalogRow {
	id: string;
	label: string;
	provider: string;
	status: 'live' | 'planned';
	docsUrl?: string;
	notes?: string;
}

export interface CatalogDiff {
	added: CatalogRow[];
	removed: CatalogRow[];
	changed: Array<{ id: string; before: CatalogRow; after: CatalogRow; fields: string[] }>;
}

export const COMPARED_FIELDS = ['label', 'provider', 'status', 'docsUrl', 'notes'] as const;
export type ComparedField = (typeof COMPARED_FIELDS)[number];

export function diffCatalog(current: CatalogRow[], incoming: CatalogRow[]): CatalogDiff {
	const currentById = new Map(current.map((row) => [row.id, row]));
	const incomingById = new Map(incoming.map((row) => [row.id, row]));

	const added = incoming.filter((row) => !currentById.has(row.id));
	const removed = current.filter((row) => !incomingById.has(row.id));

	const changed: CatalogDiff['changed'] = [];
	for (const after of incoming) {
		const before = currentById.get(after.id);
		if (!before) continue;
		const fields = COMPARED_FIELDS.filter((field) => !Object.is(before[field], after[field]));
		if (fields.length > 0) changed.push({ id: after.id, before, after, fields });
	}
	return { added, removed, changed };
}

export function mergeCatalog(
	current: CatalogRow[],
	incoming: CatalogRow[],
	options: { dropMissing?: boolean } = {}
): CatalogRow[] {
	const incomingIds = new Set(incoming.map((row) => row.id));
	const merged = incoming.slice();
	if (!options.dropMissing) {
		for (const row of current) {
			if (!incomingIds.has(row.id)) merged.push(row);
		}
	}
	return merged;
}

export function summarizeCatalogDiff(diff: CatalogDiff): string {
	if (diff.added.length === 0 && diff.removed.length === 0 && diff.changed.length === 0) {
		return 'catalog refresh: no changes';
	}
	const fmt = (ids: string[]) => (ids.length > 0 ? ` (${ids.join(', ')})` : '');
	return `catalog refresh: ${[
		`${diff.added.length} added${fmt(diff.added.map((r) => r.id))}`,
		`${diff.removed.length} removed${fmt(diff.removed.map((r) => r.id))}`,
		`${diff.changed.length} changed${fmt(diff.changed.map((c) => `${c.id}: ${c.fields.join(',')}`))}`
	].join('; ')}`;
}
