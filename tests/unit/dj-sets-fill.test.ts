// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	DjSetsFillError,
	createComfyFillPort,
	createLoopFillPort,
	resolveComfyFillPort
} from '../../src/lib/server/dj-sets-fill.ts';

const WORKFLOW = {
	'3': { class_type: 'KSampler', inputs: { seed: '${seed}', steps: 4 } },
	'5': { class_type: 'EmptyLatent', inputs: { width: '${width}', height: '${height}' } },
	'7': { class_type: 'VideoCombine', inputs: { frame_rate: '${fps}', frames: '${frames}' } }
};

describe('Comfy fill port', () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'dj-sets-fill-'));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('returns null when the generator is not provisioned', async () => {
		await expect(resolveComfyFillPort({ env: {}, outputDir: root })).resolves.toBeNull();
		await expect(
			resolveComfyFillPort({
				env: { MEDIA_STUDIO_COMFY_BASE_URL: 'http://127.0.0.1:8188' },
				outputDir: root
			})
		).resolves.toBeNull();
	});

	it('refuses a workflow that is not a JSON object', async () => {
		const workflowPath = join(root, 'workflow.json');
		writeFileSync(workflowPath, '[1,2,3]');
		await expect(
			resolveComfyFillPort({
				env: {
					MEDIA_STUDIO_COMFY_BASE_URL: 'http://127.0.0.1:8188',
					MEDIA_STUDIO_COMFY_FILL_WORKFLOW: workflowPath
				},
				outputDir: root
			})
		).rejects.toBeInstanceOf(DjSetsFillError);
	});

	it('submits a substituted workflow, polls history and downloads the fill clip', async () => {
		const requests: Array<{ url: string; body?: string }> = [];
		let polls = 0;
		const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
			requests.push({ url, body: typeof init?.body === 'string' ? init.body : undefined });
			if (url.endsWith('/prompt')) {
				return new Response(JSON.stringify({ prompt_id: 'job-1' }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/history/')) {
				polls += 1;
				const entry =
					polls < 2
						? {}
						: {
								'job-1': {
									status: { status_str: 'success', completed: true },
									outputs: { 9: { gifs: [{ filename: 'fill.webm', subfolder: '', type: 'output' }] } }
								}
							};
				return new Response(JSON.stringify(entry), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.includes('/view?')) return new Response('generated-bytes', { status: 200 });
			return new Response('not found', { status: 404 });
		});
		const port = createComfyFillPort({
			baseUrl: 'http://127.0.0.1:8188/',
			workflow: WORKFLOW,
			outputDir: join(root, 'fill'),
			fetchImpl: fetchImpl as unknown as typeof fetch,
			pollMs: 0,
			sleep: async () => undefined
		});
		const result = await port.generate({ jobIndex: 2, frameCount: 291, fps: 30, width: 1280, height: 720, prompt: 'haze' });
		expect(result.provider).toBe('comfy');
		expect(result.jobId).toBe('job-1');
		expect(result.path).toMatch(/fill-002-job-1\.webm$/u);
		expect(existsSync(result.path)).toBe(true);
		expect(readFileSync(result.path, 'utf8')).toBe('generated-bytes');
		const submitted = JSON.parse(requests[0].body ?? '{}') as {
			prompt: typeof WORKFLOW;
		};
		expect(submitted.prompt['5'].inputs).toEqual({ width: 1280, height: 720 });
		expect(submitted.prompt['7'].inputs).toEqual({ frame_rate: 30, frames: 291 });
		expect(polls).toBeGreaterThanOrEqual(2);
		expect(requests.map((request) => request.url.split('?')[0])).toContain(
			'http://127.0.0.1:8188/view'
		);
	});

	it('refuses a Comfy job that reports an error', async () => {
		const port = createComfyFillPort({
			baseUrl: 'http://127.0.0.1:8188',
			workflow: WORKFLOW,
			outputDir: root,
			pollMs: 0,
			sleep: async () => undefined,
			fetchImpl: (async (url: string) =>
				url.endsWith('/prompt')
					? new Response(JSON.stringify({ prompt_id: 'job-2' }), { status: 200 })
					: new Response(
							JSON.stringify({ 'job-2': { status: { status_str: 'error', completed: false } } }),
							{ status: 200 }
						)) as unknown as typeof fetch
		});
		await expect(
			port.generate({ jobIndex: 0, frameCount: 100, fps: 30, width: 1280, height: 720 })
		).rejects.toMatchObject({ code: 'dj_sets_fill_generation_failed' });
	});

	it('times out when no output ever appears', async () => {
		const port = createComfyFillPort({
			baseUrl: 'http://127.0.0.1:8188',
			workflow: WORKFLOW,
			outputDir: root,
			pollMs: 0,
			timeoutMs: 1,
			sleep: async () => undefined,
			fetchImpl: (async (url: string) =>
				url.endsWith('/prompt')
					? new Response(JSON.stringify({ prompt_id: 'job-3' }), { status: 200 })
					: new Response('{}', { status: 200 })) as unknown as typeof fetch
		});
		await expect(
			port.generate({ jobIndex: 0, frameCount: 100, fps: 30, width: 1280, height: 720 })
		).rejects.toMatchObject({ code: 'dj_sets_fill_generation_timeout' });
	});

	it('keeps loop fill behind an explicit port', async () => {
		const port = createLoopFillPort('/media/last.mp4');
		await expect(
			port.generate({ jobIndex: 0, frameCount: 10, fps: 30, width: 1, height: 1 })
		).resolves.toEqual({ path: '/media/last.mp4', jobId: 'loop', provider: 'loop' });
	});
});
