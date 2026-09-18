// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RequestHandler } from './$types';
import { env } from '$env/dynamic/private';
import { isLocalRuntime } from '$lib/config/runtime';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import {
	createNativeCompilationRenderPort,
	type NativeCompilationRenderOptions
} from '../../../../../mcp/native-compilation-render.ts';
import type { MediaCompilationRenderPlan } from '$lib/media/compilation';

export const POST: RequestHandler = async ({ request, platform }) => {
	try {
		const plan = (await request.json()) as MediaCompilationRenderPlan;
		if (!plan || !plan.compilationId || !plan.segments || plan.segments.length === 0) {
			return new Response(JSON.stringify({ ok: false, error: 'invalid_render_plan' }), {
				status: 400,
				headers: { 'content-type': 'application/json' }
			});
		}

		const cwd = process.cwd();
		const runtime = { ...env, ...(platform?.env ?? {}) } as Record<string, unknown>;

		if (!isLocalRuntime(runtime)) {
			return new Response(
				JSON.stringify({
					ok: false,
					error: 'native_compilation_unsupported_on_edge',
					message: 'Native hardware compilation requires local desktop or sidecar runtime.'
				}),
				{
					status: 501,
					headers: { 'content-type': 'application/json' }
				}
			);
		}

		const { artifactRoot, roots: sourceRoots } = resolveMediaRoots(runtime);
		mkdirSync(artifactRoot, { recursive: true });

		// The render font ships with this repo. Never a retired donor checkout:
		// a cross-repo path silently changes the burned master's typography.
		const fontFileCandidates = [
			resolve(cwd, 'static/fonts/inter-700-normal.ttf'),
			resolve(cwd, 'static/fonts/inter-400-normal.ttf')
		];
		const fontFile = fontFileCandidates.find((f) => existsSync(f));

		const rendererOptions: NativeCompilationRenderOptions = {
			artifactRoot,
			sourceRoots,
			...(fontFile ? { fontFile } : {}),
			width: 1920,
			height: 1080,
			frameRate: 24,
			timeoutMs: 600_000
		};

		const renderer = createNativeCompilationRenderPort(rendererOptions);
		const artifact = await renderer.render(plan);

		const outputPath = resolve(artifactRoot, 'compilations', plan.compilationId, 'output.mp4');

		return new Response(
			JSON.stringify({
				ok: true,
				compilationId: plan.compilationId,
				artifactUri: artifact.artifactUri,
				byteLength: artifact.byteLength,
				sha256: artifact.sha256,
				totalDurationSeconds: plan.totalDurationSeconds,
				outputPath,
				encoder: plan.encoder ?? 'mac-hardware-h264'
			}),
			{
				status: 200,
				headers: { 'content-type': 'application/json' }
			}
		);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		return new Response(JSON.stringify({ ok: false, error: message }), {
			status: 500,
			headers: { 'content-type': 'application/json' }
		});
	}
};

export const GET: RequestHandler = async ({ platform }) => {
	const runtime = { ...env, ...(platform?.env ?? {}) } as Record<string, unknown>;
	const { artifactRoot } = resolveMediaRoots(runtime);
	const manifestPath = resolve(artifactRoot, 'weekly-compilations-manifest.json');
	if (existsSync(manifestPath)) {
		try {
			const data = JSON.parse(readFileSync(manifestPath, 'utf8'));
			return new Response(JSON.stringify({ ok: true, compilations: data }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			return new Response(JSON.stringify({ ok: false, error: message }), {
				status: 500,
				headers: { 'content-type': 'application/json' }
			});
		}
	}
	return new Response(JSON.stringify({ ok: true, compilations: [] }), {
		status: 200,
		headers: { 'content-type': 'application/json' }
	});
};
