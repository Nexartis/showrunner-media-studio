// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Server Orchestrator for Automated 3-Round Concept Refinement -> Version 4.
// Combines:
//   1. Real FFmpeg v2 pixel-level visual cinematography + audio intelligence
//   2. Cumulative Living Enriched Metadata Library (`enriched-metadata-library-v1.json`)
//   3. Three automated critique rounds, each bringing in a brand-new disjoint wave
//      of untouched catalog challengers:
//        Seed (V1) -> Round 1 (V2) -> Round 2 (V3) -> Round 3 (Version 4 Operator First Draft!)

import { createHash } from 'node:crypto';
import { closeSync, existsSync, openSync, readSync } from 'node:fs';
import { writeJsonAtomic } from './atomic-file';
import {
	analyzeMediaIntelligence,
	readCachedMediaIntelligence,
	type MediaIntelligenceRecord
} from './analysis/contextual-intelligence';
import {
	batchUpsertEnrichedMetadata,
	type EnrichedMetadataPatch
} from './enriched-metadata-store';
import { contextualCatalogPath } from './contextual-catalog';
import { formatDraftFreshness } from '../show-compiler/draft-freshness';
import { runBatchIsolated } from './resilience';
import {
	draftCompilationFromConcept,
	type ConceptDraftProposal,
	type ConceptDraftRequest,
	type ContextualCatalogItem,
	type ContextualCatalogStore,
	type DraftedTrackSlot,
	type RefinementRoundSummary,
	type RefinementTrace
} from '../show-compiler/concept-drafter';
import {
	executeRefinementRound,
	scoreCompilationLineup,
	scoreItemForConcept,
	selectFreshChallengers,
	type RefinementRoundNumber
} from '../show-compiler/iterative-refiner';

function sha256LocalFile(filePath: string): string {
	const hash = createHash('sha256');
	const fd = openSync(filePath, 'r');
	const chunk = Buffer.allocUnsafe(1024 * 1024);
	try {
		for (;;) {
			const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
			if (bytesRead === 0) break;
			hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest('hex');
}

function applyIntelligenceToCatalogItem(
	item: ContextualCatalogItem,
	record: MediaIntelligenceRecord
): void {
	item.integratedLufs = record.integratedLufs;
	item.bpm = record.bpm;
	item.energy = record.energy;
	item.energyBand = record.energyBand;
	item.openingCadence = record.openingCadence;
	item.endingCadence = record.endingCadence;
	item.recommendedExitTemplate = record.recommendedExitTemplate;
	item.visualAnalysisVersion = record.visualAnalysisVersion ?? 2;
	item.visualPacing = record.visualPacing ?? null;
	item.visualTone = record.visualTone ?? null;
	item.colorSaturation = record.colorSaturation ?? null;
	item.dominantPalette = record.dominantPalette ?? null;
	item.cutsPerMinute = record.cutsPerMinute ?? null;
	item.averageLuminance = record.averageLuminance ?? null;
	item.averageSaturation = record.averageSaturation ?? null;
	item.speechVsMusicHint = record.speechVsMusicHint ?? null;
	item.moods = [...new Set([...item.moods, ...record.moods])].sort();
	item.themes = [...new Set([...item.themes, ...record.themes])].sort();
	item.seasons = [...new Set([...item.seasons, ...record.seasons])].sort();
}

export interface RefineConceptToV4Options {
	outDir: string;
	artifactRoot: string;
	runtimeEnv?: Record<string, unknown>;
	store: ContextualCatalogStore;
	req: ConceptDraftRequest;
	/** Optional existing compilation clip IDs to start V1 from when polishing an existing show. */
	seedClipIds?: string[];
	seedCompId?: string;
	/** Reload local catalog items for final contextual-catalog-v1.json refresh. */
	reloadLocalCatalogItems?: () => Promise<Array<Record<string, any>>>;
	/** Fresh challengers evaluated per round (default 7 -> ~21 brand-new clips across 3 rounds). */
	challengersPerRound?: number;
	/** Max clips to run FFmpeg v2 analysis on per round (default 10). */
	maxAnalyzePerRound?: number;
	/** Disable FFmpeg execution (used in fast unit tests). */
	skipFfmpeg?: boolean;
}

export interface RefineConceptToV4Result {
	proposal: ConceptDraftProposal;
	refinementTrace: RefinementTrace;
	enrichedLibraryStats: {
		totalEntries: number;
		withVisualAnalysis: number;
		writesThisRun: number;
	};
}

/**
 * Runs the complete Seed (V1) -> Round 1 (V2) -> Round 2 (V3) -> Round 3 (Version 4)
 * refinement loop with real FFmpeg v2 pixel-level visual cinematography analysis,
 * disjoint fresh-content waves on every round, and cumulative Living Metadata Library writes.
 */
export async function refineConceptToV4(
	options: RefineConceptToV4Options
): Promise<RefineConceptToV4Result> {
	const { outDir, artifactRoot, store, req } = options;
	const challengersPerRound = Math.max(3, Math.min(12, options.challengersPerRound ?? 7));
	const maxAnalyzePerRound = Math.max(2, Math.min(20, options.maxAnalyzePerRound ?? 10));

	const itemsById = new Map<string, ContextualCatalogItem>();
	for (const item of store.items) {
		if (item.localCatalogId) itemsById.set(item.localCatalogId, item);
	}

	// Seed V1: either from an existing compilation's clipIds OR from draftCompilationFromConcept
	const baseProposal = draftCompilationFromConcept(store, req);
	let currentSlots: DraftedTrackSlot[] = baseProposal.slots;

	if (Array.isArray(options.seedClipIds) && options.seedClipIds.length > 0) {
		const seeded: DraftedTrackSlot[] = [];
		const seen = new Set<string>();
		for (const id of options.seedClipIds) {
			if (seen.has(id)) continue;
			const item = itemsById.get(id);
			if (!item || !item.localCatalogId) continue;
			seen.add(id);
			const sc = scoreItemForConcept(item, req);
			seeded.push({
				slot: seeded.length + 1,
				beat: seeded.length === 0 ? 'opener' : 'build',
				localCatalogId: item.localCatalogId,
				contentDid: item.contentDid,
				title: item.title,
				creatorName: item.creatorName,
				durationSeconds: item.durationSeconds && item.durationSeconds > 0 ? item.durationSeconds : 180,
				format: item.format,
				energyBand: item.energyBand,
				bpm: item.bpm,
				integratedLufs: item.integratedLufs ?? null,
				visualTone: item.visualTone ?? null,
				visualPacing: item.visualPacing ?? null,
				dominantPalette: item.dominantPalette ?? null,
				airingCount: item.airingCount,
				neverAired: item.neverAired,
				daysSinceLastAired: item.daysSinceLastAired,
				score: sc.score,
				rationale: sc.reasons.slice(0, 3).join(' · ') || 'Seed track'
			});
		}
		if (seeded.length > 0) {
			currentSlots = seeded;
		}
	}

	const initialScore = scoreCompilationLineup(currentSlots, itemsById, req).overall;
	const alreadyEvaluatedIds = new Set<string>(currentSlots.map((s) => s.localCatalogId));

	let totalClipsAnalyzed = 0;
	let totalNewChallengersEvaluated = 0;
	let totalEnrichedWrites = 0;
	let lastLibraryStats = { totalEntries: 0, withVisualAnalysis: 0 };
	const rounds: RefinementRoundSummary[] = [];
	let latestRationaleByClipId: Record<string, string> = baseProposal.concept.rationaleByClipId ?? {};

	// Helper: deep-analyze any clips missing v2 visual cinematography and persist into living library
	const deepAnalyzeBatch = async (
		targets: ContextualCatalogItem[]
	): Promise<{ analyzedCount: number; writes: number }> => {
		if (options.skipFfmpeg || targets.length === 0) return { analyzedCount: 0, writes: 0 };
		const needAnalysis: Array<{ item: ContextualCatalogItem; sha: string }> = [];
		const cacheHitsToEnrich: Array<{
			item: ContextualCatalogItem;
			sha: string;
			record: MediaIntelligenceRecord;
		}> = [];

		for (const item of targets) {
			if (!item.localPath || !existsSync(item.localPath)) continue;
			let sha = item.sha256;
			if (!sha || !/^[a-f0-9]{64}$/u.test(sha)) {
				try {
					sha = sha256LocalFile(item.localPath);
					item.sha256 = sha;
				} catch {
					continue;
				}
			}
			const cached = await readCachedMediaIntelligence(artifactRoot, sha);
			if (cached && (cached.visualAnalysisVersion ?? 0) >= 2) {
				applyIntelligenceToCatalogItem(item, cached);
				if ((item.enrichmentCount ?? 0) === 0) {
					cacheHitsToEnrich.push({ item, sha, record: cached });
				}
				continue;
			}
			if (needAnalysis.length < maxAnalyzePerRound) {
				needAnalysis.push({ item, sha });
			}
		}

		const patches: EnrichedMetadataPatch[] = [];
		for (const hit of cacheHitsToEnrich) {
			patches.push({
				sha256: hit.sha,
				contentDid: hit.item.contentDid,
				localCatalogId: hit.item.localCatalogId,
				title: hit.item.title,
				creatorName: hit.item.creatorName,
				intelligence: hit.record,
				formatHint: hit.item.format
			});
		}

		let analyzedCount = 0;
		if (needAnalysis.length > 0) {
			const results = await runBatchIsolated(
				needAnalysis,
				async ({ item, sha }) => {
					const record = await analyzeMediaIntelligence({
						filePath: item.localPath!,
						sha256: sha,
						durationSeconds: item.durationSeconds || 180,
						artifactRoot,
						hasAudio: item.hasAudio !== false,
						deepVisual: true,
						metadataText: `${item.title} ${item.description} ${item.genre} ${item.tags.join(' ')}`
					});
					return { item, sha, record };
				},
				{ concurrency: 3 }
			);
			for (const res of results) {
				if (!res.ok) continue;
				const { item, sha, record } = res.value;
				applyIntelligenceToCatalogItem(item, record);
				analyzedCount += 1;
				patches.push({
					sha256: sha,
					contentDid: item.contentDid,
					localCatalogId: item.localCatalogId,
					title: item.title,
					creatorName: item.creatorName,
					intelligence: record,
					formatHint: item.format
				});
			}
		}

		let writes = 0;
		if (patches.length > 0) {
			const upsert = await batchUpsertEnrichedMetadata(outDir, patches);
			writes = upsert.updatedCount;
			lastLibraryStats = {
				totalEntries: upsert.library.totalEntries,
				withVisualAnalysis: upsert.library.withVisualAnalysis
			};
		}
		return { analyzedCount, writes };
	};

	// Execute all 3 rounds sequentially -> V2 -> V3 -> Version 4!
	for (const roundNum of [1, 2, 3] as RefinementRoundNumber[]) {
		const currentIds = new Set(currentSlots.map((s) => s.localCatalogId));
		const freshChallengers = selectFreshChallengers(
			store,
			currentIds,
			alreadyEvaluatedIds,
			req,
			challengersPerRound,
			roundNum
		);
		for (const c of freshChallengers) {
			if (c.localCatalogId) alreadyEvaluatedIds.add(c.localCatalogId);
		}
		totalNewChallengersEvaluated += freshChallengers.length;

		// Deep-analyze current slots (on Round 1) + this round's fresh challenger wave!
		const currentItems = currentSlots
			.map((s) => itemsById.get(s.localCatalogId))
			.filter((it): it is ContextualCatalogItem => Boolean(it));
		const analysisTargets =
			roundNum === 1 ? [...currentItems, ...freshChallengers] : freshChallengers;

		const { analyzedCount, writes } = await deepAnalyzeBatch(analysisTargets);
		totalClipsAnalyzed += analyzedCount;
		totalEnrichedWrites += writes;

		// Execute pure critique + swap + arc re-sequencing for this round
		const roundResult = executeRefinementRound({
			round: roundNum,
			currentSlots,
			store,
			freshChallengers,
			req,
			clipsDeepAnalyzed: analyzedCount
		});

		currentSlots = roundResult.nextSlots;
		latestRationaleByClipId = roundResult.rationaleByClipId;
		rounds.push(roundResult.roundSummary);

		// Persist every round's review evaluations & editorial suitability into Living Metadata Library
		const reviewPatches: EnrichedMetadataPatch[] = roundResult.reviewEvents.map((ev) => ({
			sha256: ev.sha256,
			contentDid: ev.contentDid,
			localCatalogId: ev.localCatalogId,
			title: ev.title,
			creatorName: ev.creatorName,
			editorialTags: ev.editorialTags,
			suitability: ev.suitability,
			reviewEvent: {
				compId: options.seedCompId,
				concept: req.title || req.concept.slice(0, 100),
				round: roundNum,
				action: ev.action,
				score: ev.score,
				note: ev.note
			}
		}));
		if (reviewPatches.length > 0) {
			const reviewUpsert = await batchUpsertEnrichedMetadata(outDir, reviewPatches);
			totalEnrichedWrites += reviewUpsert.updatedCount;
			lastLibraryStats = {
				totalEntries: reviewUpsert.library.totalEntries,
				withVisualAnalysis: reviewUpsert.library.withVisualAnalysis
			};
		}
	}

	const finalScoreBreakdown = scoreCompilationLineup(currentSlots, itemsById, req);
	const refinementTrace: RefinementTrace = {
		version: 4,
		roundsCompleted: 3,
		...(options.seedCompId ? { startedFromCompId: options.seedCompId } : {}),
		initialScore,
		finalScore: finalScoreBreakdown.overall,
		totalClipsAnalyzed,
		totalNewChallengersEvaluated,
		enrichedMetadataWrites: totalEnrichedWrites,
		completedAt: new Date().toISOString(),
		rounds
	};

	const estimatedSeconds = Math.round(
		currentSlots.reduce((acc, s) => acc + s.durationSeconds, 0)
	);
	const finalItems = currentSlots
		.map((s) => itemsById.get(s.localCatalogId))
		.filter((it): it is ContextualCatalogItem => Boolean(it));
	const energies = finalItems
		.map((i) => i.energy)
		.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	const bpms = finalItems
		.map((i) => i.bpm)
		.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
	const restedMinDays = Math.max(7, req.restedMinDays ?? 30);
	const uniqueArtists = new Set(currentSlots.map((s) => s.creatorName.trim().toLowerCase())).size;
	const neverAiredCount = currentSlots.filter((s) => s.neverAired).length;
	const restedCount = currentSlots.filter(
		(s) => !s.neverAired && s.daysSinceLastAired !== null && s.daysSinceLastAired >= restedMinDays
	).length;
	const narrativeCount = currentSlots.filter((s) =>
		['short_film', 'narrative', 'trailer', 'documentary', 'spoken_word'].includes(s.format)
	).length;
	const totalSwaps = rounds.reduce((acc, r) => acc + r.swaps.length, 0);

	// Refresh remote recommendations excluding final chosen titles
	const chosenTitles = new Set(currentSlots.map((s) => s.title.trim().toLowerCase()));
	const remoteRecommendations = baseProposal.remoteRecommendations.filter(
		(r) => !chosenTitles.has(r.title.trim().toLowerCase())
	);

	const curatorialNotes = [
		`V4 after 3 review rounds (${initialScore} → ${finalScoreBreakdown.overall}/100 · ${totalNewChallengersEvaluated} fresh challengers · ${totalSwaps} upgrade${totalSwaps === 1 ? '' : 's'})`,
		`${currentSlots.length} tracks (${Math.floor(estimatedSeconds / 60)}m ${estimatedSeconds % 60}s) across ${uniqueArtists} unique creators`,
		formatDraftFreshness(currentSlots, restedMinDays),
		totalClipsAnalyzed > 0 ? `${totalClipsAnalyzed} clips deep-analyzed (v2 visual)` : null
	]
		.filter(Boolean)
		.join(' · ');

	const proposal: ConceptDraftProposal = {
		...baseProposal,
		title: req.title?.trim() || baseProposal.title,
		estimatedMinutes: Math.round((estimatedSeconds / 60) * 10) / 10,
		estimatedSeconds,
		slots: currentSlots,
		remoteRecommendations,
		concept: {
			...baseProposal.concept,
			curatorialNotes,
			rationaleByClipId: latestRationaleByClipId,
			remotePending: remoteRecommendations.map((r) => ({
				contentDid: r.contentDid,
				...(r.mediaDid ? { mediaDid: r.mediaDid } : {}),
				title: r.title,
				creatorName: r.creatorName,
				...(r.sourceBaseUrl ? { sourceBaseUrl: r.sourceBaseUrl } : {}),
				...(r.sourceName ? { sourceName: r.sourceName } : {}),
				...(r.sourceType ? { sourceType: r.sourceType } : {}),
				...(r.kind ? { kind: r.kind } : {}),
				...(r.durationSeconds ? { durationSeconds: r.durationSeconds } : {}),
				...(r.rationale ? { rationale: r.rationale } : {})
			})),
			refinementTrace,
			draftedBy: req.draftedBy || 'Concept Architect · 3-Round V4 Refiner',
			draftedAt: refinementTrace.completedAt
		},
		stats: {
			trackCount: currentSlots.length,
			uniqueArtists,
			neverAiredCount,
			restedCount,
			narrativeCount,
			averageEnergy:
				energies.length > 0
					? Math.round((energies.reduce((a, b) => a + b, 0) / energies.length) * 100) / 100
					: null,
			averageBpm:
				bpms.length > 0 ? Math.round(bpms.reduce((a, b) => a + b, 0) / bpms.length) : null,
			candidatePoolSize: baseProposal.stats.candidatePoolSize
		}
	};

	// Persist updated visual signals & enriched library counts into contextual-catalog-v1.json
	// without losing remote items already indexed in the unified store.
	if (totalClipsAnalyzed > 0 || totalEnrichedWrites > 0) {
		try {
			store.totals.withIntelligence = store.items.filter(
				(i) => i.energy !== null || i.bpm !== null
			).length;
			store.totals.withVisualAnalysis = store.items.filter(
				(i) => (i.visualAnalysisVersion ?? 0) >= 2
			).length;
			store.totals.enrichedLibraryCount = Math.max(
				store.totals.enrichedLibraryCount ?? 0,
				lastLibraryStats.totalEntries
			);
			await writeJsonAtomic(contextualCatalogPath(outDir), store);
		} catch {
			// Non-fatal: enriched-metadata-library-v1.json is already durably saved
		}
	}

	return {
		proposal,
		refinementTrace,
		enrichedLibraryStats: {
			totalEntries: lastLibraryStats.totalEntries,
			withVisualAnalysis: lastLibraryStats.withVisualAnalysis,
			writesThisRun: totalEnrichedWrites
		}
	};
}
