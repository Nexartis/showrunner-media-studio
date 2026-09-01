import { createHash } from 'node:crypto';

export const LOCAL_PROJECT_BUNDLE_SCHEMA = 'media-studio-local-project/v1' as const;

export interface LocalProjectArtifactBundle {
	path: string;
	jobId: string;
	role: 'raw' | 'delivery';
	sha256: string;
	byteLength: number;
	mediaType: 'video/mp4';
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
}

function isSafeSegment(value: string): boolean {
	return /^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/.test(value);
}
