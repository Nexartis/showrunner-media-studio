// SPDX-License-Identifier: MIT
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { readSavedProduction } from '../../scripts/dj-sets-production-gate.mts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffprobeAvailable = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

it.skipIf(!ffmpegAvailable || !ffprobeAvailable)(
	'exits successfully after committing a silent fixture render, then refuses to master silence',
	async () => {
		const out = await mkdtemp(join(tmpdir(), 'dj-sets-render-cli-'));
		try {
			const source = join(out, 'fixture.mp4');
			execFileSync('ffmpeg', [
				'-nostdin',
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'color=c=blue:s=160x90:r=12:d=2',
				'-f',
				'lavfi',
				'-i',
				'anullsrc=r=48000:cl=stereo',
				'-t',
				'2',
				'-c:v',
				'libx264',
				'-c:a',
				'aac',
				source
			]);
			await writeFile(
				join(out, 'catalog-v2.json'),
				JSON.stringify({
					schema: 'aimvs-catalog/v1',
					items: [
						{ id: source, path: source, name: 'fixture.mp4', kind: 'clip', durationSeconds: 2 }
					]
				})
			);
			await writeFile(
				join(out, 'state-v2.json'),
				JSON.stringify({
					schema: 'aimvs-editor-state/v1',
					revision: 1,
					comps: [
						{
							id: 'comp-01',
							name: 'Fixture',
							clipIds: [source],
							items: [{ id: source, kind: 'clip' }],
							explicitStationCues: true
						}
					]
				})
			);
			const { plan } = (await readSavedProduction(out)).requirePlan('comp-01');
			const run = (script: string, args: string[] = []) =>
				spawnSync(
					process.execPath,
					[
						'--import',
						'tsx',
						script,
						'--comp',
						'comp-01',
						'--revision',
						'1',
						'--plan-digest',
						plan.digest,
						...args
					],
					{
						cwd: repo,
						encoding: 'utf8',
						env: {
							PATH: process.env.PATH,
							TMPDIR: out,
							DJ_SETS_OUT: out,
							DJ_SETS_WIDTH: '160',
							DJ_SETS_HEIGHT: '90',
							DJ_SETS_VIDEO_ENCODER: 'libx264'
						}
					}
				);

			const render = run('scripts/dj-sets-render-state.mts');
			expect(render.status, render.stderr).toBe(0);
			expect(render.stdout).toContain(
				`rendered dj-sets-comp-01-v2.mp4 frames=60 target=60 exact=true digest=${plan.digest}`
			);
			const comp = join(out, 'comp-01');
			const evidence = await readFile(join(comp, 'compilation.json'), 'utf8');
			expect(JSON.parse(evidence)).toMatchObject({
				planDigest: plan.digest,
				targetFrames: 60,
				totalFrames: 60
			});
			const before = await readdir(comp);

			const master = run('scripts/dj-sets-master.mts', ['--target', 'broadcast']);
			expect(master.status).toBe(1);
			expect(master.stderr).toContain('master_loudness_unmeasurable');
			expect(await readdir(comp)).toEqual(before);
			expect(await readFile(join(comp, 'compilation.json'), 'utf8')).toBe(evidence);
			expect(await readdir(out)).not.toContain('mastering-report-broadcast-comp-01.json');
		} finally {
			await rm(out, { recursive: true, force: true });
		}
	},
	30_000
);
