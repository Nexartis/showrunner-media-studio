// SPDX-License-Identifier: MIT
/**
 * Local broadcast QC and approval receipt.
 *
 * A receipt binds a loudness result to an artifact hash and a named signer.
 * The builder never probes the artifact itself: `measurementSource` says
 * whether the values were declared by a tool caller or produced by a real
 * artifact probe, and the receipt reports that provenance verbatim. A
 * `probed` claim is an in-process witness only: the caller must pass evidence
 * binding the probe to this exact artifact digest, and the MCP wire never
 * exposes `measurementSource` or `probeEvidence`, so a remote tool caller can
 * never mint probed provenance. It is not a registry publish, a payment proof,
 * or a trust verdict.
 */

export const FORBIDDEN_CLAIM_WORDS = ['published', 'registered', 'paid', 'trusted'] as const;

export type ForbiddenClaimWord = (typeof FORBIDDEN_CLAIM_WORDS)[number];

export type NamedLoudnessTarget = 'ebu-r128-tv' | 'atsc-a85' | 'streaming-14';
export type LoudnessTarget = NamedLoudnessTarget | 'custom';

/** Literal provenance of the loudness values on a receipt. */
export type MeasurementSource = 'probed' | 'caller-declared';

export interface LoudnessValues {
	integratedLufs: number;
	truePeakDbtp: number;
}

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
	/**
	 * Where the loudness values came from. Defaults to `caller-declared`, which
	 * is the only honest label for values supplied by a tool caller. A real
	 * artifact probe passes `probed` plus `probeEvidence`.
	 */
	measurementSource?: MeasurementSource;
	/**
	 * In-process witness required exactly when `measurementSource` is `probed`.
	 * Its digest must equal this receipt's `artifactSha256` and `measuredAt`
	 * must be an ISO-8601 instant; otherwise the builder refuses
	 * `probe_evidence_missing`. `caller-declared` needs no evidence.
	 */
	probeEvidence?: BroadcastProbeEvidence;
}

/** Evidence binding a probe's loudness values to the artifact it measured. */
export interface BroadcastProbeEvidence {
	artifactSha256: string;
	measuredAt: string;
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
	/**
	 * Loudness values supplied to the receipt builder. Retained field name for
	 * every existing consumer; `measurementSource` is the authoritative
	 * provenance and `probedValues` is present only for a real probe.
	 */
	declared: LoudnessValues;
	/**
	 * Probe-derived values, present exactly when `measurementSource` is
	 * `probed`. A caller-declared receipt never carries this field, so a
	 * declared value can never be read as probed evidence.
	 */
	probedValues?: LoudnessValues;
	/** Literal provenance of the loudness values on this receipt. */
	measurementSource: MeasurementSource;
	/**
	 * In-process witness for `probed` provenance. Present exactly when
	 * `measurementSource` is `probed`; it binds the probe values to this exact
	 * artifact digest and the instant the probe ran.
	 */
	probeEvidence?: BroadcastProbeEvidence;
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

	const measurementSource: MeasurementSource = input.measurementSource ?? 'caller-declared';
	const probeEvidence =
		measurementSource === 'probed'
			? assertProbeEvidence(input.probeEvidence, artifactSha256)
			: undefined;
	const values: LoudnessValues = {
		integratedLufs: input.integratedLufs,
		truePeakDbtp: input.truePeakDbtp
	};

	return {
		status,
		artifactSha256,
		target: input.target,
		declared: values,
		...(measurementSource === 'probed' ? { probedValues: { ...values } } : {}),
		measurementSource,
		...(probeEvidence !== undefined ? { probeEvidence } : {}),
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

/**
 * A `probed` label is a claim about the bytes, so it is only accepted with an
 * in-process witness: the digest the probe read must be THIS artifact and the
 * instant must be parseable. A caller-declared receipt passes no evidence.
 */
function assertProbeEvidence(
	evidence: BroadcastProbeEvidence | undefined,
	artifactSha256: string
): BroadcastProbeEvidence {
	if (evidence === undefined) throw new Error('probe_evidence_missing');
	const digest =
		typeof evidence.artifactSha256 === 'string' ? evidence.artifactSha256.trim().toLowerCase() : '';
	const measuredAt = typeof evidence.measuredAt === 'string' ? evidence.measuredAt.trim() : '';
	if (digest !== artifactSha256) throw new Error('probe_evidence_missing');
	if (!ISO_SIGNED_AT.test(measuredAt) || !Number.isFinite(Date.parse(measuredAt))) {
		throw new Error('probe_evidence_missing');
	}
	return { artifactSha256: digest, measuredAt };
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
