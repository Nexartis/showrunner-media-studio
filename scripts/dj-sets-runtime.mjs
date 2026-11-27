// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/** @typedef {{ id: string, kind: string }} PlaylistItem */
/** @typedef {{ intro: string, end: string }} Bookends */
/** @typedef {{ id: string, items: PlaylistItem[], bookends?: Bookends, premiereChoices?: Record<string, string> }} Playlist */
/** @typedef {{ id: string, items?: PlaylistItem[], clipIds?: string[] }} LineupEntry */
/** @typedef {{ id: string, name: string, kind: string, durationSeconds: number, title?: string, artist?: string, sha256?: string, safety?: string }} CatalogItem */
/** @typedef {{ items: CatalogItem[], programmeMedia?: { premiereIds: string[], bookends: Record<string, Bookends> } }} MediaCatalog */
/** @typedef {{ kind: 'playlist', index: number } | { kind: 'premiere', clipId: string } | { kind: 'opening' } | { kind: 'signoff' }} ReplacementTarget */
/** @typedef {{ premiereBumperId?: string, premiereBumperIds?: string[], segments?: { id: string, premiereClipId?: string }[] }} ReplacementPlan */

/** @param {MediaCatalog} catalog @param {Pick<Playlist, 'bookends'>} compilation @param {ReplacementPlan | null} [plan] */
function reservedBumperIds(catalog, compilation, plan) {
	const reserved = new Set(catalog.programmeMedia?.premiereIds);
	for (const id of plan?.premiereBumperIds ?? [plan?.premiereBumperId]) if (id) reserved.add(id);
	for (const bookends of [...Object.values(catalog.programmeMedia?.bookends ?? {}), compilation.bookends]) {
		if (bookends) {
			reserved.add(bookends.intro);
			reserved.add(bookends.end);
		}
	}
	return reserved;
}

/** @param {MediaCatalog} catalog @param {Pick<Playlist, 'bookends'>} compilation @param {ReplacementPlan | null} [plan] */
export function playlistBumperChoices(catalog, compilation, plan) {
	const reserved = reservedBumperIds(catalog, compilation, plan);
	return searchReplacementChoices(catalog.items.filter((item) => item.kind === 'bumper' && !reserved.has(item.id)))
		.map(({ id, name, durationSeconds }) => ({ id, name, durationSeconds }));
}

/** @param {CatalogItem[]} items @param {string} [query] */
export function searchReplacementChoices(items, query = '') {
	const normalize = (/** @type {string} */ text) => text.normalize('NFKD').toLowerCase()
		.replace(/\p{M}/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
	const terms = normalize(query).split(' ').filter(Boolean);
	return items.filter((item) => {
		if (!Number.isFinite(item.durationSeconds) || item.durationSeconds <= 0) return false;
		if (!terms.length) return true;
		const text = normalize([item.name, item.title, item.artist, item.id].filter(Boolean).join(' '));
		return terms.every((term) => text.includes(term));
	}).map(({ id, name, durationSeconds, title, artist }) => ({
		id, name, durationSeconds, ...(title ? { title } : {}), ...(artist ? { artist } : {})
	})).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/** @param {MediaCatalog} catalog @param {Playlist} compilation */
export function stationReplacementChoices(catalog, compilation) {
	const inPlaylist = new Set(compilation.items.map(({ id }) => id));
	const premiereIds = new Set(catalog.programmeMedia?.premiereIds);
	return catalog.items.filter(({ id, kind, sha256 }) =>
		kind === 'bumper' && /^[a-f0-9]{64}$/u.test(sha256 ?? '') && !premiereIds.has(id) && !inPlaylist.has(id));
}

/** @param {MediaCatalog} catalog @param {Playlist} compilation @param {ReplacementPlan | null} plan @param {ReplacementTarget} target @param {LineupEntry[]} [lineup] */
export function replacementSlot(catalog, compilation, plan, target, lineup = []) {
	if (target.kind === 'playlist') {
		const current = compilation.items[target.index];
		if (!current || !['clip', 'bumper'].includes(current.kind)) return null;
		const reserved = reservedBumperIds(catalog, compilation, plan);
		const elsewhere = new Set(compilation.items.filter(({ kind }) => kind === 'clip').map(({ id }) => id));
		if (current.kind === 'clip') {
			for (const comp of lineup) {
				if (comp.id === compilation.id) continue;
				const clipIds = comp.items?.filter(({ kind }) => kind === 'clip').map(({ id }) => id) ?? comp.clipIds ?? [];
				for (const id of clipIds) elsewhere.add(id);
			}
		}
		const choices = catalog.items.filter(({ id, kind, safety }) => id !== current.id && kind === current.kind &&
			(kind === 'bumper' ? !reserved.has(id) : !elsewhere.has(id) && (!safety || ['clear', 'safe', 'ok'].includes(safety))));
		return { currentId: current.id, kind: current.kind, choices };
	}
	if (target.kind === 'premiere') {
		if (!compilation.items.some(({ id, kind }) => id === target.clipId && kind === 'clip')) return null;
		const currentId = compilation.premiereChoices?.[target.clipId] ??
			plan?.segments?.find(({ premiereClipId }) => premiereClipId === target.clipId)?.id;
		if (!currentId) return null;
		const ids = new Set(catalog.programmeMedia?.premiereIds);
		return { currentId, kind: target.kind, choices: catalog.items.filter(({ id }) => id !== currentId && ids.has(id)) };
	}
	const bookends = compilation.bookends ?? catalog.programmeMedia?.bookends[compilation.id];
	if (!bookends) return null;
	const role = target.kind === 'opening' ? 'intro' : 'end';
	const other = role === 'intro' ? 'end' : 'intro';
	return {
		currentId: bookends[role], kind: target.kind,
		choices: stationReplacementChoices(catalog, compilation).filter(({ id }) => id !== bookends[role] && id !== bookends[other])
	};
}

/**
 * Apply only the selected cue. A bumper already in the order remains available.
 * @template {Playlist} T
 * @param {MediaCatalog} catalog @param {T} compilation @param {ReplacementPlan | null} plan
 * @param {{ target: ReplacementTarget, currentId: string, replacementId: string }} change
 * @param {LineupEntry[]} [lineup]
 * @returns {T}
 */
export function replaceCompilationItem(catalog, compilation, plan, { target, currentId, replacementId }, lineup) {
	const slot = replacementSlot(catalog, compilation, plan, target, lineup);
	if (!slot || slot.currentId !== currentId) throw new Error('replacement_slot_changed');
	if (currentId === replacementId) return compilation;
	if (!slot.choices.some(({ id, durationSeconds }) => id === replacementId && Number.isFinite(durationSeconds) && durationSeconds > 0)) {
		throw new Error('replacement_unavailable');
	}
	if (target.kind === 'playlist') {
		const items = compilation.items.map((item, index) => index === target.index ? { ...item, id: replacementId } : item);
		const clipIds = items.filter(({ kind }) => kind === 'clip').map(({ id }) => id);
		const premiereChoices = compilation.premiereChoices && Object.fromEntries(
			Object.entries(compilation.premiereChoices).filter(([id]) => clipIds.includes(id))
		);
		return { ...compilation, items, clipIds, ...(premiereChoices ? { premiereChoices } : {}) };
	}
	if (target.kind === 'premiere') {
		return { ...compilation, premiereChoices: { ...compilation.premiereChoices, [target.clipId]: replacementId } };
	}
	const bookends = compilation.bookends ?? catalog.programmeMedia?.bookends[compilation.id];
	const role = target.kind === 'opening' ? 'intro' : 'end';
	return { ...compilation, bookends: { ...bookends, [role]: replacementId } };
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
