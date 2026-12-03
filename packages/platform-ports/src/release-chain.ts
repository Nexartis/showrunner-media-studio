// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Wave 5.1 explicit release-chain state machine keeping local finishing, Registry
// submission, HLS readiness, playlist approval, and broadcast schedule readback
// as distinct, non-collapsible states bound to exact asset SHA-256 & app/MCP revisions.

const SHA256_RE = /^[a-f0-9]{64}$/u;

export type ReleaseChainStage =
	| 'local_finished'
	| 'registry_submitted'
	| 'hls_ready'
	| 'playlist_approved'
	| 'schedule_verified';

export const RELEASE_CHAIN_ORDER: ReadonlyArray<ReleaseChainStage> = [
	'local_finished',
	'registry_submitted',
	'hls_ready',
	'playlist_approved',
	'schedule_verified'
];

export interface ReleaseStageAttestation {
	stage: ReleaseChainStage;
	assetSha256: string;
	desktopRevision: string;
	mcpRevision: string;
	evidence: Record<string, unknown>;
	recordedAt: string;
}

export interface ReleaseChainRecord {
	id: string;
	setId: string;
	assetPath: string;
	assetSha256: string;
	currentStage: ReleaseChainStage;
	desktopRevision: string;
	mcpRevision: string;
	attestations: ReleaseStageAttestation[];
	createdAt: string;
	updatedAt: string;
}

export class ReleaseChainError extends Error {
	constructor(
		readonly code:
			| 'release_sha_invalid'
			| 'release_asset_sha_mismatch'
			| 'release_stage_order_violation'
			| 'release_evidence_missing',
		message: string,
		readonly httpStatus: number
	) {
		super(message);
		this.name = 'ReleaseChainError';
	}
}

export function createReleaseChain(input: {
	id: string;
	setId: string;
	assetPath: string;
	assetSha256: string;
	desktopRevision: string;
	mcpRevision: string;
	localVerificationEvidence: Record<string, unknown>;
	now?: Date;
}): ReleaseChainRecord {
	if (!SHA256_RE.test(input.assetSha256)) {
		throw new ReleaseChainError('release_sha_invalid', 'Asset SHA-256 must be 64 lowercase hex chars.', 422);
	}
	const ts = (input.now ?? new Date()).toISOString();
	return {
		id: input.id,
		setId: input.setId,
		assetPath: input.assetPath,
		assetSha256: input.assetSha256,
		currentStage: 'local_finished',
		desktopRevision: input.desktopRevision,
		mcpRevision: input.mcpRevision,
		attestations: [
			{
				stage: 'local_finished',
				assetSha256: input.assetSha256,
				desktopRevision: input.desktopRevision,
				mcpRevision: input.mcpRevision,
				evidence: input.localVerificationEvidence,
				recordedAt: ts
			}
		],
		createdAt: ts,
		updatedAt: ts
	};
}

/**
 * Advances a release chain by exactly ONE stage, refusing skipped states and
 * refusing any asset SHA-256 mismatch so Registry, HLS, playlist approval, and
 * schedule readback remain verifiable distinct states on the exact master bytes.
 */
export function advanceReleaseChain(
	record: ReleaseChainRecord,
	input: {
		nextStage: ReleaseChainStage;
		assetSha256: string;
		desktopRevision: string;
		mcpRevision: string;
		evidence: Record<string, unknown>;
		now?: Date;
	}
): ReleaseChainRecord {
	if (input.assetSha256 !== record.assetSha256) {
		throw new ReleaseChainError(
			'release_asset_sha_mismatch',
			`Release chain asset SHA mismatch: expected ${record.assetSha256.slice(0, 12)}, got ${input.assetSha256.slice(0, 12)}.`,
			409
		);
	}

	const currentIdx = RELEASE_CHAIN_ORDER.indexOf(record.currentStage);
	const nextIdx = RELEASE_CHAIN_ORDER.indexOf(input.nextStage);
	if (nextIdx !== currentIdx + 1) {
		throw new ReleaseChainError(
			'release_stage_order_violation',
			`Cannot advance release chain from "${record.currentStage}" to "${input.nextStage}"; stages must progress strictly one step at a time.`,
			409
		);
	}

	if (!input.evidence || Object.keys(input.evidence).length === 0) {
		throw new ReleaseChainError(
			'release_evidence_missing',
			`Stage "${input.nextStage}" requires non-empty verification evidence.`,
			422
		);
	}

	const ts = (input.now ?? new Date()).toISOString();
	return {
		...record,
		currentStage: input.nextStage,
		desktopRevision: input.desktopRevision,
		mcpRevision: input.mcpRevision,
		attestations: [
			...record.attestations,
			{
				stage: input.nextStage,
				assetSha256: input.assetSha256,
				desktopRevision: input.desktopRevision,
				mcpRevision: input.mcpRevision,
				evidence: input.evidence,
				recordedAt: ts
			}
		],
		updatedAt: ts
	};
}
