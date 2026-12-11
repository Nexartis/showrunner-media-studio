// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';

import type {
	GenerationOutputSpec,
	ImageGenerationReference,
	ReferenceGenerationSpec,
	TextGenerationSpec,
	VideoGenerationReference
} from '../../src/lib/server/generation/types';
import {
	SEEDANCE_MODEL,
	SEEDANCE_OUTPUT_DIMENSIONS,
	SeedanceContractError,
	mapGenerationSpecToSeedanceRequest,
	parseSeedanceJobResponse
} from '../../src/lib/server/providers/seedance/contract';
import {
	isPrivateOrReservedAddress,
	redactSensitiveUrls,
	validateProviderOutputUrl,
	validateResolvedProviderAddresses
} from '../../src/lib/server/providers/seedance/custody';
import { SeedanceProvider } from '../../src/lib/server/providers/seedance/provider';

const output: GenerationOutputSpec = {
	raster: 'full-hd-1080',
	aspectRatio: '16:9',
	duration: 8,
	container: 'mp4',
	generateAudio: true,
	watermark: false,
	returnLastFrame: true
};

const image = (index: number): ImageGenerationReference => ({
	kind: 'image',
	custodyId: `image-${index}`,
	deliveryUrl: `https://studio-assets-dev.musicvideoshow.ai/cap/image-${index}`,
	format: 'png',
	width: 1920,
	height: 1080,
	byteLength: 1_000_000
});

const video = (durationSeconds = 8): VideoGenerationReference => ({
	kind: 'video',
	custodyId: `video-${durationSeconds}`,
	deliveryUrl: `https://studio-assets-dev.musicvideoshow.ai/cap/video-${durationSeconds}`,
	container: 'mp4',
	videoCodec: 'h264',
	audioCodec: 'aac',
	width: 1920,
	height: 1080,
	durationSeconds,
	framesPerSecond: 24,
	byteLength: 10_000_000
});

const textSpec = (): TextGenerationSpec => ({
	kind: 'text-to-video',
	prompt: 'An eight-second channel ident with luminous geometric motion.',
	output
});

const context = {
	safetyIdentifier: 'producer-7d1f',
	executionExpiresAfterSeconds: 21_600,
	priority: 2
};

const jobFixture = (
	status: 'queued' | 'running' | 'cancelled' | 'succeeded' | 'failed' | 'expired'
) => ({
	id: 'cgt-2026-contract',
	model: SEEDANCE_MODEL,
	status,
	created_at: 1_788_000_000,
	updated_at: 1_788_000_030,
	...(status === 'succeeded'
		? {
				content: {
					video_url:
						'https://ark-content-generation-ap-southeast-1.tos-ap-southeast-1.volces.com/output.mp4?signature=secret'
				},
				usage: { completion_tokens: 200_000, total_tokens: 200_000 },
				resolution: '1080p',
				ratio: '16:9',
				duration: 8,
				framespersecond: 24,
				output_format: 'mp4'
			}
		: {}),
	...(status === 'failed'
		? {
				error: {
					code: 'InvalidParameter.TaskTypeMismatch',
					message: 'The task type did not match'
				}
			}
		: {})
});

describe('Seedance 2.5 contract', () => {
	it('maps the bumper profile to the exact 1080p model contract', () => {
		const request = mapGenerationSpecToSeedanceRequest(textSpec(), context);

		expect(request).toMatchObject({
			model: 'dreamina-seedance-2-5-260628',
			resolution: '1080p',
			ratio: '16:9',
			duration: 8,
			generate_audio: true,
			output_format: 'mp4',
			return_last_frame: true,
			service_tier: 'default',
			execution_expires_after: 21_600,
			priority: 2
		});
		expect(request).not.toHaveProperty('seed');
		expect(request).not.toHaveProperty('frames');
		expect(request).not.toHaveProperty('callback_url');
		expect(SEEDANCE_OUTPUT_DIMENSIONS['1080p']['16:9']).toEqual([1920, 1080]);
	});

	it('maps the maximum 30 second request and rejects an over-limit request', () => {
		const maximum = mapGenerationSpecToSeedanceRequest(
			{ ...textSpec(), output: { ...output, duration: 30 } },
			context
		);

		expect(maximum.duration).toBe(30);
		expect(() =>
			mapGenerationSpecToSeedanceRequest(
				{ ...textSpec(), output: { ...output, duration: 31 } },
				context
			)
		).toThrow(/integer from 4 through 30/u);
	});

	it('maps keyframes to first/last roles and forces adaptive ratio', () => {
		const request = mapGenerationSpecToSeedanceRequest(
			{
				kind: 'keyframe-to-video',
				prompt: 'Resolve the opening mark into the closing mark.',
				openingFrame: image(1),
				closingFrame: image(2),
				output: { ...output, aspectRatio: 'source' }
			},
			context
		);

		expect(request.ratio).toBe('adaptive');
		expect(request.content.map((entry) => 'role' in entry && entry.role)).toEqual([
			false,
			'first_frame',
			'last_frame'
		]);
	});

	it('enforces edit constraints before a paid request', () => {
		const spec: ReferenceGenerationSpec = {
			kind: 'reference-to-video',
			intent: 'edit',
			prompt: 'Edit the video to use the approved channel palette.',
			references: [video(3)],
			output
		};

		expect(() => mapGenerationSpecToSeedanceRequest(spec, context)).toThrowError(
			SeedanceContractError
		);
		expect(() => mapGenerationSpecToSeedanceRequest(spec, context)).toThrow(
			/4 and 30|source aspect ratio|match-source duration/u
		);
	});

	it('accepts explicit reference creation and rejects the thirty-first image', () => {
		const valid: ReferenceGenerationSpec = {
			kind: 'reference-to-video',
			intent: 'create',
			prompt: 'Use the approved visual references.',
			references: Array.from({ length: 30 }, (_, index) => image(index)),
			output
		};

		expect(mapGenerationSpecToSeedanceRequest(valid, context)).toMatchObject({
			omni_reference_task_type: 'reference'
		});
		expect(() =>
			mapGenerationSpecToSeedanceRequest(
				{ ...valid, references: [...valid.references, image(31)] },
				context
			)
		).toThrow(/at most 30 images/u);
	});

	it('parses succeeded and expired responses while ignoring new fields', () => {
		const succeeded = parseSeedanceJobResponse({
			...jobFixture('succeeded'),
			provider_added_field: { future: true }
		});
		const expired = parseSeedanceJobResponse(jobFixture('expired'));

		expect(succeeded.usage?.total_tokens).toBe(200_000);
		expect(expired.status).toBe('expired');
	});
});

describe('single-call submission semantics', () => {
	it('calls POST exactly once and returns submission_unknown on transport loss', async () => {
		const fetchMock = vi.fn().mockRejectedValue(new Error('socket closed after send'));
		const provider = new SeedanceProvider({
			apiKey: 'test-key',
			fetch: fetchMock as unknown as typeof fetch
		});

		const result = await provider.submit(textSpec(), context);

		expect(result).toMatchObject({
			outcome: 'submission_unknown',
			evidence: { reason: 'network_failure' }
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it('treats a server failure as ambiguous and a complete 4xx as rejected', async () => {
		const serverFetch = vi
			.fn()
			.mockResolvedValue(
				new Response(
					JSON.stringify({ error: { code: 'InternalServiceError', message: 'retry' } }),
					{ status: 500, headers: { 'content-type': 'application/json' } }
				)
			);
		const rejectedFetch = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					error: {
						code: 'InvalidParameter.TaskTypeConstraint',
						message: 'bad https://signed.example/output?token=secret'
					}
				}),
				{ status: 400, headers: { 'content-type': 'application/json' } }
			)
		);

		const ambiguous = await new SeedanceProvider({
			apiKey: 'test-key',
			fetch: serverFetch as unknown as typeof fetch
		}).submit(textSpec(), context);
		const rejected = await new SeedanceProvider({
			apiKey: 'test-key',
			fetch: rejectedFetch as unknown as typeof fetch
		}).submit(textSpec(), context);

		expect(ambiguous.outcome).toBe('submission_unknown');
		expect(rejected).toMatchObject({
			outcome: 'rejected',
			error: {
				code: 'InvalidParameter.TaskTypeConstraint',
				message: 'bad [redacted-provider-url]'
			}
		});
	});

	it('does not claim cancellation when DELETE makes the task disappear', async () => {
		const fetchMock = vi
			.fn()
			.mockResolvedValueOnce(new Response(JSON.stringify(jobFixture('queued')), { status: 200 }))
			.mockResolvedValueOnce(new Response('{}', { status: 200 }))
			.mockResolvedValueOnce(new Response('{}', { status: 404 }));
		const provider = new SeedanceProvider({
			apiKey: 'test-key',
			fetch: fetchMock as unknown as typeof fetch
		});

		const result = await provider.requestCancellation('cgt-2026-contract');

		expect(result.outcome).toBe('cancellation_unknown');
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});
});

describe('provider output custody guards', () => {
	const policy = { allowedHostSuffixes: ['volces.com'] };

	it('accepts the documented storage host and redacts signed URLs', () => {
		const url = validateProviderOutputUrl(
			'https://ark-content-generation-ap-southeast-1.tos-ap-southeast-1.volces.com/output.mp4?token=secret',
			policy
		);

		expect(url.hostname).toMatch(/\.volces\.com$/u);
		expect(redactSensitiveUrls(`failed ${url.toString()}`)).toBe('failed [redacted-provider-url]');
	});

	it('rejects private, literal, and rebound destinations', () => {
		expect(() => validateProviderOutputUrl('https://127.0.0.1/output.mp4', policy)).toThrow(
			/public hostname/u
		);
		expect(isPrivateOrReservedAddress('10.0.0.4')).toBe(true);
		expect(isPrivateOrReservedAddress('8.8.8.8')).toBe(false);
		expect(() => validateResolvedProviderAddresses(['169.254.169.254'])).toThrow(
			/private or reserved/u
		);
	});
});
