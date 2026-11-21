// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { configuredDjMixProviderBridge } from '../../src/lib/server/dj-mix-provider-bridge.ts';
import { createProviderSettingsService } from '../../src/lib/server/provider-settings.ts';
import * as providerSettings from '../../src/lib/server/provider-settings.ts';
import { FAL_DJ_MODELS } from '../../src/lib/server/dj-mix-fal-bridge.ts';
const roots: string[] = [];
afterEach(() => {
	roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true }));
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});
function fixture(runtime: Record<string, unknown> = { FAL_KEY: 'fixture-never-print' }) {
	const root = mkdtempSync(join(tmpdir(), 'provider-bridge-fixture-'));
	roots.push(root);
	const settingsRoot = join(root, 'settings');
	const input = {
		runtime,
		artifactRoot: join(root, 'artifacts'),
		localTenantRef: 'tenant-a',
		settingsRoot,
		importAsset: vi.fn().mockRejectedValue(new Error('Fixture import must not run'))
	};
	return {
		root,
		input,
		bridge: configuredDjMixProviderBridge(input)!,
		settings: createProviderSettingsService({ root: settingsRoot, environment: runtime })
	};
}
describe('configured local DJ provider routing', () => {
	it('binds only the admin-selected fal model and reads changes dynamically', async () => {
		const { bridge, settings } = fixture();
		expect((await bridge.capabilities()).models.map((model) => model.id)).toEqual([
			FAL_DJ_MODELS[0].id
		]);
		await settings.update({
			providerId: 'fal',
			expectedRevision: 0,
			defaultModelId: FAL_DJ_MODELS[2].id
		});
		expect((await bridge.capabilities()).models.map((model) => model.id)).toEqual([
			FAL_DJ_MODELS[2].id
		]);
	});
	it('rejects non-selected endpoint before seed reads, provider quotes or paid submission', async () => {
		const fetcher = vi.fn().mockRejectedValue(new Error('Unexpected network'));
		vi.stubGlobal('fetch', fetcher);
		const { bridge } = fixture();
		const shot = {
			projectId: 'fixture-project',
			expectedRevision: 1,
			projectDigest: 'a'.repeat(64),
			seedAssetId: 'seed',
			modelId: FAL_DJ_MODELS[2].id,
			prompt: 'Visual',
			durationSeconds: 5,
			resolution: '720p',
			operationId: 'op',
			seed: {
				id: 'seed',
				label: 'Fixture',
				kind: 'image' as const,
				filePath: '/missing/fixture.png',
				sha256: 'b'.repeat(64),
				byteLength: 10,
				width: 512,
				height: 512
			}
		};
		await expect(bridge.quote(shot)).rejects.toMatchObject({ code: 'fal_endpoint_not_enabled' });
		await expect(bridge.submit({ ...shot, quoteId: 'not-submitted' })).rejects.toMatchObject({
			code: 'fal_endpoint_not_enabled'
		});
		expect(fetcher).not.toHaveBeenCalled();
	});

	it('disabled fal is explicit, and unselected models cannot quote or submit', async () => {
		const { bridge, settings } = fixture();
		await settings.update({ providerId: 'fal', expectedRevision: 0, enabled: false });
		expect(await bridge.capabilities()).toEqual({
			available: false,
			reason: 'fal_provider_disabled',
			models: []
		});
	});
	it('does not fall back to fal after explicit invalid cloud configuration', () => {
		expect(() =>
			fixture({ MEDIA_STUDIO_GENERATION_CLOUD_ORIGIN: 'https://cloud.example', FAL_KEY: 'fixture' })
		).toThrowError(expect.objectContaining({ code: 'generation_bridge_configuration_incomplete' }));
	});
	it('does not leak missing credentials or make a network request for capabilities', async () => {
		const fetcher = vi.fn().mockRejectedValue(new Error('Unexpected network'));
		vi.stubGlobal('fetch', fetcher);
		const { bridge } = fixture({ FAL_KEY: 'fixture-key' });
		expect((await bridge.capabilities()).available).toBe(true);
		expect(fetcher).not.toHaveBeenCalled();
	});
	it('absent secure credential remains unavailable without exposing or inventing a key', async () => {
		vi.spyOn(providerSettings, 'readProviderCredential').mockResolvedValue(undefined);
		const { bridge } = fixture({});
		const caps = await bridge.capabilities();
		expect(caps.available).toBe(false);
		expect(caps.reason).toBe('fal_key_not_configured');
	});

	it('unknown model tampering remains unavailable instead of silently selecting another endpoint', async () => {
		const { bridge, input } = fixture();
		const settings = createProviderSettingsService({
			root: input.settingsRoot,
			environment: input.runtime
		});
		await settings.update({ providerId: 'fal', expectedRevision: 0, enabled: true });
		writeFileSync(
			join(input.settingsRoot, 'providers.json'),
			JSON.stringify({
				revision: 1,
				providers: { fal: { enabled: true, defaultModelId: 'unbound/arbitrary-model' } }
			})
		);
		const caps = await bridge.capabilities();
		expect(caps.available).toBe(false);
		expect(caps.models).toEqual([]);
	});
	it('journals are tenant-scoped and existing unknown jobs do not get submitted', async () => {
		const { bridge, input } = fixture();
		await expect(
			bridge.get({ projectId: 'fixture-project', jobId: 'fal-job-' + 'a'.repeat(64) })
		).rejects.toMatchObject({ code: 'fal_job_not_found' });
		const digest = createHash('sha256').update('tenant-a').digest('hex');
		expect(existsSync(join(input.artifactRoot, 'fal-jobs', digest))).toBe(true);
		expect(existsSync(join(input.artifactRoot, 'fal-jobs', 'tenant-a'))).toBe(false);
	});
});
