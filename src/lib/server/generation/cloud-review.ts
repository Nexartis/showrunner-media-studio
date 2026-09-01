const SHA256 = /^[a-f0-9]{64}$/u;

export type CloudReviewDecision = 'approve' | 'reject';
export type CloudProjectionStatus = 'visible' | 'pending';

export class CloudReviewError extends Error {
	constructor(
		readonly code:
			| 'cloud_review_unavailable'
			| 'cloud_review_evidence_unavailable'
			| 'cloud_review_conflict'
			| 'cloud_registration_unavailable',
		readonly status: 409 | 503,
		message: string
	) {
		super(message);
		this.name = 'CloudReviewError';
	}
}

export interface CloudReviewEvidence {
	jobId: string;
	tenantRef: string;
	projectId: string;
	state: string;
	revision: number;
	outputSha256: string;
	outputObjectKey: string;
	outputMarkerKey: string;
	qualityStatus: 'passed' | 'failed';
	qualityReportSha256: string;
	provenanceSha256: string;
}

export interface CloudApprovalCommand extends CloudReviewEvidence {
	commandId: string;
	decision: CloudReviewDecision;
	actorId: string;
	authorityDecisionId: string;
	status: 'pending' | 'confirmed';
	platformApprovalId?: string;
	platformReceiptId?: string;
	receiptId?: string;
	decidedAt?: string;
}

export interface CloudRegistrationCommand extends CloudReviewEvidence {
	commandId: string;
	approvalId: string;
	actorId: string;
	authorityDecisionId: string;
	status: 'pending' | 'confirmed';
	contentDid?: string;
	mediaDid?: string;
	projectionStatus?: CloudProjectionStatus;
	platformReceiptId?: string;
	receiptId?: string;
	registeredAt?: string;
}

export interface CloudReviewControlPlane {
	resolveReviewEvidence(jobId: string, tenantRef: string): Promise<CloudReviewEvidence>;
	claimApproval(input: {
		jobId: string;
		tenantRef: string;
		decision: CloudReviewDecision;
		actorId: string;
		authorityDecisionId: string;
		now?: Date;
	}): Promise<CloudApprovalCommand>;
	confirmApproval(input: {
		commandId: string;
		tenantRef: string;
		platformApprovalId: string;
		platformReceiptId: string;
		now?: Date;
	}): Promise<CloudApprovalCommand>;
	claimRegistration(input: {
		jobId: string;
		tenantRef: string;
		actorId: string;
		authorityDecisionId: string;
		now?: Date;
	}): Promise<CloudRegistrationCommand>;
	confirmRegistration(input: {
		commandId: string;
		tenantRef: string;
		contentDid: string;
		mediaDid?: string;
		projectionStatus: CloudProjectionStatus;
		platformReceiptId?: string;
		now?: Date;
	}): Promise<CloudRegistrationCommand>;
}

interface ReviewRow {
	job_id: string;
	tenant_ref: string;
	project_id: string;
	state: string;
	revision: number;
	output_sha256: string;
	output_r2_key: string;
	output_marker_key: string;
	quality_status: 'passed' | 'failed';
	quality_report_sha256: string;
	provenance_sha256: string;
}

interface ApprovalRow extends ReviewRow {
	approval_id: string;
	decision: CloudReviewDecision;
	actor_id: string;
	authority_decision_id: string;
	approval_status: 'pending' | 'confirmed';
	platform_approval_id: string | null;
	platform_receipt_id: string | null;
	receipt_id: string | null;
	decided_at: string | null;
}

interface RegistrationRow extends ReviewRow {
	registration_id: string;
	approval_id: string;
	actor_id: string;
	authority_decision_id: string;
	registration_status: 'pending' | 'confirmed';
	content_did: string | null;
	media_did: string | null;
	projection_status: CloudProjectionStatus | null;
	platform_receipt_id: string | null;
	receipt_id: string | null;
	registered_at: string | null;
}

type StudioD1Database = NonNullable<App.Env['STUDIO_DB']>;

function canonicalize(value: unknown): unknown {
	if (Array.isArray(value)) return value.map(canonicalize);
	if (value === null || typeof value !== 'object') return value;
	const record = value as Record<string, unknown>;
	return Object.fromEntries(
		Object.keys(record)
			.sort()
			.map((key) => [key, canonicalize(record[key])])
	);
}

async function sha256Hex(value: string): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function assertSha256(value: string, label: string): void {
	if (!SHA256.test(value)) {
		throw new CloudReviewError('cloud_review_conflict', 409, `${label} is not a SHA-256 digest`);
	}
}

function evidence(row: ReviewRow): CloudReviewEvidence {
	return {
		jobId: row.job_id,
		tenantRef: row.tenant_ref,
		projectId: row.project_id,
		state: row.state,
		revision: row.revision,
		outputSha256: row.output_sha256,
		outputObjectKey: row.output_r2_key,
		outputMarkerKey: row.output_marker_key,
		qualityStatus: row.quality_status,
		qualityReportSha256: row.quality_report_sha256,
		provenanceSha256: row.provenance_sha256
	};
}

function approval(row: ApprovalRow): CloudApprovalCommand {
	return {
		...evidence(row),
		commandId: row.approval_id,
		decision: row.decision,
		actorId: row.actor_id,
		authorityDecisionId: row.authority_decision_id,
		status: row.approval_status,
		...(row.platform_approval_id ? { platformApprovalId: row.platform_approval_id } : {}),
		...(row.platform_receipt_id ? { platformReceiptId: row.platform_receipt_id } : {}),
		...(row.receipt_id ? { receiptId: row.receipt_id } : {}),
		...(row.decided_at ? { decidedAt: row.decided_at } : {})
	};
}

function registration(row: RegistrationRow): CloudRegistrationCommand {
	return {
		...evidence(row),
		commandId: row.registration_id,
		approvalId: row.approval_id,
		actorId: row.actor_id,
		authorityDecisionId: row.authority_decision_id,
		status: row.registration_status,
		...(row.content_did ? { contentDid: row.content_did } : {}),
		...(row.media_did ? { mediaDid: row.media_did } : {}),
		...(row.projection_status ? { projectionStatus: row.projection_status } : {}),
		...(row.platform_receipt_id ? { platformReceiptId: row.platform_receipt_id } : {}),
		...(row.receipt_id ? { receiptId: row.receipt_id } : {}),
		...(row.registered_at ? { registeredAt: row.registered_at } : {})
	};
}

const REVIEW_SELECT = `SELECT j.job_id, j.tenant_ref, j.project_id, j.state, j.revision,
 j.output_sha256, j.output_r2_key, j.output_marker_key,
 q.quality_status, q.quality_report_sha256, q.provenance_sha256
 FROM generation_jobs j
 JOIN generation_quality_evidence q ON q.job_id = j.job_id AND q.tenant_ref = j.tenant_ref`;

const APPROVAL_SELECT = `SELECT j.job_id, j.tenant_ref, j.project_id, j.state, j.revision,
 j.output_sha256, j.output_r2_key, j.output_marker_key,
 q.quality_status, q.quality_report_sha256, q.provenance_sha256,
 a.approval_id, a.decision, a.actor_id, a.authority_decision_id,
 a.status AS approval_status, a.platform_approval_id, a.platform_receipt_id,
 a.receipt_id, a.decided_at
 FROM generation_approvals a
 JOIN generation_jobs j ON j.job_id = a.job_id AND j.tenant_ref = a.tenant_ref
 JOIN generation_quality_evidence q ON q.job_id = j.job_id AND q.tenant_ref = j.tenant_ref`;

const REGISTRATION_SELECT = `SELECT j.job_id, j.tenant_ref, j.project_id, j.state, j.revision,
 j.output_sha256, j.output_r2_key, j.output_marker_key,
 q.quality_status, q.quality_report_sha256, q.provenance_sha256,
 r.registration_id, r.approval_id, r.actor_id, r.authority_decision_id,
 r.status AS registration_status, r.content_did, r.media_did, r.projection_status,
 r.platform_receipt_id, r.receipt_id, r.registered_at
 FROM generation_registrations r
 JOIN generation_jobs j ON j.job_id = r.job_id AND j.tenant_ref = r.tenant_ref
 JOIN generation_quality_evidence q ON q.job_id = j.job_id AND q.tenant_ref = j.tenant_ref`;

export class D1CloudReviewControlPlane implements CloudReviewControlPlane {
	constructor(private readonly db: StudioD1Database) {}

	async #readEvidence(jobId: string, tenantRef: string): Promise<ReviewRow | undefined> {
		return (
			(await this.db
				.prepare(`${REVIEW_SELECT} WHERE j.job_id = ? AND j.tenant_ref = ? LIMIT 1`)
				.bind(jobId, tenantRef)
				.first<ReviewRow>()) ?? undefined
		);
	}

	async recordQualityEvidence(input: {
		jobId: string;
		tenantRef: string;
		artifactSha256: string;
		qualityStatus: 'passed' | 'failed';
		qualityReportSha256: string;
		provenanceSha256: string;
		recordedAt?: string;
	}): Promise<CloudReviewEvidence> {
		assertSha256(input.artifactSha256, 'Artifact digest');
		assertSha256(input.qualityReportSha256, 'Quality-report digest');
		assertSha256(input.provenanceSha256, 'Provenance digest');
		await this.db
			.prepare(
				`INSERT OR IGNORE INTO generation_quality_evidence
				 (job_id, tenant_ref, artifact_sha256, quality_status,
				  quality_report_sha256, provenance_sha256, recorded_at)
				 SELECT job_id, tenant_ref, output_sha256, ?, ?, ?, ?
				 FROM generation_jobs
				 WHERE job_id = ? AND tenant_ref = ? AND output_sha256 = ?
				 AND output_r2_key IS NOT NULL AND output_marker_key IS NOT NULL`
			)
			.bind(
				input.qualityStatus,
				input.qualityReportSha256,
				input.provenanceSha256,
				input.recordedAt ?? new Date().toISOString(),
				input.jobId,
				input.tenantRef,
				input.artifactSha256
			)
			.run();
		const row = await this.#readEvidence(input.jobId, input.tenantRef);
		if (!row) {
			throw new CloudReviewError(
				'cloud_review_evidence_unavailable',
				409,
				'Quality evidence could not be attached to exact custody'
			);
		}
		const resolved = evidence(row);
		if (
			resolved.outputSha256 !== input.artifactSha256 ||
			resolved.qualityStatus !== input.qualityStatus ||
			resolved.qualityReportSha256 !== input.qualityReportSha256 ||
			resolved.provenanceSha256 !== input.provenanceSha256
		) {
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Existing quality evidence differs from the immutable candidate'
			);
		}
		return resolved;
	}

	async resolveReviewEvidence(jobId: string, tenantRef: string): Promise<CloudReviewEvidence> {
		const row = await this.#readEvidence(jobId, tenantRef);
		if (
			!row ||
			!row.project_id ||
			!row.output_sha256 ||
			!row.output_r2_key ||
			!row.output_marker_key ||
			row.quality_status !== 'passed' ||
			row.output_sha256 !==
				(
					await this.db
						.prepare(
							'SELECT artifact_sha256 FROM generation_quality_evidence WHERE job_id = ? AND tenant_ref = ?'
						)
						.bind(jobId, tenantRef)
						.first<{ artifact_sha256: string }>()
				)?.artifact_sha256
		) {
			throw new CloudReviewError(
				'cloud_review_evidence_unavailable',
				409,
				'Exact tenant, custody, and passed quality evidence are required'
			);
		}
		return evidence(row);
	}

	async #getApproval(
		commandId: string,
		tenantRef: string
	): Promise<CloudApprovalCommand | undefined> {
		const row = await this.db
			.prepare(`${APPROVAL_SELECT} WHERE a.approval_id = ? AND a.tenant_ref = ? LIMIT 1`)
			.bind(commandId, tenantRef)
			.first<ApprovalRow>();
		return row ? approval(row) : undefined;
	}

	async claimApproval(input: {
		jobId: string;
		tenantRef: string;
		decision: CloudReviewDecision;
		actorId: string;
		authorityDecisionId: string;
		now?: Date;
	}): Promise<CloudApprovalCommand> {
		const review = await this.resolveReviewEvidence(input.jobId, input.tenantRef);
		if (
			review.state !== 'ready_for_review' &&
			review.state !== 'approved' &&
			review.state !== 'rejected'
		) {
			throw new CloudReviewError(
				'cloud_review_evidence_unavailable',
				409,
				'Generation is not ready for an approval decision'
			);
		}
		const commandId = `generation-approval:${input.jobId}`;
		await this.db
			.prepare(
				`INSERT OR IGNORE INTO generation_approvals
				 (approval_id, job_id, tenant_ref, decision, output_sha256,
				  quality_report_sha256, actor_id, authority_decision_id, status, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
			)
			.bind(
				commandId,
				input.jobId,
				input.tenantRef,
				input.decision,
				review.outputSha256,
				review.qualityReportSha256,
				input.actorId,
				input.authorityDecisionId,
				(input.now ?? new Date()).toISOString()
			)
			.run();
		const claimed = await this.#getApproval(commandId, input.tenantRef);
		if (
			!claimed ||
			claimed.jobId !== input.jobId ||
			claimed.decision !== input.decision ||
			claimed.outputSha256 !== review.outputSha256 ||
			claimed.qualityReportSha256 !== review.qualityReportSha256
		) {
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Generation already has a different approval command'
			);
		}
		return claimed;
	}

	async confirmApproval(input: {
		commandId: string;
		tenantRef: string;
		platformApprovalId: string;
		platformReceiptId: string;
		now?: Date;
	}): Promise<CloudApprovalCommand> {
		const current = await this.#getApproval(input.commandId, input.tenantRef);
		if (!current) {
			throw new CloudReviewError('cloud_review_conflict', 409, 'Approval command is missing');
		}
		if (current.status === 'confirmed') return current;
		const timestamp = (input.now ?? new Date()).toISOString();
		const receiptId = `generation-approval-receipt:${current.jobId}`;
		const documentJson = JSON.stringify(
			canonicalize({
				schema: 'media-studio-generation-approval-receipt/v1',
				receiptId,
				approvalId: current.commandId,
				jobId: current.jobId,
				tenantRef: current.tenantRef,
				decision: current.decision,
				outputSha256: current.outputSha256,
				qualityReportSha256: current.qualityReportSha256,
				provenanceSha256: current.provenanceSha256,
				actorId: current.actorId,
				authorityDecisionId: current.authorityDecisionId,
				platformApprovalId: input.platformApprovalId,
				platformReceiptId: input.platformReceiptId,
				decidedAt: timestamp
			})
		);
		const nextState = current.decision === 'approve' ? 'approved' : 'rejected';
		const nextRevision = current.revision + 1;
		const results = await this.db.batch([
			this.db
				.prepare(
					`UPDATE generation_jobs SET state = ?, revision = ?, updated_at = ?
					 WHERE job_id = ? AND tenant_ref = ? AND state = 'ready_for_review'
					 AND revision = ? AND output_sha256 = ?`
				)
				.bind(
					nextState,
					nextRevision,
					timestamp,
					current.jobId,
					current.tenantRef,
					current.revision,
					current.outputSha256
				),
			this.db
				.prepare(
					`UPDATE generation_approvals SET status = 'confirmed',
					 platform_approval_id = ?, platform_receipt_id = ?, receipt_id = ?, decided_at = ?
					 WHERE approval_id = ? AND tenant_ref = ? AND status = 'pending'
					 AND EXISTS (SELECT 1 FROM generation_jobs WHERE job_id = ?
					 AND tenant_ref = ? AND state = ? AND revision = ?)`
				)
				.bind(
					input.platformApprovalId,
					input.platformReceiptId,
					receiptId,
					timestamp,
					current.commandId,
					current.tenantRef,
					current.jobId,
					current.tenantRef,
					nextState,
					nextRevision
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_state_events
					 (job_id, revision, state, reason, occurred_at)
					 SELECT job_id, revision, state, 'operator_review_decision', ?
					 FROM generation_jobs WHERE job_id = ? AND tenant_ref = ?
					 AND state = ? AND revision = ?`
				)
				.bind(timestamp, current.jobId, current.tenantRef, nextState, nextRevision),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_receipts
					 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
					 SELECT ?, job_id, 'approval', ?, ?, ?
					 FROM generation_approvals WHERE approval_id = ? AND status = 'confirmed'`
				)
				.bind(receiptId, await sha256Hex(documentJson), documentJson, timestamp, current.commandId)
		]);
		if ((results[0]?.meta.changes ?? 0) !== 1 || (results[1]?.meta.changes ?? 0) !== 1) {
			const latest = await this.#getApproval(input.commandId, input.tenantRef);
			if (latest?.status === 'confirmed') return latest;
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Concurrent review changed the generation before confirmation'
			);
		}
		const confirmed = await this.#getApproval(input.commandId, input.tenantRef);
		if (!confirmed || confirmed.status !== 'confirmed') {
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Approval confirmation was not durable'
			);
		}
		return confirmed;
	}

	async #getRegistration(
		commandId: string,
		tenantRef: string
	): Promise<CloudRegistrationCommand | undefined> {
		const row = await this.db
			.prepare(`${REGISTRATION_SELECT} WHERE r.registration_id = ? AND r.tenant_ref = ? LIMIT 1`)
			.bind(commandId, tenantRef)
			.first<RegistrationRow>();
		return row ? registration(row) : undefined;
	}

	async claimRegistration(input: {
		jobId: string;
		tenantRef: string;
		actorId: string;
		authorityDecisionId: string;
		now?: Date;
	}): Promise<CloudRegistrationCommand> {
		const review = await this.resolveReviewEvidence(input.jobId, input.tenantRef);
		const approved = await this.db
			.prepare(
				`SELECT approval_id, output_sha256 FROM generation_approvals
				 WHERE job_id = ? AND tenant_ref = ? AND decision = 'approve'
				 AND status = 'confirmed' LIMIT 1`
			)
			.bind(input.jobId, input.tenantRef)
			.first<{ approval_id: string; output_sha256: string }>();
		if (
			review.state !== 'approved' ||
			!approved ||
			approved.output_sha256 !== review.outputSha256
		) {
			throw new CloudReviewError(
				'cloud_registration_unavailable',
				409,
				'Exact approved custody and quality evidence are required for registration'
			);
		}
		const commandId = `generation-registration:${input.jobId}`;
		await this.db
			.prepare(
				`INSERT OR IGNORE INTO generation_registrations
				 (registration_id, job_id, tenant_ref, approval_id, output_sha256,
				  actor_id, authority_decision_id, status, created_at)
				 VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
			)
			.bind(
				commandId,
				input.jobId,
				input.tenantRef,
				approved.approval_id,
				review.outputSha256,
				input.actorId,
				input.authorityDecisionId,
				(input.now ?? new Date()).toISOString()
			)
			.run();
		const claimed = await this.#getRegistration(commandId, input.tenantRef);
		if (
			!claimed ||
			claimed.jobId !== input.jobId ||
			claimed.outputSha256 !== review.outputSha256 ||
			claimed.approvalId !== approved.approval_id
		) {
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Generation already has a different registration command'
			);
		}
		return claimed;
	}

	async confirmRegistration(input: {
		commandId: string;
		tenantRef: string;
		contentDid: string;
		mediaDid?: string;
		projectionStatus: CloudProjectionStatus;
		platformReceiptId?: string;
		now?: Date;
	}): Promise<CloudRegistrationCommand> {
		const current = await this.#getRegistration(input.commandId, input.tenantRef);
		if (!current) {
			throw new CloudReviewError('cloud_review_conflict', 409, 'Registration command is missing');
		}
		if (current.status === 'confirmed') return current;
		if (
			!input.contentDid.startsWith('did:') ||
			(input.mediaDid !== undefined && !input.mediaDid.startsWith('did:'))
		) {
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Registry returned malformed server-managed identifiers'
			);
		}
		const timestamp = (input.now ?? new Date()).toISOString();
		const receiptId = `generation-registration-receipt:${current.jobId}`;
		const documentJson = JSON.stringify(
			canonicalize({
				schema: 'media-studio-generation-registration-receipt/v1',
				receiptId,
				registrationId: current.commandId,
				approvalId: current.approvalId,
				jobId: current.jobId,
				tenantRef: current.tenantRef,
				outputSha256: current.outputSha256,
				contentDid: input.contentDid,
				...(input.mediaDid ? { mediaDid: input.mediaDid } : {}),
				projectionStatus: input.projectionStatus,
				...(input.platformReceiptId ? { platformReceiptId: input.platformReceiptId } : {}),
				actorId: current.actorId,
				authorityDecisionId: current.authorityDecisionId,
				registeredAt: timestamp
			})
		);
		const updated = await this.db.batch([
			this.db
				.prepare(
					`UPDATE generation_registrations SET status = 'confirmed',
					 content_did = ?, media_did = ?, projection_status = ?,
					 platform_receipt_id = ?, receipt_id = ?, registered_at = ?
					 WHERE registration_id = ? AND tenant_ref = ? AND status = 'pending'
					 AND EXISTS (SELECT 1 FROM generation_jobs WHERE job_id = ?
					 AND tenant_ref = ? AND state = 'approved' AND output_sha256 = ?)`
				)
				.bind(
					input.contentDid,
					input.mediaDid ?? null,
					input.projectionStatus,
					input.platformReceiptId ?? null,
					receiptId,
					timestamp,
					current.commandId,
					current.tenantRef,
					current.jobId,
					current.tenantRef,
					current.outputSha256
				),
			this.db
				.prepare(
					`INSERT OR IGNORE INTO generation_receipts
					 (receipt_id, job_id, operation, document_sha256, document_json, created_at)
					 SELECT ?, job_id, 'registration', ?, ?, ?
					 FROM generation_registrations
					 WHERE registration_id = ? AND status = 'confirmed'`
				)
				.bind(receiptId, await sha256Hex(documentJson), documentJson, timestamp, current.commandId)
		]);
		if ((updated[0]?.meta.changes ?? 0) !== 1) {
			const latest = await this.#getRegistration(input.commandId, input.tenantRef);
			if (latest?.status === 'confirmed') return latest;
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Concurrent registration changed the generation before confirmation'
			);
		}
		const confirmed = await this.#getRegistration(input.commandId, input.tenantRef);
		if (!confirmed || confirmed.status !== 'confirmed') {
			throw new CloudReviewError(
				'cloud_review_conflict',
				409,
				'Registration confirmation was not durable'
			);
		}
		return confirmed;
	}
}
