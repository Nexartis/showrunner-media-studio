// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

interface AiringEvidence {
	airingCount: number;
	neverAired: boolean;
}

interface DraftHistory extends AiringEvidence {
	daysSinceLastAired: number | null;
}

// Inventory without verified history carries zero airings and neverAired=false.
function airingState({ airingCount, neverAired }: AiringEvidence) {
	if (neverAired === true && airingCount === 0) return 'fresh';
	if (neverAired === false && Number.isSafeInteger(airingCount) && airingCount > 0) return 'aired';
	return 'unknown';
}

export function formatCustodyHistory(item: AiringEvidence): string {
	switch (airingState(item)) {
		case 'fresh':
			return 'Never aired';
		case 'aired':
			return `Aired ${item.airingCount}×`;
		default:
			return 'History unknown';
	}
}

/** Include rested tracks in curation notes only when their age is known. */
export function formatDraftFreshness(
	slots: readonly DraftHistory[],
	restedMinDays?: number
): string {
	let fresh = 0;
	let rested = 0;
	let unknown = 0;
	for (const slot of slots) {
		const state = airingState(slot);
		const age = slot.daysSinceLastAired;
		if (state === 'fresh' && age === null) {
			fresh++;
		} else if (state === 'aired' && age !== null && Number.isFinite(age) && age >= 0) {
			if (restedMinDays !== undefined && age >= restedMinDays) rested++;
		} else {
			unknown++;
		}
	}

	if (unknown === slots.length) return 'History unknown';
	if (!unknown) {
		return restedMinDays === undefined
			? `${fresh} fresh`
			: `${fresh} never-aired, ${rested} rested (${restedMinDays}d+)`;
	}

	const labels = [];
	if (fresh)
		labels.push(`${fresh} confirmed ${restedMinDays === undefined ? 'fresh' : 'never-aired'}`);
	if (rested) labels.push(`${rested} confirmed rested (${restedMinDays}d+)`);
	labels.push(`History unknown for ${unknown} of ${slots.length} tracks`);
	return labels.join(' · ');
}
