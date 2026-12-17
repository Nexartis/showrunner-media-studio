// SPDX-License-Identifier: MIT
import { isTrustEventV1 } from '../../src/lib/platform/contracts/trust-contracts';
import { describe, expect, it } from 'vitest';

import { createGenerationAdmissionTrustEvent } from '../../src/lib/platform/trust-events';
import {
	dispatchHlsCanary,
	hlsCanaryStatus,
	HlsCanaryError
} from '../../src/lib/server/platform/hls-canary';

const HLS_ENV = {
	HLS_CANARY_ENABLED: 'true',
	ENCODER_GITHUB_TOKEN: 'test-key',
	ENCODER_CALLBACK_SECRET: 'test-key',
	ENCODER_REPO_OWNER: 'Nexartis',
	ENCODER_REPO_NAME: 'broadcastcubi-hls-encoder',
	HLS_SOURCE_BUCKET: 'studio-dev-media',
	HLS_DEST_BUCKET: 'broadcastcubi-dev-hls',
	HLS_CALLBACK_URL: 'https://studio-hooks-dev.musicvideoshow.ai/api/hls-callback'
};

describe('truthful platform runtime dependencies', () => {
	it('creates a published-contract trust event for the exact admitted evidence', () => {
		const event = createGenerationAdmissionTrustEvent({
			receiptId: 'receipt-admission-1',
			jobId: 'generation-1',
			tenantRef: 'musicvideoshow',
			actorId: 'operator-1',
			specDigest: 'a'.repeat(64),
			revisionSnapshotSha256: 'b'.repeat(64),
			pricingPolicyId: 'seedance-pricing',
			pricingPolicyVersion: 'v1',
			occurredAt: '2026-08-31T20:00:00.000Z'
		});
		expect(isTrustEventV1(event)).toBe(true);
		expect(event.data.evidence.map((item) => item.digest)).toEqual([
			'a'.repeat(64),
			'b'.repeat(64)
		]);
	});

	it('fails closed until every HLS canary input is explicitly configured', async () => {
		expect(hlsCanaryStatus({ HLS_CANARY_ENABLED: 'true' })).toMatchObject({
			ready: false,
			missing: expect.arrayContaining(['ENCODER_GITHUB_TOKEN', 'HLS_CALLBACK_URL'])
		});
		await expect(
			dispatchHlsCanary({
				env: { HLS_CANARY_ENABLED: 'false' },
				command: {
					jobId: 'hls-1',
					sourceKey: 'generation/output.mp4',
					destinationPrefix: 'HLS/bumper/1',
					profile: 'broadcast'
				}
			})
		).rejects.toMatchObject({ code: 'hls_canary_disabled' } satisfies Partial<HlsCanaryError>);
	});

	it('dispatches only through the published encoder contract with server custody config', async () => {
		const captured: unknown[] = [];
		const result = await dispatchHlsCanary({
			env: HLS_ENV,
			command: {
				jobId: 'hls-1',
				sourceKey: 'generation/output.mp4',
				destinationPrefix: 'HLS/bumper/1',
				profile: 'broadcast'
			},
			callbackToken: async () => 'Bearer test-signature',
			trigger: async (config, payload) => {
				captured.push(config, payload);
				return { success: true, jobId: payload.job_id, statusCode: 204 };
			}
		});
		expect(result).toEqual({ success: true, jobId: 'hls-1', statusCode: 204 });
		expect(captured[1]).toMatchObject({
			contractVersion: 1,
			source_bucket: 'studio-dev-media',
			dest_bucket: 'broadcastcubi-dev-hls',
			callback_url: HLS_ENV.HLS_CALLBACK_URL,
			callback_token: 'Bearer test-signature'
		});
	});
});
