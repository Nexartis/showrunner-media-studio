import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { isAbsolute, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

import { admitWatchedFolderSources } from './src/lib/server/intake/source-media-node.ts';
import { createWatchedFolderSupervisor } from './src/lib/server/intake/watched-folder-node.ts';
import { acquireLocalControlPlaneStore } from './src/lib/server/local-sqlite/host.ts';
import { loadPackagedFontAssets } from './src/lib/server/quality/packaged-fonts-node.ts';

interface WatchedFolderBinding {
	id: string;
	path: string;
	projectId: string;
	promptTemplate: string;
	briefRevision: number;
	durationSeconds: number;
	submittedBy: string;
	authorityDecisionId: string;
	pollIntervalMs?: number;
}

function parseWatchedFolderBinding(raw: string | undefined): WatchedFolderBinding | undefined {
	if (!raw) return undefined;
	const value = JSON.parse(raw) as Partial<WatchedFolderBinding>;
	const identifier = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,511}$/u;
	if (
		typeof value.id !== 'string' ||
		!identifier.test(value.id) ||
		typeof value.path !== 'string' ||
		typeof value.projectId !== 'string' ||
		!value.projectId.trim() ||
		typeof value.promptTemplate !== 'string' ||
		!value.promptTemplate.includes('{filename}') ||
		!Number.isSafeInteger(value.briefRevision) ||
		Number(value.briefRevision) < 1 ||
		!Number.isSafeInteger(value.durationSeconds) ||
		Number(value.durationSeconds) < 8 ||
		Number(value.durationSeconds) > 30 ||
		typeof value.submittedBy !== 'string' ||
		!value.submittedBy.trim() ||
		typeof value.authorityDecisionId !== 'string' ||
		!identifier.test(value.authorityDecisionId) ||
		(value.pollIntervalMs !== undefined &&
			(!Number.isSafeInteger(value.pollIntervalMs) || Number(value.pollIntervalMs) < 50))
	) {
		throw new Error('watched_folder_binding_invalid');
	}
	return value as WatchedFolderBinding;
}

function parseSourceRoots(raw: string | undefined): string[] {
	if (!raw) return [];
	const value = JSON.parse(raw) as unknown;
	if (
		!Array.isArray(value) ||
		value.some((root) => typeof root !== 'string' || !isAbsolute(root) || root.includes('\0'))
	) {
		throw new Error('source_media_roots_invalid');
	}
	return [...new Set(value.map((root) => resolve(root)))];
}

function localControlPlaneHost(): Plugin {
	return {
		name: 'media-studio-local-control-plane',
		apply: 'serve',
		async configureServer(server) {
			const runtime = process.env.MEDIA_STUDIO_RUNTIME ?? 'local';
			if (runtime !== 'local') return;
			const packagedFonts = loadPackagedFontAssets(resolve(process.cwd(), 'static', 'fonts'));
			const watchedBinding = parseWatchedFolderBinding(process.env.MEDIA_STUDIO_WATCH_BINDING_JSON);
			const sourceRoots = parseSourceRoots(process.env.MEDIA_STUDIO_SOURCE_ROOTS_JSON);
			if (watchedBinding) sourceRoots.push(resolve(watchedBinding.path));
			// This Node-only module is loaded by Vite's local host lifecycle, never by an app/Worker module.
			const { createLocalSqliteControlPlaneStore } =
				await import('./src/lib/server/local-sqlite/node.ts');
			const lease = acquireLocalControlPlaneStore(() =>
				createLocalSqliteControlPlaneStore({
					path:
						process.env.MEDIA_STUDIO_DB_PATH ??
						resolve(process.cwd(), '.media-studio/control-plane.db'),
					artifactRoot:
						process.env.MEDIA_STUDIO_ARTIFACT_ROOT ??
						resolve(process.cwd(), '.media-studio/artifacts'),
					ffmpegPath: process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
					ffprobePath: process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe',
					whisperPath: process.env.MEDIA_STUDIO_WHISPER_PATH ?? 'whisper-cli',
					whisperModelPaths: {
						...(process.env.MEDIA_STUDIO_WHISPER_MODEL_BASE?.trim()
							? { base: process.env.MEDIA_STUDIO_WHISPER_MODEL_BASE.trim() }
							: {}),
						...(process.env.MEDIA_STUDIO_WHISPER_MODEL_SMALL?.trim()
							? { small: process.env.MEDIA_STUDIO_WHISPER_MODEL_SMALL.trim() }
							: {})
					},
					whisperModelPath: process.env.MEDIA_STUDIO_WHISPER_MODEL,
					fontFiles: packagedFonts.fontFiles,
					captionsFontFile:
						process.env.MEDIA_STUDIO_CAPTIONS_FONT_FILE?.trim() || packagedFonts.captionsFontFile,
					captionsFontFamily:
						process.env.MEDIA_STUDIO_CAPTIONS_FONT_FAMILY?.trim() ||
						packagedFonts.captionsFontFamily,
					sourceRoots: [...new Set(sourceRoots)]
				})
			);
			const watchedSupervisor = watchedBinding
				? createWatchedFolderSupervisor({
						bindingId: watchedBinding.id,
						path: watchedBinding.path,
						...(watchedBinding.pollIntervalMs
							? { pollIntervalMs: watchedBinding.pollIntervalMs }
							: {}),
						log: (message) => server.config.logger.info(`[media-studio] ${message}`),
						onStable: (samples) =>
							admitWatchedFolderSources({ store: lease.store, binding: watchedBinding, samples })
					})
				: undefined;
			if (watchedSupervisor) {
				void watchedSupervisor.start().catch((error) => {
					server.config.logger.error(
						`[media-studio] watched-folder-failed:${error instanceof Error ? error.message : String(error)}`
					);
				});
			}
			server.httpServer?.once('close', () => {
				if (watchedSupervisor) {
					void watchedSupervisor.stop().finally(() => lease.release());
				} else {
					lease.release();
				}
			});
		}
	};
}

export default defineConfig({
	plugins: [localControlPlaneHost(), tailwindcss(), sveltekit()],
	server: { watch: { ignored: ['**/.media-studio/**'] } },
	test: {
		expect: { requireAssertions: true },
		environment: 'node',
		include: [
			'src/**/*.{test,spec}.{js,ts}',
			'scripts/**/*.{test,spec}.{js,mjs,ts}',
			'tests/unit/**/*.{test,spec}.{js,ts}',
			'tests/contracts/**/*.{test,spec}.{js,ts}'
		],
		exclude: ['src/**/*.svelte.{test,spec}.{js,ts}']
	}
});
