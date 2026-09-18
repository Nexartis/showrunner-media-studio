// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RequestHandler } from './$types';
import {
	createNativeCompilationRenderPort,
	type NativeCompilationRenderOptions
} from '../../../../../mcp/native-compilation-render.ts';
import type { MediaCompilationRenderPlan } from '$lib/media/compilation';

export const POST: RequestHandler = async ({ request }) => {
	try {
		const plan = (await request.json()) as MediaCompilationRenderPlan;
		if (!plan || !plan.compilationId || !plan.segments || plan.segments.length === 0) {
			return new Response(JSON.stringify({ ok: false, error: 'invalid_render_plan' }), {
				status: 400,
				headers: { 'content-type': 'application/json' }
			});
		}

		const cwd = process.cwd();
		const workspaceRoot = resolve(cwd, '..');
		const artifactRoot = resolve(
			workspaceRoot,
			'_WORKSPACE-DOCS/aimvs-test-run-20260917/compilation-live'
		);
		mkdirSync(artifactRoot, { recursive: true });

		const fontFileCandidates = [
			resolve(cwd, 'static/fonts/inter-700-normal.ttf'),
			resolve(workspaceRoot, 'musicvideoshow-media-studio/static/fonts/inter-700-normal.ttf'),
			resolve(workspaceRoot, 'nexartis-brand-labeler/assets/fonts/Inter-Bold.ttf')
		];
		const fontFile = fontFileCandidates.find((f) => existsSync(f));

		const sourceRoots = [
			resolve(cwd, 'static'),
			resolve(cwd, 'showrunner-uploads'),
			resolve(workspaceRoot, '_WORKSPACE-DOCS'),
			resolve(workspaceRoot, 'musicvideoshow-media-studio'),
			workspaceRoot
		];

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
