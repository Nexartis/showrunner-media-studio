PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS generation_jobs (
  job_id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  workflow_instance_id TEXT NOT NULL UNIQUE,
  revision_snapshot_sha256 TEXT NOT NULL,
  state TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 0 CHECK (revision >= 0),
  approved_max_usd REAL NOT NULL CHECK (approved_max_usd > 0),
  paid_submit_count INTEGER NOT NULL DEFAULT 0 CHECK (paid_submit_count BETWEEN 0 AND 1),
  provider_call_attempts INTEGER NOT NULL DEFAULT 0 CHECK (provider_call_attempts BETWEEN 0 AND 1),
  provider_job_id TEXT UNIQUE,
  provider_status TEXT,
  failure_class TEXT,
  failure_message TEXT,
  output_r2_key TEXT,
  output_marker_key TEXT,
  output_sha256 TEXT,
  output_byte_length INTEGER CHECK (output_byte_length IS NULL OR output_byte_length >= 0),
  output_content_type TEXT,
  output_r2_version TEXT,
  output_r2_etag TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS generation_state_events (
  job_id TEXT NOT NULL REFERENCES generation_jobs(job_id) ON DELETE CASCADE,
  revision INTEGER NOT NULL,
  state TEXT NOT NULL,
  reason TEXT,
  occurred_at TEXT NOT NULL,
  PRIMARY KEY (job_id, revision)
);

CREATE TABLE IF NOT EXISTS generation_queue_deliveries (
  message_id TEXT PRIMARY KEY,
  job_id TEXT,
  workflow_instance_id TEXT,
  attempts INTEGER NOT NULL CHECK (attempts >= 1),
  disposition TEXT NOT NULL,
  failure_class TEXT,
  recorded_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS generation_jobs_state_idx
  ON generation_jobs(state, updated_at);

CREATE INDEX IF NOT EXISTS generation_queue_deliveries_job_idx
  ON generation_queue_deliveries(job_id, recorded_at);
