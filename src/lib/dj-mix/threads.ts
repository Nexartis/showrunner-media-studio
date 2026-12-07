// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Thread-woven ordering for compilations.
 *
 * A "thread" is the artist/label/genre identity a video belongs to. Ordering
 * by round-robin across threads keeps each thread recurring through the show
 * (it carries through) instead of clustering every video by one artist — the
 * operator's "interesting and carry threads" rule.
 *
 * Pure and deterministic; the caller supplies metadata (catalog) or we derive
 * a thread key from the file name.
 */

export interface ThreadItem {
	readonly id: string;
	readonly name?: string;
	readonly artist?: string;
	readonly label?: string;
	readonly genre?: string;
	readonly tags?: readonly string[];
	readonly energy?: number;
}

export interface ThreadOrderOptions {
	/** Primary thread key. Defaults to artist, then label, then genre. */
	threadOf?: (item: ThreadItem) => string;
}

/** `BchCityAngel_Fire_To_Valhalla.mp4` → `BchCityAngel`. */
export function deriveThreadKey(item: ThreadItem): string {
	if (item.artist && item.artist.trim() && item.artist.trim().toLowerCase() !== 'unknown') {
		return item.artist.trim();
	}
	if (item.label && item.label.trim()) return item.label.trim();
	if (item.genre && item.genre.trim()) return item.genre.trim();
	const base = (item.name ?? item.id).replace(/\.[^.]+$/u, '');
	const prefix = base.split(/[_\-\s]/u)[0];
	return prefix && prefix.length > 1 ? prefix : 'Unknown';
}

/**
 * Round-robin across thread groups: one video per thread per pass, so every
 * thread recurs through the compilation. Groups are ordered by size (largest
 * thread first) then key; within a group the original order is preserved.
 */
export function orderByThreads<T extends ThreadItem>(
	items: readonly T[],
	options: ThreadOrderOptions = {}
): T[] {
	const threadOf = options.threadOf ?? deriveThreadKey;
	const groups = new Map<string, T[]>();
	for (const item of items) {
		const key = threadOf(item);
		const group = groups.get(key);
		if (group) group.push(item);
		else groups.set(key, [item]);
	}
	// Largest thread first; ties by key for determinism.
	const queue = [...groups.entries()]
		.sort((left, right) => right[1].length - left[1].length || left[0].localeCompare(right[0]))
		.map(([key, group]) => ({ key, group: [...group] }));

	const result: T[] = [];
	let lastKey: string | null = null;
	while (result.length < items.length) {
		// Prefer the largest thread that is NOT the one we just played, so the
		// same artist never repeats back-to-back unless it is the only one left.
		let chosen = queue.find((entry) => entry.group.length > 0 && entry.key !== lastKey);
		if (!chosen) chosen = queue.find((entry) => entry.group.length > 0);
		if (!chosen) break;
		const item = chosen.group.shift() as T;
		result.push(item);
		lastKey = chosen.key;
	}
	return result;
}
