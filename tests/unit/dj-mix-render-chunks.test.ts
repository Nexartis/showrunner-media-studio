// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
	finalizeChunkedRender,
	prepareChunkedRender
} from '../../mcp/dj-mix-render-chunks.ts';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;

function makeSegment(path: string, seconds: number): void {
	const result = spawnSync('ffmpeg', [
		'-nostdin',
		'-hide_banner',
		'-loglevel',
		'error',
		'-y',
		'-f',
		'lavfi',
		'-i',
		`testsrc=size=64x64:rate=10:duration=${seconds}`,
		'-f',
		'lavfi',
		'-i',
		`sine=frequency=440:sample_rate=48000:duration=${seconds}`,
		'-map',
		'0:v',
		'-map',
		'1:a',
		'-c:v',
		'libx264',
		'-preset',
		'ultrafast',
		'-pix_fmt',
		'yuv420p',
		'-c:a',
		'aac',
		path
	]);
	if (result.status !== 0) throw new Error(`segment_fixture_failed:${result.stderr}`);
}

describe.skipIf(!ffmpegAvailable)('chunked render orchestration', () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'dj-chunks-'));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('starts a fresh render at chunk 0 and plans frame-exact boundaries', async () => {
		const prep = await prepareChunkedRender({
			artifactRoot: root,
			renderId: 'fresh',
			durationSeconds: 10,
			fps: 10,
			chunkSeconds: 2,
			ffprobePath: 'ffprobe'
		});
		expect(prep.startIndex).toBe(0);
		expect(prep.resumeSeconds).toBe(0);
		expect(prep.chunkCount).toBe(5);
		expect(prep.remainingSeconds).toBe(10);
		expect(prep.complete).toBe(false);
		expect(prep.segmentPattern.endsWith('chunk-%05d.mp4')).toBe(true);
	});

	it('resumes after a completed segment and discards an unreadable partial', async () => {
		const prep = await prepareChunkedRender({
			artifactRoot: root,
			renderId: 'resume',
			durationSeconds: 6,
			fps: 10,
			chunkSeconds: 2,
			ffprobePath: 'ffprobe'
		});
		makeSegment(join(prep.dir, 'chunk-00000.mp4'), 1);
		writeFileSync(join(prep.dir, 'chunk-00001.mp4'), 'killed-mid-segment');
		const resumed = await prepareChunkedRender({
			artifactRoot: root,
			renderId: 'resume',
			durationSeconds: 6,
			fps: 10,
			chunkSeconds: 2,
			ffprobePath: 'ffprobe'
		});
		expect(resumed.startIndex).toBe(1);
		expect(resumed.resumeSeconds).toBeCloseTo(1, 1);
		expect(resumed.remainingSeconds).toBeCloseTo(5, 1);
		expect(existsSync(join(resumed.dir, 'chunk-00001.mp4'))).toBe(false);
	});

	it('ignores state from a different render identity', async () => {
		const first = await prepareChunkedRender({
			artifactRoot: root,
			renderId: 'identity-a',
			durationSeconds: 6,
			fps: 10,
			chunkSeconds: 2,
			ffprobePath: 'ffprobe'
		});
		makeSegment(join(first.dir, 'chunk-00000.mp4'), 1);
		const second = await prepareChunkedRender({
			artifactRoot: root,
			renderId: 'identity-b',
			durationSeconds: 6,
			fps: 10,
			chunkSeconds: 2,
			ffprobePath: 'ffprobe'
		});
		expect(second.startIndex).toBe(0);
		expect(second.dir).not.toBe(first.dir);
	});

	it('concat-copies every segment and refuses a gapped sequence', async () => {
		const prep = await prepareChunkedRender({
			artifactRoot: root,
			renderId: 'concat',
			durationSeconds: 4,
			fps: 10,
			chunkSeconds: 2,
			ffprobePath: 'ffprobe'
		});
		makeSegment(join(prep.dir, 'chunk-00000.mp4'), 1);
		makeSegment(join(prep.dir, 'chunk-00001.mp4'), 1);
		const output = join(root, 'final.mp4');
		const result = await finalizeChunkedRender({
			dir: prep.dir,
			ffmpegPath: 'ffmpeg',
			ffprobePath: 'ffprobe',
			outputPath: output,
			timeoutMs: 60_000
		});
		expect(result.segmentCount).toBe(2);
		expect(result.measuredSeconds).toBeCloseTo(2, 0);
		expect(existsSync(output)).toBe(true);
		// A gap (0 present, 1 missing, 2 present) must refuse, never concat a hole.
		rmSync(join(prep.dir, 'chunk-00001.mp4'));
		makeSegment(join(prep.dir, 'chunk-00002.mp4'), 1);
		await expect(
			finalizeChunkedRender({
				dir: prep.dir,
				ffmpegPath: 'ffmpeg',
				ffprobePath: 'ffprobe',
				outputPath: join(root, 'gapped.mp4'),
				timeoutMs: 60_000
			})
		).rejects.toMatchObject({ code: 'render_chunk_segments_gapped' });
		expect(existsSync(join(root, 'gapped.mp4'))).toBe(false);
	});
});
