// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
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
import { MAX_LOCAL_JSON_BYTES } from '../../src/lib/server/local-request-guard';
import { GET as getStream } from '../../src/routes/api/compilation/stream/+server';
import { POST as postRender, GET as getRender } from '../../src/routes/api/compilation/render/+server';
import { GET as getLatestWheel } from '../../src/routes/api/compilation/final-wheel/latest/+server';
import { GET as getArtifact } from '../../src/routes/api/compilation/final-wheel/artifact/+server';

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

function validPlan(overrides: Record<string, unknown> = {}) {
	return {
		compilationId: `media-compilation-${'a'.repeat(32)}`,
		projectId: 'project-one',
		title: 'Operator cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0.5,
		totalDurationSeconds: 10,
		segments: [
			{
				index: 0,
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				filePath: '/tmp/test.mp4',
				startTime: 0,
				endTime: 10,
				durationSeconds: 10
			}
		],
		...overrides
	};
}

function renderRequest(plan: unknown): Request {
	return new Request('http://localhost/api/compilation/render', {
		method: 'POST',
		headers: { 'content-type': 'application/json' },
		body: JSON.stringify(plan)
	});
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
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'path_parameter_required',
			error_class: 'path_parameter_required',
			message: expect.any(String)
		});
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
		writeFileSync(testFile, Buffer.alloc(1000, 42));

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

	it('stream route treats a suffix range as the LAST N bytes (RFC 9110)', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-suffix-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		writeFileSync(testFile, Buffer.alloc(1000, 7));

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
					{ headers: { range: 'bytes=-100' } }
				)
			)
		);
		expect(response.status).toBe(206);
		expect(response.headers.get('content-range')).toBe('bytes 900-999/1000');
		expect(response.headers.get('content-length')).toBe('100');
	});

	it('stream route supports an open-ended range', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-open-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		writeFileSync(testFile, Buffer.alloc(1000, 7));

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
					{ headers: { range: 'bytes=900-' } }
				)
			)
		);
		expect(response.status).toBe(206);
		expect(response.headers.get('content-range')).toBe('bytes 900-999/1000');
	});

	it('stream route serves the full body for a multi-range request rather than 416', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-multi-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		writeFileSync(testFile, Buffer.alloc(1000, 7));

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
					{ headers: { range: 'bytes=0-9,20-29' } }
				)
			)
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-length')).toBe('1000');
		expect(response.headers.get('content-range')).toBeNull();
	});

	it('stream route serves the full body for a range in an unsupported unit (RFC 9110)', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-unit-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		writeFileSync(testFile, Buffer.alloc(1000, 7));

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
					{ headers: { range: 'items=0-1' } }
				)
			)
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-length')).toBe('1000');
		expect(response.headers.get('content-range')).toBeNull();
		expect((await response.arrayBuffer()).byteLength).toBe(1000);
	});

	it('stream route returns 416 for an unsatisfiable bytes range', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-unsat-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		writeFileSync(testFile, Buffer.alloc(1000, 7));

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
					{ headers: { range: 'bytes=999999-' } }
				)
			)
		);
		expect(response.status).toBe(416);
		expect(response.headers.get('content-range')).toBe('bytes */1000');
	});

	it('stream route refuses a zero-length suffix range', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-zero-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'sample.mp4');
		writeFileSync(testFile, Buffer.alloc(1000, 7));

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`,
					{ headers: { range: 'bytes=-0' } }
				)
			)
		);
		expect(response.status).toBe(416);
		expect(response.headers.get('content-range')).toBe('bytes */1000');
	});

	it('derives Content-Type from the served file extension', async () => {
		const testDir = mkdtempSync(join(tmpdir(), 'comp-stream-json-'));
		tempDirs.push(testDir);
		const testFile = join(testDir, 'manifest.json');
		writeFileSync(testFile, '{"ok":true}');

		const response = await getStream(
			localEvent(
				new Request(
					`http://localhost/api/compilation/stream?path=${encodeURIComponent(testFile)}`
				)
			)
		);
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('application/json');
	});

	it('render route returns 400 for empty or invalid render plan', async () => {
		const response = await postRender(localEvent(renderRequest({})));
		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.ok).toBe(false);
		expect(data.error).toBe('invalid_render_plan');
	});

	it('render route refuses a non-local control plane', async () => {
		const response = await postRender(
			localEvent(renderRequest(validPlan()), { MEDIA_STUDIO_RUNTIME: 'cloudflare' })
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
		const response = await postRender(
			localEvent(
				new Request('http://localhost/api/compilation/render', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({
						compilationId: 'comp-edge',
						segments: [{ filePath: '/tmp/test.mp4', durationSeconds: 10 }]
					})
				}),
				{ ENVIRONMENT: 'production' }
			)
		);
		expect(response.status).toBe(501);
		const data = await response.json();
		expect(data).toMatchObject({
			ok: false,
			error: 'native_compilation_unsupported_on_edge',
			error_class: 'native_compilation_unsupported_on_edge',
			message: expect.any(String)
		});
	});

	it('render route refuses a body larger than the local JSON cap with a classified 413', async () => {
		const request = {
			url: 'http://localhost/api/compilation/render',
			headers: new Headers({ 'content-length': String(MAX_LOCAL_JSON_BYTES + 1) }),
			body: null
		} as unknown as Request;
		const response = await postRender(localEvent(request));
		expect(response.status).toBe(413);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'request_body_too_large',
			error_class: 'request_body_too_large'
		});
	});

	it('render route returns artifactUri and never a filesystem output path', async () => {
		const response = await postRender(localEvent(renderRequest(validPlan())));
		expect(response.status).toBe(200);
		const data = await response.json();
		expect(data.artifactUri).toBe(hoisted.renderArtifact.artifactUri);
		expect(data.outputPath).toBeUndefined();
	});

	it('render route refuses a malicious transition type before the renderer', async () => {
		const plan = validPlan({
			totalDurationSeconds: 10,
			segments: [
				{
					index: 0,
					id: 'one',
					title: 'One',
					creatorDid: 'did:example:one',
					filePath: '/tmp/one.mp4',
					startTime: 0,
					endTime: 5,
					durationSeconds: 5,
					transitionToNext: { type: 'evil;drawtext=text=x', durationSeconds: 0.5 }
				},
				{
					index: 1,
					id: 'two',
					title: 'Two',
					creatorDid: 'did:example:two',
					filePath: '/tmp/two.mp4',
					startTime: 4.5,
					endTime: 9.5,
					durationSeconds: 5
				}
			]
		});
		const response = await postRender(localEvent(renderRequest(plan)));
		expect(response.status).toBe(400);
		const data = await response.json();
		expect(data.error).toBe('invalid_render_plan');
	});

	it('render route refuses non-finite durations and oversized dimensions', async () => {
		const raw = `{"compilationId":"media-compilation-${'a'.repeat(32)}","projectId":"p","title":"t","transitionType":"fade","transitionDurationSeconds":0.5,"totalDurationSeconds":10,"segments":[{"index":0,"id":"one","title":"One","creatorDid":"did:example:one","filePath":"/tmp/test.mp4","startTime":0,"endTime":10,"durationSeconds":1e400}],"width":999998}`;
		const response = await postRender(
			localEvent(
				new Request('http://localhost/api/compilation/render', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: raw
				})
			)
		);
		expect(response.status).toBe(400);
	});

	it('render route refuses a true peak outside the mastering range', async () => {
		const response = await postRender(
			localEvent(renderRequest(validPlan({ truePeakDbtp: -10 })))
		);
		expect(response.status).toBe(400);
	});

	it('classifies render failures without an absolute path in the message', async () => {
		hoisted.renderError = new MediaStudioMcpError(
			'compilation_source_missing',
			'Source is not a file: /Users/operator/private/clip.mp4'
		);
		const response = await postRender(
			localEvent(
				renderRequest(validPlan({ compilationId: `media-compilation-${'b'.repeat(32)}` }))
			)
		);
		expect(response.status).toBe(500);
		const data = await response.json();
		expect(data).toMatchObject({
			ok: false,
			error: 'render_failed',
			error_class: 'compilation_source_missing',
			message: expect.any(String)
		});
		expect(JSON.stringify(data)).not.toContain('/Users/operator');
	});

	it('render route always carries an error_class on an unclassified render failure', async () => {
		hoisted.renderError = new Error('ffmpeg exited 1');
		const response = await postRender(localEvent(renderRequest(validPlan())));
		expect(response.status).toBe(500);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'render_failed',
			error_class: 'render_failed'
		});
	});
});

describe('final wheel latest route', () => {
	let currentArtifactRoot = '';

	function hoistedArtifactRoot(): string {
		const dir = currentArtifactRoot;
		mkdirSync(dir, { recursive: true });
		return dir;
	}

	function wheelRecord(
		id: string,
		projectId: string,
		mtimeSeconds: number,
		artifactOverrides: Record<string, unknown> = {}
	) {
		const dir = join(hoistedArtifactRoot(), 'compilations', id);
		mkdirSync(dir, { recursive: true });
		const output = join(dir, 'output.mp4');
		writeFileSync(output, 'wheel');
		const wheelPath = join(dir, 'final-wheel.json');
		writeFileSync(
			wheelPath,
			JSON.stringify({
				schema: 'aimvs-final-wheel/v1',
				projectId,
				revision: 1,
				finalizedAt: new Date().toISOString(),
				artifact: {
					outputPath: output,
					sha256: 'a'.repeat(64),
					byteLength: 5,
					totalDurationSeconds: 10,
					...artifactOverrides
				},
				review: { playlist: { title: `${projectId} wheel` } }
			})
		);
		utimesSync(wheelPath, mtimeSeconds, mtimeSeconds);
	}

	beforeEach(() => {
		currentArtifactRoot = mkdtempSync(join(tmpdir(), 'final-wheel-latest-'));
		tempDirs.push(currentArtifactRoot);
	});

	it('filters the newest wheel by project when projectId is supplied', async () => {
		wheelRecord('media-compilation-' + '1'.repeat(32), 'project-a', 1000);
		wheelRecord('media-compilation-' + '2'.repeat(32), 'project-b', 2000);

		const unfiltered = await getLatestWheel(
			localEvent(
				new Request('http://localhost/api/compilation/final-wheel/latest', {
					headers: {}
				}),
				{ MEDIA_STUDIO_ARTIFACT_ROOT: currentArtifactRoot }
			)
		);
		const unfilteredBody = (await unfiltered.json()) as { wheel: { projectId: string } };
		expect(unfilteredBody.wheel.projectId).toBe('project-b');

		const filtered = await getLatestWheel(
			localEvent(
				new Request(
					'http://localhost/api/compilation/final-wheel/latest?projectId=project-a'
				),
				{ MEDIA_STUDIO_ARTIFACT_ROOT: currentArtifactRoot }
			)
		);
		const filteredBody = (await filtered.json()) as { wheel: { projectId: string } };
		expect(filteredBody.wheel.projectId).toBe('project-a');
	});

	it('skips a record whose byteLength does not match the file on disk', async () => {
		wheelRecord('media-compilation-' + '4'.repeat(32), 'project-broken', 1000, {
			byteLength: 6
		});

		const response = await getLatestWheel(
			localEvent(new Request('http://localhost/api/compilation/final-wheel/latest'), {
				MEDIA_STUDIO_ARTIFACT_ROOT: currentArtifactRoot
			})
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true, wheel: null });
	});

	it('skips a record with a malformed sha256', async () => {
		wheelRecord('media-compilation-' + '5'.repeat(32), 'project-broken', 1000, {
			sha256: 'not-a-digest'
		});

		const response = await getLatestWheel(
			localEvent(new Request('http://localhost/api/compilation/final-wheel/latest'), {
				MEDIA_STUDIO_ARTIFACT_ROOT: currentArtifactRoot
			})
		);
		expect(response.status).toBe(200);
		expect(await response.json()).toEqual({ ok: true, wheel: null });
	});

	it('ignores a record whose output path is outside the artifact root', async () => {
		const outsideDir = mkdtempSync(join(tmpdir(), 'final-wheel-latest-outside-'));
		tempDirs.push(outsideDir);
		const outside = join(outsideDir, 'output.mp4');
		writeFileSync(outside, 'wheel');

		const dir = join(hoistedArtifactRoot(), 'compilations', `media-compilation-${'3'.repeat(32)}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, 'final-wheel.json'),
			JSON.stringify({
				schema: 'aimvs-final-wheel/v1',
				projectId: 'project-escaped',
				revision: 1,
				finalizedAt: new Date().toISOString(),
				artifact: { outputPath: outside, sha256: 'a'.repeat(64), byteLength: 5 },
				review: { playlist: { title: 'escaped wheel' } }
			})
		);

		const response = await getLatestWheel(
			localEvent(new Request('http://localhost/api/compilation/final-wheel/latest'), {
				MEDIA_STUDIO_ARTIFACT_ROOT: currentArtifactRoot
			})
		);
		expect(response.status).toBe(200);
		const body = (await response.json()) as { ok: boolean; wheel: unknown };
		expect(body).toEqual({ ok: true, wheel: null });
		expect(JSON.stringify(body)).not.toContain(outsideDir);
	});
});

describe('final wheel artifact route contract', () => {
	const id = `media-compilation-${'f'.repeat(32)}`;
	let currentRoot = '';

	beforeEach(() => {
		currentRoot = mkdtempSync(join(tmpdir(), 'final-wheel-artifact-'));
		tempDirs.push(currentRoot);
	});

	function writeWheel(
		outputPath: string,
		evidence: { sha256: string; byteLength: number } = {
			sha256: 'a'.repeat(64),
			byteLength: 4
		}
	): void {
		const dir = join(currentRoot, 'compilations', id);
		mkdirSync(dir, { recursive: true });
		writeFileSync(
			join(dir, 'final-wheel.json'),
			JSON.stringify({
				schema: 'aimvs-final-wheel/v1',
				compilationId: id,
				artifact: { outputPath, ...evidence }
			})
		);
	}

	function artifactEvent(query: string) {
		return localEvent(
			new Request(`http://localhost/api/compilation/final-wheel/artifact${query}`),
			{ MEDIA_STUDIO_ARTIFACT_ROOT: currentRoot }
		);
	}

	it('streams the recorded MP4 inline by default and as an attachment on request', async () => {
		const output = join(currentRoot, 'compilations', id, 'output.mp4');
		const content = Buffer.from([0, 1, 2, 3]);
		mkdirSync(join(currentRoot, 'compilations', id), { recursive: true });
		writeFileSync(output, content);
		writeWheel(output, {
			sha256: createHash('sha256').update(content).digest('hex'),
			byteLength: content.length
		});

		const response = await getArtifact(artifactEvent(`?compilationId=${id}`));
		expect(response.status).toBe(200);
		expect(response.headers.get('content-type')).toBe('video/mp4');
		expect(response.headers.get('content-disposition')).toBe(`inline; filename="${id}.mp4"`);
		expect(response.headers.get('cache-control')).toBe('no-store');
		expect(response.headers.get('content-length')).toBe('4');
		expect([...new Uint8Array(await response.arrayBuffer())]).toEqual([0, 1, 2, 3]);

		const download = await getArtifact(artifactEvent(`?compilationId=${id}&download=1`));
		expect(download.headers.get('content-disposition')).toBe(
			`attachment; filename="${id}.mp4"`
		);
	});

	it('refuses an output path outside the artifact root', async () => {
		const outsideDir = mkdtempSync(join(tmpdir(), 'final-wheel-outside-'));
		tempDirs.push(outsideDir);
		const outside = join(outsideDir, 'secret.mp4');
		writeFileSync(outside, Buffer.from([9, 9, 9, 9]));
		writeWheel(outside);

		const response = await getArtifact(artifactEvent(`?compilationId=${id}`));
		expect(response.status).toBe(404);
		const body = await response.json();
		expect(body).toMatchObject({
			ok: false,
			error: 'final_wheel_artifact_missing',
			error_class: 'final_wheel_artifact_missing'
		});
		expect(JSON.stringify(body)).not.toContain(outsideDir);
	});

	it('returns 404 when the wheel record or output file is missing', async () => {
		writeWheel(join(currentRoot, 'compilations', id, 'missing.mp4'));
		const response = await getArtifact(artifactEvent(`?compilationId=${id}`));
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'final_wheel_artifact_missing'
		});

		const noRecord = await getArtifact(
			artifactEvent(`?compilationId=${encodeURIComponent(`media-compilation-${'e'.repeat(32)}`)}`)
		);
		expect(noRecord.status).toBe(404);
	});

	it('refuses an invalid compilation id', async () => {
		const response = await getArtifact(
			artifactEvent(`?compilationId=${encodeURIComponent('../escape')}`)
		);
		expect(response.status).toBe(400);
		expect(await response.json()).toMatchObject({
			ok: false,
			error: 'compilation_id_invalid',
			error_class: 'compilation_id_invalid'
		});
	});
});
