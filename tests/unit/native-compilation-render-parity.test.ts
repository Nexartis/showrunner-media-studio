// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import type { MediaCompilationRenderPlan } from '../../mcp/media-studio.ts';
import { createNativeCompilationRenderPort } from '../../mcp/native-compilation-render.ts';

const ffmpegAvailable = spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0;
const ffprobeAvailable = spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempRoot(): string {
	const root = mkdtempSync(join(tmpdir(), 'media-studio-compilation-parity-'));
	roots.push(root);
	return root;
}

function renderSource(path: string, color: string, frequency: number): void {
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
			`color=c=${color}:size=320x180:rate=12:duration=1`,
			'-f',
			'lavfi',
			'-i',
			`sine=frequency=${frequency}:sample_rate=44100:duration=1`,
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-shortest',
			'-threads',
			'1',
			'-y',
			path
		],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`source_render_failed:${result.stderr}`);
}

interface ProbedStream {
	codec_type: string;
	sample_rate?: string;
}

function probe(path: string): ProbedStream[] {
	const result = spawnSync(
		'ffprobe',
		['-v', 'error', '-show_entries', 'stream=codec_type,sample_rate', '-of', 'json', path],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) throw new Error(`probe_failed:${result.stderr}`);
	return (JSON.parse(result.stdout) as { streams: ProbedStream[] }).streams;
}

function singleSegmentPlan(root: string): MediaCompilationRenderPlan {
	return {
		compilationId: `media-compilation-${'e'.repeat(32)}`,
		projectId: 'project-parity',
		title: 'Parity single cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0,
		totalDurationSeconds: 1,
		loudnessNormalize: true,
		targetLufs: -14,
		targetStandard: 'streaming',
		segments: [
			{
				index: 0,
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				filePath: join(root, 'one.mp4'),
				startTime: 0,
				endTime: 1,
				durationSeconds: 1
			}
		]
	};
}

function twoSegmentPlan(root: string): MediaCompilationRenderPlan {
	return {
		compilationId: `media-compilation-${'f'.repeat(32)}`,
		projectId: 'project-parity',
		title: 'Parity transition cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0.25,
		totalDurationSeconds: 1.75,
		loudnessNormalize: true,
		targetStandard: 'broadcast-tv',
		segments: [
			{
				index: 0,
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				filePath: join(root, 'one.mp4'),
				startTime: 0,
				endTime: 1,
				durationSeconds: 1,
				transitionToNext: { type: 'fade', durationSeconds: 0.25 }
			},
			{
				index: 1,
				id: 'two',
				title: 'Two',
				creatorDid: 'did:example:two',
				filePath: join(root, 'two.mp4'),
				startTime: 0.75,
				endTime: 1.75,
				durationSeconds: 1
			}
		]
	};
}

function renderer(artifactRoot: string, inbox: string) {
	return createNativeCompilationRenderPort({
		artifactRoot,
		sourceRoots: [inbox],
		width: 320,
		height: 180,
		frameRate: 12,
		timeoutMs: 30_000
	});
}

describe.skipIf(!ffmpegAvailable || !ffprobeAvailable)('native compilation render parity', () => {
	it('renders a 48 kHz stream with video and audio, deterministically on replay', async () => {
		const root = tempRoot();
		const inbox = join(root, 'inbox');
		const artifacts = join(root, 'artifacts');
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'red', 440);

		const renderPort = renderer(artifacts, inbox);
		const plan = singleSegmentPlan(inbox);
		const first = await renderPort.render(plan);
		const replay = await renderPort.render(plan);

		const streams = probe(join(artifacts, 'compilations', plan.compilationId, 'output.mp4'));
		expect(streams.some((stream) => stream.codec_type === 'video')).toBe(true);
		const audio = streams.find((stream) => stream.codec_type === 'audio');
		expect(audio?.sample_rate).toBe('48000');
		expect(replay).toEqual(first);
		expect(first.sha256).toMatch(/^[a-f0-9]{64}$/u);
	}, 60_000);

	it('keeps 48 kHz across a crossfaded two-segment compilation', async () => {
		const root = tempRoot();
		const inbox = join(root, 'inbox');
		const artifacts = join(root, 'artifacts');
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'blue', 440);
		renderSource(join(inbox, 'two.mp4'), 'green', 660);

		const renderPort = renderer(artifacts, inbox);
		const plan = twoSegmentPlan(inbox);
		const artifact = await renderPort.render(plan);

		const streams = probe(join(artifacts, 'compilations', plan.compilationId, 'output.mp4'));
		expect(streams.filter((stream) => stream.codec_type === 'video')).toHaveLength(1);
		const audio = streams.find((stream) => stream.codec_type === 'audio');
		expect(audio?.sample_rate).toBe('48000');
		expect(artifact.byteLength).toBeGreaterThan(0);
	}, 60_000);

	it('still refuses a source outside the configured roots', async () => {
		const root = tempRoot();
		const inbox = join(root, 'inbox');
		const outside = join(root, 'outside');
		mkdirSync(inbox);
		mkdirSync(outside);
		renderSource(join(outside, 'one.mp4'), 'yellow', 520);

		const renderPort = renderer(join(root, 'artifacts'), inbox);
		const plan = {
			...singleSegmentPlan(inbox),
			compilationId: `media-compilation-${'a'.repeat(32)}`,
			segments: [
				{
					...singleSegmentPlan(inbox).segments[0],
					filePath: join(outside, 'one.mp4')
				}
			]
		};
		await expect(renderPort.render(plan)).rejects.toMatchObject({
			code: 'compilation_source_outside_root'
		});
	}, 60_000);

	it('renders a segment carrying a safe-area originOverlay via UTF-8 textfile= without filtergraph injection', async () => {
		const root = tempRoot();
		const inbox = join(root, 'inbox');
		const artifacts = join(root, "artifacts:1'special");
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'navy', 440);

		const fontFile = resolve(process.cwd(), 'static/fonts/inter-700-normal.ttf');
		const renderPort = createNativeCompilationRenderPort({
			artifactRoot: artifacts,
			sourceRoots: [inbox],
			fontFile,
			width: 320,
			height: 180,
			frameRate: 12,
			timeoutMs: 30_000
		});
		const basePlan = singleSegmentPlan(inbox);
		const plan: MediaCompilationRenderPlan = {
			...basePlan,
			compilationId: `media-compilation-${'d'.repeat(32)}`,
			segments: [
				{
					...basePlan.segments[0],
					originOverlay: {
						headline: "Apollo 11: 100% [Reel] '69; %{pts}",
						byline: 'NASA MSFC · nasa_av (1969)',
						licenseLine: 'US-GOV-PD · NARA-255 · CUSTODIAN OCME Custodian',
						safeArea: 'broadcast',
						position: 'bottom-left',
						box: { x: 0.1, y: 0.1, width: 0.8, height: 0.8 },
						intervals: [{ kind: 'opening', startSeconds: 0.15, endSeconds: 1 }]
					}
				}
			]
		};
		const artifact = await renderPort.render(plan);
		const streams = probe(join(artifacts, 'compilations', plan.compilationId, 'output.mp4'));
		expect(streams.some((stream) => stream.codec_type === 'video')).toBe(true);
		expect(artifact.byteLength).toBeGreaterThan(0);
	}, 60_000);
});
