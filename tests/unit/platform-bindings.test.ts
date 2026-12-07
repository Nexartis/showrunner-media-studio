// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { attachPlatformBindings } from '../../src/lib/server/platform-bindings';

describe('request-owned platform binding compatibility', () => {
	it('preserves actual binding handles for cloud routes without copying or mutating them', () => {
		const db = Object.freeze({ prepare: () => undefined }) as unknown as App.Env['STUDIO_DB'];
		const bindings = Object.freeze({ MEDIA_STUDIO_RUNTIME: 'cloudflare', STUDIO_DB: db });
		const event: { platform?: { env?: App.Env } } = {};
		expect(attachPlatformBindings(event, bindings)).toBe(bindings);
		expect(event.platform?.env?.STUDIO_DB).toBe(db);
		expect(Object.keys(bindings)).toEqual(['MEDIA_STUDIO_RUNTIME', 'STUDIO_DB']);
	});

	it('keeps supplied adapter bindings ahead of process configuration', () => {
		const env = Object.freeze({ MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'prod' });
		const platform = Object.freeze({ env });
		const event: { platform?: { env?: App.Env } } = { platform };
		expect(
			attachPlatformBindings(event, { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' })
		).toBe(env);
		expect(event.platform).not.toBe(platform);
		expect(event.platform?.env?.MEDIA_STUDIO_RUNTIME).toBe('cloudflare');
	});

	it('gives Node desktop requests their process-owned local configuration', () => {
		const bindings = Object.freeze({ MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' });
		const first: { platform?: { env?: App.Env } } = {};
		const second: { platform?: { env?: App.Env } } = {};
		attachPlatformBindings(first, bindings);
		attachPlatformBindings(second, bindings);
		expect(first.platform?.env).toBe(bindings);
		expect(second.platform?.env).toBe(bindings);
		expect(first.platform).not.toBe(second.platform);
	});
});
