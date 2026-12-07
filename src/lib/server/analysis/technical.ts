// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { execFile } from 'node:child_process';
import { z } from 'zod';
import { parseTechnicalReport, type TechnicalReport } from './contracts.ts';

export interface CommandResult {
	stdout: string;
	stderr: string;
}

export type CommandRunner = (command: string, args: readonly string[]) => Promise<CommandResult>;

function resolveFfmpegBin(): string {
	return process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg';
}

function resolveFfprobeBin(): string {
	return process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
}

/**
 * The production runner. Commands that exit non-zero reject; callers translate
 * the rejection into their own refusal class, never a silent fallback.
 */
export const defaultCommandRunner: CommandRunner = (command, args) =>
	new Promise((resolve, reject) => {
		const resolvedCommand =
			command === 'ffmpeg'
				? resolveFfmpegBin()
				: command === 'ffprobe'
					? resolveFfprobeBin()
					: command;
		execFile(
			resolvedCommand,
			[...args],
			{ maxBuffer: 64 * 1024 * 1024, timeout: 120_000 },
			(error, stdout, stderr) => {
				if (error) reject(error);
				else resolve({ stdout: String(stdout), stderr: String(stderr) });
			}
		);
	});

const streamSchema = z
	.object({
		codec_type: z.string().optional(),
		codec_name: z.string().optional(),
		width: z.number().optional(),
		height: z.number().optional(),
		channels: z.number().optional(),
		avg_frame_rate: z.string().optional(),
		r_frame_rate: z.string().optional()
	})
	.passthrough();

const probeSchema = z
	.object({
		streams: z.array(streamSchema).min(1),
		format: z
			.object({ duration: z.string().optional() })
			.passthrough()
			.optional()
	})
	.passthrough();
type ProbeDocument = z.infer<typeof probeSchema>;

function parseRate(rate: string | undefined): number | undefined {
	if (!rate) return undefined;
	const [numerator, denominator] = rate.split('/');
	const top = Number(numerator);
	const bottom = denominator === undefined ? 1 : Number(denominator);
	if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= 0 || bottom <= 0) return undefined;
	const value = top / bottom;
	if (!Number.isFinite(value) || value <= 0) return undefined;
	return Math.round(value * 1000) / 1000;
}

function parseSeconds(value: string | undefined): number | undefined {
	if (value === undefined) return undefined;
	const seconds = Number(value);
	if (!Number.isFinite(seconds) || seconds < 0) return undefined;
	return seconds;
}

function toReport(document: ProbeDocument): TechnicalReport {
	const video = document.streams.find((stream) => stream.codec_type === 'video');
	if (!video) throw new Error('analysis_probe_invalid');
	const audio = document.streams.find((stream) => stream.codec_type === 'audio');
	const fps = parseRate(video.r_frame_rate) ?? parseRate(video.avg_frame_rate);
	const durationSeconds = parseSeconds(document.format?.duration);
	if (
		!video.codec_name ||
		typeof video.width !== 'number' ||
		typeof video.height !== 'number' ||
		!Number.isInteger(video.width) ||
		!Number.isInteger(video.height) ||
		video.width <= 0 ||
		video.height <= 0 ||
		fps === undefined ||
		durationSeconds === undefined
	) {
		throw new Error('analysis_probe_invalid');
	}
	const report: TechnicalReport = {
		durationSeconds,
		width: video.width,
		height: video.height,
		fps,
		videoCodec: video.codec_name
	};
	if (audio?.codec_name) report.audioCodec = audio.codec_name;
	if (typeof audio?.channels === 'number' && Number.isInteger(audio.channels) && audio.channels > 0)
		report.audioChannels = audio.channels;
	return report;
}

export interface ProbeOptions {
	run?: CommandRunner;
}

/** Probe a media file with ffprobe and refuse malformed JSON with `analysis_probe_invalid`. */
export async function probeTechnical(
	path: string,
	options: ProbeOptions = {}
): Promise<TechnicalReport> {
	if (typeof path !== 'string' || !path.trim()) throw new Error('analysis_probe_path_invalid');
	const run = options.run ?? defaultCommandRunner;
	let stdout: string;
	try {
		const result = await run('ffprobe', [
			'-v',
			'error',
			'-print_format',
			'json',
			'-show_format',
			'-show_streams',
			path
		]);
		stdout = result.stdout;
	} catch {
		throw new Error('analysis_probe_failed');
	}
	let raw: unknown;
	try {
		raw = JSON.parse(stdout);
	} catch {
		throw new Error('analysis_probe_invalid');
	}
	const parsed = probeSchema.safeParse(raw);
	if (!parsed.success) throw new Error('analysis_probe_invalid');
	return parseTechnicalReport(toReport(parsed.data));
}

export interface PosterOptions {
	run?: CommandRunner;
}

/** Extract one still frame at `atSeconds` and return the written path. */
export async function extractPoster(
	path: string,
	atSeconds: number,
	outPath: string,
	options: PosterOptions = {}
): Promise<string> {
	if (typeof path !== 'string' || !path.trim()) throw new Error('analysis_poster_path_invalid');
	if (typeof outPath !== 'string' || !outPath.trim())
		throw new Error('analysis_poster_output_invalid');
	if (!Number.isFinite(atSeconds) || atSeconds < 0 || atSeconds > 86_400)
		throw new Error('analysis_poster_time_invalid');
	const run = options.run ?? defaultCommandRunner;
	try {
		await run('ffmpeg', [
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-ss',
			String(atSeconds),
			'-i',
			path,
			'-frames:v',
			'1',
			'-y',
			outPath
		]);
	} catch {
		throw new Error('analysis_poster_failed');
	}
	return outPath;
}

export interface BlackFrameOptions {
	run?: CommandRunner;
	minDurationSeconds?: number;
	pixelThreshold?: number;
}

const blackFramePattern =
	/black_start:\s*([0-9]+(?:\.[0-9]+)?)\s+black_end:\s*([0-9]+(?:\.[0-9]+)?)\s+black_duration:\s*([0-9]+(?:\.[0-9]+)?)/g;

/** Count black segments reported by ffmpeg's blackdetect filter. */
export async function detectBlackFrames(
	path: string,
	options: BlackFrameOptions = {}
): Promise<number> {
	if (typeof path !== 'string' || !path.trim())
		throw new Error('analysis_blackdetect_path_invalid');
	const minDurationSeconds = options.minDurationSeconds ?? 0.1;
	const pixelThreshold = options.pixelThreshold ?? 0.1;
	if (!Number.isFinite(minDurationSeconds) || minDurationSeconds <= 0 || minDurationSeconds > 3_600)
		throw new Error('analysis_blackdetect_options_invalid');
	if (!Number.isFinite(pixelThreshold) || pixelThreshold <= 0 || pixelThreshold > 1)
		throw new Error('analysis_blackdetect_options_invalid');
	const run = options.run ?? defaultCommandRunner;
	let stderr: string;
	try {
		const result = await run('ffmpeg', [
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'info',
			'-i',
			path,
			'-an',
			'-vf',
			`blackdetect=d=${minDurationSeconds}:pix_th=${pixelThreshold}`,
			'-f',
			'null',
			'-'
		]);
		stderr = result.stderr;
	} catch {
		throw new Error('analysis_blackdetect_failed');
	}
	let count = 0;
	for (const match of stderr.matchAll(blackFramePattern)) {
		const duration = Number(match[3]);
		if (Number.isFinite(duration) && duration >= minDurationSeconds) count += 1;
	}
	return count;
}
