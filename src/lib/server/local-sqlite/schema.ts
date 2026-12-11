// SPDX-License-Identifier: MIT
export interface SqliteMigration {
	version: number;
	name: string;
	sql: string;
	requiresForeignKeysOff?: boolean;
}

export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
	{
		version: 1,
		name: 'control-plane-v1',
		sql: `
CREATE TABLE projects (
  id TEXT PRIMARY KEY,
  tenant_ref TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE TABLE project_specs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  schema_name TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  spec_sha256 TEXT NOT NULL CHECK (length(spec_sha256) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(project_id, revision),
  UNIQUE(project_id, spec_sha256)
) STRICT;

CREATE TRIGGER project_specs_immutable_update
BEFORE UPDATE ON project_specs BEGIN
  SELECT RAISE(ABORT, 'project specs are immutable');
END;

CREATE TRIGGER project_specs_immutable_delete
BEFORE DELETE ON project_specs BEGIN
  SELECT RAISE(ABORT, 'project specs are immutable');
END;

CREATE TABLE generation_jobs (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  spec_id TEXT NOT NULL REFERENCES project_specs(id) ON DELETE RESTRICT,
  state TEXT NOT NULL,
  state_revision INTEGER NOT NULL CHECK (state_revision >= 0),
  provider_job_id TEXT,
  request_digest TEXT,
  submission_started_at TEXT,
  submission_confirmed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX generation_jobs_state_idx ON generation_jobs(state, updated_at);

CREATE TABLE job_state_revisions (
  job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  state TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  reason TEXT,
  PRIMARY KEY(job_id, revision)
) STRICT;

CREATE TABLE submission_attempts (
  idempotency_key TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  request_digest TEXT NOT NULL CHECK (length(request_digest) = 64),
  status TEXT NOT NULL CHECK (status IN ('begun', 'confirmed')),
  provider_job_id TEXT,
  begun_at TEXT NOT NULL,
  confirmed_at TEXT
) STRICT;

CREATE TABLE idempotency_keys (
  scope TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  response_json TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY(scope, idempotency_key)
) STRICT;

CREATE TABLE outbox (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  aggregate_type TEXT NOT NULL,
  aggregate_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'dispatched', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  available_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  dispatched_at TEXT
) STRICT;

CREATE INDEX outbox_pending_idx ON outbox(status, available_at, created_at);

CREATE TABLE custody_artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  role TEXT NOT NULL,
  private_locator TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK (byte_length >= 0),
  media_type TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, role, sha256)
) STRICT;

CREATE TABLE approvals (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  artifact_id TEXT NOT NULL REFERENCES custody_artifacts(id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  actor_id TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(job_id, output_sha256, actor_id, authority_decision_id)
) STRICT;

CREATE TABLE receipts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES generation_jobs(id) ON DELETE RESTRICT,
  approval_id TEXT REFERENCES approvals(id) ON DELETE RESTRICT,
  receipt_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  created_at TEXT NOT NULL
) STRICT;
`
	},
	{
		version: 2,
		name: 'durable-local-execution-v2',
		sql: `
ALTER TABLE outbox ADD COLUMN delivery_state TEXT NOT NULL DEFAULT 'pending'
  CHECK (delivery_state IN ('pending', 'in_flight', 'submission_unknown', 'acknowledged', 'failed'));
ALTER TABLE outbox ADD COLUMN updated_at TEXT;
ALTER TABLE outbox ADD COLUMN effect_started_at TEXT;
ALTER TABLE outbox ADD COLUMN acknowledged_at TEXT;
ALTER TABLE outbox ADD COLUMN provider_job_id TEXT;
ALTER TABLE outbox ADD COLUMN failure_reason TEXT;

UPDATE outbox
SET delivery_state = CASE status
  WHEN 'dispatched' THEN 'acknowledged'
  ELSE status
END,
updated_at = created_at,
acknowledged_at = CASE WHEN status = 'dispatched' THEN dispatched_at ELSE NULL END;

CREATE INDEX outbox_delivery_idx
ON outbox(delivery_state, aggregate_id, available_at, created_at);

CREATE TABLE fixture_generation_specs (
  job_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  brief_revision INTEGER NOT NULL CHECK (brief_revision >= 1),
  prompt TEXT NOT NULL,
  resolution TEXT NOT NULL CHECK (resolution = '1080p'),
  aspect_ratio TEXT NOT NULL CHECK (aspect_ratio = '16:9'),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds IN (8, 10, 12)),
  spec_digest TEXT NOT NULL CHECK (length(spec_digest) = 64),
  submission_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER fixture_generation_specs_immutable_update
BEFORE UPDATE ON fixture_generation_specs BEGIN
  SELECT RAISE(ABORT, 'fixture generation specs are immutable');
END;

CREATE TRIGGER fixture_generation_specs_immutable_delete
BEFORE DELETE ON fixture_generation_specs BEGIN
  SELECT RAISE(ABORT, 'fixture generation specs are immutable');
END;

CREATE TABLE fixture_generation_jobs (
  id TEXT PRIMARY KEY REFERENCES fixture_generation_specs(job_id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL,
  state TEXT NOT NULL,
  state_revision INTEGER NOT NULL CHECK (state_revision >= 0),
  submitted_by TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  provider_job_id TEXT,
  credential_state TEXT NOT NULL CHECK (credential_state = 'not_configured'),
  poll_count INTEGER NOT NULL DEFAULT 0 CHECK (poll_count >= 0),
  recovery_note TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX fixture_generation_jobs_project_idx
ON fixture_generation_jobs(project_id, created_at DESC);

CREATE TABLE fixture_generation_state_revisions (
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 0),
  state TEXT NOT NULL,
  changed_at TEXT NOT NULL,
  reason TEXT,
  PRIMARY KEY(job_id, revision)
) STRICT;
`
	},
	{
		version: 3,
		name: 'fixture-media-truth-v3',
		sql: `
ALTER TABLE fixture_generation_jobs ADD COLUMN failure_reason TEXT;

CREATE TABLE fixture_media_artifacts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('raw', 'delivery')),
  private_locator TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  media_type TEXT NOT NULL CHECK (media_type = 'video/mp4'),
  probe_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, role),
  UNIQUE(job_id, sha256)
) STRICT;

CREATE TRIGGER fixture_media_artifacts_immutable_update
BEFORE UPDATE ON fixture_media_artifacts BEGIN
  SELECT RAISE(ABORT, 'fixture media artifacts are immutable');
END;

CREATE TRIGGER fixture_media_artifacts_immutable_delete
BEFORE DELETE ON fixture_media_artifacts BEGIN
  SELECT RAISE(ABORT, 'fixture media artifacts are immutable');
END;

CREATE TABLE fixture_media_evidence (
  job_id TEXT PRIMARY KEY REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  raw_artifact_id TEXT REFERENCES fixture_media_artifacts(id) ON DELETE RESTRICT,
  delivery_artifact_id TEXT REFERENCES fixture_media_artifacts(id) ON DELETE RESTRICT,
  qc_status TEXT NOT NULL CHECK (qc_status IN ('passed', 'failed')),
  findings_json TEXT NOT NULL,
  quality_report_json TEXT NOT NULL,
  quality_report_sha256 TEXT NOT NULL CHECK (length(quality_report_sha256) = 64),
  finishing_manifest_json TEXT,
  finishing_manifest_sha256 TEXT CHECK (finishing_manifest_sha256 IS NULL OR length(finishing_manifest_sha256) = 64),
  provenance_json TEXT NOT NULL,
  provenance_sha256 TEXT NOT NULL CHECK (length(provenance_sha256) = 64),
  measured_at TEXT NOT NULL
) STRICT;

CREATE TRIGGER fixture_media_evidence_immutable_update
BEFORE UPDATE ON fixture_media_evidence BEGIN
  SELECT RAISE(ABORT, 'fixture media evidence is immutable');
END;

CREATE TRIGGER fixture_media_evidence_immutable_delete
BEFORE DELETE ON fixture_media_evidence BEGIN
  SELECT RAISE(ABORT, 'fixture media evidence is immutable');
END;

CREATE TABLE fixture_approvals (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  artifact_id TEXT NOT NULL REFERENCES fixture_media_artifacts(id) ON DELETE RESTRICT,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  actor_id TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(job_id, actor_id, authority_decision_id)
) STRICT;

CREATE TABLE fixture_receipts (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  approval_id TEXT REFERENCES fixture_approvals(id) ON DELETE RESTRICT,
  handoff_id TEXT,
  receipt_type TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL CHECK (length(payload_sha256) = 64),
  created_at TEXT NOT NULL
) STRICT;

CREATE TABLE fixture_handoffs (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  artifact_id TEXT NOT NULL REFERENCES fixture_media_artifacts(id) ON DELETE RESTRICT,
  approval_id TEXT NOT NULL REFERENCES fixture_approvals(id) ON DELETE RESTRICT,
  content_did TEXT NOT NULL UNIQUE,
  media_did TEXT NOT NULL UNIQUE,
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64),
  actor_id TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status = 'visible'),
  created_at TEXT NOT NULL,
  UNIQUE(job_id, output_sha256)
) STRICT;
`
	},
	{
		version: 4,
		name: 'bumper-duration-30s-v4',
		requiresForeignKeysOff: true,
		sql: `
DROP TRIGGER fixture_generation_specs_immutable_update;
DROP TRIGGER fixture_generation_specs_immutable_delete;

CREATE TABLE fixture_generation_specs_v4 (
  job_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  brief_revision INTEGER NOT NULL CHECK (brief_revision >= 1),
  prompt TEXT NOT NULL,
  resolution TEXT NOT NULL CHECK (resolution = '1080p'),
  aspect_ratio TEXT NOT NULL CHECK (aspect_ratio = '16:9'),
  duration_seconds INTEGER NOT NULL CHECK (duration_seconds BETWEEN 8 AND 30),
  spec_digest TEXT NOT NULL CHECK (length(spec_digest) = 64),
  submission_json TEXT NOT NULL,
  created_at TEXT NOT NULL
) STRICT;

INSERT INTO fixture_generation_specs_v4(
  job_id,
  project_id,
  brief_revision,
  prompt,
  resolution,
  aspect_ratio,
  duration_seconds,
  spec_digest,
  submission_json,
  created_at
)
SELECT
  job_id,
  project_id,
  brief_revision,
  prompt,
  resolution,
  aspect_ratio,
  duration_seconds,
  spec_digest,
  submission_json,
  created_at
FROM fixture_generation_specs;

DROP TABLE fixture_generation_specs;
ALTER TABLE fixture_generation_specs_v4 RENAME TO fixture_generation_specs;

CREATE TRIGGER fixture_generation_specs_immutable_update
BEFORE UPDATE ON fixture_generation_specs BEGIN
  SELECT RAISE(ABORT, 'fixture generation specs are immutable');
END;

CREATE TRIGGER fixture_generation_specs_immutable_delete
BEFORE DELETE ON fixture_generation_specs BEGIN
  SELECT RAISE(ABORT, 'fixture generation specs are immutable');
END;
		`
	},
	{
		version: 5,
		name: 'reference-assets-v5',
		sql: `
CREATE TABLE reference_assets (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  media_type TEXT NOT NULL CHECK (media_type IN ('image/png', 'image/jpeg')),
  width INTEGER NOT NULL CHECK (width BETWEEN 300 AND 6000),
  height INTEGER NOT NULL CHECK (height BETWEEN 300 AND 6000),
  private_locator TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(project_id, sha256)
) STRICT;

CREATE TRIGGER reference_assets_immutable_update
BEFORE UPDATE ON reference_assets BEGIN
  SELECT RAISE(ABORT, 'reference assets are immutable');
END;

CREATE TRIGGER reference_assets_immutable_delete
BEFORE DELETE ON reference_assets BEGIN
  SELECT RAISE(ABORT, 'reference assets are immutable');
END;

CREATE INDEX reference_assets_project_idx ON reference_assets(project_id, created_at);
`
	},
	{
		version: 6,
		name: 'fixture-finishing-progress-v6',
		sql: `
ALTER TABLE fixture_generation_jobs ADD COLUMN progress REAL NOT NULL DEFAULT 0
  CHECK (progress >= 0 AND progress <= 1);
ALTER TABLE fixture_generation_jobs ADD COLUMN eta_seconds REAL
  CHECK (eta_seconds IS NULL OR eta_seconds >= 0);
`
	},
	{
		version: 7,
		name: 'fixture-review-events-v7',
		sql: `
CREATE TABLE fixture_review_events (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL,
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  project_id TEXT NOT NULL,
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64),
  decision TEXT NOT NULL CHECK (decision IN ('needs-work', 'use-source', 'deferred')),
  notes TEXT NOT NULL,
  reason_code TEXT,
  timecode_sec REAL CHECK (timecode_sec IS NULL OR timecode_sec >= 0),
  actor_id TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  event_sha256 TEXT NOT NULL CHECK (length(event_sha256) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(job_id, idempotency_key)
) STRICT;

CREATE INDEX fixture_review_events_job_idx
ON fixture_review_events(job_id, created_at, id);

CREATE TRIGGER fixture_review_events_immutable_update
BEFORE UPDATE ON fixture_review_events BEGIN
  SELECT RAISE(ABORT, 'fixture review events are immutable');
END;

CREATE TRIGGER fixture_review_events_immutable_delete
BEFORE DELETE ON fixture_review_events BEGIN
  SELECT RAISE(ABORT, 'fixture review events are immutable');
END;
`
	},
	{
		version: 8,
		name: 'source-media-custody-v8',
		requiresForeignKeysOff: true,
		sql: `
DROP TRIGGER fixture_media_artifacts_immutable_update;
DROP TRIGGER fixture_media_artifacts_immutable_delete;

CREATE TABLE fixture_media_artifacts_v8 (
  id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES fixture_generation_jobs(id) ON DELETE RESTRICT,
  role TEXT NOT NULL CHECK (role IN ('raw', 'delivery')),
  private_locator TEXT NOT NULL,
  sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
  byte_length INTEGER NOT NULL CHECK (byte_length > 0),
  media_type TEXT NOT NULL CHECK (media_type IN ('video/mp4', 'video/quicktime')),
  probe_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(job_id, role),
  UNIQUE(job_id, sha256)
) STRICT;

INSERT INTO fixture_media_artifacts_v8(
  id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at
)
SELECT
  id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at
FROM fixture_media_artifacts;

DROP TABLE fixture_media_artifacts;
ALTER TABLE fixture_media_artifacts_v8 RENAME TO fixture_media_artifacts;

CREATE TRIGGER fixture_media_artifacts_immutable_update
BEFORE UPDATE ON fixture_media_artifacts BEGIN
  SELECT RAISE(ABORT, 'fixture media artifacts are immutable');
END;

CREATE TRIGGER fixture_media_artifacts_immutable_delete
BEFORE DELETE ON fixture_media_artifacts BEGIN
  SELECT RAISE(ABORT, 'fixture media artifacts are immutable');
END;
`
	},
	{
		version: 9,
		name: 'reversible-spec-history-v9',
		requiresForeignKeysOff: true,
		sql: `
-- Equal content at a later revision is an editorial undo, not a duplicate
-- identity. Retain every prior spec ID and every job's foreign-key target.
DROP TRIGGER project_specs_immutable_update;
DROP TRIGGER project_specs_immutable_delete;
CREATE TABLE project_specs_v9 (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK (revision >= 1),
  schema_name TEXT NOT NULL,
  spec_json TEXT NOT NULL,
  spec_sha256 TEXT NOT NULL CHECK (length(spec_sha256) = 64),
  created_at TEXT NOT NULL,
  UNIQUE(project_id, revision)
) STRICT;
INSERT INTO project_specs_v9 SELECT * FROM project_specs;
DROP TABLE project_specs;
ALTER TABLE project_specs_v9 RENAME TO project_specs;
CREATE INDEX project_specs_digest_idx ON project_specs(project_id, spec_sha256);
CREATE TRIGGER project_specs_immutable_update
BEFORE UPDATE ON project_specs BEGIN
  SELECT RAISE(ABORT, 'project specs are immutable');
END;
CREATE TRIGGER project_specs_immutable_delete
BEFORE DELETE ON project_specs BEGIN
  SELECT RAISE(ABORT, 'project specs are immutable');
END;
`
	},
	{
		version: 10,
		name: 'canonicalize-outbox-aggregate-type-v10',
		sql: `
UPDATE outbox
SET aggregate_type = 'project'
WHERE aggregate_type = 'studio-project';
`
	}
];
