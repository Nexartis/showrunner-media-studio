// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

import type { NativeCompilationRenderOptions } from '../../../mcp/native-compilation-render.ts';

/** The one frame rate for every operator-facing final wheel master. */
export const FINALIZE_RENDER_FRAME_RATE = 24;

/** The one output raster for every operator-facing final wheel master. */
export const FINALIZE_RENDER_DIMENSIONS = Object.freeze({ width: 1920, height: 1080 });

/** Hard floor: even a zero/unknown-duration finalize gets this much wall clock. */
export const FINALIZE_RENDER_TIMEOUT_FLOOR_MS = 600_000;

/** Hard ceiling: no finalize may hold ffmpeg longer than one hour. */
export const FINALIZE_RENDER_TIMEOUT_CEILING_MS = 3_600_000;

/** Render headroom added on top of the plan's own duration. */
const FINALIZE_RENDER_TIMEOUT_HEADROOM_MS = 300_000;

/**
 * Proportional, bounded wall-clock budget for one finalize. The render costs
 * roughly real time, so the budget tracks the plan duration with 300s of
 * headroom, never drops below ten minutes, and never exceeds one hour. The
 * ceiling is what keeps a bad plan from pinning a renderer indefinitely.
 */
export function finalizeTimeoutMs(totalDurationSeconds: number): number {
	const durationMs =
		Number.isFinite(totalDurationSeconds) && totalDurationSeconds > 0
			? totalDurationSeconds * 1000
			: 0;
	return Math.min(
		Math.max(
			Math.round(durationMs + FINALIZE_RENDER_TIMEOUT_HEADROOM_MS),
			FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		),
		FINALIZE_RENDER_TIMEOUT_CEILING_MS
	);
}

/**
 * The ONE environment contract for finalize renderer inputs. HTTP finalize and
 * MCP finalize must read the exact same variable names with the exact same
 * defaults, or one compilationId can produce different bytes per transport:
 * - `MEDIA_STUDIO_FFMPEG_PATH` (default `ffmpeg`)
 * - `MEDIA_STUDIO_COMPILATION_FONT_FILE` (default `static/fonts/inter-700-normal.ttf`)
 *
 * The regular Inter face is the label fallback. Read env through this helper
 * on every transport rather than re-deriving the names locally.
 */
export interface FinalizeRendererEnvironment {
	ffmpegPath: string;
	fontFile: string;
	fontFileFallback: string;
}

export function resolveFinalizeRendererEnvironment(
	environment: Readonly<Record<string, string | undefined>>,
	cwd: string
): FinalizeRendererEnvironment {
	return {
		ffmpegPath: environment.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
		fontFile:
			environment.MEDIA_STUDIO_COMPILATION_FONT_FILE ??
			resolve(cwd, 'static/fonts/inter-700-normal.ttf'),
		fontFileFallback: resolve(cwd, 'static/fonts/inter-400-normal.ttf')
	};
}

export interface FinalizeRendererOptionInput {
	artifactRoot: string;
	sourceRoots: readonly string[];
	ffmpegPath?: string;
	fontFile?: string;
	fontFileFallback?: string;
	/**
	 * The parsed plan duration. Callers that hold the plan must pass it so the
	 * timeout is proportional; a caller without a plan (a long-lived MCP port)
	 * gets the hard ceiling, never the ten-minute floor.
	 */
	totalDurationSeconds?: number;
}

/**
 * The ONE resolver both finalize transports use to build the native renderer
 * options. A compilation id must produce identical bytes whether it was
 * finalized over HTTP or MCP, so the raster, frame rate, timeout, and the
 * label-font fallback ladder are defined here and nowhere else.
 */
export function resolveFinalizeRendererOptions(
	input: FinalizeRendererOptionInput
): NativeCompilationRenderOptions {
	const fontFile = [input.fontFile, input.fontFileFallback].find(
		(candidate): candidate is string => candidate !== undefined && existsSync(candidate)
	);
	const timeoutMs =
		input.totalDurationSeconds === undefined
			? FINALIZE_RENDER_TIMEOUT_CEILING_MS
			: finalizeTimeoutMs(input.totalDurationSeconds);
	return Object.freeze({
		artifactRoot: input.artifactRoot,
		sourceRoots: [...input.sourceRoots],
		...(input.ffmpegPath !== undefined ? { ffmpegPath: input.ffmpegPath } : {}),
		...(fontFile !== undefined ? { fontFile } : {}),
		width: FINALIZE_RENDER_DIMENSIONS.width,
		height: FINALIZE_RENDER_DIMENSIONS.height,
		frameRate: FINALIZE_RENDER_FRAME_RATE,
		timeoutMs
	});
}
