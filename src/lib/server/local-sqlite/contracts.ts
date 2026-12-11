// SPDX-License-Identifier: MIT
import type { GenerationState } from '../generation/state.ts';
import type { FinishingManifest, MediaProbe, QualityFinding } from '../../media/contracts.ts';
import type { FinishingProfile as StudioFinishingProfile } from '../../finishing/contracts.ts';
import type {
	FixtureReviewDecision,
	FixtureReviewEvent,
	IntakeLineage,
	IntakeProvenance,
	SourceCustodyEvidence,
	SourceMediaType
} from '../../intake/contracts.ts';
import type { LocalProjectBundleV1 } from './project-bundle.ts';

export interface ProjectRecord {
	id: string;
	tenantRef: string;
	name: string;
	createdAt: string;
	updatedAt: string;
}

export interface ImmutableSpecRecord {
	id: string;
	projectId: string;
	revision: number;
	schema: string;
	spec: unknown;
	sha256: string;
	createdAt: string;
}

export interface DurableJobRecord {
	id: string;
	projectId: string;
	specId: string;
	state: GenerationState;
	stateRevision: number;
	providerJobId?: string;
	requestDigest?: string;
	createdAt: string;
	updatedAt: string;
}

export interface DurableStateRevision {
	jobId: string;
	revision: number;
	state: GenerationState;
	changedAt: string;
	reason?: string;
}

export interface CustodyRecord {
	id: string;
	jobId: string;
	role: string;
	privateLocator: string;
	sha256: string;
	byteLength: number;
	mediaType: string;
	createdAt: string;
}

export interface ReferenceAssetRecord {
	id: string;
	projectId: string;
	sha256: string;
	byteLength: number;
	mediaType: 'image/png' | 'image/jpeg';
	width: number;
	height: number;
	privateLocator: string;
	createdBy: string;
	createdAt: string;
}

export interface ReferenceImageNormalization {
	bytes: Uint8Array;
	mediaType: 'image/png' | 'image/jpeg';
	width: number;
	height: number;
}

export type OutboxState =
	'pending' | 'in_flight' | 'submission_unknown' | 'acknowledged' | 'failed';

export interface OutboxRecord {
	id: string;
	kind: string;
	aggregateType: string;
	aggregateId: string;
	idempotencyKey: string;
	payload: unknown;
	status: OutboxState;
	attempts: number;
	availableAt: string;
	createdAt: string;
	updatedAt: string;
	effectStartedAt?: string;
	acknowledgedAt?: string;
	providerJobId?: string;
	failureReason?: string;
}

export interface OutboxRecoverySummary {
	pending: number;
	submissionUnknown: number;
	acknowledged: number;
	failed: number;
}

export interface DurableFixtureGenerationJob {
	id: string;
	projectId: string;
	briefRevision: number;
	status: GenerationState;
	prompt: string;
	resolution: '1080p';
	aspectRatio: '16:9';
	durationSeconds: number;
	finishing: StudioFinishingProfile;
	progress: number;
	etaSeconds?: number;
	specDigest: string;
	submittedBy: string;
	authorityDecisionId: string;
	providerJobId?: string;
	credentialState: 'not_configured';
	estimatedCostUsd: 0;
	actualCostUsd: 0;
	pollCount: number;
	createdAt: string;
	updatedAt: string;
	intake?: IntakeProvenance;
	lineage?: IntakeLineage;
	recoveryNote?: string;
	failureReason?: string;
	rawArtifact?: FixtureMediaArtifact;
	deliveryArtifact?: FixtureMediaArtifact;
	quality?: FixtureMediaEvidence;
}

export interface FixtureMediaArtifact {
	id: string;
	jobId: string;
	role: 'raw' | 'delivery';
	privateLocator: string;
	sha256: string;
	byteLength: number;
	mediaType: SourceMediaType;
	probe: MediaProbe;
	mediaUrl: string;
	createdAt: string;
}

export interface CustodiedSourceMedia extends SourceCustodyEvidence {
	privateLocator: string;
	probe: MediaProbe;
}

export interface FixtureMediaEvidence {
	jobId: string;
	status: 'passed' | 'failed';
	rawArtifactId?: string;
	deliveryArtifactId?: string;
	findings: readonly QualityFinding[];
	qualityReportSha256: string;
	finishingManifest?: FinishingManifest;
	finishingManifestSha256?: string;
	provenance: Record<string, unknown>;
	provenanceSha256: string;
	measuredAt: string;
}

export interface FixtureReviewEvidence {
	job: DurableFixtureGenerationJob;
	deliveryArtifact: FixtureMediaArtifact;
	quality: FixtureMediaEvidence;
	approval?: {
		id: string;
		receiptId: string;
		decision: 'approve' | 'reject';
		outputSha256: string;
	};
	handoff?: { id: string; contentDid: string; mediaDid: string; receiptId: string };
}

export interface ControlPlaneStore {
	/** Root every artifact and source-custody file is written beneath. */
	readonly artifactRoot: string;
	/** Operator-configured intake roots (absolute) custody may read from. */
	readonly sourceRoots: readonly string[];
	close(): void;
	createProject(input: { id?: string; tenantRef: string; name: string }): ProjectRecord;
	createProjectIdempotently(input: { id: string; tenantRef: string; name: string }): {
		project: ProjectRecord;
		created: boolean;
	};
	getProject(projectId: string): ProjectRecord | undefined;
	listLatestSpecs(tenantRef: string, schema: string): ImmutableSpecRecord[];
	appendImmutableSpec(input: {
		id?: string;
		projectId: string;
		schema: string;
		spec: unknown;
		expectedRevision?: number;
		replayIfUnchanged?: boolean;
	}): ImmutableSpecRecord;
	getLatestSpec(projectId: string): ImmutableSpecRecord | undefined;
	createJob(input: {
		id?: string;
		projectId: string;
		specId: string;
		state?: GenerationState;
	}): DurableJobRecord;
	getJob(jobId: string): DurableJobRecord | undefined;
	listStateRevisions(jobId: string): DurableStateRevision[];
	transitionJob(input: {
		jobId: string;
		expectedRevision: number;
		to: GenerationState;
		reason?: string;
	}): DurableJobRecord;
	beginPaidSubmission(input: {
		jobId: string;
		expectedRevision: number;
		idempotencyKey: string;
		requestDigest: string;
	}): { kind: 'begun' | 'existing'; job: DurableJobRecord };
	confirmProviderSubmission(input: {
		jobId: string;
		expectedRevision: number;
		idempotencyKey: string;
		requestDigest: string;
		providerJobId: string;
	}): DurableJobRecord;
	recoverInterruptedPaidSubmissions(): string[];
	enqueueOutbox(input: {
		id?: string;
		kind: string;
		aggregateType: string;
		aggregateId: string;
		idempotencyKey: string;
		payload: unknown;
		availableAt?: string;
	}): OutboxRecord;
	listPendingOutbox(limit?: number): OutboxRecord[];
	listOutbox(input?: { aggregateId?: string; limit?: number }): OutboxRecord[];
	claimNextOutbox(aggregateId: string): OutboxRecord | undefined;
	acknowledgeOutbox(id: string, providerJobId?: string): OutboxRecord;
	markOutboxSubmissionUnknown(id: string, reason: string): OutboxRecord;
	markOutboxFailed(id: string, reason: string): OutboxRecord;
	recoverInterruptedOutbox(aggregateId?: string): {
		recoveredEntryIds: string[];
		summary: OutboxRecoverySummary;
	};
	custodyLocalSourceMedia(input: {
		sourcePath: string;
		expectedSha256?: string;
		expectedByteLength?: number;
	}): Promise<CustodiedSourceMedia>;
	custodyRemoteSourceMedia(input: {
		chunks: AsyncIterable<Uint8Array>;
		sourceFileName: string;
		advertisedByteLength?: number;
		expectedSha256?: string;
	}): Promise<CustodiedSourceMedia>;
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
	}): DurableFixtureGenerationJob;
	listFixtureGenerationJobs(projectId?: string): DurableFixtureGenerationJob[];
	listFixtureGenerationJobsForTenant(
		tenantRef: string,
		projectId?: string
	): DurableFixtureGenerationJob[];
	getFixtureGenerationJob(id: string): DurableFixtureGenerationJob | undefined;
	observeFixtureGenerationJob(id: string): DurableFixtureGenerationJob | undefined;
	cancelFixtureGenerationJob(
		id: string
	):
		| { outcome: 'confirmed'; job: DurableFixtureGenerationJob }
		| { outcome: 'not_cancellable'; job: DurableFixtureGenerationJob }
		| { outcome: 'missing' };
	reconcileFixtureGenerationJob(
		id: string,
		observation: 'accepted' | 'not_found'
	): DurableFixtureGenerationJob | undefined;
	processFixtureGenerationJob(id: string): Promise<DurableFixtureGenerationJob>;
	getFixtureMediaArtifact(
		jobId: string,
		role: 'raw' | 'delivery'
	): FixtureMediaArtifact | undefined;
	getFixtureReviewEvidence(jobId: string): FixtureReviewEvidence | undefined;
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
	}): FixtureReviewEvent;
	listFixtureReviewEvents(jobId: string): FixtureReviewEvent[];
	serveFixtureMedia(jobId: string, role: 'raw' | 'delivery', rangeHeader?: string): Response;
	recordFixtureApproval(input: {
		jobId: string;
		decision: 'approve' | 'reject';
		actorId: string;
		authorityDecisionId: string;
	}): { approvalId: string; receiptId: string; outputSha256: string };
	recordFixtureHandoff(input: { jobId: string; actorId: string; authorityDecisionId: string }): {
		handoffId: string;
		receiptId: string;
		contentDid: string;
		mediaDid: string;
		outputSha256: string;
	};
	recordCustody(input: {
		id?: string;
		jobId: string;
		role: string;
		privateLocator: string;
		sha256: string;
		byteLength: number;
		mediaType: string;
	}): CustodyRecord;
	normalizeReferenceImage(
		bytes: Uint8Array,
		declaredMediaType: string
	): Promise<ReferenceImageNormalization>;
	saveReferenceImage(input: {
		projectId: string;
		bytes: Uint8Array;
		declaredMediaType: string;
		createdBy: string;
		expectedSha256?: string;
	}): Promise<ReferenceAssetRecord>;
	getReferenceAsset(projectId: string, assetId: string): ReferenceAssetRecord | undefined;
	listReferenceAssets(projectId: string): ReferenceAssetRecord[];
	serveReferenceAsset(projectId: string, assetId: string): Response;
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
	}): { approvalId: string; receiptId: string };
	exportProjectBundle?(projectId: string): LocalProjectBundleV1;
	importProjectBundle?(
		bundle: LocalProjectBundleV1,
		tenantRef: string
	): { projectId: string; artifactCount: number };
}

export type ControlPlaneStoreFactory = () => ControlPlaneStore;
