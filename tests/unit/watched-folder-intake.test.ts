// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	createWatchedFolderSupervisor,
	scanWatchedFolder
} from '../../src/lib/server/intake/watched-folder-node.ts';
import { admitWatchedFolderSources } from '../../src/lib/server/intake/source-media-node.ts';
import { createLocalSqliteControlPlaneStore } from '../../src/lib/server/local-sqlite/node.ts';

const roots: string[] = [];
const stores: ReturnType<typeof createLocalSqliteControlPlaneStore>[] = [];
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;

afterEach(() => {
	for (const store of stores.splice(0)) store.close();
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function renderWatchSource(path: string): void {
	const result = spawnSync(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			'color=c=purple:size=320x180:rate=12:duration=8',
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=330:sample_rate=48000:duration=8',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-shortest',
			'-movflags',
			'+faststart',
			'-threads',
			'1',
			'-y',
			path
		],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`watch_source_render_failed:${result.stderr}`);
}

describe('watched-folder intake', () => {
	it.skipIf(!ffmpegAvailable)(
		'binds the actual stable file bytes to immutable raw custody',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-watch-source-'));
			roots.push(root);
			const inbox = join(root, 'inbox');
			mkdirSync(inbox);
			const sourcePath = join(inbox, 'ready.mp4');
			renderWatchSource(sourcePath);
			const expectedSha256 = createHash('sha256').update(readFileSync(sourcePath)).digest('hex');
			const store = createLocalSqliteControlPlaneStore({
				path: join(root, 'control-plane.db'),
				artifactRoot: join(root, 'artifacts'),
				sourceRoots: [inbox]
			});
			stores.push(store);
			const binding = {
				id: 'showrunner-inbox',
				path: inbox,
				projectId: 'watched-source-project',
				promptTemplate: 'Finish the rights-cleared source file {filename} as a channel ident.',
				briefRevision: 1,
				durationSeconds: 8,
				submittedBy: 'local-sidecar-operator',
				authorityDecisionId: 'decision-watch-source-test'
			};
			const supervisor = createWatchedFolderSupervisor({
				bindingId: binding.id,
				path: inbox,
				onStable: (samples) => admitWatchedFolderSources({ store, binding, samples })
			});

			expect(await supervisor.scanOnce()).toMatchObject({ baseline: true, stable: 0 });
			expect(await supervisor.scanOnce()).toMatchObject({ stable: 1, enqueued: 1 });
			const [job] = store.listFixtureGenerationJobs();
			expect(job?.rawArtifact?.sha256).toBe(expectedSha256);
			expect(job?.intake).toMatchObject({
				sourceSystem: 'watched-folder',
				sourceSha256: expectedSha256,
				sourceFileName: 'ready.mp4'
			});
			expect(createHash('sha256').update(readFileSync(sourcePath)).digest('hex')).toBe(
				expectedSha256
			);
		},
		30_000
	);

	it('admits only top-level stable video files once and never mutates source bytes', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-watch-'));
		roots.push(root);
		writeFileSync(join(root, 'ready.mp4'), 'immutable-video');
		writeFileSync(join(root, '.hidden.mov'), 'hidden');
		writeFileSync(join(root, 'notes.txt'), 'not-video');
		mkdirSync(join(root, 'nested'));
		writeFileSync(join(root, 'nested', 'nested.mp4'), 'nested-video');
		const admitted: string[][] = [];
		const supervisor = createWatchedFolderSupervisor({
			bindingId: 'showrunner-inbox',
			path: root,
			onStable: async (samples) => {
				admitted.push(samples.map((sample) => sample.name));
				return { created: samples.length, duplicate: 0 };
			}
		});

		expect(await scanWatchedFolder(root)).toHaveLength(1);
		expect(await supervisor.scanOnce()).toMatchObject({ baseline: true, stable: 0 });
		expect(await supervisor.scanOnce()).toMatchObject({ baseline: false, stable: 1, enqueued: 1 });
		expect(await supervisor.scanOnce()).toMatchObject({ baseline: false, stable: 0, enqueued: 0 });
		expect(admitted).toEqual([['ready.mp4']]);
		expect(readFileSync(join(root, 'ready.mp4'), 'utf8')).toBe('immutable-video');
	});

	it('waits for a growing file to settle across two consecutive scans', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-watch-growing-'));
		roots.push(root);
		writeFileSync(join(root, 'growing.mov'), 'one');
		let admitted = 0;
		const supervisor = createWatchedFolderSupervisor({
			bindingId: 'growing-inbox',
			path: root,
			onStable: async (samples) => {
				admitted += samples.length;
				return { created: samples.length, duplicate: 0 };
			}
		});

		await supervisor.scanOnce();
		writeFileSync(join(root, 'growing.mov'), 'one-two-three');
		expect(await supervisor.scanOnce()).toMatchObject({ stable: 0 });
		expect(await supervisor.scanOnce()).toMatchObject({ stable: 1, enqueued: 1 });
		expect(admitted).toBe(1);
	});
});
