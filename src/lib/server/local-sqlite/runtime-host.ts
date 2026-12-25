// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// The ONE local-runtime bootstrapper. Two hosts import it:
//   1. the Vite dev server plugin in vite.config.ts (`apply: 'serve'`), and
//   2. the shipped desktop runtime, via src/hooks.server.ts, which has no dev
//      server to wire the control plane for it.
// Keeping the option set here (rather than inline in the Vite plugin) is the
// generated-twin rule: two copies of these env defaults drift silently.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadPackagedFontAssets } from '../quality/packaged-fonts-node.ts';
import { acquireLocalControlPlaneStore } from './host.ts';
import { createLocalSqliteControlPlaneStore } from './node.ts';
import { parseSourceRoots } from './source-roots.ts';

export interface LocalControlPlaneStoreOptions {
	path: string;
	artifactRoot: string;
	ffmpegPath: string;
	ffprobePath: string;
	whisperPath: string;
	whisperModelPaths: { base?: string; small?: string };
	whisperModelPath?: string;
	fontFiles: Record<string, string>;
	captionsFontFile: string;
	captionsFontFamily: string;
	sourceRoots: string[];
}

export function resolvePackagedFontDir(
	env: Record<string, string | undefined> = process.env,
	cwd: string = process.cwd()
): string {
	const fontDir = env.MEDIA_STUDIO_FONT_DIR?.trim();
	const runtimeRoot = env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		fontDir ? resolve(cwd, fontDir) : '',
		runtimeRoot ? resolve(runtimeRoot, 'build', 'client', 'fonts') : '',
		runtimeRoot ? resolve(runtimeRoot, 'static', 'fonts') : '',
		resolve(cwd, 'build', 'client', 'fonts'),
		resolve(cwd, 'static', 'fonts')
	].filter(Boolean);
	return candidates.find((candidate) => existsSync(candidate)) ?? resolve(cwd, 'static', 'fonts');
}

export function localControlPlaneStoreOptions(
	env: Record<string, string | undefined> = process.env,
	cwd: string = process.cwd(),
	extraSourceRoots: string[] = []
): LocalControlPlaneStoreOptions {
	// The desktop runtime keeps its writable data in one directory (cwd) and its
	// packaged fonts in the bundle, so the font directory is addressable on its
	// own. Default stays the repo layout for a dev server.
	const packagedFonts = loadPackagedFontAssets(resolvePackagedFontDir(env, cwd));
	const sourceRoots = parseSourceRoots(env.MEDIA_STUDIO_SOURCE_ROOTS_JSON);
	const modelBase = env.MEDIA_STUDIO_WHISPER_MODEL_BASE?.trim();
	const modelSmall = env.MEDIA_STUDIO_WHISPER_MODEL_SMALL?.trim();
	return {
		path: env.MEDIA_STUDIO_DB_PATH ?? resolve(cwd, '.media-studio/control-plane.db'),
		artifactRoot: env.MEDIA_STUDIO_ARTIFACT_ROOT ?? resolve(cwd, '.media-studio/artifacts'),
		ffmpegPath: env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
		ffprobePath: env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe',
		whisperPath: env.MEDIA_STUDIO_WHISPER_PATH ?? 'whisper-cli',
		whisperModelPaths: {
			...(modelBase ? { base: modelBase } : {}),
			...(modelSmall ? { small: modelSmall } : {})
		},
		whisperModelPath: env.MEDIA_STUDIO_WHISPER_MODEL,
		fontFiles: packagedFonts.fontFiles,
		captionsFontFile: env.MEDIA_STUDIO_CAPTIONS_FONT_FILE?.trim() || packagedFonts.captionsFontFile,
		captionsFontFamily:
			env.MEDIA_STUDIO_CAPTIONS_FONT_FAMILY?.trim() || packagedFonts.captionsFontFamily,
		sourceRoots: [...new Set([...sourceRoots, ...extraSourceRoots])]
	};
}

/**
 * Initialise the process-local control plane for a server that has no Vite dev
 * server (the shipped desktop runtime). Idempotent: `acquire` keeps a single
 * store per process, and a second call is a no-op lease that is released
 * immediately, so repeated module evaluation can never open two stores.
 */
export function ensureLocalControlPlaneRuntime(
	env: Record<string, string | undefined> = process.env,
	cwd: string = process.cwd()
): void {
	// Held for the life of the process: the lease is never released, so the store
	// cannot be closed under an in-flight request. A repeat call returns the same
	// store (the host keeps one per process) and only bumps a lease counter.
	acquireLocalControlPlaneStore(() =>
		createLocalSqliteControlPlaneStore(localControlPlaneStoreOptions(env, cwd))
	);
}
