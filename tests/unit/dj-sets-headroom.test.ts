// SPDX-License-Identifier: MIT
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, it } from 'vitest';
import { readSavedProduction } from '../../scripts/dj-sets-production-gate.mts';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const mediaAvailable = ['ffmpeg', 'ffprobe'].every(
	(bin) => spawnSync(bin, ['-version'], { stdio: 'ignore' }).status === 0
);

it.skipIf(!mediaAvailable).each([false, true])(
	'keeps over-range samples intact until broadcast mastering, crossfade = %s',
	async (crossfade) => {
		const out = await mkdtemp(join(tmpdir(), 'dj-sets-headroom-'));
		try {
			const source = join(out, 'tone.mkv');
			const comp = join(out, 'comp-01');
			const pcm = join(comp, 'programme-audio.wav');
			const record = join(comp, 'compilation.json');
			// The 1.25 peak must survive both segment rendering and assembly without flattening.
			execFileSync('ffmpeg', [
				'-nostdin',
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'color=c=blue:s=160x90:r=30:d=3',
				'-f',
				'lavfi',
				'-i',
				crossfade
					? 'aevalsrc=1.25*sin(2*PI*1000*t):s=48000:d=3'
					: 'aevalsrc=(0.25+between(t\\,1\\,1.05))*sin(2*PI*1000*t):s=48000:d=3',
				'-af',
				'pan=stereo|c0=c0|c1=c0',
				'-c:v',
				'libx264',
				'-threads',
				'1',
				'-c:a',
				'pcm_f32le',
				source
			]);
			const sha256 = createHash('sha256')
				.update(await readFile(source))
				.digest('hex');
			const clip = { id: source, kind: 'clip' };
			const items = crossfade
				? [
						{
							...clip,
							transitionToNext: {
								templateId: 'standard_broadcast',
								visualEffect: 'fade',
								effectDurationSeconds: 0.5,
								audioCurve: 'qsin'
							}
						},
						clip
					]
				: [clip];
			await writeFile(
				join(out, 'catalog-v2.json'),
				JSON.stringify({
					schema: 'aimvs-catalog/v1',
					items: [{ ...clip, path: source, name: basename(source), sha256, durationSeconds: 3 }]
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
							name: 'Tone',
							clipIds: items.map((i) => i.id),
							items,
							explicitStationCues: true
						}
					]
				})
			);
			const { plan } = (await readSavedProduction(out)).requirePlan('comp-01');
			const run = (script: string) =>
				spawnSync(
					process.execPath,
					[
						'--import',
						'tsx',
						'scripts/' + script + '.mts',
						'--comp',
						'comp-01',
						'--plan-digest',
						plan.digest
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
			const result = run('dj-sets-render-state');
			expect(result.status, result.stderr).toBe(0);
			const receipt = JSON.parse(await readFile(record, 'utf8'));
			expect(receipt).toMatchObject({
				hasVisualXfade: crossfade,
				pcm: { version: 2, format: 'pcm_f32le', samples: (crossfade ? 5.5 : 3) * 48000 }
			});
			const data = execFileSync(
				'ffmpeg',
				['-nostdin', '-v', 'error', '-i', pcm, '-map', '0:a:0', '-f', 'f32le', '-'],
				{ maxBuffer: 4 * 1024 ** 2 }
			);
			// One second in, well clear of ramps and overlap.
			expect(data.readFloatLE((48000 + 12) * 8)).toBeCloseTo(1.25, 4);
			const report = async () =>
				JSON.parse(await readFile(join(out, 'mastering-report-broadcast-comp-01.json'), 'utf8'))
					.comps[0];
			const master = run('dj-sets-master');
			expect(master.status, master.stderr).toBe(0);
			const actual = await report();
			expect(actual.pcmSource).toBe('pcm_f32le');
			expect(actual.measured_in_tp).toBeGreaterThan(1.8);
			expect(crossfade ? actual.preGainDb < 0 : actual.preGainDb === 0).toBe(true);
			expect(actual.verified_tp).toBeLessThanOrEqual(-2);
			expect(Math.abs(actual.verified_i + 23)).toBeLessThanOrEqual(0.5);
			if (!crossfade) {
				// An older receipt can only load its own matching 24-bit audio.
				delete receipt.pcm.version;
				receipt.pcm.format = 'pcm_s24le';
				await writeFile(record, JSON.stringify(receipt));
				expect(run('dj-sets-master').stderr).toContain('master_pcm_clock_mismatch');
				const legacy = join(comp, 'legacy.wav');
				execFileSync('ffmpeg', [
					'-nostdin',
					'-v',
					'error',
					'-i',
					pcm,
					'-af',
					'volume=-6dB',
					'-c:a',
					'pcm_s24le',
					legacy
				]);
				await writeFile(pcm, await readFile(legacy));
				const info = await stat(pcm);
				receipt.pcm.bytes = info.size;
				receipt.pcm.mtimeMs = info.mtimeMs;
				await writeFile(record, JSON.stringify(receipt));
				const old = run('dj-sets-master');
				expect(old.status, old.stderr).toBe(0);
				expect((await report()).pcmSource).toBe('pcm_s24le');
			}
		} finally {
			await rm(out, { recursive: true, force: true });
		}
	},
	30_000
);
