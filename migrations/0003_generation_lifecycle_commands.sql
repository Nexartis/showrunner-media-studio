ALTER TABLE generation_jobs ADD COLUMN cancellation_requested_at TEXT;
ALTER TABLE generation_jobs ADD COLUMN cancellation_requested_by TEXT;
ALTER TABLE generation_jobs ADD COLUMN cancellation_authority_decision_id TEXT;
ALTER TABLE generation_jobs ADD COLUMN recovery_outcome TEXT;
ALTER TABLE generation_jobs ADD COLUMN recovery_evidence_digest TEXT;
ALTER TABLE generation_jobs ADD COLUMN recovery_observed_at TEXT;
ALTER TABLE generation_jobs ADD COLUMN recovery_reconciled_by TEXT;
ALTER TABLE generation_jobs ADD COLUMN recovery_authority_decision_id TEXT;

CREATE INDEX IF NOT EXISTS generation_jobs_recovery_evidence_idx
  ON generation_jobs(recovery_evidence_digest)
  WHERE recovery_evidence_digest IS NOT NULL;
