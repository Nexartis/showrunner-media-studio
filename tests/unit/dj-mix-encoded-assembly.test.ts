// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';
import { renderNativeDjMix } from '../../mcp/native-dj-mix-render.ts';

const ffmpegAvailable =
	spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
	spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;
const root = mkdtempSync(join(tmpdir(), 'aimvs-encoded-assembly-'));
const audioPath = join(root, 'programme.wav');
const soundtrackPath = join(root, 'soundtrack.mp4');
const evidencePath = join(root, 'edit-evidence.json');
const redPath = join(root, 'red.mp4');
const bluePath = join(root, 'blue.mp4');

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function run(program: string, args: string[]): string {
	const result = spawnSync(program, args, {
		encoding: 'utf8',
		timeout: 30_000,
		maxBuffer: 4 * 1024 * 1024
	});
	if (result.status !== 0) throw new Error(`${program} fixture failed: ${result.stderr}`);
	return result.stdout;
}

function fileReference(path: string) {
	return { filePath: path, sha256: ffmpegAvailable ? sha256(path) : 'a'.repeat(64) };
}

function draftInput() {
	return {
		schemaVersion: 1,
		state: 'draft',
		title: 'REC004 encoded assembly regression',
		artist: 'DJ Squircle',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'programme',
					...fileReference(audioPath),
					byteLength: ffmpegAvailable ? statSync(audioPath).size : 288044,
					durationSeconds: 1,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'track-one',
				index: 1,
				startSeconds: 0,
				endSeconds: 1,
				title: 'Two authored picture parts',
				artist: 'DJ Squircle'
			}
		],
		branding: { watermark: false },
		output: {
			width: 160,
			height: 90,
			fps: 30,
			encoder: 'software-h264',
			chapters: true
		},
		encodedAssembly: {
			schema: 'aimvs-dj-mix-encoded-assembly/v1',
			parentRevision: { projectId: 'rec004-source', revision: 18, sha256: 'b'.repeat(64) },
			editEvidence: fileReference(evidencePath),
			programAudioSha256: ffmpegAvailable ? sha256(audioPath) : 'a'.repeat(64),
			soundtrack: fileReference(soundtrackPath),
			parts: [
				{ id: 'red', startFrame: 0, endFrame: 15, ...fileReference(redPath) },
				{ id: 'blue', startFrame: 15, endFrame: 30, ...fileReference(bluePath) }
			],
			frameCount: 30,
			fps: 30,
			title: 'REC004 regression candidate'
		}
	};
}

beforeAll(() => {
	writeFileSync(evidencePath, JSON.stringify({ schema: 'fixture-edit/v1', joins: [15] }));
	if (!ffmpegAvailable) return;
	run('ffmpeg', [
		'-v',
		'error',
		'-nostdin',
		'-f',
		'lavfi',
		'-i',
		'sine=frequency=440:sample_rate=48000:duration=1',
		'-ac',
		'2',
		'-c:a',
		'pcm_s24le',
		audioPath
	]);
	for (const [path, color] of [
		[redPath, 'red'],
		[bluePath, 'blue']
	]) {
		run('ffmpeg', [
			'-v',
			'error',
			'-nostdin',
			'-f',
			'lavfi',
			'-i',
			`color=c=${color}:s=160x90:r=30:d=0.5`,
			'-an',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-video_track_timescale',
			'30000',
			path
		]);
	}
	const metadataPath = join(root, 'chapters.ffmeta');
	writeFileSync(
		metadataPath,
		[
			';FFMETADATA1',
			'[CHAPTER]',
			'TIMEBASE=1/1000',
			'START=0',
			'END=500',
			'title=Opening',
			'[CHAPTER]',
			'TIMEBASE=1/1000',
			'START=500',
			'END=1000',
			'title=Closing',
			''
		].join('\n')
	);
	run('ffmpeg', [
		'-v',
		'error',
		'-nostdin',
		'-f',
		'lavfi',
		'-i',
		'color=c=black:s=160x90:r=30:d=1',
		'-i',
		audioPath,
		'-f',
		'ffmetadata',
		'-i',
		metadataPath,
		'-map',
		'0:v:0',
		'-map',
		'1:a:0',
		'-map_metadata',
		'2',
		'-map_chapters',
		'2',
		'-c:v',
		'libx264',
		'-pix_fmt',
		'yuv420p',
		'-c:a',
		'aac',
		'-video_track_timescale',
		'30000',
		soundtrackPath
	]);
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('encoded DJ mix assembly schema', () => {
	it('retains the source project and authored edit in a saved draft and render plan', () => {
		const draft = djMixDraftSchema.parse(draftInput());
		const sourceRevision = { projectId: 'rec004-replay', revision: 1, sha256: 'c'.repeat(64) };
		const plan = compileDjMixRenderPlan(draft, { sourceRevision });
		expect(draft.encodedAssembly?.schema).toBe('aimvs-dj-mix-encoded-assembly/v1');
		expect(plan.encodedAssembly).toEqual(draft.encodedAssembly);
		expect(plan.sourceRevision).toEqual(sourceRevision);
	});

	it.each(['gap', 'overlap', 'incomplete', 'one-part'])(
		'refuses an %s assembly before rendering',
		(problem) => {
			const input = draftInput();
			if (problem === 'gap') input.encodedAssembly.parts[1].startFrame = 16;
			if (problem === 'overlap') input.encodedAssembly.parts[1].startFrame = 14;
			if (problem === 'incomplete') input.encodedAssembly.parts[1].endFrame = 29;
			if (problem === 'one-part')
				input.encodedAssembly.parts = input.encodedAssembly.parts.slice(0, 1);
			expect(djMixDraftSchema.safeParse(input).success).toBe(false);
		}
	);
});

describe.skipIf(!ffmpegAvailable)('encoded DJ mix assembly native entry point', () => {
	it('replays picture parts and donor audio/chapters, then refuses changed evidence', async () => {
		const draft = djMixDraftSchema.parse(draftInput());
		const plan = compileDjMixRenderPlan(draft, {
			mixId: 'encoded-assembly-regression',
			sourceRevision: { projectId: 'rec004-replay', revision: 1, sha256: 'c'.repeat(64) }
		});
		const options = {
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [root],
			fontFile: join(process.cwd(), 'static/fonts/inter-700-normal.ttf'),
			timeoutMs: 60000
		};
		const artifact = await renderNativeDjMix(plan, options);
		const probe = JSON.parse(
			run('ffprobe', [
				'-v',
				'error',
				'-show_streams',
				'-show_chapters',
				'-show_format',
				'-of',
				'json',
				artifact.outputPath
			])
		);
		const video = probe.streams.find(
			(stream: { codec_type: string }) => stream.codec_type === 'video'
		);
		expect(Number(video.nb_frames)).toBe(30);
		expect(video.r_frame_rate).toBe('30/1');
		expect(Number(probe.format.duration)).toBeCloseTo(1, 5);
		expect(
			probe.chapters.map((chapter: { tags: { title: string } }) => chapter.tags.title)
		).toEqual(['Opening', 'Closing']);
		const frameHash = (path: string, frame: number) =>
			run('ffmpeg', [
				'-v',
				'error',
				'-nostdin',
				'-i',
				path,
				'-an',
				'-vf',
				`select=eq(n\\,${frame})`,
				'-frames:v',
				'1',
				'-f',
				'md5',
				'-'
			]).trim();
		expect(frameHash(artifact.outputPath, 0)).toBe(frameHash(redPath, 0));
		expect(frameHash(artifact.outputPath, 15)).toBe(frameHash(bluePath, 0));
		const audioPackets = (path: string) =>
			JSON.parse(
				run('ffprobe', [
					'-v',
					'error',
					'-select_streams',
					'a:0',
					'-show_packets',
					'-show_data_hash',
					'sha256',
					'-show_entries',
					'packet=pts,dts,duration,data_hash',
					'-of',
					'json',
					path
				])
			).packets;
		expect(audioPackets(artifact.outputPath)).toEqual(audioPackets(soundtrackPath));
		const replay = await renderNativeDjMix(plan, options);
		expect(replay.sha256).toBe(artifact.sha256);
		expect(replay.outputPath).toBe(artifact.outputPath);
		writeFileSync(evidencePath, JSON.stringify({ schema: 'fixture-edit/v1', joins: [14] }));
		await expect(renderNativeDjMix(plan, options)).rejects.toThrow();
	}, 60000);
});
