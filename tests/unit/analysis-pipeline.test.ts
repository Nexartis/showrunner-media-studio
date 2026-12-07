// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { createLocalClassifier, type SafetyClassifier } from '../../src/lib/server/analysis/safety.ts';
import {
	analyzeClip,
	readOrAnalyzeClip
} from '../../src/lib/server/analysis/pipeline.ts';
import { analysisRecordPath } from '../../src/lib/server/analysis/record-store.ts';
import type { CommandRunner } from '../../src/lib/server/analysis/technical.ts';

const SHA = 'a'.repeat(64);

function fakeRunner(): CommandRunner {
	return async (command, args) => {
		if (command === 'ffprobe') {
			return {
				stdout: JSON.stringify({
					streams: [
						{
							codec_type: 'video',
							codec_name: 'h264',
							width: 1280,
							height: 720,
							r_frame_rate: '30/1',
							avg_frame_rate: '30/1'
						},
						{ codec_type: 'audio', codec_name: 'aac', channels: 2 }
					],
					format: { duration: '60.000000' }
				}),
				stderr: ''
			};
		}
		if (command === 'ffmpeg') {
			const output = args[args.length - 1];
			if (output.endsWith('.jpg')) {
				mkdirSync(dirname(output), { recursive: true });
				writeFileSync(output, 'frame');
				return { stdout: '', stderr: '' };
			}
			return { stdout: '', stderr: 'black_start:0 black_end:1 black_duration:1.000000' };
		}
		throw new Error(`unexpected_command:${command}`);
	};
}

function localClassifier(nsfw: number): SafetyClassifier {
	return createLocalClassifier({
		loadClassifier: async () => async () => [
			{ label: 'normal', score: 1 - nsfw },
			{ label: 'nsfw', score: nsfw }
		]
	});
}

describe('per-clip analysis pipeline', () => {
	let root: string;
	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'analysis-pipeline-'));
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it('records technical + safety evidence keyed by the content digest', async () => {
		const record = await analyzeClip({
			path: '/media/clip.mp4',
			sha256: SHA,
			classifier: localClassifier(0.001),
			artifactRoot: root,
			run: fakeRunner(),
			now: () => new Date('2026-11-26T00:00:00.000Z')
		});
		expect(record.technical).toMatchObject({
			durationSeconds: 60,
			width: 1280,
			height: 720,
			fps: 30,
			videoCodec: 'h264',
			audioCodec: 'aac'
		});
		expect(record.technical.blackFrames).toBeUndefined();
		expect(record.safety.status).toBe('clear');
		expect(record.analyzedAt).toBe('2026-11-26T00:00:00.000Z');
		const path = analysisRecordPath(root, SHA);
		expect(existsSync(path)).toBe(true);
		expect(JSON.parse(readFileSync(path, 'utf8')).sha256).toBe(SHA);
		const frameDir = join(root, 'analysis', 'frames', SHA);
		expect(existsSync(join(frameDir, 'frame-1.jpg'))).toBe(true);
		expect(existsSync(join(frameDir, 'frame-3.jpg'))).toBe(true);
	});

	it('stores a blocked verdict instead of coercing it to clear', async () => {
		const record = await analyzeClip({
			path: '/media/clip.mp4',
			sha256: SHA,
			classifier: localClassifier(0.98),
			artifactRoot: root,
			run: fakeRunner()
		});
		expect(record.safety.status).toBe('blocked');
	});

	it('reuses a cached verdict by digest without re-running the model', async () => {
		await analyzeClip({
			path: '/media/clip.mp4',
			sha256: SHA,
			classifier: localClassifier(0.001),
			artifactRoot: root,
			run: fakeRunner()
		});
		const exploding: SafetyClassifier = {
			classify: async () => {
				throw new Error('model_should_not_run');
			}
		};
		const { record, cached } = await readOrAnalyzeClip({
			path: '/media/clip.mp4',
			sha256: SHA,
			classifier: exploding,
			artifactRoot: root,
			run: fakeRunner()
		});
		expect(cached).toBe(true);
		expect(record.safety.status).toBe('clear');
	});

	it('refuses an invalid digest instead of writing an unkeyed record', async () => {
		await expect(
			analyzeClip({
				path: '/media/clip.mp4',
				sha256: 'not-a-digest',
				classifier: localClassifier(0.1),
				artifactRoot: root,
				run: fakeRunner()
			})
		).rejects.toThrow('analysis_clip_sha_invalid');
	});
});
