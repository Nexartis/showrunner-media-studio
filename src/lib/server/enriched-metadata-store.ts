// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Living Enriched Metadata Library.
// Cumulative, never-destructive local store (`enriched-metadata-library-v1.json`)
// that grows richer every time a video is analyzed, reviewed in a compilation
// round, researched in SIGNAL, or annotated by an operator or AI Co-Drive agent.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { areWebvhDidsEquivalent } from '../did/ocme-did';
import { writeJsonAtomic } from './atomic-file';
import type {
	ColorSaturation,
	DominantPalette,
	MediaIntelligenceRecord,
	SpeechVsMusicHint,
	VisualPacing,
	VisualTone
} from './analysis/contextual-intelligence';
import type { NarrativeFormat } from '../show-compiler/concept-drafter';

export const ENRICHED_METADATA_SCHEMA = 'aimvs-enriched-metadata-library/v1' as const;

export interface ClipReviewTraceEntry {
	reviewedAt: string;
	compId?: string;
	concept?: string;
	round: number;
	action: 'evaluated' | 'selected' | 'kept' | 'swapped_in' | 'swapped_out';
	score?: number;
	note: string;
}

export interface EnrichedClipMetadata {
	/** Canonical key: `sha:<sha256>` or `did:<contentDid>` or `local:<id>`. */
	key: string;
	sha256: string | null;
	contentDid: string | null;
	localCatalogId: string | null;
	title: string;
	creatorName: string;
	/** Visual cinematography & deep audio intelligence signals. */
	visualAnalysisVersion: number;
	sceneCutCount: number | null;
	cutsPerMinute: number | null;
	averageLuminance: number | null;
	averageSaturation: number | null;
	averageMotionDelta: number | null;
	visualPacing: VisualPacing | null;
	visualTone: VisualTone | null;
	colorSaturation: ColorSaturation | null;
	dominantPalette: DominantPalette | null;
	speechVsMusicHint: SpeechVsMusicHint | null;
	/** Cumulative editorial & narrative enrichments (union-merged, never wiped). */
	formatHint: NarrativeFormat | null;
	editorialTags: string[];
	themes: string[];
	moods: string[];
	seasons: string[];
	suitability: string[];
	narrativeSummary: string | null;
	cinematicNotes: string[];
	/** Cumulative review audit trail across refinement rounds. */
	reviewHistory: ClipReviewTraceEntry[];
	timesEvaluated: number;
	timesSelected: number;
	enrichmentCount: number;
	firstEnrichedAt: string;
	lastEnrichedAt: string;
}

export interface EnrichedMetadataLibrary {
	schema: typeof ENRICHED_METADATA_SCHEMA;
	updatedAt: string;
	totalEntries: number;
	withVisualAnalysis: number;
	entries: Record<string, EnrichedClipMetadata>;
}

export interface EnrichedMetadataPatch {
	sha256?: string | null;
	contentDid?: string | null;
	localCatalogId?: string | null;
	title: string;
	creatorName: string;
	intelligence?: MediaIntelligenceRecord | null;
	formatHint?: NarrativeFormat | null;
	editorialTags?: string[];
	themes?: string[];
	moods?: string[];
	seasons?: string[];
	suitability?: string[];
	narrativeSummary?: string | null;
	cinematicNote?: string | null;
	reviewEvent?: Omit<ClipReviewTraceEntry, 'reviewedAt'> & { reviewedAt?: string };
}

export function enrichedMetadataLibraryPath(outDir: string): string {
	return join(outDir, 'enriched-metadata-library-v1.json');
}

export function readEnrichedMetadataLibrary(outDir: string): EnrichedMetadataLibrary {
	const file = enrichedMetadataLibraryPath(outDir);
	if (!existsSync(file)) {
		return {
			schema: ENRICHED_METADATA_SCHEMA,
			updatedAt: new Date(0).toISOString(),
			totalEntries: 0,
			withVisualAnalysis: 0,
			entries: {}
		};
	}
	try {
		const parsed = JSON.parse(readFileSync(file, 'utf8')) as EnrichedMetadataLibrary;
		if (parsed?.schema === ENRICHED_METADATA_SCHEMA && parsed.entries && typeof parsed.entries === 'object') {
			return parsed;
		}
	} catch {
		// Fall back to empty library if corrupt
	}
	return {
		schema: ENRICHED_METADATA_SCHEMA,
		updatedAt: new Date(0).toISOString(),
		totalEntries: 0,
		withVisualAnalysis: 0,
		entries: {}
	};
}

function canonicalEnrichmentKey(patch: {
	sha256?: string | null;
	contentDid?: string | null;
	localCatalogId?: string | null;
	title: string;
}): string {
	if (patch.sha256 && /^[a-f0-9]{16,64}$/u.test(patch.sha256)) {
		return `sha:${patch.sha256}`;
	}
	if (patch.contentDid?.trim()) {
		return `did:${patch.contentDid.trim()}`;
	}
	if (patch.localCatalogId?.trim()) {
		return `local:${patch.localCatalogId.trim()}`;
	}
	return `title:${patch.title.trim().toLowerCase().replace(/[^a-z0-9]+/gu, '-')}`;
}

function mergeUniqueStrings(prev: string[], next?: string[], max = 24): string[] {
	if (!next || next.length === 0) return prev;
	const merged = new Set(prev);
	for (const raw of next) {
		const clean = raw.trim();
		if (clean) merged.add(clean);
	}
	return [...merged].slice(0, max);
}

function deriveSuitabilityFromSignals(intel: MediaIntelligenceRecord): string[] {
	const out: string[] = [];
	if (intel.visualTone === 'noir_dark' || intel.visualTone === 'moody_twilight') {
		out.push('noir_cinema', 'after_credits');
	}
	if (intel.visualPacing === 'contemplative' || intel.visualPacing === 'measured') {
		out.push('narrative_feature');
	}
	if (intel.visualPacing === 'kinetic' || intel.visualPacing === 'frenetic') {
		out.push('preshow_energy', 'peak_hour');
	}
	if (intel.dominantPalette === 'neon_magenta' || intel.dominantPalette === 'cool_cyan') {
		out.push('cyberpunk_cinema');
	}
	if (intel.speechVsMusicHint === 'spoken_narrative') {
		out.push('narrative_feature');
	}
	if (intel.energyBand === 'chill') {
		out.push('after_credits');
	}
	return out;
}

function buildAutoCinematicNote(intel: MediaIntelligenceRecord): string | null {
	if (!intel.visualTone && !intel.visualPacing) return null;
	const parts: string[] = [];
	if (intel.visualTone) parts.push(intel.visualTone.replace(/_/gu, ' '));
	if (intel.dominantPalette && intel.dominantPalette !== 'balanced') {
		parts.push(`${intel.dominantPalette.replace(/_/gu, ' ')} palette`);
	}
	if (intel.visualPacing) {
		parts.push(
			`${intel.visualPacing} pacing${typeof intel.cutsPerMinute === 'number' ? ` (${intel.cutsPerMinute} cuts/m)` : ''}`
		);
	}
	if (typeof intel.integratedLufs === 'number') {
		parts.push(`${intel.integratedLufs.toFixed(1)} LUFS`);
	}
	return parts.length > 0 ? `Cinematography: ${parts.join(' · ')}` : null;
}

/**
 * Looks up an enriched metadata entry by sha256, contentDid, or localCatalogId.
 */
export function findEnrichedMetadata(
	library: EnrichedMetadataLibrary,
	lookup: { sha256?: string | null; contentDid?: string | null; localCatalogId?: string | null }
): EnrichedClipMetadata | null {
	if (lookup.sha256) {
		const direct = library.entries[`sha:${lookup.sha256}`];
		if (direct) return direct;
	}
	if (lookup.contentDid) {
		const direct = library.entries[`did:${lookup.contentDid}`];
		if (direct) return direct;
	}
	if (lookup.localCatalogId) {
		const direct = library.entries[`local:${lookup.localCatalogId}`];
		if (direct) return direct;
	}
	for (const entry of Object.values(library.entries)) {
		if (lookup.sha256 && entry.sha256 === lookup.sha256) return entry;
		if (
			lookup.contentDid &&
			(entry.contentDid === lookup.contentDid ||
				areWebvhDidsEquivalent(entry.contentDid, lookup.contentDid))
		) {
			return entry;
		}
		if (lookup.localCatalogId && entry.localCatalogId === lookup.localCatalogId) return entry;
	}
	return null;
}

/**
 * Cumulatively merges a batch of enrichments into `enriched-metadata-library-v1.json`.
 * Never destroys prior tags, cinematic notes, or review history.
 */
export async function batchUpsertEnrichedMetadata(
	outDir: string,
	patches: EnrichedMetadataPatch[]
): Promise<{ library: EnrichedMetadataLibrary; updatedCount: number; newlyVisualCount: number }> {
	const library = readEnrichedMetadataLibrary(outDir);
	if (patches.length === 0) {
		return { library, updatedCount: 0, newlyVisualCount: 0 };
	}

	const now = new Date().toISOString();
	let updatedCount = 0;
	let newlyVisualCount = 0;

	for (const patch of patches) {
		const existing = findEnrichedMetadata(library, {
			sha256: patch.sha256,
			contentDid: patch.contentDid,
			localCatalogId: patch.localCatalogId
		});
		const key = existing?.key ?? canonicalEnrichmentKey(patch);
		const hadVisual = Boolean(existing && existing.visualAnalysisVersion >= 2);
		const intel = patch.intelligence ?? null;

		const autoSuitability = intel ? deriveSuitabilityFromSignals(intel) : [];
		const autoNote = intel ? buildAutoCinematicNote(intel) : null;
		const nextNotes = mergeUniqueStrings(
			existing?.cinematicNotes ?? [],
			[...(autoNote ? [autoNote] : []), ...(patch.cinematicNote ? [patch.cinematicNote] : [])],
			8
		);

		const reviewHistory = [...(existing?.reviewHistory ?? [])];
		let timesEvaluated = existing?.timesEvaluated ?? 0;
		let timesSelected = existing?.timesSelected ?? 0;
		if (patch.reviewEvent) {
			timesEvaluated += 1;
			if (
				patch.reviewEvent.action === 'selected' ||
				patch.reviewEvent.action === 'kept' ||
				patch.reviewEvent.action === 'swapped_in'
			) {
				timesSelected += 1;
			}
			reviewHistory.unshift({
				reviewedAt: patch.reviewEvent.reviewedAt ?? now,
				compId: patch.reviewEvent.compId,
				concept: patch.reviewEvent.concept?.slice(0, 120),
				round: patch.reviewEvent.round,
				action: patch.reviewEvent.action,
				score: patch.reviewEvent.score,
				note: patch.reviewEvent.note.slice(0, 260)
			});
			if (reviewHistory.length > 12) reviewHistory.length = 12;
		}

		const nextVisualVersion = Math.max(
			existing?.visualAnalysisVersion ?? 0,
			intel?.visualAnalysisVersion ?? 0
		);
		if (!hadVisual && nextVisualVersion >= 2) {
			newlyVisualCount += 1;
		}

		const nextEntry: EnrichedClipMetadata = {
			key,
			sha256: patch.sha256 ?? existing?.sha256 ?? null,
			contentDid: patch.contentDid ?? existing?.contentDid ?? null,
			localCatalogId: patch.localCatalogId ?? existing?.localCatalogId ?? null,
			title: patch.title || existing?.title || 'Untitled',
			creatorName: patch.creatorName || existing?.creatorName || 'Unknown creator',
			visualAnalysisVersion: nextVisualVersion,
			sceneCutCount: intel?.sceneCutCount ?? existing?.sceneCutCount ?? null,
			cutsPerMinute: intel?.cutsPerMinute ?? existing?.cutsPerMinute ?? null,
			averageLuminance: intel?.averageLuminance ?? existing?.averageLuminance ?? null,
			averageSaturation: intel?.averageSaturation ?? existing?.averageSaturation ?? null,
			averageMotionDelta: intel?.averageMotionDelta ?? existing?.averageMotionDelta ?? null,
			visualPacing: intel?.visualPacing ?? existing?.visualPacing ?? null,
			visualTone: intel?.visualTone ?? existing?.visualTone ?? null,
			colorSaturation: intel?.colorSaturation ?? existing?.colorSaturation ?? null,
			dominantPalette: intel?.dominantPalette ?? existing?.dominantPalette ?? null,
			speechVsMusicHint: intel?.speechVsMusicHint ?? existing?.speechVsMusicHint ?? null,
			formatHint: patch.formatHint ?? existing?.formatHint ?? null,
			editorialTags: mergeUniqueStrings(existing?.editorialTags ?? [], patch.editorialTags),
			themes: mergeUniqueStrings(existing?.themes ?? [], [
				...(patch.themes ?? []),
				...(intel?.themes ?? [])
			]),
			moods: mergeUniqueStrings(existing?.moods ?? [], [
				...(patch.moods ?? []),
				...(intel?.moods ?? [])
			]),
			seasons: mergeUniqueStrings(existing?.seasons ?? [], [
				...(patch.seasons ?? []),
				...(intel?.seasons ?? [])
			]),
			suitability: mergeUniqueStrings(existing?.suitability ?? [], [
				...(patch.suitability ?? []),
				...autoSuitability
			]),
			narrativeSummary: patch.narrativeSummary ?? existing?.narrativeSummary ?? null,
			cinematicNotes: nextNotes,
			reviewHistory,
			timesEvaluated,
			timesSelected,
			enrichmentCount: (existing?.enrichmentCount ?? 0) + 1,
			firstEnrichedAt: existing?.firstEnrichedAt ?? now,
			lastEnrichedAt: now
		};

		library.entries[key] = nextEntry;
		updatedCount += 1;
	}

	const allEntries = Object.values(library.entries);
	library.updatedAt = now;
	library.totalEntries = allEntries.length;
	library.withVisualAnalysis = allEntries.filter((e) => e.visualAnalysisVersion >= 2).length;

	await writeJsonAtomic(enrichedMetadataLibraryPath(outDir), library);
	return { library, updatedCount, newlyVisualCount };
}
