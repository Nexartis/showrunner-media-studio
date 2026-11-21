// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, writeFileSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach, describe, it, expect, vi } from 'vitest';
import {
	createFalDjMixBridge,
	FAL_DJ_MODELS,
	mapFalDjShot
} from '../../src/lib/server/dj-mix-fal-bridge';
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((r) => rmSync(r, { recursive: true, force: true })));
const hash = (v: string | Uint8Array) => createHash('sha256').update(v).digest('hex');
function fixture(
	options: { lost?: boolean; badUrl?: boolean; reject?: number; priceUnit?: string } = {}
) {
	const root = mkdtempSync(join(tmpdir(), 'fal-dj-test-'));
	roots.push(root);
	const bytes = Buffer.from('hash-bound seed');
	const filePath = join(root, 'seed.png');
	writeFileSync(filePath, bytes);
	let status = 'IN_QUEUE';
	let submissions = 0;
	let resultFetches = 0;
	const calls: Array<{ url: string; init: RequestInit }> = [];
	const fetcher = vi.fn(async (raw: string | URL | Request, init: RequestInit = {}) => {
		const url = String(raw);
		calls.push({ url, init });
		if (url.startsWith('https://v3b.fal.media/')) {
			expect(new Headers(init.headers).has('authorization')).toBe(false);
			return new Response('video bytes', {
				headers: { 'content-type': 'video/mp4', 'content-length': '11' }
			});
		}
		expect(new Headers(init.headers).get('authorization')).toBe('Key never-print-test-key');
		expect(init.redirect).toBe('error');
		if (url.includes('/models/pricing?'))
			return Response.json({
				prices: [
					{
						endpoint_id: FAL_DJ_MODELS[0].id,
						unit_price: 0.14,
						unit: options.priceUnit ?? 'seconds',
						currency: 'USD'
					}
				]
			});
		if (url.endsWith('/pricing/estimate')) {
			expect(JSON.parse(String(init.body))).toEqual({
				estimate_type: 'unit_price',
				endpoints: { [FAL_DJ_MODELS[0].id]: { unit_quantity: 5 } }
			});
			return Response.json({ estimate_type: 'unit_price', total_cost: 0.7, currency: 'USD' });
		}
		if (init.method === 'POST') {
			submissions++;
			if (options.lost) throw Error('key/URL should not leak');
			if (options.reject)
				return Response.json({ detail: 'Exhausted balance' }, { status: options.reject });
			const body = JSON.parse(String(init.body));
			expect(body.generate_audio).toBe(false);
			expect(body.start_image_url).toBe(`data:image/png;base64,${bytes.toString('base64')}`);
			return Response.json({
				request_id: 'request-123',
				status_url: options.badUrl
					? 'https://evil.example/requests/request-123/status'
					: 'https://queue.fal.run/fal-ai/kling-video/requests/request-123/status',
				response_url: 'https://queue.fal.run/fal-ai/kling-video/requests/request-123'
			});
		}
		if (url.endsWith('/status')) return Response.json({ request_id: 'request-123', status });
		resultFetches++;
		return Response.json({
			video: {
				url: 'https://v3b.fal.media/files/output.mp4',
				file_size: 11,
				content_type: 'video/mp4'
			}
		});
	});
	const imported = vi.fn(async (source: { chunks?: AsyncIterable<Uint8Array> }) => {
		let bytes = Buffer.alloc(0);
		for await (const chunk of source.chunks!) bytes = Buffer.concat([bytes, chunk]);
		expect(bytes.toString()).toBe('video bytes');
		return {
			id: 'asset-' + hash(bytes),
			label: 'candidate',
			kind: 'video' as const,
			filePath: join(root, 'custodied.mp4'),
			sha256: hash(bytes),
			byteLength: bytes.length,
			width: 1280,
			height: 720
		};
	});
	const bridgeOptions = {
		journalRoot: join(root, 'jobs'),
		apiKey: async () => 'never-print-test-key',
		enabledEndpoints: [FAL_DJ_MODELS[0].id],
		importAsset: imported as never,
		fetch: fetcher as typeof fetch
	};
	const input = {
		projectId: 'project-one',
		projectDigest: 'a'.repeat(64),
		expectedRevision: 1,
		seedAssetId: 'seed',
		modelId: FAL_DJ_MODELS[0].id,
		prompt: 'Slow camera push across ocean',
		durationSeconds: 5,
		resolution: '1080p',
		operationId: 'stable-operation',
		seed: {
			id: 'seed',
			label: 'seed',
			kind: 'image' as const,
			filePath,
			sha256: hash(bytes),
			byteLength: bytes.length,
			width: 1672,
			height: 941
		}
	};
	return {
		root,
		input,
		bridgeOptions,
		bridge: createFalDjMixBridge(bridgeOptions),
		calls,
		setStatus: (s: string) => {
			status = s;
		},
		counts: () => ({ submissions, resultFetches }),
		imported
	};
}
describe('direct local fal bridge', () => {
	it('uses authenticated price estimate, single paid submission, restarts and verified local candidate import', async () => {
		const f = fixture();
		const quote = await f.bridge.quote(f.input);
		expect(quote.amountUsd).toBe(0.7);
		const request = { ...f.input, quoteId: quote.id };
		const job = await f.bridge.submit(request);
		expect(job.status).toBe('queued');
		expect(f.counts().submissions).toBe(1);
		const restarted = createFalDjMixBridge(f.bridgeOptions);
		expect((await restarted.submit(request)).status).toBe('queued');
		expect(f.counts().submissions).toBe(1);
		f.setStatus('IN_PROGRESS');
		expect((await restarted.get({ projectId: f.input.projectId, jobId: job.id })).status).toBe(
			'running'
		);
		f.setStatus('COMPLETED');
		const ready = await restarted.get({ projectId: f.input.projectId, jobId: job.id });
		expect(ready.status).toBe('ready_for_review');
		expect(ready.assetId).toMatch(/^asset-/);
		expect(JSON.stringify(ready)).not.toContain('https:');
		expect(JSON.stringify(ready)).not.toContain('never-print');
		await restarted.get({ projectId: f.input.projectId, jobId: job.id });
		expect(f.imported).toHaveBeenCalledTimes(1);
		expect(readFileSync(join(f.bridgeOptions.journalRoot, job.id + '.json'), 'utf8')).not.toContain(
			'never-print'
		);
	});
	it('persists ambiguous submission before transport and never automatically resubmits', async () => {
		const f = fixture({ lost: true });
		const quote = await f.bridge.quote(f.input);
		const request = { ...f.input, quoteId: quote.id };
		const job = await f.bridge.submit(request);
		expect(job.status).toBe('submission_unknown');
		await createFalDjMixBridge(f.bridgeOptions).submit(request);
		await f.bridge.get({ projectId: f.input.projectId, jobId: job.id });
		expect(f.counts().submissions).toBe(1);
	});
	it('refuses foreign queue URLs and never sends credentials to output hosts', async () => {
		const f = fixture({ badUrl: true });
		const quote = await f.bridge.quote(f.input);
		expect((await f.bridge.submit({ ...f.input, quoteId: quote.id })).status).toBe(
			'submission_unknown'
		);
		expect(f.calls.some((c) => c.url.includes('evil.example'))).toBe(false);
	});
	it('rejects wrong operation/project/seed identities and unknown billing units', async () => {
		const f = fixture();
		const quote = await f.bridge.quote(f.input);
		const job = await f.bridge.submit({ ...f.input, quoteId: quote.id });
		await expect(
			f.bridge.submit({ ...f.input, prompt: 'changed', quoteId: quote.id })
		).rejects.toThrow('fal operation conflict');
		await expect(f.bridge.get({ projectId: 'other', jobId: job.id })).rejects.toThrow(
			'fal job not found'
		);
		const other = fixture({ priceUnit: 'megapixel' });
		await expect(other.bridge.quote(other.input)).rejects.toThrow('fal price unit unsupported');
		const changed = fixture();
		writeFileSync(changed.input.seed.filePath, 'mutated');
		await expect(changed.bridge.quote(changed.input)).rejects.toThrow('fal seed changed');
	});
	it('records balance rejection once without changing key or retrying', async () => {
		const f = fixture({ reject: 403 });
		const quote = await f.bridge.quote(f.input);
		const request = { ...f.input, quoteId: quote.id };
		expect((await f.bridge.submit(request)).error?.code).toBe('fal_exhausted_balance');
		await f.bridge.submit(request);
		expect(f.counts().submissions).toBe(1);
	});
	it('maps each curated model exact distinct image/duration/audio schema', () => {
		const f = fixture();
		for (const model of FAL_DJ_MODELS) {
			const body = mapFalDjShot(
				{
					...f.input,
					modelId: model.id,
					durationSeconds: model.durations[0],
					resolution: model.resolutions[0]
				},
				'data:image/png;base64,YQ=='
			);
			expect(body.prompt).toBe(f.input.prompt);
			expect(body.generate_audio ?? body.audio).toBe(false);
		}
		expect(() => mapFalDjShot({ ...f.input, modelId: 'arbitrary/provider' }, 'x')).toThrow();
	});
	it('reports missing key and unapproved endpoint without remote requests', async () => {
		const f = fixture();
		const missing = createFalDjMixBridge({ ...f.bridgeOptions, apiKey: async () => undefined });
		expect((await missing.capabilities()).available).toBe(false);
		expect(f.calls).toHaveLength(0);
		const noModels = createFalDjMixBridge({ ...f.bridgeOptions, enabledEndpoints: [] });
		expect((await noModels.capabilities()).reason).toBe('fal_endpoint_approval_required');
	});
});
