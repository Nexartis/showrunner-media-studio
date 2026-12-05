// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Canonical SIGNAL 2.0 SQLite/D1 schema (idempotent CREATE TABLE IF NOT EXISTS).
// Aligned with Nexartis/nexartis-research-flipper schema.sql + migrations 0001..0026
// plus the show_broadcast_links bridge connecting Show Compiler shows to SIGNAL issues.

import type { SignalDatabase, SignalVoiceModel } from './types.ts';

export const DEFAULT_SIGNAL_VOICE_MODEL: SignalVoiceModel = {
	id: 'signal-editorial-v1',
	name: 'SIGNAL Editorial Voice',
	version: 1,
	vocabulary: {
		banned: [
			'game-changer',
			'game changer',
			'revolutionize',
			'revolutionary',
			'delve',
			'tapestry',
			'cutting-edge',
			'groundbreaking',
			'unleash',
			'paradigm shift',
			'synergy'
		],
		preferred: [
			'craft',
			'process',
			'premiere',
			'catalog',
			'attribution',
			'independent',
			'broadcast'
		]
	}
};

const SIGNAL_CORE_DDL = `
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS docs (
	slug TEXT PRIMARY KEY,
	title TEXT NOT NULL,
	category TEXT NOT NULL,
	source_path TEXT NOT NULL,
	excerpt TEXT NOT NULL DEFAULT '',
	word_count INTEGER NOT NULL DEFAULT 0,
	body TEXT NOT NULL,
	ingested_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_docs_category ON docs (category);

CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
	slug UNINDEXED,
	title,
	category,
	excerpt,
	body
);

CREATE TABLE IF NOT EXISTS research_documents (
	doc_slug TEXT PRIMARY KEY REFERENCES docs (slug) ON DELETE CASCADE,
	document_type TEXT NOT NULL DEFAULT 'creator',
	research_status TEXT NOT NULL DEFAULT 'needs_review',
	visibility TEXT NOT NULL DEFAULT 'internal',
	subject_key TEXT NOT NULL DEFAULT '',
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_docs_subject ON research_documents (subject_key);

CREATE TABLE IF NOT EXISTS research_sources (
	id TEXT PRIMARY KEY,
	url TEXT NOT NULL UNIQUE,
	label TEXT NOT NULL DEFAULT '',
	domain TEXT NOT NULL DEFAULT '',
	source_tier INTEGER NOT NULL DEFAULT 2,
	accessed_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_claims (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	claim_text TEXT NOT NULL,
	confidence TEXT NOT NULL DEFAULT 'observed',
	verified INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_claims_doc ON research_claims (doc_slug);

CREATE TABLE IF NOT EXISTS research_claim_sources (
	claim_id TEXT NOT NULL REFERENCES research_claims (id) ON DELETE CASCADE,
	source_id TEXT NOT NULL REFERENCES research_sources (id) ON DELETE CASCADE,
	PRIMARY KEY (claim_id, source_id)
);

CREATE TABLE IF NOT EXISTS pipeline_tasks (
	id TEXT PRIMARY KEY,
	issue_number INTEGER NOT NULL,
	topic_slug TEXT NOT NULL UNIQUE,
	title TEXT NOT NULL,
	subject TEXT NOT NULL,
	featured_work TEXT NOT NULL DEFAULT '',
	topic_kind TEXT NOT NULL CHECK (topic_kind IN ('new-creator', 'premiere')),
	stage TEXT NOT NULL CHECK (
		stage IN ('research', 'analysis', 'drafting', 'review', 'approved', 'published')
	),
	source_doc_slug TEXT REFERENCES docs (slug) ON DELETE SET NULL,
	selected_draft_id TEXT,
	current_article_id TEXT,
	editorial_section TEXT NOT NULL DEFAULT '',
	core_rank INTEGER,
	sort_order INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pipeline_tasks_stage ON pipeline_tasks (stage, sort_order);
CREATE INDEX IF NOT EXISTS idx_pipeline_tasks_issue ON pipeline_tasks (issue_number, sort_order);

CREATE TABLE IF NOT EXISTS research_topics (
	id TEXT PRIMARY KEY,
	pipeline_task_id TEXT REFERENCES pipeline_tasks (id) ON DELETE SET NULL,
	subject TEXT NOT NULL,
	subject_normalized TEXT NOT NULL DEFAULT '',
	topic_kind TEXT NOT NULL CHECK (
		topic_kind IN ('creator', 'new-creator', 'premiere', 'sponsor', 'tool', 'event', 'network')
	),
	featured_work TEXT NOT NULL DEFAULT '',
	seed_handles_json TEXT NOT NULL DEFAULT '[]',
	seed_urls_json TEXT NOT NULL DEFAULT '[]',
	notes TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'open' CHECK (
		status IN ('open', 'running', 'needs_operator', 'draft_ready', 'handed_off', 'cancelled')
	),
	source_doc_slug TEXT REFERENCES docs (slug) ON DELETE SET NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_topics_status ON research_topics (status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_research_topics_subject ON research_topics (subject_normalized);

CREATE TABLE IF NOT EXISTS research_runs (
	id TEXT PRIMARY KEY,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	mode TEXT NOT NULL DEFAULT 'full' CHECK (mode IN ('plan', 'discover', 'full')),
	plan_json TEXT NOT NULL DEFAULT '{}',
	status TEXT NOT NULL DEFAULT 'queued' CHECK (
		status IN ('queued', 'running', 'needs_operator', 'succeeded', 'failed', 'cancelled')
	),
	current_step TEXT NOT NULL DEFAULT 'plan',
	actor TEXT NOT NULL DEFAULT 'dashboard-operator',
	error_class TEXT,
	error_message TEXT,
	started_at TEXT,
	ended_at TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_runs_topic ON research_runs (topic_id, created_at DESC);

CREATE TABLE IF NOT EXISTS research_captures (
	id TEXT PRIMARY KEY,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	run_id TEXT REFERENCES research_runs (id) ON DELETE SET NULL,
	canonical_url TEXT NOT NULL,
	normalized_url TEXT NOT NULL,
	content_sha256 TEXT NOT NULL,
	storage_path TEXT NOT NULL,
	http_status INTEGER,
	retrieval_method TEXT NOT NULL DEFAULT 'url_fetch',
	title TEXT NOT NULL DEFAULT '',
	byte_size INTEGER NOT NULL DEFAULT 0,
	excerpt TEXT NOT NULL DEFAULT '',
	accessed_at TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_captures_topic ON research_captures (topic_id, accessed_at DESC);

CREATE TABLE IF NOT EXISTS research_run_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	run_id TEXT NOT NULL REFERENCES research_runs (id) ON DELETE CASCADE,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	event_type TEXT NOT NULL,
	step TEXT,
	adapter TEXT,
	payload_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_research_run_events_run ON research_run_events (run_id, id DESC);

CREATE TABLE IF NOT EXISTS drafts (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL REFERENCES pipeline_tasks (id) ON DELETE CASCADE,
	variant TEXT NOT NULL CHECK (variant IN ('creator-first', 'work-first', 'digest')),
	angle TEXT NOT NULL,
	title TEXT NOT NULL,
	dek TEXT NOT NULL,
	body TEXT NOT NULL,
	status TEXT NOT NULL DEFAULT 'proposed' CHECK (
		status IN ('proposed', 'selected', 'approved', 'superseded')
	),
	version INTEGER NOT NULL DEFAULT 1,
	generated_at TEXT NOT NULL,
	selected_at TEXT,
	approved_at TEXT,
	UNIQUE (task_id, variant, version)
);

CREATE INDEX IF NOT EXISTS idx_drafts_task ON drafts (task_id, status, variant);

CREATE TABLE IF NOT EXISTS articles (
	id TEXT PRIMARY KEY,
	task_id TEXT NOT NULL UNIQUE REFERENCES pipeline_tasks (id) ON DELETE CASCADE,
	title TEXT NOT NULL,
	dek TEXT NOT NULL DEFAULT '',
	body TEXT NOT NULL DEFAULT '',
	plain_text TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'review', 'approved', 'published')),
	revision INTEGER NOT NULL DEFAULT 1,
	word_count INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL,
	approved_at TEXT,
	published_at TEXT
);

CREATE TABLE IF NOT EXISTS article_revisions (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
	revision INTEGER NOT NULL,
	title TEXT NOT NULL,
	dek TEXT NOT NULL DEFAULT '',
	body TEXT NOT NULL,
	actor TEXT NOT NULL,
	note TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	UNIQUE (article_id, revision)
);

CREATE TABLE IF NOT EXISTS article_quality_reviews (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	article_id TEXT NOT NULL REFERENCES articles (id) ON DELETE CASCADE,
	article_revision INTEGER NOT NULL,
	voice_score INTEGER NOT NULL,
	citation_score INTEGER NOT NULL,
	findings_json TEXT NOT NULL DEFAULT '[]',
	actor TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_article_quality_reviews_article
	ON article_quality_reviews (article_id, article_revision DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS pipeline_events (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	task_id TEXT NOT NULL REFERENCES pipeline_tasks (id) ON DELETE CASCADE,
	draft_id TEXT REFERENCES drafts (id) ON DELETE SET NULL,
	article_id TEXT REFERENCES articles (id) ON DELETE SET NULL,
	event_type TEXT NOT NULL,
	actor TEXT NOT NULL,
	from_stage TEXT,
	to_stage TEXT,
	details TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS issue_workspaces (
	issue_number INTEGER PRIMARY KEY,
	title TEXT NOT NULL,
	mission TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'review', 'ready', 'published')),
	edition_json TEXT NOT NULL DEFAULT '{"columns":[]}',
	agent_mode TEXT NOT NULL DEFAULT 'guided' CHECK (agent_mode IN ('paused', 'guided', 'autonomous')),
	research_depth TEXT NOT NULL DEFAULT 'deep' CHECK (research_depth IN ('standard', 'deep', 'exhaustive')),
	source_policy TEXT NOT NULL DEFAULT 'public-attributable' CHECK (source_policy IN ('public-attributable', 'trusted-only')),
	published_at TEXT,
	published_by TEXT,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS show_broadcast_links (
	comp_id TEXT PRIMARY KEY,
	issue_number INTEGER NOT NULL REFERENCES issue_workspaces (issue_number) ON DELETE CASCADE,
	show_title TEXT NOT NULL,
	broadcast_date TEXT NOT NULL DEFAULT '',
	showrunner_name TEXT NOT NULL DEFAULT '',
	track_count INTEGER NOT NULL DEFAULT 0,
	lineup_json TEXT NOT NULL DEFAULT '[]',
	published_bundle_path TEXT,
	synced_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_show_links_issue ON show_broadcast_links (issue_number);

CREATE TABLE IF NOT EXISTS issue_publications (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	issue_number INTEGER NOT NULL REFERENCES issue_workspaces (issue_number) ON DELETE CASCADE,
	comp_id TEXT,
	title TEXT NOT NULL,
	bundle_dir TEXT NOT NULL,
	html_path TEXT NOT NULL,
	markdown_path TEXT NOT NULL,
	manifest_path TEXT NOT NULL,
	article_count INTEGER NOT NULL DEFAULT 0,
	actor TEXT NOT NULL,
	published_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS voice_models (
	id TEXT PRIMARY KEY,
	name TEXT NOT NULL,
	version INTEGER NOT NULL DEFAULT 1,
	active INTEGER NOT NULL DEFAULT 1,
	model_json TEXT NOT NULL,
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS app_settings (
	key TEXT PRIMARY KEY,
	value_json TEXT NOT NULL,
	updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS _signal_migrations (
	version INTEGER PRIMARY KEY,
	name TEXT NOT NULL,
	applied_at TEXT NOT NULL
);

/* ── Canonical Document Structure & Chunks (nexartis-research-flipper 0001 + 0014) ── */
CREATE TABLE IF NOT EXISTS research_sections (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	heading TEXT NOT NULL,
	semantic_group TEXT NOT NULL DEFAULT 'body',
	level INTEGER NOT NULL DEFAULT 2,
	position INTEGER NOT NULL DEFAULT 0,
	line_start INTEGER NOT NULL DEFAULT 1,
	body TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_research_sections_doc ON research_sections (doc_slug, position);

CREATE TABLE IF NOT EXISTS research_fields (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	normalized_key TEXT NOT NULL,
	markdown_value TEXT NOT NULL DEFAULT '',
	plain_value TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_research_fields_doc ON research_fields (doc_slug, normalized_key);

CREATE TABLE IF NOT EXISTS research_doc_chunks (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	heading_path TEXT NOT NULL DEFAULT '',
	position INTEGER NOT NULL DEFAULT 0,
	line_start INTEGER NOT NULL DEFAULT 1,
	token_count INTEGER NOT NULL DEFAULT 0,
	chunker_version TEXT NOT NULL DEFAULT 'v2',
	body TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_doc_chunks_doc ON research_doc_chunks (doc_slug, position);

CREATE VIRTUAL TABLE IF NOT EXISTS research_doc_chunk_fts USING fts5(
	chunk_id UNINDEXED,
	doc_slug UNINDEXED,
	heading_path,
	body,
	tokenize = 'porter unicode61'
);

/* ── Canonical Entity & Ontology Knowledge Graph (0001 + 0015 + 0016 + 0019 + 0020) ── */
CREATE TABLE IF NOT EXISTS research_entities (
	id TEXT PRIMARY KEY,
	canonical_name TEXT NOT NULL,
	normalized_name TEXT NOT NULL,
	entity_type TEXT NOT NULL DEFAULT 'creator',
	entity_subtype TEXT NOT NULL DEFAULT '',
	summary TEXT NOT NULL DEFAULT '',
	visibility TEXT NOT NULL DEFAULT 'internal',
	aliases_json TEXT NOT NULL DEFAULT '[]',
	metadata_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL,
	updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_entities_norm ON research_entities (normalized_name, entity_type);

CREATE TABLE IF NOT EXISTS research_document_entities (
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	role TEXT NOT NULL DEFAULT 'mentioned',
	PRIMARY KEY (doc_slug, entity_id, role)
);

CREATE TABLE IF NOT EXISTS research_entity_mentions (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	claim_id TEXT REFERENCES research_claims (id) ON DELETE CASCADE,
	entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	surface_form TEXT NOT NULL,
	evidence TEXT NOT NULL DEFAULT '',
	char_start INTEGER NOT NULL DEFAULT 0,
	char_end INTEGER NOT NULL DEFAULT 0,
	confidence REAL NOT NULL DEFAULT 0.85,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_entity_mentions_entity ON research_entity_mentions (entity_id, doc_slug);

CREATE TABLE IF NOT EXISTS research_relationships (
	id TEXT PRIMARY KEY,
	source_entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	target_entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	source_doc_slug TEXT REFERENCES docs (slug) ON DELETE SET NULL,
	target_doc_slug TEXT REFERENCES docs (slug) ON DELETE SET NULL,
	relationship_type TEXT NOT NULL,
	context TEXT NOT NULL DEFAULT '',
	claim_id TEXT REFERENCES research_claims (id) ON DELETE SET NULL,
	confidence REAL NOT NULL DEFAULT 0.8,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_rel_src ON research_relationships (source_entity_id, relationship_type);
CREATE INDEX IF NOT EXISTS idx_research_rel_tgt ON research_relationships (target_entity_id, relationship_type);

CREATE TABLE IF NOT EXISTS research_entity_merge_proposals (
	id TEXT PRIMARY KEY,
	winner_entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	loser_entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	blocking_score REAL NOT NULL DEFAULT 0,
	judgment TEXT NOT NULL DEFAULT 'possible_match',
	rationale TEXT NOT NULL DEFAULT '',
	confidence REAL NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'reversed')),
	decided_by TEXT,
	decided_at TEXT,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_merge_proposals_status ON research_entity_merge_proposals (status, blocking_score DESC);

CREATE TABLE IF NOT EXISTS research_entity_merges (
	id TEXT PRIMARY KEY,
	proposal_id TEXT REFERENCES research_entity_merge_proposals (id) ON DELETE SET NULL,
	winner_entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	loser_entity_id TEXT NOT NULL REFERENCES research_entities (id) ON DELETE CASCADE,
	loser_snapshot_json TEXT NOT NULL DEFAULT '{}',
	merged_by TEXT NOT NULL DEFAULT 'operator',
	merged_at TEXT NOT NULL,
	unmerged_at TEXT
);

CREATE TABLE IF NOT EXISTS research_entity_merge_links (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	merge_id TEXT NOT NULL REFERENCES research_entity_merges (id) ON DELETE CASCADE,
	table_name TEXT NOT NULL,
	row_key TEXT NOT NULL,
	previous_entity_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_claim_conflicts (
	id TEXT PRIMARY KEY,
	entity_id TEXT REFERENCES research_entities (id) ON DELETE CASCADE,
	claim_a_id TEXT NOT NULL REFERENCES research_claims (id) ON DELETE CASCADE,
	claim_b_id TEXT NOT NULL REFERENCES research_claims (id) ON DELETE CASCADE,
	conflict_kind TEXT NOT NULL DEFAULT 'factual' CHECK (conflict_kind IN ('temporal', 'factual', 'opinion', 'state_divergence')),
	resolution TEXT NOT NULL DEFAULT 'open' CHECK (resolution IN ('open', 'superseded', 'credibility', 'keep_both')),
	winner_claim_id TEXT REFERENCES research_claims (id) ON DELETE SET NULL,
	rationale TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL,
	resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS research_metrics (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	entity_id TEXT REFERENCES research_entities (id) ON DELETE SET NULL,
	metric_type TEXT NOT NULL,
	raw_value TEXT NOT NULL,
	numeric_value REAL,
	unit TEXT NOT NULL DEFAULT '',
	platform TEXT NOT NULL DEFAULT '',
	captured_at TEXT NOT NULL,
	approximate INTEGER NOT NULL DEFAULT 0,
	volatile INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS research_timeline_events (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	entity_id TEXT REFERENCES research_entities (id) ON DELETE SET NULL,
	date_raw TEXT NOT NULL,
	date_normalized TEXT NOT NULL DEFAULT '',
	approximate INTEGER NOT NULL DEFAULT 0,
	event_text TEXT NOT NULL,
	source_url TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS research_tasks (
	id TEXT PRIMARY KEY,
	doc_slug TEXT REFERENCES docs (slug) ON DELETE CASCADE,
	topic_id TEXT REFERENCES research_topics (id) ON DELETE CASCADE,
	task_text TEXT NOT NULL,
	state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'answered', 'deferred')),
	priority INTEGER NOT NULL DEFAULT 2,
	blocker INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_editorial_notes (
	id TEXT PRIMARY KEY,
	doc_slug TEXT NOT NULL REFERENCES docs (slug) ON DELETE CASCADE,
	note_kind TEXT NOT NULL DEFAULT 'guidance',
	note_text TEXT NOT NULL,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_issue_appearances (
	id TEXT PRIMARY KEY,
	task_id TEXT REFERENCES pipeline_tasks (id) ON DELETE SET NULL,
	issue_number INTEGER NOT NULL,
	comp_id TEXT,
	doc_slug TEXT REFERENCES docs (slug) ON DELETE SET NULL,
	subject_entity_id TEXT REFERENCES research_entities (id) ON DELETE SET NULL,
	content_did TEXT NOT NULL DEFAULT '',
	creator_did TEXT NOT NULL DEFAULT '',
	featured_work TEXT NOT NULL DEFAULT '',
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_issue_appearances_entity ON research_issue_appearances (subject_entity_id, issue_number DESC);

CREATE TABLE IF NOT EXISTS creator_entity_links (
	entity_id TEXT PRIMARY KEY REFERENCES research_entities (id) ON DELETE CASCADE,
	creator_key TEXT NOT NULL UNIQUE,
	creator_did TEXT NOT NULL DEFAULT '',
	creator_email TEXT NOT NULL DEFAULT '',
	primary_handle TEXT NOT NULL DEFAULT '',
	primary_platform TEXT NOT NULL DEFAULT 'x',
	verified_by TEXT NOT NULL DEFAULT 'monster',
	synced_to_branding_at TEXT,
	updated_at TEXT NOT NULL
);

/* ── Recursive Research Monster: Frontier, Media, Hybrid Vectors, Gaps (0004..0022) ── */
CREATE TABLE IF NOT EXISTS research_run_steps (
	id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL REFERENCES research_runs (id) ON DELETE CASCADE,
	step TEXT NOT NULL,
	adapter TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'running',
	output_json TEXT NOT NULL DEFAULT '{}',
	started_at TEXT NOT NULL,
	ended_at TEXT
);

CREATE TABLE IF NOT EXISTS research_url_candidates (
	id TEXT PRIMARY KEY,
	run_id TEXT NOT NULL REFERENCES research_runs (id) ON DELETE CASCADE,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	url TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	snippet TEXT NOT NULL DEFAULT '',
	source_tier INTEGER NOT NULL DEFAULT 2,
	authority REAL NOT NULL DEFAULT 0.5,
	discovery_adapter TEXT NOT NULL DEFAULT 'exa',
	score REAL NOT NULL DEFAULT 0.5,
	selected INTEGER NOT NULL DEFAULT 1,
	capture_id TEXT REFERENCES research_captures (id) ON DELETE SET NULL,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_url_candidates_run ON research_url_candidates (run_id, score DESC);

CREATE TABLE IF NOT EXISTS research_topic_captures (
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	capture_id TEXT NOT NULL REFERENCES research_captures (id) ON DELETE CASCADE,
	role TEXT NOT NULL DEFAULT 'source',
	PRIMARY KEY (topic_id, capture_id)
);

CREATE TABLE IF NOT EXISTS research_capture_extractions (
	id TEXT PRIMARY KEY,
	capture_id TEXT NOT NULL REFERENCES research_captures (id) ON DELETE CASCADE,
	extractor_version TEXT NOT NULL DEFAULT 'v2',
	payload_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_compile_previews (
	id TEXT PRIMARY KEY,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	run_id TEXT REFERENCES research_runs (id) ON DELETE SET NULL,
	markdown TEXT NOT NULL,
	guard_warnings_json TEXT NOT NULL DEFAULT '[]',
	status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'accepted', 'rejected')),
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_url_frontier (
	id TEXT PRIMARY KEY,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	parent_capture_id TEXT REFERENCES research_captures (id) ON DELETE SET NULL,
	url TEXT NOT NULL,
	title TEXT NOT NULL DEFAULT '',
	depth INTEGER NOT NULL DEFAULT 1,
	relevance_score REAL NOT NULL DEFAULT 0.5,
	priority_score REAL NOT NULL DEFAULT 0.5,
	on_target INTEGER NOT NULL DEFAULT 1,
	category TEXT NOT NULL DEFAULT 'profile',
	status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'fetched', 'skipped', 'failed')),
	reject_reason TEXT NOT NULL DEFAULT '',
	attempt_count INTEGER NOT NULL DEFAULT 0,
	max_attempts INTEGER NOT NULL DEFAULT 3,
	last_error_class TEXT NOT NULL DEFAULT '',
	next_retry_at TEXT,
	discovered_at TEXT NOT NULL,
	fetched_at TEXT,
	UNIQUE (topic_id, url)
);
CREATE INDEX IF NOT EXISTS idx_url_frontier_queue ON research_url_frontier (topic_id, status, priority_score DESC);

CREATE TABLE IF NOT EXISTS research_media (
	id TEXT PRIMARY KEY,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	capture_id TEXT REFERENCES research_captures (id) ON DELETE SET NULL,
	kind TEXT NOT NULL DEFAULT 'image' CHECK (kind IN ('image', 'video', 'audio', 'thumbnail', 'og_image', 'favicon')),
	source_url TEXT NOT NULL,
	storage_path TEXT NOT NULL,
	content_sha256 TEXT NOT NULL,
	mime TEXT NOT NULL DEFAULT 'image/jpeg',
	width INTEGER,
	height INTEGER,
	byte_size INTEGER NOT NULL DEFAULT 0,
	alt_text TEXT NOT NULL DEFAULT '',
	relevance_score REAL NOT NULL DEFAULT 0.6,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_research_media_topic ON research_media (topic_id, relevance_score DESC);

CREATE TABLE IF NOT EXISTS research_summaries (
	id TEXT PRIMARY KEY,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	direction TEXT NOT NULL DEFAULT 'overview',
	body TEXT NOT NULL,
	model TEXT NOT NULL DEFAULT 'deterministic',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_capture_index (
	capture_id TEXT PRIMARY KEY REFERENCES research_captures (id) ON DELETE CASCADE,
	topic_id TEXT NOT NULL REFERENCES research_topics (id) ON DELETE CASCADE,
	title TEXT NOT NULL DEFAULT '',
	body_text TEXT NOT NULL DEFAULT '',
	categories_json TEXT NOT NULL DEFAULT '[]',
	token_count INTEGER NOT NULL DEFAULT 0,
	indexed_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS research_capture_fts USING fts5(
	capture_id UNINDEXED,
	topic_id UNINDEXED,
	title,
	body_text,
	tokenize = 'porter unicode61'
);

CREATE TABLE IF NOT EXISTS research_index_chunks (
	id TEXT PRIMARY KEY,
	topic_id TEXT REFERENCES research_topics (id) ON DELETE CASCADE,
	doc_slug TEXT REFERENCES docs (slug) ON DELETE CASCADE,
	source_kind TEXT NOT NULL DEFAULT 'doc',
	modality TEXT NOT NULL DEFAULT 'text',
	chunk_text TEXT NOT NULL,
	embed_model TEXT NOT NULL DEFAULT 'hash_ngram_v1',
	embed_dim INTEGER NOT NULL DEFAULT 128,
	vector_b64 TEXT NOT NULL,
	vector_norm REAL NOT NULL DEFAULT 1.0,
	created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_index_chunks_topic ON research_index_chunks (topic_id, source_kind);

CREATE VIRTUAL TABLE IF NOT EXISTS research_chunk_fts USING fts5(
	chunk_id UNINDEXED,
	topic_id UNINDEXED,
	source_kind UNINDEXED,
	chunk_text,
	tokenize = 'porter unicode61'
);

CREATE TABLE IF NOT EXISTS research_index_jobs (
	id TEXT PRIMARY KEY,
	topic_id TEXT REFERENCES research_topics (id) ON DELETE CASCADE,
	embed_model TEXT NOT NULL DEFAULT 'hash_ngram_v1',
	chunk_count INTEGER NOT NULL DEFAULT 0,
	status TEXT NOT NULL DEFAULT 'succeeded',
	error_class TEXT,
	created_at TEXT NOT NULL,
	completed_at TEXT
);

CREATE TABLE IF NOT EXISTS research_query_runs (
	id TEXT PRIMARY KEY,
	query TEXT NOT NULL,
	topic_id TEXT,
	hit_count INTEGER NOT NULL DEFAULT 0,
	max_score REAL NOT NULL DEFAULT 0,
	sufficiency TEXT NOT NULL DEFAULT 'partial',
	disposition TEXT NOT NULL DEFAULT 'answered',
	reranked INTEGER NOT NULL DEFAULT 0,
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS research_gaps (
	id TEXT PRIMARY KEY,
	topic_id TEXT REFERENCES research_topics (id) ON DELETE CASCADE,
	gap_kind TEXT NOT NULL DEFAULT 'coverage' CHECK (gap_kind IN ('query', 'coverage', 'structural')),
	description TEXT NOT NULL,
	suggested_query TEXT NOT NULL DEFAULT '',
	status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'seeded', 'resolved')),
	created_at TEXT NOT NULL
);

/* ── Editorial 2.0 & Companion Decks (0003 + 0023 + 0026) ── */
CREATE TABLE IF NOT EXISTS editorial_agent_runs (
	id TEXT PRIMARY KEY,
	issue_number INTEGER NOT NULL REFERENCES issue_workspaces (issue_number) ON DELETE CASCADE,
	comp_id TEXT,
	mode TEXT NOT NULL DEFAULT 'guided',
	status TEXT NOT NULL DEFAULT 'running',
	steps_json TEXT NOT NULL DEFAULT '[]',
	actor TEXT NOT NULL DEFAULT 'agent-os',
	started_at TEXT NOT NULL,
	ended_at TEXT
);

CREATE TABLE IF NOT EXISTS voice_model_revisions (
	id INTEGER PRIMARY KEY AUTOINCREMENT,
	voice_model_id TEXT NOT NULL REFERENCES voice_models (id) ON DELETE CASCADE,
	version INTEGER NOT NULL,
	model_json TEXT NOT NULL,
	actor TEXT NOT NULL DEFAULT 'operator',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS media_assets (
	id TEXT PRIMARY KEY,
	task_id TEXT REFERENCES pipeline_tasks (id) ON DELETE CASCADE,
	issue_number INTEGER REFERENCES issue_workspaces (issue_number) ON DELETE CASCADE,
	kind TEXT NOT NULL DEFAULT 'image',
	label TEXT NOT NULL DEFAULT '',
	uri TEXT NOT NULL,
	platform_checklist_json TEXT NOT NULL DEFAULT '{}',
	created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS deck_projects (
	id TEXT PRIMARY KEY,
	issue_number INTEGER REFERENCES issue_workspaces (issue_number) ON DELETE SET NULL,
	report_kind TEXT NOT NULL DEFAULT 'broadcast-recap',
	title TEXT NOT NULL,
	spec_json TEXT NOT NULL DEFAULT '{}',
	updated_at TEXT NOT NULL,
	created_at TEXT NOT NULL
);
`;

async function safeAlterColumn(db: SignalDatabase, table: string, columnDef: string): Promise<void> {
	try {
		await db.exec(`ALTER TABLE ${table} ADD COLUMN ${columnDef};`);
	} catch {
		// Column already exists — idempotent
	}
}

export async function ensureSignalSchema(db: SignalDatabase): Promise<void> {
	await db.exec(SIGNAL_CORE_DDL);
	await safeAlterColumn(db, 'research_runs', `budget_json TEXT NOT NULL DEFAULT '{}'`);
	await safeAlterColumn(db, 'research_topics', `research_depth TEXT NOT NULL DEFAULT 'deep'`);
	await safeAlterColumn(db, 'drafts', `format TEXT NOT NULL DEFAULT 'signal-article'`);
	await safeAlterColumn(db, 'articles', `format TEXT NOT NULL DEFAULT 'signal-article'`);
	await safeAlterColumn(db, 'articles', `body_html TEXT NOT NULL DEFAULT ''`);
	await safeAlterColumn(db, 'articles', `spread_template TEXT NOT NULL DEFAULT 'creator-spotlight'`);
	await safeAlterColumn(db, 'pipeline_tasks', `spread_template TEXT NOT NULL DEFAULT 'creator-spotlight'`);
	await safeAlterColumn(db, 'pipeline_tasks', `hero_media_uri TEXT NOT NULL DEFAULT ''`);
	await safeAlterColumn(db, 'issue_publications', `pdf_path TEXT`);
	await safeAlterColumn(db, 'issue_publications', `receipt_id TEXT`);
	await safeAlterColumn(db, 'research_url_frontier', `attempt_count INTEGER NOT NULL DEFAULT 0`);
	await safeAlterColumn(db, 'research_url_frontier', `max_attempts INTEGER NOT NULL DEFAULT 3`);
	await safeAlterColumn(db, 'research_url_frontier', `last_error_class TEXT NOT NULL DEFAULT ''`);
	await safeAlterColumn(db, 'research_url_frontier', `next_retry_at TEXT`);
	const now = new Date().toISOString();
	await db
		.prepare(
			`INSERT OR IGNORE INTO _signal_migrations (version, name, applied_at) VALUES (2, 'canonical_signal_ontology_monster_v2', ?)`
		)
		.bind(now)
		.run();
	await db
		.prepare(
			`INSERT OR IGNORE INTO voice_models (id, name, version, active, model_json, created_at, updated_at)
			 VALUES (?, ?, ?, 1, ?, ?, ?)`
		)
		.bind(
			DEFAULT_SIGNAL_VOICE_MODEL.id,
			DEFAULT_SIGNAL_VOICE_MODEL.name,
			DEFAULT_SIGNAL_VOICE_MODEL.version,
			JSON.stringify(DEFAULT_SIGNAL_VOICE_MODEL),
			now,
			now
		)
		.run();
	const defaultSettings: Array<[string, Record<string, unknown>]> = [
		['ai', { defaultProvider: 'openrouter', temperature: 0.35 }],
		['adapters', { exa: true, jinaSearch: true, jinaReader: true, ytDlp: true, duckduckgo: true }],
		['embed', { model: 'hash_ngram_v1', dimensions: 128 }],
		['pipeline', { maxDepth: 3, maxWaves: 3, maxFetchesPerWave: 6, sourcePolicy: 'public-attributable' }]
	];
	for (const [key, val] of defaultSettings) {
		await db
			.prepare(`INSERT OR IGNORE INTO app_settings (key, value_json, updated_at) VALUES (?, ?, ?)`)
			.bind(key, JSON.stringify(val), now)
			.run();
	}
}
