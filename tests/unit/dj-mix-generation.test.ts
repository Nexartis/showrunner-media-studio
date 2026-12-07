// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it, vi } from 'vitest';
import {
	createDjMixGenerationService,
	type DjMixGenerationBridge
} from '../../src/lib/server/dj-mix-generation';
import type { ControlPlaneStore } from '../../src/lib/server/local-sqlite/contracts';
const sha = 'a'.repeat(64);
function fixture(bridge?: DjMixGenerationBridge) {
	const getProject = vi.fn(() => ({ id: 'mix', tenantRef: 'tenant', name: 'Mix' }));
	const getLatestSpec = vi.fn(() => ({
		projectId: 'mix',
		schema: 'aimvs-dj-mix-draft/v1',
		revision: 1,
		sha256: sha,
		spec: {
			schemaVersion: 1,
			state: 'draft',
			title: 'Mix',
			artist: 'DJ',
			audio: {
				sources: [
					{
						id: 'source',
						filePath: '/source.wav',
						sha256: sha,
						byteLength: 1,
						durationSeconds: 10,
						sampleRate: 44100,
						channels: 2,
						bitDepth: 16,
						codec: 'pcm_s16le',
						startOffsetSeconds: 0
					}
				]
			},
			tracks: [
				{ id: 't', index: 1, startSeconds: 0, endSeconds: 10, title: 'Placeholder', artist: 'DJ' }
			],
			branding: {},
			output: {}
		}
	}));
	const verifyAsset = vi.fn(async (id: string) => ({
		id,
		label: 'Seed',
		kind: 'image' as const,
		filePath: '/admitted.png',
		sha256: sha,
		byteLength: 12,
		width: 32,
		height: 18
	}));
	return {
		service: createDjMixGenerationService({
			store: { getProject, getLatestSpec } as unknown as ControlPlaneStore,
			tenantRef: 'tenant',
			sourceRoots: [],
			verifyAsset,
			bridge
		}),
		verifyAsset
	};
}
const request = {
	projectId: 'mix',
	expectedRevision: 1,
	seedAssetId: `asset-${sha}`,
	modelId: 'fixture-only',
	prompt: 'Ocean',
	durationSeconds: 8,
	resolution: '720p',
	operationId: 'op-1'
};
function bridge(): DjMixGenerationBridge {
	return {
		capabilities: vi.fn(async () => ({
			available: true,
			models: [{ id: 'fixture-only', label: 'Test adapter', durations: [8], resolutions: ['720p'] }]
		})),
		quote: vi.fn(async () => ({
			id: 'quote-1',
			amountUsd: 0,
			currency: 'USD' as const,
			expiresAt: '2030-01-01T00:00:00Z'
		})),
		submit: vi.fn(async () => ({ id: 'job-1', status: 'queued' })),
		get: vi.fn(async () => ({ id: 'job-1', status: 'succeeded', assetId: `asset-${sha}` }))
	};
}
describe('DJ generation adapter boundary', () => {
	it('reports unavailable and refuses submission when no real bridge is bound', async () => {
		const f = fixture();
		expect(await f.service.capabilities()).toEqual({
			available: false,
			reason: 'generation_bridge_unbound',
			models: []
		});
		await expect(f.service.submit(request)).rejects.toMatchObject({
			code: 'generation_bridge_unbound'
		});
		expect(f.verifyAsset).not.toHaveBeenCalled();
	});
	it('requires saved revision, exact model settings and quote before invoking submission', async () => {
		const adapter = bridge(),
			f = fixture(adapter);
		await expect(
			f.service.submit({ ...request, expectedRevision: 2, quoteId: 'q' })
		).rejects.toMatchObject({ code: 'expected_project_revision_mismatch' });
		await expect(
			f.service.submit({ ...request, durationSeconds: 30, quoteId: 'q' })
		).rejects.toMatchObject({ code: 'dj_mix_generation_options_unsupported' });
		await expect(f.service.submit(request)).rejects.toMatchObject({
			code: 'dj_mix_generation_quote_required'
		});
		expect(adapter.submit).not.toHaveBeenCalled();
		await expect(f.service.quote(request)).resolves.toMatchObject({ id: 'quote-1', amountUsd: 0 });
		await expect(f.service.submit({ ...request, quoteId: 'quote-1' })).resolves.toEqual({
			id: 'job-1',
			status: 'queued'
		});
		expect(adapter.submit).toHaveBeenCalledWith(
			expect.objectContaining({
				projectDigest: sha,
				seed: expect.objectContaining({ sha256: sha })
			})
		);
	});
	it('resolves completed candidates through local verified custody instead of returning provider URLs', async () => {
		const f = fixture(bridge());
		const result = await f.service.get({ projectId: 'mix', jobId: 'job-1' });
		expect(result).toMatchObject({
			id: 'job-1',
			status: 'succeeded',
			asset: { id: `asset-${sha}`, filePath: '/admitted.png' }
		});
		expect(f.verifyAsset).toHaveBeenCalledWith(`asset-${sha}`);
	});
});
