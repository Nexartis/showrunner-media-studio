// SPDX-License-Identifier: MIT
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { BRANDING_RENDER_VERSION } from '../../src/lib/finishing/branding-version';

const available = ['ffmpeg', 'ffprobe'].every(
	(binary) => spawnSync(binary, ['-version'], { stdio: 'ignore' }).status === 0
);

function setupBatch(root: string, count = 1) {
	const source = join(root, 'source.mp4');
	const manifest = join(root, 'manifest.json');
	const results = join(root, 'results.json');
	const entry = { source, title: 'Original', encoder: 'software-h264', renderKey: 'current' };
	const entries = Array.from({ length: count }, (_, index) =>
		index === 0
			? entry
			: { ...entry, source: join(root, 'second.mp4'), title: 'Another title', renderKey: 'next' }
	);
	writeFileSync(manifest, JSON.stringify(entries));
	execFileSync(
		'ffmpeg',
		[
			'-nostdin',
			'-v',
			'error',
			'-f',
			'lavfi',
			'-i',
			'color=s=128x96:r=24:d=0.25',
			'-f',
			'lavfi',
			'-i',
			'anullsrc=r=48000:cl=stereo:d=0.25',
			'-c:v',
			'libx264',
			'-threads',
			'1',
			'-c:a',
			'aac',
			source
		],
		{ stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 }
	);
	const sourceBytes = readFileSync(source);
	for (const next of entries.slice(1)) writeFileSync(next.source, sourceBytes);
	function run(status: number, interrupt = false) {
		const result = spawnSync(
			process.execPath,
			[
				'--import',
				'tsx',
				// Stop after A has been journaled but before B can be written.
				...(interrupt
					? [
							'--import',
							'data:text/javascript,let n=0;console.log=()=>{if(++n===2)process.exit(23)}'
						]
					: []),
				'scripts/brand-showrunner-batch.mjs',
				'--manifest',
				manifest,
				'--out',
				join(root, 'out'),
				'--results',
				results
			],
			{
				env: {
					...process.env,
					MEDIA_STUDIO_FFMPEG_PATH: 'ffmpeg',
					MEDIA_STUDIO_FFPROBE_PATH: 'ffprobe',
					SHOWRUNNER_WATERMARK_LOGO_PATH: '',
					SHOWRUNNER_BRANDING_FONT_PATH: '',
					MEDIA_STUDIO_FFMPEG_THREADS: '1'
				},
				stdio: ['ignore', 'pipe', 'pipe'],
				encoding: 'utf8',
				timeout: 20_000
			}
		);
		expect(result.status, result.stderr).toBe(status);
		return JSON.parse(readFileSync(results, 'utf8'));
	}

	return { source, sourceBytes, manifest, results, entry, run };
}

it.runIf(available)(
	'keeps later receipts pending across repeated interruptions and rechecks their bytes',
	() => {
		const root = mkdtempSync(join(tmpdir(), 'branding-journal-'));
		try {
			const { run } = setupBatch(root, 2);
			const original = run(0);
			const [first, second] = original.results;
			expect(first.outputFile).not.toBe(second.outputFile);
			for (let attempt = 0; attempt < 2; attempt++) {
				const partial = run(23, true);
				expect(partial.ok).toBe(1);
				expect(partial.results).toHaveLength(1);
				expect(partial.results[0].sha256).toBe(first.sha256);
				expect(partial.pending).toHaveLength(1);
				expect(partial.pending[0].outputFile).toBe(second.outputFile);
			}
			const recovered = run(0);
			expect(recovered.ok).toBe(2);
			expect(recovered.pending).toEqual([]);
			expect(recovered.results).toMatchObject([
				{ status: 'already_branded', outputFile: first.outputFile, sha256: first.sha256 },
				{ status: 'already_branded', outputFile: second.outputFile, sha256: second.sha256 }
			]);
			run(23, true);
			writeFileSync(second.outputFile, 'changed');
			const rejected = run(1);
			expect(rejected.ok).toBe(1);
			expect(rejected.results[1].reason).toContain('branding_resume_unverified');
			expect(readFileSync(second.outputFile, 'utf8')).toBe('changed');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000
);

it.runIf(available)(
	'resumes only the current verified batch and preserves rejected files',
	() => {
		const root = mkdtempSync(join(tmpdir(), 'branding-resume-'));
		try {
			const { source, sourceBytes, manifest, results, entry, run } = setupBatch(root);
			const receipt = run(0);
			expect(receipt.renderVersion).toBe(BRANDING_RENDER_VERSION);
			const [branded] = receipt.results;
			expect(branded.status).toBe('branded');
			const output = branded.outputFile;
			const bytes = readFileSync(output);
			expect(run(0).results[0]).toMatchObject({
				status: 'already_branded',
				sha256: branded.sha256
			});
			function reject(prior: object | null) {
				const before = readFileSync(output);
				if (prior) writeFileSync(results, JSON.stringify(prior));
				else rmSync(results);
				expect(run(1).results[0].reason).toContain('branding_resume_unverified');
				expect(readFileSync(output).equals(before)).toBe(true);
			}
			reject(null);
			reject({ ...receipt, renderVersion: 'old' });
			reject({ ...receipt, results: [{ ...branded, renderKey: 'old' }] });
			reject({ ...receipt, results: [{ ...branded, durationSeconds: null }] });
			reject({ ...receipt, results: [{ ...branded, sourceSha256: 'old' }] });
			writeFileSync(manifest, JSON.stringify([{ ...entry, title: 'Updated' }]));
			reject(receipt);
			expect(readFileSync(output).equals(bytes)).toBe(true);
			writeFileSync(manifest, JSON.stringify([entry]));
			writeFileSync(output, bytes.subarray(0, bytes.length - 1));
			reject(receipt);
			expect(readFileSync(source).equals(sourceBytes)).toBe(true);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	},
	60_000
);
