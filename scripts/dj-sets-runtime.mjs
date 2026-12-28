// SPDX-License-Identifier: MIT

/** @typedef {'clip' | 'bumper' | 'opening' | 'signoff' | 'premiere'} CueKind */
/** @typedef {'intro' | 'end' | 'premiere'} CueRole */
/** @typedef {{ id: string, kind: string, role?: CueRole }} PlaylistItem */
/** @typedef {{ intro: string | null, end: string | null }} Bookends */
/** @typedef {{ id: string, items: PlaylistItem[], bookends?: Bookends, premiereChoices?: Record<string, string>, explicitStationCues?: boolean }} Playlist */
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

/** @param {MediaCatalog} catalog @param {Playlist} compilation @param {ReplacementPlan | null} plan @param {string} kind */
export function playlistMediaChoices(catalog, compilation, plan, kind) {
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
	return catalog.items.filter((item) => item.kind === 'clip');
}

/** @param {MediaCatalog} catalog @param {Playlist} compilation @param {ReplacementPlan | null} plan @param {ReplacementTarget} target */
export function replacementSlot(catalog, compilation, plan, target) {
	if (target.kind === 'playlist') {
		const current = compilation.items[target.index];
		if (!current || !['clip', 'bumper'].includes(current.kind)) return null;
		const kind = target.itemKind ?? cueKind(current);
		const choices = playlistMediaChoices(catalog, compilation, plan, kind)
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
 * @returns {T}
 */
export function replaceCompilationItem(catalog, compilation, plan, { target, currentId, replacementId }) {
	const slot = replacementSlot(catalog, compilation, plan, target);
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
// Older dissolve reports could contain the requested totals despite probe drift.
export const EXACT_OVERLAP_CLOCK = 'ffprobe-exact-overlap-v1';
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
 * @typedef {{ kind: string, startFrame: number, frameCount: number, transitionOut?: { visualEffect?: string, xfadeFrames?: number } }} ClockSegment
 * @typedef {{ fps: number, segments: readonly ClockSegment[], totalFrames?: number, targetFrames?: number }} ClockPlan
 */

/**
 * Map the sequential, digest-bound edit to the assembled picture. Keep both
 * contributors at full length. The incoming one starts inside the outgoing
 * one. Each renderer input includes its following hold/pause, while delivery
 * keeps that pause as a separate interval on the same clock.
 * @param {ClockPlan} plan
 */
export function compositeClock(plan) {
	const { segments, fps } = plan;
	if (!Array.isArray(segments) || !Number.isSafeInteger(fps) || fps < 1)
		throw new Error('invalid_programme_clock');
	/** @type {number[]} */
	const startFrames = [];
	/** @type {Array<{ index: number, startFrame: number, pauseFrames: number, overlapFrames: number }>} */
	const media = [];
	let authored = 0;
	let totalFrames = 0;
	let incoming = 0;
	for (const [index, segment] of segments.entries()) {
		const { kind, startFrame, frameCount, transitionOut } = segment;
		if (startFrame !== authored || !Number.isSafeInteger(frameCount) || frameCount < 1)
			throw new Error('invalid_programme_interval');
		authored += frameCount;
		if (kind === 'pause') {
			if (!index || segments[index - 1].kind === 'pause' || incoming || transitionOut)
				throw new Error('invalid_programme_pause');
			startFrames.push(totalFrames);
			totalFrames += frameCount;
			continue;
		}
		const next = segments[index + 1];
		const pauseFrames = next?.kind === 'pause' ? next.frameCount : 0;
		// Neither a long running composite nor a trailing pause can extend
		// either contributor. A one-frame neighbour cannot sustain an overlap.
		const overlapFrames = incoming
			? Math.min(incoming, Math.floor(segments[index - 1].frameCount / 2), Math.floor(frameCount / 2))
			: 0;
		totalFrames -= overlapFrames;
		startFrames.push(totalFrames);
		media.push({ index, startFrame: totalFrames, pauseFrames, overlapFrames });
		totalFrames += frameCount;
		const effect = transitionOut?.visualEffect;
		incoming = transitionOut?.xfadeFrames ?? 0;
		if (
			!Number.isSafeInteger(incoming) ||
			incoming < 0 ||
			Boolean(effect && effect !== 'none') !== (incoming > 0) ||
			(incoming > 0 && !next)
		)
			throw new Error('invalid_programme_overlap');
	}
	if (
		!Number.isSafeInteger(authored) ||
		(plan.totalFrames !== undefined && plan.totalFrames !== authored) ||
		(plan.targetFrames !== undefined && plan.targetFrames !== authored)
	)
		throw new Error('invalid_programme_length');
	return { media, startFrames, totalFrames, hasVisualXfade: totalFrames !== authored };
}

/**
 * A sidecar from a different clock cannot prove a render, even if the saved
 * edit digest still matches. Older hard-cut drafts can lack overlap metadata.
 * @param {ClockPlan} plan
 * @param {any} evidence
 */
export function matchesRenderClock(plan, evidence) {
	try {
		const { totalFrames, hasVisualXfade } = compositeClock(plan);
		const samples = (totalFrames * BROADCAST_MASTER.sampleRate) / plan.fps;
		return (
			totalFrames > 0 &&
			evidence?.fps === plan.fps &&
			evidence.targetFrames === totalFrames &&
			evidence.totalFrames === totalFrames &&
			(evidence.targetSeconds === undefined || evidence.targetSeconds === totalFrames / plan.fps) &&
			(evidence.hasVisualXfade ?? false) === hasVisualXfade &&
			(!hasVisualXfade ||
				(evidence.clockMeasurement === EXACT_OVERLAP_CLOCK &&
					evidence.pcm?.sampleRate === BROADCAST_MASTER.sampleRate &&
					evidence.pcm.samples === samples &&
					evidence.artifact?.audioSamples === samples))
		);
	} catch {
		return false;
	}
}

/** @param {ClockPlan} plan @param {any} entry */
export function matchesMasterClock(plan, entry) {
	const { totalFrames, hasVisualXfade } = compositeClock(plan);
	return (
		totalFrames > 0 &&
		entry?.fps === plan.fps &&
		entry.frames === totalFrames &&
		(!hasVisualXfade ||
			(entry.clockMeasurement === EXACT_OVERLAP_CLOCK &&
				entry.audioRate === BROADCAST_MASTER.sampleRate &&
				entry.samples === (totalFrames * BROADCAST_MASTER.sampleRate) / plan.fps))
	);
}

/**
 * Only verified timing can authorize reuse. For an older dissolve draft bound
 * to the same edit and file, recover editor gains using the current edit's
 * authored positions. Keep them separate from the render and master binding.
 * @param {any} plan
 * @param {any} evidence
 * @param {{ size: number, mtimeMs: number }} info
 * @param {(ClockPlan & { digest: string }) | null} [current]
 */
export function readRenderEvidence(plan, evidence, info, current) {
	const bound =
		plan?.digest &&
		evidence?.planDigest === plan.digest &&
		evidence?.artifact?.bytes === info.size &&
		evidence.artifact.mtimeMs === info.mtimeMs;
	const verified =
		bound &&
		matchesRenderClock(plan, evidence) &&
		(!current || current.digest !== plan.digest || matchesRenderClock(current, evidence));
	let editorMix = null;
	if (
		bound && !verified && current && current.digest === plan.digest &&
		evidence.clockMeasurement === undefined && evidence.fps === current.fps &&
		current.segments.some((segment) => (segment.transitionOut?.xfadeFrames ?? 0) > 0) &&
		evidence.audioMix && typeof evidence.audioMix === 'object' && !Array.isArray(evidence.audioMix)
	) {
		/** @type {Record<string, number>} */
		const gainByStartFrame = {};
		for (const segment of current.segments) {
			if (segment.kind !== 'clip' && segment.kind !== 'bumper') continue;
			const key = String(segment.startFrame);
			if (!Object.hasOwn(evidence.audioMix, key)) continue;
			const gain = evidence.audioMix[key];
			if (Number.isFinite(gain) && gain >= -24 && gain <= 8) gainByStartFrame[key] = gain;
		}
		editorMix = { planDigest: current.digest, gainByStartFrame };
	}
	return {
		plan: verified ? plan : null,
		audioMix: verified ? (evidence.audioMix ?? {}) : {},
		artifact: verified ? { bytes: info.size, mtimeMs: info.mtimeMs } : null,
		editorMix
	};
}

/**
 * The composite intervals drive both Operator surfaces. Pauses stay in
 * the programme clock, but only playable segments appear in the cue list.
 * @template {{ id: string, kind: string, role?: string, startFrame: number, frameCount: number, premiereClipId?: string }} T
 * @param {{ fps: number, segments: T[], premiereBumperIds?: string[], premiereBumperId?: string, explicitStationCues?: boolean }} plan
 */
export function programmeCues(plan) {
	const { media } = compositeClock(plan);
	const premiereIds = plan.premiereBumperIds ?? [plan.premiereBumperId];
	return media.map(({ index, startFrame, pauseFrames }, ordinal) => {
		const segment = plan.segments[index];
		const next = media[ordinal + 1];
		const following = next && plan.segments[next.index];
		const pinned = segment.role === 'premiere' || (!plan.explicitStationCues && premiereIds.includes(segment.id));
		return {
			...segment,
			startFrame,
			pinned,
			premiereClipId: segment.premiereClipId ?? (pinned && following?.kind === 'clip' ? following.id : null),
			startSeconds: startFrame / plan.fps,
			durationSeconds: segment.frameCount / plan.fps,
			pauseAfterSeconds: pauseFrames / plan.fps
		};
	});
}
