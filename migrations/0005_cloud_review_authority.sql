CREATE TABLE IF NOT EXISTS generation_quality_evidence (
  job_id TEXT PRIMARY KEY REFERENCES generation_jobs(job_id) ON DELETE CASCADE,
  tenant_ref TEXT NOT NULL,
  artifact_sha256 TEXT NOT NULL CHECK (length(artifact_sha256) = 64),
  quality_status TEXT NOT NULL CHECK (quality_status IN ('passed', 'failed')),
  quality_report_sha256 TEXT NOT NULL CHECK (length(quality_report_sha256) = 64),
  provenance_sha256 TEXT NOT NULL CHECK (length(provenance_sha256) = 64),
  recorded_at TEXT NOT NULL,
  UNIQUE (job_id, artifact_sha256)
);

CREATE TABLE IF NOT EXISTS generation_approvals (
  approval_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES generation_jobs(job_id) ON DELETE CASCADE,
  tenant_ref TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('approve', 'reject')),
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64),
  quality_report_sha256 TEXT NOT NULL CHECK (length(quality_report_sha256) = 64),
  actor_id TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed')),
  platform_approval_id TEXT,
  platform_receipt_id TEXT,
  receipt_id TEXT,
  decided_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS generation_approvals_tenant_job_idx
  ON generation_approvals(tenant_ref, job_id);

CREATE TABLE IF NOT EXISTS generation_registrations (
  registration_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL UNIQUE REFERENCES generation_jobs(job_id) ON DELETE CASCADE,
  tenant_ref TEXT NOT NULL,
  approval_id TEXT NOT NULL REFERENCES generation_approvals(approval_id),
  output_sha256 TEXT NOT NULL CHECK (length(output_sha256) = 64),
  actor_id TEXT NOT NULL,
  authority_decision_id TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('pending', 'confirmed')),
  content_did TEXT,
  media_did TEXT,
  projection_status TEXT CHECK (projection_status IN ('visible', 'pending')),
  platform_receipt_id TEXT,
  receipt_id TEXT,
  registered_at TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS generation_registrations_tenant_job_idx
  ON generation_registrations(tenant_ref, job_id);
