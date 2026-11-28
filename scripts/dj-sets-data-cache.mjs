// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Prepare one immutable input generation for all compilation previews.
 * Mutable CLI inputs are indexed afresh; only explicit snapshots reuse indices.
 */
/** @typedef {import('./dj-sets-program.mts').ProgrammingInputs} ProgrammingInputs */
/** @typedef {import('./dj-sets-program.mts').ProgramMedia} ProgramMedia */

/** @template T @param {T} value @returns {T} */
function freezeTree(value) {
	if (value && typeof value === 'object' && !Object.isFrozen(value)) {
		for (const child of Object.values(value)) freezeTree(child);
		Object.freeze(value);
	}
	return value;
}

/** @param {ProgrammingInputs} sources */
function buildIndex(sources) {
	if (!Array.isArray(sources.catalog?.items)) throw new Error('catalog_items_required');
	/** @type {Map<string, ProgramMedia>} */
	const byId = new Map();
	for (const item of sources.catalog.items) {
		if (!item || typeof item.id !== 'string' || !item.id) throw new Error('catalog_item_id_required');
		if (byId.has(item.id)) throw new Error(`catalog_duplicate_id: ${item.id}`);
		byId.set(item.id, item);
	}
	const production = sources.catalog.programmeMedia;
	const premiereIds = new Set(production?.premiereIds ?? []);
	const fixedIds = new Set(production ? [
		...production.premiereIds,
		...Object.values(production.bookends).flatMap(({ intro, end }) => [intro, end])
	] : []);
	const bumpers = sources.catalog.items
		.filter((item) => item.kind === 'bumper' && (!fixedIds.has(item.id) || premiereIds.has(item.id)))
		.sort((left, right) => (right.mtimeMs ?? 0) - (left.mtimeMs ?? 0) || left.id.localeCompare(right.id));
	const legacyByIndex = new Map(sources.manifest?.comps?.map((show) => [show.index, show]) ?? []);
	const excluded = new Map(sources.manifest?.flagged?.map((asset) => [asset.path, asset.issues]) ?? []);
	const knownPremieres = new Set(sources.manifest?.comps?.flatMap((show) =>
		show.clips?.filter((clip) => clip.premiere).map((clip) => clip.name) ?? []) ?? []);
	return { byId, fixedIds, bumpers, legacyByIndex, excluded, knownPremieres };
}

// The editor loads its TypeScript compiler through tsImport. A process-wide
// symbol keeps snapshots recognizable when that loader instantiates this
// module separately from the server's native ESM import.
const PROGRAMMING_INDEX = Symbol.for('aimvs.programming-input-index/v1');

/** @param {ProgrammingInputs} sources @returns {ProgrammingInputs} */
export function prepareProgrammingInputs(sources) {
	const snapshot = structuredClone(sources);
	const index = buildIndex(snapshot);
	Object.defineProperty(snapshot, PROGRAMMING_INDEX, { value: index });
	freezeTree(snapshot);
	return snapshot;
}

/** @param {ProgrammingInputs} sources */
export function getProgrammingIndex(sources) {
	/** @type {ReturnType<typeof buildIndex> | undefined} */
	const prepared = Object.getOwnPropertyDescriptor(sources, PROGRAMMING_INDEX)?.value;
	return prepared ?? buildIndex(sources);
}

/**
 * @param {ProgrammingInputs} sources
 * @param {string} id
 * @param {ReturnType<typeof getProgrammingIndex>} [index]
 */
export function clipProgrammingIssue(sources, id, index = getProgrammingIndex(sources)) {
	return index.excluded.get(id)?.[0] ?? sources.metadata?.items?.[id]?.issues?.[0];
}

/**
 * Retain blocked assets in the catalog for inspection.
 * @param {ProgrammingInputs} sources
 */
export function replacementCatalog(sources) {
	const index = getProgrammingIndex(sources);
	const items = sources.catalog.items.map((item) => ({
		...item,
		programmingIssue: item.kind === 'clip' ? clipProgrammingIssue(sources, item.id, index) ?? null : null
	}));
	return { ...sources.catalog, items };
}
