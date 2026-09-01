ALTER TABLE generation_jobs ADD COLUMN reserved_microusd INTEGER;
ALTER TABLE generation_jobs ADD COLUMN actual_cost_microusd INTEGER;
ALTER TABLE generation_jobs ADD COLUMN immutable_spec_json TEXT;
ALTER TABLE generation_jobs ADD COLUMN rights_snapshot_json TEXT;
ALTER TABLE generation_jobs ADD COLUMN effective_pricing_json TEXT;
ALTER TABLE generation_jobs ADD COLUMN quote_evidence_json TEXT;
ALTER TABLE generation_jobs ADD COLUMN admission_receipt_id TEXT;
ALTER TABLE generation_jobs ADD COLUMN provider_completion_tokens INTEGER;
ALTER TABLE generation_jobs ADD COLUMN provider_total_tokens INTEGER;

CREATE TABLE IF NOT EXISTS generation_daily_budgets (
  tenant_ref TEXT NOT NULL,
  budget_day TEXT NOT NULL,
  ceiling_microusd INTEGER NOT NULL CHECK (ceiling_microusd >= 0),
  reserved_microusd INTEGER NOT NULL DEFAULT 0 CHECK (reserved_microusd >= 0),
  actual_microusd INTEGER NOT NULL DEFAULT 0 CHECK (actual_microusd >= 0),
  last_reservation_job_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (tenant_ref, budget_day)
);

CREATE TABLE IF NOT EXISTS generation_budget_reservations (
  job_id TEXT PRIMARY KEY,
  tenant_ref TEXT NOT NULL,
  budget_day TEXT NOT NULL,
  reserved_microusd INTEGER NOT NULL CHECK (reserved_microusd > 0),
  actual_microusd INTEGER CHECK (actual_microusd IS NULL OR actual_microusd >= 0),
  state TEXT NOT NULL CHECK (state IN ('pending', 'reserved', 'reconciled', 'released')),
  release_reason TEXT,
  created_at TEXT NOT NULL,
  reconciled_at TEXT,
  FOREIGN KEY (tenant_ref, budget_day)
    REFERENCES generation_daily_budgets(tenant_ref, budget_day)
);

CREATE TABLE IF NOT EXISTS generation_receipts (
  receipt_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES generation_jobs(job_id) ON DELETE CASCADE,
  operation TEXT NOT NULL,
  document_sha256 TEXT NOT NULL,
  document_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE (job_id, operation)
);

CREATE INDEX IF NOT EXISTS generation_budget_reservations_tenant_day_idx
  ON generation_budget_reservations(tenant_ref, budget_day, state);
