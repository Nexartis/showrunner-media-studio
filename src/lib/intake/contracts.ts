// SPDX-License-Identifier: MIT
import type { FinishingProfile } from '../finishing/contracts.ts';

export type IntakeSourceSystem = 'showrunner' | 'upload' | 'watched-folder';

export type SourceMediaType = 'video/mp4' | 'video/quicktime';

export interface SourceCustodyEvidence {
	sourceSha256: string;
	sourceByteLength: number;
	sourceMediaType: SourceMediaType;
	sourceFileName: string;
}

export interface IntakeProvenance {
	sourceSystem: IntakeSourceSystem;
	externalId: string;
	idempotencyKey: string;
	sourceUpdatedAt: string;
	batchId?: string;
	siteDid?: string;
	contentDid?: string;
	mediaDid?: string;
	title?: string;
	creator?: string;
	platform?: string;
	handles?: string;
	sourceSha256?: string;
	sourceByteLength?: number;
	sourceMediaType?: SourceMediaType;
	sourceFileName?: string;
}

export interface IntakeLineage {
	version: number;
	reprocessOfJobId?: string;
	feedbackId?: string;
}

export type FixtureReviewDecision = 'needs-work' | 'use-source' | 'deferred';

export interface FixtureReviewEvent {
	schema: 'aimvs-media-review-event/v1';
	id: string;
	idempotencyKey: string;
	jobId: string;
	projectId: string;
	outputSha256: string;
	decision: FixtureReviewDecision;
	notes: string;
	reasonCode?: string;
	timecodeSec?: number;
	actorId: string;
	authorityDecisionId: string;
	createdAt: string;
	sha256: string;
}

export interface FixtureReviewRequest {
	idempotencyKey: string;
	decision: FixtureReviewDecision;
	notes: string;
	reasonCode?: string;
	timecodeSec?: number;
}

export interface FixtureSubmission {
	mode: 'fixture';
	projectId: string;
	briefRevision: number;
	prompt: string;
	output: {
		resolution: '1080p';
		aspectRatio: '16:9';
		durationSeconds: number;
	};
	finishing: FinishingProfile;
	referencesRightsComplete: true;
	spendApproval: {
		approved: true;
		amountUsd: 0;
		currency: 'USD';
	};
	simulate?: 'submission_unknown';
}

export interface IntakeBatchItem {
	submission: FixtureSubmission;
	provenance: IntakeProvenance;
	lineage?: IntakeLineage;
}

export interface IntakeBatchReceipt {
	schema: 'aimvs-media-intake-batch/v1';
	id: string;
	createdAt: string;
	requestedCount: number;
	createdCount: number;
	duplicateCount: number;
	jobIds: string[];
	duplicateJobIds: string[];
}

export interface WatchedFileSample {
	name: string;
	size: number;
	mtimeMs: number;
}

export interface WatchedFolderDiff {
	added: WatchedFileSample[];
	stable: WatchedFileSample[];
	unsettled: WatchedFileSample[];
	removed: string[];
}
