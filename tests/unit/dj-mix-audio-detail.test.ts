// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, it, expect, afterAll } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, rmSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { analyzeLocalAudioDetail } from '../../src/lib/server/audio-analysis/detail.ts';
import { validateAudioDetail } from '../../src/lib/dj-mix/audio-detail.ts';

const ffmpeg = process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg';
const root = mkdtempSync(join(tmpdir(), 'aimvs-detail-'));
let serial = 0;
function fixture() {
	const dir = join(root, String(serial++));
	mkdirSync(dir);
	const sourcePath = join(dir, 'source.wav');
	const run = spawnSync(ffmpeg, [
		'-v',
		'error',
		'-f',
		'lavfi',
		'-i',
		'sine=frequency=440:sample_rate=8000',
		'-t',
		'0.4',
		'-c:a',
		'pcm_s16le',
		sourcePath
	]);
	if (run.status !== 0) throw new Error('ffmpeg_fixture_failed');
	return {
		sourcePath,
		sourceSha256: createHash('sha256').update(readFileSync(sourcePath)).digest('hex'),
		sourceRoots: [dir],
		artifactRoot: dir,
		startSeconds: 0.05,
		endSeconds: 0.25,
		ffmpegPath: ffmpeg
	};
}
function fake(dir: string, contents: string) {
	const path = join(dir, `fake-${serial++}.mjs`);
	writeFileSync(path, '#!/usr/bin/env node\n' + contents, { mode: 0o700 });
	return path;
}
afterAll(() => rmSync(root, { recursive: true, force: true }));
describe('source-bound detailed audio windows', () => {
	it('measures absolute ten-millisecond windows and reuses an integrity-checked cache', async () => {
		const input = fixture(),
			d = await analyzeLocalAudioDetail(input);
		expect(d.frames).toHaveLength(20);
		expect(d.waveform).toHaveLength(20);
		expect(d).toMatchObject({
			startSample: 400,
			endSample: 2000,
			startSeconds: 0.05,
			endSeconds: 0.25,
			durationSeconds: 0.2,
			sampleRate: 8000,
			hopSeconds: 0.01,
			sourceSha256: input.sourceSha256
		});
		expect(d.frames[0].timeSeconds).toBe(0.05);
		expect(d.frames[19].timeSeconds).toBe(0.24);
		expect(d.frames.some((f) => f.rms > 0)).toBe(true);
		validateAudioDetail(d);
		expect(await analyzeLocalAudioDetail({ ...input, ffmpegPath: '/missing-ffmpeg' })).toEqual(d);
		expect((await analyzeLocalAudioDetail({ ...input, startSeconds: 0.06 })).id).not.toBe(d.id);
		const path = join(input.artifactRoot, 'audio-analysis', 'detail', d.id + '.json');
		const tampered = structuredClone(d);
		tampered.frames[0].rms = 0.5;
		writeFileSync(path, JSON.stringify(tampered));
		await expect(analyzeLocalAudioDetail(input)).rejects.toThrow('integrity');
	});
	it('reports actual EOF rather than inventing samples through the requested end', async () => {
		const input = fixture(),
			d = await analyzeLocalAudioDetail({ ...input, startSeconds: 0.35, endSeconds: 0.5 });
		expect(d.endSeconds).toBe(0.4);
		expect(d.endSample).toBe(3200);
		expect(d.frames).toHaveLength(5);
	});
	it('rejects nonfinite, empty, excessive and backwards ranges before executing', async () => {
		const input = fixture();
		for (const [startSeconds, endSeconds] of [
			[NaN, 1],
			[0, Infinity],
			[-1, 1],
			[1, 0],
			[0, 120.1],
			[0, 0.00001]
		])
			await expect(analyzeLocalAudioDetail({ ...input, startSeconds, endSeconds })).rejects.toThrow(
				'range'
			);
	});
	it('refuses source hash changes and root escapes', async () => {
		const input = fixture();
		await expect(
			analyzeLocalAudioDetail({ ...input, sourceSha256: 'a'.repeat(64) })
		).rejects.toThrow('hash_mismatch');
		await expect(
			analyzeLocalAudioDetail({ ...input, sourceRoots: [join(root, 'unrelated')] })
		).rejects.toThrow('source_refused');
		const ffmpegPath = fake(
			input.artifactRoot,
			`import {writeFileSync} from 'node:fs';writeFileSync(${JSON.stringify(input.sourcePath)},'changed');process.stdout.write(Buffer.alloc(320));`
		);
		await expect(
			analyzeLocalAudioDetail({ ...input, startSeconds: 0, endSeconds: 0.01, ffmpegPath })
		).rejects.toThrow('hash_mismatch');
	});
	it('rejects nonfinite payloads and invalid absolute times', async () => {
		const d = await analyzeLocalAudioDetail(fixture());
		for (const change of ['rms', 'timeSeconds'] as const) {
			const invalid = structuredClone(d);
			invalid.frames[0][change] = NaN;
			expect(() => validateAudioDetail(invalid)).toThrow();
		}
		const invalid = structuredClone(d);
		invalid.waveform[0] = [1, -1];
		expect(() => validateAudioDetail(invalid)).toThrow();
	});
	it('bounds child output and execution time without caching failed measurements', async () => {
		const input = fixture();
		await expect(
			analyzeLocalAudioDetail({
				...input,
				startSeconds: 0,
				endSeconds: 0.01,
				ffmpegPath: fake(input.artifactRoot, 'process.stdout.write(Buffer.alloc(640));')
			})
		).rejects.toThrow('output_limit');
		await expect(
			analyzeLocalAudioDetail({
				...input,
				timeoutMs: 20,
				ffmpegPath: fake(input.artifactRoot, 'setTimeout(()=>{},10000);')
			})
		).rejects.toThrow('timeout');
	});
});
