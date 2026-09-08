import tailwindcss from '@tailwindcss/vite';
import { sveltekit } from '@sveltejs/kit/vite';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

import { createDefaultFinishingProfile } from './src/lib/finishing/index.ts';
import { admitIntakeBatch, fixtureSubmissionDigest, intakeSha256 } from './src/lib/intake/batch.ts';
import type { FixtureSubmission, IntakeProvenance } from './src/lib/intake/contracts.ts';
import { watchedFileKey, watchedPrompt } from './src/lib/intake/watched-folder.ts';
import { createWatchedFolderSupervisor } from './src/lib/server/intake/watched-folder-node.ts';
import { acquireLocalControlPlaneStore } from './src/lib/server/local-sqlite/host.ts';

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
			const runtime = process.env.MEDIA_STUDIO_RUNTIME ?? 'local';
			if (runtime !== 'local') return;
			const watchedBinding = parseWatchedFolderBinding(process.env.MEDIA_STUDIO_WATCH_BINDING_JSON);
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
			const watchedSupervisor = watchedBinding
				? createWatchedFolderSupervisor({
						bindingId: watchedBinding.id,
						path: watchedBinding.path,
						...(watchedBinding.pollIntervalMs
							? { pollIntervalMs: watchedBinding.pollIntervalMs }
							: {}),
						log: (message) => server.config.logger.info(`[media-studio] ${message}`),
						onStable: async (samples) => {
							const items = await Promise.all(
								samples.map(async (sample) => {
									const sourceKey = watchedFileKey(watchedBinding.id, sample);
									const sourceDigest = await intakeSha256(sourceKey);
									const submission: FixtureSubmission = {
										mode: 'fixture',
										projectId: watchedBinding.projectId,
										briefRevision: watchedBinding.briefRevision,
										prompt: watchedPrompt(watchedBinding.promptTemplate, sample),
										output: {
											resolution: '1080p',
											aspectRatio: '16:9',
											durationSeconds: watchedBinding.durationSeconds
										},
										finishing: createDefaultFinishingProfile(),
										referencesRightsComplete: true,
										spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
									};
									const provenance: IntakeProvenance = {
										sourceSystem: 'watched-folder',
										externalId: `file-${sourceDigest.slice(0, 40)}`,
										idempotencyKey: `watch-${sourceDigest.slice(0, 40)}`,
										sourceUpdatedAt: new Date(sample.mtimeMs).toISOString(),
										title: sample.name
									};
									return {
										submission,
										provenance,
										specDigest: await fixtureSubmissionDigest(submission)
									};
								})
							);
							const batchDigest = await intakeSha256(items.map((item) => item.provenance));
							const admitted = await admitIntakeBatch({
								batchId: `watch-${watchedBinding.id}-${batchDigest.slice(0, 32)}`,
								items,
								lookup: (jobId) => lease.store.getFixtureGenerationJob(jobId),
								create: ({ jobId, provenance, lineage, index }) => {
									const item = items[index];
									if (!item) throw new Error('watched_folder_batch_index_invalid');
									return lease.store.createFixtureGenerationJob({
										id: jobId,
										projectId: item.submission.projectId,
										briefRevision: item.submission.briefRevision,
										prompt: item.submission.prompt,
										resolution: item.submission.output.resolution,
										aspectRatio: item.submission.output.aspectRatio,
										durationSeconds: item.submission.output.durationSeconds,
										finishing: item.submission.finishing,
										intake: provenance,
										lineage,
										specDigest: item.specDigest,
										submittedBy: watchedBinding.submittedBy,
										authorityDecisionId: watchedBinding.authorityDecisionId
									});
								}
							});
							return {
								created: admitted.receipt.createdCount,
								duplicate: admitted.receipt.duplicateCount
							};
						}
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
