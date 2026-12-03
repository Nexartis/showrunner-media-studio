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
`;

export async function ensureSignalSchema(db: SignalDatabase): Promise<void> {
	await db.exec(SIGNAL_CORE_DDL);
	const now = new Date().toISOString();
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
}
