// SPDX-License-Identifier: MIT
import Database from 'better-sqlite3';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import sharp, { type Metadata } from 'sharp';

sharp.cache({ memory: 64, items: 50 });

import { transitionGenerationState, type GenerationState } from '../generation/state.ts';
import { ReferenceImageError } from '../reference-image.ts';
import type {
	ControlPlaneStore,
	CustodiedSourceMedia,
	CustodyRecord,
	DurableFixtureGenerationJob,
	DurableJobRecord,
	DurableStateRevision,
	FixtureMediaArtifact,
	FixtureMediaEvidence,
	FixtureReviewEvidence,
	ImmutableSpecRecord,
	OutboxRecord,
	OutboxRecoverySummary,
	OutboxState,
	ProjectRecord,
	ReferenceAssetRecord,
	ReferenceImageNormalization
} from './contracts.ts';
import {
	canonicalJson as canonicalMediaJson,
	FixturePipelineError,
	runFixtureMediaPipeline,
	sha256File,
	sha256Text,
	type FixturePipelineResult
} from './node-media.ts';
import {
	ControlPlaneConflictError,
	ControlPlaneNotFoundError,
	IdempotencyConflictError,
	PaidSubmissionOutboxForbiddenError
} from './errors.ts';
import { SQLITE_MIGRATIONS } from './schema.ts';
import { exportLocalProjectBundle, importLocalProjectBundle } from './node-project-bundle.ts';
import { fixtureReviewEventSha256, type LocalProjectBundleV1 } from './project-bundle.ts';
import { isBumperDurationSeconds } from '../../media/contracts.ts';
import {
	createDefaultFinishingProfile,
	normalizeFinishingProfile,
	validateFinishingProfile,
	type FinishingProfile as StudioFinishingProfile
} from '../../finishing/index.ts';
import {
	parseIntakeLineage,
	parseIntakeProvenance,
	sourceCustodyEvidence
} from '../../intake/batch.ts';
import type {
	FixtureReviewDecision,
	FixtureReviewEvent,
	IntakeLineage,
	IntakeProvenance
} from '../../intake/contracts.ts';
import {
	custodyLocalSourceMedia as custodyLocalSourceMediaFile,
	custodyRemoteSourceMedia as custodyRemoteSourceMediaStream
} from '../intake/source-media-node.ts';

interface ProjectRow {
	id: string;
	tenant_ref: string;
	name: string;
	created_at: string;
	updated_at: string;
}

interface ReferenceAssetRow {
	id: string;
	project_id: string;
	sha256: string;
	byte_length: number;
	media_type: 'image/png' | 'image/jpeg';
	width: number;
	height: number;
	private_locator: string;
	created_by: string;
	created_at: string;
}

interface SpecRow {
	id: string;
	project_id: string;
	revision: number;
	schema_name: string;
	spec_json: string;
	spec_sha256: string;
	created_at: string;
}

interface JobRow {
	id: string;
	project_id: string;
	spec_id: string;
	state: GenerationState;
	state_revision: number;
	provider_job_id: string | null;
	request_digest: string | null;
	created_at: string;
	updated_at: string;
}

interface StateRow {
	job_id: string;
	revision: number;
	state: GenerationState;
	changed_at: string;
	reason: string | null;
}

interface AttemptRow {
	idempotency_key: string;
	job_id: string;
	request_digest: string;
	status: 'begun' | 'confirmed';
	provider_job_id: string | null;
}

interface OutboxRow {
	id: string;
	kind: string;
	aggregate_type: string;
	aggregate_id: string;
	idempotency_key: string;
	payload_json: string;
	status: 'pending' | 'dispatched' | 'failed';
	delivery_state: OutboxState;
	attempts: number;
	available_at: string;
	created_at: string;
	updated_at: string | null;
	effect_started_at: string | null;
	acknowledged_at: string | null;
	provider_job_id: string | null;
	failure_reason: string | null;
}

interface FixtureGenerationRow {
	id: string;
	project_id: string;
	brief_revision: number;
	state: GenerationState;
	state_revision: number;
	prompt: string;
	resolution: '1080p';
	aspect_ratio: '16:9';
	duration_seconds: number;
	submission_json: string;
	progress: number;
	eta_seconds: number | null;
	spec_digest: string;
	submitted_by: string;
	authority_decision_id: string;
	provider_job_id: string | null;
	credential_state: 'not_configured';
	poll_count: number;
	recovery_note: string | null;
	failure_reason: string | null;
	created_at: string;
	updated_at: string;
}

const FIXTURE_GENERATION_SELECT = `
SELECT
  jobs.id,
  jobs.project_id,
  specs.brief_revision,
  jobs.state,
  jobs.state_revision,
  specs.prompt,
  specs.resolution,
  specs.aspect_ratio,
  specs.duration_seconds,
  specs.submission_json,
  jobs.progress,
  jobs.eta_seconds,
  specs.spec_digest,
  jobs.submitted_by,
  jobs.authority_decision_id,
  jobs.provider_job_id,
  jobs.credential_state,
  jobs.poll_count,
  jobs.recovery_note,
  jobs.failure_reason,
  jobs.created_at,
  jobs.updated_at
FROM fixture_generation_jobs AS jobs
JOIN fixture_generation_specs AS specs ON specs.job_id = jobs.id`;

interface CustodyRow {
	id: string;
	job_id: string;
	role: string;
	private_locator: string;
	sha256: string;
	byte_length: number;
	media_type: string;
	created_at: string;
}

interface FixtureMediaArtifactRow {
	id: string;
	job_id: string;
	role: 'raw' | 'delivery';
	private_locator: string;
	sha256: string;
	byte_length: number;
	media_type: 'video/mp4' | 'video/quicktime';
	probe_json: string;
	created_at: string;
}

interface FixtureMediaEvidenceRow {
	job_id: string;
	raw_artifact_id: string | null;
	delivery_artifact_id: string | null;
	qc_status: 'passed' | 'failed';
	findings_json: string;
	quality_report_json: string;
	quality_report_sha256: string;
	finishing_manifest_json: string | null;
	finishing_manifest_sha256: string | null;
	provenance_json: string;
	provenance_sha256: string;
	measured_at: string;
}

interface FixtureReviewEventRow {
	id: string;
	idempotency_key: string;
	job_id: string;
	project_id: string;
	output_sha256: string;
	decision: FixtureReviewDecision;
	notes: string;
	reason_code: string | null;
	timecode_sec: number | null;
	actor_id: string;
	authority_decision_id: string;
	event_sha256: string;
	created_at: string;
}

export interface LocalSqliteStoreOptions {
	path: string;
	artifactRoot?: string;
	clock?: () => Date;
	idFactory?: () => string;
	busyTimeoutMs?: number;
	ffmpegPath?: string;
	ffprobePath?: string;
	mediaProcessTimeoutMs?: number;
	fixtureSourceWidth?: number;
	fixtureSourceHeight?: number;
	whisperPath?: string;
	whisperModelPaths?: Partial<Record<'base' | 'small', string>>;
	/** Legacy base-model path retained for existing local configurations. */
	whisperModelPath?: string;
	fontFiles?: Readonly<Record<string, string>>;
	captionsFontFile?: string;
	captionsFontFamily?: string;
	sourceRoots?: readonly string[];
	maxSourceBytes?: number;
}

function canonicalJson(value: unknown, ancestors = new Set<object>()): string {
	if (value === null) return 'null';
	if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
	if (typeof value === 'number') {
		if (!Number.isFinite(value))
			throw new TypeError('Canonical JSON does not allow non-finite numbers');
		return JSON.stringify(value);
	}
	if (typeof value !== 'object')
		throw new TypeError(`Canonical JSON does not allow ${typeof value}`);
	if (ancestors.has(value)) throw new TypeError('Canonical JSON does not allow cycles');
	ancestors.add(value);
	try {
		if (Array.isArray(value))
			return `[${value.map((item) => canonicalJson(item, ancestors)).join(',')}]`;
		const entries = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
		return `{${entries
			.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item, ancestors)}`)
			.join(',')}}`;
	} finally {
		ancestors.delete(value);
	}
}

function sha256(value: string | Uint8Array): string {
	return createHash('sha256').update(value).digest('hex');
}

export interface NormalizedReferenceImage extends ReferenceImageNormalization {
	bytes: Buffer;
}

/**
 * The one reference-image normalisation (EXIF rotate + deterministic re-encode).
 *
 * Authority must bind to the bytes actually stored, so the route normalises
 * with this helper, hashes the result, and authorises on that digest. The store
 * then re-runs the same deterministic pipeline on the submitted bytes and
 * asserts the digest matches the authorised one before persisting.
 */
export async function normalizeReferenceImage(
	bytes: Uint8Array,
	declaredMediaType: string
): Promise<NormalizedReferenceImage> {
	if (bytes.byteLength === 0 || bytes.byteLength > 20_000_000) {
		throw new ReferenceImageError(
			'reference_image_size_invalid',
			'Reference image must be between 1 byte and 20 MB'
		);
	}
	if (declaredMediaType !== 'image/png' && declaredMediaType !== 'image/jpeg') {
		throw new ReferenceImageError(
			'reference_image_type_invalid',
			'Only PNG and JPEG reference images are supported'
		);
	}
	let metadata: Metadata;
	try {
		metadata = await sharp(Buffer.from(bytes), {
			failOn: 'error',
			limitInputPixels: 36_000_000,
			sequentialRead: true
		}).metadata();
	} catch {
		throw new ReferenceImageError(
			'reference_image_invalid',
			'The selected image is truncated or cannot be decoded safely'
		);
	}
	const detectedMediaType =
		metadata.format === 'png' ? 'image/png' : metadata.format === 'jpeg' ? 'image/jpeg' : null;
	if (!detectedMediaType || detectedMediaType !== declaredMediaType) {
		throw new ReferenceImageError(
			'reference_image_type_mismatch',
			'Reference image type does not match its decoded bytes'
		);
	}
	const width = metadata.width ?? 0;
	const height = metadata.height ?? 0;
	const ratio = width / height;
	if (
		width < 300 ||
		width > 6000 ||
		height < 300 ||
		height > 6000 ||
		ratio < 0.4 ||
		ratio > 2.5
	) {
		throw new ReferenceImageError(
			'reference_image_dimensions_invalid',
			'Reference image must be 300–6000px per side with an aspect ratio from 0.4 to 2.5'
		);
	}
	const image = sharp(Buffer.from(bytes), {
		failOn: 'error',
		limitInputPixels: 36_000_000,
		sequentialRead: true
	}).rotate();
	try {
		const normalized =
			detectedMediaType === 'image/png'
				? await image.png({ compressionLevel: 9 }).toBuffer()
				: await image.jpeg({ quality: 95, mozjpeg: true }).toBuffer();
		return { bytes: normalized, mediaType: detectedMediaType, width, height };
	} catch {
		throw new ReferenceImageError(
			'reference_image_invalid',
			'The selected image is truncated or cannot be decoded safely'
		);
	}
}

/**
 * The project bundle only understands project-scoped outbox effects
 * (`aggregate_type = 'project'`). Legacy callers wrote `studio-project`; v10
 * canonicalized existing rows once, so new writes must canonicalize at the door
 * or they re-drift and break export relationship validation.
 */
function canonicalOutboxAggregateType(value: string): string {
	if (value === 'studio-project') return 'project';
	if (value !== 'project') {
		throw new ControlPlaneConflictError(`outbox_aggregate_type_unsupported: ${value}`);
	}
	return value;
}

/**
 * Media GETs stream bytes on success, so a failure must still be a classified
 * JSON refusal rather than a bare text body (NEE-P-CONSISTENT).
 */
function mediaRefusal(errorClass: string, message: string, status: number): Response {
	return Response.json(
		{ ok: false, error: errorClass, error_class: errorClass, message },
		{ status, headers: { 'cache-control': 'no-store' } }
	);
}

export function deriveFixtureHandoffIdentifiers(input: {
	jobId: string;
	artifactId: string;
	outputSha256: string;
}): { contentDid: string; mediaDid: string } {
	const identityDigest = sha256(
		canonicalJson({
			schema: 'media-studio-fixture-handoff-identity/v1',
			jobId: input.jobId,
			artifactId: input.artifactId,
			outputSha256: input.outputSha256
		})
	).slice(0, 48);
	return {
		contentDid: `did:webvh:local-did.ocmeregistry.com:content:bumper-${identityDigest}`,
		mediaDid: `did:webvh:local-did.ocmeregistry.com:media:bumper-${identityDigest}`
	};
}

function projectFromRow(row: ProjectRow): ProjectRecord {
	return {
		id: row.id,
		tenantRef: row.tenant_ref,
		name: row.name,
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

function referenceAssetFromRow(row: ReferenceAssetRow): ReferenceAssetRecord {
	return {
		id: row.id,
		projectId: row.project_id,
		sha256: row.sha256,
		byteLength: row.byte_length,
		mediaType: row.media_type,
		width: row.width,
		height: row.height,
		privateLocator: row.private_locator,
		createdBy: row.created_by,
		createdAt: row.created_at
	};
}

function specFromRow(row: SpecRow): ImmutableSpecRecord {
	return {
		id: row.id,
		projectId: row.project_id,
		revision: row.revision,
		schema: row.schema_name,
		spec: JSON.parse(row.spec_json) as unknown,
		sha256: row.spec_sha256,
		createdAt: row.created_at
	};
}

function jobFromRow(row: JobRow): DurableJobRecord {
	return {
		id: row.id,
		projectId: row.project_id,
		specId: row.spec_id,
		state: row.state,
		stateRevision: row.state_revision,
		...(row.provider_job_id ? { providerJobId: row.provider_job_id } : {}),
		...(row.request_digest ? { requestDigest: row.request_digest } : {}),
		createdAt: row.created_at,
		updatedAt: row.updated_at
	};
}

function outboxFromRow(row: OutboxRow): OutboxRecord {
	return {
		id: row.id,
		kind: row.kind,
		aggregateType: row.aggregate_type,
		aggregateId: row.aggregate_id,
		idempotencyKey: row.idempotency_key,
		payload: JSON.parse(row.payload_json) as unknown,
		status: row.delivery_state,
		attempts: row.attempts,
		availableAt: row.available_at,
		createdAt: row.created_at,
		updatedAt: row.updated_at ?? row.created_at,
		...(row.effect_started_at ? { effectStartedAt: row.effect_started_at } : {}),
		...(row.acknowledged_at ? { acknowledgedAt: row.acknowledged_at } : {}),
		...(row.provider_job_id ? { providerJobId: row.provider_job_id } : {}),
		...(row.failure_reason ? { failureReason: row.failure_reason } : {})
	};
}

function fixtureGenerationFromRow(row: FixtureGenerationRow): DurableFixtureGenerationJob {
	let finishing = createDefaultFinishingProfile();
	let intake: IntakeProvenance | undefined;
	let lineage: IntakeLineage | undefined;
	try {
		const submission = JSON.parse(row.submission_json) as {
			finishing?: StudioFinishingProfile;
			intake?: unknown;
			lineage?: unknown;
		};
		if (submission.finishing) finishing = normalizeFinishingProfile(submission.finishing);
		if (validateFinishingProfile(finishing).length > 0)
			throw new Error('persisted finishing profile is invalid');
		if (submission.intake) intake = parseIntakeProvenance(submission.intake);
		if (submission.lineage) lineage = parseIntakeLineage(submission.lineage);
	} catch (error) {
		throw new ControlPlaneConflictError(
			`Fixture finishing snapshot is unreadable: ${error instanceof Error ? error.message : String(error)}`
		);
	}
	return {
		id: row.id,
		projectId: row.project_id,
		briefRevision: row.brief_revision,
		status: row.state,
		prompt: row.prompt,
		resolution: row.resolution,
		aspectRatio: row.aspect_ratio,
		durationSeconds: row.duration_seconds,
		finishing,
		progress: row.progress,
		...(row.eta_seconds === null ? {} : { etaSeconds: row.eta_seconds }),
		specDigest: row.spec_digest,
		submittedBy: row.submitted_by,
		authorityDecisionId: row.authority_decision_id,
		...(row.provider_job_id ? { providerJobId: row.provider_job_id } : {}),
		credentialState: row.credential_state,
		estimatedCostUsd: 0,
		actualCostUsd: 0,
		pollCount: row.poll_count,
		createdAt: row.created_at,
		updatedAt: row.updated_at,
		...(intake ? { intake } : {}),
		...(lineage ? { lineage } : {}),
		...(row.recovery_note ? { recoveryNote: row.recovery_note } : {}),
		...(row.failure_reason ? { failureReason: row.failure_reason } : {})
	};
}

function fixtureMediaArtifactFromRow(row: FixtureMediaArtifactRow): FixtureMediaArtifact {
	return {
		id: row.id,
		jobId: row.job_id,
		role: row.role,
		privateLocator: row.private_locator,
		sha256: row.sha256,
		byteLength: row.byte_length,
		mediaType: row.media_type,
		probe: JSON.parse(row.probe_json) as FixtureMediaArtifact['probe'],
		mediaUrl: `/api/local/media/${encodeURIComponent(row.job_id)}/${row.role}`,
		createdAt: row.created_at
	};
}

function fixtureMediaEvidenceFromRow(row: FixtureMediaEvidenceRow): FixtureMediaEvidence {
	return {
		jobId: row.job_id,
		status: row.qc_status,
		...(row.raw_artifact_id ? { rawArtifactId: row.raw_artifact_id } : {}),
		...(row.delivery_artifact_id ? { deliveryArtifactId: row.delivery_artifact_id } : {}),
		findings: JSON.parse(row.findings_json) as FixtureMediaEvidence['findings'],
		qualityReportSha256: row.quality_report_sha256,
		...(row.finishing_manifest_json
			? {
					finishingManifest: JSON.parse(row.finishing_manifest_json) as NonNullable<
						FixtureMediaEvidence['finishingManifest']
					>
				}
			: {}),
		...(row.finishing_manifest_sha256
			? { finishingManifestSha256: row.finishing_manifest_sha256 }
			: {}),
		provenance: JSON.parse(row.provenance_json) as Record<string, unknown>,
		provenanceSha256: row.provenance_sha256,
		measuredAt: row.measured_at
	};
}

function fixtureReviewEventFromRow(row: FixtureReviewEventRow): FixtureReviewEvent {
	return {
		schema: 'aimvs-media-review-event/v1',
		id: row.id,
		idempotencyKey: row.idempotency_key,
		jobId: row.job_id,
		projectId: row.project_id,
		outputSha256: row.output_sha256,
		decision: row.decision,
		notes: row.notes,
		...(row.reason_code ? { reasonCode: row.reason_code } : {}),
		...(row.timecode_sec === null ? {} : { timecodeSec: row.timecode_sec }),
		actorId: row.actor_id,
		authorityDecisionId: row.authority_decision_id,
		createdAt: row.created_at,
		sha256: row.event_sha256
	};
}

function custodyFromRow(row: CustodyRow): CustodyRecord {
	return {
		id: row.id,
		jobId: row.job_id,
		role: row.role,
		privateLocator: row.private_locator,
		sha256: row.sha256,
		byteLength: row.byte_length,
		mediaType: row.media_type,
		createdAt: row.created_at
	};
}

export class LocalSqliteControlPlaneStore implements ControlPlaneStore {
	readonly database: Database.Database;
	private readonly clock: () => Date;
	private readonly idFactory: () => string;
	readonly artifactRoot: string;
	readonly sourceRoots: readonly string[];
	private readonly maxSourceBytes: number | undefined;
	private readonly mediaOptions: Pick<
		LocalSqliteStoreOptions,
		| 'ffmpegPath'
		| 'ffprobePath'
		| 'mediaProcessTimeoutMs'
		| 'fixtureSourceWidth'
		| 'fixtureSourceHeight'
		| 'whisperPath'
		| 'whisperModelPaths'
		| 'whisperModelPath'
		| 'fontFiles'
		| 'captionsFontFile'
		| 'captionsFontFamily'
	>;

	constructor(options: LocalSqliteStoreOptions) {
		if (options.path !== ':memory:') mkdirSync(dirname(options.path), { recursive: true });
		this.database = new Database(options.path, { timeout: options.busyTimeoutMs ?? 5_000 });
		this.clock = options.clock ?? (() => new Date());
		this.idFactory = options.idFactory ?? randomUUID;
		this.artifactRoot =
			options.artifactRoot ??
			(options.path === ':memory:'
				? resolve(process.cwd(), '.media-studio/test-artifacts')
				: resolve(dirname(options.path), 'artifacts'));
		this.sourceRoots = options.sourceRoots?.map((root) => resolve(root)) ?? [];
		this.maxSourceBytes = options.maxSourceBytes;
		this.mediaOptions = {
			...(options.ffmpegPath ? { ffmpegPath: options.ffmpegPath } : {}),
			...(options.ffprobePath ? { ffprobePath: options.ffprobePath } : {}),
			...(options.mediaProcessTimeoutMs
				? { mediaProcessTimeoutMs: options.mediaProcessTimeoutMs }
				: {}),
			...(options.fixtureSourceWidth ? { fixtureSourceWidth: options.fixtureSourceWidth } : {}),
			...(options.fixtureSourceHeight ? { fixtureSourceHeight: options.fixtureSourceHeight } : {}),
			...(options.whisperPath ? { whisperPath: options.whisperPath } : {}),
			...(options.whisperModelPaths ? { whisperModelPaths: { ...options.whisperModelPaths } } : {}),
			...(options.whisperModelPath ? { whisperModelPath: options.whisperModelPath } : {}),
			...(options.fontFiles ? { fontFiles: { ...options.fontFiles } } : {}),
			...(options.captionsFontFile ? { captionsFontFile: options.captionsFontFile } : {}),
			...(options.captionsFontFamily ? { captionsFontFamily: options.captionsFontFamily } : {})
		};
		mkdirSync(this.artifactRoot, { recursive: true, mode: 0o700 });
		this.database.pragma('foreign_keys = ON');
		this.database.pragma(`busy_timeout = ${options.busyTimeoutMs ?? 5_000}`);
		this.database.pragma('journal_mode = WAL');
		this.database.pragma('synchronous = NORMAL');
		this.database.pragma('temp_store = MEMORY');
		this.database.pragma('cache_size = -16000');
		this.database.pragma('mmap_size = 67108864');
		this.migrate();
		this.ensurePerformanceIndexes();
		this.recoverInterruptedPaidSubmissions();
		this.recoverInterruptedOutbox();
		this.recoverInterruptedFixtureMedia();
	}

	private ensurePerformanceIndexes(): void {
		this.database.exec(`
			CREATE INDEX IF NOT EXISTS idx_outbox_aggregate_created ON outbox(aggregate_id, created_at);
			CREATE INDEX IF NOT EXISTS idx_projects_tenant_ref ON projects(tenant_ref);
			CREATE INDEX IF NOT EXISTS idx_generation_jobs_project_id ON generation_jobs(project_id);
			CREATE INDEX IF NOT EXISTS idx_custody_artifacts_job_id ON custody_artifacts(job_id);
			CREATE INDEX IF NOT EXISTS idx_approvals_job_id ON approvals(job_id);
			CREATE INDEX IF NOT EXISTS idx_receipts_job_id ON receipts(job_id);
			CREATE INDEX IF NOT EXISTS idx_fixture_approvals_job_id ON fixture_approvals(job_id);
			CREATE INDEX IF NOT EXISTS idx_fixture_receipts_job_type ON fixture_receipts(job_id, receipt_type);
			CREATE INDEX IF NOT EXISTS idx_fixture_handoffs_job_id ON fixture_handoffs(job_id);
		`);
	}

	close(): void {
		this.database.close();
	}

	exportProjectBundle(projectId: string): LocalProjectBundleV1 {
		return exportLocalProjectBundle({
			database: this.database,
			artifactRoot: this.artifactRoot,
			projectId,
			exportedAt: this.now()
		});
	}

	importProjectBundle(
		bundle: LocalProjectBundleV1,
		tenantRef: string
	): { projectId: string; artifactCount: number } {
		return importLocalProjectBundle({
			database: this.database,
			artifactRoot: this.artifactRoot,
			bundle,
			tenantRef
		});
	}

	private now(): string {
		return this.clock().toISOString();
	}

	private migrate(): void {
		this.database.exec(`
CREATE TABLE IF NOT EXISTS schema_migrations (
  version INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  applied_at TEXT NOT NULL
) STRICT;
`);
		const applied = new Set(
			this.database
				.prepare<[], { version: number }>('SELECT version FROM schema_migrations')
				.all()
				.map((row) => row.version)
		);
		for (const migration of SQLITE_MIGRATIONS) {
			if (applied.has(migration.version)) continue;
			if (migration.requiresForeignKeysOff) this.database.pragma('foreign_keys = OFF');
			try {
				this.database
					.transaction(() => {
						this.database.exec(migration.sql);
						this.database
							.prepare('INSERT INTO schema_migrations(version, name, applied_at) VALUES (?, ?, ?)')
							.run(migration.version, migration.name, this.now());
					})
					.immediate();
			} finally {
				if (migration.requiresForeignKeysOff) this.database.pragma('foreign_keys = ON');
			}
			if (migration.requiresForeignKeysOff) {
				const violations = this.database.pragma('foreign_key_check') as unknown[];
				if (violations.length > 0) throw new Error('local_sqlite_migration_foreign_key_violation');
			}
		}
	}

	private recoverInterruptedFixtureMedia(): void {
		const interrupted = this.database
			.prepare<[], { id: string; state: GenerationState; state_revision: number }>(
				"SELECT id, state, state_revision FROM fixture_generation_jobs WHERE state IN ('running', 'succeeded_pending_ingest', 'ingesting')"
			)
			.all();
		for (const row of interrupted) {
			this.database
				.transaction(() => {
					const currentJob = this.getFixtureGenerationJob(row.id);
					const importedSource = Boolean(
						currentJob?.intake && sourceCustodyEvidence(currentJob.intake)
					);
					const rawArtifact = this.getFixtureMediaArtifact(row.id, 'raw');
					const evidence = this.database
						.prepare<[string], { qc_status: 'passed' | 'failed' }>(
							'SELECT qc_status FROM fixture_media_evidence WHERE job_id = ?'
						)
						.get(row.id);
					const artifactCount =
						this.database
							.prepare<[string], { count: number }>(
								'SELECT COUNT(*) AS count FROM fixture_media_artifacts WHERE job_id = ?'
							)
							.get(row.id)?.count ?? 0;
					const now = this.now();
					let target: GenerationState;
					let reason: string;
					let failureReason: string | null = null;
					if (evidence?.qc_status === 'passed' && artifactCount >= 2) {
						target = 'ready_for_review';
						reason = 'restart_recovered_verified_fixture_media';
					} else if (importedSource && rawArtifact && !evidence && artifactCount === 1) {
						target = 'queued';
						reason = 'restart_requeued_verified_source_custody';
					} else if (evidence || artifactCount > 0) {
						target = row.state === 'running' ? 'failed' : 'quarantined';
						reason = 'restart_quarantined_incomplete_fixture_evidence';
						failureReason = 'Fixture processing was interrupted after custody began';
					} else {
						target = 'queued';
						reason = 'restart_requeued_deterministic_fixture';
						rmSync(join(this.artifactRoot, row.id), { recursive: true, force: true });
					}
					const revision = row.state_revision + 1;
					this.database
						.prepare(
							'UPDATE fixture_generation_jobs SET state = ?, state_revision = ?, failure_reason = ?, recovery_note = ?, progress = ?, eta_seconds = NULL, updated_at = ? WHERE id = ? AND state_revision = ?'
						)
						.run(
							target,
							revision,
							failureReason,
							reason,
							target === 'ready_for_review'
								? 1
								: target === 'queued'
									? 0
									: (this.getFixtureGenerationJob(row.id)?.progress ?? 0),
							now,
							row.id,
							row.state_revision
						);
					this.database
						.prepare(
							'INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, ?, ?, ?, ?)'
						)
						.run(row.id, revision, target, now, reason);
				})
				.immediate();
		}
	}

	createProject(input: { id?: string; tenantRef: string; name: string }): ProjectRecord {
		const id = input.id ?? this.idFactory();
		const now = this.now();
		this.database
			.prepare(
				'INSERT INTO projects(id, tenant_ref, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
			)
			.run(id, input.tenantRef, input.name, now, now);
		return projectFromRow(
			this.database.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE id = ?').get(id)!
		);
	}

	createProjectIdempotently(input: { id: string; tenantRef: string; name: string }): {
		project: ProjectRecord;
		created: boolean;
	} {
		return this.database
			.transaction(() => {
				const now = this.now();
				const inserted = this.database
					.prepare(
						'INSERT INTO projects(id, tenant_ref, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO NOTHING'
					)
					.run(input.id, input.tenantRef, input.name, now, now);
				const row = this.database
					.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE id = ?')
					.get(input.id);
				if (!row) throw new Error('project_idempotent_create_readback_failed');
				return { project: projectFromRow(row), created: inserted.changes === 1 };
			})
			.immediate();
	}

	getProject(projectId: string): ProjectRecord | undefined {
		const row = this.database
			.prepare<[string], ProjectRow>('SELECT * FROM projects WHERE id = ?')
			.get(projectId);
		return row ? projectFromRow(row) : undefined;
	}

	appendImmutableSpec(input: {
		id?: string;
		projectId: string;
		schema: string;
		spec: unknown;
		expectedRevision?: number;
		replayIfUnchanged?: boolean;
	}): ImmutableSpecRecord {
		const id = input.id ?? this.idFactory();
		const json = canonicalJson(input.spec);
		const digest = sha256(json);
		return this.database
			.transaction(() => {
				const latest = this.getLatestSpec(input.projectId);
				const currentRevision = latest?.revision ?? 0;
				if (
					input.expectedRevision !== undefined &&
					(!Number.isSafeInteger(input.expectedRevision) ||
						input.expectedRevision < 0 ||
						input.expectedRevision > currentRevision)
				) {
					throw new ControlPlaneConflictError('expected_project_revision_mismatch');
				}
				if (input.replayIfUnchanged && latest?.sha256 === digest && latest.schema === input.schema)
					return latest;
				if (input.expectedRevision !== undefined && input.expectedRevision !== currentRevision) {
					throw new ControlPlaneConflictError('expected_project_revision_mismatch');
				}
				const revision =
					(this.database
						.prepare<[string], { revision: number | null }>(
							'SELECT MAX(revision) AS revision FROM project_specs WHERE project_id = ?'
						)
						.get(input.projectId)?.revision ?? 0) + 1;
				this.database
					.prepare(
						'INSERT INTO project_specs(id, project_id, revision, schema_name, spec_json, spec_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
					)
					.run(id, input.projectId, revision, input.schema, json, digest, this.now());
				return specFromRow(
					this.database
						.prepare<[string], SpecRow>('SELECT * FROM project_specs WHERE id = ?')
						.get(id)!
				);
			})
			.immediate();
	}

	getLatestSpec(projectId: string): ImmutableSpecRecord | undefined {
		const row = this.database
			.prepare<[string], SpecRow>(
				'SELECT * FROM project_specs WHERE project_id = ? ORDER BY revision DESC LIMIT 1'
			)
			.get(projectId);
		return row ? specFromRow(row) : undefined;
	}

	listLatestSpecs(tenantRef: string, schema: string): ImmutableSpecRecord[] {
		return this.database
			.prepare<[string, string], SpecRow>(
				`SELECT s.* FROM project_specs s JOIN projects p ON p.id = s.project_id
			 WHERE p.tenant_ref = ? AND s.schema_name = ? AND s.revision =
			 (SELECT MAX(revision) FROM project_specs WHERE project_id = s.project_id)
			 ORDER BY s.created_at DESC, s.project_id`
			)
			.all(tenantRef, schema)
			.map(specFromRow);
	}

	createJob(input: {
		id?: string;
		projectId: string;
		specId: string;
		state?: GenerationState;
	}): DurableJobRecord {
		if (input.state && input.state !== 'draft') {
			throw new ControlPlaneConflictError('Jobs must begin in draft state');
		}
		const id = input.id ?? this.idFactory();
		const now = this.now();
		const spec = this.database
			.prepare<[string], { project_id: string }>(
				'SELECT project_id FROM project_specs WHERE id = ?'
			)
			.get(input.specId);
		if (!spec || spec.project_id !== input.projectId) {
			throw new ControlPlaneConflictError('Job spec does not belong to its project');
		}
		this.database
			.transaction(() => {
				this.database
					.prepare(
						'INSERT INTO generation_jobs(id, project_id, spec_id, state, state_revision, created_at, updated_at) VALUES (?, ?, ?, ?, 0, ?, ?)'
					)
					.run(id, input.projectId, input.specId, 'draft', now, now);
				this.database
					.prepare(
						'INSERT INTO job_state_revisions(job_id, revision, state, changed_at) VALUES (?, 0, ?, ?)'
					)
					.run(id, 'draft', now);
			})
			.immediate();
		return this.requireJob(id);
	}

	getJob(jobId: string): DurableJobRecord | undefined {
		const row = this.database
			.prepare<[string], JobRow>('SELECT * FROM generation_jobs WHERE id = ?')
			.get(jobId);
		return row ? jobFromRow(row) : undefined;
	}

	private requireJob(jobId: string): DurableJobRecord {
		const job = this.getJob(jobId);
		if (!job) throw new ControlPlaneNotFoundError('generation job', jobId);
		return job;
	}

	listStateRevisions(jobId: string): DurableStateRevision[] {
		return this.database
			.prepare<[string], StateRow>(
				'SELECT * FROM job_state_revisions WHERE job_id = ? ORDER BY revision ASC'
			)
			.all(jobId)
			.map((row) => ({
				jobId: row.job_id,
				revision: row.revision,
				state: row.state,
				changedAt: row.changed_at,
				...(row.reason ? { reason: row.reason } : {})
			}));
	}

	private transitionInTransaction(input: {
		jobId: string;
		expectedRevision: number;
		to: GenerationState;
		reason?: string;
	}): DurableJobRecord {
		const current = this.requireJob(input.jobId);
		if (current.stateRevision !== input.expectedRevision) {
			throw new ControlPlaneConflictError(
				`Job revision conflict: expected ${input.expectedRevision}, found ${current.stateRevision}`
			);
		}
		const next = transitionGenerationState(
			{
				state: current.state,
				revision: current.stateRevision,
				changedAt: current.updatedAt
			},
			input.to,
			{ at: this.clock(), ...(input.reason ? { reason: input.reason } : {}) }
		);
		const result = this.database
			.prepare(
				'UPDATE generation_jobs SET state = ?, state_revision = ?, updated_at = ? WHERE id = ? AND state_revision = ?'
			)
			.run(next.state, next.revision, next.changedAt, input.jobId, input.expectedRevision);
		if (result.changes !== 1) throw new ControlPlaneConflictError('Concurrent job transition');
		this.database
			.prepare(
				'INSERT INTO job_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, ?, ?, ?, ?)'
			)
			.run(input.jobId, next.revision, next.state, next.changedAt, input.reason ?? null);
		return this.requireJob(input.jobId);
	}

	transitionJob(input: {
		jobId: string;
		expectedRevision: number;
		to: GenerationState;
		reason?: string;
	}): DurableJobRecord {
		return this.database.transaction(() => this.transitionInTransaction(input)).immediate();
	}

	beginPaidSubmission(input: {
		jobId: string;
		expectedRevision: number;
		idempotencyKey: string;
		requestDigest: string;
	}): { kind: 'begun' | 'existing'; job: DurableJobRecord } {
		return this.database
			.transaction(() => {
				const existing = this.database
					.prepare<[string], AttemptRow>(
						'SELECT idempotency_key, job_id, request_digest, status, provider_job_id FROM submission_attempts WHERE idempotency_key = ?'
					)
					.get(input.idempotencyKey);
				if (existing) {
					if (existing.job_id !== input.jobId || existing.request_digest !== input.requestDigest) {
						throw new IdempotencyConflictError(input.idempotencyKey);
					}
					return { kind: 'existing' as const, job: this.requireJob(input.jobId) };
				}
				const jobAttempt = this.database
					.prepare<[string], AttemptRow>(
						'SELECT idempotency_key, job_id, request_digest, status, provider_job_id FROM submission_attempts WHERE job_id = ?'
					)
					.get(input.jobId);
				if (jobAttempt) throw new IdempotencyConflictError(input.idempotencyKey);
				const job = this.requireJob(input.jobId);
				if (job.state !== 'admitted') {
					throw new ControlPlaneConflictError(
						`Paid submission requires admitted state, found ${job.state}`
					);
				}
				const now = this.now();
				this.database
					.prepare(
						"INSERT INTO submission_attempts(idempotency_key, job_id, request_digest, status, begun_at) VALUES (?, ?, ?, 'begun', ?)"
					)
					.run(input.idempotencyKey, input.jobId, input.requestDigest, now);
				this.database
					.prepare(
						"INSERT INTO idempotency_keys(scope, idempotency_key, request_digest, status, created_at, updated_at) VALUES ('paid_submission', ?, ?, 'begun', ?, ?)"
					)
					.run(input.idempotencyKey, input.requestDigest, now, now);
				const transitioned = this.transitionInTransaction({
					jobId: input.jobId,
					expectedRevision: input.expectedRevision,
					to: 'submission_started',
					reason: 'paid_provider_submission_begun'
				});
				this.database
					.prepare(
						'UPDATE generation_jobs SET request_digest = ?, submission_started_at = ? WHERE id = ?'
					)
					.run(input.requestDigest, now, input.jobId);
				return {
					kind: 'begun' as const,
					job: { ...transitioned, requestDigest: input.requestDigest }
				};
			})
			.immediate();
	}

	confirmProviderSubmission(input: {
		jobId: string;
		expectedRevision: number;
		idempotencyKey: string;
		requestDigest: string;
		providerJobId: string;
	}): DurableJobRecord {
		return this.database
			.transaction(() => {
				const attempt = this.database
					.prepare<[string], AttemptRow>(
						'SELECT idempotency_key, job_id, request_digest, status, provider_job_id FROM submission_attempts WHERE idempotency_key = ?'
					)
					.get(input.idempotencyKey);
				if (
					!attempt ||
					attempt.job_id !== input.jobId ||
					attempt.request_digest !== input.requestDigest
				) {
					throw new IdempotencyConflictError(input.idempotencyKey);
				}
				if (attempt.status === 'confirmed') {
					if (attempt.provider_job_id !== input.providerJobId) {
						throw new IdempotencyConflictError(input.idempotencyKey);
					}
					return this.requireJob(input.jobId);
				}
				const job = this.requireJob(input.jobId);
				if (job.state !== 'submission_started' && job.state !== 'submission_unknown') {
					throw new ControlPlaneConflictError(
						`Cannot confirm provider submission from ${job.state}`
					);
				}
				const transitioned = this.transitionInTransaction({
					jobId: input.jobId,
					expectedRevision: input.expectedRevision,
					to: 'submitted',
					reason: 'provider_submission_confirmed'
				});
				const now = this.now();
				this.database
					.prepare(
						'UPDATE submission_attempts SET status = ?, provider_job_id = ?, confirmed_at = ? WHERE idempotency_key = ?'
					)
					.run('confirmed', input.providerJobId, now, input.idempotencyKey);
				this.database
					.prepare(
						'UPDATE idempotency_keys SET status = ?, response_json = ?, updated_at = ? WHERE scope = ? AND idempotency_key = ?'
					)
					.run(
						'confirmed',
						canonicalJson({ providerJobId: input.providerJobId }),
						now,
						'paid_submission',
						input.idempotencyKey
					);
				this.database
					.prepare(
						'UPDATE generation_jobs SET provider_job_id = ?, submission_confirmed_at = ? WHERE id = ?'
					)
					.run(input.providerJobId, now, input.jobId);
				return { ...transitioned, providerJobId: input.providerJobId };
			})
			.immediate();
	}

	recoverInterruptedPaidSubmissions(): string[] {
		const rows = this.database
			.prepare<[], { id: string; state_revision: number }>(
				"SELECT id, state_revision FROM generation_jobs WHERE state = 'submission_started' ORDER BY created_at ASC"
			)
			.all();
		const recovered: string[] = [];
		for (const row of rows) {
			this.database
				.transaction(() => {
					this.transitionInTransaction({
						jobId: row.id,
						expectedRevision: row.state_revision,
						to: 'submission_unknown',
						reason: 'restart_recovery_unconfirmed_paid_submission'
					});
					this.database
						.prepare(
							"UPDATE idempotency_keys SET status = 'submission_unknown', updated_at = ? WHERE scope = 'paid_submission' AND idempotency_key = (SELECT idempotency_key FROM submission_attempts WHERE job_id = ?)"
						)
						.run(this.now(), row.id);
				})
				.immediate();
			recovered.push(row.id);
		}
		return recovered;
	}

	enqueueOutbox(input: {
		id?: string;
		kind: string;
		aggregateType: string;
		aggregateId: string;
		idempotencyKey: string;
		payload: unknown;
		availableAt?: string;
	}): OutboxRecord {
		if (/(submit|create)/i.test(input.kind) && /(provider|generation|paid)/i.test(input.kind)) {
			throw new PaidSubmissionOutboxForbiddenError(input.kind);
		}
		const aggregateType = canonicalOutboxAggregateType(input.aggregateType);
		const payloadJson = canonicalJson(input.payload);
		return this.database
			.transaction(() => {
				const existing = this.database
					.prepare<[string], OutboxRow>('SELECT * FROM outbox WHERE idempotency_key = ?')
					.get(input.idempotencyKey);
				if (existing) {
					if (
						existing.kind !== input.kind ||
						existing.aggregate_type !== aggregateType ||
						existing.aggregate_id !== input.aggregateId ||
						existing.payload_json !== payloadJson
					) {
						throw new IdempotencyConflictError(input.idempotencyKey);
					}
					return outboxFromRow(existing);
				}
				const id = input.id ?? this.idFactory();
				const now = this.now();
				this.database
					.prepare(
						"INSERT INTO outbox(id, kind, aggregate_type, aggregate_id, idempotency_key, payload_json, status, delivery_state, attempts, available_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', 'pending', 0, ?, ?, ?)"
					)
					.run(
						id,
						input.kind,
						aggregateType,
						input.aggregateId,
						input.idempotencyKey,
						payloadJson,
						input.availableAt ?? now,
						now,
						now
					);
				return outboxFromRow(
					this.database.prepare<[string], OutboxRow>('SELECT * FROM outbox WHERE id = ?').get(id)!
				);
			})
			.immediate();
	}

	listPendingOutbox(limit = 100): OutboxRecord[] {
		return this.database
			.prepare<[string, number], OutboxRow>(
				"SELECT * FROM outbox WHERE delivery_state = 'pending' AND available_at <= ? ORDER BY created_at ASC LIMIT ?"
			)
			.all(this.now(), limit)
			.map(outboxFromRow);
	}

	listOutbox(input: { aggregateId?: string; limit?: number } = {}): OutboxRecord[] {
		const limit = Math.min(Math.max(input.limit ?? 100, 1), 250);
		const rows = input.aggregateId
			? this.database
					.prepare<[string, number], OutboxRow>(
						'SELECT * FROM outbox WHERE aggregate_id = ? ORDER BY created_at ASC LIMIT ?'
					)
					.all(input.aggregateId, limit)
			: this.database
					.prepare<[number], OutboxRow>('SELECT * FROM outbox ORDER BY created_at ASC LIMIT ?')
					.all(limit);
		return rows.map(outboxFromRow);
	}

	private requireOutbox(id: string): OutboxRecord {
		const row = this.database
			.prepare<[string], OutboxRow>('SELECT * FROM outbox WHERE id = ?')
			.get(id);
		if (!row) throw new ControlPlaneNotFoundError('outbox entry', id);
		return outboxFromRow(row);
	}

	claimNextOutbox(aggregateId: string): OutboxRecord | undefined {
		return this.database
			.transaction(() => {
				const row = this.database
					.prepare<[string, string], OutboxRow>(
						"SELECT * FROM outbox WHERE aggregate_id = ? AND delivery_state = 'pending' AND available_at <= ? ORDER BY created_at ASC LIMIT 1"
					)
					.get(aggregateId, this.now());
				if (!row) return undefined;
				const now = this.now();
				const updated = this.database
					.prepare(
						"UPDATE outbox SET delivery_state = 'in_flight', attempts = attempts + 1, effect_started_at = ?, updated_at = ? WHERE id = ? AND delivery_state = 'pending'"
					)
					.run(now, now, row.id);
				if (updated.changes !== 1) throw new ControlPlaneConflictError('Concurrent outbox claim');
				return this.requireOutbox(row.id);
			})
			.immediate();
	}

	acknowledgeOutbox(id: string, providerJobId?: string): OutboxRecord {
		return this.database
			.transaction(() => {
				const current = this.requireOutbox(id);
				if (current.status === 'acknowledged') {
					if (providerJobId && current.providerJobId && providerJobId !== current.providerJobId) {
						throw new ControlPlaneConflictError('Outbox provider evidence does not match');
					}
					return current;
				}
				if (current.status !== 'in_flight' && current.status !== 'submission_unknown') {
					throw new ControlPlaneConflictError(
						`Cannot acknowledge outbox entry from ${current.status}`
					);
				}
				const now = this.now();
				this.database
					.prepare(
						"UPDATE outbox SET delivery_state = 'acknowledged', status = 'dispatched', acknowledged_at = ?, provider_job_id = COALESCE(?, provider_job_id), failure_reason = NULL, dispatched_at = ?, updated_at = ? WHERE id = ?"
					)
					.run(now, providerJobId ?? null, now, now, id);
				return this.requireOutbox(id);
			})
			.immediate();
	}

	markOutboxSubmissionUnknown(id: string, reason: string): OutboxRecord {
		return this.database
			.transaction(() => {
				const current = this.requireOutbox(id);
				if (current.status === 'submission_unknown') return current;
				if (current.status !== 'in_flight') {
					throw new ControlPlaneConflictError(
						`Cannot mark outbox submission unknown from ${current.status}`
					);
				}
				this.database
					.prepare(
						"UPDATE outbox SET delivery_state = 'submission_unknown', failure_reason = ?, updated_at = ? WHERE id = ?"
					)
					.run(reason, this.now(), id);
				return this.requireOutbox(id);
			})
			.immediate();
	}

	markOutboxFailed(id: string, reason: string): OutboxRecord {
		return this.database
			.transaction(() => {
				const current = this.requireOutbox(id);
				if (current.status === 'failed') return current;
				if (current.status === 'acknowledged') {
					throw new ControlPlaneConflictError('Acknowledged outbox evidence is immutable');
				}
				this.database
					.prepare(
						"UPDATE outbox SET delivery_state = 'failed', status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?"
					)
					.run(reason, this.now(), id);
				return this.requireOutbox(id);
			})
			.immediate();
	}

	recoverInterruptedOutbox(aggregateId?: string): {
		recoveredEntryIds: string[];
		summary: OutboxRecoverySummary;
	} {
		return this.database
			.transaction(() => {
				const interrupted = aggregateId
					? this.database
							.prepare<[string], OutboxRow>(
								"SELECT * FROM outbox WHERE delivery_state = 'in_flight' AND aggregate_id = ? ORDER BY created_at ASC"
							)
							.all(aggregateId)
					: this.database
							.prepare<[], OutboxRow>(
								"SELECT * FROM outbox WHERE delivery_state = 'in_flight' ORDER BY created_at ASC"
							)
							.all();
				const now = this.now();
				for (const row of interrupted) {
					if (row.kind === 'fixture.generation.request') {
						this.database
							.prepare(
								"UPDATE outbox SET delivery_state = 'submission_unknown', failure_reason = 'restart_recovery_unconfirmed_generation_submission', updated_at = ? WHERE id = ? AND delivery_state = 'in_flight'"
							)
							.run(now, row.id);
					} else {
						this.database
							.prepare(
								"UPDATE outbox SET delivery_state = 'pending', effect_started_at = NULL, updated_at = ? WHERE id = ? AND delivery_state = 'in_flight'"
							)
							.run(now, row.id);
					}
				}
				const summaryRow = aggregateId
					? this.database
							.prepare<
								[string],
								{
									pending: number;
									submission_unknown: number;
									acknowledged: number;
									failed: number;
								}
							>(
								"SELECT COUNT(*) FILTER (WHERE delivery_state = 'pending') AS pending, COUNT(*) FILTER (WHERE delivery_state = 'submission_unknown') AS submission_unknown, COUNT(*) FILTER (WHERE delivery_state = 'acknowledged') AS acknowledged, COUNT(*) FILTER (WHERE delivery_state = 'failed') AS failed FROM outbox WHERE aggregate_id = ?"
							)
							.get(aggregateId)!
					: this.database
							.prepare<
								[],
								{
									pending: number;
									submission_unknown: number;
									acknowledged: number;
									failed: number;
								}
							>(
								"SELECT COUNT(*) FILTER (WHERE delivery_state = 'pending') AS pending, COUNT(*) FILTER (WHERE delivery_state = 'submission_unknown') AS submission_unknown, COUNT(*) FILTER (WHERE delivery_state = 'acknowledged') AS acknowledged, COUNT(*) FILTER (WHERE delivery_state = 'failed') AS failed FROM outbox"
							)
							.get()!;
				return {
					recoveredEntryIds: interrupted.map((row) => row.id),
					summary: {
						pending: summaryRow.pending,
						submissionUnknown: summaryRow.submission_unknown,
						acknowledged: summaryRow.acknowledged,
						failed: summaryRow.failed
					}
				};
			})
			.immediate();
	}

	private getFixtureGenerationRow(id: string): FixtureGenerationRow | undefined {
		return this.database
			.prepare<[string], FixtureGenerationRow>(`${FIXTURE_GENERATION_SELECT} WHERE jobs.id = ?`)
			.get(id);
	}

	async custodyLocalSourceMedia(input: {
		sourcePath: string;
		expectedSha256?: string;
		expectedByteLength?: number;
	}): Promise<CustodiedSourceMedia> {
		return custodyLocalSourceMediaFile({
			sourcePath: input.sourcePath,
			sourceRoots: this.sourceRoots,
			artifactRoot: this.artifactRoot,
			ffmpegPath: this.mediaOptions.ffmpegPath ?? 'ffmpeg',
			ffprobePath: this.mediaOptions.ffprobePath ?? 'ffprobe',
			timeoutMs: this.mediaOptions.mediaProcessTimeoutMs ?? 120_000,
			...(this.maxSourceBytes === undefined ? {} : { maxBytes: this.maxSourceBytes }),
			...(input.expectedSha256 === undefined
				? {}
				: { expectedSha256: input.expectedSha256 }),
			...(input.expectedByteLength === undefined
				? {}
				: { expectedByteLength: input.expectedByteLength })
		});
	}

	async custodyRemoteSourceMedia(input: {
		chunks: AsyncIterable<Uint8Array>;
		sourceFileName: string;
		advertisedByteLength?: number;
		expectedSha256?: string;
	}): Promise<CustodiedSourceMedia> {
		return custodyRemoteSourceMediaStream({
			...input,
			artifactRoot: this.artifactRoot,
			ffmpegPath: this.mediaOptions.ffmpegPath ?? 'ffmpeg',
			ffprobePath: this.mediaOptions.ffprobePath ?? 'ffprobe',
			timeoutMs: this.mediaOptions.mediaProcessTimeoutMs ?? 120_000,
			...(this.maxSourceBytes === undefined ? {} : { maxBytes: this.maxSourceBytes })
		});
	}

	private requireFixtureGenerationRow(id: string): FixtureGenerationRow {
		const row = this.getFixtureGenerationRow(id);
		if (!row) throw new ControlPlaneNotFoundError('fixture generation job', id);
		return row;
	}

	private fixtureJobFromRow(row: FixtureGenerationRow): DurableFixtureGenerationJob {
		const job = fixtureGenerationFromRow(row);
		const rawArtifact = this.getFixtureMediaArtifact(row.id, 'raw');
		const deliveryArtifact = this.getFixtureMediaArtifact(row.id, 'delivery');
		const evidenceRow = this.database
			.prepare<[string], FixtureMediaEvidenceRow>(
				'SELECT * FROM fixture_media_evidence WHERE job_id = ?'
			)
			.get(row.id);
		return {
			...job,
			...(rawArtifact ? { rawArtifact } : {}),
			...(deliveryArtifact ? { deliveryArtifact } : {}),
			...(evidenceRow ? { quality: fixtureMediaEvidenceFromRow(evidenceRow) } : {})
		};
	}

	createFixtureGenerationJob(input: {
		id?: string;
		projectId: string;
		briefRevision: number;
		prompt: string;
		resolution: '1080p';
		aspectRatio: '16:9';
		durationSeconds: number;
		finishing?: StudioFinishingProfile;
		intake?: IntakeProvenance;
		lineage?: IntakeLineage;
		specDigest: string;
		submittedBy: string;
		authorityDecisionId: string;
		submissionUnknown?: boolean;
		sourceMedia?: CustodiedSourceMedia;
	}): DurableFixtureGenerationJob {
		if (!isBumperDurationSeconds(input.durationSeconds)) {
			throw new RangeError('fixture_duration_must_be_8_through_30_seconds');
		}
		const id = input.id ?? `fixture-${this.idFactory()}`;
		const now = this.now();
		const status: GenerationState = input.submissionUnknown ? 'submission_unknown' : 'queued';
		const providerJobId = input.submissionUnknown ? null : `fixture-provider-${id}`;
		const recoveryNote = input.submissionUnknown
			? 'The submission response was not observed. Fixture recovery will inspect; it will never submit again automatically.'
			: null;
		const intake = input.intake ? parseIntakeProvenance(input.intake) : undefined;
		const lineage = input.lineage ? parseIntakeLineage(input.lineage) : undefined;
		if (input.sourceMedia) {
			const evidence = intake ? sourceCustodyEvidence(intake) : undefined;
			if (
				!evidence ||
				evidence.sourceSha256 !== input.sourceMedia.sourceSha256 ||
				evidence.sourceByteLength !== input.sourceMedia.sourceByteLength ||
				evidence.sourceMediaType !== input.sourceMedia.sourceMediaType ||
				evidence.sourceFileName !== input.sourceMedia.sourceFileName ||
				statSync(input.sourceMedia.privateLocator).size !== input.sourceMedia.sourceByteLength ||
				sha256File(input.sourceMedia.privateLocator) !== input.sourceMedia.sourceSha256
			) {
				throw new ControlPlaneConflictError(
					'Source custody evidence does not match immutable bytes'
				);
			}
			const sourceRoot = resolve(this.artifactRoot, 'sources', 'sha256');
			const sourcePath = resolve(input.sourceMedia.privateLocator);
			const relativeSource = relative(sourceRoot, sourcePath);
			if (
				relativeSource === '' ||
				relativeSource === '..' ||
				relativeSource.startsWith(`..${sep}`) ||
				isAbsolute(relativeSource)
			) {
				throw new ControlPlaneConflictError('Source custody locator is outside managed storage');
			}
		}
		const immutableSubmission = canonicalJson({
			mode: 'fixture',
			projectId: input.projectId,
			briefRevision: input.briefRevision,
			prompt: input.prompt,
			output: {
				resolution: input.resolution,
				aspectRatio: input.aspectRatio,
				durationSeconds: input.durationSeconds
			},
			finishing: normalizeFinishingProfile(input.finishing ?? createDefaultFinishingProfile()),
			...(intake ? { intake } : {}),
			...(lineage ? { lineage } : {}),
			specDigest: input.specDigest,
			submittedBy: input.submittedBy,
			authorityDecisionId: input.authorityDecisionId
		});
		this.database
			.transaction(() => {
				this.database
					.prepare(
						'INSERT INTO fixture_generation_specs(job_id, project_id, brief_revision, prompt, resolution, aspect_ratio, duration_seconds, spec_digest, submission_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						id,
						input.projectId,
						input.briefRevision,
						input.prompt,
						input.resolution,
						input.aspectRatio,
						input.durationSeconds,
						input.specDigest,
						immutableSubmission,
						now
					);
				this.database
					.prepare(
						"INSERT INTO fixture_generation_jobs(id, project_id, state, state_revision, submitted_by, authority_decision_id, provider_job_id, credential_state, poll_count, recovery_note, created_at, updated_at) VALUES (?, ?, ?, 0, ?, ?, ?, 'not_configured', 0, ?, ?, ?)"
					)
					.run(
						id,
						input.projectId,
						status,
						input.submittedBy,
						input.authorityDecisionId,
						providerJobId,
						recoveryNote,
						now,
						now
					);
				this.database
					.prepare(
						'INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, 0, ?, ?, ?)'
					)
					.run(
						id,
						status,
						now,
						input.submissionUnknown
							? 'fixture_submission_response_unknown'
							: 'fixture_submission_observed'
					);
				if (input.sourceMedia) {
					this.database
						.prepare(
							"INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, 'raw', ?, ?, ?, ?, ?, ?)"
						)
						.run(
							`fixture-media-${this.idFactory()}`,
							id,
							input.sourceMedia.privateLocator,
							input.sourceMedia.sourceSha256,
							input.sourceMedia.sourceByteLength,
							input.sourceMedia.sourceMediaType,
							canonicalMediaJson(input.sourceMedia.probe),
							now
						);
				}
			})
			.immediate();
		return this.fixtureJobFromRow(this.requireFixtureGenerationRow(id));
	}

	listFixtureGenerationJobs(projectId?: string): DurableFixtureGenerationJob[] {
		const rows = projectId
			? this.database
					.prepare<[string], FixtureGenerationRow>(
						`${FIXTURE_GENERATION_SELECT} WHERE jobs.project_id = ? ORDER BY jobs.created_at DESC`
					)
					.all(projectId)
			: this.database
					.prepare<[], FixtureGenerationRow>(
						`${FIXTURE_GENERATION_SELECT} ORDER BY jobs.created_at DESC`
					)
					.all();
		return rows.map((row) => this.fixtureJobFromRow(row));
	}

	/**
	 * The operator review queue is a cross-project projection, so an unfiltered
	 * read must still be scoped to the caller's tenant. Jobs carry only
	 * `project_id`; the tenant lives on `projects`, so join it rather than
	 * trusting a client-supplied tenant.
	 */
	listFixtureGenerationJobsForTenant(
		tenantRef: string,
		projectId?: string
	): DurableFixtureGenerationJob[] {
		const rows = projectId
			? this.database
					.prepare<[string, string], FixtureGenerationRow>(
						`${FIXTURE_GENERATION_SELECT} JOIN projects ON projects.id = jobs.project_id WHERE projects.tenant_ref = ? AND jobs.project_id = ? ORDER BY jobs.created_at DESC`
					)
					.all(tenantRef, projectId)
			: this.database
					.prepare<[string], FixtureGenerationRow>(
						`${FIXTURE_GENERATION_SELECT} JOIN projects ON projects.id = jobs.project_id WHERE projects.tenant_ref = ? ORDER BY jobs.created_at DESC`
					)
					.all(tenantRef);
		return rows.map((row) => this.fixtureJobFromRow(row));
	}

	getFixtureGenerationJob(id: string): DurableFixtureGenerationJob | undefined {
		const row = this.getFixtureGenerationRow(id);
		return row ? this.fixtureJobFromRow(row) : undefined;
	}

	observeFixtureGenerationJob(id: string): DurableFixtureGenerationJob | undefined {
		return this.database
			.transaction(() => {
				const current = this.getFixtureGenerationRow(id);
				if (!current) return undefined;
				const now = this.now();
				this.database
					.prepare(
						'UPDATE fixture_generation_jobs SET poll_count = poll_count + 1, updated_at = ? WHERE id = ? AND state_revision = ?'
					)
					.run(now, id, current.state_revision);
				return this.fixtureJobFromRow(this.requireFixtureGenerationRow(id));
			})
			.immediate();
	}

	cancelFixtureGenerationJob(
		id: string
	):
		| { outcome: 'confirmed'; job: DurableFixtureGenerationJob }
		| { outcome: 'not_cancellable'; job: DurableFixtureGenerationJob }
		| { outcome: 'missing' } {
		return this.database
			.transaction(() => {
				const current = this.getFixtureGenerationRow(id);
				if (!current) return { outcome: 'missing' as const };
				if (current.state !== 'queued') {
					return { outcome: 'not_cancellable' as const, job: this.fixtureJobFromRow(current) };
				}
				const now = this.now();
				const requestedRevision = current.state_revision + 1;
				const cancelledRevision = current.state_revision + 2;
				this.database
					.prepare(
						"UPDATE fixture_generation_jobs SET state = 'cancelled', state_revision = ?, updated_at = ? WHERE id = ? AND state_revision = ?"
					)
					.run(cancelledRevision, now, id, current.state_revision);
				const insertRevision = this.database.prepare(
					'INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, ?, ?, ?, ?)'
				);
				insertRevision.run(
					id,
					requestedRevision,
					'cancel_requested',
					now,
					'fixture_cancel_requested'
				);
				insertRevision.run(id, cancelledRevision, 'cancelled', now, 'fixture_cancel_confirmed');
				return {
					outcome: 'confirmed' as const,
					job: this.fixtureJobFromRow(this.requireFixtureGenerationRow(id))
				};
			})
			.immediate();
	}

	reconcileFixtureGenerationJob(
		id: string,
		observation: 'accepted' | 'not_found'
	): DurableFixtureGenerationJob | undefined {
		return this.database
			.transaction(() => {
				const current = this.getFixtureGenerationRow(id);
				if (!current || current.state !== 'submission_unknown') return undefined;
				const now = this.now();
				const revision = current.state_revision + 1;
				const accepted = observation === 'accepted';
				const next: GenerationState = accepted ? 'queued' : 'submission_unknown';
				const recoveryNote = accepted
					? 'The original task was observed and linked. No replacement submission was made.'
					: 'No provider task was found. The fixture remains locked until a producer starts a distinct, explicitly approved submission.';
				this.database
					.prepare(
						'UPDATE fixture_generation_jobs SET state = ?, state_revision = ?, provider_job_id = ?, recovery_note = ?, updated_at = ? WHERE id = ? AND state_revision = ?'
					)
					.run(
						next,
						revision,
						accepted ? `fixture-recovered-${id}` : null,
						recoveryNote,
						now,
						id,
						current.state_revision
					);
				this.database
					.prepare(
						'INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, ?, ?, ?, ?)'
					)
					.run(
						id,
						revision,
						next,
						now,
						accepted ? 'fixture_submission_observed' : 'fixture_submission_not_found'
					);
				return this.fixtureJobFromRow(this.requireFixtureGenerationRow(id));
			})
			.immediate();
	}

	private transitionFixtureGeneration(
		id: string,
		to: GenerationState,
		reason: string,
		failureReason?: string
	): DurableFixtureGenerationJob {
		return this.database
			.transaction(() => {
				const current = this.requireFixtureGenerationRow(id);
				if (current.state === to) return this.fixtureJobFromRow(current);
				const transition = transitionGenerationState(
					{
						state: current.state,
						revision: current.state_revision,
						changedAt: current.updated_at
					},
					to,
					{ at: this.clock(), reason }
				);
				const changed = this.database
					.prepare(
						'UPDATE fixture_generation_jobs SET state = ?, state_revision = ?, failure_reason = ?, updated_at = ? WHERE id = ? AND state_revision = ?'
					)
					.run(
						transition.state,
						transition.revision,
						failureReason ?? null,
						transition.changedAt,
						id,
						current.state_revision
					);
				if (changed.changes !== 1) {
					throw new ControlPlaneConflictError('Fixture job changed during media processing');
				}
				this.database
					.prepare(
						'INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, ?, ?, ?, ?)'
					)
					.run(id, transition.revision, transition.state, transition.changedAt, reason);
				return this.fixtureJobFromRow(this.requireFixtureGenerationRow(id));
			})
			.immediate();
	}

	private persistFixtureArtifact(
		jobId: string,
		artifact: FixturePipelineResult['raw']
	): FixtureMediaArtifact {
		const existing = this.getFixtureMediaArtifact(jobId, artifact.role);
		if (existing) {
			if (existing.sha256 !== artifact.sha256) {
				throw new ControlPlaneConflictError('Immutable fixture artifact digest changed');
			}
			return existing;
		}
		const id = `fixture-media-${this.idFactory()}`;
		this.database
			.prepare(
				'INSERT INTO fixture_media_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, probe_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				id,
				jobId,
				artifact.role,
				artifact.privateLocator,
				artifact.sha256,
				artifact.byteLength,
				artifact.mediaType,
				canonicalMediaJson(artifact.probe),
				this.now()
			);
		return this.getFixtureMediaArtifact(jobId, artifact.role)!;
	}

	private persistFixtureEvidence(
		jobId: string,
		result: FixturePipelineResult,
		rawArtifact: FixtureMediaArtifact,
		deliveryArtifact?: FixtureMediaArtifact
	): FixtureMediaEvidence {
		const existing = this.database
			.prepare<[string], FixtureMediaEvidenceRow>(
				'SELECT * FROM fixture_media_evidence WHERE job_id = ?'
			)
			.get(jobId);
		if (existing) return fixtureMediaEvidenceFromRow(existing);
		const qualityJson = canonicalMediaJson(result.qualityReport);
		const finishingJson = result.finishingManifest
			? canonicalMediaJson(result.finishingManifest)
			: null;
		const provenanceJson = canonicalMediaJson(result.provenance);
		this.database
			.prepare(
				'INSERT INTO fixture_media_evidence(job_id, raw_artifact_id, delivery_artifact_id, qc_status, findings_json, quality_report_json, quality_report_sha256, finishing_manifest_json, finishing_manifest_sha256, provenance_json, provenance_sha256, measured_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				jobId,
				rawArtifact.id,
				deliveryArtifact?.id ?? null,
				result.passed ? 'passed' : 'failed',
				canonicalMediaJson(result.findings),
				qualityJson,
				sha256Text(qualityJson),
				finishingJson,
				finishingJson ? sha256Text(finishingJson) : null,
				provenanceJson,
				sha256Text(provenanceJson),
				this.now()
			);
		return fixtureMediaEvidenceFromRow(
			this.database
				.prepare<[string], FixtureMediaEvidenceRow>(
					'SELECT * FROM fixture_media_evidence WHERE job_id = ?'
				)
				.get(jobId)!
		);
	}

	/**
	 * Atomically claim a queued job for this attempt.
	 *
	 * A read-then-transition pair lets two callers both observe `queued` and
	 * run the same fixed temp files concurrently, which truncates the delivery.
	 * The CAS (state = 'queued' AND state_revision = ?) admits exactly one
	 * caller; the loser re-reads and returns the settled/running job.
	 */
	private claimFixtureGenerationForProcessing(id: string): {
		claimed: boolean;
		job: DurableFixtureGenerationJob;
	} {
		return this.database
			.transaction(() => {
				const current = this.requireFixtureGenerationRow(id);
				if (current.state !== 'queued') {
					return { claimed: false, job: this.fixtureJobFromRow(current) };
				}
				const transition = transitionGenerationState(
					{
						state: current.state,
						revision: current.state_revision,
						changedAt: current.updated_at
					},
					'running',
					{ at: this.clock(), reason: 'fixture_media_generation_started' }
				);
				const changed = this.database
					.prepare(
						"UPDATE fixture_generation_jobs SET state = ?, state_revision = ?, failure_reason = NULL, updated_at = ? WHERE id = ? AND state = 'queued' AND state_revision = ?"
					)
					.run(
						transition.state,
						transition.revision,
						transition.changedAt,
						id,
						current.state_revision
					);
				if (changed.changes !== 1) {
					return {
						claimed: false,
						job: this.fixtureJobFromRow(this.requireFixtureGenerationRow(id))
					};
				}
				this.database
					.prepare(
						'INSERT INTO fixture_generation_state_revisions(job_id, revision, state, changed_at, reason) VALUES (?, ?, ?, ?, ?)'
					)
					.run(
						id,
						transition.revision,
						transition.state,
						transition.changedAt,
						'fixture_media_generation_started'
					);
				return {
					claimed: true,
					job: this.fixtureJobFromRow(this.requireFixtureGenerationRow(id))
				};
			})
			.immediate();
	}

	async processFixtureGenerationJob(id: string): Promise<DurableFixtureGenerationJob> {
		const initial = this.getFixtureGenerationJob(id);
		if (!initial) throw new ControlPlaneNotFoundError('fixture generation job', id);
		if (initial.status !== 'queued') return initial;
		const initialSourceEvidence = initial.intake
			? sourceCustodyEvidence(initial.intake)
			: undefined;
		if (initialSourceEvidence && !initial.rawArtifact) {
			throw new ControlPlaneConflictError('Source job is missing immutable raw custody');
		}
		const claim = this.claimFixtureGenerationForProcessing(id);
		const existing = claim.job;
		if (!claim.claimed) return existing;
		const sourceEvidence = existing.intake ? sourceCustodyEvidence(existing.intake) : undefined;
		try {
			const result = await runFixtureMediaPipeline({
				artifactRoot: this.artifactRoot,
				jobId: id,
				durationSeconds: existing.durationSeconds,
				finishing: existing.finishing,
				logoFiles: Object.fromEntries(
					existing.finishing.overlays
						.filter((overlay) => overlay.kind === 'logo')
						.map((overlay) => {
							const asset = this.getReferenceAsset(existing.projectId, overlay.assetId);
							if (!asset)
								throw new ControlPlaneNotFoundError('finishing logo asset', overlay.assetId);
							return [overlay.assetId, asset.privateLocator];
						})
				),
				onProgress: (sample) => {
					this.database
						.prepare(
							"UPDATE fixture_generation_jobs SET progress = ?, eta_seconds = ?, updated_at = ? WHERE id = ? AND state = 'running'"
						)
						.run(sample.percent, sample.etaSeconds, this.now(), id);
				},
				createdAt: this.now(),
				...(sourceEvidence && existing.rawArtifact
					? { sourceArtifact: existing.rawArtifact, sourceEvidence }
					: {}),
				...(this.mediaOptions.ffmpegPath ? { ffmpegPath: this.mediaOptions.ffmpegPath } : {}),
				...(this.mediaOptions.ffprobePath ? { ffprobePath: this.mediaOptions.ffprobePath } : {}),
				...(this.mediaOptions.mediaProcessTimeoutMs
					? { timeoutMs: this.mediaOptions.mediaProcessTimeoutMs }
					: {}),
				...(this.mediaOptions.fixtureSourceWidth
					? { sourceWidth: this.mediaOptions.fixtureSourceWidth }
					: {}),
				...(this.mediaOptions.fixtureSourceHeight
					? { sourceHeight: this.mediaOptions.fixtureSourceHeight }
					: {}),
				...(this.mediaOptions.whisperPath ? { whisperPath: this.mediaOptions.whisperPath } : {}),
				...(this.mediaOptions.whisperModelPaths
					? { whisperModelPaths: this.mediaOptions.whisperModelPaths }
					: {}),
				...(this.mediaOptions.whisperModelPath
					? { whisperModelPath: this.mediaOptions.whisperModelPath }
					: {}),
				...(this.mediaOptions.fontFiles ? { fontFiles: this.mediaOptions.fontFiles } : {}),
				...(this.mediaOptions.captionsFontFile
					? { captionsFontFile: this.mediaOptions.captionsFontFile }
					: {}),
				...(this.mediaOptions.captionsFontFamily
					? { captionsFontFamily: this.mediaOptions.captionsFontFamily }
					: {})
			});
			const raw = this.persistFixtureArtifact(id, result.raw);
			this.transitionFixtureGeneration(
				id,
				'succeeded_pending_ingest',
				'fixture_raw_custody_verified'
			);
			this.transitionFixtureGeneration(id, 'ingesting', 'fixture_finishing_verified');
			const delivery = result.delivery
				? this.persistFixtureArtifact(id, result.delivery)
				: undefined;
			this.persistFixtureEvidence(id, result, raw, delivery);
			this.database
				.prepare(
					'UPDATE fixture_generation_jobs SET progress = 1, eta_seconds = NULL, updated_at = ? WHERE id = ?'
				)
				.run(this.now(), id);
			return this.transitionFixtureGeneration(
				id,
				result.passed && delivery ? 'ready_for_review' : 'quarantined',
				result.passed && delivery ? 'fixture_measured_qc_passed' : 'fixture_measured_qc_failed',
				result.passed && delivery ? undefined : 'Measured fixture quality control failed'
			);
		} catch (error) {
			if (error instanceof FixturePipelineError && error.result) {
				const raw = this.persistFixtureArtifact(id, error.result.raw);
				const delivery = error.result.delivery
					? this.persistFixtureArtifact(id, error.result.delivery)
					: undefined;
				this.persistFixtureEvidence(id, error.result, raw, delivery);
			}
			const failedState = this.requireFixtureGenerationRow(id).state;
			return this.transitionFixtureGeneration(
				id,
				failedState === 'ingesting'
					? 'ingest_failed'
					: failedState === 'running'
						? 'failed'
						: 'quarantined',
				'fixture_media_pipeline_failed',
				error instanceof Error ? error.message : 'Fixture media pipeline failed'
			);
		}
	}

	getFixtureMediaArtifact(
		jobId: string,
		role: 'raw' | 'delivery'
	): FixtureMediaArtifact | undefined {
		const row = this.database
			.prepare<[string, string], FixtureMediaArtifactRow>(
				'SELECT * FROM fixture_media_artifacts WHERE job_id = ? AND role = ?'
			)
			.get(jobId, role);
		return row ? fixtureMediaArtifactFromRow(row) : undefined;
	}

	getFixtureReviewEvidence(jobId: string): FixtureReviewEvidence | undefined {
		const job = this.getFixtureGenerationJob(jobId);
		const deliveryArtifact = this.getFixtureMediaArtifact(jobId, 'delivery');
		const evidenceRow = this.database
			.prepare<[string], FixtureMediaEvidenceRow>(
				'SELECT * FROM fixture_media_evidence WHERE job_id = ?'
			)
			.get(jobId);
		if (!job || !deliveryArtifact || !evidenceRow) return undefined;
		const approval = this.database
			.prepare<
				[string],
				{
					id: string;
					receipt_id: string;
					decision: 'approve' | 'reject';
					output_sha256: string;
				}
			>(
				`SELECT approvals.id, receipts.id AS receipt_id, approvals.decision, approvals.output_sha256
				 FROM fixture_approvals AS approvals
				 JOIN fixture_receipts AS receipts ON receipts.approval_id = approvals.id
				 WHERE approvals.job_id = ? AND receipts.receipt_type = 'fixture.approval'`
			)
			.get(jobId);
		const handoff = this.database
			.prepare<
				[string],
				{ id: string; content_did: string; media_did: string; receipt_id: string }
			>(
				`SELECT handoffs.id, handoffs.content_did, handoffs.media_did, receipts.id AS receipt_id
				 FROM fixture_handoffs AS handoffs
				 JOIN fixture_receipts AS receipts ON receipts.handoff_id = handoffs.id
				 WHERE handoffs.job_id = ?`
			)
			.get(jobId);
		return {
			job,
			deliveryArtifact,
			quality: fixtureMediaEvidenceFromRow(evidenceRow),
			...(approval
				? {
						approval: {
							id: approval.id,
							receiptId: approval.receipt_id,
							decision: approval.decision,
							outputSha256: approval.output_sha256
						}
					}
				: {}),
			...(handoff
				? {
						handoff: {
							id: handoff.id,
							contentDid: handoff.content_did,
							mediaDid: handoff.media_did,
							receiptId: handoff.receipt_id
						}
					}
				: {})
		};
	}

	appendFixtureReviewEvent(input: {
		id?: string;
		idempotencyKey: string;
		jobId: string;
		decision: FixtureReviewDecision;
		notes: string;
		reasonCode?: string;
		timecodeSec?: number;
		actorId: string;
		authorityDecisionId: string;
	}): FixtureReviewEvent {
		return this.database
			.transaction(() => {
				const safeKey = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,511}$/u;
				const notes = input.notes.trim();
				const reasonCode = input.reasonCode?.trim();
				if (
					!safeKey.test(input.idempotencyKey) ||
					!['needs-work', 'use-source', 'deferred'].includes(input.decision) ||
					notes.length > 4_096 ||
					(input.decision === 'needs-work' && !notes) ||
					(reasonCode !== undefined && (!reasonCode || reasonCode.length > 4_096)) ||
					(input.timecodeSec !== undefined &&
						(!Number.isFinite(input.timecodeSec) || input.timecodeSec < 0)) ||
					!input.actorId.trim() ||
					!input.authorityDecisionId.trim()
				) {
					throw new ControlPlaneConflictError('Fixture review event is invalid');
				}
				const existing = this.database
					.prepare<[string, string], FixtureReviewEventRow>(
						'SELECT * FROM fixture_review_events WHERE job_id = ? AND idempotency_key = ?'
					)
					.get(input.jobId, input.idempotencyKey);
				if (existing) {
					if (
						existing.decision !== input.decision ||
						existing.notes !== notes ||
						(existing.reason_code ?? undefined) !== reasonCode ||
						(existing.timecode_sec ?? undefined) !== input.timecodeSec ||
						existing.actor_id !== input.actorId
					) {
						throw new ControlPlaneConflictError(
							'Fixture review idempotency key identifies different feedback'
						);
					}
					return fixtureReviewEventFromRow(existing);
				}
				const evidence = this.getFixtureReviewEvidence(input.jobId);
				if (
					!evidence ||
					evidence.job.status !== 'ready_for_review' ||
					evidence.quality.status !== 'passed' ||
					evidence.quality.deliveryArtifactId !== evidence.deliveryArtifact.id
				) {
					throw new ControlPlaneConflictError(
						'Fixture feedback requires the exact passing delivery artifact awaiting review'
					);
				}
				const id = input.id ?? `fixture-review-${this.idFactory()}`;
				const createdAt = this.now();
				const eventSha256 = fixtureReviewEventSha256({
					id,
					idempotencyKey: input.idempotencyKey,
					jobId: evidence.job.id,
					projectId: evidence.job.projectId,
					outputSha256: evidence.deliveryArtifact.sha256,
					decision: input.decision,
					notes,
					...(reasonCode ? { reasonCode } : {}),
					...(input.timecodeSec === undefined ? {} : { timecodeSec: input.timecodeSec }),
					actorId: input.actorId,
					authorityDecisionId: input.authorityDecisionId,
					createdAt
				});
				this.database
					.prepare(
						'INSERT INTO fixture_review_events(id, idempotency_key, job_id, project_id, output_sha256, decision, notes, reason_code, timecode_sec, actor_id, authority_decision_id, event_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						id,
						input.idempotencyKey,
						evidence.job.id,
						evidence.job.projectId,
						evidence.deliveryArtifact.sha256,
						input.decision,
						notes,
						reasonCode ?? null,
						input.timecodeSec ?? null,
						input.actorId,
						input.authorityDecisionId,
						eventSha256,
						createdAt
					);
				return fixtureReviewEventFromRow(
					this.database
						.prepare<[string], FixtureReviewEventRow>(
							'SELECT * FROM fixture_review_events WHERE id = ?'
						)
						.get(id)!
				);
			})
			.immediate();
	}

	listFixtureReviewEvents(jobId: string): FixtureReviewEvent[] {
		return this.database
			.prepare<[string], FixtureReviewEventRow>(
				'SELECT * FROM fixture_review_events WHERE job_id = ? ORDER BY created_at ASC, id ASC'
			)
			.all(jobId)
			.map(fixtureReviewEventFromRow);
	}

	serveFixtureMedia(jobId: string, role: 'raw' | 'delivery', rangeHeader?: string): Response {
		const artifact = this.getFixtureMediaArtifact(jobId, role);
		if (!artifact)
			return mediaRefusal('media_not_found', 'The media artifact does not exist.', 404);
		let bytes: Buffer;
		try {
			bytes = readFileSync(artifact.privateLocator);
		} catch {
			return mediaRefusal('media_unavailable', 'The media artifact is unavailable.', 410);
		}
		if (bytes.byteLength !== artifact.byteLength || sha256(bytes) !== artifact.sha256) {
			return mediaRefusal(
				'media_custody_mismatch',
				'The media bytes do not match their custody evidence.',
				409
			);
		}
		const headers = new Headers({
			'accept-ranges': 'bytes',
			'cache-control': 'private, max-age=0, must-revalidate',
			'content-type': artifact.mediaType,
			etag: `"${artifact.sha256}"`,
			'x-content-type-options': 'nosniff'
		});
		if (!rangeHeader) {
			headers.set('content-length', String(bytes.byteLength));
			return new Response(Uint8Array.from(bytes), { status: 200, headers });
		}
		const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
		if (!match || (!match[1] && !match[2])) {
			headers.set('content-range', `bytes */${bytes.byteLength}`);
			return new Response(null, { status: 416, headers });
		}
		const requestedStart = match[1] ? Number(match[1]) : undefined;
		const requestedEnd = match[2] ? Number(match[2]) : undefined;
		const start =
			requestedStart ?? Math.max(0, bytes.byteLength - Math.min(requestedEnd!, bytes.byteLength));
		const end = Math.min(requestedEnd ?? bytes.byteLength - 1, bytes.byteLength - 1);
		if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end) {
			headers.set('content-range', `bytes */${bytes.byteLength}`);
			return new Response(null, { status: 416, headers });
		}
		const selected = bytes.subarray(start, end + 1);
		headers.set('content-length', String(selected.byteLength));
		headers.set('content-range', `bytes ${start}-${end}/${bytes.byteLength}`);
		return new Response(Uint8Array.from(selected), { status: 206, headers });
	}

	recordFixtureApproval(input: {
		jobId: string;
		decision: 'approve' | 'reject';
		actorId: string;
		authorityDecisionId: string;
	}): { approvalId: string; receiptId: string; outputSha256: string } {
		return this.database
			.transaction(() => {
				const evidence = this.getFixtureReviewEvidence(input.jobId);
				if (
					evidence?.approval &&
					evidence.approval.decision === input.decision &&
					evidence.approval.outputSha256 === evidence.deliveryArtifact.sha256
				) {
					return {
						approvalId: evidence.approval.id,
						receiptId: evidence.approval.receiptId,
						outputSha256: evidence.approval.outputSha256
					};
				}
				if (
					!evidence ||
					evidence.job.status !== 'ready_for_review' ||
					evidence.quality.status !== 'passed' ||
					evidence.quality.deliveryArtifactId !== evidence.deliveryArtifact.id
				) {
					throw new ControlPlaneConflictError(
						'Fixture approval requires the exact passing delivery artifact'
					);
				}
				const approvalId = `fixture-approval-${this.idFactory()}`;
				const receiptId = `fixture-receipt-${this.idFactory()}`;
				const now = this.now();
				this.database
					.prepare(
						'INSERT INTO fixture_approvals(id, job_id, artifact_id, decision, actor_id, authority_decision_id, output_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						approvalId,
						input.jobId,
						evidence.deliveryArtifact.id,
						input.decision,
						input.actorId,
						input.authorityDecisionId,
						evidence.deliveryArtifact.sha256,
						now
					);
				const payload = canonicalJson({
					schema: 'media-studio-fixture-approval-receipt/v1',
					approvalId,
					jobId: input.jobId,
					artifactId: evidence.deliveryArtifact.id,
					outputSha256: evidence.deliveryArtifact.sha256,
					qualityReportSha256: evidence.quality.qualityReportSha256,
					provenanceSha256: evidence.quality.provenanceSha256,
					decision: input.decision,
					actorId: input.actorId,
					authorityDecisionId: input.authorityDecisionId,
					createdAt: now
				});
				this.database
					.prepare(
						'INSERT INTO fixture_receipts(id, job_id, approval_id, receipt_type, payload_json, payload_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						receiptId,
						input.jobId,
						approvalId,
						'fixture.approval',
						payload,
						sha256(payload),
						now
					);
				this.transitionFixtureGeneration(
					input.jobId,
					input.decision === 'approve' ? 'approved' : 'rejected',
					input.decision === 'approve' ? 'fixture_approved' : 'fixture_rejected'
				);
				return {
					approvalId,
					receiptId,
					outputSha256: evidence.deliveryArtifact.sha256
				};
			})
			.immediate();
	}

	recordFixtureHandoff(input: { jobId: string; actorId: string; authorityDecisionId: string }): {
		handoffId: string;
		receiptId: string;
		contentDid: string;
		mediaDid: string;
		outputSha256: string;
	} {
		return this.database
			.transaction(() => {
				const evidence = this.getFixtureReviewEvidence(input.jobId);
				if (
					!evidence ||
					evidence.job.status !== 'approved' ||
					evidence.quality.status !== 'passed' ||
					evidence.approval?.decision !== 'approve' ||
					evidence.approval.outputSha256 !== evidence.deliveryArtifact.sha256
				) {
					throw new ControlPlaneConflictError(
						'Fixture handoff requires the exact approved delivery artifact'
					);
				}
				if (evidence.handoff) {
					return {
						handoffId: evidence.handoff.id,
						receiptId: evidence.handoff.receiptId,
						contentDid: evidence.handoff.contentDid,
						mediaDid: evidence.handoff.mediaDid,
						outputSha256: evidence.deliveryArtifact.sha256
					};
				}
				const handoffId = `fixture-handoff-${this.idFactory()}`;
				const receiptId = `fixture-receipt-${this.idFactory()}`;
				const { contentDid, mediaDid } = deriveFixtureHandoffIdentifiers({
					jobId: input.jobId,
					artifactId: evidence.deliveryArtifact.id,
					outputSha256: evidence.deliveryArtifact.sha256
				});
				const now = this.now();
				this.database
					.prepare(
						'INSERT INTO fixture_handoffs(id, job_id, artifact_id, approval_id, content_did, media_did, output_sha256, actor_id, authority_decision_id, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						handoffId,
						input.jobId,
						evidence.deliveryArtifact.id,
						evidence.approval.id,
						contentDid,
						mediaDid,
						evidence.deliveryArtifact.sha256,
						input.actorId,
						input.authorityDecisionId,
						'visible',
						now
					);
				const payload = canonicalJson({
					schema: 'media-studio-fixture-handoff-receipt/v1',
					handoffId,
					jobId: input.jobId,
					approvalId: evidence.approval.id,
					artifactId: evidence.deliveryArtifact.id,
					contentDid,
					mediaDid,
					outputSha256: evidence.deliveryArtifact.sha256,
					actorId: input.actorId,
					authorityDecisionId: input.authorityDecisionId,
					createdAt: now
				});
				this.database
					.prepare(
						'INSERT INTO fixture_receipts(id, job_id, approval_id, handoff_id, receipt_type, payload_json, payload_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						receiptId,
						input.jobId,
						evidence.approval.id,
						handoffId,
						'fixture.ric-handoff',
						payload,
						sha256(payload),
						now
					);
				return {
					handoffId,
					receiptId,
					contentDid,
					mediaDid,
					outputSha256: evidence.deliveryArtifact.sha256
				};
			})
			.immediate();
	}

	normalizeReferenceImage(
		bytes: Uint8Array,
		declaredMediaType: string
	): Promise<ReferenceImageNormalization> {
		return normalizeReferenceImage(bytes, declaredMediaType);
	}

	async saveReferenceImage(input: {
		projectId: string;
		bytes: Uint8Array;
		declaredMediaType: string;
		createdBy: string;
		expectedSha256?: string;
	}): Promise<ReferenceAssetRecord> {
		if (!this.getProject(input.projectId))
			throw new ControlPlaneNotFoundError('project', input.projectId);
		const normalizedImage = await normalizeReferenceImage(input.bytes, input.declaredMediaType);
		const normalized = normalizedImage.bytes;
		const { mediaType: detectedMediaType, width, height } = normalizedImage;
		const digest = sha256(normalized);
		// Authority bound the submitted-to-normalised digest before custody. The
		// store re-runs the same deterministic pipeline; if the bytes it would
		// persist differ from the authorised digest, refuse rather than store an
		// unauthorised asset.
		if (input.expectedSha256 !== undefined && input.expectedSha256 !== digest) {
			throw new ReferenceImageError(
				'reference_image_authority_mismatch',
				'The normalised reference bytes do not match the authorised digest'
			);
		}
		// Reference ids are scoped to a project while the local table's primary key is global.
		// Including the project prevents identical artwork in parallel projects from colliding.
		const assetId = `ref-${sha256(`${input.projectId}\0${digest}`).slice(0, 32)}`;
		const existing = this.getReferenceAsset(input.projectId, assetId);
		if (existing) return existing;
		const referenceCount = this.database
			.prepare<[string], { count: number }>(
				'SELECT COUNT(*) AS count FROM reference_assets WHERE project_id = ?'
			)
			.get(input.projectId)?.count;
		if ((referenceCount ?? 0) >= 30) {
			throw new ControlPlaneConflictError('A project can use at most 30 uploaded images');
		}

		const extension = detectedMediaType === 'image/png' ? 'png' : 'jpg';
		const directory = resolve(this.artifactRoot, 'references', input.projectId);
		mkdirSync(directory, { recursive: true, mode: 0o700 });
		const privateLocator = join(directory, `${assetId}.${extension}`);
		const temporary = `${privateLocator}.${randomUUID()}.tmp`;
		writeFileSync(temporary, normalized, { mode: 0o600, flag: 'wx' });
		renameSync(temporary, privateLocator);
		const createdAt = this.now();
		try {
			this.database
				.prepare(
					'INSERT INTO reference_assets(id, project_id, sha256, byte_length, media_type, width, height, private_locator, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
				)
				.run(
					assetId,
					input.projectId,
					digest,
					normalized.byteLength,
					detectedMediaType,
					width,
					height,
					privateLocator,
					input.createdBy,
					createdAt
				);
		} catch (error) {
			rmSync(privateLocator, { force: true });
			throw error;
		}
		return this.getReferenceAsset(input.projectId, assetId)!;
	}

	getReferenceAsset(projectId: string, assetId: string): ReferenceAssetRecord | undefined {
		const row = this.database
			.prepare<[string, string], ReferenceAssetRow>(
				'SELECT * FROM reference_assets WHERE project_id = ? AND id = ?'
			)
			.get(projectId, assetId);
		return row ? referenceAssetFromRow(row) : undefined;
	}

	listReferenceAssets(projectId: string): ReferenceAssetRecord[] {
		return this.database
			.prepare<[string], ReferenceAssetRow>(
				'SELECT * FROM reference_assets WHERE project_id = ? ORDER BY created_at'
			)
			.all(projectId)
			.map(referenceAssetFromRow);
	}

	serveReferenceAsset(projectId: string, assetId: string): Response {
		const asset = this.getReferenceAsset(projectId, assetId);
		if (!asset)
			return mediaRefusal('reference_not_found', 'The reference image does not exist.', 404);
		let bytes: Buffer;
		try {
			bytes = readFileSync(asset.privateLocator);
		} catch {
			return mediaRefusal('reference_unavailable', 'The reference image is unavailable.', 410);
		}
		if (sha256(bytes) !== asset.sha256) {
			return mediaRefusal(
				'reference_integrity_mismatch',
				'The reference bytes do not match their custody digest.',
				409
			);
		}
		return new Response(new Uint8Array(bytes), {
			headers: {
				'content-type': asset.mediaType,
				'content-length': String(asset.byteLength),
				'cache-control': 'private, max-age=31536000, immutable',
				'content-disposition': 'inline',
				'x-content-type-options': 'nosniff',
				'content-security-policy': "default-src 'none'; sandbox"
			}
		});
	}

	recordCustody(input: {
		id?: string;
		jobId: string;
		role: string;
		privateLocator: string;
		sha256: string;
		byteLength: number;
		mediaType: string;
	}): CustodyRecord {
		const id = input.id ?? this.idFactory();
		this.database
			.prepare(
				'INSERT INTO custody_artifacts(id, job_id, role, private_locator, sha256, byte_length, media_type, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
			)
			.run(
				id,
				input.jobId,
				input.role,
				input.privateLocator,
				input.sha256,
				input.byteLength,
				input.mediaType,
				this.now()
			);
		return custodyFromRow(
			this.database
				.prepare<[string], CustodyRow>('SELECT * FROM custody_artifacts WHERE id = ?')
				.get(id)!
		);
	}

	recordApprovalAndReceipt(input: {
		approvalId?: string;
		receiptId?: string;
		jobId: string;
		artifactId: string;
		decision: 'approve' | 'reject';
		actorId: string;
		authorityDecisionId: string;
		outputSha256: string;
		receiptType: string;
		receiptPayload: unknown;
	}): { approvalId: string; receiptId: string } {
		return this.database
			.transaction(() => {
				const artifact = this.database
					.prepare<[string], { job_id: string; sha256: string }>(
						'SELECT job_id, sha256 FROM custody_artifacts WHERE id = ?'
					)
					.get(input.artifactId);
				if (
					!artifact ||
					artifact.job_id !== input.jobId ||
					artifact.sha256 !== input.outputSha256
				) {
					throw new ControlPlaneConflictError('Approval artifact evidence does not match the job');
				}
				const approvalId = input.approvalId ?? this.idFactory();
				const receiptId = input.receiptId ?? this.idFactory();
				const now = this.now();
				this.database
					.prepare(
						'INSERT INTO approvals(id, job_id, artifact_id, decision, actor_id, authority_decision_id, output_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						approvalId,
						input.jobId,
						input.artifactId,
						input.decision,
						input.actorId,
						input.authorityDecisionId,
						input.outputSha256,
						now
					);
				const receiptJson = canonicalJson(input.receiptPayload);
				this.database
					.prepare(
						'INSERT INTO receipts(id, job_id, approval_id, receipt_type, payload_json, payload_sha256, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)'
					)
					.run(
						receiptId,
						input.jobId,
						approvalId,
						input.receiptType,
						receiptJson,
						sha256(receiptJson),
						now
					);
				return { approvalId, receiptId };
			})
			.immediate();
	}
}

export function createLocalSqliteControlPlaneStore(
	options: LocalSqliteStoreOptions
): LocalSqliteControlPlaneStore {
	return new LocalSqliteControlPlaneStore(options);
}
