CREATE TRIGGER IF NOT EXISTS generation_review_insert_requires_workflow
BEFORE INSERT ON generation_jobs
WHEN NEW.state IN ('ready_for_review', 'approved', 'rejected')
BEGIN
  SELECT RAISE(ABORT, 'review_state_requires_workflow_transition');
END;

CREATE TRIGGER IF NOT EXISTS generation_review_requires_authoritative_chain
BEFORE UPDATE OF state ON generation_jobs
WHEN NEW.state = 'ready_for_review'
  AND (
    NEW.provider_job_id IS NULL OR
    NEW.provider_status != 'succeeded' OR
    NEW.raw_sha256 IS NULL OR
    NEW.raw_r2_key IS NULL OR
    NEW.raw_marker_key IS NULL OR
    NEW.output_sha256 IS NULL OR
    NEW.output_r2_key IS NULL OR
    NEW.output_marker_key IS NULL OR
    NEW.output_r2_version IS NULL OR
    NEW.output_r2_etag IS NULL OR
    NEW.media_quality_status != 'passed' OR
    NEW.media_quality_report_sha256 IS NULL OR
    NEW.media_quality_provenance_sha256 IS NULL OR
    NOT EXISTS (
      SELECT 1 FROM generation_media_quality_evidence q
      WHERE q.job_id = NEW.job_id
        AND q.status = 'passed'
        AND q.source_artifact_sha256 = NEW.raw_sha256
        AND q.delivery_artifact_sha256 = NEW.output_sha256
        AND q.quality_report_sha256 = NEW.media_quality_report_sha256
        AND q.provenance_sha256 = NEW.media_quality_provenance_sha256
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'ready_for_review_requires_authoritative_chain');
END;

CREATE TRIGGER IF NOT EXISTS generation_review_projection_requires_authoritative_chain
BEFORE INSERT ON generation_quality_evidence
WHEN NEW.quality_status = 'passed'
  AND NOT EXISTS (
    SELECT 1
    FROM generation_jobs j
    JOIN generation_media_quality_evidence q ON q.job_id = j.job_id
    WHERE j.job_id = NEW.job_id
      AND j.tenant_ref = NEW.tenant_ref
      AND j.state IN ('ready_for_review', 'approved', 'rejected')
      AND j.provider_job_id IS NOT NULL
      AND j.provider_status = 'succeeded'
      AND j.raw_sha256 = q.source_artifact_sha256
      AND j.output_sha256 = NEW.artifact_sha256
      AND j.output_sha256 = q.delivery_artifact_sha256
      AND j.media_quality_status = 'passed'
      AND NEW.quality_report_sha256 = q.quality_report_sha256
      AND NEW.provenance_sha256 = q.provenance_sha256
  )
BEGIN
  SELECT RAISE(ABORT, 'review_projection_requires_authoritative_chain');
END;

CREATE TRIGGER IF NOT EXISTS generation_approval_requires_authoritative_chain
BEFORE INSERT ON generation_approvals
WHEN NOT EXISTS (
  SELECT 1
  FROM generation_jobs j
  JOIN generation_media_quality_evidence mq ON mq.job_id = j.job_id
  JOIN generation_quality_evidence q
    ON q.job_id = j.job_id AND q.tenant_ref = j.tenant_ref
  WHERE j.job_id = NEW.job_id
    AND j.tenant_ref = NEW.tenant_ref
    AND j.state IN ('ready_for_review', 'approved', 'rejected')
    AND j.provider_job_id IS NOT NULL
    AND j.provider_status = 'succeeded'
    AND j.raw_sha256 = mq.source_artifact_sha256
    AND j.output_sha256 = NEW.output_sha256
    AND j.output_sha256 = mq.delivery_artifact_sha256
    AND mq.status = 'passed'
    AND q.quality_status = 'passed'
    AND q.artifact_sha256 = NEW.output_sha256
    AND q.quality_report_sha256 = NEW.quality_report_sha256
    AND q.quality_report_sha256 = mq.quality_report_sha256
    AND q.provenance_sha256 = mq.provenance_sha256
)
BEGIN
  SELECT RAISE(ABORT, 'approval_requires_authoritative_chain');
END;

CREATE TRIGGER IF NOT EXISTS generation_decision_requires_claimed_approval
BEFORE UPDATE OF state ON generation_jobs
WHEN NEW.state IN ('approved', 'rejected')
  AND (
    OLD.state != 'ready_for_review' OR
    NOT EXISTS (
      SELECT 1 FROM generation_approvals a
      WHERE a.job_id = NEW.job_id
        AND a.tenant_ref = NEW.tenant_ref
        AND a.output_sha256 = NEW.output_sha256
        AND a.decision = CASE NEW.state WHEN 'approved' THEN 'approve' ELSE 'reject' END
        AND a.status IN ('pending', 'confirmed')
    )
  )
BEGIN
  SELECT RAISE(ABORT, 'generation_decision_requires_claimed_approval');
END;

CREATE TRIGGER IF NOT EXISTS generation_registration_requires_authoritative_approval
BEFORE INSERT ON generation_registrations
WHEN NOT EXISTS (
  SELECT 1 FROM generation_jobs j
  JOIN generation_approvals a
    ON a.job_id = j.job_id AND a.tenant_ref = j.tenant_ref
  WHERE j.job_id = NEW.job_id
    AND j.tenant_ref = NEW.tenant_ref
    AND j.state = 'approved'
    AND j.output_sha256 = NEW.output_sha256
    AND a.approval_id = NEW.approval_id
    AND a.decision = 'approve'
    AND a.status = 'confirmed'
    AND a.output_sha256 = NEW.output_sha256
)
BEGIN
  SELECT RAISE(ABORT, 'registration_requires_authoritative_approval');
END;

CREATE TRIGGER IF NOT EXISTS generation_media_quality_evidence_immutable_update
BEFORE UPDATE ON generation_media_quality_evidence
BEGIN
  SELECT RAISE(ABORT, 'generation_media_quality_evidence_immutable');
END;

CREATE TRIGGER IF NOT EXISTS generation_media_quality_evidence_immutable_delete
BEFORE DELETE ON generation_media_quality_evidence
BEGIN
  SELECT RAISE(ABORT, 'generation_media_quality_evidence_immutable');
END;

CREATE TRIGGER IF NOT EXISTS generation_quality_evidence_immutable_update
BEFORE UPDATE ON generation_quality_evidence
BEGIN
  SELECT RAISE(ABORT, 'generation_quality_evidence_immutable');
END;

CREATE TRIGGER IF NOT EXISTS generation_quality_evidence_immutable_delete
BEFORE DELETE ON generation_quality_evidence
BEGIN
  SELECT RAISE(ABORT, 'generation_quality_evidence_immutable');
END;
