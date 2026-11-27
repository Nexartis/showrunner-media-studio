// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import type { SafetyVerdict } from '../../src/lib/server/analysis/contracts.ts';
import {
	applyPolicy,
	analyzeSafety,
	createHostedFallback,
	createLocalClassifier,
	LOCAL_STUB_PROVIDER,
	type HostedFetch,
	type HostedFetchResponse,
	type SafetyClassifier
} from '../../src/lib/server/analysis/safety.ts';

const frames = ['/frames/001.jpg', '/frames/002.jpg'];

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
	it('is an honest deterministic stub that never claims a model', async () => {
		const classifier = createLocalClassifier();
		const first = await classifier.classify(frames);
		const second = await classifier.classify(frames);
		expect(first).toEqual(second);
		expect(first).toEqual({
			status: 'needs_review',
			confidence: 0,
			categories: [],
			provider: LOCAL_STUB_PROVIDER,
			reasons: ['analysis_local_classifier_stub']
		});
		expect(first.modelVersion).toBeUndefined();
		expect(first.status).not.toBe('clear');
	});

	it('refuses an empty frame set instead of inventing a verdict', async () => {
		await expect(createLocalClassifier().classify([])).rejects.toThrow('analysis_frames_empty');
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
