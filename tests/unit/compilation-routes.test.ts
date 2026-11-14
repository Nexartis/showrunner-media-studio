// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
	renderError: null as Error | null,
	renderArtifact: {
		artifactUri: 'media-studio://compilations/fixture/output.mp4',
		byteLength: 42,
		sha256: 'a'.repeat(64)
	}
}));

vi.mock(`${process.cwd()}/mcp/native-compilation-render.ts`, () => ({
	createNativeCompilationRenderPort: () => ({
		async render() {
			if (hoisted.renderError) throw hoisted.renderError;
			return hoisted.renderArtifact;
		}
	})
}));

import { MediaStudioMcpError } from '../../mcp/media-studio.ts';
import { GET as getStream } from '../../src/routes/api/compilation/stream/+server';
import { POST as postRender, GET as getRender } from '../../src/routes/api/compilation/render/+server';

const tempDirs: string[] = [];

function localEvent(request: Request, env: Record<string, string> = {}) {
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local', ...env } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

beforeEach(() => {
	hoisted.renderError = null;
});

afterEach(() => {
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('compilation API routes', () => {
	it('stream route returns 400 if path is missing', async () => {
		const request = new Request('http://localhost/api/compilation/stream');
		const response = await getStream(localEvent(request));
		expect(response.status).toBe(400);
	});

	it('stream route refuses a non-local control plane', async () => {
		const request = new Request('http://localhost/api/compilation/stream?path=clip.mp4');
		const response = await getStream(
			localEvent(request, { MEDIA_STUDIO_RUNTIME: 'cloudflare' })
		);
		expect(response.status).toBe(503);
	});

	it('stream route returns 404 if file does not exist', async () => {
		const request = new Request('http://localhost/api/compilation/stream?path=/nonexistent/video.mp4');
		const response = await getStream(localEvent(request));
		expect(response.status).toBe(404);
	});

	it('stream route supports range headers (206 Partial Content)', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-test-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		const dummyData = Buffer.alloc(1000, 42);
		writeFileSync(testFile, dummyData);

		const request = new Request(
			`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
			{ headers: { range: 'bytes=0-499' } }
		);
		const response = await getStream(localEvent(request));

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
		const response = await postRender(localEvent(request));
		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.ok).toBe(false);
	});

	it('render route refuses a non-local control plane', async () => {
		const request = new Request('http://localhost/api/compilation/render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ compilationId: 'x', segments: [{}] })
		});
		const response = await postRender(
			localEvent(request, { MEDIA_STUDIO_RUNTIME: 'cloudflare' })
		);
		expect(response.status).toBe(503);
	});

	it('render route GET returns 200 with compilations list', async () => {
		const response = await getRender(localEvent(new Request('http://localhost/api/compilation/render')));
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.ok).toBe(true);
		expect(Array.isArray(data.compilations)).toBe(true);
	});

	it('render route POST returns 501 when invoked on an edge environment', async () => {
		const request = new Request('http://localhost/api/compilation/render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				compilationId: 'comp-edge',
				segments: [{ filePath: '/tmp/test.mp4', durationSeconds: 10 }]
			})
		});
		const response = await postRender(localEvent(request, { ENVIRONMENT: 'production' }));
		expect(response.status).toBe(501);
		const data = await response.json();
		expect(data.ok).toBe(false);
		expect(data.error).toBe('native_compilation_unsupported_on_edge');
	});

	it('render route returns artifactUri and never a filesystem output path', async () => {
		const request = new Request('http://localhost/api/compilation/render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				compilationId: `media-compilation-${'a'.repeat(32)}`,
				segments: [{ filePath: '/tmp/test.mp4', durationSeconds: 10 }]
			})
		});
		const response = await postRender(localEvent(request));
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.artifactUri).toBe(hoisted.renderArtifact.artifactUri);
		expect(data.outputPath).toBeUndefined();
	});

	it('classifies render failures without an absolute path in the message', async () => {
		hoisted.renderError = new MediaStudioMcpError(
			'compilation_source_missing',
			'Source is not a file: /Users/operator/private/clip.mp4'
		);
		const request = new Request('http://localhost/api/compilation/render', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({
				compilationId: `media-compilation-${'b'.repeat(32)}`,
				segments: [{ filePath: '/tmp/test.mp4', durationSeconds: 10 }]
			})
		});
		const response = await postRender(localEvent(request));
		expect(response.status).toBe(500);
		const data = await response.json();
		expect(data).toMatchObject({
			ok: false,
			error: 'render_failed',
			error_class: 'compilation_source_missing'
		});
		expect(JSON.stringify(data)).not.toContain('/Users/operator');
	});
});
