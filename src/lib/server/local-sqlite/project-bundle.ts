import { createHash } from 'node:crypto';

export const LOCAL_PROJECT_BUNDLE_SCHEMA = 'media-studio-local-project/v2' as const;

export interface LocalProjectArtifactBundle {
	path: string;
	jobId: string;
	role: 'raw' | 'delivery';
	sha256: string;
	byteLength: number;
	mediaType: 'video/mp4';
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

export function localProjectPayloadSha256(payload: LocalProjectBundlePayload): string {
	return createHash('sha256').update(canonicalJson(payload)).digest('hex');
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
		const expectedPath = `artifacts/${artifact.jobId}/${artifact.role}.mp4`;
		if (
			!isSafeSegment(artifact.jobId) ||
			(artifact.role !== 'raw' && artifact.role !== 'delivery') ||
			artifact.mediaType !== 'video/mp4' ||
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
			!/^ref-[a-f0-9]{32}$/.test(artifact.assetId) ||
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
	const mediaArtifacts = uniqueRowsById(payload.mediaArtifacts, 'id');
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
		payload.fixtureSpecs.some(
			(row) => field(row, 'project_id') !== projectId || !jobIds.has(field(row, 'job_id'))
		) ||
		!sameSet(jobIds, specJobIds) ||
		payload.fixtureRevisions.some((row) => !jobIds.has(field(row, 'job_id'))) ||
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
		if (
			(rawArtifactId && !artifactMatches(mediaArtifacts, rawArtifactId, jobId, 'raw')) ||
			(deliveryArtifactId &&
				!artifactMatches(mediaArtifacts, deliveryArtifactId, jobId, 'delivery'))
		) {
			throw new Error('project_bundle_relationship_invalid');
		}
	}

	for (const row of payload.approvals) {
		const jobId = field(row, 'job_id');
		if (!artifactMatches(mediaArtifacts, field(row, 'artifact_id'), jobId, 'delivery')) {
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
			field(approval, 'artifact_id') !== artifactId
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
			(approvalId && (!approval || field(approval, 'job_id') !== jobId)) ||
			(handoffId && (!handoff || field(handoff, 'job_id') !== jobId)) ||
			(approvalId && handoff && field(handoff, 'approval_id') !== approvalId)
		) {
			throw new Error('project_bundle_relationship_invalid');
		}
	}
}

function field(row: object, key: string): string {
	const value = Reflect.get(row, key);
	return typeof value === 'string' ? value : '';
}

function optionalField(row: object, key: string): string | null {
	const value = Reflect.get(row, key);
	return value === null || value === undefined ? null : typeof value === 'string' ? value : '';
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

function isSafeSegment(value: string): boolean {
	return /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/.test(value);
}
