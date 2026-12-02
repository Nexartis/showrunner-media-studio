// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { auditProgramming, compileProgram, isProgrammingBlocker, type Program, type ProgramPlan, type ProgrammingInputs } from './dj-sets-program.mts';
import { prepareProgrammingInputs } from './dj-sets-data-cache.mjs';
import { loadStationEvidence } from './dj-sets-station-evidence.mjs';

async function readJson<T>(path: string): Promise<T> {
	return JSON.parse(await readFile(path, 'utf8')) as T;
}

async function optional<T>(path: string): Promise<T | null> {
	try {
		return await readJson<T>(path);
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

/** Direct CLI entry points enforce the same policy as the editor before opening FFmpeg. */
export async function readSavedProduction(out: string) {
	const [catalog, state, manifest, metadata] = await Promise.all([
		readJson<ProgrammingInputs['catalog']>(join(out, 'catalog-v2.json')),
		readJson<{ revision: number; comps: Program[] }>(join(out, 'state-v2.json')),
		optional<NonNullable<ProgrammingInputs['manifest']>>(join(out, 'manifest-v2.json')),
		optional<NonNullable<ProgrammingInputs['metadata']>>(join(dirname(out), 'showrunner-metadata.json'))
	]);
	const inputs = prepareProgrammingInputs({ catalog, manifest, metadata });
	const refusals = new Map<string, unknown>();
	const plans = new Map<string, ProgramPlan>();
	for (const comp of state.comps) {
		try {
			plans.set(comp.id, compileProgram(comp, inputs));
		} catch (error) {
			refusals.set(comp.id, error);
		}
	}
	const entries = state.comps.map((draft) => {
		const plan = plans.get(draft.id);
		return plan ? { compId: draft.id, plan } : { compId: draft.id, plan: null, draft };
	});
	const provenance = await loadStationEvidence(catalog, state.comps, entries.map(({ plan }) => plan));
	const audit = auditProgramming(entries, { ...inputs, provenance });

	return {
		catalog, state,
		requirePlan(compId: string, { review = false, expectedDigest, expectedRevision }: {
			review?: boolean; expectedDigest?: string; expectedRevision?: string;
		} = {}) {
			if (expectedRevision !== undefined && (!/^\d+$/u.test(expectedRevision) ||
				(!expectedDigest && Number(expectedRevision) !== state.revision))) {
				throw new Error('state_revision_mismatch');
			}
			const comp = state.comps.find(({ id }) => id === compId);
			if (!comp) throw new Error(`comp_not_in_state: ${compId}`);
			const plan = plans.get(compId);
			if (!plan) {
				const cause = refusals.get(compId);
				throw new Error(`render_plan_refused: ${cause instanceof Error ? cause.message : compId}`, { cause });
			}
			if (expectedDigest && expectedDigest !== plan.digest) {
				throw new Error('render_plan_changed: the selected compilation changed after it was queued.');
			}
			const issues = audit.issues.filter((issue) => issue.compIds.includes(compId) && isProgrammingBlocker(issue));
			if (!review && issues.length) {
				throw new Error(`programming_audit_failed: ${compId}: ${issues.map(({ code, message }) => message || code).join('; ')}`);
			}
			return { comp, plan };
		}
	};
}
