// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/** @typedef {{ id: string, kind: string }} PlaylistItem */
/** @typedef {{ bookends?: {intro: string, end: string} }} Playlist */
/** @typedef {{ id: string, name: string, kind: string, durationSeconds: number }} CatalogItem */
/** @typedef {{ items: CatalogItem[], programmeMedia?: { premiereIds: string[], bookends: Record<string, {intro: string,end: string}> } }} BumperCatalog */

/** @param {BumperCatalog} catalog @param {Playlist} compilation */
export function playlistBumperChoices(catalog, compilation) {
	const reserved = new Set(catalog.programmeMedia?.premiereIds);
	for (const bookends of [...Object.values(catalog.programmeMedia?.bookends ?? {}), compilation.bookends]) {
		if (bookends) {
			reserved.add(bookends.intro);
			reserved.add(bookends.end);
		}
	}
	return catalog.items
		.filter((item) => item.kind === 'bumper' && !reserved.has(item.id) &&
			Number.isFinite(item.durationSeconds) && item.durationSeconds > 0)
		.map(({ id, name, durationSeconds }) => ({ id, name, durationSeconds }))
		.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Replace a single slot. The operator may reuse the same bumper elsewhere in the order.
 * @param {PlaylistItem[]} items
 * @param {ReturnType<typeof playlistBumperChoices>} choices
 * @param {{ index: number, currentBumperId: string, replacementId: string }} change
 */
export function replacePlaylistBumper(items, choices, { index, currentBumperId, replacementId }) {
	if (items[index]?.kind !== 'bumper' || items[index].id !== currentBumperId) {
		throw new Error('bumper_slot_changed');
	}
	if (currentBumperId === replacementId) return items;
	if (!choices.some(({ id }) => id === replacementId)) throw new Error('bumper_replacement_unavailable');
	return items.map((item, position) => position === index ? { id: replacementId, kind: 'bumper' } : item);
}

export const DJ_SETS_FPS = 30;
const FRAMES_PER_MINUTE = DJ_SETS_FPS * 60;

/** @param {unknown} minutes */
export function targetFramesForMinutes(minutes) {
	if (typeof minutes !== 'number' || minutes <= 0) return null;
	const frames = Math.round(minutes * FRAMES_PER_MINUTE);
	return Number.isSafeInteger(frames) && frames > 0 ? frames : null;
}

/** @param {number} seconds */
export function formatRuntime(seconds) {
	const frames = targetFramesForMinutes(seconds / 60);
	if (frames === null) return '—';
	const minutes = Math.floor(frames / FRAMES_PER_MINUTE);
	const wholeSeconds = Math.floor(frames / DJ_SETS_FPS) % 60;
	const fraction = (frames % DJ_SETS_FPS / DJ_SETS_FPS).toFixed(3).slice(1).replace(/\.?0+$/u, '');
	return `${minutes}:${String(wholeSeconds).padStart(2, '0')}${fraction}`;
}
