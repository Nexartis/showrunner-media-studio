// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createShowCompilerEngine } from '$lib/server/show-compiler/engine';

const tempDirs: string[] = [];
const prevShowrunnerBaseUrl = process.env.SHOWRUNNER_BASE_URL;
const prevShowrunnerConnectionFile = process.env.MEDIA_STUDIO_CONNECTION_FILE;

afterEach(() => {
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
	if (prevShowrunnerBaseUrl === undefined) delete process.env.SHOWRUNNER_BASE_URL;
	else process.env.SHOWRUNNER_BASE_URL = prevShowrunnerBaseUrl;
	if (prevShowrunnerConnectionFile === undefined) delete process.env.MEDIA_STUDIO_CONNECTION_FILE;
	else process.env.MEDIA_STUDIO_CONNECTION_FILE = prevShowrunnerConnectionFile;
});

describe('show-compiler cloud media streaming for evicted local files', () => {
	it('transparently streams 206 Partial Content from Showrunner when a cloud-backed catalog file was evicted locally', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'aimvs-sc-cloud-stream-'));
		tempDirs.push(outDir);
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.example';

		const evictedPath = join(outDir, 'evicted-branded.mp4');
		const contentDid = 'did:webvh:prod.ocmeregistry.com:content:upload-QmCloudStreamTest123';
		const mediaDid = 'did:webvh:prod.ocmeregistry.com:media:upload-QmCloudStreamBranded456';

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'dj-sets-catalog/v2',
				items: [
					{
						id: 'clip-cloud-1',
						name: 'Cloud Track',
						title: 'Cloud Track',
						path: evictedPath,
						kind: 'clip',
						durationSeconds: 180,
						contentDid,
						mediaDid
					}
				]
			})
		);

		mkdirSync(join(outDir, 'showrunner-cache'), { recursive: true });
		writeFileSync(
			join(outDir, 'showrunner-cache', 'library-index.json'),
			JSON.stringify({
				origin: 'https://musicvideoshow.ai',
				items: [{ contentDid, mediaDid, title: 'Cloud Track' }]
			})
		);

		const fakeBytes = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]);
		const fakeFetch: typeof fetch = async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('/api/public/branded/stream') || url.includes('/api/media/')) {
				const range = new Headers(init?.headers).get('range');
				if (range === 'bytes=0-1') {
					return new Response(fakeBytes.slice(0, 2), {
						status: 206,
						headers: {
							'content-type': 'video/mp4',
							'content-range': `bytes 0-1/${fakeBytes.byteLength}`,
							'content-length': '2',
							'accept-ranges': 'bytes'
						}
					});
				}
				return new Response(fakeBytes, {
					status: 206,
					headers: {
						'content-type': 'video/mp4',
						'content-range': `bytes 0-${fakeBytes.byteLength - 1}/${fakeBytes.byteLength}`,
						'content-length': String(fakeBytes.byteLength),
						'accept-ranges': 'bytes'
					}
				});
			}
			return new Response('not found', { status: 404 });
		};

		const engine = createShowCompilerEngine({ out: outDir, repoRoot: process.cwd(), fetchFn: fakeFetch });
		const req = new Request(
			`http://127.0.0.1:5191/api/local/show-compiler/media?path=${encodeURIComponent(evictedPath)}`,
			{ headers: { range: 'bytes=0-7' } }
		);
		const res = await engine.handle(req, '/media');

		expect(res.status).toBe(206);
		expect(res.headers.get('content-type')).toBe('video/mp4');
		expect(res.headers.get('x-show-compiler-media-source')).toBe('showrunner-cloud');
		const body = new Uint8Array(await res.arrayBuffer());
		expect(body.byteLength).toBe(fakeBytes.byteLength);
	});

	it('allows saving wheel order (PUT /state) when a compilation references evicted cloud-backed tracks', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'aimvs-sc-cloud-save-'));
		tempDirs.push(outDir);

		const evictedPath = join(outDir, 'evicted-branded-save.mp4');
		const contentDid = 'did:webvh:prod.ocmeregistry.com:content:upload-QmCloudSaveTest789';

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'dj-sets-catalog/v2',
				items: [
					{
						id: 'clip-cloud-save-1',
						name: 'Cloud Track For Save',
						title: 'Cloud Track For Save',
						path: evictedPath,
						kind: 'clip',
						durationSeconds: 185,
						contentDid
					}
				]
			})
		);

		const beforeComp = {
			id: 'comp-01',
			name: 'Set 01',
			title: 'Set 01',
			clipIds: [],
			items: []
		};
		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify({
				schema: 'dj-sets-state/v2',
				revision: 1,
				comps: [beforeComp]
			})
		);

		const engine = createShowCompilerEngine({ out: outDir, repoRoot: process.cwd() });
		const afterComp = {
			...beforeComp,
			title: 'Friday Features | ST^TIC IX',
			name: 'Friday Features | ST^TIC IX',
			clipIds: ['clip-cloud-save-1'],
			items: [{ id: 'clip-cloud-save-1', kind: 'clip' }]
		};
		const req = new Request('http://127.0.0.1:5191/api/local/show-compiler/state', {
			method: 'PUT',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				revision: 1,
				updates: [{ before: beforeComp, after: afterComp }]
			})
		});
		const res = await engine.handle(req, '/state');
		const json = (await res.json()) as { ok: boolean; revision?: number; error?: string };

		expect(res.status).toBe(200);
		expect(json.ok).toBe(true);
		expect(json.revision).toBe(2);
	});

	it('emulates HEAD via 1-byte Range GET on unauthenticated cloud/R2 streams and serves restored local files without 403', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'aimvs-sc-cloud-head-'));
		tempDirs.push(outDir);
		process.env.SHOWRUNNER_BASE_URL = 'https://showrunner.example';

		const evictedPath = join(outDir, 'evicted-head-test.mp4');
		const contentDid = 'did:webvh:prod.ocmeregistry.com:content:upload-QmCloudHeadTest999';

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'dj-sets-catalog/v2',
				items: [
					{
						id: 'clip-cloud-head-1',
						name: 'Cloud Track Head',
						title: 'Cloud Track Head',
						path: evictedPath,
						kind: 'clip',
						durationSeconds: 180,
						contentDid
					}
				]
			})
		);

		let sawHeadMethod = false;
		const fakeBytes = new Uint8Array(64).fill(0x21);
		const fakeFetch: typeof fetch = async (input, init) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (init?.method === 'HEAD') {
				sawHeadMethod = true;
				return new Response('Forbidden', { status: 403 });
			}
			if (url.includes('/api/public/branded/stream')) {
				const range = new Headers(init?.headers).get('range');
				if (range === 'bytes=0-0') {
					return new Response(fakeBytes.slice(0, 1), {
						status: 206,
						headers: {
							'content-type': 'video/mp4',
							'content-range': `bytes 0-0/${fakeBytes.byteLength}`,
							'content-length': '1',
							'accept-ranges': 'bytes'
						}
					});
				}
				return new Response(fakeBytes.slice(0, 2), {
					status: 206,
					headers: {
						'content-type': 'video/mp4',
						'content-range': `bytes 0-1/${fakeBytes.byteLength}`,
						'content-length': '2',
						'accept-ranges': 'bytes'
					}
				});
			}
			return new Response('not found', { status: 404 });
		};

		const engine = createShowCompilerEngine({ out: outDir, repoRoot: process.cwd(), fetchFn: fakeFetch });
		const headReq = new Request(
			`http://127.0.0.1:5191/api/local/show-compiler/media?path=${encodeURIComponent(evictedPath)}`,
			{ method: 'HEAD' }
		);
		const headRes = await engine.handle(headReq, '/media');
		expect(sawHeadMethod).toBe(false);
		expect(headRes.status).toBe(200);
		expect(headRes.headers.get('content-length')).toBe(String(fakeBytes.byteLength));
		expect(headRes.headers.get('x-show-compiler-media-source')).toBe('showrunner-cloud');

		// Now restore the file locally without rewriting catalog-v2.json -> must serve 200 (not stale 403!)
		writeFileSync(evictedPath, fakeBytes);
		const restoredReq = new Request(
			`http://127.0.0.1:5191/api/local/show-compiler/media?path=${encodeURIComponent(evictedPath)}`,
			{ method: 'GET' }
		);
		const restoredRes = await engine.handle(restoredReq, '/media');
		expect(restoredRes.status).toBe(200);
		expect(restoredRes.headers.get('x-show-compiler-media-source')).toBeNull();
	});

	it('returns 404 without falling back to musicvideoshow.ai when no Showrunner origin is configured', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'aimvs-sc-cloud-no-origin-'));
		tempDirs.push(outDir);
		delete process.env.SHOWRUNNER_BASE_URL;
		process.env.MEDIA_STUDIO_CONNECTION_FILE = join(outDir, 'missing-connection.json');

		const evictedPath = join(outDir, 'evicted-no-origin.mp4');
		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'dj-sets-catalog/v2',
				items: [
					{
						id: 'clip-cloud-no-origin',
						name: 'Unconfigured Cloud Track',
						title: 'Unconfigured Cloud Track',
						path: evictedPath,
						kind: 'clip',
						durationSeconds: 180,
						contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-QmNoOrigin123'
					}
				]
			})
		);

		const fetchedUrls: string[] = [];
		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			fetchedUrls.push(url);
			return new Response('unexpected', { status: 200 });
		};

		const engine = createShowCompilerEngine({ out: outDir, repoRoot: process.cwd(), fetchFn: fakeFetch });
		const res = await engine.handle(
			new Request(`http://127.0.0.1:5191/api/local/show-compiler/media?path=${encodeURIComponent(evictedPath)}`),
			'/media'
		);
		expect(res.status).toBe(404);
		expect(fetchedUrls).toEqual([]);
	});
});
