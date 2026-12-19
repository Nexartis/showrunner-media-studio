// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

export const SURFACE_CLASSES = [
	'personal_upload',
	'team_upload',
	'branded_variant',
	'team_asset',
	'showreel'
] as const;

export type SurfaceClass = (typeof SURFACE_CLASSES)[number];
/** Train M retired `replacement-stage`; only `draft` is accepted by RIC Gateway. */
export type FinalizeMode = 'draft';

export interface UploadIdentityContext {
	surfaceClass: SurfaceClass;
	derivedFrom?: string;
}

export interface SplitAllocationInput {
	creatorEmail: string;
	creatorName?: string;
	percentage: number;
	role: 'primary' | 'collaborator' | 'featured';
}

export interface UploadMetadata {
	title: string;
	description?: string;
	filename: string;
	mimeType: string;
	fileSize: number;
	fileHash?: string;
	identityContext?: UploadIdentityContext;
	finalizeMode?: FinalizeMode;
	durationSeconds?: number;
	width?: number;
	height?: number;
	thumbnailBase64?: string;
	genre?: string;
	keywords?: string[];
	splitSheet?: {
		allocations: SplitAllocationInput[];
	};
}

export interface PublishMetadata {
	title?: string;
	description?: string;
	keywords?: string[];
	genre?: string;
	socialMedia?: Record<string, string>;
	splitSheet?: {
		allocations: SplitAllocationInput[];
	};
	surfaceClass?: SurfaceClass;
	derivedFrom?: string;
}

export interface PublishResponse {
	contentDid: string;
	mediaDid: string;
	splitSheetDid: string | null;
	status: 'active' | 'draft' | 'inactive';
	pendingInvites?: number;
	invitationsSent?: number;
	invitationFailures?: Array<{ email: string; error: string }>;
	invitationWarning?: string;
	pendingCollaboratorEmails?: string[];
	publishTruth?: {
		l1: 'registered';
		l2: 'synced' | 'pending';
		l3: 'pending';
	};
	degraded?: boolean;
	degradedReasons?: Array<'local_projection' | 'invite_delivery'>;
	retryAdvice?: 'none' | 'retry_invites_only';
}

export interface PipelineProgressEvent {
	phase: 'hashing' | 'checking' | 'initializing' | 'uploading' | 'finalizing' | 'publishing' | 'complete' | 'error';
	percent: number;
	bytesUploaded: number;
	bytesTotal: number;
	speedBps: number;
	etaSeconds: number;
	isDuplicate?: boolean;
	error?: {
		type: string;
		isRetryable: boolean;
		message: string;
		detail: string;
	};
}

export interface PipelineResult {
	contentDid: string;
	storageKey: string;
	fileHash: string;
	isDuplicate: boolean;
	reusedExistingBytes?: boolean;
}

export interface UploadPipelineConfig {
	gatewayUrl: string;
	accessToken: string;
	fetchFn?: typeof fetch;
	persistence?: 'indexeddb' | 'localstorage' | 'none';
	maxConcurrency?: number;
	maxRetries?: number;
	baseRetryDelayMs?: number;
	continuousNetworkRecovery?: boolean;
	uploadCorrelationId?: string;
	dupCheckTimeoutMs?: number;
	dupCheckRetries?: number;
	requestTimeoutMs?: number;
	partTimeoutMs?: number;
	finalizePollTimeoutMs?: number;
	finalizePollIntervalMs?: number;
	onPipelineProgress?: (event: PipelineProgressEvent) => void;
}
