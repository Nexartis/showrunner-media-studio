// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';

import { isSafeSegment, REFERENCE_ASSET_ID_PATTERN } from '../safe-segment.ts';

export const LOCAL_PROJECT_BUNDLE_SCHEMA = 'media-studio-local-project/v2' as const;

export interface LocalProjectArtifactBundle {
	path: string;
	jobId: string;
	role: 'raw' | 'delivery';
	sha256: string;
	byteLength: number;
	mediaType: 'video/mp4' | 'video/quicktime';
	base64: string;
}

export interface LocalReferenceArtifactBundle {
	path: string;
	assetId: string;
	sha256: string;
	byteLength: number;
	mediaType: 'image/png' | 'image/jpeg';
	base64: string;
}

export interface LocalProjectBundlePayload {
	project: Record<string, unknown>;
	projectSpecs: Record<string, unknown>[];
	outbox: Record<string, unknown>[];
	fixtureSpecs: Record<string, unknown>[];
	fixtureJobs: Record<string, unknown>[];
	fixtureRevisions: Record<string, unknown>[];
	reviewEvents?: Record<string, unknown>[];
	mediaArtifacts: Record<string, unknown>[];
	mediaEvidence: Record<string, unknown>[];
	approvals: Record<string, unknown>[];
	receipts: Record<string, unknown>[];
	handoffs: Record<string, unknown>[];
	referenceAssets: Record<string, unknown>[];
	referenceArtifacts: LocalReferenceArtifactBundle[];
	artifacts: LocalProjectArtifactBundle[];
}

export interface LocalProjectBundleV1 {
	schema: typeof LOCAL_PROJECT_BUNDLE_SCHEMA;
	projectId: string;
	tenantRef: string;
	exportedAt: string;
	payloadSha256: string;
	payload: LocalProjectBundlePayload;
}

function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
		.join(',')}}`;
}

function sha256Text(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

export function localProjectPayloadSha256(payload: LocalProjectBundlePayload): string {
	return createHash('sha256').update(canonicalJson(payload)).digest('hex');
}

export interface FixtureReviewEventDigestInput {
	id: string;
	idempotencyKey: string;
	jobId: string;
	projectId: string;
	outputSha256: string;
	decision: string;
	notes: string;
	reasonCode?: string | null;
	timecodeSec?: number | null;
	actorId: string;
	authorityDecisionId: string;
	createdAt: string;
}

/**
 * The one canonical `aimvs-media-review-event/v1` payload digest. The store writer
 * and the bundle verifier both call this so a copied or tampered `event_sha256`
 * cannot import.
 */
export function fixtureReviewEventSha256(event: FixtureReviewEventDigestInput): string {
	const payload = {
		schema: 'aimvs-media-review-event/v1',
		id: event.id,
		idempotencyKey: event.idempotencyKey,
		jobId: event.jobId,
		projectId: event.projectId,
		outputSha256: event.outputSha256,
		decision: event.decision,
		notes: event.notes,
		...(event.reasonCode ? { reasonCode: event.reasonCode } : {}),
		...(event.timecodeSec === undefined || event.timecodeSec === null
			? {}
			: { timecodeSec: event.timecodeSec }),
		actorId: event.actorId,
		authorityDecisionId: event.authorityDecisionId,
		createdAt: event.createdAt
	};
	return sha256Text(canonicalJson(payload));
}

export function assertSafeProjectBundle(bundle: LocalProjectBundleV1): void {
	if (
		bundle.schema !== LOCAL_PROJECT_BUNDLE_SCHEMA ||
		!isSafeSegment(bundle.projectId) ||
		!isSafeSegment(bundle.tenantRef) ||
		!Number.isFinite(Date.parse(bundle.exportedAt)) ||
		bundle.payloadSha256 !== localProjectPayloadSha256(bundle.payload)
	) {
		throw new Error('project_bundle_manifest_invalid');
	}
	if (
		bundle.payload.project.id !== bundle.projectId ||
		bundle.payload.project.tenant_ref !== bundle.tenantRef
	) {
		throw new Error('project_bundle_scope_invalid');
	}
	if (bundle.payload.artifacts.length !== bundle.payload.mediaArtifacts.length) {
		throw new Error('project_bundle_artifact_index_invalid');
	}
	if (bundle.payload.referenceArtifacts.length !== bundle.payload.referenceAssets.length) {
		throw new Error('project_bundle_reference_index_invalid');
	}
	const paths = new Set<string>();
	for (const artifact of bundle.payload.artifacts) {
		const extension = artifact.mediaType === 'video/quicktime' ? 'mov' : 'mp4';
		const expectedPath = `artifacts/${artifact.jobId}/${artifact.role}.${extension}`;
		if (
			!isSafeSegment(artifact.jobId) ||
			(artifact.role !== 'raw' && artifact.role !== 'delivery') ||
			(artifact.mediaType !== 'video/mp4' && artifact.mediaType !== 'video/quicktime') ||
			artifact.path !== expectedPath ||
			paths.has(artifact.path) ||
			!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(artifact.base64)
		) {
			throw new Error('project_bundle_path_invalid');
		}
		paths.add(artifact.path);
		const bytes = Buffer.from(artifact.base64, 'base64');
		if (
			bytes.byteLength !== artifact.byteLength ||
			createHash('sha256').update(bytes).digest('hex') !== artifact.sha256
		) {
			throw new Error('project_bundle_artifact_invalid');
		}
		const metadata = bundle.payload.mediaArtifacts.find(
			(row) => row.job_id === artifact.jobId && row.role === artifact.role
		);
		if (
			!metadata ||
			metadata.sha256 !== artifact.sha256 ||
			metadata.byte_length !== artifact.byteLength ||
			metadata.media_type !== artifact.mediaType ||
			'private_locator' in metadata
		) {
			throw new Error('project_bundle_artifact_index_invalid');
		}
	}
	for (const artifact of bundle.payload.referenceArtifacts) {
		const extension = artifact.mediaType === 'image/png' ? 'png' : 'jpg';
		if (
			!REFERENCE_ASSET_ID_PATTERN.test(artifact.assetId) ||
			artifact.path !== `references/${artifact.assetId}.${extension}` ||
			paths.has(artifact.path) ||
			!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(artifact.base64)
		) {
			throw new Error('project_bundle_path_invalid');
		}
		paths.add(artifact.path);
		const bytes = Buffer.from(artifact.base64, 'base64');
		const metadata = bundle.payload.referenceAssets.find((row) => row.id === artifact.assetId);
		if (
			bytes.byteLength !== artifact.byteLength ||
			createHash('sha256').update(bytes).digest('hex') !== artifact.sha256 ||
			!metadata ||
			metadata.sha256 !== artifact.sha256 ||
			metadata.byte_length !== artifact.byteLength ||
			metadata.media_type !== artifact.mediaType ||
			'private_locator' in metadata
		) {
			throw new Error('project_bundle_reference_invalid');
		}
	}
	assertProjectBundleRelationships(bundle);
}

function assertProjectBundleRelationships(bundle: LocalProjectBundleV1): void {
	const payload = bundle.payload;
	const projectId = bundle.projectId;
	const jobIds = uniqueFieldSet(payload.fixtureJobs, 'id');
	const specJobIds = uniqueFieldSet(payload.fixtureSpecs, 'job_id');
	const reviewEvents = payload.reviewEvents ?? [];
	uniqueRowsById(reviewEvents, 'id');
	// A review event's `output_sha256` must name the artifact it reviewed.
	const jobArtifactShas = new Map<string, Set<string>>();
	for (const artifact of payload.mediaArtifacts) {
		const jobId = field(artifact, 'job_id');
		const shas = jobArtifactShas.get(jobId) ?? new Set<string>();
		shas.add(field(artifact, 'sha256'));
		jobArtifactShas.set(jobId, shas);
	}
	for (const row of reviewEvents) {
		if (
			field(row, 'event_sha256') !==
			fixtureReviewEventSha256({
				id: field(row, 'id'),
				idempotencyKey: field(row, 'idempotency_key'),
				jobId: field(row, 'job_id'),
				projectId: field(row, 'project_id'),
				outputSha256: field(row, 'output_sha256'),
				decision: field(row, 'decision'),
				notes: field(row, 'notes'),
				reasonCode: optionalField(row, 'reason_code'),
				timecodeSec: optionalNumberField(row, 'timecode_sec'),
				actorId: field(row, 'actor_id'),
				authorityDecisionId: field(row, 'authority_decision_id'),
				createdAt: field(row, 'created_at')
			})
		) {
			throw new Error('project_bundle_digest_invalid');
		}
		const artifactShas = jobArtifactShas.get(field(row, 'job_id'));
		const outputSha256 = field(row, 'output_sha256');
		// A job with artifacts must bind the event to one of them. A job with no
		// artifacts (a review on a fixture that never produced media) carries no
		// binding to check, including an empty digest.
		if (artifactShas && artifactShas.size > 0 && !artifactShas.has(outputSha256)) {
			throw new Error('project_bundle_relationship_invalid');
		}
	}
	const mediaArtifacts = uniqueRowsById(payload.mediaArtifacts, 'id');
	const mediaEvidence = uniqueRowsById(payload.mediaEvidence, 'job_id');
	const approvals = uniqueRowsById(payload.approvals, 'id');
	const handoffs = uniqueRowsById(payload.handoffs, 'id');
	const referenceIds = uniqueFieldSet(payload.referenceAssets, 'id');
	const bundledReferenceIds = uniqueFieldSet(payload.referenceArtifacts, 'assetId');

	if (
		payload.projectSpecs.some((row) => field(row, 'project_id') !== projectId) ||
		payload.outbox.some(
			(row) =>
				field(row, 'aggregate_type') !== 'project' || field(row, 'aggregate_id') !== projectId
		) ||
		payload.fixtureJobs.some((row) => field(row, 'project_id') !== projectId) ||
		payload.fixtureJobs.some((row) => {
			const progress = row.progress;
			const etaSeconds = row.eta_seconds;
			return (
				(progress !== undefined &&
					(typeof progress !== 'number' ||
						!Number.isFinite(progress) ||
						progress < 0 ||
						progress > 1)) ||
				(etaSeconds !== undefined &&
					etaSeconds !== null &&
					(typeof etaSeconds !== 'number' || !Number.isFinite(etaSeconds) || etaSeconds < 0))
			);
		}) ||
		payload.fixtureSpecs.some(
			(row) => field(row, 'project_id') !== projectId || !jobIds.has(field(row, 'job_id'))
		) ||
		!sameSet(jobIds, specJobIds) ||
		payload.fixtureRevisions.some((row) => !jobIds.has(field(row, 'job_id'))) ||
		reviewEvents.some(
			(row) => field(row, 'project_id') !== projectId || !jobIds.has(field(row, 'job_id'))
		) ||
		payload.mediaArtifacts.some((row) => !jobIds.has(field(row, 'job_id'))) ||
		payload.mediaEvidence.some((row) => !jobIds.has(field(row, 'job_id'))) ||
		payload.approvals.some((row) => !jobIds.has(field(row, 'job_id'))) ||
		payload.handoffs.some((row) => !jobIds.has(field(row, 'job_id'))) ||
		payload.receipts.some((row) => !jobIds.has(field(row, 'job_id'))) ||
		payload.referenceAssets.some((row) => field(row, 'project_id') !== projectId) ||
		!sameSet(referenceIds, bundledReferenceIds)
	) {
		throw new Error('project_bundle_relationship_invalid');
	}

	for (const row of payload.mediaEvidence) {
		const jobId = field(row, 'job_id');
		const rawArtifactId = optionalField(row, 'raw_artifact_id');
		const deliveryArtifactId = optionalField(row, 'delivery_artifact_id');
		const rawArtifact = rawArtifactId ? mediaArtifacts.get(rawArtifactId) : undefined;
		const deliveryArtifact = deliveryArtifactId
			? mediaArtifacts.get(deliveryArtifactId)
			: undefined;
		if (
			!rawArtifactId ||
			!rawArtifact ||
			!artifactMatches(mediaArtifacts, rawArtifactId, jobId, 'raw') ||
			(deliveryArtifactId &&
				!artifactMatches(mediaArtifacts, deliveryArtifactId, jobId, 'delivery'))
		) {
			throw new Error('project_bundle_relationship_invalid');
		}
		assertMediaEvidenceTruth(row, jobId, rawArtifact, deliveryArtifact);
	}

	for (const row of payload.approvals) {
		const jobId = field(row, 'job_id');
		const artifact = mediaArtifacts.get(field(row, 'artifact_id'));
		const evidence = mediaEvidence.get(jobId);
		if (
			!artifact ||
			!artifactMatches(mediaArtifacts, field(row, 'artifact_id'), jobId, 'delivery') ||
			field(row, 'output_sha256') !== field(artifact, 'sha256') ||
			!evidence ||
			field(evidence, 'qc_status') !== 'passed'
		) {
			throw new Error('project_bundle_relationship_invalid');
		}
	}

	for (const row of payload.handoffs) {
		const jobId = field(row, 'job_id');
		const artifactId = field(row, 'artifact_id');
		const approval = approvals.get(field(row, 'approval_id'));
		if (
			!artifactMatches(mediaArtifacts, artifactId, jobId, 'delivery') ||
			!approval ||
			field(approval, 'job_id') !== jobId ||
			field(approval, 'artifact_id') !== artifactId ||
			field(approval, 'decision') !== 'approve' ||
			field(row, 'output_sha256') !== field(mediaArtifacts.get(artifactId)!, 'sha256') ||
			field(row, 'output_sha256') !== field(approval, 'output_sha256')
		) {
			throw new Error('project_bundle_relationship_invalid');
		}
	}

	for (const row of payload.receipts) {
		const jobId = field(row, 'job_id');
		const approvalId = optionalField(row, 'approval_id');
		const handoffId = optionalField(row, 'handoff_id');
		const approval = approvalId ? approvals.get(approvalId) : undefined;
		const handoff = handoffId ? handoffs.get(handoffId) : undefined;
		if (
			sha256Text(field(row, 'payload_json')) !== field(row, 'payload_sha256') ||
			(approvalId && (!approval || field(approval, 'job_id') !== jobId)) ||
			(handoffId && (!handoff || field(handoff, 'job_id') !== jobId)) ||
			(approvalId && handoff && field(handoff, 'approval_id') !== approvalId)
		) {
			throw new Error('project_bundle_relationship_invalid');
		}
		assertReceiptTruth(row, jobId, approval, handoff, mediaEvidence.get(jobId));
	}
}

function assertMediaEvidenceTruth(
	row: Record<string, unknown>,
	jobId: string,
	rawArtifact: object,
	deliveryArtifact?: object
): void {
	const qualityJson = field(row, 'quality_report_json');
	const provenanceJson = field(row, 'provenance_json');
	const finishingJson = optionalField(row, 'finishing_manifest_json');
	const finishingSha256 = optionalField(row, 'finishing_manifest_sha256');
	if (
		sha256Text(qualityJson) !== field(row, 'quality_report_sha256') ||
		sha256Text(provenanceJson) !== field(row, 'provenance_sha256') ||
		(finishingJson === null) !== (finishingSha256 === null) ||
		(finishingJson !== null && sha256Text(finishingJson) !== finishingSha256)
	) {
		throw new Error('project_bundle_evidence_invalid');
	}

	const quality = jsonRecord(qualityJson);
	const provenance = jsonRecord(provenanceJson);
	const rawSha256 = field(rawArtifact, 'sha256');
	const deliverySha256 = deliveryArtifact ? field(deliveryArtifact, 'sha256') : undefined;
	if (
		quality.schema !== 'media-studio-quality-report/v1' ||
		quality.artifactSha256 !== (deliverySha256 ?? rawSha256) ||
		quality.passed !== (field(row, 'qc_status') === 'passed') ||
		provenance.schema !== 'media-studio-provenance/v1' ||
		provenance.jobId !== jobId ||
		provenance.source !== 'deterministic-local-fixture' ||
		provenance.rawSha256 !== rawSha256 ||
		provenance.qualityReportSha256 !== field(row, 'quality_report_sha256')
	) {
		throw new Error('project_bundle_evidence_invalid');
	}

	if (!deliveryArtifact) {
		if (
			finishingJson !== null ||
			finishingSha256 !== null ||
			'deliverySha256' in provenance ||
			'derivativeManifest' in provenance ||
			'derivativeManifestSha256' in provenance ||
			'finishingManifestSha256' in provenance
		) {
			throw new Error('project_bundle_evidence_invalid');
		}
		return;
	}

	if (finishingJson === null || finishingSha256 === null) {
		throw new Error('project_bundle_evidence_invalid');
	}
	const finishing = jsonRecord(finishingJson);
	const derivative = recordValue(provenance, 'derivativeManifest');
	if (
		finishing.schema !== 'media-studio-finishing-manifest/v1' ||
		finishing.sourceSha256 !== rawSha256 ||
		provenance.deliverySha256 !== deliverySha256 ||
		provenance.finishingManifestSha256 !== finishingSha256 ||
		provenance.derivativeManifestSha256 !== sha256Text(canonicalJson(derivative)) ||
		derivative.schema !== 'media-studio-derivative-manifest/v1' ||
		derivative.claimFormat !== 'unsigned-local-derivative-evidence' ||
		derivative.signedC2paClaim !== false ||
		derivative.relationship !== 'derived-from' ||
		recordValue(derivative, 'ingredient').sha256 !== rawSha256 ||
		recordValue(derivative, 'successor').sha256 !== deliverySha256 ||
		derivative.finishingManifestSha256 !== finishingSha256
	) {
		throw new Error('project_bundle_evidence_invalid');
	}
}

function assertReceiptTruth(
	row: Record<string, unknown>,
	jobId: string,
	approval: object | undefined,
	handoff: object | undefined,
	evidence: object | undefined
): void {
	const receipt = jsonRecord(field(row, 'payload_json'));
	const receiptType = field(row, 'receipt_type');
	if (receipt.jobId !== jobId) throw new Error('project_bundle_evidence_invalid');
	if (receiptType === 'fixture.approval') {
		if (
			!approval ||
			!evidence ||
			receipt.schema !== 'media-studio-fixture-approval-receipt/v1' ||
			receipt.approvalId !== field(approval, 'id') ||
			receipt.artifactId !== field(approval, 'artifact_id') ||
			receipt.outputSha256 !== field(approval, 'output_sha256') ||
			receipt.qualityReportSha256 !== field(evidence, 'quality_report_sha256') ||
			receipt.provenanceSha256 !== field(evidence, 'provenance_sha256') ||
			receipt.decision !== field(approval, 'decision') ||
			receipt.actorId !== field(approval, 'actor_id') ||
			receipt.authorityDecisionId !== field(approval, 'authority_decision_id')
		) {
			throw new Error('project_bundle_evidence_invalid');
		}
		return;
	}
	if (receiptType === 'fixture.ric-handoff') {
		if (
			!approval ||
			!handoff ||
			receipt.schema !== 'media-studio-fixture-handoff-receipt/v1' ||
			receipt.handoffId !== field(handoff, 'id') ||
			receipt.approvalId !== field(approval, 'id') ||
			receipt.artifactId !== field(handoff, 'artifact_id') ||
			receipt.contentDid !== field(handoff, 'content_did') ||
			receipt.mediaDid !== field(handoff, 'media_did') ||
			receipt.outputSha256 !== field(handoff, 'output_sha256') ||
			receipt.actorId !== field(handoff, 'actor_id') ||
			receipt.authorityDecisionId !== field(handoff, 'authority_decision_id')
		) {
			throw new Error('project_bundle_evidence_invalid');
		}
		return;
	}
	throw new Error('project_bundle_evidence_invalid');
}

function jsonRecord(value: string): Record<string, unknown> {
	try {
		const parsed = JSON.parse(value) as unknown;
		if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
			return parsed as Record<string, unknown>;
		}
	} catch {
		// Classified below.
	}
	throw new Error('project_bundle_evidence_invalid');
}

function recordValue(record: Record<string, unknown>, key: string): Record<string, unknown> {
	const value = record[key];
	if (value && typeof value === 'object' && !Array.isArray(value)) {
		return value as Record<string, unknown>;
	}
	throw new Error('project_bundle_evidence_invalid');
}

function field(row: object, key: string): string {
	const value = Reflect.get(row, key);
	return typeof value === 'string' ? value : '';
}

function optionalField(row: object, key: string): string | null {
	const value = Reflect.get(row, key);
	return value === null || value === undefined ? null : typeof value === 'string' ? value : '';
}

function optionalNumberField(row: object, key: string): number | null {
	const value = Reflect.get(row, key);
	return value === null || value === undefined ? null : typeof value === 'number' ? value : NaN;
}

function uniqueFieldSet(records: readonly object[], key: string): Set<string> {
	const values = records.map((row) => field(row, key));
	const unique = new Set(values);
	if (values.some((value) => !value) || unique.size !== values.length) {
		throw new Error('project_bundle_relationship_invalid');
	}
	return unique;
}

function uniqueRowsById(records: readonly object[], key: string): Map<string, object> {
	const result = new Map<string, object>();
	for (const row of records) {
		const id = field(row, key);
		if (!id || result.has(id)) throw new Error('project_bundle_relationship_invalid');
		result.set(id, row);
	}
	return result;
}

function sameSet(left: Set<string>, right: Set<string>): boolean {
	return left.size === right.size && [...left].every((value) => right.has(value));
}

function artifactMatches(
	artifacts: Map<string, object>,
	artifactId: string,
	jobId: string,
	role?: 'raw' | 'delivery'
): boolean {
	const artifact = artifacts.get(artifactId);
	return Boolean(
		artifact &&
		field(artifact, 'job_id') === jobId &&
		(role === undefined || field(artifact, 'role') === role)
	);
}
