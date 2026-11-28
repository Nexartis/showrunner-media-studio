// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { stationBookends } from './dj-sets-runtime.mjs';

/** @typedef {import('./dj-sets-program.mts').ProgrammingInputs['catalog']} Catalog */
/** @typedef {import('./dj-sets-program.mts').Program} Program */
/** @typedef {import('./dj-sets-program.mts').ProgramPlan} Plan */

/** @param {string} file @returns {Promise<unknown>} */
async function readEvidence(file) {
	try {
		return JSON.parse(await readFile(file, 'utf8'));
	} catch (error) {
		if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return null;
		return { invalid: true };
	}
}

/**
 * Read aligned provenance for station assets used by the saved lineup, including
 * the explicit choices in underfilled drafts. A related JSON file with no source
 * cut record is not proof of standalone footage.
 * @param {Catalog} catalog
 * @param {readonly Program[]} drafts
 * @param {readonly (Plan | null)[]} plans
 * @param {(file: string) => Promise<unknown>} [read]
 * @returns {Promise<Record<string, unknown>>}
 */
export async function loadStationEvidence(catalog, drafts, plans, read = readEvidence) {
	const ids = new Set(catalog.programmeMedia?.premiereIds ?? []);
	for (const draft of drafts) {
		const assigned = stationBookends(catalog, draft);
		if (assigned?.intro) ids.add(assigned.intro);
		if (assigned?.end) ids.add(assigned.end);
		for (const item of draft.items ?? []) if (item.kind === 'bumper') ids.add(item.id);
	}
	for (const plan of plans) {
		for (const cue of plan?.segments ?? []) if (cue.kind === 'bumper') ids.add(cue.id);
	}
	const selected = catalog.items.filter(({ id, kind }) => kind === 'bumper' && ids.has(id));
	const evidence = await Promise.all(selected.map(async (item) => {
		const ext = extname(item.path);
		if (!ext) return null;
		const sidecar = item.path.slice(0, -ext.length) + '.json';
		let record;
		try {
			record = await read(sidecar);
		} catch {
			record = { invalid: true };
		}
		if (record === null || record === undefined) return null;
		return [item.id, record];
	}));
	return Object.fromEntries(evidence.filter((entry) => entry !== null));
}
