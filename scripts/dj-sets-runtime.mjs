// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary

/** @typedef {'clip' | 'bumper' | 'opening' | 'signoff' | 'premiere'} CueKind */
/** @typedef {'intro' | 'end' | 'premiere'} CueRole */
/** @typedef {{ id: string, kind: string, role?: CueRole }} PlaylistItem */
/** @typedef {{ intro: string | null, end: string | null }} Bookends */
/** @typedef {{ id: string, items: PlaylistItem[], bookends?: Bookends, premiereChoices?: Record<string, string>, explicitStationCues?: boolean }} Playlist */
/** @typedef {{ id: string, items?: PlaylistItem[], clipIds?: string[] }} LineupEntry */
/** @typedef {{ id: string, name: string, kind: string, durationSeconds: number, title?: string, artist?: string, sha256?: string, safety?: string, programmingIssue?: string | null }} CatalogItem */
/** @typedef {{ items: CatalogItem[], programmeMedia?: { premiereIds: string[], bookends: Record<string, { intro: string, end: string }> } }} MediaCatalog */
/** @typedef {{ kind: 'playlist', index: number, itemKind?: CueKind } | { kind: 'premiere', clipId: string } | { kind: 'opening' } | { kind: 'signoff' }} ReplacementTarget */
/** @typedef {{ premiereBumperId?: string, premiereBumperIds?: string[], segments?: { id: string, premiereClipId?: string }[] }} ReplacementPlan */

/** @param {MediaCatalog} catalog @param {Pick<Playlist, 'bookends'>} compilation @param {ReplacementPlan | null} [plan] */
function reservedBumperIds(catalog, compilation, plan) {
	const reserved = new Set(catalog.programmeMedia?.premiereIds);
	for (const id of plan?.premiereBumperIds ?? [plan?.premiereBumperId]) if (id) reserved.add(id);
	for (const bookends of [...Object.values(catalog.programmeMedia?.bookends ?? {}), compilation.bookends]) {
		if (bookends?.intro) reserved.add(bookends.intro);
		if (bookends?.end) reserved.add(bookends.end);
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

/** @param {Partial<PlaylistItem>} item @returns {CueKind} */
export function cueKind(item) {
	return item.role === 'intro' ? 'opening' : item.role === 'end' ? 'signoff' :
		item.role === 'premiere' ? 'premiere' : item.kind === 'bumper' ? 'bumper' : 'clip';
}

/** @param {string} id @param {CueKind} kind @returns {PlaylistItem} */
export function buildCue(id, kind) {
	const role = { opening: 'intro', signoff: 'end', premiere: 'premiere' }[/** @type {'opening'|'signoff'|'premiere'} */ (kind)];
	return { id, kind: kind === 'clip' ? 'clip' : 'bumper', ...(role ? { role: /** @type {CueRole} */ (role) } : {}) };
}

/** @param {MediaCatalog} catalog @param {Pick<Playlist, 'id' | 'bookends' | 'explicitStationCues'>} compilation */
export function stationBookends(catalog, compilation) {
	return compilation.explicitStationCues ? undefined :
		compilation.bookends ?? catalog.programmeMedia?.bookends[compilation.id];
}

/** @param {MediaCatalog} catalog @param {Playlist} compilation */
export function stationReplacementChoices(catalog, compilation) {
	const premiereIds = new Set(catalog.programmeMedia?.premiereIds);
	return catalog.items.filter(({ id, kind, sha256 }) =>
		kind === 'bumper' && /^[a-f0-9]{64}$/u.test(sha256 ?? '') && !premiereIds.has(id) &&
		(compilation.explicitStationCues || !compilation.items.some((item) => item.id === id)));
}

/** @param {MediaCatalog} catalog @param {Playlist} compilation @param {ReplacementPlan | null} plan @param {string} kind @param {LineupEntry[]} [lineup] */
export function playlistMediaChoices(catalog, compilation, plan, kind, lineup = []) {
	if (kind === 'premiere') {
		const ids = new Set(catalog.programmeMedia?.premiereIds ?? plan?.premiereBumperIds ?? []);
		return catalog.items.filter((item) => ids.has(item.id));
	}
	if (kind === 'opening' || kind === 'signoff') return stationReplacementChoices(catalog, compilation);
	if (kind === 'bumper') {
		const reserved = reservedBumperIds(catalog, compilation, plan);
		return catalog.items.filter((item) => item.kind === kind && !reserved.has(item.id));
	}
	if (kind !== 'clip') return [];
	const used = new Set(compilation.items.filter(({ kind }) => kind === 'clip').map(({ id }) => id));
	for (const comp of lineup) {
		if (comp.id === compilation.id) continue;
		const clipIds = comp.items?.filter(({ kind }) => kind === 'clip').map(({ id }) => id) ?? comp.clipIds ?? [];
		for (const id of clipIds) used.add(id);
	}
	return catalog.items.filter((item) => item.kind === 'clip' && !used.has(item.id) && !item.programmingIssue &&
		(!item.safety || ['clear', 'safe', 'ok'].includes(item.safety)));
}

/** @param {MediaCatalog} catalog @param {Playlist} compilation @param {ReplacementPlan | null} plan @param {ReplacementTarget} target @param {LineupEntry[]} [lineup] */
export function replacementSlot(catalog, compilation, plan, target, lineup = []) {
	if (target.kind === 'playlist') {
		const current = compilation.items[target.index];
		if (!current || !['clip', 'bumper'].includes(current.kind)) return null;
		const kind = target.itemKind ?? cueKind(current);
		const choices = playlistMediaChoices(catalog, compilation, plan, kind, lineup)
			.filter(({ id }) => id !== current.id || kind !== cueKind(current));
		return { currentId: current.id, kind, choices };
	}
	if (target.kind === 'premiere') {
		if (!compilation.items.some(({ id, kind }) => id === target.clipId && kind === 'clip')) return null;
		const currentId = compilation.premiereChoices?.[target.clipId] ??
			plan?.segments?.find(({ premiereClipId }) => premiereClipId === target.clipId)?.id;
		if (!currentId) return null;
		const ids = new Set(catalog.programmeMedia?.premiereIds);
		return { currentId, kind: target.kind, choices: catalog.items.filter(({ id }) => id !== currentId && ids.has(id)) };
	}
	const bookends = stationBookends(catalog, compilation);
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
 * @param {{ target: ReplacementTarget, currentId: string | null, replacementId: string | null }} change
 * @param {LineupEntry[]} [lineup]
 * @returns {T}
 */
export function replaceCompilationItem(catalog, compilation, plan, { target, currentId, replacementId }, lineup) {
	const slot = replacementSlot(catalog, compilation, plan, target, lineup);
	if (!slot || slot.currentId !== currentId) throw new Error('replacement_slot_changed');
	const row = target.kind === 'playlist' ? compilation.items[target.index] : null;
	const typeChange = row && target.kind === 'playlist' && target.itemKind && target.itemKind !== cueKind(row);
	if (currentId === replacementId && !typeChange) return compilation;
	const isBookend = target.kind === 'opening' || target.kind === 'signoff';
	const eligible = replacementId === null ? isBookend || target.kind === 'playlist' : slot.choices.some(({ id, durationSeconds }) =>
		id === replacementId && Number.isFinite(durationSeconds) && durationSeconds > 0);
	if (!eligible) throw new Error('replacement_unavailable');
	if (isBookend) {
		const role = target.kind === 'opening' ? 'intro' : 'end';
		const bookends = stationBookends(catalog, compilation) ?? { intro: null, end: null };
		return { ...compilation, bookends: { ...bookends, [role]: replacementId } };
	}
	if (target.kind === 'playlist') {
		const items = compilation.items.flatMap((item, index) => index === target.index
			? replacementId === null ? [] : [buildCue(replacementId, target.itemKind ?? cueKind(item))] : [item]);
		const clipIds = items.filter(({ kind }) => kind === 'clip').map(({ id }) => id);
		const premiereChoices = compilation.premiereChoices && Object.fromEntries(
			Object.entries(compilation.premiereChoices).filter(([id]) => clipIds.includes(id))
		);
		return { ...compilation, items, clipIds, ...(premiereChoices ? { premiereChoices } : {}) };
	}
	if (replacementId === null) throw new Error('replacement_unavailable');
	return { ...compilation, premiereChoices: { ...compilation.premiereChoices, [target.clipId]: replacementId } };
}

export const DJ_SETS_FPS = 30;
export const BROADCAST_MASTER = Object.freeze({
	id: 'aimvs-broadcast-stereo-v1',
	integratedLufs: -23,
	truePeakDbtp: -2,
	rangeLufs: 9,
	sampleRate: 48_000,
	audioBitrateKbps: 256
});
const FRAMES_PER_MINUTE = DJ_SETS_FPS * 60;

/** @param {unknown} minutes */
export function targetFramesForMinutes(minutes) {
	if (typeof minutes !== 'number' || minutes <= 0) return null;
	const frames = Math.round(minutes * FRAMES_PER_MINUTE);
	return Number.isSafeInteger(frames) && frames > 0 ? frames : null;
}

/** @param {number | null} seconds */
export function formatCueTime(seconds) {
	if (seconds === null || !Number.isFinite(seconds)) return '—';
	const milliseconds = Math.round(seconds * 1000);
	const minutes = Math.floor(milliseconds / 60_000);
	const wholeSeconds = Math.floor(milliseconds / 1000) % 60;
	const fraction = String(milliseconds % 1000).padStart(3, '0');
	return `${minutes}:${String(wholeSeconds).padStart(2, '0')}.${fraction}`;
}

/** @param {number} seconds */
export function formatRuntime(seconds) {
	const frames = targetFramesForMinutes(seconds / 60);
	return frames === null ? '—' : formatCueTime(frames / DJ_SETS_FPS).replace(/\.?0+$/u, '');
}

/**
 * The compiler's frame intervals drive both Operator surfaces. Pauses stay in
 * the programme clock, but only playable segments appear in the cue list.
 * @template {{ id: string, kind: string, role?: string, startFrame: number, frameCount: number, premiereClipId?: string }} T
 * @param {{ fps: number, segments: T[], premiereBumperIds?: string[], premiereBumperId?: string, explicitStationCues?: boolean }} plan
 */
export function programmeCues(plan) {
	const sequence = plan.segments.filter(({ kind }) => kind !== 'pause');
	const premiereIds = plan.premiereBumperIds ?? [plan.premiereBumperId];
	return sequence.map((segment, index) => {
		const following = sequence[index + 1];
		const pinned = segment.role === 'premiere' || (!plan.explicitStationCues && premiereIds.includes(segment.id));
		return {
			...segment,
			pinned,
			premiereClipId: segment.premiereClipId ?? (pinned && following?.kind === 'clip' ? following.id : null),
			startSeconds: segment.startFrame / plan.fps,
			durationSeconds: segment.frameCount / plan.fps,
			pauseAfterSeconds: following ? (following.startFrame - segment.startFrame - segment.frameCount) / plan.fps : 0
		};
	});
}
