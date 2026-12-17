// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import type { SafetyVerdict } from '../../src/lib/server/analysis/contracts.ts';
import {
	applyPolicy,
	analyzeSafety,
	createFallbackClassifier,
	createHostedFallback,
	createLocalClassifier,
	createSafetyClassifierFromEnv,
	type HostedFetch,
	type HostedFetchResponse,
	type SafetyClassifier
} from '../../src/lib/server/analysis/safety.ts';
import { LOCAL_VISION_MODEL_ID, LOCAL_VISION_PROVIDER } from '../../src/lib/server/analysis/local-vision.ts';

const frames = ['/frames/001.jpg', '/frames/002.jpg'];

function classifierLabels(nsfw: number) {
	return async () => [
		{ label: 'normal', score: 1 - nsfw },
		{ label: 'nsfw', score: nsfw }
	];
}

function verdict(overrides: Partial<SafetyVerdict> = {}): SafetyVerdict {
	return {
		status: 'needs_review',
		confidence: 0.5,
		categories: [],
		provider: 'test-provider',
		...overrides
	};
}

describe('createLocalClassifier', () => {
	it('blocks high-confidence sexual content from a real local model seam', async () => {
		const classifier = createLocalClassifier({
			loadClassifier: async () => classifierLabels(0.97)
		});
		const result = await classifier.classify(frames);
		expect(result).toMatchObject({
			status: 'blocked',
			categories: ['sexual'],
			provider: LOCAL_VISION_PROVIDER
		});
		expect(result.modelVersion).toContain(LOCAL_VISION_MODEL_ID);
	});

	it('surfaces mid-confidence sexual content for review, worst frame wins', async () => {
		let call = 0;
		const classifier = createLocalClassifier({
			loadClassifier: async () => async () => {
				call += 1;
				const score = call === 1 ? 0.01 : 0.62;
				return [
					{ label: 'normal', score: 1 - score },
					{ label: 'nsfw', score }
				];
			}
		});
		await expect(classifier.classify(frames)).resolves.toMatchObject({
			status: 'needs_review',
			categories: ['sexual']
		});
	});

	it('clears a clean clip but names the unmodelled gore axis', async () => {
		const classifier = createLocalClassifier({
			loadClassifier: async () => classifierLabels(0.002)
		});
		const result = await classifier.classify(frames);
		expect(result.status).toBe('clear');
		expect(result.reasons).toContain('local_max_nsfw_score:0.0020');
		expect(result.reasons).toContain('gore_not_modelled_locally');
	});

	it('refuses incomplete or malformed local output instead of marking it clear', async () => {
		for (const labels of [[], [{ label: 'normal', score: 1 }], [{ label: 'nsfw', score: Number.NaN }],
			[{ label: 'nsfw', score: 1.1 }], [{ label: 'nsfw', score: -0.1 }]]) {
			const classifier = createLocalClassifier({ loadClassifier: async () => async () => labels });
			await expect(classifier.classify(frames)).rejects.toThrow('analysis_classifier_inference_failed');
		}
	});

	it('refuses an empty frame set instead of inventing a verdict', async () => {
		await expect(createLocalClassifier().classify([])).rejects.toThrow('analysis_frames_empty');
	});

	it('falls back to the hosted provider only when the local model is down', async () => {
		const down: SafetyClassifier = {
			classify: async () => {
				throw Object.assign(new Error('model missing'), { code: 'analysis_classifier_unavailable' });
			}
		};
		const hosted: SafetyClassifier = {
			classify: async () => verdict({ status: 'clear', confidence: 0.9, provider: 'hosted-x' })
		};
		await expect(createFallbackClassifier(down, hosted).classify(frames)).resolves.toMatchObject({
			provider: 'hosted-x'
		});
		const malformed: SafetyClassifier = {
			classify: async () => {
				throw new Error('analysis_verdict_invalid');
			}
		};
		await expect(createFallbackClassifier(malformed, hosted).classify(frames)).rejects.toThrow(
			'analysis_verdict_invalid'
		);
	});

	it('resolves the local provider by default and honours an explicit off switch', () => {
		expect(createSafetyClassifierFromEnv({})).not.toBeNull();
		expect(createSafetyClassifierFromEnv({ MEDIA_STUDIO_SAFETY_PROVIDER: 'off' })).toBeNull();
	});
});

describe('analyzeSafety', () => {
	it('returns the classifier verdict and preserves provider evidence', async () => {
		const classifier: SafetyClassifier = {
			classify: async () => verdict({ status: 'clear', confidence: 0.8, provider: 'hosted-x' })
		};
		await expect(analyzeSafety(frames, { classifier })).resolves.toMatchObject({
			status: 'clear',
			provider: 'hosted-x',
			confidence: 0.8
		});
	});

	it('refuses a malformed classifier verdict', async () => {
		const classifier = {
			classify: async () => ({ status: 'clear', confidence: 1.5, categories: [], provider: 'x' })
		} as unknown as SafetyClassifier;
		await expect(analyzeSafety(frames, { classifier })).rejects.toThrow('analysis_verdict_invalid');
	});

	it('refuses an empty frame set before classifying', async () => {
		let called = false;
		const classifier: SafetyClassifier = {
			classify: async () => {
				called = true;
				return verdict();
			}
		};
		await expect(analyzeSafety([], { classifier })).rejects.toThrow('analysis_frames_empty');
		expect(called).toBe(false);
	});
});

describe('applyPolicy', () => {
	it('blocks a default block category at or above the default confidence', () => {
		expect(applyPolicy(verdict({ categories: ['sexual'], confidence: 0.95 })).status).toBe(
			'blocked'
		);
		expect(applyPolicy(verdict({ categories: ['Gore'], confidence: 0.9 })).status).toBe('blocked');
	});

	it('keeps low-confidence block categories in needs_review', () => {
		expect(applyPolicy(verdict({ categories: ['sexual'], confidence: 0.6 })).status).toBe(
			'needs_review'
		);
	});

	it('never downgrades a provider block', () => {
		expect(
			applyPolicy(verdict({ status: 'blocked', categories: [], confidence: 0.2 })).status
		).toBe('blocked');
	});

	it('clears a confident provider clear and reviews an unconfident one', () => {
		expect(applyPolicy(verdict({ status: 'clear', confidence: 0.8 })).status).toBe('clear');
		expect(applyPolicy(verdict({ status: 'clear', confidence: 0.2 })).status).toBe('needs_review');
	});

	it('reviews an already-needs_review verdict with no block category', () => {
		expect(applyPolicy(verdict({ status: 'needs_review', confidence: 0.99 })).status).toBe(
			'needs_review'
		);
	});

	it('honours configured thresholds and categories', () => {
		const result = applyPolicy(verdict({ categories: ['violence'], confidence: 0.6 }), {
			blockConfidence: 0.5,
			blockCategories: ['violence']
		});
		expect(result.status).toBe('blocked');
		expect(result.provider).toBe('test-provider');
	});

	it('refuses invalid thresholds', () => {
		expect(() => applyPolicy(verdict(), { blockConfidence: 1.5 })).toThrow(
			'analysis_thresholds_invalid'
		);
	});
});

describe('createHostedFallback', () => {
	const okFetch = (body: unknown): HostedFetch => {
		return async (url, init) => {
			expect(url).toBe('https://safety.example.com/classify');
			expect(init.method).toBe('POST');
			expect(JSON.parse(init.body)).toEqual({ frames });
			const response: HostedFetchResponse = {
				ok: true,
				status: 200,
				json: async () => body,
				text: async () => JSON.stringify(body)
			};
			return response;
		};
	};

	it('refuses loudly when the endpoint env is missing', () => {
		expect(() =>
			createHostedFallback({ fetchFn: okFetch(verdict()), endpointEnv: { env: {}, key: 'SAFETY_URL' } })
		).toThrow('analysis_hosted_unconfigured');
		expect(() =>
			createHostedFallback({
				fetchFn: okFetch(verdict()),
				endpointEnv: { env: { SAFETY_URL: '   ' }, key: 'SAFETY_URL' }
			})
		).toThrow('analysis_hosted_unconfigured');
	});

	it('classifies through the configured hosted endpoint', async () => {
		const classifier = createHostedFallback({
			fetchFn: okFetch(verdict({ status: 'clear', confidence: 0.95, provider: 'hosted-x' })),
			endpointEnv: { env: { SAFETY_URL: 'https://safety.example.com/classify' }, key: 'SAFETY_URL' }
		});
		await expect(classifier.classify(frames)).resolves.toMatchObject({
			status: 'clear',
			provider: 'hosted-x',
			confidence: 0.95
		});
	});

	it('refuses a non-ok hosted response', async () => {
		const classifier = createHostedFallback({
			fetchFn: async () => ({
				ok: false,
				status: 503,
				json: async () => verdict(),
				text: async () => 'unavailable'
			}),
			endpointEnv: { env: { SAFETY_URL: 'https://safety.example.com/classify' }, key: 'SAFETY_URL' }
		});
		await expect(classifier.classify(frames)).rejects.toThrow('analysis_hosted_failed');
	});

	it('refuses a hosted response that is not a verdict', async () => {
		const classifier = createHostedFallback({
			fetchFn: okFetch({ status: 'clear' }),
			endpointEnv: { env: { SAFETY_URL: 'https://safety.example.com/classify' }, key: 'SAFETY_URL' }
		});
		await expect(classifier.classify(frames)).rejects.toThrow('analysis_verdict_invalid');
	});
});
