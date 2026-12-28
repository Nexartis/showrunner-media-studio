// SPDX-License-Identifier: MIT
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
	brandedOutputPath,
	brandVideo,
	buildCollectionStandardArgs,
	buildShortEpisodicArgs,
	probeVideo,
	verifyBrandedOutput
} from '../../scripts/brand-showrunner-video.mjs';

const available = ['ffmpeg', 'ffprobe'].every(
	(binary) => spawnSync(binary, ['-version'], { stdio: 'ignore' }).status === 0
);
const fps = 24;
const frames = 220 * fps;
const change = 106;

function ffmpeg(args: string[]) {
	return execFileSync(
		'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-v',
			'error',
			'-threads',
			'1',
			'-filter_threads',
			'1',
			'-filter_complex_threads',
			'1',
			...args
		],
		{
			stdio: ['ignore', 'pipe', 'pipe'],
			timeout: 30_000,
			maxBuffer: 16 * 1024 * 1024
		}
	);
}

// Every picture carries its own 13-bit frame number. A duration check alone
// cannot distinguish a dropped section followed by a padded last picture.
function pictures(path: string, start: number, end: number, tagged: boolean, cell = 8) {
	const width = cell * 13;
	const raw = Buffer.alloc(width * 16 * (end - start));
	for (let frame = start; frame < end; frame++) {
		const offset = (frame - start) * width * 16;
		for (let bit = 0; bit < 13; bit++) {
			const x = offset + cell * bit;
			raw.fill(frame & (1 << bit) ? 235 : 16, x, x + cell);
		}
		raw.fill(raw.subarray(offset, offset + width), offset + width, offset + width * 16);
	}
	writeFileSync(path + '.raw', raw);
	return ffmpeg([
		'-f',
		'rawvideo',
		'-pixel_format',
		'gray',
		'-video_size',
		width + 'x16',
		'-framerate',
		'24',
		'-i',
		path + '.raw',
		'-c:v',
		'libx264',
		'-threads',
		'1',
		'-bf',
		'0',
		'-preset',
		'ultrafast',
		'-pix_fmt',
		'yuv420p',
		'-crf',
		'12',
		...(tagged
			? [
					'-color_range',
					'tv',
					'-colorspace',
					'bt709',
					'-color_trc',
					'bt709',
					'-color_primaries',
					'bt709'
				]
			: []),
		'-f',
		'h264',
		'pipe:1'
	]);
}

function fixture(path: string, mode: 'stable' | 'metadata' | 'resize', count = frames) {
	const bytes = Buffer.concat([
		pictures(path, 0, change, false),
		pictures(path, change, count, mode === 'metadata', mode === 'resize' ? 10 : 8)
	]);
	writeFileSync(path + '.h264', bytes);
	ffmpeg([
		'-fflags',
		'+genpts',
		'-framerate',
		'24',
		'-f',
		'h264',
		'-i',
		path + '.h264',
		'-f',
		'lavfi',
		'-i',
		'anullsrc=r=48000:cl=stereo',
		'-t',
		String(count / fps),
		'-c:v',
		'copy',
		'-video_track_timescale',
		'24',
		'-c:a',
		'aac',
		path
	]);
	const decoded = JSON.parse(
		execFileSync(
			'ffprobe',
			[
				'-v',
				'error',
				'-read_intervals',
				'%+#108',
				'-select_streams',
				'v:0',
				'-show_entries',
				'frame=color_space,width',
				'-of',
				'json',
				path
			],
			{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
		)
	).frames;
	expect(decoded[change - 1].color_space).not.toBe('bt709');
	expect(decoded[change].color_space === 'bt709').toBe(mode === 'metadata');
	expect(decoded[change].width).toBe(mode === 'resize' ? 130 : 104);
}

function frameNumbers(path: string) {
	const raw = ffmpeg([
		'-i',
		path,
		'-an',
		'-vf',
		'scale=13:1:flags=area,format=gray',
		'-fps_mode',
		'passthrough',
		'-f',
		'rawvideo',
		'pipe:1'
	]);
	return Array.from({ length: raw.length / 13 }, (_, frame) => {
		let value = 0;
		for (let bit = 0; bit < 13; bit++) {
			if (raw[frame * 13 + bit] > 128) value |= 1 << bit;
		}
		return value;
	});
}

function whiteMark(root: string) {
	const logoPath = join(
		root,
		process.platform === 'win32'
			? "Station's [mark], 100%-%03d;.png"
			: "Station's [mark], 100%-%03d;:\\logo.png"
	);
	writeFileSync(
		logoPath,
		ffmpeg([
			'-f',
			'lavfi',
			'-i',
			'color=white:s=8x8',
			'-frames:v',
			'1',
			'-c:v',
			'png',
			'-f',
			'image2pipe',
			'pipe:1'
		])
	);
	return logoPath;
}

describe.skipIf(!available)('branding clock through real FFmpeg', () => {
	it.each(['stable', 'metadata', 'resize'] as const)(
		'preserves every picture with %s input',
		(mode) => {
			const root = mkdtempSync(join(tmpdir(), 'branding-clock-'));
			try {
				const source = join(root, 'source.mp4');
				const outputFile = join(root, 'output.mp4');
				fixture(source, mode);
				const build = mode === 'resize' ? buildShortEpisodicArgs : buildCollectionStandardArgs;
				const { args } = build({
					source,
					outputFile,
					durationSeconds: 220,
					fontPath: '',
					encoder: 'software-h264'
				});
				// Keep the production graph, stream mapping and sync flags. Only reduce
				// the raster and encoder cost to keep this test cheap on CI.
				const small = args.map((x) =>
					x.replaceAll('1920:1080', '104:16').replace(/^medium$/, 'ultrafast')
				);
				ffmpeg(small);
				const observed = frameNumbers(outputFile);
				const samples = [105, 106, 20 * fps, 110 * fps, 215 * fps];
				expect({
					length: observed.length,
					markers: samples.map((n) => observed[n]),
					firstMismatch: observed.findIndex((id, frame) => id !== frame)
				}).toEqual({ length: frames, markers: samples, firstMismatch: -1 });
				const output = verifyBrandedOutput(probeVideo(source), outputFile, true);
				expect(output.video.duration).toBeCloseTo(220, 5);
				expect(output.audio[0].duration).toBeCloseTo(220, 1);
				const pts = execFileSync(
					'ffprobe',
					[
						'-v',
						'error',
						'-select_streams',
						'v:0',
						'-show_entries',
						'frame=best_effort_timestamp_time',
						'-of',
						'csv=p=0',
						outputFile
					],
					{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
				)
					.trim()
					.split(/\r?\n/)
					.filter(Boolean)
					.map((line) => parseFloat(line));
				expect(pts).toHaveLength(frames);
				expect(
					pts.findIndex(
						(time, frame) => !Number.isFinite(time) || Math.abs(time - frame / fps) > 0.000001
					)
				).toBe(-1);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		60_000
	);
	it.each([
		{ name: 'collection', build: buildCollectionStandardArgs },
		{ name: 'short episodic', build: buildShortEpisodicArgs }
	])(
		'keeps the station mark after a metadata change in $name',
		({ build }) => {
			const root = mkdtempSync(join(tmpdir(), 'branding-logo-'));
			try {
				const source = join(root, 'source.mp4');
				const outputFile = join(root, 'output.mp4');
				const logoPath = whiteMark(root);
				const count = 120;
				fixture(source, 'metadata', count);
				const { args } = build({
					source,
					outputFile,
					logoPath,
					durationSeconds: count / fps,
					fontPath: '',
					encoder: 'software-h264'
				});
				ffmpeg(
					args.map((arg) =>
						arg
							.replaceAll('1920:1080', '104:16')
							.replace('scale=196:-2', 'scale=8:-2')
							.replace('y=32[bugged]', 'y=0[bugged]')
					)
				);
				// The first 120 frame numbers have zeroes in the two high bits
				// under the white mark. Detect a black patch even on one frame.
				const pixels = ffmpeg([
					'-i',
					outputFile,
					'-an',
					'-vf',
					'crop=4:4:62:2,format=gray',
					'-fps_mode',
					'passthrough',
					'-f',
					'rawvideo',
					'pipe:1'
				]);
				expect(pixels.length).toBe(count * 16);
				expect(Math.floor(pixels.findIndex((pixel) => pixel < 190) / 16)).toBe(-1);
				expect(verifyBrandedOutput(probeVideo(source), outputFile, true).frameCount).toBe(count);
			} finally {
				rmSync(root, { recursive: true, force: true });
			}
		},
		30_000
	);
	it('preserves the native music-video station mark and 24 fps clock through frame 106', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-native-'));
		try {
			const source = join(root, 'source.mp4');
			const count = 13 * fps;
			fixture(source, 'metadata', count);
			const result = brandVideo({
				source,
				presetId: 'music-video',
				outDir: root,
				logoPath: whiteMark(root),
				encoder: 'software-h264'
			});
			expect(result.template).toBe('aimvs-music-video-v1');
			const output = probeVideo(result.outputFile);
			expect(output.fps).toBe(fps);
			expect(output.frameCount).toBe(count);
			// Between the opening mark fade and first credit, the underlying
			// high bit is black. A missing or restarted mark is unambiguous.
			const patch = ffmpeg([
				'-i',
				result.outputFile,
				'-an',
				'-vf',
				'crop=4:4:96:2,format=gray',
				'-fps_mode',
				'passthrough',
				'-f',
				'rawvideo',
				'pipe:1'
			]);
			const firstDark = patch.findIndex(
				(pixel, offset) => offset >= fps * 16 && offset < 5 * fps * 16 && pixel < 190
			);
			expect(Math.floor(firstDark / 16)).toBe(-1);
			const ids = frameNumbers(result.outputFile);
			expect(ids.slice(0, 5 * fps).findIndex((id, frame) => id !== frame)).toBe(-1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 30_000);

	it('refuses unknown stream duration before replacing an existing copy', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-unknown-'));
		try {
			const source = join(root, 'source.mkv');
			ffmpeg([
				'-f',
				'lavfi',
				'-i',
				'color=s=104x16:r=24:d=1',
				'-f',
				'lavfi',
				'-i',
				'anullsrc=r=48000:cl=stereo:d=1',
				'-c:v',
				'libx264',
				'-c:a',
				'aac',
				source
			]);
			const unknown = probeVideo(source);
			expect(unknown.durationSeconds).toBeGreaterThan(0);
			expect(Number.isFinite(unknown.video.duration)).toBe(false);
			expect(Number.isFinite(unknown.audio[0].duration)).toBe(false);
			const options = {
				source,
				outDir: root,
				presetId: 'collection-standard',
				encoder: 'software-h264'
			} as const;
			const path = brandedOutputPath(options);
			writeFileSync(path, 'preserve');
			expect(() => brandVideo(options)).toThrow('branding_source_picture_duration_unknown');
			expect(readFileSync(path, 'utf8')).toBe('preserve');
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	}, 30_000);

	it('rejects lost picture or sound even when the other stream masks it', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-clock-'));
		try {
			const make = (name: string, video: number, audio: number) => {
				const output = join(root, name + '.mp4');
				ffmpeg([
					'-f',
					'lavfi',
					'-i',
					'color=s=104x16:r=24:d=' + video,
					'-f',
					'lavfi',
					'-i',
					'anullsrc=r=48000:cl=stereo:d=' + audio,
					'-c:v',
					'libx264',
					'-c:a',
					'aac',
					output
				]);
				return output;
			};
			const original = probeVideo(make('original', 2, 2));
			const shortPicture = make('picture', 1, 2);
			const shortSound = make('sound', 2, 1);
			const unknownVideo = { ...original, video: { ...original.video, duration: NaN } };
			const unknownAudio = { ...original, audio: [{ ...original.audio[0], duration: NaN }] };
			expect(() => verifyBrandedOutput(unknownVideo, shortPicture, false)).toThrow(
				'branding_source_picture_duration_unknown'
			);
			expect(() => verifyBrandedOutput(unknownAudio, shortSound, true)).toThrow(
				'branding_source_audio_duration_unknown'
			);
			expect(probeVideo(shortPicture).durationSeconds).toBe(original.durationSeconds);
			expect(probeVideo(shortSound).durationSeconds).toBe(original.durationSeconds);
			expect(() => verifyBrandedOutput(original, shortPicture, true)).toThrow(
				'branding_picture_clock_mismatch'
			);
			expect(() => verifyBrandedOutput(original, shortSound, true)).toThrow(
				'branding_audio_clock_mismatch'
			);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('accepts VFR final-packet duration rounding when every frame is preserved and rejects lost frames', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-vfr-'));
		try {
			const output = join(root, 'vfr-out.mp4');
			ffmpeg([
				'-f',
				'lavfi',
				'-i',
				'color=s=104x16:r=30:d=2',
				'-f',
				'lavfi',
				'-i',
				'anullsrc=r=48000:cl=stereo:d=2',
				'-c:v',
				'libx264',
				'-c:a',
				'aac',
				output
			]);
			const probed = probeVideo(output);
			// Simulate a 120 Hz timebase VFR source whose MP4 remux stretches final-packet
			// duration by 50ms while preserving the exact frame count.
			const vfrSource = {
				...probed,
				fps: 32.84,
				rFps: 120,
				durationSeconds: probed.durationSeconds - 0.05,
				video: { ...probed.video, duration: probed.video.duration - 0.05 }
			};
			expect(verifyBrandedOutput(vfrSource, output, true).frameCount).toBe(probed.frameCount);

			// If even 1 frame is dropped on a VFR source, it must still fail.
			const droppedVfrSource = { ...vfrSource, frameCount: probed.frameCount + 1 };
			expect(() => verifyBrandedOutput(droppedVfrSource, output, true)).toThrow(
				'branding_picture_clock_mismatch'
			);

			// A CFR source with a single decoded non-picture access unit passes only when accounted for.
			const eosSource = {
				...probed,
				sourcePath: '',
				frameCount: probed.frameCount + 1
			};
			expect(() => verifyBrandedOutput(eosSource, output, true)).toThrow(
				'branding_picture_clock_mismatch'
			);
			expect(
				verifyBrandedOutput(eosSource, output, true, { nonPictureAccessUnits: 1 }).frameCount
			).toBe(probed.frameCount);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
