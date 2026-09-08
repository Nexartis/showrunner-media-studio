import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

import { acquireLocalControlPlaneStore } from './src/lib/server/local-sqlite/host.ts';

function localControlPlaneHost(): Plugin {
	return {
		name: 'media-studio-local-control-plane',
		apply: 'serve',
		async configureServer(server) {
			const runtime = process.env.MEDIA_STUDIO_RUNTIME ?? 'local';
			if (runtime !== 'local') return;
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
					whisperModelPath: process.env.MEDIA_STUDIO_WHISPER_MODEL,
					captionsFontFile: process.env.MEDIA_STUDIO_CAPTIONS_FONT_FILE,
					captionsFontFamily: process.env.MEDIA_STUDIO_CAPTIONS_FONT_FAMILY ?? 'Inter'
				})
			);
			server.httpServer?.once('close', () => {
				lease.release();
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
