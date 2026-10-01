/**
 * Local broadcast QC and approval receipt.
 *
 * A receipt binds a measured loudness result to an artifact hash and a named
 * signer. It is not a registry publish, a payment proof, or a trust verdict.
 */

export const FORBIDDEN_CLAIM_WORDS = ['published', 'registered', 'paid', 'trusted'] as const;

export type ForbiddenClaimWord = (typeof FORBIDDEN_CLAIM_WORDS)[number];

export type NamedLoudnessTarget = 'ebu-r128-tv' | 'atsc-a85' | 'streaming-14';
export type LoudnessTarget = NamedLoudnessTarget | 'custom';

export type BroadcastReceiptStatus = 'pass' | 'fail';

export interface LoudnessLimits {
	integratedLufs: number;
	toleranceLu: number;
	truePeakDbtp: number;
}

export const LOUDNESS_LIMITS: Record<NamedLoudnessTarget, LoudnessLimits> = {
	'ebu-r128-tv': { integratedLufs: -23, toleranceLu: 1, truePeakDbtp: -1 },
	'atsc-a85': { integratedLufs: -24, toleranceLu: 2, truePeakDbtp: -2 },
	'streaming-14': { integratedLufs: -14, toleranceLu: 1, truePeakDbtp: -1 }
};

export class ClaimLanguageError extends Error {
	readonly code = 'claim_language_refused';
	readonly word: ForbiddenClaimWord;

	constructor(word: ForbiddenClaimWord) {
		super(`claim_language_refused:${word}`);
		this.name = 'ClaimLanguageError';
		this.word = word;
	}
}

function containsClaimWord(text: string, word: string): boolean {
	return new RegExp(`(?:^|[^a-z])${word}(?:[^a-z]|$)`).test(text);
}

export function forbiddenClaimWord(text: string): ForbiddenClaimWord | null {
	const lower = text.toLowerCase();
	return FORBIDDEN_CLAIM_WORDS.find((word) => containsClaimWord(lower, word)) ?? null;
}

export function assertHonestClaimLanguage(text: string): void {
	const word = forbiddenClaimWord(text);
	if (word) throw new ClaimLanguageError(word);
}

export interface BroadcastReceiptInput {
	artifactSha256: string;
	integratedLufs: number;
	truePeakDbtp: number;
	target: LoudnessTarget;
	signer: string;
	policy: string;
	scope: string;
	/** ISO-8601 UTC instant of a declared signature. Omit for unsigned local QC. */
	signedAt?: string;
	/** Judged limits. Omit to use the named target table. */
	limits?: LoudnessLimits;
}

export interface BroadcastApproval {
	signer: string;
	policy: string;
	scope: string;
	signedAt: string;
	artifactSha256: string;
}

export interface BroadcastReceipt {
	status: BroadcastReceiptStatus;
	artifactSha256: string;
	target: LoudnessTarget;
	measured: { integratedLufs: number; truePeakDbtp: number };
	limits: LoudnessLimits;
	approval: BroadcastApproval | null;
	allowedClaims: readonly ['declared-signer-name'] | readonly [];
	refusedClaims: readonly ForbiddenClaimWord[];
}

const SHA256_HEX = /^[0-9a-f]{64}$/;

export function buildBroadcastReceipt(input: BroadcastReceiptInput): BroadcastReceipt {
	const artifactSha256 = input.artifactSha256.trim().toLowerCase();
	if (!SHA256_HEX.test(artifactSha256)) {
		throw new Error('artifact_sha256_invalid');
	}
	if (!input.signer.trim() || !input.policy.trim() || !input.scope.trim()) {
		throw new Error('approval_fields_missing');
	}
	const signedAt = input.signedAt === undefined ? null : assertIsoSignedAt(input.signedAt);
	assertHonestClaimLanguage(
		[input.signer, input.policy, input.scope, input.target, signedAt ?? ''].join(' ')
	);
	if (!Number.isFinite(input.integratedLufs) || !Number.isFinite(input.truePeakDbtp)) {
		throw new Error('loudness_measurement_invalid');
	}

	const limits = input.limits ? { ...input.limits } : freezeLimits(input.target);
	const loudnessOk = Math.abs(input.integratedLufs - limits.integratedLufs) <= limits.toleranceLu;
	const peakOk = input.truePeakDbtp <= limits.truePeakDbtp;
	const status: BroadcastReceiptStatus = loudnessOk && peakOk ? 'pass' : 'fail';
	const approval =
		status === 'pass' && signedAt !== null
			? {
					signer: input.signer.trim(),
					policy: input.policy.trim(),
					scope: input.scope.trim(),
					signedAt,
					artifactSha256
				}
			: null;

	return {
		status,
		artifactSha256,
		target: input.target,
		measured: {
			integratedLufs: input.integratedLufs,
			truePeakDbtp: input.truePeakDbtp
		},
		limits,
		approval,
		allowedClaims: approval ? ['declared-signer-name'] : [],
		refusedClaims: FORBIDDEN_CLAIM_WORDS
	};
}

const ISO_SIGNED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function assertIsoSignedAt(value: string): string {
	const signedAt = value.trim();
	if (!ISO_SIGNED_AT.test(signedAt) || !Number.isFinite(Date.parse(signedAt))) {
		throw new Error('signed_at_invalid');
	}
	return signedAt;
}

function freezeLimits(target: LoudnessTarget): LoudnessLimits {
	if (target === 'custom') {
		throw new Error('custom_limits_required');
	}
	const source = LOUDNESS_LIMITS[target];
	return {
		integratedLufs: source.integratedLufs,
		toleranceLu: source.toleranceLu,
		truePeakDbtp: source.truePeakDbtp
	};
}
