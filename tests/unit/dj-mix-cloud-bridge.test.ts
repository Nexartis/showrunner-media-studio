// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	createAuthenticatedCloudDjMixBridge,
	type AuthenticatedCloudDjMixBridgeOptions
} from '../../src/lib/server/dj-mix-cloud-bridge';
import { verifyAssetCapability } from '../../workers/assets/capability';

const roots: string[] = [];
afterEach(() => {
	roots.splice(0).forEach((path) => rmSync(path, { recursive: true, force: true }));
});
const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex');
function fixture(loseResponse = false) {
	const root = mkdtempSync(join(tmpdir(), 'dj-cloud-'));
	roots.push(root);
	const seedPath = join(root, 'seed.png');
	const bytes = Buffer.from('admitted image fixture');
	writeFileSync(seedPath, bytes);
	const video = Buffer.from('custodied video fixture');
	const requests: Array<{ url: URL; init: RequestInit }> = [];
	let cloudJob: Record<string, unknown> | undefined;
	const api = vi.fn(async (raw: string | URL | Request, init?: RequestInit) => {
		const url = new URL(String(raw));
		requests.push({ url, init: init ?? {} });
		if (url.hostname === 'broker.example') {
			const claims = await verifyAssetCapability(
				decodeURIComponent(url.pathname.slice('/asset/'.length)),
				's'.repeat(32),
				1
			);
			expect(claims.sha256).toBe(hash(video));
			return new Response(video, { headers: { 'x-media-sha256': hash(video) } });
		}
		expect(new Headers(init?.headers).get('cookie')).toBe('sentinel=server-secret');
		expect(init?.redirect).toBe('manual');
		if (url.pathname.endsWith('/references'))
			return Response.json({
				ok: true,
				asset: { assetId: 'ref-cloud-normalized', sha256: 'b'.repeat(64) }
			});
		if (url.pathname === '/api/generations' && init?.method === 'POST') {
			const body = JSON.parse(String(init.body));
			expect(body.spec.openingFrame.sha256).toBe('b'.repeat(64));
			expect(body.spendApproval).toEqual({ approved: true, amountUsd: 2, currency: 'USD' });
			cloudJob = {
				id: 'gen-fixture',
				projectId: 'cloud-project',
				tenantRef: 'cloud-tenant',
				status: 'queued',
				revisionSnapshotSha256: body.revisionSnapshotSha256
			};
			if (loseResponse) throw new TypeError('simulated dropped response');
			return Response.json({ ok: true, data: { job: cloudJob } });
		}
		if (url.pathname === '/api/generations')
			return Response.json({
				ok: true,
				data: { mode: 'live', realSpendLocked: false, jobs: cloudJob ? [cloudJob] : [] }
			});
		if (url.pathname === '/api/generations/gen-fixture')
			return Response.json({ ok: true, data: { job: cloudJob } });
		return new Response(null, { status: 404 });
	});
	const importAsset = vi.fn(
		async (source: Parameters<AuthenticatedCloudDjMixBridgeOptions['importAsset']>[0]) => {
			if ('sourcePath' in source) throw new Error('unexpected local path');
			const received: Uint8Array[] = [];
			for await (const chunk of source.chunks) received.push(chunk);
			expect(Buffer.concat(received)).toEqual(video);
			return {
				id: `asset-${hash(video)}`,
				label: 'Candidate',
				kind: 'video' as const,
				filePath: '/custodied.mp4',
				sha256: hash(video),
				byteLength: video.length,
				width: 1920,
				height: 1080,
				sourceDurationSeconds: 8
			};
		}
	);
	const options: AuthenticatedCloudDjMixBridgeOptions = {
		cloudOrigin: 'https://studio.example',
		cloudTenantRef: 'cloud-tenant',
		projects: { local: 'cloud-project' },
		journalRoot: root,
		authHeaders: () => ({ cookie: 'sentinel=server-secret' }),
		model: {
			id: 'seedance-cloud',
			label: 'Configured cloud Seedance',
			durations: [8],
			resolutions: ['1080p']
		},
		maxShotUsd: 2,
		pricingVersion: 'fixture-policy',
		rightsForSeed: () => ({
			ownership: 'owned',
			territory: 'worldwide',
			providerDisclosureAllowed: true,
			trademarkCleared: true,
			likenessCleared: true,
			voiceCleared: true
		}),
		assetBrokerOrigin: 'https://broker.example',
		assetBrokerSecret: 's'.repeat(32),
		importAsset,
		fetch: api as typeof fetch,
		now: () => new Date('2026-11-21T02:00:00Z')
	};
	const request = {
		projectId: 'local',
		expectedRevision: 1,
		projectDigest: 'c'.repeat(64),
		seedAssetId: `asset-${hash(bytes)}`,
		modelId: 'seedance-cloud',
		prompt: 'The sea moves',
		durationSeconds: 8,
		resolution: '1080p',
		operationId: 'stable-operation',
		seed: {
			id: `asset-${hash(bytes)}`,
			label: 'Seed',
			kind: 'image' as const,
			filePath: seedPath,
			sha256: hash(bytes),
			byteLength: bytes.length,
			width: 32,
			height: 18
		}
	};
	return {
		options,
		request,
		requests,
		importAsset,
		getCloudJob: () => cloudJob!,
		bridge: createAuthenticatedCloudDjMixBridge(options)
	};
}

describe('authenticated cloud generation bridge', () => {
	it('quotes a declared maximum, admits normalized seed identity and replays one operation across restarts', async () => {
		const f = fixture();
		expect(await f.bridge.capabilities()).toMatchObject({
			available: true,
			models: [{ id: 'seedance-cloud' }]
		});
		const quote = await f.bridge.quote(f.request);
		expect(quote.amountUsd).toBe(2);
		const first = await f.bridge.submit({ ...f.request, quoteId: quote.id });
		expect(first.status).toBe('queued');
		const restarted = createAuthenticatedCloudDjMixBridge(f.options);
		expect(await restarted.submit({ ...f.request, quoteId: quote.id })).toEqual(first);
		expect(
			f.requests.filter((r) => r.url.pathname === '/api/generations' && r.init.method === 'POST')
		).toHaveLength(1);
	});
	it('reconciles an ambiguous admission from the same cloud snapshot without a second paid submit', async () => {
		const f = fixture(true);
		const quote = await f.bridge.quote(f.request);
		await expect(f.bridge.submit({ ...f.request, quoteId: quote.id })).rejects.toMatchObject({
			code: 'generation_cloud_transport_unknown'
		});
		const restarted = createAuthenticatedCloudDjMixBridge(f.options);
		const result = await restarted.submit({ ...f.request, quoteId: quote.id });
		expect(result.status).toBe('queued');
		expect(
			f.requests.filter((r) => r.url.pathname === '/api/generations' && r.init.method === 'POST')
		).toHaveLength(1);
	});
	it('returns a verified local candidate from the existing signed broker without exposing capabilities', async () => {
		const f = fixture();
		const quote = await f.bridge.quote(f.request);
		const job = await f.bridge.submit({ ...f.request, quoteId: quote.id });
		Object.assign(f.getCloudJob(), {
			status: 'ready_for_review',
			output: {
				objectKey: 'output.mp4',
				markerKey: 'marker.json',
				sha256: hash(Buffer.from('custodied video fixture')),
				byteLength: Buffer.byteLength('custodied video fixture'),
				contentType: 'video/mp4'
			}
		});
		const result = await f.bridge.get({ projectId: 'local', jobId: job.id });
		expect(result).toMatchObject({
			status: 'ready_for_review',
			assetId: expect.stringMatching(/^asset-/)
		});
		expect(JSON.stringify(result)).not.toContain('/asset/');
		expect(JSON.stringify(result)).not.toContain('server-secret');
		expect(f.importAsset).toHaveBeenCalledTimes(1);
	});
	it('refuses unmapped projects, untrusted origins, missing rights and changed inputs before generation', async () => {
		const f = fixture();
		expect(() =>
			createAuthenticatedCloudDjMixBridge({ ...f.options, cloudOrigin: 'http://localhost:123' })
		).toThrow();
		await expect(f.bridge.quote({ ...f.request, projectId: 'other' })).rejects.toMatchObject({
			code: 'generation_cloud_project_unmapped'
		});
		const noRights = createAuthenticatedCloudDjMixBridge({
			...f.options,
			rightsForSeed: () => undefined
		});
		const q = await noRights.quote(f.request);
		await expect(noRights.submit({ ...f.request, quoteId: q.id })).rejects.toMatchObject({
			code: 'generation_bridge_reference_rights_missing'
		});
		await expect(
			f.bridge.submit({ ...f.request, prompt: 'changed', quoteId: q.id })
		).rejects.toMatchObject({ code: 'generation_bridge_quote_expired' });
		expect(f.requests.filter((r) => r.init.method === 'POST')).toHaveLength(0);
	});
});
