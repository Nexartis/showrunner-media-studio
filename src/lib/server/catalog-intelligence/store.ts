// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Durable Local Catalog Intelligence Knowledge Store (`catalog-intelligence.db`).
// WAL-mode SQLite + FTS5 full-text index unifying all catalog sources, FFmpeg
// Audio DSP + Visual Cinematography v2, 3x3 timestamped keyframe contact sheets,
// local Whisper speech/lyric transcripts, and structured Director's Dossiers.

import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import Database from 'better-sqlite3';
import type { ContextualCatalogItem } from '../../show-compiler/concept-drafter';
import type {
	BroadcastTransitionTemplateId,
	VisualTransitionEffectId
} from '../../show-compiler/transition-templates';
import type { MediaIntelligenceRecord } from '../analysis/contextual-intelligence';

export const CATALOG_INTELLIGENCE_DB_SCHEMA = 'aimvs-catalog-intelligence-db/v1' as const;

export type DossierTier = 'none' | 'deterministic_v2' | 'vision_llm_v3';
export type ExplicitFlag = 'clean' | 'mild' | 'viewer_discretion';
export type IdealShowSlot =
	| 'cold_opener'
	| 'energy_spike'
	| 'midshow_breather'
	| 'story_centerpiece'
	| 'late_night_closer'
	| 'holiday_special'
	| 'premiere_showcase'
	| 'station_ident';

export interface TranscriptSegment {
	startSec: number;
	endSec: number;
	text: string;
}

export interface DirectorDossier {
	tier: DossierTier;
	provider: string;
	artStyle: string;
	oneLinePitch: string;
	emotionalArc: string;
	explicitFlag: ExplicitFlag;
	explicitReasons: string[];
	idealShowSlots: IdealShowSlot[];
	recommendedTransitionsIn: VisualTransitionEffectId[];
	recommendedTransitionsOut: VisualTransitionEffectId[];
	visualMotifs: string[];
	lyricalThemes: string[];
	hookQuote: string | null;
	bestTrailerWindow: { startSec: number; endSec: number; reason: string } | null;
	language: string | null;
	notes: string[];
}

export interface DeepCatalogRecord {
	itemKey: string;
	contentDid: string | null;
	mediaDid: string | null;
	sha256: string | null;
	localCatalogId: string | null;
	title: string;
	creatorName: string;
	handle: string | null;
	platform: string | null;
	kind: 'clip' | 'bumper';
	format: string;
	genre: string;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	fps: number | null;
	videoCodec: string | null;
	audioCodec: string | null;
	availability: string;
	primarySourceType: string;
	primarySourceName: string;
	primarySourceBaseUrl: string | null;
	sourceIds: string[];
	description: string;
	airingCount: number;
	playlistAppearances: number;
	lastAiredAt: string | null;
	neverAired: boolean;
	isFavorite: boolean;
	priorEpisodes: string[];
	signalDossierSlug: string | null;
	signalSummary: string | null;
	// Tier 2 DSP + Visual v2
	integratedLufs: number | null;
	truePeakDbtp: number | null;
	loudnessRangeLu: number | null;
	bpm: number | null;
	bpmConfidence: number | null;
	energy: number | null;
	energyBand: string | null;
	introRmsDb: number | null;
	bodyRmsDb: number | null;
	tailRmsDb: number | null;
	tailDecayDb: number | null;
	headSilenceSec: number | null;
	tailSilenceSec: number | null;
	headBlackSec: number | null;
	tailBlackSec: number | null;
	openingCadence: string | null;
	endingCadence: string | null;
	recommendedExitTemplate: BroadcastTransitionTemplateId | null;
	visualAnalysisVersion: number;
	sceneCutCount: number | null;
	cutsPerMinute: number | null;
	averageLuminance: number | null;
	averageSaturation: number | null;
	averageMotionDelta: number | null;
	visualPacing: string | null;
	visualTone: string | null;
	colorSaturation: string | null;
	dominantPalette: string | null;
	speechVsMusicHint: string | null;
	// Tier 2.5 Keyframes & Whisper Transcript
	contactSheetPath: string | null;
	transcriptText: string | null;
	transcriptLanguage: string | null;
	transcriptWordCount: number;
	transcriptModel: string | null;
	transcriptSegments: TranscriptSegment[];
	// Tier 3 Director's Dossier
	dossierTier: DossierTier;
	dossierProvider: string | null;
	artStyle: string | null;
	oneLinePitch: string | null;
	emotionalArc: string | null;
	explicitFlag: ExplicitFlag;
	explicitReasons: string[];
	idealShowSlots: IdealShowSlot[];
	recommendedTransitionsIn: VisualTransitionEffectId[];
	recommendedTransitionsOut: VisualTransitionEffectId[];
	visualMotifs: string[];
	lyricalThemes: string[];
	moods: string[];
	themes: string[];
	seasons: string[];
	tags: string[];
	hookQuote: string | null;
	bestTrailerWindow: { startSec: number; endSec: number; reason: string } | null;
	dossier: DirectorDossier | null;
	analyzedDspAt: string | null;
	analyzedTranscriptAt: string | null;
	analyzedDossierAt: string | null;
	updatedAt: string;
}

export interface DeepCatalogSearchFilters {
	query?: string;
	kind?: 'clip' | 'bumper';
	sourceType?: string;
	energyBand?: string;
	visualTone?: string;
	visualPacing?: string;
	dominantPalette?: string;
	mood?: string;
	theme?: string;
	season?: string;
	idealShowSlot?: IdealShowSlot;
	explicitFlag?: ExplicitFlag;
	language?: string;
	neverAired?: boolean;
	onlyWithTranscript?: boolean;
	onlyWithVisualV2?: boolean;
	onlyWithContactSheet?: boolean;
	onlyShowrunnerCloud?: boolean;
	bpmMin?: number;
	bpmMax?: number;
	durationMin?: number;
	durationMax?: number;
	limit?: number;
}

export type EmbeddingModality = 'text_neural' | 'visual_clip' | 'sonic_dsp';

export interface CatalogEmbeddingRow {
	itemKey: string;
	modality: EmbeddingModality;
	modelId: string;
	dim: number;
	vectorBlob: Buffer;
	contentHash: string;
	updatedAt: string;
}

export type SimilarityEdgeType = 'semantic' | 'visual' | 'sonic' | 'blended';

export interface CatalogSimilarityEdge {
	sourceKey: string;
	targetKey: string;
	edgeType: SimilarityEdgeType;
	score: number;
	reason: string;
	updatedAt: string;
}

export interface DeepCatalogCoverageSummary {
	schema: typeof CATALOG_INTELLIGENCE_DB_SCHEMA;
	dbPath: string;
	totalItems: number;
	showrunnerCloudTotal: number;
	showrunnerCloudWithDsp: number;
	showrunnerCloudWithVisualV2: number;
	showrunnerCloudWithContactSheet: number;
	showrunnerCloudWithTranscript: number;
	showrunnerCloudWithDossier: number;
	withDsp: number;
	withVisualV2: number;
	withContactSheet: number;
	withTranscript: number;
	withDossierDeterministic: number;
	withDossierVisionLlm: number;
	byExplicitFlag: Record<string, number>;
	byLanguage: Record<string, number>;
	byIdealSlot: Record<string, number>;
	byVisualTone: Record<string, number>;
	byDominantPalette: Record<string, number>;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS catalog_items (
	item_key TEXT PRIMARY KEY,
	content_did TEXT,
	media_did TEXT,
	sha256 TEXT,
	local_catalog_id TEXT,
	title TEXT NOT NULL,
	creator_name TEXT NOT NULL,
	handle TEXT,
	platform TEXT,
	kind TEXT NOT NULL,
	format TEXT NOT NULL DEFAULT 'music_video',
	genre TEXT NOT NULL DEFAULT 'music_video',
	duration_seconds REAL,
	width INTEGER,
	height INTEGER,
	fps REAL,
	video_codec TEXT,
	audio_codec TEXT,
	availability TEXT NOT NULL DEFAULT 'remote_downloadable',
	primary_source_type TEXT NOT NULL DEFAULT 'showrunner',
	primary_source_name TEXT NOT NULL DEFAULT '',
	primary_source_base_url TEXT,
	source_ids_json TEXT NOT NULL DEFAULT '[]',
	description TEXT NOT NULL DEFAULT '',
	airing_count INTEGER NOT NULL DEFAULT 0,
	playlist_appearances INTEGER NOT NULL DEFAULT 0,
	last_aired_at TEXT,
	never_aired INTEGER NOT NULL DEFAULT 1,
	is_favorite INTEGER NOT NULL DEFAULT 0,
	prior_episodes_json TEXT NOT NULL DEFAULT '[]',
	signal_dossier_slug TEXT,
	signal_summary TEXT,
	integrated_lufs REAL,
	true_peak_dbtp REAL,
	loudness_range_lu REAL,
	bpm REAL,
	bpm_confidence REAL,
	energy REAL,
	energy_band TEXT,
	intro_rms_db REAL,
	body_rms_db REAL,
	tail_rms_db REAL,
	tail_decay_db REAL,
	head_silence_sec REAL,
	tail_silence_sec REAL,
	head_black_sec REAL,
	tail_black_sec REAL,
	opening_cadence TEXT,
	ending_cadence TEXT,
	recommended_exit_template TEXT,
	visual_analysis_version INTEGER NOT NULL DEFAULT 0,
	scene_cut_count INTEGER,
	cuts_per_minute REAL,
	average_luminance REAL,
	average_saturation REAL,
	average_motion_delta REAL,
	visual_pacing TEXT,
	visual_tone TEXT,
	color_saturation TEXT,
	dominant_palette TEXT,
	speech_vs_music_hint TEXT,
	contact_sheet_path TEXT,
	transcript_text TEXT,
	transcript_language TEXT,
	transcript_word_count INTEGER NOT NULL DEFAULT 0,
	transcript_model TEXT,
	transcript_segments_json TEXT NOT NULL DEFAULT '[]',
	dossier_tier TEXT NOT NULL DEFAULT 'none',
	dossier_provider TEXT,
	art_style TEXT,
	one_line_pitch TEXT,
	emotional_arc TEXT,
	explicit_flag TEXT NOT NULL DEFAULT 'clean',
	explicit_reasons_json TEXT NOT NULL DEFAULT '[]',
	ideal_show_slots_json TEXT NOT NULL DEFAULT '[]',
	recommended_transitions_in_json TEXT NOT NULL DEFAULT '[]',
	recommended_transitions_out_json TEXT NOT NULL DEFAULT '[]',
	visual_motifs_json TEXT NOT NULL DEFAULT '[]',
	lyrical_themes_json TEXT NOT NULL DEFAULT '[]',
	moods_json TEXT NOT NULL DEFAULT '[]',
	themes_json TEXT NOT NULL DEFAULT '[]',
	seasons_json TEXT NOT NULL DEFAULT '[]',
	tags_json TEXT NOT NULL DEFAULT '[]',
	hook_quote TEXT,
	best_trailer_window_json TEXT,
	dossier_json TEXT,
	analyzed_dsp_at TEXT,
	analyzed_transcript_at TEXT,
	analyzed_dossier_at TEXT,
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_items_content_did ON catalog_items(content_did);
CREATE INDEX IF NOT EXISTS idx_catalog_items_sha256 ON catalog_items(sha256);
CREATE INDEX IF NOT EXISTS idx_catalog_items_local_id ON catalog_items(local_catalog_id);
CREATE INDEX IF NOT EXISTS idx_catalog_items_source_type ON catalog_items(primary_source_type, visual_analysis_version);
CREATE INDEX IF NOT EXISTS idx_catalog_items_energy_tone ON catalog_items(energy_band, visual_tone, dominant_palette);

CREATE VIRTUAL TABLE IF NOT EXISTS catalog_fts USING fts5(
	item_key UNINDEXED,
	title,
	creator_name,
	description,
	transcript_text,
	signal_summary,
	one_line_pitch,
	art_style,
	facets_text
);

CREATE TABLE IF NOT EXISTS catalog_embeddings (
	item_key TEXT NOT NULL REFERENCES catalog_items(item_key) ON DELETE CASCADE,
	modality TEXT NOT NULL CHECK (modality IN ('text_neural', 'visual_clip', 'sonic_dsp')),
	model_id TEXT NOT NULL,
	dim INTEGER NOT NULL,
	vector_blob BLOB NOT NULL,
	content_hash TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	PRIMARY KEY (item_key, modality)
);

CREATE INDEX IF NOT EXISTS idx_catalog_embeddings_modality ON catalog_embeddings(modality, model_id);

CREATE TABLE IF NOT EXISTS catalog_similarity_edges (
	source_key TEXT NOT NULL REFERENCES catalog_items(item_key) ON DELETE CASCADE,
	target_key TEXT NOT NULL REFERENCES catalog_items(item_key) ON DELETE CASCADE,
	edge_type TEXT NOT NULL CHECK (edge_type IN ('semantic', 'visual', 'sonic', 'blended')),
	score REAL NOT NULL,
	reason TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL,
	PRIMARY KEY (source_key, target_key, edge_type)
);

CREATE INDEX IF NOT EXISTS idx_catalog_sim_edges_source ON catalog_similarity_edges(source_key, edge_type, score DESC);
`;

function parseJsonArray<T>(raw: unknown): T[] {
	if (typeof raw !== 'string' || !raw.trim()) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? (parsed as T[]) : [];
	} catch {
		return [];
	}
}

function parseJsonObject<T>(raw: unknown): T | null {
	if (typeof raw !== 'string' || !raw.trim()) return null;
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' ? (parsed as T) : null;
	} catch {
		return null;
	}
}

function uniqueStrings(values: readonly (string | null | undefined)[]): string[] {
	const seen = new Set<string>();
	const out: string[] = [];
	for (const v of values) {
		const trimmed = typeof v === 'string' ? v.trim() : '';
		if (!trimmed) continue;
		const key = trimmed.toLowerCase();
		if (seen.has(key)) continue;
		seen.add(key);
		out.push(trimmed);
	}
	return out;
}

export function catalogIntelligenceDbPath(artifactRoot: string): string {
	// Keep SQLite and its journal on the workstation even when keyframes move.
	const state = process.env.MEDIA_STUDIO_LOCAL_STATE_ROOT;
	return join(state ? join(state, 'artifacts') : artifactRoot, 'catalog-intelligence.db');
}

export function catalogKeyframesDir(artifactRoot: string): string {
	return join(artifactRoot, 'catalog-keyframes');
}

const initializedCatalogDbPaths = new Set<string>();
const pooledCatalogStores = new Map<string, CatalogIntelligenceStore>();

/** Returns a process-pooled CatalogIntelligenceStore handle (avoids per-request SQLite open/close + DDL). */
export function getCatalogIntelligenceStore(dbPath: string): CatalogIntelligenceStore {
	let store = pooledCatalogStores.get(dbPath);
	if (!store) {
		store = new CatalogIntelligenceStore(dbPath);
		pooledCatalogStores.set(dbPath, store);
	}
	return store;
}

export function closeCatalogIntelligenceStores(): void {
	for (const store of pooledCatalogStores.values()) {
		try {
			store.close();
		} catch {
			// ignore
		}
	}
	pooledCatalogStores.clear();
	initializedCatalogDbPaths.clear();
}

export class CatalogIntelligenceStore {
	private readonly db: Database.Database;
	readonly dbPath: string;
	private readonly stmtByKey: Database.Statement;
	private readonly stmtByContentDid: Database.Statement;
	private readonly stmtByMediaDid: Database.Statement;
	private readonly stmtBySha: Database.Statement;
	private readonly stmtByLocalId: Database.Statement;

	constructor(dbPath: string) {
		this.dbPath = dbPath;
		mkdirSync(dirname(dbPath), { recursive: true });
		this.db = new Database(dbPath);
		this.db.pragma('journal_mode = WAL');
		this.db.pragma('synchronous = NORMAL');
		this.db.pragma('foreign_keys = ON');
		this.db.pragma('busy_timeout = 8000');
		this.db.pragma('temp_store = MEMORY');
		this.db.pragma('cache_size = -32000');
		this.db.pragma('mmap_size = 134217728');
		if (!initializedCatalogDbPaths.has(dbPath)) {
			this.db.exec(SCHEMA_SQL);
			this.db.exec(
				'CREATE INDEX IF NOT EXISTS idx_catalog_items_media_did ON catalog_items(media_did);' +
					'CREATE INDEX IF NOT EXISTS idx_catalog_items_title ON catalog_items(title COLLATE NOCASE);'
			);
			initializedCatalogDbPaths.add(dbPath);
		}
		this.stmtByKey = this.db.prepare('SELECT * FROM catalog_items WHERE item_key = ? LIMIT 1');
		this.stmtByContentDid = this.db.prepare('SELECT * FROM catalog_items WHERE content_did = ? LIMIT 1');
		this.stmtByMediaDid = this.db.prepare('SELECT * FROM catalog_items WHERE media_did = ? LIMIT 1');
		this.stmtBySha = this.db.prepare('SELECT * FROM catalog_items WHERE sha256 = ? LIMIT 1');
		this.stmtByLocalId = this.db.prepare('SELECT * FROM catalog_items WHERE local_catalog_id = ? LIMIT 1');
	}

	close(): void {
		if (pooledCatalogStores.get(this.dbPath) === this) {
			pooledCatalogStores.delete(this.dbPath);
		}
		this.db.close();
	}

	private rowToRecord(row: Record<string, unknown>): DeepCatalogRecord {
		return {
			itemKey: String(row.item_key),
			contentDid: (row.content_did as string | null) ?? null,
			mediaDid: (row.media_did as string | null) ?? null,
			sha256: (row.sha256 as string | null) ?? null,
			localCatalogId: (row.local_catalog_id as string | null) ?? null,
			title: String(row.title ?? ''),
			creatorName: String(row.creator_name ?? ''),
			handle: (row.handle as string | null) ?? null,
			platform: (row.platform as string | null) ?? null,
			kind: row.kind === 'bumper' ? 'bumper' : 'clip',
			format: String(row.format ?? 'music_video'),
			genre: String(row.genre ?? 'music_video'),
			durationSeconds: typeof row.duration_seconds === 'number' ? row.duration_seconds : null,
			width: typeof row.width === 'number' ? row.width : null,
			height: typeof row.height === 'number' ? row.height : null,
			fps: typeof row.fps === 'number' ? row.fps : null,
			videoCodec: (row.video_codec as string | null) ?? null,
			audioCodec: (row.audio_codec as string | null) ?? null,
			availability: String(row.availability ?? 'remote_downloadable'),
			primarySourceType: String(row.primary_source_type ?? 'showrunner'),
			primarySourceName: String(row.primary_source_name ?? ''),
			primarySourceBaseUrl: (row.primary_source_base_url as string | null) ?? null,
			sourceIds: parseJsonArray<string>(row.source_ids_json),
			description: String(row.description ?? ''),
			airingCount: Number(row.airing_count ?? 0),
			playlistAppearances: Number(row.playlist_appearances ?? 0),
			lastAiredAt: (row.last_aired_at as string | null) ?? null,
			neverAired: Number(row.never_aired ?? 1) === 1,
			isFavorite: Number(row.is_favorite ?? 0) === 1,
			priorEpisodes: parseJsonArray<string>(row.prior_episodes_json),
			signalDossierSlug: (row.signal_dossier_slug as string | null) ?? null,
			signalSummary: (row.signal_summary as string | null) ?? null,
			integratedLufs: typeof row.integrated_lufs === 'number' ? row.integrated_lufs : null,
			truePeakDbtp: typeof row.true_peak_dbtp === 'number' ? row.true_peak_dbtp : null,
			loudnessRangeLu: typeof row.loudness_range_lu === 'number' ? row.loudness_range_lu : null,
			bpm: typeof row.bpm === 'number' ? row.bpm : null,
			bpmConfidence: typeof row.bpm_confidence === 'number' ? row.bpm_confidence : null,
			energy: typeof row.energy === 'number' ? row.energy : null,
			energyBand: (row.energy_band as string | null) ?? null,
			introRmsDb: typeof row.intro_rms_db === 'number' ? row.intro_rms_db : null,
			bodyRmsDb: typeof row.body_rms_db === 'number' ? row.body_rms_db : null,
			tailRmsDb: typeof row.tail_rms_db === 'number' ? row.tail_rms_db : null,
			tailDecayDb: typeof row.tail_decay_db === 'number' ? row.tail_decay_db : null,
			headSilenceSec: typeof row.head_silence_sec === 'number' ? row.head_silence_sec : null,
			tailSilenceSec: typeof row.tail_silence_sec === 'number' ? row.tail_silence_sec : null,
			headBlackSec: typeof row.head_black_sec === 'number' ? row.head_black_sec : null,
			tailBlackSec: typeof row.tail_black_sec === 'number' ? row.tail_black_sec : null,
			openingCadence: (row.opening_cadence as string | null) ?? null,
			endingCadence: (row.ending_cadence as string | null) ?? null,
			recommendedExitTemplate:
				(row.recommended_exit_template as BroadcastTransitionTemplateId | null) ?? null,
			visualAnalysisVersion: Number(row.visual_analysis_version ?? 0),
			sceneCutCount: typeof row.scene_cut_count === 'number' ? row.scene_cut_count : null,
			cutsPerMinute: typeof row.cuts_per_minute === 'number' ? row.cuts_per_minute : null,
			averageLuminance: typeof row.average_luminance === 'number' ? row.average_luminance : null,
			averageSaturation: typeof row.average_saturation === 'number' ? row.average_saturation : null,
			averageMotionDelta: typeof row.average_motion_delta === 'number' ? row.average_motion_delta : null,
			visualPacing: (row.visual_pacing as string | null) ?? null,
			visualTone: (row.visual_tone as string | null) ?? null,
			colorSaturation: (row.color_saturation as string | null) ?? null,
			dominantPalette: (row.dominant_palette as string | null) ?? null,
			speechVsMusicHint: (row.speech_vs_music_hint as string | null) ?? null,
			contactSheetPath: (row.contact_sheet_path as string | null) ?? null,
			transcriptText: (row.transcript_text as string | null) ?? null,
			transcriptLanguage: (row.transcript_language as string | null) ?? null,
			transcriptWordCount: Number(row.transcript_word_count ?? 0),
			transcriptModel: (row.transcript_model as string | null) ?? null,
			transcriptSegments: parseJsonArray<TranscriptSegment>(row.transcript_segments_json),
			dossierTier: (row.dossier_tier as DossierTier) ?? 'none',
			dossierProvider: (row.dossier_provider as string | null) ?? null,
			artStyle: (row.art_style as string | null) ?? null,
			oneLinePitch: (row.one_line_pitch as string | null) ?? null,
			emotionalArc: (row.emotional_arc as string | null) ?? null,
			explicitFlag: (row.explicit_flag as ExplicitFlag) ?? 'clean',
			explicitReasons: parseJsonArray<string>(row.explicit_reasons_json),
			idealShowSlots: parseJsonArray<IdealShowSlot>(row.ideal_show_slots_json),
			recommendedTransitionsIn: parseJsonArray<VisualTransitionEffectId>(
				row.recommended_transitions_in_json
			),
			recommendedTransitionsOut: parseJsonArray<VisualTransitionEffectId>(
				row.recommended_transitions_out_json
			),
			visualMotifs: parseJsonArray<string>(row.visual_motifs_json),
			lyricalThemes: parseJsonArray<string>(row.lyrical_themes_json),
			moods: parseJsonArray<string>(row.moods_json),
			themes: parseJsonArray<string>(row.themes_json),
			seasons: parseJsonArray<string>(row.seasons_json),
			tags: parseJsonArray<string>(row.tags_json),
			hookQuote: (row.hook_quote as string | null) ?? null,
			bestTrailerWindow: parseJsonObject<{ startSec: number; endSec: number; reason: string }>(
				row.best_trailer_window_json
			),
			dossier: parseJsonObject<DirectorDossier>(row.dossier_json),
			analyzedDspAt: (row.analyzed_dsp_at as string | null) ?? null,
			analyzedTranscriptAt: (row.analyzed_transcript_at as string | null) ?? null,
			analyzedDossierAt: (row.analyzed_dossier_at as string | null) ?? null,
			updatedAt: String(row.updated_at ?? '')
		};
	}

	private syncFts(record: DeepCatalogRecord): void {
		this.db.prepare('DELETE FROM catalog_fts WHERE item_key = ?').run(record.itemKey);
		const facetsText = [
			record.genre,
			record.format,
			record.energyBand ?? '',
			record.visualTone?.replace(/_/gu, ' ') ?? '',
			record.visualPacing ?? '',
			record.dominantPalette?.replace(/_/gu, ' ') ?? '',
			record.transcriptLanguage ?? '',
			record.explicitFlag,
			...record.idealShowSlots.map((s) => s.replace(/_/gu, ' ')),
			...record.visualMotifs,
			...record.lyricalThemes,
			...record.moods,
			...record.themes,
			...record.seasons,
			...record.tags,
			record.hookQuote ?? ''
		]
			.filter(Boolean)
			.join(' ');
		this.db
			.prepare(
				`INSERT INTO catalog_fts (
					item_key, title, creator_name, description, transcript_text,
					signal_summary, one_line_pitch, art_style, facets_text
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
			)
			.run(
				record.itemKey,
				record.title,
				record.creatorName,
				record.description,
				record.transcriptText ?? '',
				record.signalSummary ?? '',
				record.oneLinePitch ?? '',
				record.artStyle ?? '',
				facetsText
			);
	}

	getByIdOrKey(identifier: string): DeepCatalogRecord | null {
		const trimmed = identifier.trim();
		if (!trimmed) return null;
		const row =
			(this.stmtByKey.get(trimmed) as Record<string, unknown> | undefined) ??
			(this.stmtByContentDid.get(trimmed) as Record<string, unknown> | undefined) ??
			(this.stmtByMediaDid.get(trimmed) as Record<string, unknown> | undefined) ??
			(this.stmtBySha.get(trimmed) as Record<string, unknown> | undefined) ??
			(this.stmtByLocalId.get(trimmed) as Record<string, unknown> | undefined);
		return row ? this.rowToRecord(row) : null;
	}

	/** Tier 1 fusion: upsert metadata from the unified contextual catalog without erasing deep analysis. */
	upsertFromContextualItems(items: readonly ContextualCatalogItem[]): { upserted: number } {
		const now = new Date().toISOString();
		const tx = this.db.transaction((batch: readonly ContextualCatalogItem[]) => {
			for (const item of batch) {
				const existing =
					this.getByIdOrKey(item.key) ??
					(item.contentDid ? this.getByIdOrKey(item.contentDid) : null) ??
					(item.sha256 ? this.getByIdOrKey(item.sha256) : null) ??
					(item.localCatalogId ? this.getByIdOrKey(item.localCatalogId) : null);

				const merged: DeepCatalogRecord = {
					itemKey: existing?.itemKey ?? item.key,
					contentDid: item.contentDid ?? existing?.contentDid ?? null,
					mediaDid: item.mediaDid ?? existing?.mediaDid ?? null,
					sha256: item.sha256 ?? existing?.sha256 ?? null,
					localCatalogId: item.localCatalogId ?? existing?.localCatalogId ?? null,
					title: item.title || existing?.title || item.key,
					creatorName: item.creatorName || existing?.creatorName || 'Unknown creator',
					handle: item.handle ?? existing?.handle ?? null,
					platform: item.platform ?? existing?.platform ?? null,
					kind: item.kind === 'bumper' ? 'bumper' : 'clip',
					format: item.format || existing?.format || 'music_video',
					genre: item.genre || existing?.genre || 'music_video',
					durationSeconds: item.durationSeconds ?? existing?.durationSeconds ?? null,
					width: item.width ?? existing?.width ?? null,
					height: item.height ?? existing?.height ?? null,
					fps: existing?.fps ?? null,
					videoCodec: existing?.videoCodec ?? null,
					audioCodec: existing?.audioCodec ?? null,
					availability: item.availability || existing?.availability || 'remote_downloadable',
					primarySourceType: item.primarySourceType || existing?.primarySourceType || 'showrunner',
					primarySourceName: item.primarySourceName || existing?.primarySourceName || '',
					primarySourceBaseUrl: item.primarySourceBaseUrl ?? existing?.primarySourceBaseUrl ?? null,
					sourceIds: uniqueStrings([...(existing?.sourceIds ?? []), ...(item.sourceIds ?? [])]),
					description:
						(item.description?.length ?? 0) >= (existing?.description?.length ?? 0)
							? item.description ?? ''
							: existing?.description ?? '',
					airingCount: Math.max(item.airingCount ?? 0, existing?.airingCount ?? 0),
					playlistAppearances: Math.max(
						item.playlistAppearances ?? 0,
						existing?.playlistAppearances ?? 0
					),
					lastAiredAt: item.lastAiredAt ?? existing?.lastAiredAt ?? null,
					neverAired: item.neverAired,
					isFavorite: Boolean(item.isFavorite || existing?.isFavorite),
					priorEpisodes: uniqueStrings([
						...(existing?.priorEpisodes ?? []),
						...(item.priorEpisodes ?? [])
					]),
					signalDossierSlug: item.signalDossierSlug ?? existing?.signalDossierSlug ?? null,
					signalSummary: item.signalSummary ?? existing?.signalSummary ?? null,
					integratedLufs: existing?.integratedLufs ?? item.integratedLufs ?? null,
					truePeakDbtp: existing?.truePeakDbtp ?? null,
					loudnessRangeLu: existing?.loudnessRangeLu ?? null,
					bpm: existing?.bpm ?? item.bpm ?? null,
					bpmConfidence: existing?.bpmConfidence ?? null,
					energy: existing?.energy ?? item.energy ?? null,
					energyBand: existing?.energyBand ?? item.energyBand ?? null,
					introRmsDb: existing?.introRmsDb ?? null,
					bodyRmsDb: existing?.bodyRmsDb ?? null,
					tailRmsDb: existing?.tailRmsDb ?? null,
					tailDecayDb: existing?.tailDecayDb ?? null,
					headSilenceSec: existing?.headSilenceSec ?? null,
					tailSilenceSec: existing?.tailSilenceSec ?? null,
					headBlackSec: existing?.headBlackSec ?? null,
					tailBlackSec: existing?.tailBlackSec ?? null,
					openingCadence: existing?.openingCadence ?? item.openingCadence ?? null,
					endingCadence: existing?.endingCadence ?? item.endingCadence ?? null,
					recommendedExitTemplate:
						existing?.recommendedExitTemplate ?? item.recommendedExitTemplate ?? null,
					visualAnalysisVersion: Math.max(
						existing?.visualAnalysisVersion ?? 0,
						item.visualAnalysisVersion ?? 0
					),
					sceneCutCount: existing?.sceneCutCount ?? null,
					cutsPerMinute: existing?.cutsPerMinute ?? item.cutsPerMinute ?? null,
					averageLuminance: existing?.averageLuminance ?? item.averageLuminance ?? null,
					averageSaturation: existing?.averageSaturation ?? item.averageSaturation ?? null,
					averageMotionDelta: existing?.averageMotionDelta ?? null,
					visualPacing: existing?.visualPacing ?? item.visualPacing ?? null,
					visualTone: existing?.visualTone ?? item.visualTone ?? null,
					colorSaturation: existing?.colorSaturation ?? item.colorSaturation ?? null,
					dominantPalette: existing?.dominantPalette ?? item.dominantPalette ?? null,
					speechVsMusicHint: existing?.speechVsMusicHint ?? item.speechVsMusicHint ?? null,
					contactSheetPath: existing?.contactSheetPath ?? null,
					transcriptText: existing?.transcriptText ?? null,
					transcriptLanguage: existing?.transcriptLanguage ?? null,
					transcriptWordCount: existing?.transcriptWordCount ?? 0,
					transcriptModel: existing?.transcriptModel ?? null,
					transcriptSegments: existing?.transcriptSegments ?? [],
					dossierTier: existing?.dossierTier ?? 'none',
					dossierProvider: existing?.dossierProvider ?? null,
					artStyle: existing?.artStyle ?? null,
					oneLinePitch: existing?.oneLinePitch ?? null,
					emotionalArc: existing?.emotionalArc ?? null,
					explicitFlag: existing?.explicitFlag ?? 'clean',
					explicitReasons: existing?.explicitReasons ?? [],
					idealShowSlots: existing?.idealShowSlots ?? [],
					recommendedTransitionsIn: existing?.recommendedTransitionsIn ?? [],
					recommendedTransitionsOut: existing?.recommendedTransitionsOut ?? [],
					visualMotifs: existing?.visualMotifs ?? [],
					lyricalThemes: existing?.lyricalThemes ?? [],
					moods: uniqueStrings([...(existing?.moods ?? []), ...(item.moods ?? [])]),
					themes: uniqueStrings([...(existing?.themes ?? []), ...(item.themes ?? [])]),
					seasons: uniqueStrings([...(existing?.seasons ?? []), ...(item.seasons ?? [])]),
					tags: uniqueStrings([
						...(existing?.tags ?? []),
						...(item.tags ?? []),
						...(item.editorialTags ?? [])
					]),
					hookQuote: existing?.hookQuote ?? null,
					bestTrailerWindow: existing?.bestTrailerWindow ?? null,
					dossier: existing?.dossier ?? null,
					analyzedDspAt: existing?.analyzedDspAt ?? null,
					analyzedTranscriptAt: existing?.analyzedTranscriptAt ?? null,
					analyzedDossierAt: existing?.analyzedDossierAt ?? null,
					updatedAt: now
				};
				this.saveRecord(merged);
			}
		});
		tx(items);
		return { upserted: items.length };
	}

	/** Persist Tier 2 + 2.5 + 3 deep analysis results onto a canonical item record. */
	saveDeepAnalysis(input: {
		itemKey: string;
		sha256?: string | null;
		probe?: {
			durationSeconds?: number | null;
			width?: number | null;
			height?: number | null;
			fps?: number | null;
			videoCodec?: string | null;
			audioCodec?: string | null;
		} | null;
		intelligence?: MediaIntelligenceRecord | null;
		contactSheetPath?: string | null;
		transcript?: {
			text: string;
			language: string | null;
			wordCount: number;
			model: string;
			segments: TranscriptSegment[];
		} | null;
		dossier?: DirectorDossier | null;
		extraMoods?: string[];
		extraThemes?: string[];
		extraTags?: string[];
	}): DeepCatalogRecord {
		const existing = this.getByIdOrKey(input.itemKey);
		if (!existing) {
			throw new Error(`catalog_intelligence_item_not_found: ${input.itemKey}`);
		}
		const now = new Date().toISOString();
		const intel = input.intelligence ?? null;
		const tr = input.transcript ?? null;
		const dos = input.dossier ?? null;

		const updated: DeepCatalogRecord = {
			...existing,
			sha256: input.sha256 ?? intel?.sha256 ?? existing.sha256,
			durationSeconds:
				input.probe?.durationSeconds ?? intel?.durationSeconds ?? existing.durationSeconds,
			width: input.probe?.width ?? existing.width,
			height: input.probe?.height ?? existing.height,
			fps: input.probe?.fps ?? existing.fps,
			videoCodec: input.probe?.videoCodec ?? existing.videoCodec,
			audioCodec: input.probe?.audioCodec ?? existing.audioCodec,
			...(intel
				? {
						integratedLufs: intel.integratedLufs,
						truePeakDbtp: intel.truePeakDbtp,
						loudnessRangeLu: intel.loudnessRangeLu,
						bpm: intel.bpm,
						bpmConfidence: intel.bpmConfidence,
						energy: intel.energy,
						energyBand: intel.energyBand,
						introRmsDb: intel.introRmsDb,
						bodyRmsDb: intel.bodyRmsDb,
						tailRmsDb: intel.tailRmsDb,
						tailDecayDb: intel.tailDecayDb,
						headSilenceSec: intel.headSilenceSeconds,
						tailSilenceSec: intel.tailSilenceSeconds,
						headBlackSec: intel.headBlackSeconds,
						tailBlackSec: intel.tailBlackSeconds,
						openingCadence: intel.openingCadence,
						endingCadence: intel.endingCadence,
						recommendedExitTemplate: intel.recommendedExitTemplate,
						visualAnalysisVersion: Math.max(
							existing.visualAnalysisVersion,
							intel.visualAnalysisVersion ?? 0
						),
						sceneCutCount: intel.sceneCutCount ?? existing.sceneCutCount,
						cutsPerMinute: intel.cutsPerMinute ?? existing.cutsPerMinute,
						averageLuminance: intel.averageLuminance ?? existing.averageLuminance,
						averageSaturation: intel.averageSaturation ?? existing.averageSaturation,
						averageMotionDelta: intel.averageMotionDelta ?? existing.averageMotionDelta,
						visualPacing: intel.visualPacing ?? existing.visualPacing,
						visualTone: intel.visualTone ?? existing.visualTone,
						colorSaturation: intel.colorSaturation ?? existing.colorSaturation,
						dominantPalette: intel.dominantPalette ?? existing.dominantPalette,
						speechVsMusicHint: intel.speechVsMusicHint ?? existing.speechVsMusicHint,
						analyzedDspAt: intel.analyzedAt || now
					}
				: {}),
			...(input.contactSheetPath ? { contactSheetPath: input.contactSheetPath } : {}),
			...(tr
				? {
						transcriptText: tr.text,
						transcriptLanguage: tr.language,
						transcriptWordCount: tr.wordCount,
						transcriptModel: tr.model,
						transcriptSegments: tr.segments,
						analyzedTranscriptAt: now
					}
				: {}),
			...(dos
				? {
						dossierTier: dos.tier,
						dossierProvider: dos.provider,
						artStyle: dos.artStyle,
						oneLinePitch: dos.oneLinePitch,
						emotionalArc: dos.emotionalArc,
						explicitFlag: dos.explicitFlag,
						explicitReasons: dos.explicitReasons,
						idealShowSlots: dos.idealShowSlots,
						recommendedTransitionsIn: dos.recommendedTransitionsIn,
						recommendedTransitionsOut: dos.recommendedTransitionsOut,
						visualMotifs: dos.visualMotifs,
						lyricalThemes: dos.lyricalThemes,
						hookQuote: dos.hookQuote,
						bestTrailerWindow: dos.bestTrailerWindow,
						transcriptLanguage: dos.language ?? tr?.language ?? existing.transcriptLanguage,
						dossier: dos,
						analyzedDossierAt: now
					}
				: {}),
			moods: uniqueStrings([
				...existing.moods,
				...(intel?.moods ?? []),
				...(input.extraMoods ?? [])
			]),
			themes: uniqueStrings([
				...existing.themes,
				...(intel?.themes ?? []),
				...(dos?.lyricalThemes ?? []),
				...(input.extraThemes ?? [])
			]),
			seasons: uniqueStrings([...existing.seasons, ...(intel?.seasons ?? [])]),
			tags: uniqueStrings([
				...existing.tags,
				...(dos?.visualMotifs ?? []),
				...(input.extraTags ?? [])
			]),
			updatedAt: now
		};

		this.saveRecord(updated);
		return updated;
	}

	private saveRecord(r: DeepCatalogRecord): void {
		this.db
			.prepare(
				`INSERT INTO catalog_items (
					item_key, content_did, media_did, sha256, local_catalog_id,
					title, creator_name, handle, platform, kind, format, genre,
					duration_seconds, width, height, fps, video_codec, audio_codec,
					availability, primary_source_type, primary_source_name, primary_source_base_url,
					source_ids_json, description, airing_count, playlist_appearances, last_aired_at,
					never_aired, is_favorite, prior_episodes_json, signal_dossier_slug, signal_summary,
					integrated_lufs, true_peak_dbtp, loudness_range_lu, bpm, bpm_confidence,
					energy, energy_band, intro_rms_db, body_rms_db, tail_rms_db, tail_decay_db,
					head_silence_sec, tail_silence_sec, head_black_sec, tail_black_sec,
					opening_cadence, ending_cadence, recommended_exit_template,
					visual_analysis_version, scene_cut_count, cuts_per_minute,
					average_luminance, average_saturation, average_motion_delta,
					visual_pacing, visual_tone, color_saturation, dominant_palette, speech_vs_music_hint,
					contact_sheet_path, transcript_text, transcript_language, transcript_word_count,
					transcript_model, transcript_segments_json,
					dossier_tier, dossier_provider, art_style, one_line_pitch, emotional_arc,
					explicit_flag, explicit_reasons_json, ideal_show_slots_json,
					recommended_transitions_in_json, recommended_transitions_out_json,
					visual_motifs_json, lyrical_themes_json, moods_json, themes_json, seasons_json, tags_json,
					hook_quote, best_trailer_window_json, dossier_json,
					analyzed_dsp_at, analyzed_transcript_at, analyzed_dossier_at, updated_at
				) VALUES (
					@itemKey, @contentDid, @mediaDid, @sha256, @localCatalogId,
					@title, @creatorName, @handle, @platform, @kind, @format, @genre,
					@durationSeconds, @width, @height, @fps, @videoCodec, @audioCodec,
					@availability, @primarySourceType, @primarySourceName, @primarySourceBaseUrl,
					@sourceIdsJson, @description, @airingCount, @playlistAppearances, @lastAiredAt,
					@neverAired, @isFavorite, @priorEpisodesJson, @signalDossierSlug, @signalSummary,
					@integratedLufs, @truePeakDbtp, @loudnessRangeLu, @bpm, @bpmConfidence,
					@energy, @energyBand, @introRmsDb, @bodyRmsDb, @tailRmsDb, @tailDecayDb,
					@headSilenceSec, @tailSilenceSec, @headBlackSec, @tailBlackSec,
					@openingCadence, @endingCadence, @recommendedExitTemplate,
					@visualAnalysisVersion, @sceneCutCount, @cutsPerMinute,
					@averageLuminance, @averageSaturation, @averageMotionDelta,
					@visualPacing, @visualTone, @colorSaturation, @dominantPalette, @speechVsMusicHint,
					@contactSheetPath, @transcriptText, @transcriptLanguage, @transcriptWordCount,
					@transcriptModel, @transcriptSegmentsJson,
					@dossierTier, @dossierProvider, @artStyle, @oneLinePitch, @emotionalArc,
					@explicitFlag, @explicitReasonsJson, @idealShowSlotsJson,
					@recommendedTransitionsInJson, @recommendedTransitionsOutJson,
					@visualMotifsJson, @lyricalThemesJson, @moodsJson, @themesJson, @seasonsJson, @tagsJson,
					@hookQuote, @bestTrailerWindowJson, @dossierJson,
					@analyzedDspAt, @analyzedTranscriptAt, @analyzedDossierAt, @updatedAt
				)
				ON CONFLICT(item_key) DO UPDATE SET
					content_did=excluded.content_did,
					media_did=excluded.media_did,
					sha256=excluded.sha256,
					local_catalog_id=excluded.local_catalog_id,
					title=excluded.title,
					creator_name=excluded.creator_name,
					handle=excluded.handle,
					platform=excluded.platform,
					kind=excluded.kind,
					format=excluded.format,
					genre=excluded.genre,
					duration_seconds=excluded.duration_seconds,
					width=excluded.width,
					height=excluded.height,
					fps=excluded.fps,
					video_codec=excluded.video_codec,
					audio_codec=excluded.audio_codec,
					availability=excluded.availability,
					primary_source_type=excluded.primary_source_type,
					primary_source_name=excluded.primary_source_name,
					primary_source_base_url=excluded.primary_source_base_url,
					source_ids_json=excluded.source_ids_json,
					description=excluded.description,
					airing_count=excluded.airing_count,
					playlist_appearances=excluded.playlist_appearances,
					last_aired_at=excluded.last_aired_at,
					never_aired=excluded.never_aired,
					is_favorite=excluded.is_favorite,
					prior_episodes_json=excluded.prior_episodes_json,
					signal_dossier_slug=excluded.signal_dossier_slug,
					signal_summary=excluded.signal_summary,
					integrated_lufs=excluded.integrated_lufs,
					true_peak_dbtp=excluded.true_peak_dbtp,
					loudness_range_lu=excluded.loudness_range_lu,
					bpm=excluded.bpm,
					bpm_confidence=excluded.bpm_confidence,
					energy=excluded.energy,
					energy_band=excluded.energy_band,
					intro_rms_db=excluded.intro_rms_db,
					body_rms_db=excluded.body_rms_db,
					tail_rms_db=excluded.tail_rms_db,
					tail_decay_db=excluded.tail_decay_db,
					head_silence_sec=excluded.head_silence_sec,
					tail_silence_sec=excluded.tail_silence_sec,
					head_black_sec=excluded.head_black_sec,
					tail_black_sec=excluded.tail_black_sec,
					opening_cadence=excluded.opening_cadence,
					ending_cadence=excluded.ending_cadence,
					recommended_exit_template=excluded.recommended_exit_template,
					visual_analysis_version=excluded.visual_analysis_version,
					scene_cut_count=excluded.scene_cut_count,
					cuts_per_minute=excluded.cuts_per_minute,
					average_luminance=excluded.average_luminance,
					average_saturation=excluded.average_saturation,
					average_motion_delta=excluded.average_motion_delta,
					visual_pacing=excluded.visual_pacing,
					visual_tone=excluded.visual_tone,
					color_saturation=excluded.color_saturation,
					dominant_palette=excluded.dominant_palette,
					speech_vs_music_hint=excluded.speech_vs_music_hint,
					contact_sheet_path=excluded.contact_sheet_path,
					transcript_text=excluded.transcript_text,
					transcript_language=excluded.transcript_language,
					transcript_word_count=excluded.transcript_word_count,
					transcript_model=excluded.transcript_model,
					transcript_segments_json=excluded.transcript_segments_json,
					dossier_tier=excluded.dossier_tier,
					dossier_provider=excluded.dossier_provider,
					art_style=excluded.art_style,
					one_line_pitch=excluded.one_line_pitch,
					emotional_arc=excluded.emotional_arc,
					explicit_flag=excluded.explicit_flag,
					explicit_reasons_json=excluded.explicit_reasons_json,
					ideal_show_slots_json=excluded.ideal_show_slots_json,
					recommended_transitions_in_json=excluded.recommended_transitions_in_json,
					recommended_transitions_out_json=excluded.recommended_transitions_out_json,
					visual_motifs_json=excluded.visual_motifs_json,
					lyrical_themes_json=excluded.lyrical_themes_json,
					moods_json=excluded.moods_json,
					themes_json=excluded.themes_json,
					seasons_json=excluded.seasons_json,
					tags_json=excluded.tags_json,
					hook_quote=excluded.hook_quote,
					best_trailer_window_json=excluded.best_trailer_window_json,
					dossier_json=excluded.dossier_json,
					analyzed_dsp_at=excluded.analyzed_dsp_at,
					analyzed_transcript_at=excluded.analyzed_transcript_at,
					analyzed_dossier_at=excluded.analyzed_dossier_at,
					updated_at=excluded.updated_at`
			)
			.run({
				itemKey: r.itemKey,
				contentDid: r.contentDid,
				mediaDid: r.mediaDid,
				sha256: r.sha256,
				localCatalogId: r.localCatalogId,
				title: r.title,
				creatorName: r.creatorName,
				handle: r.handle,
				platform: r.platform,
				kind: r.kind,
				format: r.format,
				genre: r.genre,
				durationSeconds: r.durationSeconds,
				width: r.width,
				height: r.height,
				fps: r.fps,
				videoCodec: r.videoCodec,
				audioCodec: r.audioCodec,
				availability: r.availability,
				primarySourceType: r.primarySourceType,
				primarySourceName: r.primarySourceName,
				primarySourceBaseUrl: r.primarySourceBaseUrl,
				sourceIdsJson: JSON.stringify(r.sourceIds),
				description: r.description,
				airingCount: r.airingCount,
				playlistAppearances: r.playlistAppearances,
				lastAiredAt: r.lastAiredAt,
				neverAired: r.neverAired ? 1 : 0,
				isFavorite: r.isFavorite ? 1 : 0,
				priorEpisodesJson: JSON.stringify(r.priorEpisodes),
				signalDossierSlug: r.signalDossierSlug,
				signalSummary: r.signalSummary,
				integratedLufs: r.integratedLufs,
				truePeakDbtp: r.truePeakDbtp,
				loudnessRangeLu: r.loudnessRangeLu,
				bpm: r.bpm,
				bpmConfidence: r.bpmConfidence,
				energy: r.energy,
				energyBand: r.energyBand,
				introRmsDb: r.introRmsDb,
				bodyRmsDb: r.bodyRmsDb,
				tailRmsDb: r.tailRmsDb,
				tailDecayDb: r.tailDecayDb,
				headSilenceSec: r.headSilenceSec,
				tailSilenceSec: r.tailSilenceSec,
				headBlackSec: r.headBlackSec,
				tailBlackSec: r.tailBlackSec,
				openingCadence: r.openingCadence,
				endingCadence: r.endingCadence,
				recommendedExitTemplate: r.recommendedExitTemplate,
				visualAnalysisVersion: r.visualAnalysisVersion,
				sceneCutCount: r.sceneCutCount,
				cutsPerMinute: r.cutsPerMinute,
				averageLuminance: r.averageLuminance,
				averageSaturation: r.averageSaturation,
				averageMotionDelta: r.averageMotionDelta,
				visualPacing: r.visualPacing,
				visualTone: r.visualTone,
				colorSaturation: r.colorSaturation,
				dominantPalette: r.dominantPalette,
				speechVsMusicHint: r.speechVsMusicHint,
				contactSheetPath: r.contactSheetPath,
				transcriptText: r.transcriptText,
				transcriptLanguage: r.transcriptLanguage,
				transcriptWordCount: r.transcriptWordCount,
				transcriptModel: r.transcriptModel,
				transcriptSegmentsJson: JSON.stringify(r.transcriptSegments),
				dossierTier: r.dossierTier,
				dossierProvider: r.dossierProvider,
				artStyle: r.artStyle,
				oneLinePitch: r.oneLinePitch,
				emotionalArc: r.emotionalArc,
				explicitFlag: r.explicitFlag,
				explicitReasonsJson: JSON.stringify(r.explicitReasons),
				idealShowSlotsJson: JSON.stringify(r.idealShowSlots),
				recommendedTransitionsInJson: JSON.stringify(r.recommendedTransitionsIn),
				recommendedTransitionsOutJson: JSON.stringify(r.recommendedTransitionsOut),
				visualMotifsJson: JSON.stringify(r.visualMotifs),
				lyricalThemesJson: JSON.stringify(r.lyricalThemes),
				moodsJson: JSON.stringify(r.moods),
				themesJson: JSON.stringify(r.themes),
				seasonsJson: JSON.stringify(r.seasons),
				tagsJson: JSON.stringify(r.tags),
				hookQuote: r.hookQuote,
				bestTrailerWindowJson: r.bestTrailerWindow ? JSON.stringify(r.bestTrailerWindow) : null,
				dossierJson: r.dossier ? JSON.stringify(r.dossier) : null,
				analyzedDspAt: r.analyzedDspAt,
				analyzedTranscriptAt: r.analyzedTranscriptAt,
				analyzedDossierAt: r.analyzedDossierAt,
				updatedAt: r.updatedAt
			});
		this.syncFts(r);
	}

	listAll(): DeepCatalogRecord[] {
		const rows = this.db
			.prepare('SELECT * FROM catalog_items ORDER BY title COLLATE NOCASE ASC')
			.all() as Array<Record<string, unknown>>;
		return rows.map((row) => this.rowToRecord(row));
	}

	search(filters: DeepCatalogSearchFilters = {}): { total: number; items: DeepCatalogRecord[] } {
		const limit = Math.max(1, Math.min(200, filters.limit ?? 40));
		const where: string[] = [];
		const params: Record<string, unknown> = {};

		let fromSql = 'catalog_items ci';
		let orderSql = 'ORDER BY ci.visual_analysis_version DESC, ci.airing_count DESC, ci.title COLLATE NOCASE ASC';

		const q = (filters.query ?? '').trim();
		if (q) {
			const terms = q
				.replace(/[^a-zA-Z0-9\s'-]+/gu, ' ')
				.split(/\s+/u)
				.map((t) => t.trim())
				.filter((t) => t.length >= 2);
			if (terms.length > 0) {
				fromSql = 'catalog_fts fts JOIN catalog_items ci ON ci.item_key = fts.item_key';
				where.push('catalog_fts MATCH @ftsQuery');
				params.ftsQuery = terms.map((t) => `"${t.replace(/"/gu, '')}"*`).join(' AND ');
				orderSql = 'ORDER BY bm25(catalog_fts) ASC';
			}
		}

		if (filters.kind) {
			where.push('ci.kind = @kind');
			params.kind = filters.kind;
		}
		if (filters.sourceType) {
			where.push('ci.primary_source_type = @sourceType');
			params.sourceType = filters.sourceType;
		}
		if (filters.onlyShowrunnerCloud) {
			where.push("(ci.source_ids_json LIKE '%showrunner:%' OR ci.primary_source_type = 'showrunner')");
		}
		if (filters.energyBand) {
			where.push('ci.energy_band = @energyBand');
			params.energyBand = filters.energyBand;
		}
		if (filters.visualTone) {
			where.push('ci.visual_tone = @visualTone');
			params.visualTone = filters.visualTone;
		}
		if (filters.visualPacing) {
			where.push('ci.visual_pacing = @visualPacing');
			params.visualPacing = filters.visualPacing;
		}
		if (filters.dominantPalette) {
			where.push('ci.dominant_palette = @dominantPalette');
			params.dominantPalette = filters.dominantPalette;
		}
		if (filters.explicitFlag) {
			where.push('ci.explicit_flag = @explicitFlag');
			params.explicitFlag = filters.explicitFlag;
		}
		if (filters.language) {
			where.push('LOWER(ci.transcript_language) = LOWER(@language)');
			params.language = filters.language;
		}
		if (filters.neverAired === true) where.push('ci.never_aired = 1');
		if (filters.neverAired === false) where.push('ci.never_aired = 0');
		if (filters.onlyWithTranscript) where.push('ci.transcript_word_count > 0');
		if (filters.onlyWithVisualV2) where.push('ci.visual_analysis_version >= 2');
		if (filters.onlyWithContactSheet) where.push("ci.contact_sheet_path IS NOT NULL AND ci.contact_sheet_path != ''");
		if (filters.bpmMin !== undefined) {
			where.push('ci.bpm >= @bpmMin');
			params.bpmMin = filters.bpmMin;
		}
		if (filters.bpmMax !== undefined) {
			where.push('ci.bpm <= @bpmMax');
			params.bpmMax = filters.bpmMax;
		}
		if (filters.durationMin !== undefined) {
			where.push('ci.duration_seconds >= @durationMin');
			params.durationMin = filters.durationMin;
		}
		if (filters.durationMax !== undefined) {
			where.push('ci.duration_seconds <= @durationMax');
			params.durationMax = filters.durationMax;
		}

		const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
		const rows = this.db
			.prepare(`SELECT ci.* FROM ${fromSql} ${whereSql} ${orderSql}`)
			.all(params) as Array<Record<string, unknown>>;

		let records = rows.map((row) => this.rowToRecord(row));
		if (filters.mood) {
			const target = filters.mood.toLowerCase();
			records = records.filter((r) => r.moods.some((m) => m.toLowerCase() === target));
		}
		if (filters.theme) {
			const target = filters.theme.toLowerCase();
			records = records.filter(
				(r) =>
					r.themes.some((t) => t.toLowerCase() === target) ||
					r.lyricalThemes.some((t) => t.toLowerCase() === target)
			);
		}
		if (filters.season) {
			const target = filters.season.toLowerCase();
			records = records.filter((r) => r.seasons.some((s) => s.toLowerCase() === target));
		}
		if (filters.idealShowSlot) {
			records = records.filter((r) => r.idealShowSlots.includes(filters.idealShowSlot!));
		}

		return {
			total: records.length,
			items: records.slice(0, limit)
		};
	}

	getCoverageSummary(): DeepCatalogCoverageSummary {
		const agg = this.db
			.prepare(
				`SELECT
					COUNT(*) AS total_items,
					SUM(CASE WHEN analyzed_dsp_at IS NOT NULL OR integrated_lufs IS NOT NULL OR bpm IS NOT NULL THEN 1 ELSE 0 END) AS with_dsp,
					SUM(CASE WHEN visual_analysis_version >= 2 THEN 1 ELSE 0 END) AS with_visual_v2,
					SUM(CASE WHEN contact_sheet_path IS NOT NULL AND contact_sheet_path != '' THEN 1 ELSE 0 END) AS with_contact_sheet,
					SUM(CASE WHEN analyzed_transcript_at IS NOT NULL THEN 1 ELSE 0 END) AS with_transcript,
					SUM(CASE WHEN dossier_tier = 'deterministic_v2' THEN 1 ELSE 0 END) AS with_dossier_det,
					SUM(CASE WHEN dossier_tier = 'vision_llm_v3' THEN 1 ELSE 0 END) AS with_dossier_llm,
					SUM(CASE WHEN primary_source_type = 'showrunner' OR source_ids_json LIKE '%"showrunner:%' THEN 1 ELSE 0 END) AS sr_total,
					SUM(CASE WHEN (primary_source_type = 'showrunner' OR source_ids_json LIKE '%"showrunner:%') AND (analyzed_dsp_at IS NOT NULL OR integrated_lufs IS NOT NULL OR bpm IS NOT NULL) THEN 1 ELSE 0 END) AS sr_dsp,
					SUM(CASE WHEN (primary_source_type = 'showrunner' OR source_ids_json LIKE '%"showrunner:%') AND visual_analysis_version >= 2 THEN 1 ELSE 0 END) AS sr_v2,
					SUM(CASE WHEN (primary_source_type = 'showrunner' OR source_ids_json LIKE '%"showrunner:%') AND contact_sheet_path IS NOT NULL AND contact_sheet_path != '' THEN 1 ELSE 0 END) AS sr_sheet,
					SUM(CASE WHEN (primary_source_type = 'showrunner' OR source_ids_json LIKE '%"showrunner:%') AND analyzed_transcript_at IS NOT NULL THEN 1 ELSE 0 END) AS sr_tr,
					SUM(CASE WHEN (primary_source_type = 'showrunner' OR source_ids_json LIKE '%"showrunner:%') AND dossier_tier != 'none' THEN 1 ELSE 0 END) AS sr_dos
				 FROM catalog_items`
			)
			.get() as Record<string, number | null> | undefined;

		const groupCounts = (col: string, nonNullOnly = true): Record<string, number> => {
			const rows = this.db
				.prepare(
					`SELECT ${col} AS k, COUNT(*) AS c FROM catalog_items ${nonNullOnly ? `WHERE ${col} IS NOT NULL AND ${col} != ''` : ''} GROUP BY ${col}`
				)
				.all() as Array<{ k: string | null; c: number }>;
			const out: Record<string, number> = {};
			for (const r of rows) {
				const key = r.k ?? 'clean';
				out[key] = Number(r.c ?? 0);
			}
			return out;
		};

		const byExplicitFlag = groupCounts('explicit_flag', false);
		const byLanguage = groupCounts('transcript_language', true);
		const byVisualTone = groupCounts('visual_tone', true);
		const byDominantPalette = groupCounts('dominant_palette', true);

		const byIdealSlot: Record<string, number> = {};
		const slotRows = this.db
			.prepare(
				`SELECT ideal_show_slots_json FROM catalog_items WHERE ideal_show_slots_json IS NOT NULL AND ideal_show_slots_json != '[]'`
			)
			.all() as Array<{ ideal_show_slots_json: string }>;
		for (const row of slotRows) {
			for (const slot of parseJsonArray<string>(row.ideal_show_slots_json)) {
				byIdealSlot[slot] = (byIdealSlot[slot] ?? 0) + 1;
			}
		}

		return {
			schema: CATALOG_INTELLIGENCE_DB_SCHEMA,
			dbPath: this.dbPath,
			totalItems: Number(agg?.total_items ?? 0),
			showrunnerCloudTotal: Number(agg?.sr_total ?? 0),
			showrunnerCloudWithDsp: Number(agg?.sr_dsp ?? 0),
			showrunnerCloudWithVisualV2: Number(agg?.sr_v2 ?? 0),
			showrunnerCloudWithContactSheet: Number(agg?.sr_sheet ?? 0),
			showrunnerCloudWithTranscript: Number(agg?.sr_tr ?? 0),
			showrunnerCloudWithDossier: Number(agg?.sr_dos ?? 0),
			withDsp: Number(agg?.with_dsp ?? 0),
			withVisualV2: Number(agg?.with_visual_v2 ?? 0),
			withContactSheet: Number(agg?.with_contact_sheet ?? 0),
			withTranscript: Number(agg?.with_transcript ?? 0),
			withDossierDeterministic: Number(agg?.with_dossier_det ?? 0),
			withDossierVisionLlm: Number(agg?.with_dossier_llm ?? 0),
			byExplicitFlag,
			byLanguage,
			byIdealSlot,
			byVisualTone,
			byDominantPalette
		};
	}

	upsertEmbedding(input: {
		itemKey: string;
		modality: EmbeddingModality;
		modelId: string;
		dim: number;
		vectorBlob: Buffer;
		contentHash: string;
	}): void {
		const now = new Date().toISOString();
		this.db
			.prepare(
				`INSERT INTO catalog_embeddings (item_key, modality, model_id, dim, vector_blob, content_hash, updated_at)
				 VALUES (@itemKey, @modality, @modelId, @dim, @vectorBlob, @contentHash, @updatedAt)
				 ON CONFLICT(item_key, modality) DO UPDATE SET
				   model_id = excluded.model_id,
				   dim = excluded.dim,
				   vector_blob = excluded.vector_blob,
				   content_hash = excluded.content_hash,
				   updated_at = excluded.updated_at`
			)
			.run({
				itemKey: input.itemKey,
				modality: input.modality,
				modelId: input.modelId,
				dim: input.dim,
				vectorBlob: input.vectorBlob,
				contentHash: input.contentHash,
				updatedAt: now
			});
	}

	getEmbeddingMeta(
		itemKey: string,
		modality: EmbeddingModality
	): { contentHash: string; modelId: string } | null {
		const row = this.db
			.prepare(`SELECT content_hash, model_id FROM catalog_embeddings WHERE item_key = ? AND modality = ?`)
			.get(itemKey, modality) as { content_hash: string; model_id: string } | undefined;
		return row ? { contentHash: row.content_hash, modelId: row.model_id } : null;
	}

	listEmbeddings(modality: EmbeddingModality): CatalogEmbeddingRow[] {
		const rows = this.db
			.prepare(
				`SELECT item_key, modality, model_id, dim, vector_blob, content_hash, updated_at
				 FROM catalog_embeddings
				 WHERE modality = ?`
			)
			.all(modality) as Array<Record<string, unknown>>;
		return rows.map((r) => ({
			itemKey: String(r.item_key),
			modality: r.modality as EmbeddingModality,
			modelId: String(r.model_id),
			dim: Number(r.dim),
			vectorBlob: Buffer.from(r.vector_blob as Uint8Array),
			contentHash: String(r.content_hash),
			updatedAt: String(r.updated_at)
		}));
	}

	getEmbeddingStats(): {
		textNeuralCount: number;
		visualClipCount: number;
		sonicDspCount: number;
		similarityEdgeCount: number;
		modelsByModality: Record<string, string>;
	} {
		const counts = this.db
			.prepare(
				`SELECT modality, model_id, COUNT(*) AS c FROM catalog_embeddings GROUP BY modality, model_id`
			)
			.all() as Array<{ modality: string; model_id: string; c: number }>;
		let textNeuralCount = 0;
		let visualClipCount = 0;
		let sonicDspCount = 0;
		const modelsByModality: Record<string, string> = {};
		for (const row of counts) {
			if (row.modality === 'text_neural') textNeuralCount += row.c;
			if (row.modality === 'visual_clip') visualClipCount += row.c;
			if (row.modality === 'sonic_dsp') sonicDspCount += row.c;
			modelsByModality[row.modality] = row.model_id;
		}
		const edgeRow = this.db
			.prepare(`SELECT COUNT(*) AS c FROM catalog_similarity_edges`)
			.get() as { c: number } | undefined;
		return {
			textNeuralCount,
			visualClipCount,
			sonicDspCount,
			similarityEdgeCount: edgeRow?.c ?? 0,
			modelsByModality
		};
	}

	replaceAllSimilarityEdges(
		edges: readonly Omit<CatalogSimilarityEdge, 'updatedAt'>[]
	): number {
		const now = new Date().toISOString();
		const tx = this.db.transaction(() => {
			this.db.prepare(`DELETE FROM catalog_similarity_edges`).run();
			const insert = this.db.prepare(
				`INSERT OR REPLACE INTO catalog_similarity_edges
				 (source_key, target_key, edge_type, score, reason, updated_at)
				 VALUES (@sourceKey, @targetKey, @edgeType, @score, @reason, @updatedAt)`
			);
			for (const e of edges) {
				insert.run({ ...e, updatedAt: now });
			}
		});
		tx();
		return edges.length;
	}

	getSimilarityNeighbors(
		sourceKey: string,
		options?: { edgeType?: SimilarityEdgeType; limit?: number }
	): Array<CatalogSimilarityEdge & { target: DeepCatalogRecord }> {
		const limit = Math.max(1, Math.min(30, options?.limit ?? 10));
		const rows = options?.edgeType
			? (this.db
					.prepare(
						`SELECT ci.*,
						        e.source_key AS _edge_source_key,
						        e.target_key AS _edge_target_key,
						        e.edge_type AS _edge_type,
						        e.score AS _edge_score,
						        e.reason AS _edge_reason,
						        e.updated_at AS _edge_updated_at
						 FROM catalog_similarity_edges e
						 JOIN catalog_items ci ON ci.item_key = e.target_key
						 WHERE e.source_key = ? AND e.edge_type = ?
						 ORDER BY e.score DESC
						 LIMIT ?`
					)
					.all(sourceKey, options.edgeType, limit) as Array<Record<string, unknown>>)
			: (this.db
					.prepare(
						`SELECT ci.*,
						        e.source_key AS _edge_source_key,
						        e.target_key AS _edge_target_key,
						        e.edge_type AS _edge_type,
						        e.score AS _edge_score,
						        e.reason AS _edge_reason,
						        e.updated_at AS _edge_updated_at
						 FROM catalog_similarity_edges e
						 JOIN catalog_items ci ON ci.item_key = e.target_key
						 WHERE e.source_key = ?
						 ORDER BY e.score DESC
						 LIMIT ?`
					)
					.all(sourceKey, limit) as Array<Record<string, unknown>>);

		const out: Array<CatalogSimilarityEdge & { target: DeepCatalogRecord }> = [];
		for (const row of rows) {
			const target = this.rowToRecord(row);
			out.push({
				sourceKey: String(row._edge_source_key),
				targetKey: String(row._edge_target_key),
				edgeType: row._edge_type as SimilarityEdgeType,
				score: Number(row._edge_score),
				reason: String(row._edge_reason ?? ''),
				updatedAt: String(row._edge_updated_at),
				target
			});
		}
		return out;
	}

	searchFtsRanked(query: string, limit = 50): Array<{ itemKey: string; rank: number }> {
		const tokens = query
			.trim()
			.replace(/[^\p{L}\p{N}_]+/gu, ' ')
			.split(/\s+/)
			.filter((t) => t.length >= 2)
			.slice(0, 10);
		if (tokens.length === 0) return [];
		const matchExpr = tokens.map((t) => `"${t}"*`).join(' OR ');
		try {
			const rows = this.db
				.prepare(
					`SELECT item_key FROM catalog_fts WHERE catalog_fts MATCH ? ORDER BY bm25(catalog_fts) ASC LIMIT ?`
				)
				.all(matchExpr, limit) as Array<{ item_key: string }>;
			return rows.map((r, idx) => ({ itemKey: r.item_key, rank: idx + 1 }));
		} catch {
			return [];
		}
	}
}
