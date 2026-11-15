// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	FINALIZE_RENDER_DIMENSIONS,
	FINALIZE_RENDER_FRAME_RATE,
	FINALIZE_RENDER_TIMEOUT_CEILING_MS,
	FINALIZE_RENDER_TIMEOUT_FLOOR_MS,
	finalizeTimeoutMs,
	resolveFinalizeRendererEnvironment,
	resolveFinalizeRendererOptions
} from '../../src/lib/compilation/render-options';
import {
	createNativeCompilationRenderPort,
	renderTimeoutMs
} from '../../mcp/native-compilation-render.ts';
import type { MediaCompilationRenderPlan } from '../../mcp/media-studio.ts';

const roots: string[] = [];

function scratch(): string {
	const root = mkdtempSync(join(tmpdir(), 'render-options-'));
	roots.push(root);
	return root;
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('finalize renderer options', () => {
	it('pins one shared master raster and frame rate', () => {
		expect(FINALIZE_RENDER_FRAME_RATE).toBe(24);
		expect(FINALIZE_RENDER_DIMENSIONS).toEqual({ width: 1920, height: 1080 });
	});

	it('resolves the exact frozen option object and omits absent passthroughs', () => {
		const root = scratch();
		const options = resolveFinalizeRendererOptions({
			artifactRoot: root,
			sourceRoots: [root]
		});

		expect(options).toEqual({
			artifactRoot: root,
			sourceRoots: [root],
			width: 1920,
			height: 1080,
			frameRate: 24
		});
		expect(Object.isFrozen(options)).toBe(true);
		expect('ffmpegPath' in options).toBe(false);
		expect('fontFile' in options).toBe(false);
		// A long-lived port (MCP) gets its budget per plan inside render().
		expect('timeoutMs' in options).toBe(false);
		expect(renderTimeoutMs(options, { totalDurationSeconds: 2 })).toBe(
			FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		);
		expect(renderTimeoutMs(options, { totalDurationSeconds: 600 })).toBe(900_000);
	});

	it('bounds the timeout proportionally when the plan duration is known', () => {
		const root = scratch();
		const input = { artifactRoot: root, sourceRoots: [root] };

		expect(resolveFinalizeRendererOptions({ ...input, totalDurationSeconds: 0 }).timeoutMs).toBe(
			FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		);
		expect(resolveFinalizeRendererOptions({ ...input, totalDurationSeconds: 2 }).timeoutMs).toBe(
			FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		);
		expect(
			resolveFinalizeRendererOptions({ ...input, totalDurationSeconds: 600 }).timeoutMs
		).toBe(900_000);
		expect(
			resolveFinalizeRendererOptions({ ...input, totalDurationSeconds: 86_400 }).timeoutMs
		).toBe(FINALIZE_RENDER_TIMEOUT_CEILING_MS);
	});

	it('computes the shared finalize timeout with a floor and a hard ceiling', () => {
		expect(finalizeTimeoutMs(0)).toBe(FINALIZE_RENDER_TIMEOUT_FLOOR_MS);
		expect(finalizeTimeoutMs(2)).toBe(FINALIZE_RENDER_TIMEOUT_FLOOR_MS);
		expect(finalizeTimeoutMs(300)).toBe(FINALIZE_RENDER_TIMEOUT_FLOOR_MS);
		expect(finalizeTimeoutMs(301)).toBe(601_000);
		expect(finalizeTimeoutMs(600)).toBe(900_000);
		expect(finalizeTimeoutMs(3_300)).toBe(FINALIZE_RENDER_TIMEOUT_CEILING_MS);
		expect(finalizeTimeoutMs(3_600)).toBe(FINALIZE_RENDER_TIMEOUT_CEILING_MS);
		expect(finalizeTimeoutMs(86_400)).toBe(FINALIZE_RENDER_TIMEOUT_CEILING_MS);
		expect(finalizeTimeoutMs(Number.NaN)).toBe(FINALIZE_RENDER_TIMEOUT_FLOOR_MS);
		expect(finalizeTimeoutMs(Number.POSITIVE_INFINITY)).toBe(FINALIZE_RENDER_TIMEOUT_FLOOR_MS);
	});

	it('keeps ffmpegPath and the bold label font when present', () => {
		const root = scratch();
		const bold = join(root, 'inter-700-normal.ttf');
		writeFileSync(bold, 'bold');

		const options = resolveFinalizeRendererOptions({
			artifactRoot: root,
			sourceRoots: [root],
			ffmpegPath: '/opt/ffmpeg',
			fontFile: bold,
			fontFileFallback: join(root, 'inter-400-normal.ttf'),
			totalDurationSeconds: 5
		});

		expect(options).toEqual({
			artifactRoot: root,
			sourceRoots: [root],
			ffmpegPath: '/opt/ffmpeg',
			fontFile: bold,
			width: 1920,
			height: 1080,
			frameRate: 24,
			timeoutMs: FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		});
	});

	it('falls back to the regular label face when the bold face is absent', () => {
		const root = scratch();
		const regular = join(root, 'inter-400-normal.ttf');
		writeFileSync(regular, 'regular');

		const options = resolveFinalizeRendererOptions({
			artifactRoot: root,
			sourceRoots: [root],
			fontFile: join(root, 'inter-700-normal.ttf'),
			fontFileFallback: regular
		});

		expect(options.fontFile).toBe(regular);
	});

	it('parity: HTTP and MCP derive deeply equal options for the same inputs', () => {
		const root = scratch();
		const bold = join(root, 'inter-700-normal.ttf');
		writeFileSync(bold, 'bold');
		const inputs = {
			artifactRoot: root,
			sourceRoots: [root],
			ffmpegPath: 'ffmpeg',
			fontFile: bold,
			fontFileFallback: join(root, 'inter-400-normal.ttf'),
			totalDurationSeconds: 5
		};

		const httpOptions = resolveFinalizeRendererOptions(inputs);
		const mcpOptions = resolveFinalizeRendererOptions(inputs);

		expect(httpOptions).toEqual(mcpOptions);
		expect(httpOptions).toEqual({
			artifactRoot: root,
			sourceRoots: [root],
			ffmpegPath: 'ffmpeg',
			fontFile: bold,
			width: 1920,
			height: 1080,
			frameRate: 24,
			timeoutMs: FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		});
	});

	it('parity: every transport reads env through the same helper', () => {
		const root = scratch();
		const bold = join(root, 'inter-700-normal.ttf');
		writeFileSync(bold, 'bold');
		const environment = {
			MEDIA_STUDIO_FFMPEG_PATH: '/opt/custom-ffmpeg',
			MEDIA_STUDIO_COMPILATION_FONT_FILE: bold
		};

		// HTTP finalize, `/render`, and MCP all call this helper — the explicit
		// override is honoured as given, even though it is not the packaged face.
		const httpInputs = resolveFinalizeRendererEnvironment(environment, root);
		const mcpInputs = resolveFinalizeRendererEnvironment(environment, root);

		expect(httpInputs).toEqual(mcpInputs);
		const httpOptions = resolveFinalizeRendererOptions({
			artifactRoot: root,
			sourceRoots: [root],
			...httpInputs,
			totalDurationSeconds: 5
		});
		const mcpOptions = resolveFinalizeRendererOptions({
			artifactRoot: root,
			sourceRoots: [root],
			...mcpInputs,
			totalDurationSeconds: 5
		});
		expect(httpOptions).toEqual(mcpOptions);
		expect(httpOptions).toMatchObject({
			ffmpegPath: '/opt/custom-ffmpeg',
			fontFile: bold
		});
	});

	it('parity: the env helper falls back to the same defaults when env is unset', () => {
		const root = scratch();

		expect(resolveFinalizeRendererEnvironment({}, root)).toEqual({
			ffmpegPath: 'ffmpeg',
			fontFile: resolve(root, 'static/fonts/inter-700-normal.ttf'),
			fontFileFallback: resolve(root, 'static/fonts/inter-400-normal.ttf')
		});
	});

	it('verifies the default packaged bold face to one shared path', () => {
		const root = scratch();
		const packaged = join(root, 'static/fonts');
		mkdirSync(packaged, { recursive: true });
		const bold = join(packaged, 'inter-700-normal.ttf');
		copyFileSync(join(process.cwd(), 'static/fonts/inter-700-normal.ttf'), bold);

		const environment = resolveFinalizeRendererEnvironment({}, root);

		expect(environment.fontFile).toBe(realpathSync(bold));
		expect(environment.fontFileFallback).toBe(resolve(root, 'static/fonts/inter-400-normal.ttf'));
	});

	it('refuses a tampered packaged bold face identically on every transport', () => {
		const root = scratch();
		const packaged = join(root, 'static/fonts');
		mkdirSync(packaged, { recursive: true });
		writeFileSync(join(packaged, 'inter-700-normal.ttf'), 'tampered');

		// HTTP finalize, `/render`, and MCP all delegate to this helper, so the
		// same swapped face refuses on each transport rather than silently
		// changing the burned master's typography.
		expect(() => resolveFinalizeRendererEnvironment({}, root)).toThrow(
			/packaged_font_digest_mismatch/u
		);
	});
});

describe('native renderer dimension guard', () => {
	function planWith(overrides: Partial<MediaCompilationRenderPlan>): MediaCompilationRenderPlan {
		return {
			compilationId: `media-compilation-${'a'.repeat(32)}`,
			projectId: 'project-one',
			title: 'Operator cut',
			transitionType: 'fade',
			transitionDurationSeconds: 0,
			totalDurationSeconds: 2,
			segments: [
				{
					index: 0,
					id: 'one',
					title: 'One',
					creatorDid: 'did:example:one',
					filePath: '/intake/one.mp4',
					startTime: 0,
					endTime: 2,
					durationSeconds: 2
				}
			],
			...overrides
		};
	}

	it('rejects a plan that carries only a width', async () => {
		const root = scratch();
		const renderer = createNativeCompilationRenderPort({
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [root]
		});

		await expect(renderer.render(planWith({ width: 1080 }))).rejects.toMatchObject({
			code: 'invalid_request',
			message: expect.stringContaining('width and height')
		});
	});

	it('rejects a plan that carries only a height', async () => {
		const root = scratch();
		const renderer = createNativeCompilationRenderPort({
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [root]
		});

		await expect(renderer.render(planWith({ height: 1920 }))).rejects.toMatchObject({
			code: 'invalid_request',
			message: expect.stringContaining('width and height')
		});
	});
});
