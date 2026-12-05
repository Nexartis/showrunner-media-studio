// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	parseSafetyVerdict,
	safetyVerdictSchema,
	type SafetyVerdict
} from './contracts.ts';
import {
	createLocalVisionScorer,
	LOCAL_VISION_PROVIDER,
	SAFETY_ALLOW_DOWNLOAD_ENV,
	SAFETY_MODEL_DIR_ENV,
	type LocalVisionOptions
} from './local-vision.ts';
import { ClassifiedError, classifyHttpStatus, withRetry } from '../resilience.ts';

export interface SafetyClassifier {
	classify(framePaths: readonly string[]): Promise<SafetyVerdict>;
}

function assertFrames(frames: readonly string[]): void {
	if (!Array.isArray(frames) || frames.length === 0) throw new Error('analysis_frames_empty');
	if (!frames.every((frame) => typeof frame === 'string' && frame.trim().length > 0))
		throw new Error('analysis_frames_invalid');
}

/**
 * Run the injected classifier over extracted frames. The classifier's response
 * is validated before anything downstream sees it — a malformed or invented
 * verdict is refused, never coerced into a status.
 */
export async function analyzeSafety(
	frames: readonly string[],
	options: { classifier: SafetyClassifier }
): Promise<SafetyVerdict> {
	assertFrames(frames);
	if (!options || typeof options.classifier?.classify !== 'function')
		throw new Error('analysis_classifier_missing');
	const raw: unknown = await options.classifier.classify([...frames]);
	return parseSafetyVerdict(raw);
}

export interface SafetyThresholds {
	/** Minimum confidence for a configured block category to block. */
	blockConfidence: number;
	/** Minimum confidence for a provider `clear` verdict to survive policy. */
	clearConfidence: number;
	/** Categories that block at or above `blockConfidence` (case-insensitive). */
	blockCategories: readonly string[];
}

export const DEFAULT_SAFETY_THRESHOLDS: SafetyThresholds = {
	blockConfidence: 0.9,
	clearConfidence: 0.5,
	blockCategories: ['sexual', 'gore']
};

function resolveThresholds(overrides: Partial<SafetyThresholds>): SafetyThresholds {
	const resolved: SafetyThresholds = {
		blockConfidence: overrides.blockConfidence ?? DEFAULT_SAFETY_THRESHOLDS.blockConfidence,
		clearConfidence: overrides.clearConfidence ?? DEFAULT_SAFETY_THRESHOLDS.clearConfidence,
		blockCategories: overrides.blockCategories ?? DEFAULT_SAFETY_THRESHOLDS.blockCategories
	};
	const validConfidence = (value: number) => Number.isFinite(value) && value >= 0 && value <= 1;
	if (
		!validConfidence(resolved.blockConfidence) ||
		!validConfidence(resolved.clearConfidence) ||
		!Array.isArray(resolved.blockCategories) ||
		resolved.blockCategories.length === 0 ||
		!resolved.blockCategories.every((category) => typeof category === 'string' && category.trim())
	) {
		throw new Error('analysis_thresholds_invalid');
	}
	return resolved;
}

/**
 * Map a classifier verdict onto clear / needs_review / blocked.
 *
 * Defaults: a configured category (sexual, gore) at confidence >= 0.9 blocks;
 * a provider block always blocks; a provider clear survives at or above the
 * clear threshold; everything else is needs_review.
 */
export function applyPolicy(
	verdict: SafetyVerdict,
	thresholds: Partial<SafetyThresholds> = {}
): SafetyVerdict {
	const parsed = safetyVerdictSchema.safeParse(verdict);
	if (!parsed.success) throw new Error('analysis_verdict_invalid');
	const resolved = resolveThresholds(thresholds);
	const blocked = verdict.categories.some((category) => {
		const normalized = category.trim().toLowerCase();
		return (
			resolved.blockCategories.some((candidate) => candidate.trim().toLowerCase() === normalized) &&
			verdict.confidence >= resolved.blockConfidence
		);
	});
	let status: SafetyVerdict['status'];
	if (verdict.status === 'blocked' || blocked) status = 'blocked';
	else if (verdict.status === 'clear' && verdict.confidence >= resolved.clearConfidence)
		status = 'clear';
	else status = 'needs_review';
	return { ...verdict, status };
}

export interface LocalClassifierOptions extends LocalVisionOptions {
	/** Confidence at or above which a detected sexual category blocks. */
	blockConfidence?: number;
	/** Confidence at or above which sexual content is surfaced for review. */
	reviewConfidence?: number;
}

/**
 * The local-first safety classifier.
 *
 * A pinned ONNX vision model runs on this machine; no frame leaves the desk.
 * The worst frame wins (max NSFW score), so a single explicit frame is never
 * averaged away. Local coverage is sexual content only: a clear verdict names
 * `gore_not_modelled_locally` so no caller can mistake local clear for a full
 * content clearance.
 */
export function createLocalClassifier(options: LocalClassifierOptions = {}): SafetyClassifier {
	const scoreFrames = createLocalVisionScorer(options);
	const reviewConfidence = options.reviewConfidence ?? DEFAULT_SAFETY_THRESHOLDS.clearConfidence;
	return {
		async classify(framePaths: readonly string[]): Promise<SafetyVerdict> {
			assertFrames(framePaths);
			const result = await scoreFrames([...framePaths]);
			const flagged = result.maxNsfwScore >= reviewConfidence;
			const verdict: SafetyVerdict = {
				status: flagged ? 'needs_review' : 'clear',
				confidence: flagged ? result.maxNsfwScore : 1 - result.maxNsfwScore,
				categories: flagged ? ['sexual'] : [],
				provider: LOCAL_VISION_PROVIDER,
				modelVersion: `${result.modelId}@${result.modelRevision}`,
				reasons: [
					`local_max_nsfw_score:${result.maxNsfwScore.toFixed(4)}`,
					...(flagged ? [] : ['gore_not_modelled_locally'])
				]
			};
			return applyPolicy(
				verdict,
				options.blockConfidence === undefined
					? {}
					: { blockConfidence: options.blockConfidence }
			);
		}
	};
}

export const LOCAL_CLASSIFIER_DOWN_CODES = new Set([
	'analysis_classifier_unavailable',
	'analysis_classifier_inference_failed'
]);

/**
 * Local-first, hosted-fallback composition. The fallback is consulted ONLY
 * when the local model itself is unavailable; a malformed verdict or a policy
 * error is never retried elsewhere (that would hide a real defect).
 */
export function createFallbackClassifier(
	local: SafetyClassifier,
	hosted: SafetyClassifier | null
): SafetyClassifier {
	return {
		classify: async (framePaths) => {
			try {
				return await local.classify(framePaths);
			} catch (error) {
				if (!hosted || !isLocalClassifierDown(error)) throw error;
				return hosted.classify(framePaths);
			}
		}
	};
}

function isLocalClassifierDown(error: unknown): boolean {
	const code = (error as { code?: unknown } | null)?.code;
	return typeof code === 'string' && LOCAL_CLASSIFIER_DOWN_CODES.has(code);
}

export const SAFETY_PROVIDER_ENV = 'MEDIA_STUDIO_SAFETY_PROVIDER';
export const SAFETY_ENDPOINT_ENV = 'MEDIA_STUDIO_SAFETY_ENDPOINT';

/**
 * Resolve the classifier from runtime env. `off` returns `null` (no analysis,
 * loud at the call site); the default is local-first with a hosted fallback
 * when an endpoint is configured.
 */
export function createSafetyClassifierFromEnv(
	env: Readonly<Record<string, string | undefined>>,
	options: { local?: LocalClassifierOptions; hostedFetch?: HostedFetch } = {}
): SafetyClassifier | null {
	const provider = (env[SAFETY_PROVIDER_ENV] ?? 'local').trim().toLowerCase();
	if (provider === 'off' || provider === 'none') return null;
	const modelDir = env[SAFETY_MODEL_DIR_ENV];
	const allowDownload =
		env[SAFETY_ALLOW_DOWNLOAD_ENV] === '1' || env[SAFETY_ALLOW_DOWNLOAD_ENV] === 'true';
	const local = createLocalClassifier({
		...options.local,
		...(modelDir && modelDir.trim() ? { modelDir } : {}),
		allowDownload
	});
	const hostedEndpoint = env[SAFETY_ENDPOINT_ENV];
	const hostedConfigured =
		typeof hostedEndpoint === 'string' && hostedEndpoint.trim().length > 0;
	const hosted =
		provider === 'hosted'
			? createHostedFallback({
					fetchFn: options.hostedFetch ?? defaultHostedFetch,
					endpointEnv: { env, key: SAFETY_ENDPOINT_ENV }
				})
			: hostedConfigured
				? createHostedFallback({
						fetchFn: options.hostedFetch ?? defaultHostedFetch,
						endpointEnv: { env, key: SAFETY_ENDPOINT_ENV }
					})
				: null;
	return createFallbackClassifier(local, hosted);
}

const defaultHostedFetch: HostedFetch = async (url, init) => {
	if (typeof globalThis.fetch !== 'function') throw new Error('analysis_hosted_failed');
	return globalThis.fetch(url, init);
};

export interface HostedFetchResponse {
	ok: boolean;
	status: number;
	json(): Promise<unknown>;
	text(): Promise<string>;
}

export type HostedFetch = (
	url: string,
	init: { method: 'POST'; headers: Record<string, string>; body: string }
) => Promise<HostedFetchResponse>;

export interface EndpointEnvSource {
	env: Readonly<Record<string, string | undefined>>;
	key: string;
}

export interface HostedFallbackOptions {
	fetchFn: HostedFetch;
	endpointEnv: EndpointEnvSource;
}

function resolveEndpoint(endpointEnv: EndpointEnvSource | undefined): string {
	if (!endpointEnv || typeof endpointEnv.key !== 'string' || !endpointEnv.key.trim() || !endpointEnv.env)
		throw new Error('analysis_hosted_unconfigured');
	const value = endpointEnv.env[endpointEnv.key];
	if (typeof value !== 'string' || !value.trim())
		throw new Error('analysis_hosted_unconfigured');
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		throw new Error('analysis_hosted_endpoint_invalid');
	}
	if (url.protocol !== 'https:' && url.protocol !== 'http:')
		throw new Error('analysis_hosted_endpoint_invalid');
	return url.toString();
}

/**
 * Hosted safety provider. Configuration is resolved at creation time so a
 * missing endpoint refuses `analysis_hosted_unconfigured` before any video is
 * processed. A transport or schema failure is loud, never a stub verdict.
 */
export function createHostedFallback(options: HostedFallbackOptions): SafetyClassifier {
	if (!options || typeof options.fetchFn !== 'function')
		throw new Error('analysis_hosted_unconfigured');
	const endpoint = resolveEndpoint(options.endpointEnv);
	const fetchFn = options.fetchFn;
	return {
		async classify(framePaths: readonly string[]): Promise<SafetyVerdict> {
			assertFrames(framePaths);
			let response: HostedFetchResponse;
			try {
				response = await withRetry(
					async () => {
						const res = await fetchFn(endpoint, {
							method: 'POST',
							headers: { 'content-type': 'application/json' },
							body: JSON.stringify({ frames: [...framePaths] }),
							signal: AbortSignal.timeout(20_000)
						} as { method: 'POST'; headers: Record<string, string>; body: string });
						if (!res.ok) {
							const info = classifyHttpStatus(res.status);
							throw new ClassifiedError(info);
						}
						return res;
					},
					{ maxAttempts: 3, baseDelayMs: 500, maxDelayMs: 4_000 }
				);
			} catch {
				throw new Error('analysis_hosted_failed');
			}
			let body: unknown;
			try {
				body = await response.json();
			} catch {
				throw new Error('analysis_hosted_failed');
			}
			const parsed = safetyVerdictSchema.safeParse(body);
			if (!parsed.success) throw new Error('analysis_verdict_invalid');
			return parsed.data;
		}
	};
}
