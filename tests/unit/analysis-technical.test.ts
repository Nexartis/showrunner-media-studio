// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	detectBlackFrames,
	extractPoster,
	probeTechnical,
	type CommandResult,
	type CommandRunner
} from '../../src/lib/server/analysis/technical.ts';

function recordingRunner(result: Partial<CommandResult> = {}): {
	run: CommandRunner;
	calls: { command: string; args: readonly string[] }[];
} {
	const calls: { command: string; args: readonly string[] }[] = [];
	const run: CommandRunner = async (command, args) => {
		calls.push({ command, args });
		return { stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
	};
	return { run, calls };
}

const probeDocument = {
	streams: [
		{
			codec_type: 'video',
			codec_name: 'h264',
			width: 1920,
			height: 1080,
			r_frame_rate: '30000/1001',
			avg_frame_rate: '30000/1001'
		},
		{ codec_type: 'audio', codec_name: 'aac', channels: 2 }
	],
	format: { duration: '12.500000' }
};

describe('probeTechnical', () => {
	it('parses a good ffprobe document into a technical report', async () => {
		const { run, calls } = recordingRunner({ stdout: JSON.stringify(probeDocument) });
		const report = await probeTechnical('/media/source.mp4', { run });
		expect(report).toEqual({
			durationSeconds: 12.5,
			width: 1920,
			height: 1080,
			fps: 29.97,
			videoCodec: 'h264',
			audioCodec: 'aac',
			audioChannels: 2
		});
		expect(calls).toHaveLength(1);
		expect(calls[0]?.command).toBe('ffprobe');
		expect(calls[0]?.args).toContain('-show_streams');
	});

	it('falls back to avg_frame_rate when r_frame_rate is not usable', async () => {
		const document = {
			...probeDocument,
			streams: [
				{ ...probeDocument.streams[0], r_frame_rate: '0/0', avg_frame_rate: '25/1' },
				probeDocument.streams[1]
			]
		};
		const { run } = recordingRunner({ stdout: JSON.stringify(document) });
		const report = await probeTechnical('/media/source.mp4', { run });
		expect(report.fps).toBe(25);
		expect(report.audioCodec).toBe('aac');
	});

	it('refuses malformed JSON with analysis_probe_invalid', async () => {
		const { run } = recordingRunner({ stdout: 'not-json{' });
		await expect(probeTechnical('/media/source.mp4', { run })).rejects.toThrow(
			'analysis_probe_invalid'
		);
	});

	it('refuses a document without a usable video stream', async () => {
		const { run } = recordingRunner({
			stdout: JSON.stringify({ streams: [probeDocument.streams[1]], format: { duration: '4' } })
		});
		await expect(probeTechnical('/media/source.mp4', { run })).rejects.toThrow(
			'analysis_probe_invalid'
		);
	});

	it('refuses a document without a duration', async () => {
		const { run } = recordingRunner({
			stdout: JSON.stringify({ streams: probeDocument.streams, format: {} })
		});
		await expect(probeTechnical('/media/source.mp4', { run })).rejects.toThrow(
			'analysis_probe_invalid'
		);
	});

	it('wraps a runner failure in analysis_probe_failed', async () => {
		const run: CommandRunner = async () => {
			throw new Error('spawn ffprobe ENOENT');
		};
		await expect(probeTechnical('/media/source.mp4', { run })).rejects.toThrow(
			'analysis_probe_failed'
		);
	});
});

describe('extractPoster', () => {
	it('asks ffmpeg for exactly one frame at the requested offset', async () => {
		const { run, calls } = recordingRunner();
		const out = await extractPoster('/media/source.mp4', 3.5, '/media/poster.jpg', { run });
		expect(out).toBe('/media/poster.jpg');
		expect(calls[0]?.command).toBe('ffmpeg');
		expect(calls[0]?.args).toEqual([
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-ss',
			'3.5',
			'-i',
			'/media/source.mp4',
			'-frames:v',
			'1',
			'-y',
			'/media/poster.jpg'
		]);
	});

	it('refuses a negative offset before running ffmpeg', async () => {
		const { run, calls } = recordingRunner();
		await expect(extractPoster('/media/source.mp4', -1, '/media/poster.jpg', { run })).rejects.toThrow(
			'analysis_poster_time_invalid'
		);
		expect(calls).toHaveLength(0);
	});
});

describe('detectBlackFrames', () => {
	it('counts blackdetect segments from ffmpeg stderr', async () => {
		const stderr = [
			'[blackdetect @ 0x1] black_start:0 black_end:0.5 black_duration:0.5',
			'[blackdetect @ 0x1] black_start:10.25 black_end:12.25 black_duration:2',
			'unrelated log line'
		].join('\n');
		const { run, calls } = recordingRunner({ stderr });
		const count = await detectBlackFrames('/media/source.mp4', { run });
		expect(count).toBe(2);
		expect(calls[0]?.args).toContain('blackdetect=d=0.1:pix_th=0.1');
	});

	it('returns zero when ffmpeg reports no black segments', async () => {
		const { run } = recordingRunner({ stderr: 'frame=  100 fps=0.0' });
		expect(await detectBlackFrames('/media/source.mp4', { run })).toBe(0);
	});

	it('honours a raised minimum duration when parsing segments', async () => {
		const stderr = [
			'black_start:0 black_end:0.2 black_duration:0.2',
			'black_start:5 black_end:7 black_duration:2'
		].join('\n');
		const { run } = recordingRunner({ stderr });
		expect(await detectBlackFrames('/media/source.mp4', { run, minDurationSeconds: 1 })).toBe(1);
	});

	it('refuses invalid detection options', async () => {
		const { run } = recordingRunner();
		await expect(
			detectBlackFrames('/media/source.mp4', { run, pixelThreshold: 2 })
		).rejects.toThrow('analysis_blackdetect_options_invalid');
	});
});
