// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync, chmodSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';
import { renderNativeDjMix } from '../../mcp/native-dj-mix-render.ts';
import { librarySnapshotSha256 } from '../../src/lib/server/library-connector.ts';
it('renders a padded layered program with an additional sound, explicit duck, text and immutable cache verification', async () => {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-production-'));
	const ffmpeg = process.env.MEDIA_STUDIO_FFMPEG_PATH ?? 'ffmpeg',
		ffprobe = process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe';
	function run(args: string[]) {
		const result = spawnSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', ...args], {
			encoding: 'utf8'
		});
		if (result.status !== 0) throw new Error(result.stderr);
		return result.stdout;
	}
	try {
		const audio = join(root, 'recording.wav'),
			callout = join(root, 'callout.wav'),
			video = join(root, 'cameo.mp4');
		run([
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=220:sample_rate=44100',
			'-t',
			'2',
			'-ac',
			'2',
			audio
		]);
		run([
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=880:sample_rate=48000',
			'-t',
			'1',
			'-ac',
			'2',
			callout
		]);
		run([
			'-f',
			'lavfi',
			'-i',
			'color=c=red:s=320x180:r=10:d=2',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			video
		]);
		const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
		const source = (path: string) => ({
			filePath: path,
			sha256: sha(path),
			byteLength: statSync(path).size
		});
		const draft = djMixDraftSchema.parse({
			schemaVersion: 1,
			state: 'draft',
			title: 'Layers',
			artist: 'QA',
			audio: {
				normalize: false,
				sources: [
					{
						id: 'recording',
						...source(audio),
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
					id: 't',
					index: 1,
					startSeconds: 0,
					endSeconds: 2,
					title: 'One',
					artist: 'QA',
					splits: []
				}
			],
			branding: { watermark: false },
			visual: { regions: [{ id: 'base', kind: 'color', startSeconds: 0, endSeconds: 2 }] },
			output: { width: 320, height: 180, fps: 10, encoder: 'software-h264' },
			production: {
				sourceSha256: sha(audio),
				program: { prerollSeconds: 1, postrollSeconds: 1 },
				videoLayers: [
					{
						id: 'v',
						name: 'Cameo',
						clips: [
							{
								id: 'c',
								kind: 'video',
								clock: 'recording',
								startSeconds: 0,
								endSeconds: 2,
								...source(video),
								sourceDurationSeconds: 2,
								x: 0.5,
								y: 0.5,
								width: 0.5,
								height: 0.5,
								fadeInSeconds: 0.2,
								fadeOutSeconds: 0.2,
								keyframes: [
									{ timeSeconds: 0, x: 0.25, y: 0.5 },
									{ timeSeconds: 2, x: 0.75, y: 0.5 }
								]
							}
						]
					}
				],
				audioLayers: [
					{
						id: 'a',
						name: 'Callout',
						clips: [
							{
								id: 'call',
								clock: 'program',
								startSeconds: 1.5,
								endSeconds: 2.5,
								...source(callout),
								sourceDurationSeconds: 1,
								gainDb: -6,
								duckRecordingDb: -12
							}
						]
					}
				],
				textOverlays: [
					{
						id: 'credit',
						clock: 'program',
						startSeconds: 3,
						endSeconds: 4,
						text: 'DJ Squircle • Créditos',
						fontSize: 24
					}
				]
			}
		});
		const snapshot = {
			title: 'One',
			artist: 'QA',
			genre: 'Fixture',
			prompt: 'Synthetic only',
			lyrics: 'Hola mundo',
			generationProvenance: {},
			redactedMetadataPaths: [],
			metadataSources: { lyrics: 'fixture' },
			selectedVersionId: 'v1',
			versions: [{ id: 'v1', sha256: sha(audio), audioAvailable: true }]
		};
		draft.tracks[0].libraryTrackRef = {
			libraryId: 'solunaria-local',
			trackId: 'fixture-one',
			versionId: 'v1',
			sourceSha256: sha(audio),
			sourceRevision: 1,
			snapshotSha256: librarySnapshotSha256(snapshot),
			snapshot
		};
		draft.production!.lyrics = [
			{
				id: 'lyric-one',
				trackId: 't',
				sourceVersionId: 'v1',
				sourceSha256: sha(audio),
				snapshotSha256: librarySnapshotSha256(snapshot),
				startSeconds: 0.4,
				endSeconds: 1.2,
				sourceLanguage: 'es',
				sourceText: 'Hola mundo',
				translationLanguage: 'en',
				translatedText: 'Hello world',
				review: 'confirmed'
			}
		];
		const plan = compileDjMixRenderPlan(draft),
			options = {
				artifactRoot: join(root, 'artifacts'),
				sourceRoots: [root],
				ffmpegPath: ffmpeg,
				ffprobePath: ffprobe,
				fontFile: join(process.cwd(), 'static/fonts/inter-700-normal.ttf')
			};
		const pending = structuredClone(plan);
		pending.production!.lyrics[0].review = 'candidate';
		await expect(renderNativeDjMix(pending, options)).rejects.toMatchObject({
			code: 'dj_mix_production_lyrics_review_required'
		});
		pending.production!.lyricsEnabled = false;
		const clean = await renderNativeDjMix(pending, options);
		expect(readFileSync(join(clean.planPath, '..', 'filters.txt'), 'utf8')).not.toContain(
			'subtitles='
		);
		const cleanPlan = JSON.parse(readFileSync(clean.planPath, 'utf8'));
		expect(cleanPlan.production.lyrics).toEqual(pending.production!.lyrics);
		expect(cleanPlan.production.lyricsEnabled).toBe(false);
		expect(clean.durationSeconds).toBeCloseTo(4, 1);
		const artifact = await renderNativeDjMix(plan, options);
		expect(readFileSync(join(artifact.planPath, '..', 'bilingual-lyrics.ass'), 'utf8')).toContain(
			'Hola mundo\\NHello world'
		);
		expect(artifact.durationSeconds).toBeCloseTo(4, 1);
		expect(sha(audio)).toBe(draft.audio.sources[0].sha256);
		const decoded = spawnSync(
			ffmpeg,
			[
				'-v',
				'error',
				'-i',
				artifact.outputPath,
				'-vn',
				'-f',
				'f32le',
				'-ac',
				'1',
				'-ar',
				'48000',
				'-'
			],
			{ maxBuffer: 4 * 1024 * 1024 }
		);
		expect(decoded.status).toBe(0);
		const pcm = decoded.stdout;
		function rms(start: number, end: number) {
			let sum = 0,
				count = 0;
			for (let i = Math.round(start * 48000); i < Math.round(end * 48000); i++) {
				const sample = pcm.readFloatLE(i * 4);
				expect(Number.isFinite(sample)).toBe(true);
				sum += sample * sample;
				count++;
			}
			return Math.sqrt(sum / count);
		}
		function amplitude(start: number, end: number, frequency: number) {
			let re = 0,
				im = 0,
				count = 0;
			for (let i = Math.round(start * 48000); i < Math.round(end * 48000); i++) {
				const sample = pcm.readFloatLE(i * 4),
					phase = (2 * Math.PI * frequency * i) / 48000;
				re += sample * Math.cos(phase);
				im += sample * Math.sin(phase);
				count++;
			}
			return (2 * Math.hypot(re, im)) / count;
		}
		expect(rms(0.2, 0.8)).toBeLessThan(0.0001);
		expect(rms(3.2, 3.8)).toBeLessThan(0.0001);
		const dry = amplitude(1.1, 1.3, 220),
			ducked = amplitude(1.7, 2.3, 220);
		expect(20 * Math.log10(ducked / dry)).toBeCloseTo(-12, 0);
		expect(amplitude(1.7, 2.3, 880)).toBeGreaterThan(0.02);
		const frame = spawnSync(
			ffmpeg,
			[
				'-v',
				'error',
				'-ss',
				'1.5',
				'-i',
				artifact.outputPath,
				'-frames:v',
				'1',
				'-f',
				'rawvideo',
				'-pix_fmt',
				'rgb24',
				'-'
			],
			{ maxBuffer: 1024 * 1024 }
		);
		expect(frame.status).toBe(0);
		const center = (90 * 320 + 120) * 3;
		expect(frame.stdout[center]).toBeGreaterThan(150);
		expect(frame.stdout[center + 1]).toBeLessThan(80);
		expect((await renderNativeDjMix(plan, options)).sha256).toBe(artifact.sha256);
		chmodSync(callout, 0o600);
		writeFileSync(callout, Buffer.from('changed'));
		await expect(renderNativeDjMix(plan, options)).rejects.toThrow();
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, 30_000);
