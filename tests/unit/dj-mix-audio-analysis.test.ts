// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	analyzeLocalAudio,
	audioAnalysisPath,
	readAudioAnalysis,
	readCachedAudioAnalysisForSource
} from '../../src/lib/server/audio-analysis/service.ts';
const available = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
describe.skipIf(!available)('actual PCM analysis custody', () => {
	it('measures a real WAV, replays its cache and refuses changed source or analysis bytes', async () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-analysis-'));
		try {
			const source = join(root, 'source.wav');
			const result = spawnSync('ffmpeg', [
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'sine=frequency=70:duration=1',
				'-y',
				source
			]);
			expect(result.status).toBe(0);
			const hash = createHash('sha256').update(readFileSync(source)).digest('hex');
			const input = {
				sourcePath: source,
				sourceSha256: hash,
				sourceRoots: [root],
				artifactRoot: root
			};
			expect(await readCachedAudioAnalysisForSource({ ...input, durationSeconds: 1 })).toBeNull();
			const first = await analyzeLocalAudio(input);
			expect(await readCachedAudioAnalysisForSource({ ...input, durationSeconds: 1 })).toEqual(
				first
			);
			await expect(
				readCachedAudioAnalysisForSource({ ...input, durationSeconds: 2 })
			).rejects.toThrow('audio_analysis_source_clock_mismatch');
			expect(first.durationSeconds).toBeCloseTo(1, 2);
			expect(first.frames[5].rms).toBeGreaterThan(0);
			expect(await analyzeLocalAudio(input)).toEqual(first);
			const path = audioAnalysisPath(root, first.id);
			const changed = { ...first, sourceSha256: 'd'.repeat(64) };
			writeFileSync(path, JSON.stringify(changed));
			expect(() => readAudioAnalysis(root, first.id)).toThrow('audio_analysis_integrity_mismatch');
			writeFileSync(source, 'changed');
			await expect(
				readCachedAudioAnalysisForSource({ ...input, durationSeconds: 1 })
			).rejects.toThrow('audio_analysis_source_hash_mismatch');
			await expect(analyzeLocalAudio(input)).rejects.toThrow('audio_analysis_source_hash_mismatch');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
