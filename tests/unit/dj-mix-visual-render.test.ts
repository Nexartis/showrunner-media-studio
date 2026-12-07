// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';
import { renderNativeDjMix } from '../../mcp/native-dj-mix-render.ts';

const ffmpegAvailable =
	spawnSync('ffmpeg', ['-version'], { stdio: 'ignore' }).status === 0 &&
	spawnSync('ffprobe', ['-version'], { stdio: 'ignore' }).status === 0;

const root = mkdtempSync(join(tmpdir(), 'aimvs-dj-visual-render-'));
const artifacts = join(root, 'artifacts');
const fontFile = join(process.cwd(), 'static/fonts/inter-700-normal.ttf');

function sha256(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function frameMd5(path: string, atSeconds: number): string {
	const result = spawnSync(
		'ffmpeg',
		[
			'-hide_banner',
			'-loglevel',
			'error',
			'-ss',
			String(atSeconds),
			'-i',
			path,
			'-frames:v',
			'1',
			'-f',
			'md5',
			'-'
		],
		{ encoding: 'utf8' }
	);
	if (result.status !== 0) throw new Error(result.stderr);
	return result.stdout.trim().split('=')[1] ?? '';
}

const audioPath = join(root, 'master.wav');
const redPath = join(root, 'red.mp4');
const bluePath = join(root, 'blue.mp4');

beforeAll(() => {
	if (!ffmpegAvailable) return;
	const audio = spawnSync(
		'ffmpeg',
		[
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=220:sample_rate=44100',
			'-t',
			'2',
			'-ac',
			'2',
			'-c:a',
			'pcm_s16le',
			audioPath
		],
		{ stdio: 'ignore' }
	);
	for (const [path, color] of [
		[redPath, 'red'],
		[bluePath, 'blue']
	] as const) {
		const video = spawnSync(
			'ffmpeg',
			[
				'-hide_banner',
				'-loglevel',
				'error',
				'-f',
				'lavfi',
				'-i',
				`color=c=${color}:s=320x180:r=10:d=1`,
				'-c:v',
				'libx264',
				'-pix_fmt',
				'yuv420p',
				path
			],
			{ stdio: 'ignore' }
		);
		if (video.status !== 0) throw new Error(`ffmpeg could not create ${color} fixture`);
	}
	if (audio.status !== 0) throw new Error('ffmpeg could not create the audio fixture');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe.skipIf(!ffmpegAvailable)('DJ mix visual rendering', () => {
	it('renders two visual regions through xfade on the audio master clock', async () => {
		const videoProbe = (path: string) => ({
			filePath: path,
			sha256: sha256(path),
			byteLength: statSync(path).size,
			sourceDurationSeconds: 1
		});
		const draft = djMixDraftSchema.parse({
			schemaVersion: 1,
			state: 'draft',
			title: 'Visual proof',
			artist: 'DJ Squircle',
			genre: 'DJ Mix',
			description: '',
			recordedAt: '2026-11-20',
			audio: {
				joinMode: 'concat',
				crossfadeSeconds: 0,
				sources: [
					{
						id: 'source-1',
						filePath: audioPath,
						sha256: sha256(audioPath),
						byteLength: statSync(audioPath).size,
						durationSeconds: 2,
						sampleRate: 44100,
						channels: 2,
						bitDepth: 16,
						codec: 'pcm_s16le',
						startOffsetSeconds: 0
					}
				],
				loudnessTargetLufs: -14,
				targetStandard: 'streaming'
			},
			tracks: [
				{
					id: 'track-1',
					index: 1,
					startSeconds: 0,
					endSeconds: 1,
					title: 'Red',
					artist: 'A',
					label: '',
					links: [],
					splits: [{ creatorName: 'A', role: 'artist', sharePercent: 100 }]
				},
				{
					id: 'track-2',
					index: 2,
					startSeconds: 1,
					endSeconds: 2,
					title: 'Blue',
					artist: 'B',
					label: '',
					links: [],
					splits: [{ creatorName: 'B', role: 'artist', sharePercent: 100 }]
				}
			],
			visual: {
				regions: [
					{
						id: 'region-1',
						trackId: 'track-1',
						startSeconds: 0,
						endSeconds: 1,
						kind: 'video',
						...videoProbe(redPath),
						inSeconds: 0,
						fit: 'cover',
						loop: true,
						transitionToNext: { type: 'fade', durationSeconds: 0.2 },
						card: 'none'
					},
					{
						id: 'region-2',
						trackId: 'track-2',
						startSeconds: 1,
						endSeconds: 2,
						kind: 'video',
						...videoProbe(bluePath),
						inSeconds: 0,
						fit: 'cover',
						loop: true,
						card: 'none'
					}
				]
			},
			branding: {
				labelName: 'AIMVS Recordings',
				catalogNumber: 'AIMVS-DJ-002',
				stationName: 'The AI Music Video Show',
				stationTagline: 'Human DJs Meet AI VJs',
				primaryColor: '#0f172a',
				accentColor: '#ff6b81',
				lowerThirdStyle: 'clean',
				creditsLine: '',
				watermark: false,
				explicit: false
			},
			output: {
				preset: 'landscape',
				width: 320,
				height: 180,
				fps: 10,
				encoder: 'software-h264',
				videoBitrate: '400k',
				chapters: false,
				variants: ['full']
			},
			note: ''
		});
		const plan = compileDjMixRenderPlan(draft, { mixId: 'visual-proof-1' });
		expect(plan.video.visualRegions).toHaveLength(2);
		const artifact = await renderNativeDjMix(plan, {
			artifactRoot: artifacts,
			sourceRoots: [root],
			fontFile,
			durationLimitSeconds: 2,
			timeoutMs: 60_000
		});
		expect(artifact.durationSeconds).toBeCloseTo(2, 2);
		expect(frameMd5(artifact.outputPath, 0.4)).not.toBe(frameMd5(artifact.outputPath, 1.6));
	}, 60_000);

	describe('musical transition alignment on actual exported frames', () => {
		it.each(['start', 'midpoint', 'end'] as const)(
			'places %s on the master clock without audio retiming',
			async (align) => {
				const custody = (path: string) => ({
					filePath: path,
					sha256: sha256(path),
					byteLength: statSync(path).size,
					sourceDurationSeconds: 1
				});
				const draft = djMixDraftSchema.parse({
					schemaVersion: 1,
					state: 'draft',
					title: 'Alignment fixture',
					artist: 'DJ',
					audio: {
						normalize: false,
						sources: [
							{
								id: 'master',
								filePath: audioPath,
								sha256: sha256(audioPath),
								byteLength: statSync(audioPath).size,
								durationSeconds: 2,
								sampleRate: 44100,
								channels: 2,
								bitDepth: 16,
								codec: 'pcm_s16le',
								startOffsetSeconds: 0
							}
						]
					},
					tracks: [
						{
							id: 'unmapped',
							index: 1,
							startSeconds: 0,
							endSeconds: 2,
							title: 'Unmapped',
							artist: 'DJ'
						}
					],
					branding: { watermark: false },
					output: {
						width: 320,
						height: 180,
						fps: 30,
						encoder: 'software-h264',
						videoBitrate: '400k',
						chapters: false
					},
					visual: {
						regions: [
							{
								id: 'red',
								startSeconds: 0,
								endSeconds: 1,
								kind: 'video',
								...custody(redPath),
								loop: true,
								card: 'none',
								transitionToNext: { type: 'fade', durationSeconds: 0.4, align }
							},
							{
								id: 'blue',
								startSeconds: 1,
								endSeconds: 2,
								kind: 'video',
								...custody(bluePath),
								loop: true,
								card: 'none'
							}
						]
					}
				});
				const plan = compileDjMixRenderPlan(draft, { mixId: `alignment-${align}` });
				const artifact = await renderNativeDjMix(plan, {
					artifactRoot: artifacts,
					sourceRoots: [root],
					fontFile,
					timeoutMs: 60000
				});
				const decoded = spawnSync('ffmpeg', [
					'-v',
					'error',
					'-i',
					artifact.outputPath,
					'-vf',
					'scale=1:1',
					'-f',
					'rawvideo',
					'-pix_fmt',
					'rgb24',
					'-'
				]);
				expect(decoded.status).toBe(0);
				const ratios: number[] = [];
				for (let i = 0; i < decoded.stdout.length; i += 3)
					ratios.push(
						decoded.stdout[i + 2] / Math.max(1, decoded.stdout[i] + decoded.stdout[i + 2])
					);
				const firstBlue = ratios.findIndex((value) => value > 0.02),
					midpoint = ratios.findIndex((value) => value >= 0.5),
					fullBlue = ratios.findIndex((value) => value > 0.98);
				// Independent expectations, intentionally not computed by transitionTiming.
				const expected =
					align === 'start' ? [30, 36, 42] : align === 'midpoint' ? [24, 30, 36] : [18, 24, 30];
				expect(Math.abs(firstBlue - expected[0])).toBeLessThanOrEqual(1);
				expect(Math.abs(midpoint - expected[1])).toBeLessThanOrEqual(1);
				expect(Math.abs(fullBlue - expected[2])).toBeLessThanOrEqual(1);
				expect(artifact.durationSeconds).toBeCloseTo(2, 2);
				expect(plan.audio.normalize).toBe(false);
				expect(plan.audio.sources[0].sha256).toBe(sha256(audioPath));
			},
			60000
		);
	});
});

function timingFixture(regions: unknown[]) {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Fractional and cached alignment',
		artist: 'DJ',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'master',
					filePath: audioPath,
					sha256: sha256(audioPath),
					byteLength: statSync(audioPath).size,
					durationSeconds: 2,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{ id: 'unmapped', index: 1, startSeconds: 0, endSeconds: 2, title: 'Unmapped', artist: 'DJ' }
		],
		branding: { watermark: false },
		output: {
			width: 320,
			height: 180,
			fps: 30,
			encoder: 'software-h264',
			videoBitrate: '400k',
			chapters: false
		},
		visual: { regions }
	});
}
function coloredRegion(
	id: string,
	startSeconds: number,
	endSeconds: number,
	path: string,
	transitionToNext?: unknown
) {
	return {
		id,
		startSeconds,
		endSeconds,
		kind: 'video',
		filePath: path,
		sha256: sha256(path),
		byteLength: statSync(path).size,
		sourceDurationSeconds: 1,
		loop: true,
		card: 'none',
		...(transitionToNext ? { transitionToNext } : {})
	};
}
describe.skipIf(!ffmpegAvailable)(
	'fractional musical alignment and legacy cache regression',
	() => {
		it('renders successive fractional midpoint and end windows without accumulating offset', async () => {
			const draft = timingFixture([
				coloredRegion('red', 0, 0.733, redPath, {
					type: 'fade',
					durationSeconds: 0.2,
					align: 'midpoint'
				}),
				coloredRegion('blue', 0.733, 1.317, bluePath, {
					type: 'fade',
					durationSeconds: 0.2,
					align: 'end'
				}),
				coloredRegion('red-again', 1.317, 2, redPath)
			]);
			const artifact = await renderNativeDjMix(
				compileDjMixRenderPlan(draft, { mixId: 'fractional-successive' }),
				{ artifactRoot: artifacts, sourceRoots: [root], fontFile, timeoutMs: 60000 }
			);
			const decoded = spawnSync('ffmpeg', [
				'-v',
				'error',
				'-i',
				artifact.outputPath,
				'-vf',
				'scale=1:1',
				'-f',
				'rawvideo',
				'-pix_fmt',
				'rgb24',
				'-'
			]);
			expect(decoded.status).toBe(0);
			const blue: number[] = [];
			for (let i = 0; i < decoded.stdout.length; i += 3)
				blue.push(decoded.stdout[i + 2] / Math.max(1, decoded.stdout[i] + decoded.stdout[i + 2]));
			const firstMidpoint = blue.findIndex((value, index) => index >= 18 && value >= 0.5);
			const secondMidpoint = blue.findIndex((value, index) => index >= 34 && value <= 0.5);
			expect(Math.abs(firstMidpoint - 22)).toBeLessThanOrEqual(1);
			expect(Math.abs(secondMidpoint - 37)).toBeLessThanOrEqual(1);
			expect(blue[30]).toBeGreaterThan(0.98);
			expect(blue[45]).toBeLessThan(0.02);
			expect(artifact.durationSeconds).toBeCloseTo(2, 2);
		}, 60000);
		it('compiles explicit start identically to legacy and reuses the same verified cached export', async () => {
			const draft = timingFixture([
				coloredRegion('red', 0, 1, redPath, { type: 'fade', durationSeconds: 0.4 }),
				coloredRegion('blue', 1, 2, bluePath)
			]);
			const legacy = compileDjMixRenderPlan(draft, { mixId: 'legacy-explicit-start-cache' });
			draft.visual!.regions![0].transitionToNext!.align = 'start';
			const explicit = compileDjMixRenderPlan(draft, { mixId: 'legacy-explicit-start-cache' });
			expect(explicit).toEqual(legacy);
			const options = { artifactRoot: artifacts, sourceRoots: [root], fontFile, timeoutMs: 60000 };
			const first = await renderNativeDjMix(legacy, options);
			const second = await renderNativeDjMix(explicit, options);
			expect(second.outputPath).toBe(first.outputPath);
			expect(second.sha256).toBe(first.sha256);
			const request = JSON.parse(
				readFileSync(join(first.outputPath, '..', 'render-request.json'), 'utf8')
			);
			expect(request.rendererVersion).toBe(2);
			expect(request.plan.video.visualRegions[0].transitionToNext).not.toHaveProperty('align');
		}, 60000);
	}
);

describe.skipIf(!ffmpegAvailable)('fractional hard cuts on actual exported pixels', () => {
	it.each([false, true])(
		'keeps both finite24fps clips visible with mixed dissolve=%s',
		async (mixed) => {
			const dir = mkdtempSync(join(root, 'fractional-cut-'));
			const master = join(dir, 'master.wav');
			let result = spawnSync('ffmpeg', [
				'-v',
				'error',
				'-f',
				'lavfi',
				'-i',
				'sine=frequency=330:sample_rate=48000',
				'-t',
				'11',
				'-ac',
				'2',
				master
			]);
			if (result.status !== 0) throw Error(result.stderr.toString());
			const videos = ['red', 'blue'].map((color) => {
				const path = join(dir, color + '.mp4');
				const created = spawnSync('ffmpeg', [
					'-v',
					'error',
					'-f',
					'lavfi',
					'-i',
					`color=c=${color}:s=320x180:r=24`,
					'-frames:v',
					'121',
					'-c:v',
					'libx264',
					'-pix_fmt',
					'yuv420p',
					path
				]);
				if (created.status !== 0) throw Error(created.stderr.toString());
				return path;
			});
			const boundary = 121 / 24;
			const draft = timingFixture([]);
			draft.audio.normalize = false;
			draft.audio.sources[0] = {
				...draft.audio.sources[0],
				filePath: master,
				sha256: sha256(master),
				byteLength: statSync(master).size,
				durationSeconds: 11,
				sampleRate: 48000
			};
			draft.tracks[0].endSeconds = 11;
			const regions = [
				{
					...coloredRegion('A', 0, boundary, videos[0]),
					sourceDurationSeconds: boundary,
					loop: false
				},
				{
					...coloredRegion('B', boundary, 2 * boundary, videos[1]),
					sourceDurationSeconds: boundary,
					loop: false,
					...(mixed
						? {
								transitionToNext: {
									type: 'fade' as const,
									durationSeconds: 0.4,
									align: 'end' as const
								}
							}
						: {})
				},
				mixed
					? coloredRegion('C', 2 * boundary, 10.6, videos[0])
					: {
							id: 'tail',
							kind: 'color' as const,
							startSeconds: 2 * boundary,
							endSeconds: 11,
							card: 'none' as const,
							inSeconds: 0,
							fit: 'cover' as const,
							loop: false
						}
			];
			if (mixed)
				regions.push({
					id: 'tail-after-fade',
					kind: 'color',
					startSeconds: 10.6,
					endSeconds: 11,
					card: 'none',
					inSeconds: 0,
					fit: 'cover',
					loop: false
				});
			draft.visual = djMixDraftSchema.parse({ ...draft, visual: { regions } }).visual;
			const artifact = await renderNativeDjMix(
				compileDjMixRenderPlan(draft, { mixId: 'fractional-cut-' + mixed }),
				{ artifactRoot: artifacts, sourceRoots: [root], fontFile, timeoutMs: 60000 }
			);
			result = spawnSync('ffmpeg', [
				'-v',
				'error',
				'-i',
				artifact.outputPath,
				'-vf',
				'scale=1:1',
				'-f',
				'rawvideo',
				'-pix_fmt',
				'rgb24',
				'-'
			]);
			expect(result.status).toBe(0);
			const pixels = result.stdout;
			expect(pixels.length / 3).toBe(330);
			const ratio = (frame: number) =>
				pixels[frame * 3 + 2] / Math.max(1, pixels[frame * 3] + pixels[frame * 3 + 2]);
			// round(121/24*30)=151; every pre-cut frame is red, every blue hold frame is blue.
			for (let frame = 0; frame < 151; frame++) expect(ratio(frame)).toBeLessThan(0.02);
			for (let frame = 151; frame < (mixed ? 289 : 303); frame++)
				expect(ratio(frame)).toBeGreaterThan(0.98);
			if (mixed) {
				// End-aligned .4s dissolve: midpoint at10.083333-.2 => frame297.
				expect(Math.abs(ratio(297) - 0.5)).toBeLessThan(0.12);
				for (let frame = 303; frame < 318; frame++) expect(ratio(frame)).toBeLessThan(0.02);
				for (let frame = 318; frame < 330; frame++) {
					expect(pixels[frame * 3]).toBeLessThan(35);
					expect(pixels[frame * 3 + 2]).toBeLessThan(60);
				}
			} else {
				for (let frame = 303; frame < 330; frame++) {
					expect(pixels[frame * 3]).toBeLessThan(35);
					expect(pixels[frame * 3 + 2]).toBeLessThan(60);
				}
			}
			expect(artifact.durationSeconds).toBeCloseTo(11, 2);
			const request = JSON.parse(
				readFileSync(join(artifact.outputPath, '..', 'render-request.json'), 'utf8')
			);
			expect(request.rendererVersion).toBe(4);
			expect(readFileSync(join(artifact.outputPath, '..', 'filters.txt'), 'utf8')).not.toContain(
				'duration=0.001'
			);
		},
		60000
	);
});
