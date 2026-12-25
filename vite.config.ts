import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import studioConfig from './studio.config.ts';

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

function localControlPlaneHost(): Plugin {
	return {
		name: 'media-studio-local-control-plane',
		apply: 'serve',
		async configureServer(server) {
			const runtime = String(process.env.MEDIA_STUDIO_RUNTIME ?? 'local');
			if (runtime !== 'local') return;
			const watchedBinding = parseWatchedFolderBinding(process.env.MEDIA_STUDIO_WATCH_BINDING_JSON);
			// This Node-only module is loaded by Vite's local host lifecycle, never by an app/Worker module.
			const { acquireLocalControlPlaneStore } =
				await import('./src/lib/server/local-sqlite/host.ts');
			const { createLocalSqliteControlPlaneStore } =
				await import('./src/lib/server/local-sqlite/node.ts');
			const { localControlPlaneStoreOptions } =
				await import('./src/lib/server/local-sqlite/runtime-host.ts');
			const lease = acquireLocalControlPlaneStore(() =>
				createLocalSqliteControlPlaneStore(
					localControlPlaneStoreOptions(
						process.env,
						process.cwd(),
						watchedBinding ? [resolve(watchedBinding.path)] : []
					)
				)
			);
			let watchedSupervisor:
				| { start: () => Promise<void>; stop: () => Promise<void> }
				| undefined;
			if (watchedBinding) {
				const { admitWatchedFolderSources } =
					await import('./src/lib/server/intake/source-media-node.ts');
				const { createWatchedFolderSupervisor } =
					await import('./src/lib/server/intake/watched-folder-node.ts');
				watchedSupervisor = createWatchedFolderSupervisor({
					bindingId: watchedBinding.id,
					path: watchedBinding.path,
					...(watchedBinding.pollIntervalMs
						? { pollIntervalMs: watchedBinding.pollIntervalMs }
						: {}),
					log: (message) => server.config.logger.info(`[media-studio] ${message}`),
					onStable: (samples) =>
						admitWatchedFolderSources({ store: lease.store, binding: watchedBinding, samples })
				});
			}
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

export default defineConfig(({ command }) => {
	const isVitest = process.env.VITEST === 'true';
	return {
		plugins: [
			...(isVitest ? [] : [localControlPlaneHost(), tailwindcss()]),
			sveltekit(studioConfig)
		],
		optimizeDeps: {
			include: [
				'clsx',
				'tailwind-merge',
				'dexie',
				'yjs',
				'y-websocket',
				'@noble/hashes/sha2',
				'@noble/hashes/utils'
			]
		},
		environments: {
			client: {
				build: {
					rolldownOptions: {
						output: {
							codeSplitting: {
								groups: [
									{
										name: 'vendor-collab',
										test: /node_modules[/\\](?:yjs|y-websocket|lib0)[/\\]/,
										priority: 30
									},
									{
										name: 'vendor-dexie',
										test: /node_modules[/\\]dexie[/\\]/,
										priority: 25
									},
									{
										name: 'vendor-svelte',
										test: /node_modules[/\\]svelte[/\\]/,
										priority: 20
									}
								]
							}
						}
					}
				}
			}
		},
	resolve: {
		alias: {
			$lib: resolve('src/lib'),
			'$studio/platform-bindings': resolve(
				command === 'build' && process.env.STUDIO_ADAPTER !== 'node'
					? 'src/lib/server/platform-bindings.cloudflare.ts'
					: 'src/lib/server/platform-bindings.local.ts'
			),
			'@nexartis/media-engine': resolve('packages/media-engine/src/index.ts'),
			'@nexartis/media-generation': resolve('packages/media-generation/src/index.ts'),
			'@nexartis/media-timeline': resolve('packages/media-timeline/src/index.ts'),
			'@nexartis/platform-ports': resolve('packages/platform-ports/src/index.ts'),
			'@nexartis/desktop-shell': resolve('packages/desktop-shell/src/index.ts'),
			'@nexartis/signal-core/sqlite': resolve('packages/signal-core/src/d1-sqlite.ts'),
			'@nexartis/signal-core': resolve('packages/signal-core/src/index.ts')
		}
	},
	// Desktop runtime build: bundle every JS dependency into the server output so
	// the artifact needs no node_modules on the target machine. Only native
	// addons stay external (they cannot be bundled) and ship beside the build.
	// In dev, let Node load CommonJS dependencies like Dexie through its native loader.
	...(command === 'build' && process.env.STUDIO_ADAPTER === 'node'
		? {
				// Bundle every JS dependency, but keep the two NATIVE addons external:
				// bundling them breaks their own binding resolution. They ship as a
				// small flat node_modules beside the build (scripts/desktop-runtime.mjs).
				// adapter-node 6 uses the array form when deciding which production
				// dependencies stay external. A boolean would leave JS dependencies
				// outside the self-contained desktop runtime.
				ssr: {
					noExternal: [
						/^(?!sharp$|better-sqlite3$|@huggingface\/transformers$|onnxruntime-node$).+/
					],
					external: ['sharp', 'better-sqlite3', '@huggingface/transformers', 'onnxruntime-node']
				}
			}
		: {}),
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
	};
});
