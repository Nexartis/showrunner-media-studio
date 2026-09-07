ALTER TABLE generation_jobs ADD COLUMN project_id TEXT;
ALTER TABLE generation_jobs ADD COLUMN tenant_ref TEXT;
ALTER TABLE generation_jobs ADD COLUMN brief_revision INTEGER;
ALTER TABLE generation_jobs ADD COLUMN generation_spec_sha256 TEXT;
ALTER TABLE generation_jobs ADD COLUMN submitted_by TEXT;
ALTER TABLE generation_jobs ADD COLUMN authority_decision_id TEXT;
ALTER TABLE generation_jobs ADD COLUMN queue_dispatch_state TEXT;
ALTER TABLE generation_jobs ADD COLUMN queue_dispatch_claimed_at TEXT;
ALTER TABLE generation_jobs ADD COLUMN queue_enqueued_at TEXT;

CREATE INDEX IF NOT EXISTS generation_jobs_project_idx
  ON generation_jobs(tenant_ref, project_id, created_at DESC);

CREATE INDEX IF NOT EXISTS generation_jobs_spec_digest_idx
  ON generation_jobs(generation_spec_sha256);
