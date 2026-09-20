// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { GET as getStream } from '../../src/routes/api/compilation/stream/+server';
import { POST as postRender, GET as getRender } from '../../src/routes/api/compilation/render/+server';

const tempDirs: string[] = [];

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('compilation API routes', () => {
	it('stream route returns 400 if path is missing', async () => {
		const request = new Request('http://localhost/api/compilation/stream');
		const url = new URL(request.url);
		const response = await getStream({ url, request } as any);
		expect(response.status).toBe(400);
	});

	it('stream route returns 404 if file does not exist', async () => {
		const request = new Request('http://localhost/api/compilation/stream?path=/nonexistent/video.mp4');
		const url = new URL(request.url);
		const response = await getStream({ url, request } as any);
		expect(response.status).toBe(404);
	});

	it('stream route supports range headers (206 Partial Content)', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-test-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		const dummyData = Buffer.alloc(1000, 42);
		writeFileSync(testFile, dummyData);

		const request = new Request(`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`, {
			headers: { range: 'bytes=0-499' }
		});
		const url = new URL(request.url);
		const response = await getStream({ url, request } as any);

		expect(response.status).toBe(206);
		expect(response.headers.get('content-range')).toBe('bytes 0-499/1000');
		expect(response.headers.get('content-length')).toBe('500');
		expect(response.headers.get('content-type')).toBe('video/mp4');
	});

	it('render route returns 400 for empty or invalid render plan', async () => {
		const request = new Request('http://localhost/api/compilation/render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({})
		});
		const response = await postRender({ request } as any);
		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.ok).toBe(false);
	});

	it('render route GET returns 200 with compilations list', async () => {
		const response = await getRender({ platform: {} } as any);
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(Array.isArray(data.compilations)).toBe(true);
	});

	it('render route POST returns 501 when invoked on non-local edge runtime', async () => {
		const request = new Request('http://localhost/api/compilation/render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				compilationId: 'comp-edge',
				segments: [{ filePath: '/tmp/test.mp4', durationSeconds: 10 }]
			})
		});
		const response = await postRender({
			request,
			platform: { env: { MEDIA_STUDIO_RUNTIME: 'cloudflare', ENVIRONMENT: 'production' } }
		} as any);
		expect(response.status).toBe(501);
		const data = await response.json();
		expect(data.ok).toBe(false);
		expect(data.error).toBe('native_compilation_unsupported_on_edge');
	});
});
