// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Programming Intelligence & Compilation Analytics Service (Pure Isomorphic Core)
//
// Core Product Principle: Creative Sovereignty.
// Analytics is a live service that helps curators build stronger compilations and
// understand flow, freshness, diversity, loudness, and attribution as they assemble
// a show — it NEVER blocks, stops, or prevents a curator from creating, saving,
// rendering, or publishing the playlists they choose.

import type {
	BroadcastTransitionTemplateId,
	CueTransitionSpec,
	EnergyBand,
	TransitionSuggestion
} from './transition-templates';
import { suggestCompilationTransitions } from './transition-templates';

export type AdvisorySeverity = 'insight' | 'advisory';

export type AnalyticsCategory =
	| 'runtime'
	| 'pacing'
	| 'variety'
	| 'freshness'
	| 'loudness'
	| 'metadata'
	| 'provenance'
	| 'safety';

export interface AdvisoryDisposition {
	decision: 'kept';
	reason?: string;
	decidedAt: string;
	decidedBy?: string;
}

export interface ProgrammingInsight {
	/** Deterministic ID so curator "Keep my choice" decisions survive reloads & edits. */
	id: string;
	compId?: string;
	compIds: string[];
	cueIndex?: number;
	itemId?: string;
	category: AnalyticsCategory;
	code: string;
	severity: AdvisorySeverity;
	title: string;
	message: string;
	suggestion?: string;
	/** True when the curator explicitly kept/approved this creative choice. */
	kept: boolean;
	disposition?: AdvisoryDisposition;
	metric?: Record<string, number | string | boolean | null>;
}

export interface CueTelemetryPoint {
	cueIndex: number;
	itemId: string;
	kind: 'clip' | 'bumper';
	role?: string;
	title: string;
	artist: string;
	durationSeconds: number;
	startSeconds: number;
	bpm: number | null;
	energy: number | null;
	energyBand: EnergyBand | null;
	integratedLufs: number | null;
	truePeakDbtp: number | null;
	isPremiere: boolean;
	neverAired: boolean;
	airingCount: number;
	daysSinceLastAired: number | null;
	genre: string;
	moods: string[];
	themes: string[];
}

export interface DistributionBucket {
	label: string;
	count: number;
	share: number;
}

export interface AnalyticsCatalogCue {
	id: string;
	name?: string;
	title?: string;
	artist?: string;
	creatorName?: string;
	creatorDid?: string;
	contentDid?: string;
	genre?: string;
	tags?: string[];
	kind: 'clip' | 'bumper';
	durationSeconds: number;
	sha256?: string;
	originalSha256?: string;
	isPremiere?: boolean;
	neverAired?: boolean;
	airingCount?: number;
	daysSinceLastAired?: number | null;
	isFavorite?: boolean;
	bpm?: number;
	energy?: number;
	energyBand?: EnergyBand;
	integratedLufs?: number;
	truePeakDbtp?: number;
	headSilenceSeconds?: number;
	tailSilenceSeconds?: number;
	headBlackSeconds?: number;
	tailBlackSeconds?: number;
	openingCadence?: 'cold_open' | 'fade_in' | 'ambient_build';
	endingCadence?: 'dramatic_tail' | 'hard_stop' | 'soft_fade' | 'ambient_hold';
	moods?: string[];
	themes?: string[];
	seasonalTags?: string[];
	safetyStatus?: string;
	safety?: string;
	programmingIssue?: { code: string; message: string } | null;
	sentBack?: boolean;
}

export interface AnalyticsCompInput {
	id: string;
	title: string;
	name?: string;
	targetMinutes?: number;
	defaultTransitionTemplate?: BroadcastTransitionTemplateId;
	advisoryDispositions?: Record<string, AdvisoryDisposition>;
	items: Array<{
		id: string;
		kind: 'clip' | 'bumper';
		role?: 'intro' | 'end' | 'premiere';
		transitionToNext?: CueTransitionSpec;
	}>;
}

export interface ExternalAuditFindingInput {
	code: string;
	message: string;
	compIds?: string[];
	itemId?: string;
	severity?: string;
}

export interface ShowAnalyticsReport {
	compId: string;
	title: string;
	runtime: {
		runtimeSeconds: number;
		targetSeconds: number;
		deltaSeconds: number;
		fitStatus: 'on_target' | 'under_target' | 'over_target';
		clipCount: number;
		bumperCount: number;
		totalCues: number;
		bumperRatio: number;
	};
	pacing: {
		avgBpm: number | null;
		bpmMin: number | null;
		bpmMax: number | null;
		avgEnergy: number | null;
		energyLabel: string;
		analyzedCueCount: number;
		maxConsecutiveClips: number;
		adjacentBumpers: number;
		bpmJumpCount: number;
		energyCliffCount: number;
		energyCurve: CueTelemetryPoint[];
		transitionSuggestions: TransitionSuggestion[];
		recommendedTransitionChanges: number;
		transitionSummary: string;
	};
	loudness: {
		avgLufs: number | null;
		lufsMin: number | null;
		lufsMax: number | null;
		lufsSpread: number | null;
		outlierCount: number;
		unmeasuredCount: number;
	};
	freshness: {
		premiereCount: number;
		unplayedCount: number;
		unknownCount: number;
		restedCount: number;
		recentRepeatCount: number;
		freshRatio: number | null;
		favoritesCount: number;
		intraShowDuplicateCount: number;
	};
	diversity: {
		uniqueArtists: number;
		backToBackArtistCount: number;
		clusteredArtistCount: number;
		dominantArtist: { name: string; count: number; share: number } | null;
		genres: DistributionBucket[];
		moods: DistributionBucket[];
		themes: DistributionBucket[];
		seasons: DistributionBucket[];
	};
	attribution: {
		registeredTrackCount: number;
		unregisteredTrackCount: number;
		missingCreatorCount: number;
		missingCreatorDidCount: number;
		missingContentDidCount: number;
		sentBackCount: number;
	};
	insights: ProgrammingInsight[];
	openAdvisoryCount: number;
	keptAdvisoryCount: number;
	insightCount: number;
	/** Always true: analytics informs and assists; never prevents curator workflows. */
	advisoryOnly: true;
}

export interface CrossShowOverlap {
	itemId: string;
	title: string;
	artist: string;
	compIds: string[];
	matchType: 'item_id' | 'sha256' | 'content_did';
}

export interface NightAnalyticsReport {
	shows: ShowAnalyticsReport[];
	totals: {
		showCount: number;
		totalRuntimeSeconds: number;
		totalClipsScheduled: number;
		scheduledUniqueClips: number;
		totalCatalogClips: number;
		catalogUtilization: number;
		totalPremieres: number;
		totalUnplayed: number;
		avgNightEnergy: number | null;
		avgNightBpm: number | null;
		openAdvisoryCount: number;
		keptAdvisoryCount: number;
		crossShowOverlapCount: number;
	};
	crossShowOverlaps: CrossShowOverlap[];
	nightInsights: ProgrammingInsight[];
	summary: string;
	advisoryOnly: true;
}

const DEFAULT_TARGET_MINUTES = 30;
const RESTED_MIN_DAYS = 30;
const BPM_JUMP_THRESHOLD = 38;
const ENERGY_CLIFF_THRESHOLD = 0.42;
const LOUDNESS_OUTLIER_LU = 6;

export function normalizeArtistKey(raw: string | undefined | null): string {
	return (raw ?? '').trim().toLowerCase().replace(/\s+/gu, ' ');
}

function isCuePremiere(
	cue: { role?: string },
	item: AnalyticsCatalogCue | undefined
): boolean {
	if (cue.role === 'premiere') return true;
	if (!item) return false;
	if (item.isPremiere) return true;
	const tags = (item.tags ?? []).map((t) => t.toLowerCase());
	if (tags.includes('premiere') || tags.includes('world_premiere')) return true;
	return (item.genre ?? '').trim().toLowerCase() === 'premiere';
}

function deriveEnergyLabel(
	avgEnergy: number | null,
	premiereCount: number,
	clipCount: number
): string {
	if (clipCount === 0) return 'Draft';
	if (premiereCount >= Math.max(2, Math.ceil(clipCount * 0.4))) return 'Premieres';
	if (avgEnergy === null) return 'Balanced';
	if (avgEnergy >= 0.72) return 'Peak';
	if (avgEnergy >= 0.56) return 'Upbeat';
	if (avgEnergy >= 0.38) return 'Mid-Tempo';
	return 'Chill';
}

function buildDistribution(counts: Map<string, number>, total: number): DistributionBucket[] {
	if (total <= 0) return [];
	return [...counts.entries()]
		.filter(([label, count]) => Boolean(label) && count > 0)
		.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
		.slice(0, 8)
		.map(([label, count]) => ({
			label,
			count,
			share: Number((count / total).toFixed(3))
		}));
}

function makeInsight(
	dispositions: Record<string, AdvisoryDisposition>,
	partial: Omit<ProgrammingInsight, 'kept' | 'disposition'>
): ProgrammingInsight {
	const disposition = dispositions[partial.id];
	return {
		...partial,
		kept: disposition?.decision === 'kept',
		...(disposition ? { disposition } : {})
	};
}

export function analyzeShow(input: {
	comp: AnalyticsCompInput;
	catalogById: Map<string, AnalyticsCatalogCue>;
	externalAuditFindings?: ExternalAuditFindingInput[];
}): ShowAnalyticsReport {
	const { comp, catalogById, externalAuditFindings = [] } = input;
	const dispositions = comp.advisoryDispositions ?? {};
	const targetSeconds = Math.max(1, Math.round((comp.targetMinutes ?? DEFAULT_TARGET_MINUTES) * 60));

	let runtimeSeconds = 0;
	let clipCount = 0;
	let bumperCount = 0;
	let consecutiveClips = 0;
	let maxConsecutiveClips = 0;
	let adjacentBumpers = 0;
	let prevKind: 'clip' | 'bumper' | null = null;

	const energyCurve: CueTelemetryPoint[] = [];
	const bpms: number[] = [];
	const energies: number[] = [];
	const lufsValues: number[] = [];
	let analyzedCueCount = 0;
	let unmeasuredCount = 0;

	let premiereCount = 0;
	let unplayedCount = 0;
	let unknownCount = 0;
	let restedCount = 0;
	let recentRepeatCount = 0;
	let favoritesCount = 0;

	const artistCounts = new Map<string, { display: string; count: number }>();
	const genreCounts = new Map<string, number>();
	const moodCounts = new Map<string, number>();
	const themeCounts = new Map<string, number>();
	const seasonCounts = new Map<string, number>();

	let registeredTrackCount = 0;
	let unregisteredTrackCount = 0;
	let missingCreatorCount = 0;
	let missingCreatorDidCount = 0;
	let missingContentDidCount = 0;
	let sentBackCount = 0;

	const insights: ProgrammingInsight[] = [];
	const seenClipIds = new Map<string, number>();
	let intraShowDuplicateCount = 0;

	const clipPoints: Array<{
		cueIndex: number;
		itemId: string;
		artistKey: string;
		artistDisplay: string;
		title: string;
		bpm: number | null;
		energy: number | null;
		lufs: number | null;
	}> = [];

	for (let i = 0; i < comp.items.length; i++) {
		const cue = comp.items[i];
		const item = catalogById.get(cue.id);
		const dur = Math.max(0, Number(item?.durationSeconds ?? 0));
		const startSeconds = runtimeSeconds;
		runtimeSeconds += dur;

		const title = (item?.title || item?.name || cue.id).trim();
		const artistDisplay = (item?.artist || item?.creatorName || '').trim();
		const artistKey = normalizeArtistKey(artistDisplay);
		const premiere = isCuePremiere(cue, item);
		const bpm = typeof item?.bpm === 'number' && Number.isFinite(item.bpm) ? Math.round(item.bpm) : null;
		const energy =
			typeof item?.energy === 'number' && Number.isFinite(item.energy)
				? Number(item.energy.toFixed(2))
				: null;
		const lufs =
			typeof item?.integratedLufs === 'number' && Number.isFinite(item.integratedLufs)
				? Number(item.integratedLufs.toFixed(1))
				: null;
		const truePeak =
			typeof item?.truePeakDbtp === 'number' && Number.isFinite(item.truePeakDbtp)
				? Number(item.truePeakDbtp.toFixed(1))
				: null;

		energyCurve.push({
			cueIndex: i,
			itemId: cue.id,
			kind: cue.kind,
			role: cue.role,
			title,
			artist: artistDisplay || (cue.kind === 'bumper' ? 'Station' : 'Unknown creator'),
			durationSeconds: dur,
			startSeconds,
			bpm,
			energy,
			energyBand: item?.energyBand ?? null,
			integratedLufs: lufs,
			truePeakDbtp: truePeak,
			isPremiere: premiere,
			neverAired: Boolean(item?.neverAired),
			airingCount: Number(item?.airingCount ?? 0),
			daysSinceLastAired: item?.daysSinceLastAired ?? null,
			genre: (item?.genre ?? '').trim(),
			moods: item?.moods ?? [],
			themes: item?.themes ?? []
		});

		if (cue.kind === 'bumper') {
			bumperCount += 1;
			consecutiveClips = 0;
			if (prevKind === 'bumper') {
				adjacentBumpers += 1;
			}
			prevKind = 'bumper';
			continue;
		}

		clipCount += 1;
		consecutiveClips += 1;
		if (consecutiveClips > maxConsecutiveClips) maxConsecutiveClips = consecutiveClips;
		prevKind = 'clip';

		if (bpm !== null) bpms.push(bpm);
		if (energy !== null) energies.push(energy);
		if (bpm !== null || energy !== null || lufs !== null) analyzedCueCount += 1;
		if (lufs !== null) lufsValues.push(lufs);
		else unmeasuredCount += 1;

		// Freshness classification (mutually exclusive primary bucket for stacked bar)
		const airingCount = Number(item?.airingCount ?? 0);
		const daysAgo = item?.daysSinceLastAired ?? null;
		if (premiere) {
			premiereCount += 1;
		} else if (item?.neverAired === true && airingCount === 0) {
			unplayedCount += 1;
		} else if (!(airingCount > 0) || daysAgo === null) {
			unknownCount += 1;
		} else if (daysAgo !== null && daysAgo >= RESTED_MIN_DAYS) {
			restedCount += 1;
		} else {
			recentRepeatCount += 1;
		}
		if (item?.isFavorite) favoritesCount += 1;

		// Intra-show duplicate detection (advisory, never blocking)
		const prevIdx = seenClipIds.get(cue.id);
		if (prevIdx !== undefined) {
			intraShowDuplicateCount += 1;
			insights.push(
				makeInsight(dispositions, {
					id: `intra_dup:${comp.id}:${cue.id}:${i}`,
					compId: comp.id,
					compIds: [comp.id],
					cueIndex: i,
					itemId: cue.id,
					category: 'freshness',
					code: 'intra_show_duplicate',
					severity: 'advisory',
					title: `Repeated video in set: ${title}`,
					message: `"${title}" appears at cue #${prevIdx + 1} and cue #${i + 1}.`,
					suggestion: 'Remove or swap the repeat unless this is an intentional encore.',
					metric: { firstCue: prevIdx + 1, repeatCue: i + 1 }
				})
			);
		} else {
			seenClipIds.set(cue.id, i);
		}

		// Artist / genre / mood / theme / season counts
		if (artistKey) {
			const cur = artistCounts.get(artistKey);
			if (cur) cur.count += 1;
			else artistCounts.set(artistKey, { display: artistDisplay, count: 1 });
		}
		const g = (item?.genre ?? '').trim();
		if (g && g.toLowerCase() !== 'music_video') {
			genreCounts.set(g, (genreCounts.get(g) ?? 0) + 1);
		}
		for (const m of item?.moods ?? []) {
			moodCounts.set(m, (moodCounts.get(m) ?? 0) + 1);
		}
		for (const t of item?.themes ?? []) {
			themeCounts.set(t, (themeCounts.get(t) ?? 0) + 1);
		}
		for (const s of item?.seasonalTags ?? []) {
			seasonCounts.set(s, (seasonCounts.get(s) ?? 0) + 1);
		}

		// Attribution completeness (purely informative for Showrunner / OCME sync)
		const hasContentDid = Boolean(item?.contentDid?.trim());
		const hasCreatorDid = Boolean(item?.creatorDid?.trim());
		const hasCreatorName = Boolean(artistDisplay);
		if (hasContentDid) registeredTrackCount += 1;
		else {
			unregisteredTrackCount += 1;
			missingContentDidCount += 1;
		}
		if (!hasCreatorName) missingCreatorCount += 1;
		if (!hasCreatorDid) missingCreatorDidCount += 1;
		if (item?.sentBack) {
			sentBackCount += 1;
			insights.push(
				makeInsight(dispositions, {
					id: `sent_back:${comp.id}:${cue.id}`,
					compId: comp.id,
					compIds: [comp.id],
					cueIndex: i,
					itemId: cue.id,
					category: 'metadata',
					code: 'clip_marked_sent_back',
					severity: 'advisory',
					title: `Clip flagged for metadata check: ${title}`,
					message: `"${title}" was previously marked "sent back" in metadata notes.`,
					suggestion: 'Review attribution in the Metadata Drawer or keep it in your lineup.'
				})
			);
		}

		// Safety & upstream review notes (advisory — curator can always override)
		const safety = (item?.safetyStatus || item?.safety || '').toLowerCase();
		if (safety && !['clear', 'safe', 'ok'].includes(safety)) {
			insights.push(
				makeInsight(dispositions, {
					id: `safety:${comp.id}:${cue.id}`,
					compId: comp.id,
					compIds: [comp.id],
					cueIndex: i,
					itemId: cue.id,
					category: 'safety',
					code: `safety_${safety}`,
					severity: 'advisory',
					title: `Safety note on "${title}" (${safety})`,
					message: `"${title}" has upstream safety tag "${safety}". Your approval allows it to render and air.`,
					suggestion: 'Inspect in Brand & Label or keep your creative choice.'
				})
			);
		}
		if (item?.programmingIssue) {
			insights.push(
				makeInsight(dispositions, {
					id: `clip_note:${comp.id}:${cue.id}:${item.programmingIssue.code}`,
					compId: comp.id,
					compIds: [comp.id],
					cueIndex: i,
					itemId: cue.id,
					category: 'provenance',
					code: item.programmingIssue.code,
					severity: 'advisory',
					title: `Catalog note on "${title}"`,
					message: item.programmingIssue.message,
					suggestion: 'Review clip details or keep in lineup.'
				})
			);
		}

		clipPoints.push({
			cueIndex: i,
			itemId: cue.id,
			artistKey,
			artistDisplay,
			title,
			bpm,
			energy,
			lufs
		});
	}

	// Runtime fit insight
	const deltaSeconds = Math.round(runtimeSeconds - targetSeconds);
	const tolerance = Math.max(90, Math.round(targetSeconds * 0.12));
	const fitStatus: ShowAnalyticsReport['runtime']['fitStatus'] =
		clipCount === 0
			? 'under_target'
			: deltaSeconds < -tolerance
				? 'under_target'
				: deltaSeconds > tolerance
					? 'over_target'
					: 'on_target';

	if (clipCount > 0 && fitStatus !== 'on_target') {
		const mins = Math.round(Math.abs(deltaSeconds) / 60);
		insights.push(
			makeInsight(dispositions, {
				id: `runtime_fit:${comp.id}:${fitStatus}`,
				compId: comp.id,
				compIds: [comp.id],
				category: 'runtime',
				code: fitStatus === 'under_target' ? 'runtime_under_target' : 'runtime_over_target',
				severity: 'insight',
				title:
					fitStatus === 'under_target'
						? `Running ~${mins}m under ${Math.round(targetSeconds / 60)}m target`
						: `Running ~${mins}m over ${Math.round(targetSeconds / 60)}m target`,
				message:
					fitStatus === 'under_target'
						? `Current runtime is ${Math.round(runtimeSeconds / 60)}m vs ${Math.round(targetSeconds / 60)}m target.`
						: `Current runtime is ${Math.round(runtimeSeconds / 60)}m vs ${Math.round(targetSeconds / 60)}m target.`,
				suggestion:
					fitStatus === 'under_target'
						? 'Use Auto-fill or add tracks if you want to hit the target slot.'
						: 'Trim a cue or adjust target minutes if you want a tighter slot.',
				metric: { runtimeSeconds: Math.round(runtimeSeconds), targetSeconds, deltaSeconds }
			})
		);
	}

	// Artist spacing & pacing transitions across music video clips
	let backToBackArtistCount = 0;
	let clusteredArtistCount = 0;
	let bpmJumpCount = 0;
	let energyCliffCount = 0;

	for (let idx = 1; idx < clipPoints.length; idx++) {
		const prev = clipPoints[idx - 1];
		const curr = clipPoints[idx];

		if (curr.artistKey && prev.artistKey === curr.artistKey) {
			backToBackArtistCount += 1;
			insights.push(
				makeInsight(dispositions, {
					id: `repeat_artist:${comp.id}:${curr.itemId}:${curr.cueIndex}`,
					compId: comp.id,
					compIds: [comp.id],
					cueIndex: curr.cueIndex,
					itemId: curr.itemId,
					category: 'variety',
					code: 'back_to_back_artist',
					severity: 'advisory',
					title: `Back-to-back tracks by ${curr.artistDisplay}`,
					message: `Cue #${prev.cueIndex + 1} ("${prev.title}") and cue #${curr.cueIndex + 1} ("${curr.title}") share the same creator.`,
					suggestion: 'Auto-separate to space out the artist, or keep as a spotlight double-feature.',
					metric: { prevCue: prev.cueIndex + 1, nextCue: curr.cueIndex + 1 }
				})
			);
		} else if (curr.artistKey) {
			// Check within-3-tracks cluster (excluding immediate back-to-back already counted)
			const nearby = clipPoints
				.slice(Math.max(0, idx - 3), idx - 1)
				.find((p) => p.artistKey === curr.artistKey);
			if (nearby) {
				clusteredArtistCount += 1;
				insights.push(
					makeInsight(dispositions, {
						id: `artist_cluster:${comp.id}:${curr.itemId}:${curr.cueIndex}`,
						compId: comp.id,
						compIds: [comp.id],
						cueIndex: curr.cueIndex,
						itemId: curr.itemId,
						category: 'variety',
						code: 'artist_clustered',
						severity: 'insight',
						title: `${curr.artistDisplay} appears closely together`,
						message: `Cues #${nearby.cueIndex + 1} and #${curr.cueIndex + 1} are within 3 tracks of each other.`,
						suggestion: 'Spread them across acts if you want wider creator rotation.'
					})
				);
			}
		}

		if (prev.bpm !== null && curr.bpm !== null) {
			const diff = Math.abs(curr.bpm - prev.bpm);
			if (diff >= BPM_JUMP_THRESHOLD) {
				bpmJumpCount += 1;
				insights.push(
					makeInsight(dispositions, {
						id: `bpm_jump:${comp.id}:${prev.itemId}:${curr.itemId}`,
						compId: comp.id,
						compIds: [comp.id],
						cueIndex: curr.cueIndex,
						itemId: curr.itemId,
						category: 'pacing',
						code: 'bpm_jump',
						severity: 'insight',
						title: `${diff} BPM tempo swing into "${curr.title}"`,
						message: `Transitions from ${prev.bpm} BPM ("${prev.title}") to ${curr.bpm} BPM ("${curr.title}").`,
						suggestion: 'Use a Dramatic Breath / Chapter Pause transition or insert a bridge track.',
						metric: { fromBpm: prev.bpm, toBpm: curr.bpm, deltaBpm: diff }
					})
				);
			}
		}

		if (prev.energy !== null && curr.energy !== null) {
			const eDiff = Math.abs(curr.energy - prev.energy);
			if (eDiff >= ENERGY_CLIFF_THRESHOLD) {
				energyCliffCount += 1;
				insights.push(
					makeInsight(dispositions, {
						id: `energy_cliff:${comp.id}:${prev.itemId}:${curr.itemId}`,
						compId: comp.id,
						compIds: [comp.id],
						cueIndex: curr.cueIndex,
						itemId: curr.itemId,
						category: 'pacing',
						code: 'energy_cliff',
						severity: 'insight',
						title: `Sharp energy shift before "${curr.title}"`,
						message: `Energy moves from ${Math.round(prev.energy * 100)}% to ${Math.round(curr.energy * 100)}%.`,
						suggestion: 'Consider a bumper or soft fade transition to cushion the shift.'
					})
				);
			}
		}
	}

	// Bumper cadence insight
	if (maxConsecutiveClips >= 5) {
		insights.push(
			makeInsight(dispositions, {
				id: `bumper_cadence:${comp.id}`,
				compId: comp.id,
				compIds: [comp.id],
				category: 'pacing',
				code: 'long_clip_stretch',
				severity: 'insight',
				title: `${maxConsecutiveClips} music videos without a station bumper`,
				message: `Your longest unbroken run is ${maxConsecutiveClips} clips.`,
				suggestion: 'Drop an optional station ident or bumper between acts for broadcast rhythm.',
				metric: { maxConsecutiveClips }
			})
		);
	}

	// Loudness consistency insight (pre-master check)
	const avgLufs =
		lufsValues.length > 0
			? Number((lufsValues.reduce((a, b) => a + b, 0) / lufsValues.length).toFixed(1))
			: null;
	const lufsMin = lufsValues.length > 0 ? Math.min(...lufsValues) : null;
	const lufsMax = lufsValues.length > 0 ? Math.max(...lufsValues) : null;
	const lufsSpread =
		lufsMin !== null && lufsMax !== null ? Number((lufsMax - lufsMin).toFixed(1)) : null;

	let outlierCount = 0;
	if (avgLufs !== null) {
		for (const pt of clipPoints) {
			if (pt.lufs !== null && Math.abs(pt.lufs - avgLufs) >= LOUDNESS_OUTLIER_LU) {
				outlierCount += 1;
				insights.push(
					makeInsight(dispositions, {
						id: `loudness_outlier:${comp.id}:${pt.itemId}`,
						compId: comp.id,
						compIds: [comp.id],
						cueIndex: pt.cueIndex,
						itemId: pt.itemId,
						category: 'loudness',
						code: 'loudness_outlier',
						severity: 'insight',
						title: `Loudness outlier: "${pt.title}" (${pt.lufs} LUFS)`,
						message: `Differs by ${Math.abs(pt.lufs - avgLufs).toFixed(1)} LU from the set average (${avgLufs} LUFS). Broadcast mastering will normalize it automatically.`,
						metric: { clipLufs: pt.lufs, avgLufs }
					})
				);
			}
		}
	}

	// Metadata / DID completeness summary insight (collapsed to 1 calm insight per show)
	if (missingContentDidCount > 0 || missingCreatorDidCount > 0) {
		insights.push(
			makeInsight(dispositions, {
				id: `metadata_summary:${comp.id}`,
				compId: comp.id,
				compIds: [comp.id],
				category: 'metadata',
				code: 'attribution_gaps_advisory',
				severity: 'insight',
				title: `${missingContentDidCount} local/unregistered track(s) · ${missingCreatorDidCount} missing creator DID(s)`,
				message:
					'You can render and package this show immediately. Add DIDs in Metadata Drawer whenever you want tracks linked on Showrunner & OCME.',
				suggestion: 'Open any cue’s Info drawer to link creator/content DIDs.',
				metric: { missingContentDidCount, missingCreatorDidCount }
			})
		);
	}

	// Fold in any external server programming-audit findings (always non-blocking advisory)
	for (const ext of externalAuditFindings) {
		const applies =
			!ext.compIds || ext.compIds.length === 0 || ext.compIds.includes(comp.id);
		if (!applies) continue;
		insights.push(
			makeInsight(dispositions, {
				id: `audit:${comp.id}:${ext.code}:${ext.itemId ?? 'set'}`,
				compId: comp.id,
				compIds: ext.compIds && ext.compIds.length > 0 ? ext.compIds : [comp.id],
				itemId: ext.itemId,
				category: ext.code.includes('repeated') ? 'freshness' : 'provenance',
				code: ext.code,
				severity: 'advisory',
				title: ext.code.replaceAll('_', ' '),
				message: ext.message,
				suggestion: 'Keep your choice if intentional, or adjust the cue.'
			})
		);
	}

	// Transition pacing recommendations via shared transition engine
	const transitionAnalysis = suggestCompilationTransitions(
		comp.items.map((cue) => {
			const item = catalogById.get(cue.id);
			return {
				id: cue.id,
				kind: cue.kind,
				role: cue.role,
				title: item?.title || item?.name || cue.id,
				artist: item?.artist || item?.creatorName,
				durationSeconds: item?.durationSeconds ?? 0,
				bpm: item?.bpm,
				energy: item?.energy,
				energyBand: item?.energyBand,
				integratedLufs: item?.integratedLufs,
				openingCadence: item?.openingCadence,
				endingCadence: item?.endingCadence,
				headSilenceSeconds: item?.headSilenceSeconds,
				tailSilenceSeconds: item?.tailSilenceSeconds,
				headBlackSeconds: item?.headBlackSeconds,
				tailBlackSeconds: item?.tailBlackSeconds,
				transitionToNext: cue.transitionToNext
			};
		})
	);

	// Dominant artist check
	const sortedArtists = [...artistCounts.values()].sort((a, b) => b.count - a.count);
	const topArtist = sortedArtists[0] ?? null;
	const dominantArtist =
		topArtist && clipCount > 0
			? {
					name: topArtist.display,
					count: topArtist.count,
					share: Number((topArtist.count / clipCount).toFixed(3))
				}
			: null;

	const avgBpm =
		bpms.length > 0 ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : null;
	const avgEnergy =
		energies.length > 0
			? Number((energies.reduce((a, b) => a + b, 0) / energies.length).toFixed(2))
			: null;
	const freshRatio =
		clipCount > unknownCount
			? Number(((premiereCount + unplayedCount) / (clipCount - unknownCount)).toFixed(3))
			: null;

	const openAdvisoryCount = insights.filter((n) => n.severity === 'advisory' && !n.kept).length;
	const keptAdvisoryCount = insights.filter((n) => n.kept).length;

	return {
		compId: comp.id,
		title: comp.title || comp.name || comp.id,
		runtime: {
			runtimeSeconds: Math.round(runtimeSeconds),
			targetSeconds,
			deltaSeconds,
			fitStatus,
			clipCount,
			bumperCount,
			totalCues: comp.items.length,
			bumperRatio:
				comp.items.length > 0 ? Number((bumperCount / comp.items.length).toFixed(3)) : 0
		},
		pacing: {
			avgBpm,
			bpmMin: bpms.length > 0 ? Math.min(...bpms) : null,
			bpmMax: bpms.length > 0 ? Math.max(...bpms) : null,
			avgEnergy,
			energyLabel: deriveEnergyLabel(avgEnergy, premiereCount, clipCount),
			analyzedCueCount,
			maxConsecutiveClips,
			adjacentBumpers,
			bpmJumpCount,
			energyCliffCount,
			energyCurve,
			transitionSuggestions: transitionAnalysis.suggestions,
			recommendedTransitionChanges: transitionAnalysis.recommendedChanges.length,
			transitionSummary: transitionAnalysis.summary
		},
		loudness: {
			avgLufs,
			lufsMin,
			lufsMax,
			lufsSpread,
			outlierCount,
			unmeasuredCount
		},
		freshness: {
			premiereCount,
			unplayedCount,
			unknownCount,
			restedCount,
			recentRepeatCount,
			freshRatio,
			favoritesCount,
			intraShowDuplicateCount
		},
		diversity: {
			uniqueArtists: artistCounts.size,
			backToBackArtistCount,
			clusteredArtistCount,
			dominantArtist,
			genres: buildDistribution(genreCounts, clipCount),
			moods: buildDistribution(moodCounts, clipCount),
			themes: buildDistribution(themeCounts, clipCount),
			seasons: buildDistribution(seasonCounts, clipCount)
		},
		attribution: {
			registeredTrackCount,
			unregisteredTrackCount,
			missingCreatorCount,
			missingCreatorDidCount,
			missingContentDidCount,
			sentBackCount
		},
		insights,
		openAdvisoryCount,
		keptAdvisoryCount,
		insightCount: insights.length,
		advisoryOnly: true
	};
}

export function analyzeNightLineup(input: {
	comps: AnalyticsCompInput[];
	catalog: AnalyticsCatalogCue[];
	externalAuditFindings?: ExternalAuditFindingInput[];
}): NightAnalyticsReport {
	const catalogById = new Map(input.catalog.map((c) => [c.id, c]));
	const totalCatalogClips = input.catalog.filter((c) => c.kind === 'clip').length;

	const shows = input.comps.map((comp) =>
		analyzeShow({
			comp,
			catalogById,
			externalAuditFindings: input.externalAuditFindings
		})
	);

	// Cross-show overlap detection (item ID, sha256, contentDid) — strictly informative!
	const clipUsageById = new Map<string, Set<string>>();
	const clipUsageBySha = new Map<string, { itemId: string; comps: Set<string> }>();
	const clipUsageByDid = new Map<string, { itemId: string; comps: Set<string> }>();
	const uniqueScheduledClips = new Set<string>();

	for (const comp of input.comps) {
		for (const cue of comp.items) {
			if (cue.kind !== 'clip') continue;
			uniqueScheduledClips.add(cue.id);
			let set = clipUsageById.get(cue.id);
			if (!set) {
				set = new Set<string>();
				clipUsageById.set(cue.id, set);
			}
			set.add(comp.id);

			const item = catalogById.get(cue.id);
			const sha = item?.originalSha256 || item?.sha256;
			if (sha) {
				let entry = clipUsageBySha.get(sha);
				if (!entry) {
					entry = { itemId: cue.id, comps: new Set<string>() };
					clipUsageBySha.set(sha, entry);
				}
				entry.comps.add(comp.id);
			}
			const did = item?.contentDid?.trim();
			if (did) {
				let entry = clipUsageByDid.get(did);
				if (!entry) {
					entry = { itemId: cue.id, comps: new Set<string>() };
					clipUsageByDid.set(did, entry);
				}
				entry.comps.add(comp.id);
			}
		}
	}

	const crossShowOverlaps: CrossShowOverlap[] = [];
	const seenOverlapKeys = new Set<string>();

	for (const [itemId, compSet] of clipUsageById.entries()) {
		if (compSet.size <= 1) continue;
		const item = catalogById.get(itemId);
		const compIds = [...compSet].sort();
		seenOverlapKeys.add(`${itemId}:${compIds.join(',')}`);
		crossShowOverlaps.push({
			itemId,
			title: (item?.title || item?.name || itemId).trim(),
			artist: (item?.artist || item?.creatorName || 'Unknown creator').trim(),
			compIds,
			matchType: 'item_id'
		});
	}

	for (const { itemId, comps } of clipUsageBySha.values()) {
		if (comps.size <= 1) continue;
		const compIds = [...comps].sort();
		const key = `${itemId}:${compIds.join(',')}`;
		if (seenOverlapKeys.has(key)) continue;
		seenOverlapKeys.add(key);
		const item = catalogById.get(itemId);
		crossShowOverlaps.push({
			itemId,
			title: (item?.title || item?.name || itemId).trim(),
			artist: (item?.artist || item?.creatorName || 'Unknown creator').trim(),
			compIds,
			matchType: 'sha256'
		});
	}

	for (const { itemId, comps } of clipUsageByDid.values()) {
		if (comps.size <= 1) continue;
		const compIds = [...comps].sort();
		const key = `${itemId}:${compIds.join(',')}`;
		if (seenOverlapKeys.has(key)) continue;
		seenOverlapKeys.add(key);
		const item = catalogById.get(itemId);
		crossShowOverlaps.push({
			itemId,
			title: (item?.title || item?.name || itemId).trim(),
			artist: (item?.artist || item?.creatorName || 'Unknown creator').trim(),
			compIds,
			matchType: 'content_did'
		});
	}

	const nightInsights: ProgrammingInsight[] = crossShowOverlaps.map((ov) => ({
		id: `cross_show:${ov.itemId}:${ov.compIds.join('_')}`,
		compIds: ov.compIds,
		itemId: ov.itemId,
		category: 'freshness',
		code: 'cross_show_overlap',
		severity: 'advisory',
		title: `"${ov.title}" appears in ${ov.compIds.length} shows`,
		message: `Scheduled in ${ov.compIds.join(', ')} (${ov.artist}).`,
		suggestion: 'Keep if intentional across time slots, or swap in one show for maximum variety.',
		kept: false
	}));

	const totalRuntimeSeconds = shows.reduce((s, x) => s + x.runtime.runtimeSeconds, 0);
	const totalClipsScheduled = shows.reduce((s, x) => s + x.runtime.clipCount, 0);
	const totalPremieres = shows.reduce((s, x) => s + x.freshness.premiereCount, 0);
	const totalUnplayed = shows.reduce((s, x) => s + x.freshness.unplayedCount, 0);
	const energyShows = shows.filter((s) => s.pacing.avgEnergy !== null);
	const bpmShows = shows.filter((s) => s.pacing.avgBpm !== null);
	const avgNightEnergy =
		energyShows.length > 0
			? Number(
					(
						energyShows.reduce((s, x) => s + (x.pacing.avgEnergy ?? 0), 0) / energyShows.length
					).toFixed(2)
				)
			: null;
	const avgNightBpm =
		bpmShows.length > 0
			? Math.round(bpmShows.reduce((s, x) => s + (x.pacing.avgBpm ?? 0), 0) / bpmShows.length)
			: null;
	const openAdvisoryCount = shows.reduce((s, x) => s + x.openAdvisoryCount, 0);
	const keptAdvisoryCount = shows.reduce((s, x) => s + x.keptAdvisoryCount, 0);
	const catalogUtilization =
		totalCatalogClips > 0
			? Number((uniqueScheduledClips.size / totalCatalogClips).toFixed(3))
			: 0;

	const summary =
		shows.length === 0
			? 'No compilations created yet.'
			: `${shows.length} show(s) · ${Math.round(totalRuntimeSeconds / 60)}m total · ${uniqueScheduledClips.size}/${totalCatalogClips} catalog clips scheduled · ${totalPremieres} premieres · ${crossShowOverlaps.length} cross-show overlap(s) (advisory).`;

	return {
		shows,
		totals: {
			showCount: shows.length,
			totalRuntimeSeconds,
			totalClipsScheduled,
			scheduledUniqueClips: uniqueScheduledClips.size,
			totalCatalogClips,
			catalogUtilization,
			totalPremieres,
			totalUnplayed,
			avgNightEnergy,
			avgNightBpm,
			openAdvisoryCount,
			keptAdvisoryCount,
			crossShowOverlapCount: crossShowOverlaps.length
		},
		crossShowOverlaps,
		nightInsights,
		summary,
		advisoryOnly: true
	};
}

/**
 * Pure helper for 1-click "Auto-separate" of a back-to-back artist cue:
 * finds the nearest slot in the same show that avoids creating a new back-to-back
 * artist collision while keeping bumpers in place.
 */
export function computeAutoSeparatedCueIndex(
	items: Array<{ id: string; kind: 'clip' | 'bumper' }>,
	catalogById: Map<string, Pick<AnalyticsCatalogCue, 'artist' | 'creatorName'>>,
	fromIndex: number
): number | null {
	const moving = items[fromIndex];
	if (!moving || moving.kind !== 'clip') return null;
	const artistOf = (item: { id: string; kind: 'clip' | 'bumper' } | undefined): string => {
		if (!item || item.kind !== 'clip') return '';
		const meta = catalogById.get(item.id);
		return normalizeArtistKey(meta?.artist || meta?.creatorName);
	};
	const movingArtist = artistOf(moving);
	if (!movingArtist) return null;

	const without = items.filter((_, idx) => idx !== fromIndex);
	let bestIdx: number | null = null;
	let bestDist = Infinity;

	for (let pos = 0; pos <= without.length; pos++) {
		if (pos === fromIndex) continue;
		// Find nearest clip before and after pos in `without`
		let prevClipArtist = '';
		for (let p = pos - 1; p >= 0; p--) {
			if (without[p].kind === 'clip') {
				prevClipArtist = artistOf(without[p]);
				break;
			}
		}
		let nextClipArtist = '';
		for (let p = pos; p < without.length; p++) {
			if (without[p].kind === 'clip') {
				nextClipArtist = artistOf(without[p]);
				break;
			}
		}
		if (prevClipArtist === movingArtist || nextClipArtist === movingArtist) continue;
		const dist = Math.abs(pos - fromIndex);
		if (dist < bestDist) {
			bestDist = dist;
			bestIdx = pos;
		}
	}
	return bestIdx;
}
