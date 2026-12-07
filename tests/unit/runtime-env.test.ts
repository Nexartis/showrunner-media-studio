// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it } from 'vitest';
import { isLocalRuntime, mergeDefinedRuntimeEnv } from '../../src/lib/config/runtime';

it('retains cloud authority and binding handles when optional private exports are absent', () => {
	const db = { prepare: () => 'owned binding' };
	const platform = Object.freeze({
		MEDIA_STUDIO_RUNTIME: 'cloudflare',
		ENVIRONMENT: 'prod',
		STUDIO_DB: db
	});
	const result = mergeDefinedRuntimeEnv(platform, {
		MEDIA_STUDIO_RUNTIME: undefined,
		ENVIRONMENT: undefined,
		SENTINEL_API_URL: undefined
	});
	expect(isLocalRuntime(result)).toBe(false);
	expect(result.STUDIO_DB).toBe(db);
	expect(result).toMatchObject({ MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'prod' });
	expect(platform).not.toHaveProperty('SENTINEL_API_URL');
});

it('preserves explicit configured dev overrides including an intentionally empty value', () => {
	const result = mergeDefinedRuntimeEnv(
		{
			ENVIRONMENT: 'prod',
			SENTINEL_API_URL: 'https://remote.example',
			MEDIA_STUDIO_TENANT_REF: 'old'
		},
		{ ENVIRONMENT: 'dev', SENTINEL_API_URL: 'http://127.0.0.1:43210', MEDIA_STUDIO_TENANT_REF: '' }
	);
	expect(result).toEqual({
		ENVIRONMENT: 'dev',
		SENTINEL_API_URL: 'http://127.0.0.1:43210',
		MEDIA_STUDIO_TENANT_REF: ''
	});
});
