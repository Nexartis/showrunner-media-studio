import type { FinishingProfile } from '../finishing/contracts.ts';

export type IntakeSourceSystem = 'showrunner' | 'upload' | 'watched-folder';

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
}

export interface IntakeLineage {
	version: number;
	reprocessOfJobId?: string;
	feedbackId?: string;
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
