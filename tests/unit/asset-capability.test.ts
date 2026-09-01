import { describe, expect, it } from 'vitest';

import { signAssetCapability, verifyAssetCapability } from '../../workers/assets/capability';

const secret = 'fixture-asset-secret-that-is-long-enough-for-hmac';
const claims = {
	v: 1 as const,
	jobId: 'job-1',
	tenantRef: 'musicvideoshow',
	objectKey: 'generation/job-1/provider/output.mp4',
	markerKey: 'generation/job-1/provider/output.custody.json',
	sha256: 'a'.repeat(64),
	expiresAt: 2_000_000_000
};

describe('single-object asset capabilities', () => {
	it('round-trips signed immutable custody claims', async () => {
		const token = await signAssetCapability(claims, secret);
		await expect(verifyAssetCapability(token, secret, 1_900_000_000)).resolves.toEqual(claims);
	});

	it('rejects tampering, expiry, and weak keys', async () => {
		const token = await signAssetCapability(claims, secret);
		await expect(verifyAssetCapability(`${token}x`, secret, 1_900_000_000)).rejects.toThrow(
			'asset_capability_invalid'
		);
		await expect(verifyAssetCapability(token, secret, claims.expiresAt)).rejects.toThrow(
			'asset_capability_invalid'
		);
		await expect(signAssetCapability(claims, 'short')).rejects.toThrow(
			'asset_broker_secret_invalid'
		);
	});
});
