// SPDX-License-Identifier: MIT
import {
	appendFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

import { afterEach, describe, expect, it } from 'vitest';

import { FINALIZE_RENDER_TIMEOUT_FLOOR_MS } from '../../src/lib/compilation/render-options';
import type { MediaCompilationRenderPlan } from '../../mcp/media-studio.ts';
import {
	createNativeCompilationRenderPort,
	loudnormFilter,
	renderTimeoutMs
} from '../../mcp/native-compilation-render.ts';

const roots: string[] = [];
const ffmpegAvailable = spawnSync('ffmpeg', ['-version']).status === 0;
const drawtextAvailable =
	ffmpegAvailable && spawnSync('ffmpeg', ['-hide_banner', '-filters']).stdout?.includes('drawtext');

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
			`color=c=${color}:size=320x180:rate=12:duration=2`,
			'-f',
			'lavfi',
			'-i',
			`sine=frequency=${frequency}:sample_rate=48000:duration=2`,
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

function plan(root: string, includeLabel = true): MediaCompilationRenderPlan {
	return {
		compilationId: `media-compilation-${'a'.repeat(32)}`,
		projectId: 'project-one',
		title: 'Operator cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0.5,
		totalDurationSeconds: 3.5,
		segments: [
			{
				index: 0,
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				filePath: join(root, 'one.mp4'),
				startTime: 0,
				endTime: 2,
				durationSeconds: 2,
				...(includeLabel ? { label: { headline: 'One', byline: 'Artist One' } } : {}),
				transitionToNext: { type: 'wipeleft', durationSeconds: 0.5 }
			},
			{
				index: 1,
				id: 'two',
				title: 'Two',
				creatorDid: 'did:example:two',
				filePath: join(root, 'two.mp4'),
				startTime: 1.5,
				endTime: 3.5,
				durationSeconds: 2
			}
		]
	};
}

function singleSegmentPlan(root: string): MediaCompilationRenderPlan {
	return {
		compilationId: `media-compilation-${'b'.repeat(32)}`,
		projectId: 'project-one',
		title: 'Single cut',
		transitionType: 'fade',
		transitionDurationSeconds: 0,
		totalDurationSeconds: 2,
		segments: [
			{
				index: 0,
				id: 'one',
				title: 'One',
				creatorDid: 'did:example:one',
				filePath: join(root, 'one.mp4'),
				startTime: 0,
				endTime: 2,
				durationSeconds: 2
			}
		]
	};
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe('native renderer per-plan timeout', () => {
	it('gives a long plan a longer timeout than a short plan when the port is shared', () => {
		const sharedPortOptions = {};

		expect(renderTimeoutMs(sharedPortOptions, { totalDurationSeconds: 2 })).toBe(
			FINALIZE_RENDER_TIMEOUT_FLOOR_MS
		);
		expect(renderTimeoutMs(sharedPortOptions, { totalDurationSeconds: 600 })).toBe(900_000);
		expect(renderTimeoutMs(sharedPortOptions, { totalDurationSeconds: 600 })).toBeGreaterThan(
			renderTimeoutMs(sharedPortOptions, { totalDurationSeconds: 2 })
		);
	});

	it('keeps an explicit timeout ahead of the plan-derived one', () => {
		expect(renderTimeoutMs({ timeoutMs: 30_000 }, { totalDurationSeconds: 600 })).toBe(30_000);
	});
});

describe.skipIf(!ffmpegAvailable)('native MCP compilation renderer', () => {
	it.skipIf(!drawtextAvailable)(
		'renders labels and operator-selected transitions, then replays exact bytes',
		async () => {
			const root = mkdtempSync(join(tmpdir(), 'media-studio-native-compilation-'));
			roots.push(root);
			const inbox = join(root, 'inbox');
			const artifacts = join(root, 'artifacts');
			mkdirSync(inbox);
			renderSource(join(inbox, 'one.mp4'), 'red', 440);
			renderSource(join(inbox, 'two.mp4'), 'blue', 660);
			const renderer = createNativeCompilationRenderPort({
				artifactRoot: artifacts,
				sourceRoots: [inbox],
				fontFile: join(process.cwd(), 'static/fonts/inter-700-normal.ttf'),
				width: 320,
				height: 180,
				frameRate: 12,
				timeoutMs: 30_000
			});
			const input = plan(inbox);
			const first = await renderer.render(input);
			const replay = await renderer.render(input);
			const output = join(artifacts, 'compilations', input.compilationId, 'output.mp4');
			const manifest = join(artifacts, 'compilations', input.compilationId, 'render-plan.json');
			expect(existsSync(output)).toBe(true);
			expect(existsSync(manifest)).toBe(true);
			expect(readFileSync(output).byteLength).toBeGreaterThan(0);
			expect(first).toEqual(replay);
			expect(first.sha256).toMatch(/^[a-f0-9]{64}$/u);
		},
		60_000
	);

	it('refuses an idempotency identity rebound to a changed plan', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-native-compilation-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'red', 440);
		renderSource(join(inbox, 'two.mp4'), 'blue', 660);
		const renderer = createNativeCompilationRenderPort({
			artifactRoot: join(root, 'artifacts'),
			sourceRoots: [inbox],
			fontFile: join(process.cwd(), 'static/fonts/inter-700-normal.ttf'),
			width: 320,
			height: 180,
			frameRate: 12,
			timeoutMs: 30_000
		});
		const input = plan(inbox, false);
		await renderer.render(input);
		await expect(renderer.render({ ...input, title: 'Changed cut' })).rejects.toMatchObject({
			code: 'idempotency_conflict'
		});
	}, 60_000);

	it('refuses a replay whose promoted artifact no longer matches its digest evidence', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-native-compilation-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		const artifacts = join(root, 'artifacts');
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'green', 520);
		const renderer = createNativeCompilationRenderPort({
			artifactRoot: artifacts,
			sourceRoots: [inbox],
			width: 320,
			height: 180,
			frameRate: 12,
			timeoutMs: 30_000
		});
		const input = singleSegmentPlan(inbox);
		const first = await renderer.render(input);
		const output = join(artifacts, 'compilations', input.compilationId, 'output.mp4');
		expect(readFileSync(output).byteLength).toBe(first.byteLength);
		appendFileSync(output, Buffer.from('tamper'));
		await expect(renderer.render(input)).rejects.toMatchObject({
			code: 'compilation_artifact_digest_mismatch'
		});
	}, 60_000);

	it('refuses a replay when the promoted artifact evidence is missing', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-native-compilation-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		const artifacts = join(root, 'artifacts');
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'yellow', 700);
		const renderer = createNativeCompilationRenderPort({
			artifactRoot: artifacts,
			sourceRoots: [inbox],
			width: 320,
			height: 180,
			frameRate: 12,
			timeoutMs: 30_000
		});
		const input = singleSegmentPlan(inbox);
		await renderer.render(input);
		const evidence = join(artifacts, 'compilations', input.compilationId, 'artifact-evidence.json');
		expect(existsSync(evidence)).toBe(true);
		unlinkSync(evidence);
		await expect(renderer.render(input)).rejects.toMatchObject({
			code: 'compilation_artifact_incomplete'
		});
	}, 60_000);

	it('renders a compilation with station bug, audio ducking, and loudness normalization', async () => {
		const root = mkdtempSync(join(tmpdir(), 'media-studio-native-compilation-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		const artifacts = join(root, 'artifacts');
		mkdirSync(inbox);
		renderSource(join(inbox, 'one.mp4'), 'blue', 440);
		renderSource(join(inbox, 'two.mp4'), 'green', 880);
		// Create a test bug image
		const bugPath = join(inbox, 'bug.png');
		spawnSync('ffmpeg', [
			'-nostdin',
			'-f',
			'lavfi',
			'-i',
			'color=c=red:size=40x40:rate=1:duration=1',
			'-vframes',
			'1',
			'-y',
			bugPath
		]);
		// Create a test voiceover audio file
		const voicePath = join(inbox, 'voice.mp4');
		renderSource(voicePath, 'black', 1200);

		const renderer = createNativeCompilationRenderPort({
			artifactRoot: artifacts,
			sourceRoots: [inbox],
			width: 320,
			height: 180,
			frameRate: 12,
			timeoutMs: 30_000
		});

		const multiPlan: MediaCompilationRenderPlan = {
			compilationId: `media-compilation-${'c'.repeat(32)}`,
			projectId: 'project-one',
			title: 'Multi-layer Master Cut',
			transitionType: 'circlecrop',
			transitionDurationSeconds: 0.5,
			totalDurationSeconds: 3.5,
			encoder: 'mac-hardware-h264',
			loudnessNormalize: true,
			stationBug: {
				filePath: bugPath,
				position: 'top-right',
				height: 32
			},
			audioTracks: [
				{
					id: 'voice-1',
					filePath: voicePath,
					role: 'voiceover',
					duckMusic: true
				}
			],
			segments: [
				{
					index: 0,
					id: 'one',
					title: 'Segment 1',
					creatorDid: 'did:example:one',
					filePath: join(inbox, 'one.mp4'),
					startTime: 0,
					endTime: 2,
					durationSeconds: 2,
					transitionToNext: { type: 'circlecrop', durationSeconds: 0.5 }
				},
				{
					index: 1,
					id: 'two',
					title: 'Segment 2',
					creatorDid: 'did:example:two',
					filePath: join(inbox, 'two.mp4'),
					startTime: 1.5,
					endTime: 3.5,
					durationSeconds: 2
				}
			]
		};

		const artifact = await renderer.render(multiPlan);
		expect(artifact.byteLength).toBeGreaterThan(0);
		expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
		const output = join(artifacts, 'compilations', multiPlan.compilationId, 'output.mp4');
		expect(existsSync(output)).toBe(true);
	}, 60_000);

	it('renders 9:16 vertical social re-framed compilation with center-crop and EBU R128 TV target (-23 LUFS)', async () => {
		if (!ffmpegAvailable) return;
		const root = mkdtempSync(join(tmpdir(), 'media-studio-vertical-'));
		roots.push(root);
		const inbox = join(root, 'inbox');
		const artifacts = join(root, 'artifacts');
		mkdirSync(inbox, { recursive: true });
		mkdirSync(artifacts, { recursive: true });

		renderSource(join(inbox, 'one.mp4'), 'blue', 440);
		renderSource(join(inbox, 'two.mp4'), 'purple', 554);

		const renderer = createNativeCompilationRenderPort({
			artifactRoot: artifacts,
			sourceRoots: [inbox],
			width: 180,
			height: 320,
			frameRate: 12,
			timeoutMs: 30_000
		});

		const verticalPlan: MediaCompilationRenderPlan = {
			compilationId: `media-compilation-${'d'.repeat(32)}`,
			projectId: 'project-social',
			title: 'TikTok / Shorts Vertical Master',
			transitionType: 'dissolve',
			transitionDurationSeconds: 0.5,
			totalDurationSeconds: 3.5,
			aspectRatio: '9:16',
			reframeMode: 'center-crop',
			loudnessNormalize: true,
			targetStandard: 'broadcast-tv',
			targetLufs: -23,
			segments: [
				{
					index: 0,
					id: 'one',
					title: 'Segment 1',
					creatorDid: 'did:example:one',
					filePath: join(inbox, 'one.mp4'),
					startTime: 0,
					endTime: 2,
					durationSeconds: 2,
					transitionToNext: { type: 'dissolve', durationSeconds: 0.5 }
				},
				{
					index: 1,
					id: 'two',
					title: 'Segment 2',
					creatorDid: 'did:example:two',
					filePath: join(inbox, 'two.mp4'),
					startTime: 1.5,
					endTime: 3.5,
					durationSeconds: 2
				}
			]
		};

		const artifact = await renderer.render(verticalPlan);
		expect(artifact.byteLength).toBeGreaterThan(0);
		expect(artifact.sha256).toMatch(/^[0-9a-f]{64}$/);
		const output = join(artifacts, 'compilations', verticalPlan.compilationId, 'output.mp4');
		expect(existsSync(output)).toBe(true);
	}, 60_000);
});

describe('loudness normalization filter', () => {
	it('uses the operator true peak and keeps targetLufs precedence', () => {
		expect(loudnormFilter({ targetLufs: -16, truePeakDbtp: -2.5 })).toBe(
			'loudnorm=I=-16:TP=-2.5:LRA=7'
		);
		expect(loudnormFilter({ targetLufs: -23, truePeakDbtp: -1 })).toBe(
			'loudnorm=I=-23:TP=-1:LRA=7'
		);
	});

	it('defaults the restored true peak to -2 and derives the target from the standard', () => {
		expect(loudnormFilter({ targetStandard: 'broadcast-tv' })).toBe(
			'loudnorm=I=-23:TP=-2:LRA=7'
		);
		expect(loudnormFilter({})).toBe('loudnorm=I=-14:TP=-2:LRA=7');
	});
});
