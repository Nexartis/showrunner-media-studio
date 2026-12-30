// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

interface AiringEvidence {
	airingCount: number;
	neverAired: boolean;
	lastAiredAt?: string | null;
}

interface DraftHistory extends AiringEvidence {
	daysSinceLastAired: number | null;
}

// Inventory without verified history carries zero airings and neverAired=false.
function airingState({ airingCount, neverAired, lastAiredAt }: Partial<AiringEvidence>) {
	if (neverAired === true && airingCount === 0 && lastAiredAt == null) return 'fresh';
	if (
		neverAired === false &&
		typeof airingCount === 'number' &&
		Number.isSafeInteger(airingCount) &&
		airingCount > 0
	) {
		// Older summaries may omit the timestamp. Reject invalid or future evidence when supplied.
		if (lastAiredAt != null) {
			if (typeof lastAiredAt !== 'string') return 'unknown';
			const last = Date.parse(lastAiredAt);
			if (!Number.isFinite(last) || last > Date.now()) return 'unknown';
		}
		return 'aired';
	}
	return 'unknown';
}

export function rotationState(item: Partial<DraftHistory> | undefined, restedMinDays?: number) {
	if (!item) return 'unknown';
	const state = airingState(item);
	const age = item.daysSinceLastAired;
	if (state === 'fresh' && age === null) return 'fresh';
	if (state === 'aired' && typeof age === 'number' && Number.isFinite(age) && age >= 0) {
		return restedMinDays !== undefined && age >= restedMinDays ? 'rested' : 'recent';
	}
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
		const state = rotationState(slot, restedMinDays);
		if (state === 'fresh') fresh++;
		else if (state === 'rested') rested++;
		else if (state === 'unknown') unknown++;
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
