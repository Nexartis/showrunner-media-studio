// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createProviderSettingsService,
	probeRequest,
	type ProviderSecretPort
} from '../../src/lib/server/provider-settings';
import { PROVIDER_CATALOG, type ProviderId } from '../../src/lib/providers/catalog';
const roots: string[] = [];
afterEach(() => {
	roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
	roots.length = 0;
});
function setup(
	environment: Record<string, unknown> = {},
	fetcher = vi.fn<typeof fetch>().mockImplementation(async () => new Response('{}'))
) {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-provider-test-'));
	roots.push(root);
	const keys = new Map<ProviderId, string>();
	const secrets: ProviderSecretPort = {
		read: async (id) => keys.get(id),
		write: async (id, key) => {
			keys.set(id, key);
		},
		remove: async (id) => {
			keys.delete(id);
		}
	};
	return {
		root,
		keys,
		fetcher,
		service: createProviderSettingsService({
			root,
			environment,
			secrets,
			fetcher
		})
	};
}
describe('local provider settings', () => {
	it('does not invent credentials or test results', async () => {
		const { service } = setup();
		const view = await service.view();
		expect(view.defaultProviderId).toBe('fal');
		expect(view.providers).toHaveLength(PROVIDER_CATALOG.length);
		expect(view.providers.every((p) => !p.configured && p.status === 'unconfigured')).toBe(true);
	});
	it('environment has priority and cannot duplicate into secret storage', async () => {
		const { service } = setup({ FAL_KEY: 'server-only-secret' });
		const view = await service.view();
		expect(view.providers[0].source).toBe('env');
		expect(JSON.stringify(view)).not.toContain('server-only-secret');
		await expect(
			service.update({
				providerId: 'fal',
				expectedRevision: 0,
				credential: 'duplicate-secret'
			})
		).rejects.toMatchObject({
			code: 'provider_credential_environment_managed'
		});
	});
	it('saves/removes keys only through secret port, never metadata', async () => {
		const { service, root, keys } = setup();
		const view = await service.update({
			expectedRevision: 0,
			providerId: 'fal',
			credential: 'private-key-never-in-json'
		});
		expect(keys.get('fal')).toBe('private-key-never-in-json');
		expect(view.revision).toBe(1);
		expect(view.providers[0].status).toBe('untested');
		expect(readFileSync(join(root, 'providers.json'), 'utf8')).not.toContain('private-key');
		expect(JSON.stringify(view)).not.toContain('private-key');
		expect(
			(
				await service.update({
					providerId: 'fal',
					expectedRevision: 1,
					clearCredential: true
				})
			).providers[0].configured
		).toBe(false);
	});
	it('CAS prevents racing overwrite and validates model IDs', async () => {
		const { service } = setup();
		const results = await Promise.allSettled([
			service.update({
				providerId: 'fal',
				expectedRevision: 0,
				enabled: false
			}),
			service.update({
				providerId: 'runway',
				expectedRevision: 0,
				enabled: false
			})
		]);
		expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
		await expect(
			service.update({
				providerId: 'fal',
				expectedRevision: 1,
				defaultModelId: 'https://evil.test'
			})
		).rejects.toMatchObject({ code: 'provider_model_invalid' });
	});
	it('tests fixed authenticated read-only endpoint and strips response bodies', async () => {
		const fetcher = vi
			.fn<typeof fetch>()
			.mockImplementation(async () => new Response('{"secret":"account-data"}'));
		const { service } = setup({ FAL_KEY: 'super-secret' }, fetcher);
		const view = await service.test('fal');
		const [url, init] = fetcher.mock.calls[0];
		expect(String(url)).toContain('https://api.fal.ai/v1/models/pricing?');
		expect(init?.redirect).toBe('error');
		expect(init?.headers).toEqual({ Authorization: 'Key super-secret' });
		expect(view.providers[0].status).toBe('connected');
		expect(JSON.stringify(view)).not.toContain('super-secret');
		expect(JSON.stringify(view)).not.toContain('account-data');
	});
	it('missing key avoids network, errors are sanitized', async () => {
		const { service, fetcher } = setup();
		await expect(service.test('fal')).rejects.toMatchObject({
			code: 'provider_credential_missing'
		});
		expect(fetcher).not.toHaveBeenCalled();
		const broken = setup(
			{ FAL_KEY: 'secret-key' },
			vi.fn<typeof fetch>().mockRejectedValue(new Error('secret-url'))
		);
		const view = await broken.service.test('fal');
		expect(view.providers[0].status).toBe('unavailable');
		expect(JSON.stringify(view)).not.toContain('secret-url');
	});
	it('changing environment key invalidates tested state', async () => {
		const environment = { FAL_KEY: 'first-key' };
		const { service } = setup(environment);
		await service.test('fal');
		environment.FAL_KEY = 'second-key';
		expect((await service.view()).providers[0].status).toBe('untested');
	});
	it('Comfy verifies account access without submitting a workflow or exposing its key', async () => {
		const { service, fetcher } = setup({ COMFY_API_KEY: 'fixture-audit-credential-1' });
		const view = await service.test('comfy');
		expect(fetcher.mock.calls[0][0]).toBe('https://cloud.comfy.org/api/user');
		expect(fetcher.mock.calls[0][1]?.headers).toEqual({ 'X-API-Key': 'fixture-audit-credential-1' });
		const comfy = view.providers.find((p) => p.id === 'comfy');
		expect(comfy?.status).toBe('connected');
		expect(comfy?.models).toEqual([]);
		expect(comfy?.defaultModelId).toBe('');
		expect(JSON.stringify(view)).not.toContain('fixture-audit-credential-1');
	});
	it('uses official provider URLs; Kling POST only queries tasks', () => {
		expect(probeRequest('runway', 'k').url).toBe('https://api.dev.runwayml.com/v1/organization');
		expect(probeRequest('replicate', 'k').url).toBe('https://api.replicate.com/v1/account');
		const kling = probeRequest('kling', 'k');
		expect(kling.url).toBe('https://api-singapore.klingai.com/tasks');
		expect(kling.init.body).toBe('{"limit":1}');
	});
});
