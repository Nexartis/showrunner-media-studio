import type Database from 'better-sqlite3';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

import {
	LOCAL_PROJECT_BUNDLE_SCHEMA,
	assertSafeProjectBundle,
	localProjectPayloadSha256,
	type LocalProjectArtifactBundle,
	type LocalReferenceArtifactBundle,
	type LocalProjectBundlePayload,
	type LocalProjectBundleV1
} from './project-bundle.ts';

type Row = Record<string, unknown>;

const TABLE_COLUMNS = {
	projects: ['id', 'tenant_ref', 'name', 'created_at', 'updated_at'],
	project_specs: [
		'id',
		'project_id',
		'revision',
		'schema_name',
		'spec_json',
		'spec_sha256',
		'created_at'
	],
	outbox: [
		'id',
		'kind',
		'aggregate_type',
		'aggregate_id',
		'idempotency_key',
		'payload_json',
		'status',
		'attempts',
		'available_at',
		'created_at',
		'dispatched_at',
		'delivery_state',
		'updated_at',
		'effect_started_at',
		'acknowledged_at',
		'provider_job_id',
		'failure_reason'
	],
	fixture_generation_specs: [
		'job_id',
		'project_id',
		'brief_revision',
		'prompt',
		'resolution',
		'aspect_ratio',
		'duration_seconds',
		'spec_digest',
		'submission_json',
		'created_at'
	],
	fixture_generation_jobs: [
		'id',
		'project_id',
		'state',
		'state_revision',
		'submitted_by',
		'authority_decision_id',
		'provider_job_id',
		'credential_state',
		'poll_count',
		'recovery_note',
		'progress',
		'eta_seconds',
		'created_at',
		'updated_at',
		'failure_reason'
	],
	fixture_generation_state_revisions: ['job_id', 'revision', 'state', 'changed_at', 'reason'],
	fixture_media_artifacts: [
		'id',
		'job_id',
		'role',
		'private_locator',
		'sha256',
		'byte_length',
		'media_type',
		'probe_json',
		'created_at'
	],
	fixture_media_evidence: [
		'job_id',
		'raw_artifact_id',
		'delivery_artifact_id',
		'qc_status',
		'findings_json',
		'quality_report_json',
		'quality_report_sha256',
		'finishing_manifest_json',
		'finishing_manifest_sha256',
		'provenance_json',
		'provenance_sha256',
		'measured_at'
	],
	fixture_approvals: [
		'id',
		'job_id',
		'artifact_id',
		'decision',
		'actor_id',
		'authority_decision_id',
		'output_sha256',
		'created_at'
	],
	fixture_receipts: [
		'id',
		'job_id',
		'approval_id',
		'handoff_id',
		'receipt_type',
		'payload_json',
		'payload_sha256',
		'created_at'
	],
	fixture_handoffs: [
		'id',
		'job_id',
		'artifact_id',
		'approval_id',
		'content_did',
		'media_did',
		'output_sha256',
		'actor_id',
		'authority_decision_id',
		'status',
		'created_at'
	],
	reference_assets: [
		'id',
		'project_id',
		'sha256',
		'byte_length',
		'media_type',
		'width',
		'height',
		'private_locator',
		'created_by',
		'created_at'
	]
} as const;

type BundleTable = keyof typeof TABLE_COLUMNS;

export function exportLocalProjectBundle(input: {
	database: Database.Database;
	artifactRoot: string;
	projectId: string;
	exportedAt: string;
}): LocalProjectBundleV1 {
	return input.database.transaction(() => exportLocalProjectBundleSnapshot(input)).deferred();
}

function exportLocalProjectBundleSnapshot(input: {
	database: Database.Database;
	artifactRoot: string;
	projectId: string;
	exportedAt: string;
}): LocalProjectBundleV1 {
	const project = input.database
		.prepare<[string], Row>('SELECT * FROM projects WHERE id = ?')
		.get(input.projectId);
	if (!project) throw new Error('project_not_found');
	const jobs = rows(
		input.database,
		'SELECT * FROM fixture_generation_jobs WHERE project_id = ?',
		input.projectId
	);
	const jobIds = jobs.map((row) => String(row.id));
	const mediaArtifacts = relatedRows(input.database, 'fixture_media_artifacts', 'job_id', jobIds);
	const artifacts: LocalProjectArtifactBundle[] = mediaArtifacts.map((row) => {
		const artifactRoot = resolve(input.artifactRoot);
		const privateLocator = resolve(String(row.private_locator));
		if (!privateLocator.startsWith(`${artifactRoot}${sep}`)) {
			throw new Error('project_artifact_locator_invalid');
		}
		const bytes = readFileSync(privateLocator);
		if (
			bytes.byteLength !== Number(row.byte_length) ||
			createHash('sha256').update(bytes).digest('hex') !== String(row.sha256)
		) {
			throw new Error('project_bundle_artifact_invalid');
		}
		const mediaType = row.media_type as LocalProjectArtifactBundle['mediaType'];
		const extension = mediaType === 'video/quicktime' ? 'mov' : 'mp4';
		return {
			path: `artifacts/${String(row.job_id)}/${String(row.role)}.${extension}`,
			jobId: String(row.job_id),
			role: row.role as 'raw' | 'delivery',
			sha256: String(row.sha256),
			byteLength: Number(row.byte_length),
			mediaType,
			base64: bytes.toString('base64')
		};
	});
	const sanitizedArtifacts = mediaArtifacts.map((row) => {
		const sanitized = { ...row };
		delete sanitized.private_locator;
		return sanitized;
	});
	const referenceAssets = rows(
		input.database,
		'SELECT * FROM reference_assets WHERE project_id = ? ORDER BY created_at',
		input.projectId
	);
	const referenceArtifacts: LocalReferenceArtifactBundle[] = referenceAssets.map((row) => {
		const artifactRoot = resolve(input.artifactRoot);
		const privateLocator = resolve(String(row.private_locator));
		if (!privateLocator.startsWith(`${artifactRoot}${sep}`))
			throw new Error('project_artifact_locator_invalid');
		const mediaType = row.media_type as 'image/png' | 'image/jpeg';
		const extension = mediaType === 'image/png' ? 'png' : 'jpg';
		const bytes = readFileSync(privateLocator);
		if (
			bytes.byteLength !== Number(row.byte_length) ||
			createHash('sha256').update(bytes).digest('hex') !== String(row.sha256)
		) {
			throw new Error('project_bundle_reference_invalid');
		}
		return {
			path: `references/${String(row.id)}.${extension}`,
			assetId: String(row.id),
			sha256: String(row.sha256),
			byteLength: Number(row.byte_length),
			mediaType,
			base64: bytes.toString('base64')
		};
	});
	const sanitizedReferenceAssets = referenceAssets.map((row) => {
		const sanitized = { ...row };
		delete sanitized.private_locator;
		return sanitized;
	});
	const payload: LocalProjectBundlePayload = {
		project,
		projectSpecs: rows(
			input.database,
			'SELECT * FROM project_specs WHERE project_id = ? ORDER BY revision',
			input.projectId
		),
		outbox: rows(
			input.database,
			'SELECT * FROM outbox WHERE aggregate_id = ? ORDER BY created_at',
			input.projectId
		),
		fixtureSpecs: relatedRows(input.database, 'fixture_generation_specs', 'job_id', jobIds),
		fixtureJobs: jobs,
		fixtureRevisions: relatedRows(
			input.database,
			'fixture_generation_state_revisions',
			'job_id',
			jobIds
		),
		mediaArtifacts: sanitizedArtifacts,
		mediaEvidence: relatedRows(input.database, 'fixture_media_evidence', 'job_id', jobIds),
		approvals: relatedRows(input.database, 'fixture_approvals', 'job_id', jobIds),
		receipts: relatedRows(input.database, 'fixture_receipts', 'job_id', jobIds),
		handoffs: relatedRows(input.database, 'fixture_handoffs', 'job_id', jobIds),
		referenceAssets: sanitizedReferenceAssets,
		referenceArtifacts,
		artifacts
	};
	const bundle: LocalProjectBundleV1 = {
		schema: LOCAL_PROJECT_BUNDLE_SCHEMA,
		projectId: input.projectId,
		tenantRef: String(project.tenant_ref),
		exportedAt: input.exportedAt,
		payloadSha256: localProjectPayloadSha256(payload),
		payload
	};
	assertSafeProjectBundle(bundle);
	return bundle;
}

export function importLocalProjectBundle(input: {
	database: Database.Database;
	artifactRoot: string;
	bundle: LocalProjectBundleV1;
	tenantRef: string;
}): { projectId: string; artifactCount: number } {
	assertSafeProjectBundle(input.bundle);
	if (input.bundle.tenantRef !== input.tenantRef) throw new Error('project_bundle_tenant_mismatch');
	if (input.database.prepare('SELECT 1 FROM projects WHERE id = ?').get(input.bundle.projectId)) {
		throw new Error('project_import_would_overwrite');
	}
	const payload = input.bundle.payload;

	const stageRoot = join(input.artifactRoot, `.import-${randomUUID()}`);
	const movedRoots: string[] = [];
	try {
		for (const artifact of payload.artifacts) {
			const destinationRoot = join(input.artifactRoot, artifact.jobId);
			if (existsSync(destinationRoot)) throw new Error('project_import_would_overwrite');
			const extension = artifact.mediaType === 'video/quicktime' ? 'mov' : 'mp4';
			const stagePath = join(stageRoot, artifact.jobId, `${artifact.role}.${extension}`);
			mkdirSync(dirname(stagePath), { recursive: true, mode: 0o700 });
			writeFileSync(stagePath, Buffer.from(artifact.base64, 'base64'), { mode: 0o600 });
		}
		for (const artifact of payload.referenceArtifacts) {
			const extension = artifact.mediaType === 'image/png' ? 'png' : 'jpg';
			const stagePath = join(stageRoot, 'references', `${artifact.assetId}.${extension}`);
			mkdirSync(dirname(stagePath), { recursive: true, mode: 0o700 });
			writeFileSync(stagePath, Buffer.from(artifact.base64, 'base64'), { mode: 0o600 });
		}
		for (const jobId of new Set(payload.artifacts.map((artifact) => artifact.jobId))) {
			const destinationRoot = join(input.artifactRoot, jobId);
			renameSync(join(stageRoot, jobId), destinationRoot);
			movedRoots.push(destinationRoot);
		}
		if (payload.referenceArtifacts.length > 0) {
			const destinationRoot = join(input.artifactRoot, 'references', input.bundle.projectId);
			if (existsSync(destinationRoot)) throw new Error('project_import_would_overwrite');
			mkdirSync(dirname(destinationRoot), { recursive: true, mode: 0o700 });
			renameSync(join(stageRoot, 'references'), destinationRoot);
			movedRoots.push(destinationRoot);
		}

		input.database
			.transaction(() => {
				insertRows(input.database, 'projects', [payload.project]);
				insertRows(input.database, 'project_specs', payload.projectSpecs);
				insertRows(input.database, 'outbox', payload.outbox);
				insertRows(input.database, 'fixture_generation_specs', payload.fixtureSpecs);
				insertRows(
					input.database,
					'fixture_generation_jobs',
					payload.fixtureJobs.map((row) => ({
						...row,
						progress:
							typeof row.progress === 'number'
								? row.progress
								: ['ready_for_review', 'approved', 'rejected'].includes(String(row.state))
									? 1
									: 0,
						eta_seconds: typeof row.eta_seconds === 'number' ? row.eta_seconds : null
					}))
				);
				insertRows(input.database, 'fixture_generation_state_revisions', payload.fixtureRevisions);
				insertRows(
					input.database,
					'fixture_media_artifacts',
					payload.mediaArtifacts.map((row) => ({
						...row,
						private_locator: join(
							input.artifactRoot,
							String(row.job_id),
							`${String(row.role)}.${row.media_type === 'video/quicktime' ? 'mov' : 'mp4'}`
						)
					}))
				);
				insertRows(input.database, 'fixture_media_evidence', payload.mediaEvidence);
				insertRows(input.database, 'fixture_approvals', payload.approvals);
				insertRows(input.database, 'fixture_handoffs', payload.handoffs);
				insertRows(input.database, 'fixture_receipts', payload.receipts);
				insertRows(
					input.database,
					'reference_assets',
					payload.referenceAssets.map((row) => ({
						...row,
						private_locator: join(
							input.artifactRoot,
							'references',
							input.bundle.projectId,
							`${String(row.id)}.${row.media_type === 'image/png' ? 'png' : 'jpg'}`
						)
					}))
				);
			})
			.immediate();
		return {
			projectId: input.bundle.projectId,
			artifactCount: payload.artifacts.length + payload.referenceArtifacts.length
		};
	} catch (error) {
		for (const root of movedRoots) rmSync(root, { recursive: true, force: true });
		throw error;
	} finally {
		rmSync(stageRoot, { recursive: true, force: true });
	}
}

function rows(database: Database.Database, query: string, value: string): Row[] {
	return database.prepare<[string], Row>(query).all(value);
}

function relatedRows(
	database: Database.Database,
	table: string,
	column: string,
	ids: string[]
): Row[] {
	if (ids.length === 0) return [];
	const placeholders = ids.map(() => '?').join(',');
	return database
		.prepare(`SELECT * FROM ${table} WHERE ${column} IN (${placeholders})`)
		.all(...ids) as Row[];
}

function insertRows(database: Database.Database, table: BundleTable, records: Row[]): void {
	const columns: readonly string[] = TABLE_COLUMNS[table];
	for (const record of records) {
		const recordColumns = Object.keys(record);
		if (
			recordColumns.length !== columns.length ||
			recordColumns.some((column) => !columns.includes(column)) ||
			columns.some((column) => !(column in record))
		) {
			throw new Error('project_bundle_columns_invalid');
		}
		const placeholders = columns.map(() => '?').join(',');
		database
			.prepare(`INSERT INTO ${table} (${columns.join(',')}) VALUES (${placeholders})`)
			.run(...columns.map((column) => record[column]));
	}
}
