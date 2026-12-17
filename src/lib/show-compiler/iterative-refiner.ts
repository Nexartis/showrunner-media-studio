// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Pure 3-Round Iterative Compilation Critique & Fresh-Content Refinement Engine.
// Always evaluates a brand-new disjoint wave of untouched catalog challengers
// across Round 1 (Deep Signal & Visual Foundation -> V2), Round 2 (Narrative,
// Play-History & Visual Pacing -> V3), and Round 3 (Broadcast Flow, Cohesion &
// Wildcard Polish -> Version 4 Operator First Draft).

import {
	extractRichNarrativeFacets,
	type ConceptArcStyle,
	type ConceptDraftRequest,
	type ContextualCatalogItem,
	type ContextualCatalogStore,
	type DraftedTrackSlot,
	type NarrativeFormat,
	type RefinementRoundSummary,
	type RefinementSwapRecord
} from './concept-drafter.ts';

export type RefinementRoundNumber = 1 | 2 | 3;

export interface LineupScoreBreakdown {
	overall: number;
	conceptFit: number;
	visualCohesion: number;
	energyArcFlow: number;
	freshnessScore: number;
	loudnessCohesion: number;
	runtimeAndDiversity: number;
	critiqueFindings: string[];
	weakestSlotIndices: number[];
}

export interface RoundReviewEvent {
	localCatalogId: string;
	contentDid: string | null;
	sha256: string | null;
	title: string;
	creatorName: string;
	action: 'evaluated' | 'selected' | 'kept' | 'swapped_in' | 'swapped_out';
	score: number;
	note: string;
	editorialTags?: string[];
	suitability?: string[];
}

export interface ExecuteRefinementRoundInput {
	round: RefinementRoundNumber;
	currentSlots: DraftedTrackSlot[];
	store: ContextualCatalogStore;
	freshChallengers: ContextualCatalogItem[];
	req: ConceptDraftRequest;
	clipsDeepAnalyzed?: number;
}

export interface ExecuteRefinementRoundResult {
	nextSlots: DraftedTrackSlot[];
	roundSummary: RefinementRoundSummary;
	scoreBefore: LineupScoreBreakdown;
	scoreAfter: LineupScoreBreakdown;
	reviewEvents: RoundReviewEvent[];
	rationaleByClipId: Record<string, string>;
}

const ROUND_FOCUS: Record<RefinementRoundNumber, string> = {
	1: 'Deep visual/audio signal audit & Wave-1 fresh challengers',
	2: 'Narrative coherence, play-history freshness & visual pacing (Wave 2)',
	3: 'Broadcast flow, loudness/luminance cohesion & Wave-3 wildcards'
};

function tokenize(text: string): string[] {
	const stop = new Set([
		'the',
		'and',
		'for',
		'with',
		'that',
		'this',
		'from',
		'into',
		'your',
		'about',
		'show',
		'compilation',
		'playlist',
		'music',
		'video',
		'videos',
		'mix',
		'build',
		'around',
		'night',
		'companion',
		'main',
		'event'
	]);
	return [
		...new Set(
			text
				.toLowerCase()
				.replace(/[^a-z0-9\s-]+/gu, ' ')
				.split(/\s+/u)
				.map((t) => t.trim())
				.filter((t) => t.length >= 3 && !stop.has(t))
		)
	];
}

function itemEnergy(item: ContextualCatalogItem): number {
	if (typeof item.energy === 'number' && Number.isFinite(item.energy)) return item.energy;
	if (item.energyBand === 'high') return 0.85;
	if (item.energyBand === 'upbeat') return 0.68;
	if (item.energyBand === 'mid') return 0.5;
	if (item.energyBand === 'chill') return 0.28;
	if (item.moods.includes('energetic')) return 0.78;
	if (item.moods.includes('chill') || item.moods.includes('dreamy')) return 0.3;
	return 0.52;
}

function toneRank(tone: ContextualCatalogItem['visualTone']): number {
	if (tone === 'noir_dark') return 0;
	if (tone === 'moody_twilight') return 1;
	if (tone === 'balanced_cinema') return 2;
	if (tone === 'vivid_bright') return 3;
	return 1.5;
}

function pacingRank(pacing: ContextualCatalogItem['visualPacing']): number {
	if (pacing === 'contemplative') return 0;
	if (pacing === 'measured') return 1;
	if (pacing === 'kinetic') return 2;
	if (pacing === 'frenetic') return 3;
	return 1;
}

/**
 * Scores a single catalog item against a concept request, factoring in text/themes,
 * narrative weight, play history freshness, and real measured visual cinematography.
 */
export function scoreItemForConcept(
	item: ContextualCatalogItem,
	req: ConceptDraftRequest,
	round?: RefinementRoundNumber
): { score: number; reasons: string[] } {
	const arcStyle: ConceptArcStyle = req.arcStyle ?? 'balanced_journey';
	const preferFresh = req.preferFresh !== false;
	const restedMinDays = Math.max(7, req.restedMinDays ?? 30);
	const conceptText = req.concept.trim();
	const inferred = extractRichNarrativeFacets({ title: conceptText, description: conceptText });
	const tokens = tokenize(conceptText);
	const wantedThemes = new Set([...(req.preferredThemes ?? []), ...inferred.themes]);
	const wantedMoods = new Set([...(req.preferredMoods ?? []), ...inferred.moods]);
	const wantedFormats = new Set<NarrativeFormat>(req.preferredFormats ?? []);

	let score = 24;
	const reasons: string[] = [];

	let tokenHits = 0;
	const titleLower = item.title.toLowerCase();
	for (const tok of tokens) {
		if (titleLower.includes(tok)) {
			score += 11;
			tokenHits += 1;
		} else if (item.searchText.includes(tok)) {
			score += 6;
			tokenHits += 1;
		}
	}
	if (tokenHits > 0) reasons.push(`Fits concept (${tokenHits} matches)`);

	const matchedThemes = item.themes.filter((t) => wantedThemes.has(t));
	if (matchedThemes.length > 0) {
		score += Math.min(28, matchedThemes.length * 11);
		reasons.push(matchedThemes.slice(0, 2).join(' + ').replace(/_/gu, ' '));
	}
	const matchedMoods = item.moods.filter((m) => wantedMoods.has(m));
	if (matchedMoods.length > 0) {
		score += Math.min(18, matchedMoods.length * 8);
		reasons.push(`${matchedMoods[0]} mood`);
	}
	if (wantedFormats.size > 0 && wantedFormats.has(item.format)) {
		score += 16;
	}

	const e = itemEnergy(item);
	if (arcStyle === 'movie_night_preshow') {
		if (item.format === 'trailer' || item.moods.includes('cinematic')) score += 16;
		if (item.themes.some((t) => ['cyberpunk', 'sci_fi', 'cosmic', 'retro_synth', 'mythic'].includes(t))) {
			score += 12;
		}
		if (item.visualPacing === 'kinetic' || item.visualPacing === 'measured') {
			score += 8;
			reasons.push(`${item.visualPacing} pacing`);
		}
		if (
			item.dominantPalette === 'cool_cyan' ||
			item.dominantPalette === 'neon_magenta' ||
			item.colorSaturation === 'neon_vivid' ||
			item.colorSaturation === 'rich'
		) {
			score += 7;
			if (item.dominantPalette && item.dominantPalette !== 'balanced') {
				reasons.push(item.dominantPalette.replace(/_/gu, ' '));
			}
		}
	} else if (arcStyle === 'narrative_feature_companion') {
		score += Math.round(item.narrativeWeight * 25);
		if (['short_film', 'narrative', 'spoken_word', 'documentary'].includes(item.format)) {
			score += 15;
		}
		if (
			item.themes.some((t) =>
				['horror_mythos', 'mythic', 'noir', 'surreal', 'apocalyptic', 'fantasy', 'sci_fi'].includes(t)
			)
		) {
			score += 12;
		}
		if (item.visualPacing === 'contemplative' || item.visualPacing === 'measured') {
			score += 8;
			reasons.push(`${item.visualPacing} pacing`);
		}
		if (item.speechVsMusicHint === 'spoken_narrative') {
			score += 9;
			reasons.push('Narrative voice');
		}
	} else if (arcStyle === 'midnight_afterglow') {
		if (e <= 0.52) score += 16;
		else if (e >= 0.78) score -= 8;
		if (item.moods.some((m) => ['dreamy', 'chill', 'dark', 'cinematic'].includes(m))) score += 14;
		if (item.themes.some((t) => ['cosmic', 'noir', 'surreal', 'soul_ballad', 'retro_synth'].includes(t))) {
			score += 12;
		}
		if (item.visualTone === 'noir_dark' || item.visualTone === 'moody_twilight') {
			score += 10;
			reasons.push(item.visualTone.replace(/_/gu, ' '));
		} else if (item.visualTone === 'vivid_bright') {
			score -= 6;
		}
		if (item.visualPacing === 'contemplative' || item.visualPacing === 'measured') {
			score += 7;
		}
	} else if (arcStyle === 'premiere_showcase') {
		if (item.neverAired) score += 22;
		if (item.isPremiere) score += 16;
	} else if (arcStyle === 'high_voltage_peak') {
		if (e >= 0.65) score += 18;
		if (item.visualPacing === 'kinetic' || item.visualPacing === 'frenetic') score += 9;
	}

	if ((item.visualAnalysisVersion ?? 0) >= 2) {
		score += 4;
	}

	if (preferFresh) {
		const freshMultiplier = round === 2 ? 1.25 : 1.0;
		if (item.neverAired) {
			score += Math.round(16 * freshMultiplier);
			reasons.push('Never aired');
		} else if (item.daysSinceLastAired !== null && item.daysSinceLastAired >= restedMinDays) {
			score += Math.round(12 * freshMultiplier);
			reasons.push(`Rested ${Math.round(item.daysSinceLastAired)}d`);
		} else if (item.airingCount >= 3) {
			score -= Math.min(20, Math.round(item.airingCount * 4.5));
		} else if (item.daysSinceLastAired !== null && item.daysSinceLastAired < 7) {
			score -= 10;
		}
	}

	if (item.isFavorite) {
		score += 5;
		reasons.push('Favorite');
	}
	if (item.safetyStatus === 'blocked') {
		score -= 90;
	}

	return { score: Math.max(0, Math.min(100, Math.round(score))), reasons };
}

/**
 * Computes a multi-dimensional broadcast & curatorial quality score (0..100)
 * plus actionable critique findings and the weakest slot indices to challenge.
 */
export function scoreCompilationLineup(
	slots: DraftedTrackSlot[],
	itemsById: Map<string, ContextualCatalogItem>,
	req: ConceptDraftRequest
): LineupScoreBreakdown {
	if (slots.length === 0) {
		return {
			overall: 0,
			conceptFit: 0,
			visualCohesion: 0,
			energyArcFlow: 0,
			freshnessScore: 0,
			loudnessCohesion: 0,
			runtimeAndDiversity: 0,
			critiqueFindings: ['Lineup is empty — needs initial tracks'],
			weakestSlotIndices: []
		};
	}

	const arcStyle: ConceptArcStyle = req.arcStyle ?? 'balanced_journey';
	const targetSeconds = Math.max(10, Math.min(120, Math.round(req.targetMinutes ?? 30))) * 60;
	const restedMinDays = Math.max(7, req.restedMinDays ?? 30);
	const findings: string[] = [];

	const resolved = slots.map((slot) => {
		const item = itemsById.get(slot.localCatalogId) ?? null;
		const scored = item
			? scoreItemForConcept(item, req)
			: { score: slot.score || 55, reasons: [] };
		return { slot, item, score: scored.score };
	});

	// 1. Concept fit (average item score)
	const conceptFit = Math.round(
		resolved.reduce((acc, r) => acc + r.score, 0) / resolved.length
	);

	// 2. Visual cinematography cohesion
	const visualItems = resolved.filter((r) => (r.item?.visualAnalysisVersion ?? 0) >= 2);
	let visualCohesion = 72;
	let toneClashCount = 0;
	if (visualItems.length >= 2) {
		let smoothPairs = 0;
		let totalPairs = 0;
		for (let i = 1; i < resolved.length; i += 1) {
			const prev = resolved[i - 1]?.item;
			const cur = resolved[i]?.item;
			if (!prev?.visualTone || !cur?.visualTone) continue;
			totalPairs += 1;
			const tDiff = Math.abs(toneRank(prev.visualTone) - toneRank(cur.visualTone));
			const pDiff = Math.abs(pacingRank(prev.visualPacing) - pacingRank(cur.visualPacing));
			if (tDiff <= 1 && pDiff <= 1) {
				smoothPairs += 1;
			} else if (tDiff >= 2) {
				toneClashCount += 1;
			}
		}
		const coverageBonus = Math.round((visualItems.length / resolved.length) * 14);
		const pairScore = totalPairs > 0 ? Math.round((smoothPairs / totalPairs) * 86) : 76;
		let toneFitPenalty = 0;
		if (arcStyle === 'midnight_afterglow') {
			const brightCount = visualItems.filter((r) => r.item?.visualTone === 'vivid_bright').length;
			toneFitPenalty = Math.min(35, brightCount * 7);
		}
		visualCohesion = Math.min(
			100,
			Math.max(25, pairScore + coverageBonus - toneClashCount * 5 - toneFitPenalty)
		);
		if (toneClashCount > 0) {
			findings.push(
				`${toneClashCount} abrupt luminance/tone jump${toneClashCount > 1 ? 's' : ''} between adjacent tracks — smooth sequence or swap outlier`
			);
		}
	} else {
		findings.push('Visual cinematography coverage low — run deep signalstats pass on slots');
	}

	// 3. Energy arc & pacing flow
	let whiplashCount = 0;
	const energies = resolved.map((r) => (r.item ? itemEnergy(r.item) : 0.52));
	for (let i = 1; i < energies.length; i += 1) {
		if (Math.abs(energies[i]! - energies[i - 1]!) > 0.42) {
			whiplashCount += 1;
		}
	}
	let arcAlignment = 84;
	if (energies.length >= 3) {
		const first = energies[0]!;
		const last = energies[energies.length - 1]!;
		if (arcStyle === 'midnight_afterglow' && last > first + 0.15) {
			arcAlignment -= 14;
			findings.push('Afterglow arc rises at the close instead of settling — swap closer for a calmer landing');
		} else if (arcStyle === 'movie_night_preshow' && last < first - 0.15) {
			arcAlignment -= 12;
			findings.push('Pre-show energy dips before curtain — lift closing slot for stronger feature handoff');
		}
	}
	const energyArcFlow = Math.max(35, Math.min(100, arcAlignment - whiplashCount * 10));
	if (whiplashCount > 0) {
		findings.push(`${whiplashCount} sharp energy whiplash jump${whiplashCount > 1 ? 's' : ''} across transitions`);
	}

	// 4. Play-history freshness
	const freshCount = resolved.filter(
		(r) =>
			r.slot.neverAired ||
			(r.slot.daysSinceLastAired !== null && r.slot.daysSinceLastAired >= restedMinDays)
	).length;
	const heavyRotationCount = resolved.filter(
		(r) => !r.slot.neverAired && r.slot.airingCount >= 3
	).length;
	const freshnessScore = Math.max(
		25,
		Math.min(100, Math.round((freshCount / resolved.length) * 100) - heavyRotationCount * 8)
	);
	if (heavyRotationCount > 0) {
		findings.push(
			`${heavyRotationCount} slot${heavyRotationCount > 1 ? 's have' : ' has'} 3+ prior airings — fresh challengers can raise premiere ratio`
		);
	}

	// 5. Loudness cohesion (LUFS spread)
	const lufsValues = resolved
		.map((r) => r.item?.integratedLufs ?? r.slot.integratedLufs)
		.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	let loudnessCohesion = 78;
	if (lufsValues.length >= 2) {
		const spread = Math.max(...lufsValues) - Math.min(...lufsValues);
		if (spread <= 4.5) loudnessCohesion = 96;
		else if (spread <= 7) loudnessCohesion = 84;
		else if (spread <= 10) loudnessCohesion = 72;
		else {
			loudnessCohesion = 56;
			findings.push(`Loudness spread ${spread.toFixed(1)} LUFS across cues — consider tightening outlier or transition`);
		}
	}

	// 6. Runtime precision & artist diversity
	const totalSec = resolved.reduce((acc, r) => acc + (r.slot.durationSeconds || 180), 0);
	const runtimeDiffMin = Math.abs(totalSec - targetSeconds) / 60;
	const uniqueArtists = new Set(resolved.map((r) => r.slot.creatorName.trim().toLowerCase())).size;
	const diversityRatio = uniqueArtists / resolved.length;
	const runtimeScore = Math.max(40, Math.round(100 - runtimeDiffMin * 7));
	if (totalSec < targetSeconds - 180) {
		findings.push(
			`Runtime ${(totalSec / 60).toFixed(1)}m is short of ${Math.round(targetSeconds / 60)}m target — room to add a fresh piece`
		);
	} else if (totalSec > targetSeconds + 300) {
		findings.push(
			`Runtime ${(totalSec / 60).toFixed(1)}m runs long vs ${Math.round(targetSeconds / 60)}m target`
		);
	}
	const runtimeAndDiversity = Math.round(runtimeScore * 0.55 + diversityRatio * 100 * 0.45);

	const overall = Math.round(
		conceptFit * 0.36 +
			visualCohesion * 0.18 +
			energyArcFlow * 0.16 +
			freshnessScore * 0.14 +
			loudnessCohesion * 0.08 +
			runtimeAndDiversity * 0.08
	);

	// Identify weakest slots sorted ascending by combined slot utility
	const slotHealth = resolved.map((r, idx) => {
		let utility = r.score;
		if (!r.slot.neverAired && r.slot.airingCount >= 3) utility -= 12;
		if (arcStyle === 'midnight_afterglow' && r.item?.visualTone === 'vivid_bright') utility -= 10;
		if (arcStyle === 'narrative_feature_companion' && (r.item?.narrativeWeight ?? 0) < 0.35) utility -= 8;
		return { idx, utility };
	});
	slotHealth.sort((a, b) => a.utility - b.utility);

	return {
		overall: Math.max(0, Math.min(100, overall)),
		conceptFit,
		visualCohesion,
		energyArcFlow,
		freshnessScore,
		loudnessCohesion,
		runtimeAndDiversity,
		critiqueFindings:
			findings.length > 0
				? findings
				: ['Lineup shows strong concept alignment, freshness, and visual continuity'],
		weakestSlotIndices: slotHealth.slice(0, 4).map((s) => s.idx)
	};
}

/**
 * Selects a strictly disjoint wave of brand-new untouched challenger clips
 * that have NOT appeared in the current lineup OR in any earlier review round.
 */
export function selectFreshChallengers(
	store: ContextualCatalogStore,
	currentIds: Set<string>,
	alreadyEvaluatedIds: Set<string>,
	req: ConceptDraftRequest,
	waveSize: number,
	round: RefinementRoundNumber
): ContextualCatalogItem[] {
	const excludeIds = new Set(req.excludeCatalogIds ?? []);
	const excludeDids = new Set(req.excludeContentDids ?? []);
	const excludeTitles = new Set((req.excludeTitles ?? []).map((t) => t.trim().toLowerCase()));
	const excludeArtists = new Set((req.excludeArtists ?? []).map((a) => a.trim().toLowerCase()));

	const currentArtists = new Set<string>();
	const currentTitles = new Set<string>();
	const currentTones = new Map<string, number>();
	for (const item of store.items) {
		if (item.localCatalogId && currentIds.has(item.localCatalogId)) {
			currentArtists.add(item.creatorName.trim().toLowerCase());
			currentTitles.add(item.title.trim().toLowerCase());
			if (item.visualTone) {
				currentTones.set(item.visualTone, (currentTones.get(item.visualTone) ?? 0) + 1);
			}
		}
	}
	let dominantTone: string | null = null;
	let topToneCount = 0;
	for (const [tone, count] of currentTones.entries()) {
		if (count > topToneCount) {
			dominantTone = tone;
			topToneCount = count;
		}
	}

	const pool = store.items.filter((item) => {
		if (item.kind !== 'clip') return false;
		if (item.availability !== 'local_ready' || !item.localCatalogId) return false;
		if (item.safetyStatus === 'blocked' || item.reviewDecision === 'held' || item.reviewDecision === 'rejected') return false;
		if (currentIds.has(item.localCatalogId)) return false;
		if (alreadyEvaluatedIds.has(item.localCatalogId)) return false;
		if (excludeIds.has(item.localCatalogId)) return false;
		if (item.contentDid && excludeDids.has(item.contentDid)) return false;
		const normTitle = item.title.trim().toLowerCase();
		if (excludeTitles.has(normTitle) || currentTitles.has(normTitle)) return false;
		if (excludeArtists.has(item.creatorName.trim().toLowerCase())) return false;
		if (
			typeof req.minDurationSeconds === 'number' &&
			item.durationSeconds !== null &&
			item.durationSeconds < req.minDurationSeconds
		) {
			return false;
		}
		if (
			typeof req.maxDurationSeconds === 'number' &&
			item.durationSeconds !== null &&
			item.durationSeconds > req.maxDurationSeconds
		) {
			return false;
		}
		return true;
	});

	const scored = pool.map((item) => {
		const base = scoreItemForConcept(item, req, round);
		let discoveryBonus = 0;
		const artistLower = item.creatorName.trim().toLowerCase();
		if (!currentArtists.has(artistLower)) {
			discoveryBonus += round === 2 ? 12 : 6;
		}
		if (round === 1) {
			// Wave 1: highest concept-fit + visual discovery candidates
			if ((item.visualAnalysisVersion ?? 0) < 2) discoveryBonus += 4;
		} else if (round === 2) {
			// Wave 2: fresh/never-aired, rested, and narrative/cinematic depth
			if (item.neverAired) discoveryBonus += 12;
			if (item.narrativeWeight >= 0.55) discoveryBonus += 10;
		} else {
			// Wave 3: visual/tonal harmony, smooth cadences & wildcard gems
			if (dominantTone && item.visualTone === dominantTone) discoveryBonus += 10;
			if (item.endingCadence === 'soft_fade' || item.endingCadence === 'dramatic_tail') {
				discoveryBonus += 6;
			}
			if (item.isPremiere || item.isFavorite) discoveryBonus += 8;
		}
		return { item, rankScore: base.score + discoveryBonus };
	});

	scored.sort((a, b) => {
		if (b.rankScore !== a.rankScore) return b.rankScore - a.rankScore;
		if (a.item.neverAired !== b.item.neverAired) return Number(b.item.neverAired) - Number(a.item.neverAired);
		return a.item.title.localeCompare(b.item.title);
	});

	// Pick diverse wave (at most 1 per artist per wave so each round surfaces fresh voices)
	const picked: ContextualCatalogItem[] = [];
	const waveArtists = new Set<string>();
	for (const entry of scored) {
		if (picked.length >= waveSize) break;
		const aKey = entry.item.creatorName.trim().toLowerCase();
		if (waveArtists.has(aKey)) continue;
		picked.push(entry.item);
		waveArtists.add(aKey);
	}
	if (picked.length < waveSize) {
		for (const entry of scored) {
			if (picked.length >= waveSize) break;
			if (!picked.includes(entry.item)) picked.push(entry.item);
		}
	}
	return picked;
}

function sequenceItemsForArc(
	items: Array<{ item: ContextualCatalogItem; score: number; reasons: string[] }>,
	arcStyle: ConceptArcStyle
): Array<{
	entry: { item: ContextualCatalogItem; score: number; reasons: string[] };
	beat: DraftedTrackSlot['beat'];
}> {
	if (items.length <= 1) {
		return items.map((entry) => ({ entry, beat: 'opener' as const }));
	}
	const pool = [...items];
	const takeBest = (fn: (e: { item: ContextualCatalogItem; score: number }) => number) => {
		let bestIdx = 0;
		let bestVal = -Infinity;
		for (let i = 0; i < pool.length; i += 1) {
			const v = fn(pool[i]!);
			if (v > bestVal) {
				bestVal = v;
				bestIdx = i;
			}
		}
		return pool.splice(bestIdx, 1)[0]!;
	};

	const opener = takeBest(({ item, score }) => {
		const e = itemEnergy(item);
		let s = score * 0.4;
		if (arcStyle === 'movie_night_preshow') {
			if (item.format === 'trailer' || item.moods.includes('cinematic')) s += 32;
			s += (1 - Math.abs(e - 0.55)) * 18;
		} else if (arcStyle === 'narrative_feature_companion') {
			if (item.narrativeWeight >= 0.7 || item.format === 'short_film') s += 26;
			s += (1 - Math.abs(e - 0.5)) * 16;
		} else if (arcStyle === 'midnight_afterglow') {
			s += (1 - e) * 24;
			if (item.visualTone === 'noir_dark' || item.visualTone === 'moody_twilight') s += 10;
		} else {
			s += (1 - Math.abs(e - 0.62)) * 20;
		}
		if (item.openingCadence === 'cold_open' || item.openingCadence === 'ambient_build') s += 9;
		return s;
	});

	const closer = takeBest(({ item, score }) => {
		const e = itemEnergy(item);
		let s = score * 0.35;
		if (item.endingCadence === 'soft_fade' || item.endingCadence === 'dramatic_tail') s += 18;
		if (arcStyle === 'midnight_afterglow' || arcStyle === 'narrative_feature_companion') {
			s += (1 - e) * 26;
			if (item.visualPacing === 'contemplative' || item.visualTone === 'noir_dark') s += 10;
		} else if (arcStyle === 'movie_night_preshow') {
			s += e * 24;
			if (item.moods.includes('cinematic') || item.moods.includes('dramatic')) s += 12;
		} else {
			s += (1 - Math.abs(e - 0.52)) * 16;
		}
		return s;
	});

	pool.sort((a, b) => {
		const ea = itemEnergy(a.item);
		const eb = itemEnergy(b.item);
		if (arcStyle === 'midnight_afterglow') return eb - ea;
		return ea - eb;
	});

	let middle = pool;
	if (
		(arcStyle === 'narrative_feature_companion' || arcStyle === 'balanced_journey') &&
		middle.length >= 4
	) {
		const ascending: typeof middle = [];
		const descending: typeof middle = [];
		middle.forEach((entry, idx) => {
			if (idx % 3 === 2) descending.unshift(entry);
			else ascending.push(entry);
		});
		middle = [...ascending, ...descending];
	}

	const ordered = [opener, ...middle, closer];
	for (let i = 1; i < ordered.length - 1; i += 1) {
		const prevArtist = ordered[i - 1]!.item.creatorName.trim().toLowerCase();
		const curArtist = ordered[i]!.item.creatorName.trim().toLowerCase();
		if (prevArtist && curArtist === prevArtist) {
			const swapIdx = ordered.findIndex(
				(cand, j) =>
					j > i &&
					j < ordered.length - 1 &&
					cand.item.creatorName.trim().toLowerCase() !== prevArtist
			);
			if (swapIdx > 0) {
				[ordered[i], ordered[swapIdx]] = [ordered[swapIdx]!, ordered[i]!];
			}
		}
	}

	return ordered.map((entry, idx) => {
		let beat: DraftedTrackSlot['beat'] = 'build';
		if (idx === 0) beat = 'opener';
		else if (idx === ordered.length - 1) beat = 'closer';
		else if (idx === Math.floor(ordered.length * 0.55)) beat = 'centerpiece';
		else if (idx >= Math.floor(ordered.length * 0.72)) beat = 'climax';
		else if (idx % 2 === 0) beat = 'contrast';
		return { entry, beat };
	});
}

function buildEnrichedRationale(
	item: ContextualCatalogItem,
	beat: DraftedTrackSlot['beat'],
	reasons: string[]
): string {
	const beatLabel: Record<DraftedTrackSlot['beat'], string> = {
		opener: 'Opener',
		build: 'Momentum build',
		centerpiece: 'Narrative centerpiece',
		contrast: 'Texture shift',
		climax: 'Peak climax',
		closer: 'Closing landing'
	};
	const parts: string[] = [beatLabel[beat]];
	if (item.visualTone) parts.push(item.visualTone.replace(/_/gu, ' '));
	if (item.visualPacing) parts.push(`${item.visualPacing} pacing`);
	for (const r of reasons) {
		if (!parts.some((p) => p.toLowerCase() === r.toLowerCase()) && parts.length < 5) {
			parts.push(r);
		}
	}
	if (typeof item.integratedLufs === 'number' && parts.length < 5) {
		parts.push(`${item.integratedLufs.toFixed(1)} LUFS`);
	}
	return parts.join(' · ');
}

function materializeSlots(
	items: ContextualCatalogItem[],
	req: ConceptDraftRequest
): { slots: DraftedTrackSlot[]; rationaleByClipId: Record<string, string> } {
	const arcStyle: ConceptArcStyle = req.arcStyle ?? 'balanced_journey';
	const scored = items.map((item) => ({ item, ...scoreItemForConcept(item, req) }));
	const sequenced = sequenceItemsForArc(scored, arcStyle);
	const rationaleByClipId: Record<string, string> = {};
	const slots: DraftedTrackSlot[] = sequenced.map(({ entry, beat }, idx) => {
		const dur =
			entry.item.durationSeconds && entry.item.durationSeconds > 0
				? entry.item.durationSeconds
				: 180;
		const rationale = buildEnrichedRationale(entry.item, beat, entry.reasons);
		rationaleByClipId[entry.item.localCatalogId!] = rationale;
		return {
			slot: idx + 1,
			beat,
			localCatalogId: entry.item.localCatalogId!,
			contentDid: entry.item.contentDid,
			title: entry.item.title,
			creatorName: entry.item.creatorName,
			durationSeconds: dur,
			format: entry.item.format,
			energyBand: entry.item.energyBand,
			bpm: entry.item.bpm,
			integratedLufs: entry.item.integratedLufs ?? null,
			visualTone: entry.item.visualTone ?? null,
			visualPacing: entry.item.visualPacing ?? null,
			dominantPalette: entry.item.dominantPalette ?? null,
			airingCount: entry.item.airingCount,
			neverAired: entry.item.neverAired,
			daysSinceLastAired: entry.item.daysSinceLastAired,
			score: entry.score,
			rationale
		};
	});
	return { slots, rationaleByClipId };
}

/**
 * Executes one complete critique & fresh-challenger refinement round (1, 2, or 3).
 * Always evaluates every fresh challenger, accepts strictly improving swaps
 * (or runtime gap fills), re-sequences the arc, and produces full audit traces.
 */
export function executeRefinementRound(
	input: ExecuteRefinementRoundInput
): ExecuteRefinementRoundResult {
	const { round, currentSlots, store, freshChallengers, req } = input;
	const itemsById = new Map<string, ContextualCatalogItem>();
	for (const item of store.items) {
		if (item.localCatalogId) itemsById.set(item.localCatalogId, item);
	}

	const scoreBefore = scoreCompilationLineup(currentSlots, itemsById, req);
	const targetSeconds = Math.max(10, Math.min(120, Math.round(req.targetMinutes ?? 30))) * 60;
	const maxPerArtist = Math.max(1, Math.min(3, req.maxPerArtist ?? 1));

	// Working item list (only local items that resolve in catalog)
	const workingItems: ContextualCatalogItem[] = currentSlots
		.map((s) => itemsById.get(s.localCatalogId))
		.filter((it): it is ContextualCatalogItem => Boolean(it));

	const swaps: RefinementSwapRecord[] = [];
	const reviewEvents: RoundReviewEvent[] = [];
	const swappedInIds = new Set<string>();
	const swappedOutIds = new Set<string>();

	const initialMat = materializeSlots(workingItems, req);
	let currentScore = scoreCompilationLineup(initialMat.slots, itemsById, req);

	const countArtist = (items: ContextualCatalogItem[], artistLower: string) =>
		items.filter((it) => it.creatorName.trim().toLowerCase() === artistLower).length;

	// Rank challengers for this round
	const rankedChallengers = freshChallengers
		.map((item) => ({ item, ...scoreItemForConcept(item, req, round) }))
		.sort((a, b) => b.score - a.score);

	const maxSwapsThisRound = round === 1 ? 3 : 2;

	for (const cand of rankedChallengers) {
		if (swaps.length >= maxSwapsThisRound) break;
		const candId = cand.item.localCatalogId;
		if (!candId) continue;
		if (workingItems.some((it) => it.localCatalogId === candId)) continue;
		const candTitleLower = cand.item.title.trim().toLowerCase();
		if (workingItems.some((it) => it.title.trim().toLowerCase() === candTitleLower)) continue;
		const candArtistLower = cand.item.creatorName.trim().toLowerCase();

		// Case A: Runtime is short — test adding challenger directly
		const curTotalSec = workingItems.reduce((acc, it) => acc + (it.durationSeconds || 180), 0);
		if (
			curTotalSec < targetSeconds - 150 &&
			curTotalSec + (cand.item.durationSeconds || 180) <= targetSeconds + 240 &&
			countArtist(workingItems, candArtistLower) < maxPerArtist
		) {
			const testItems = [...workingItems, cand.item];
			const testMat = materializeSlots(testItems, req);
			const testScore = scoreCompilationLineup(testMat.slots, itemsById, req);
			if (testScore.overall >= currentScore.overall) {
				workingItems.push(cand.item);
				swappedInIds.add(candId);
				swaps.push({
					slot: testItems.length,
					outId: '',
					outTitle: '(Runtime gap fill)',
					inId: candId,
					inTitle: cand.item.title,
					inCreator: cand.item.creatorName,
					reason: `Added to close runtime gap · ${cand.reasons.slice(0, 2).join(' · ') || 'Strong concept match'}`,
					scoreDelta: testScore.overall - currentScore.overall
				});
				currentScore = testScore;
				continue;
			}
		}

		// Case B: Test swapping against weakest / lowest-utility slots
		let bestSwap: {
			replaceIdx: number;
			outItem: ContextualCatalogItem;
			newItems: ContextualCatalogItem[];
			newMat: { slots: DraftedTrackSlot[]; rationaleByClipId: Record<string, string> };
			newScore: LineupScoreBreakdown;
			delta: number;
		} | null = null;

		for (let i = 0; i < workingItems.length; i += 1) {
			const outItem = workingItems[i]!;
			// Respect artist cap when replacing
			const remainingWithoutOut = workingItems.filter((_, idx) => idx !== i);
			if (countArtist(remainingWithoutOut, candArtistLower) >= maxPerArtist) continue;
			// Avoid breaking runtime bounds wildly
			const nextSec =
				remainingWithoutOut.reduce((acc, it) => acc + (it.durationSeconds || 180), 0) +
				(cand.item.durationSeconds || 180);
			if (nextSec < targetSeconds * 0.72 || nextSec > targetSeconds + 360) continue;

			const testItems = [...remainingWithoutOut, cand.item];
			const testMat = materializeSlots(testItems, req);
			const testScore = scoreCompilationLineup(testMat.slots, itemsById, req);
			const outItemScore = scoreItemForConcept(outItem, req, round).score;
			const delta = testScore.overall - currentScore.overall;

			// Accept if overall lineup score strictly improves, ties while lifting item score >= 4,
			// or breaks out of a weak local minimum when the challenger decisively outscores the slot (+18).
			const itemGain = cand.score - outItemScore;
			const improves =
				delta >= 1 ||
				(delta === 0 && itemGain >= 4) ||
				(delta >= -3 && itemGain >= 18);
			if (
				improves &&
				(!bestSwap ||
					delta > bestSwap.delta ||
					(delta === bestSwap.delta && itemGain > cand.score - scoreItemForConcept(bestSwap.outItem, req, round).score))
			) {
				bestSwap = {
					replaceIdx: i,
					outItem,
					newItems: testItems,
					newMat: testMat,
					newScore: testScore,
					delta
				};
			}
		}

		if (bestSwap) {
			workingItems.splice(0, workingItems.length, ...bestSwap.newItems);
			swappedInIds.add(candId);
			if (bestSwap.outItem.localCatalogId) swappedOutIds.add(bestSwap.outItem.localCatalogId);
			swaps.push({
				slot: bestSwap.replaceIdx + 1,
				outId: bestSwap.outItem.localCatalogId ?? '',
				outTitle: bestSwap.outItem.title,
				inId: candId,
				inTitle: cand.item.title,
				inCreator: cand.item.creatorName,
				reason:
					cand.reasons.slice(0, 3).join(' · ') ||
					`Higher Round ${round} concept & cohesion fit`,
				scoreDelta: bestSwap.delta
			});
			currentScore = bestSwap.newScore;
		}
	}

	// Final canonical re-sequencing & rationale generation
	const finalMat = materializeSlots(workingItems, req);
	const scoreAfter = scoreCompilationLineup(finalMat.slots, itemsById, req);

	// Record review events for every fresh challenger AND every lineup member so the
	// Living Enriched Metadata Library cumulatively learns from every single round!
	const arcSuitability = req.arcStyle ? [req.arcStyle] : [];
	for (const cand of rankedChallengers) {
		const id = cand.item.localCatalogId!;
		const wasSwappedIn = swappedInIds.has(id);
		reviewEvents.push({
			localCatalogId: id,
			contentDid: cand.item.contentDid,
			sha256: cand.item.sha256,
			title: cand.item.title,
			creatorName: cand.item.creatorName,
			action: wasSwappedIn ? 'swapped_in' : 'evaluated',
			score: cand.score,
			note: wasSwappedIn
				? `Round ${round} challenger promoted into lineup (${cand.reasons.slice(0, 2).join(', ') || 'strong fit'})`
				: `Round ${round} fresh challenger evaluated (${cand.score}/100) for "${req.title || req.concept.slice(0, 48)}"`,
			editorialTags: cand.item.themes.slice(0, 4),
			suitability: wasSwappedIn ? arcSuitability : []
		});
	}
	for (const slot of finalMat.slots) {
		if (swappedInIds.has(slot.localCatalogId)) continue;
		const item = itemsById.get(slot.localCatalogId);
		reviewEvents.push({
			localCatalogId: slot.localCatalogId,
			contentDid: slot.contentDid,
			sha256: item?.sha256 ?? null,
			title: slot.title,
			creatorName: slot.creatorName,
			action: round === 3 ? 'selected' : 'kept',
			score: slot.score,
			note:
				round === 3
					? `Confirmed for Version 4 operator draft (Slot ${slot.slot} · ${slot.beat})`
					: `Held through Round ${round} critique (${slot.score}/100)`,
			suitability: arcSuitability
		});
	}
	for (const swap of swaps) {
		if (!swap.outId) continue;
		const outItem = itemsById.get(swap.outId);
		if (!outItem) continue;
		reviewEvents.push({
			localCatalogId: swap.outId,
			contentDid: outItem.contentDid,
			sha256: outItem.sha256,
			title: outItem.title,
			creatorName: outItem.creatorName,
			action: 'swapped_out',
			score: scoreItemForConcept(outItem, req, round).score,
			note: `Replaced in Round ${round} by "${swap.inTitle}" (${swap.reason})`
		});
	}

	const resultingVersion = (round + 1) as 2 | 3 | 4;
	const summary =
		swaps.length > 0
			? `Evaluated ${freshChallengers.length} fresh Wave-${round} clip${freshChallengers.length === 1 ? '' : 's'}, made ${swaps.length} upgrade${swaps.length === 1 ? '' : 's'} (score ${scoreBefore.overall} → ${scoreAfter.overall})`
			: `Evaluated ${freshChallengers.length} fresh Wave-${round} clip${freshChallengers.length === 1 ? '' : 's'}; current lineup held strongest (score ${scoreBefore.overall} → ${scoreAfter.overall})`;

	return {
		nextSlots: finalMat.slots,
		scoreBefore,
		scoreAfter,
		reviewEvents,
		rationaleByClipId: finalMat.rationaleByClipId,
		roundSummary: {
			round,
			resultingVersion,
			focus: ROUND_FOCUS[round],
			newChallengersEvaluated: freshChallengers.length,
			newChallengerTitles: freshChallengers.slice(0, 8).map((c) => c.title),
			clipsDeepAnalyzed: input.clipsDeepAnalyzed ?? 0,
			scoreBefore: scoreBefore.overall,
			scoreAfter: scoreAfter.overall,
			critiqueFindings: scoreBefore.critiqueFindings,
			swaps,
			summary
		}
	};
}
