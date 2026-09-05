ALTER TABLE generation_jobs ADD COLUMN raw_r2_key TEXT;
ALTER TABLE generation_jobs ADD COLUMN raw_marker_key TEXT;
ALTER TABLE generation_jobs ADD COLUMN raw_sha256 TEXT CHECK (raw_sha256 IS NULL OR length(raw_sha256) = 64);
ALTER TABLE generation_jobs ADD COLUMN raw_byte_length INTEGER CHECK (raw_byte_length IS NULL OR raw_byte_length > 0);
ALTER TABLE generation_jobs ADD COLUMN raw_content_type TEXT;
ALTER TABLE generation_jobs ADD COLUMN raw_r2_version TEXT;
ALTER TABLE generation_jobs ADD COLUMN raw_r2_etag TEXT;
ALTER TABLE generation_jobs ADD COLUMN raw_stored_at TEXT;
ALTER TABLE generation_jobs ADD COLUMN media_quality_status TEXT
  CHECK (media_quality_status IS NULL OR media_quality_status IN ('passed', 'failed', 'unavailable'));
ALTER TABLE generation_jobs ADD COLUMN media_quality_report_sha256 TEXT
  CHECK (media_quality_report_sha256 IS NULL OR length(media_quality_report_sha256) = 64);
ALTER TABLE generation_jobs ADD COLUMN media_quality_provenance_sha256 TEXT
  CHECK (media_quality_provenance_sha256 IS NULL OR length(media_quality_provenance_sha256) = 64);
ALTER TABLE generation_jobs ADD COLUMN media_quality_inspector_id TEXT;
ALTER TABLE generation_jobs ADD COLUMN media_quality_inspector_version TEXT;
ALTER TABLE generation_jobs ADD COLUMN media_quality_recorded_at TEXT;

CREATE TABLE IF NOT EXISTS generation_media_quality_evidence (
  job_id TEXT PRIMARY KEY REFERENCES generation_jobs(job_id) ON DELETE CASCADE,
  source_artifact_sha256 TEXT NOT NULL CHECK (length(source_artifact_sha256) = 64),
  delivery_artifact_sha256 TEXT CHECK (
    delivery_artifact_sha256 IS NULL OR length(delivery_artifact_sha256) = 64
  ),
  status TEXT NOT NULL CHECK (status IN ('passed', 'failed', 'unavailable')),
  quality_report_sha256 TEXT NOT NULL CHECK (length(quality_report_sha256) = 64),
  provenance_sha256 TEXT NOT NULL CHECK (length(provenance_sha256) = 64),
  inspector_id TEXT NOT NULL,
  inspector_version TEXT NOT NULL,
  reason_code TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  UNIQUE (job_id, source_artifact_sha256, quality_report_sha256)
);

CREATE INDEX IF NOT EXISTS generation_media_quality_status_idx
  ON generation_media_quality_evidence(status, recorded_at);

CREATE TRIGGER IF NOT EXISTS generation_review_requires_passed_media_quality
BEFORE UPDATE OF state ON generation_jobs
WHEN NEW.state = 'ready_for_review'
  AND NOT EXISTS (
    SELECT 1 FROM generation_media_quality_evidence q
    WHERE q.job_id = NEW.job_id
      AND q.status = 'passed'
      AND q.delivery_artifact_sha256 = NEW.output_sha256
  )
BEGIN
  SELECT RAISE(ABORT, 'ready_for_review_requires_passed_media_quality');
END;
