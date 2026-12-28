// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Brand one source video with an AIMVS finishing template using the product's
// own finishing code path (createShowFinishingProfile -> compileFinishingRenderPlan
// -> compileNativeFinishingCommand). This is the native-ffmpeg adapter the
// supervised sidecar executes; it is the same plan/command the desktop app
// produces, run headlessly for production testing and operator review.

import { createHash, randomBytes } from 'node:crypto';
import {
	closeSync,
	existsSync,
	mkdirSync,
	openSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync
} from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { cpus } from 'node:os';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { createShowFinishingProfile } from '../src/lib/finishing/presets.ts';
import { compileFinishingRenderPlan } from '../src/lib/finishing/render-plan.ts';
import {
	compileNativeFinishingCommand,
	logoStillSource
} from '../src/lib/server/quality/native-finishing.ts';
import { writeOmarchyMediaSidecarAtomicSync } from '../src/lib/server/omarchy-media-sidecar.ts';

const cwd = process.cwd();

/**
 * @param {string} envKey
 * @param {string} fallback
 */
function resolveBinary(envKey, fallback) {
	const value = process.env[envKey]?.trim();
	return value || fallback;
}

/**
 * @param {string | null | undefined} explicitLogoPath
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveWatermarkLogoPath(explicitLogoPath, env = process.env) {
	const raw =
		(typeof explicitLogoPath === 'string' && explicitLogoPath.trim()) ||
		(typeof env?.SHOWRUNNER_WATERMARK_LOGO_PATH === 'string' &&
			env.SHOWRUNNER_WATERMARK_LOGO_PATH.trim()) ||
		'';
	if (!raw) return null;
	const candidate = resolve(cwd, raw);
	return existsSync(candidate) ? candidate : null;
}

function resolveFfmpegThreads() {
	const raw = process.env.MEDIA_STUDIO_FFMPEG_THREADS?.trim();
	if (raw) {
		const parsed = Number.parseInt(raw, 10);
		if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 64) return parsed;
	}
	if (process.platform === 'linux') {
		return Math.max(2, Math.min(8, cpus().length - 2));
	}
	return null;
}

/**
 * @param {string} fileName
 * @param {string} [explicitPath]
 */
function resolveFontFile(fileName, explicitPath) {
	if (explicitPath) return resolve(cwd, explicitPath);
	const fontDir = process.env.MEDIA_STUDIO_FONT_DIR?.trim();
	const runtimeRoot = process.env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		...(fontDir ? [resolve(fontDir, fileName)] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'build', 'client', 'fonts', fileName)] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'static', 'fonts', fileName)] : []),
		resolve(cwd, 'static', 'fonts', fileName)
	];
	return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

/**
 * @param {string} file
 */
export function probeVideo(file) {
	const ffprobeBin = resolveBinary('MEDIA_STUDIO_FFPROBE_PATH', 'ffprobe');
	const args = [
		'-v',
		'error',
		'-show_entries',
		'stream=codec_type,codec_name,width,height,start_time,duration,avg_frame_rate,r_frame_rate,nb_frames:stream_disposition=attached_pic:format=start_time,duration',
		'-of',
		'json',
		file
	];
	let result = spawnSync(ffprobeBin, args, {
		encoding: 'utf8',
		stdio: ['ignore', 'pipe', 'pipe'],
		timeout: 30_000
	});
	/** @type {NodeJS.ErrnoException | undefined} */
	let err = result.error;
	if (
		result.status !== 0 &&
		(err?.code === 'ETIMEDOUT' ||
			result.signal === 'SIGTERM' ||
			/(input\/output error|resource temporarily unavailable|stale file handle)/i.test(
				result.stderr ?? ''
			))
	) {
		result = spawnSync(ffprobeBin, args, {
			encoding: 'utf8',
			stdio: ['ignore', 'pipe', 'pipe'],
			timeout: 30_000
		});
		err = result.error;
	}
	if (result.status !== 0) {
		const reason =
			err?.code === 'ETIMEDOUT'
				? 'timeout'
				: (result.stderr ?? '').trim().slice(-300) || `exit ${result.status}`;
		throw new Error(`ffprobe_failed: ${reason}`);
	}
	const parsed = JSON.parse(result.stdout);
	/** @type {Array<{codec_type: string, codec_name: string, disposition?: {attached_pic?: number}, width?: number, height?: number, start_time?: string, duration?: string, avg_frame_rate?: string, r_frame_rate?: string, nb_frames?: string}>} */
	const streams = parsed.streams ?? [];
	const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
	if (!video?.width || !video.height) throw new Error('branding_picture_missing');
	const durationSeconds = Number(parsed.format?.duration);
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0)
		throw new Error('source_duration_invalid');
	const origin = Number(parsed.format?.start_time ?? 0);
	/** @param {typeof streams[number]} stream */
	const clock = (stream) => ({
		start: Number(stream.start_time ?? origin) - origin,
		duration: Number(stream.duration),
		codec: stream.codec_name
	});
	const [num, den] = (video.avg_frame_rate ?? '').split('/').map(Number);
	const [rNum, rDen] = (video.r_frame_rate ?? '').split('/').map(Number);
	return {
		sourcePath: file,
		width: video.width,
		height: video.height,
		durationSeconds,
		video: clock(video),
		frameCount: Number(video.nb_frames),
		fps: num / den,
		rFps: rDen > 0 ? rNum / rDen : num / den,
		audio: streams.filter((s) => s.codec_type === 'audio').map(clock)
	};
}

/**
 * Count video packets with non-negative presentation timestamps. QuickTime
 * edit lists (`elst`) clip negative-PTS pre-roll packets before t=0 while
 * `ffprobe`'s stream `nb_frames` still counts every raw packet in the track.
 * Called only when `verifyBrandedOutput` detects a frame-count shortfall.
 * @param {string} file
 * @returns {number | null}
 */
function countPresentedVideoPackets(file) {
	if (!file || !existsSync(file)) return null;
	const ffprobeBin = resolveBinary('MEDIA_STUDIO_FFPROBE_PATH', 'ffprobe');
	const result = spawnSync(
		ffprobeBin,
		[
			'-v',
			'error',
			'-select_streams',
			'v:0',
			'-show_entries',
			'packet=pts_time',
			'-of',
			'csv=p=0',
			file
		],
		{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30_000 }
	);
	if (result.status !== 0) return null;
	let presented = 0;
	for (const line of (result.stdout ?? '').split(/\r?\n/u)) {
		const trimmed = line.trim();
		if (!trimmed) continue;
		const pts = Number(trimmed);
		if (!Number.isFinite(pts) || pts >= -0.0005) presented += 1;
	}
	return presented;
}

/**
 * Count non-picture access units (e.g. trailing 5-byte H.264 EOS/AUD NALs)
 * reported by FFmpeg during decode so `nb_frames` packet counts match
 * actual decoded pictures.
 * @param {string | null | undefined} stderr
 */
function countNonPictureAccessUnits(stderr) {
	if (!stderr) return 0;
	const matches = stderr.match(/missing picture in access unit/giu);
	return matches ? matches.length : 0;
}

/**
 * A container end time cannot prove either individual stream's end.
 * @param {ReturnType<typeof probeVideo>} source
 */
function requireSourceDurations(source) {
	if (!Number.isFinite(source.video.duration) || source.video.duration <= 0)
		throw new Error('branding_source_picture_duration_unknown');
	if (source.audio.some((track) => !Number.isFinite(track.duration) || track.duration <= 0))
		throw new Error('branding_source_audio_duration_unknown');
}

/**
 * Verify each mapped stream before replacing an existing review copy. A long
 * audio track can hide lost video in the MP4's aggregate duration.
 * @param {ReturnType<typeof probeVideo>} source
 * @param {string} file
 * @param {boolean} preserveCadence
 * @param {{ nonPictureAccessUnits?: number }} [options]
 */
export function verifyBrandedOutput(source, file, preserveCadence, options = {}) {
	requireSourceDurations(source);
	const output = probeVideo(file);
	if (!Number.isFinite(output.fps) || output.fps <= 0 || output.video.codec !== 'h264')
		throw new Error('branding_video_invalid');
	const tolerance = 1 / output.fps + 0.000001;
	/**
	 * @param {typeof source.video} before
	 * @param {typeof output.video} after
	 * @param {number} limit
	 */
	const aligned = (before, after, limit) =>
		Number.isFinite(after.duration) &&
		after.duration > 0 &&
		Math.abs(before.start - after.start) <= limit &&
		Math.abs(before.start + before.duration - (after.start + after.duration)) <= limit;

	// VFR inputs (e.g. iPhone/QuickTime 60/120 Hz timebase with ~30 fps average)
	// can round the final packet duration by tens of milliseconds when remuxed
	// to MP4 even though every single picture is preserved verbatim.
	const isVfrExactFrameMatch =
		Number.isFinite(source.rFps) &&
		source.rFps > 0 &&
		Math.abs(source.rFps - source.fps) > 0.5 &&
		source.frameCount > 0 &&
		output.frameCount === source.frameCount;
	const videoEndTolerance = isVfrExactFrameMatch ? Math.max(tolerance, 0.15) : tolerance;
	const videoClockOk =
		Number.isFinite(output.video.duration) &&
		output.video.duration > 0 &&
		Math.abs(source.video.start - output.video.start) <= tolerance &&
		Math.abs(
			source.video.start + source.video.duration - (output.video.start + output.video.duration)
		) <= videoEndTolerance;

	let frameCountOk =
		!preserveCadence || !(source.frameCount > 0) || source.frameCount === output.frameCount;
	if (!frameCountOk && videoClockOk && output.frameCount < source.frameCount) {
		const nonPictureAus = Number.isFinite(options.nonPictureAccessUnits)
			? Math.max(0, Math.floor(Number(options.nonPictureAccessUnits)))
			: 0;
		const presentedPackets = source.sourcePath
			? countPresentedVideoPackets(source.sourcePath)
			: null;
		const expectedFrames =
			(presentedPackets !== null && presentedPackets <= source.frameCount
				? presentedPackets
				: source.frameCount) - nonPictureAus;
		if (output.frameCount === expectedFrames) {
			frameCountOk = true;
		}
	}

	if (!videoClockOk || !frameCountOk) throw new Error('branding_picture_clock_mismatch');
	// Allow AAC packet rounding, but never lose or gain a mapped track.
	if (
		source.audio.length !== output.audio.length ||
		source.audio.some(
			(audio, i) => output.audio[i].codec !== 'aac' || !aligned(audio, output.audio[i], 0.05)
		)
	)
		throw new Error('branding_audio_clock_mismatch');
	if (Math.abs(source.durationSeconds - output.durationSeconds) > Math.max(videoEndTolerance, 0.05))
		throw new Error('branding_duration_mismatch');
	return output;
}

/**
 * @param {import('node:child_process').SpawnSyncReturns<string>} run
 */
function classifyBrandFfmpegFailure(run) {
	const stderr = String(run.stderr ?? '').trim();
	/** @type {NodeJS.ErrnoException | undefined} */
	const err = run.error;
	const timedOut = err?.code === 'ETIMEDOUT' || run.signal === 'SIGTERM';
	if (timedOut) {
		return { kind: 'transient', code: 'ffmpeg_timeout', detail: stderr.slice(-300) || 'timed out' };
	}
	if (/(no space left on device|enospc|read-only file system|permission denied)/i.test(stderr)) {
		return { kind: 'permanent', code: 'disk_or_permission_error', detail: stderr.slice(-300) };
	}
	if (
		/(invalid data found|moov atom not found|does not contain any stream|no such file or directory|could not find codec parameters)/i.test(
			stderr
		)
	) {
		return { kind: 'permanent', code: 'corrupt_or_missing_input', detail: stderr.slice(-300) };
	}
	if (
		/(videotoolbox|vtenc|h264_videotoolbox|cannot create compression session|h264_vaapi|vaapi|vaInitialize|Failed to initialise VAAPI connection|h264_nvenc|nvenc|Cannot load libcuda|No NVENC capable devices|OpenEncodeSessionEx failed)/i.test(
			stderr
		)
	) {
		return {
			kind: 'hardware_fallback',
			code: 'encoder_hardware_failed',
			detail: stderr.slice(-300)
		};
	}
	if (
		/(resource temporarily unavailable|input\/output error|stale file handle|broken pipe)/i.test(
			stderr
		)
	) {
		return { kind: 'transient', code: 'ffmpeg_transient_io', detail: stderr.slice(-300) };
	}
	return {
		kind: 'unknown',
		code: `ffmpeg_exit_${run.status ?? 'null'}`,
		detail: stderr.slice(-300)
	};
}

/**
 * @param {string} ffmpegBin
 * @param {string[]} primaryArgs
 * @param {string[] | null} fallbackArgs
 * @param {string} tmpOutputFile
 * @param {number} durationSeconds
 */
function runFfmpegWithRecovery(
	ffmpegBin,
	primaryArgs,
	fallbackArgs,
	tmpOutputFile,
	durationSeconds
) {
	const timeoutMs = Math.min(30 * 60_000, Math.max(180_000, Math.round(durationSeconds * 6_000)));
	/** @param {string[]} args */
	const invoke = (args) =>
		spawnSync(ffmpegBin, args, {
			encoding: 'utf8',
			stdio: ['ignore', 'ignore', 'pipe'],
			maxBuffer: 16 * 1024 * 1024,
			timeout: timeoutMs
		});
	const cleanTmp = () => {
		try {
			if (existsSync(tmpOutputFile)) unlinkSync(tmpOutputFile);
		} catch {
			// ignore
		}
	};

	let run = invoke(primaryArgs);
	if (run.status === 0) return run;

	const failure = classifyBrandFfmpegFailure(run);
	if (failure.detail)
		process.stderr.write(`[brand-ffmpeg] primary failed (${failure.code}): ${failure.detail}\n`);

	// Fail fast on permanent disk/corrupt-input errors without wasting CPU on software fallback
	if (failure.kind === 'permanent') {
		throw new Error(`${failure.code}: ${failure.detail}`);
	}

	// Retry once on transient I/O or timeout with primary encoder
	if (failure.kind === 'transient') {
		cleanTmp();
		run = invoke(primaryArgs);
		if (run.status === 0) return run;
	}

	// Automatic software fallback when VideoToolbox fails (headless Mac / session exhaustion / encoder glitch)
	if (fallbackArgs) {
		cleanTmp();
		run = invoke(fallbackArgs);
		if (run.status === 0) return run;
		const fallbackFail = classifyBrandFfmpegFailure(run);
		if (fallbackFail.detail) {
			process.stderr.write(
				`[brand-ffmpeg] software fallback failed (${fallbackFail.code}): ${fallbackFail.detail}\n`
			);
		}
		throw new Error(`${fallbackFail.code}: ${fallbackFail.detail || `exit ${run.status}`}`);
	}

	throw new Error(`${failure.code}: ${failure.detail || `exit ${run.status}`}`);
}

/**
 * @param {string} fileName
 */
export function titleFromFileName(fileName) {
	return basename(fileName, extname(fileName))
		.replace(/__upload-.*$/u, '')
		.replace(/[_]+/gu, ' ')
		.trim();
}

/**
 * Deterministic delivery path for a source/template pair (idempotent re-runs).
 * `variantId` is an optional stable disambiguator so two sources that share a
 * basename (e.g. from different directories) do not resolve to one output.
 * @param {{ source: string; presetId?: string; outDir?: string; variantId?: string }} options
 */
export function brandedOutputPath(options) {
	const source = resolve(cwd, options.source);
	const presetId = options.presetId ?? 'collection-standard';
	const outDir = resolve(cwd, options.outDir ?? '.media-studio/branded');
	const stem = basename(source, extname(source));
	const variant = options.variantId ? `__${options.variantId}` : '';
	return resolve(outDir, `${stem}${variant}__${presetId}.mp4`);
}

/**
 * @param {unknown} text
 * @param {number} [maxChars]
 */
function sanitizeBroadcastText(text, maxChars = 120) {
	const cleaned = String(text)
		.replace(
			/\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|[\uFE0E\uFE0F]|\u200D|\u20E3/gu,
			''
		)
		.replace(/\s+/gu, ' ')
		.trim();
	if (cleaned.length <= maxChars) return cleaned;
	return `${cleaned.slice(0, maxChars - 1).trimEnd()}\u2026`;
}

/**
 * @param {unknown} text
 */
function escapeCollectionDrawtext(text) {
	// With `expansion=none` on drawtext, `%` is literal (must NOT be replaced with `\%` or `%%`,
	// which crashes FFmpeg 9+ with `Stray %` or doubles percent signs).
	return sanitizeBroadcastText(text)
		.replace(/\\/gu, '\\\\\\\\')
		.replace(/:/gu, '\\:')
		.replace(/'/gu, '\u2019')
		.replace(/,/gu, '\\,')
		.replace(/;/gu, '\\;')
		.replace(/\[/gu, '\\[')
		.replace(/\]/gu, '\\]');
}

/**
 * @param {unknown} value
 */
function escapeFilterFilePath(value) {
	return String(value)
		.replace(/\\/gu, '\\\\')
		.replace(/:/gu, '\\:')
		.replace(/'/gu, "\\'")
		.replace(/,/gu, '\\,')
		.replace(/;/gu, '\\;')
		.replace(/\[/gu, '\\[')
		.replace(/\]/gu, '\\]');
}

/**
 * @param {string} path
 * @param {number} width
 */
function stationMark(path, width) {
	return `${logoStillSource(resolve(path))},scale=${width}:-2:flags=lanczos,format=rgba,colorchannelmixer=aa=0.95[logo]`;
}

/**
 * @param {string} filePath
 */
export function sha256File(filePath) {
	const hash = createHash('sha256');
	const fd = openSync(filePath, 'r');
	const chunk = Buffer.allocUnsafe(1024 * 1024);
	try {
		for (;;) {
			const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
			if (bytesRead === 0) break;
			hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
		}
	} finally {
		closeSync(fd);
	}
	return hash.digest('hex');
}

/**
 * @param {{
 *   source: string;
 *   outputFile: string;
 *   durationSeconds: number;
 *   logoPath?: string | null;
 *   fontPath: string;
 *   encoder: import('../src/lib/finishing/contracts.ts').FinishingEncoder | 'linux-vaapi-h264' | 'h264_vaapi' | 'linux-nvenc-h264' | 'h264_nvenc';
 *   attribution?: { title?: string; creator?: string; platform?: string; handles?: string };
 *   handleOnly?: boolean;
 * }} options
 */
export function buildCollectionStandardArgs(options) {
	const {
		source,
		outputFile,
		durationSeconds,
		logoPath,
		fontPath,
		encoder,
		attribution,
		handleOnly = false
	} = options;
	// AI Music Video Show broadcast collection standard (1920x1080):
	// - Official minimal-logo-white.png (1920x876) scaled to 196px wide in top-right with
	//   generous broadcast clear space (36px right, 32px top; zero color distortion).
	// - Official Poppins Medium (poppins-500-normal.ttf) at 50px, clean white 3-line stacked
	//   lower-left attribution locked to exact typographic baselines (`y=baseline-ascent`,
	//   uniform 64px baseline-to-baseline rhythm = 1.28x leading) so descenders (`g, p, y`),
	//   parentheses, accents (`í, ñ`), and ALL-CAPS never shift line spacing or collide.
	// - Bumper preset (`handleOnly = true`, default for clips < 45s): renders ONLY the 1-line
	//   social media attribution handle at baseline 1032 alongside the top-right channel mark.
	// - Timing: 0.0–5.0s (0.4s fade-out) and final 5.0s (0.4s fade-in).
	const W = 1920;
	const H = 1080;
	const logoWidth = 196;
	const logoRightMargin = 36;
	const logoTopMargin = 32;
	const fontSize = 50;
	const xPos = 32;

	const lines = [];
	const title = String(attribution?.title ?? '').trim();
	const creator = String(attribution?.creator ?? '').trim();
	const rawHandles = String(attribution?.handles ?? '').trim();
	const rawPlatform = String(attribution?.platform ?? '')
		.trim()
		.replace(/:$/u, '');
	if (!handleOnly && title) lines.push(title);
	if (!handleOnly && creator) lines.push(creator);
	if (rawHandles) {
		const handleLines = rawHandles
			.split(/\r?\n/u)
			.map((part) => part.trim())
			.filter(Boolean);
		for (const part of handleLines) {
			const socialLine = /^(?:X|IG|YT|TikTok|Suno|Udio|YouTube|Instagram|Spotify|FB):/u.test(part)
				? part
				: rawPlatform
					? `${rawPlatform}: ${part}`
					: part;
			lines.push(socialLine);
		}
	}

	const sanitizedLines = lines
		.map((raw) => ({ raw: sanitizeBroadcastText(raw), esc: escapeCollectionDrawtext(raw) }))
		.filter((entry) => entry.raw.length > 0);

	// Baseline coordinates (px from top of 1080p frame) bottom-anchored at 1032 with
	// exact 64px leading so 1, 2, 3, or 4+ stacked attribution lines never overlap.
	const baselines = sanitizedLines.map(
		(_entry, index) => 1032 - (sanitizedLines.length - 1 - index) * 64
	);

	const introHold = Math.min(4.6, Math.max(0.5, durationSeconds - 0.4));
	const introEnd = Math.min(5.0, durationSeconds);
	const closingStart = Math.max(introEnd + 0.5, durationSeconds - 5.0);
	const closingFull = Math.min(durationSeconds, closingStart + 0.4);
	const alphaExpr =
		durationSeconds <= 6
			? `if(lt(t,${introHold.toFixed(3)}),1,max(0,(${introEnd.toFixed(3)}-t)/0.4))`
			: `if(lt(t,${introHold.toFixed(3)}),1,if(lt(t,${introEnd.toFixed(3)}),(${introEnd.toFixed(3)}-t)/0.4,if(lt(t,${closingStart.toFixed(3)}),0,if(lt(t,${closingFull.toFixed(3)}),(t-${closingStart.toFixed(3)})/0.4,1))))`;

	const escapedFont = escapeFilterFilePath(fontPath);
	const drawFilters = sanitizedLines.map(({ raw, esc }, index) => {
		const lineFontSize =
			raw.length > 44 ? Math.max(28, Math.round(fontSize * (44 / raw.length))) : fontSize;
		return `drawtext=fontfile=${escapedFont}:expansion=none:text='${esc}':x=${xPos}:y=${baselines[index]}-ascent:fontsize=${lineFontSize}:fontcolor=white:shadowx=2:shadowy=2:shadowcolor=black@0.55:alpha='${alphaExpr}'`;
	});

	const filterStages = [
		`[0:V:0]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[base]`
	];
	let current = 'base';
	const hasLogo = Boolean(logoPath && existsSync(logoPath));
	if (hasLogo && logoPath) {
		filterStages.push(
			stationMark(logoPath, logoWidth),
			`[${current}][logo]overlay=x=W-w-${logoRightMargin}:y=${logoTopMargin}[bugged]`
		);
		current = 'bugged';
	}
	const isVaapi = encoder === 'linux-vaapi-h264' || encoder === 'h264_vaapi';
	const isNvenc = encoder === 'linux-nvenc-h264' || encoder === 'h264_nvenc';
	const finalPixelStage = isVaapi ? 'format=nv12,hwupload' : 'format=yuv420p';
	if (drawFilters.length > 0) {
		filterStages.push(`[${current}]${drawFilters.join(',')},${finalPixelStage}[vout]`);
	} else {
		filterStages.push(`[${current}]${finalPixelStage}[vout]`);
	}

	const ffmpegThreads = resolveFfmpegThreads();
	const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];
	if (isVaapi) {
		args.push(
			'-vaapi_device',
			process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128'
		);
	}
	if (ffmpegThreads !== null) {
		args.push('-filter_complex_threads', String(ffmpegThreads));
	}
	args.push('-i', source);
	args.push('-filter_complex', filterStages.join(';'), '-map', '[vout]', '-map', '0:a?');
	// Keep the demuxer's common clock even when a metadata or format change
	// reinitializes the video graph. Filter-local STARTPTS would restart at zero.
	args.push('-fps_mode:v', 'passthrough', '-enc_time_base:v', 'demux');
	if (ffmpegThreads !== null) {
		args.push('-threads', String(ffmpegThreads));
	}
	if (encoder === 'mac-hardware-h264') {
		args.push('-c:v', 'h264_videotoolbox', '-b:v', '12M', '-maxrate', '16M', '-bufsize', '24M');
	} else if (isNvenc) {
		args.push(
			'-c:v',
			'h264_nvenc',
			'-preset',
			'p4',
			'-b:v',
			'12M',
			'-maxrate',
			'16M',
			'-bufsize',
			'24M'
		);
	} else if (isVaapi) {
		args.push(
			'-c:v',
			'h264_vaapi',
			'-bf',
			'0',
			'-b:v',
			'12M',
			'-maxrate',
			'16M',
			'-bufsize',
			'24M'
		);
	} else {
		args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18');
	}
	if (!isVaapi) {
		args.push('-pix_fmt', 'yuv420p');
	}
	args.push(
		'-colorspace',
		'bt709',
		'-color_primaries',
		'bt709',
		'-color_trc',
		'bt709',
		'-color_range',
		'tv',
		'-c:a',
		'aac',
		'-ac',
		'2',
		'-b:a',
		'192k',
		'-ar',
		'48000',
		'-metadata',
		'comment=Finished by Showrunner Media Studio (Collection Standard)',
		'-movflags',
		'+faststart',
		'-f',
		'mp4',
		outputFile
	);
	return {
		args,
		width: W,
		height: H,
		overlays: [
			...(hasLogo ? ['aimvs-channel-mark'] : []),
			'showrunner-opening-credit',
			'showrunner-closing-credit'
		]
	};
}

/**
 * @param {{
 *   source: string;
 *   outputFile: string;
 *   durationSeconds: number;
 *   logoPath?: string | null;
 *   fontPath: string;
 *   encoder?: import('../src/lib/finishing/contracts.ts').FinishingEncoder | string;
 *   attribution?: { title?: string; creator?: string; platform?: string; handles?: string };
 * }} options
 */
export function buildShortEpisodicArgs(options) {
	const { source, outputFile, durationSeconds, logoPath, fontPath, encoder, attribution } = options;
	// Short Film / Episodic Short broadcast treatment (1920x1080):
	// Distinct from music videos (which use 3-line stacked lower-left credits) so viewers
	// are immediately cued that this is narrative/short-film/episodic programming:
	// - Single horizontal line anchored at bottom center:
	//     Creator name | Video Title | social handle
	// - Intro & Outro motion (identical):
	//     slides in from off-screen right (0.6s cubic ease-out) -> holds centered (7.0s)
	//     -> slides out off-screen left (0.6s cubic ease-in).
	// - Official top-right AIMVS channel mark retained for broadcast continuity.
	const W = 1920;
	const H = 1080;
	const logoWidth = 196;
	const logoRightMargin = 36;
	const logoTopMargin = 32;
	const baseFontSize = 44;
	const baselineY = 1032;

	const creator = String(attribution?.creator ?? '').trim();
	const title = String(attribution?.title ?? '').trim();
	const rawHandles = String(attribution?.handles ?? '').trim();
	const rawPlatform = String(attribution?.platform ?? '')
		.trim()
		.replace(/:$/u, '');
	let socialPart = '';
	if (rawHandles) {
		const primaryHandle = rawHandles
			.split(/\r?\n/u)
			.map((part) => part.trim())
			.filter(Boolean)[0];
		if (primaryHandle) {
			socialPart = /^(?:X|IG|YT|TikTok|Suno|Udio|YouTube|Instagram|Spotify|FB):/u.test(
				primaryHandle
			)
				? primaryHandle
				: rawPlatform
					? `${rawPlatform}: ${primaryHandle}`
					: primaryHandle;
		}
	}

	const parts = [creator, title, socialPart]
		.map((part) => sanitizeBroadcastText(part, 72))
		.filter(Boolean);
	const rawLine = parts.join(' | ');
	const escLine = escapeCollectionDrawtext(rawLine);

	// Auto-fit single line inside 1720px safe horizontal width (100px side margins at 1080p)
	const lineFontSize =
		rawLine.length > 68
			? Math.max(24, Math.round(baseFontSize * (68 / rawLine.length)))
			: baseFontSize;

	const slideIn = 0.6;
	const hold = 7.0;
	const slideOut = 0.6;
	const fullWindow = slideIn + hold + slideOut; // 8.2s

	const dur = Math.max(1.5, Number(durationSeconds) || 0);
	const introEnd = Math.min(fullWindow, dur);
	const introSlideInEnd = Math.min(slideIn, introEnd * 0.25);
	const introHoldEnd = Math.max(introSlideInEnd, introEnd - Math.min(slideOut, introEnd * 0.25));
	const introOutDur = Math.max(0.1, introEnd - introHoldEnd);
	const introInDur = Math.max(0.1, introSlideInEnd);

	const hasOutro = dur >= introEnd + 2.0;
	const outroStart = hasOutro ? Math.max(introEnd + 0.5, dur - fullWindow) : dur;
	const outroDur = hasOutro ? dur - outroStart : 0;
	const outroSlideInDur = hasOutro ? Math.min(slideIn, outroDur * 0.25) : slideIn;
	const outroSlideOutDur = hasOutro ? Math.min(slideOut, outroDur * 0.25) : slideOut;
	const outroSlideInEnd = outroStart + outroSlideInDur;
	const outroHoldEnd = Math.max(outroSlideInEnd, dur - outroSlideOutDur);

	/** @param {number} n */
	const f = (n) => n.toFixed(3);
	/**
	 * @param {number} t0
	 * @param {number} t1
	 * @param {number} t2
	 * @param {number} inDur
	 * @param {number} outDur
	 */
	const slideWindowX = (t0, t1, t2, inDur, outDur) =>
		`if(lt(t,${f(t1)}),((w-tw)/2)+(w-((w-tw)/2))*pow(1-((t-${f(t0)})/${f(inDur)}),3),if(lt(t,${f(t2)}),(w-tw)/2,((w-tw)/2)-(((w-tw)/2)+tw)*pow((t-${f(t2)})/${f(outDur)},3)))`;

	const introXExpr = slideWindowX(0, introSlideInEnd, introHoldEnd, introInDur, introOutDur);
	const xExpr = hasOutro
		? `if(lte(t,${f(introEnd)}),${introXExpr},${slideWindowX(outroStart, outroSlideInEnd, outroHoldEnd, outroSlideInDur, outroSlideOutDur)})`
		: introXExpr;
	const enableExpr = hasOutro
		? `between(t,0,${f(introEnd)})+between(t,${f(outroStart)},${f(dur)})`
		: `between(t,0,${f(introEnd)})`;

	const escapedFont = escapeFilterFilePath(fontPath);
	const drawFilter = rawLine
		? `drawtext=fontfile=${escapedFont}:expansion=none:text='${escLine}':x='${xExpr}':y=${baselineY}-ascent:fontsize=${lineFontSize}:fontcolor=white:shadowx=2:shadowy=2:shadowcolor=black@0.55:enable='${enableExpr}'`
		: '';

	const filterStages = [
		`[0:V:0]scale=${W}:${H}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos,pad=${W}:${H}:(ow-iw)/2:(oh-ih)/2:black,setsar=1[base]`
	];
	let current = 'base';
	const hasLogo = Boolean(logoPath && existsSync(logoPath));
	if (hasLogo && logoPath) {
		filterStages.push(
			stationMark(logoPath, logoWidth),
			`[${current}][logo]overlay=x=W-w-${logoRightMargin}:y=${logoTopMargin}[bugged]`
		);
		current = 'bugged';
	}
	const isVaapi = encoder === 'linux-vaapi-h264' || encoder === 'h264_vaapi';
	const isNvenc = encoder === 'linux-nvenc-h264' || encoder === 'h264_nvenc';
	const finalPixelStage = isVaapi ? 'format=nv12,hwupload' : 'format=yuv420p';
	if (drawFilter) {
		filterStages.push(`[${current}]${drawFilter},${finalPixelStage}[vout]`);
	} else {
		filterStages.push(`[${current}]${finalPixelStage}[vout]`);
	}

	const ffmpegThreads = resolveFfmpegThreads();
	const args = ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y'];
	if (isVaapi) {
		args.push(
			'-vaapi_device',
			process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128'
		);
	}
	if (ffmpegThreads !== null) {
		args.push('-filter_complex_threads', String(ffmpegThreads));
	}
	args.push('-i', source);
	args.push('-filter_complex', filterStages.join(';'), '-map', '[vout]', '-map', '0:a?');
	// Keep the demuxer's common clock even when a metadata or format change
	// reinitializes the video graph. Filter-local STARTPTS would restart at zero.
	args.push('-fps_mode:v', 'passthrough', '-enc_time_base:v', 'demux');
	if (ffmpegThreads !== null) {
		args.push('-threads', String(ffmpegThreads));
	}
	if (encoder === 'mac-hardware-h264') {
		args.push('-c:v', 'h264_videotoolbox', '-b:v', '12M', '-maxrate', '16M', '-bufsize', '24M');
	} else if (isNvenc) {
		args.push(
			'-c:v',
			'h264_nvenc',
			'-preset',
			'p4',
			'-b:v',
			'12M',
			'-maxrate',
			'16M',
			'-bufsize',
			'24M'
		);
	} else if (isVaapi) {
		args.push(
			'-c:v',
			'h264_vaapi',
			'-bf',
			'0',
			'-b:v',
			'12M',
			'-maxrate',
			'16M',
			'-bufsize',
			'24M'
		);
	} else {
		args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18');
	}
	if (!isVaapi) {
		args.push('-pix_fmt', 'yuv420p');
	}
	args.push(
		'-colorspace',
		'bt709',
		'-color_primaries',
		'bt709',
		'-color_trc',
		'bt709',
		'-color_range',
		'tv',
		'-c:a',
		'aac',
		'-ac',
		'2',
		'-b:a',
		'192k',
		'-ar',
		'48000',
		'-metadata',
		'comment=Finished by Showrunner Media Studio (Short Film / Episodic Short)',
		'-movflags',
		'+faststart',
		'-f',
		'mp4',
		outputFile
	);
	return {
		args,
		width: W,
		height: H,
		overlays: [
			...(hasLogo ? ['aimvs-channel-mark'] : []),
			'showrunner-short-episodic-opening-slide',
			...(hasOutro ? ['showrunner-short-episodic-closing-slide'] : [])
		]
	};
}

/**
 * Render one source video through the AIMVS finishing template.
 * Returns the delivery path, its digest, and the template's overlay ids.
 * @param {{
 *   source: string;
 *   outDir?: string;
 *   presetId?: import('../src/lib/finishing/presets.ts').ShowFinishingPresetId;
 *   encoder?: import('../src/lib/finishing/contracts.ts').FinishingEncoder;
 *   logoPath?: string | null;
 *   fontPath?: string;
 *   variantId?: string;
 *   attribution?: { title?: string; creator?: string; platform?: string; handles?: string };
 * }} options
 */
export function brandVideo(options) {
	const source = resolve(cwd, options.source);
	if (!existsSync(source)) throw new Error(`source_not_found: ${source}`);
	/** @type {import('../src/lib/finishing/presets.ts').ShowFinishingPresetId} */
	const presetId = options.presetId ?? 'collection-standard';
	/** @type {import('../src/lib/finishing/contracts.ts').FinishingEncoder} */
	const encoder =
		options.encoder ?? (process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264');
	const logoPath = resolveWatermarkLogoPath(options.logoPath);
	const customBrandingFont = process.env.SHOWRUNNER_BRANDING_FONT_PATH?.trim() ?? '';
	const hasCustomBrandingFont = customBrandingFont.length > 0 && existsSync(customBrandingFont);
	const interFontPath = hasCustomBrandingFont
		? customBrandingFont
		: resolveFontFile('inter-700-normal.ttf', options.fontPath);
	const poppinsMediumPath = resolveFontFile('poppins-500-normal.ttf');
	const poppinsRegularPath = resolveFontFile('poppins-400-normal.ttf');
	const poppinsBoldPath = resolveFontFile('poppins-700-normal.ttf');
	const poppinsPrimary = hasCustomBrandingFont
		? customBrandingFont
		: existsSync(poppinsMediumPath)
			? poppinsMediumPath
			: existsSync(poppinsRegularPath)
				? poppinsRegularPath
				: interFontPath;
	const poppinsBold = hasCustomBrandingFont
		? customBrandingFont
		: existsSync(poppinsBoldPath)
			? poppinsBoldPath
			: poppinsPrimary;
	const fontFiles = {
		Inter: interFontPath,
		inter: interFontPath,
		'Inter:400': interFontPath,
		'Inter:700': interFontPath,
		'inter:400': interFontPath,
		'inter:700': interFontPath,
		poppins: poppinsPrimary,
		Poppins: poppinsPrimary,
		'poppins:400': poppinsPrimary,
		'Poppins:400': poppinsPrimary,
		'poppins:700': poppinsBold,
		'Poppins:700': poppinsBold
	};
	const outDir = resolve(cwd, options.outDir ?? '.media-studio/branded');
	mkdirSync(outDir, { recursive: true });
	const outputFile = brandedOutputPath({
		source,
		outDir,
		presetId,
		variantId: options.variantId
	});

	const probe = probeVideo(source);
	requireSourceDurations(probe);
	const ffmpegBin = resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg');
	const tmpOutputFile = `${outputFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.mp4`;

	if (
		presetId === 'collection-standard' ||
		presetId === 'bumper' ||
		presetId === 'short-episodic'
	) {
		const isShortEpisodic = presetId === 'short-episodic';
		const handleOnly = presetId === 'bumper';
		/** @param {import('../src/lib/finishing/contracts.ts').FinishingEncoder} enc */
		const buildArgs = (enc) =>
			isShortEpisodic
				? buildShortEpisodicArgs({
						source,
						outputFile: tmpOutputFile,
						durationSeconds: probe.durationSeconds,
						logoPath,
						fontPath: poppinsPrimary,
						encoder: enc,
						attribution: options.attribution
					})
				: buildCollectionStandardArgs({
						source,
						outputFile: tmpOutputFile,
						durationSeconds: probe.durationSeconds,
						logoPath,
						fontPath: poppinsPrimary,
						encoder: enc,
						attribution: options.attribution,
						handleOnly
					});
		try {
			const built = buildArgs(encoder);
			const fallbackBuilt = encoder !== 'software-h264' ? buildArgs('software-h264') : null;
			const ffmpegRun = runFfmpegWithRecovery(
				ffmpegBin,
				built.args,
				fallbackBuilt?.args ?? null,
				tmpOutputFile,
				probe.durationSeconds
			);
			if (!existsSync(tmpOutputFile) || statSync(tmpOutputFile).size <= 0) {
				throw new Error('ffmpeg_empty_output');
			}
			const measured = verifyBrandedOutput(probe, tmpOutputFile, true, {
				nonPictureAccessUnits: countNonPictureAccessUnits(ffmpegRun.stderr)
			});
			renameSync(tmpOutputFile, outputFile);
			const sha256 = sha256File(outputFile);
			try {
				writeOmarchyMediaSidecarAtomicSync(outputFile, {
					sha256,
					durationSeconds: measured.durationSeconds,
					mimeType: 'video/mp4',
					title: basename(outputFile, extname(outputFile)),
					projectSlug: presetId || 'showrunner-branded',
					takeGroupId: `tg_${presetId || 'showrunner'}`,
					takeNumber: 1,
					width: measured.width,
					height: measured.height,
					videoCodec: 'h264',
					audioCodec: measured.audio[0]?.codec ?? null,
					triageState: 'needs_review',
					tags: [handleOnly ? 'aimvs-bumper-v1' : 'aimvs-collection-standard-v3'],
					crateHints: ['showrunner-media-studio']
				});
			} catch (err) {
				console.warn('[omarchy-media-sidecar] brand-showrunner-video sidecar warning:', err);
			}
			return {
				outputFile,
				sha256,
				width: measured.width,
				height: measured.height,
				durationSeconds: measured.durationSeconds,
				template: isShortEpisodic
					? 'aimvs-short-episodic-v1'
					: handleOnly
						? 'aimvs-bumper-v1'
						: 'aimvs-collection-standard-v3',
				overlays: built.overlays
			};
		} finally {
			try {
				if (existsSync(tmpOutputFile)) unlinkSync(tmpOutputFile);
			} catch {
				// cleaned up or renamed
			}
		}
	}

	const profile = createShowFinishingProfile({
		presetId,
		durationSeconds: probe.durationSeconds,
		...(options.attribution ? { attribution: options.attribution } : {}),
		...(logoPath ? { logoAssetId: 'aimvs-channel-mark' } : {})
	});
	if (profile.output) {
		profile.output = { ...profile.output, encoder };
	}

	const plan = compileFinishingRenderPlan({
		profile,
		durationSeconds: probe.durationSeconds,
		engine: 'native-ffmpeg'
	});
	try {
		const compiled = compileNativeFinishingCommand(plan, {
			inputFile: source,
			outputFile: tmpOutputFile,
			mainDimensions: { width: probe.width, height: probe.height },
			...(logoPath ? { logoFiles: { 'aimvs-channel-mark': logoPath } } : {}),
			fontFiles,
			hardwareH264Available: encoder === 'mac-hardware-h264'
		});
		const fallbackCompiled =
			encoder === 'mac-hardware-h264'
				? compileNativeFinishingCommand(
						{ ...plan, encoder: 'software-h264' },
						{
							inputFile: source,
							outputFile: tmpOutputFile,
							mainDimensions: { width: probe.width, height: probe.height },
							...(logoPath ? { logoFiles: { 'aimvs-channel-mark': logoPath } } : {}),
							fontFiles,
							hardwareH264Available: false
						}
					)
				: null;
		/** @param {string[]} cmdArgs */
		const withThreads = (cmdArgs) => {
			const ffmpegThreads = resolveFfmpegThreads();
			if (ffmpegThreads === null || cmdArgs.includes('-threads')) return cmdArgs;
			const cvIdx = cmdArgs.indexOf('-c:v');
			if (cvIdx >= 0) {
				return [
					...cmdArgs.slice(0, cvIdx),
					'-threads',
					String(ffmpegThreads),
					...cmdArgs.slice(cvIdx)
				];
			}
			return ['-threads', String(ffmpegThreads), ...cmdArgs];
		};
		const ffmpegRun = runFfmpegWithRecovery(
			ffmpegBin,
			withThreads(compiled.args),
			fallbackCompiled ? withThreads(fallbackCompiled.args) : null,
			tmpOutputFile,
			probe.durationSeconds
		);
		if (!existsSync(tmpOutputFile) || statSync(tmpOutputFile).size <= 0) {
			throw new Error('ffmpeg_empty_output');
		}
		const measured = verifyBrandedOutput(probe, tmpOutputFile, false, {
			nonPictureAccessUnits: countNonPictureAccessUnits(ffmpegRun.stderr)
		});
		renameSync(tmpOutputFile, outputFile);
		const sha256 = sha256File(outputFile);
		try {
			writeOmarchyMediaSidecarAtomicSync(outputFile, {
				sha256,
				durationSeconds: measured.durationSeconds,
				mimeType: 'video/mp4',
				title: basename(outputFile, extname(outputFile)),
				projectSlug: profile.id || 'showrunner-branded',
				takeGroupId: `tg_${profile.id || 'showrunner'}`,
				takeNumber: 1,
				width: measured.width,
				height: measured.height,
				videoCodec: 'h264',
				audioCodec: measured.audio[0]?.codec ?? null,
				triageState: 'needs_review',
				tags: [profile.id],
				crateHints: ['showrunner-media-studio']
			});
		} catch (err) {
			console.warn('[omarchy-media-sidecar] brand-showrunner-video sidecar warning:', err);
		}
		return {
			outputFile,
			sha256,
			width: measured.width,
			height: measured.height,
			durationSeconds: measured.durationSeconds,
			template: profile.id,
			overlays: plan.overlays.map((overlay) => overlay.id)
		};
	} finally {
		try {
			if (existsSync(tmpOutputFile)) unlinkSync(tmpOutputFile);
		} catch {
			// cleaned up or renamed
		}
	}
}

/**
 * @param {string[]} argv
 * @returns {Record<string, string>}
 */
function parseArgs(argv) {
	/** @type {Record<string, string>} */
	const args = {};
	for (let index = 0; index < argv.length; index += 1) {
		const token = argv[index];
		if (!token.startsWith('--')) continue;
		const key = token.slice(2);
		const next = argv[index + 1];
		if (next === undefined || next.startsWith('--')) {
			args[key] = 'true';
		} else {
			args[key] = next;
			index += 1;
		}
	}
	return args;
}

function main() {
	const args = parseArgs(process.argv.slice(2));
	if (!args.source) {
		console.error(
			'usage: tsx scripts/brand-showrunner-video.mjs --source <file> [--preset music-video] [--title T] [--creator C] [--handle @h] [--platform IG] [--logo <png>] [--out <dir>] [--encoder mac-hardware-h264|software-h264]'
		);
		process.exit(2);
	}
	const source = resolve(cwd, args.source);
	const title = args.title ?? titleFromFileName(source);
	const result = brandVideo({
		source,
		outDir: args.out,
		presetId:
			/** @type {import('../src/lib/finishing/presets.ts').ShowFinishingPresetId | undefined} */ (
				args.preset
			),
		encoder:
			/** @type {import('../src/lib/finishing/contracts.ts').FinishingEncoder | undefined} */ (
				args.encoder
			),
		logoPath: args.logo,
		attribution: {
			title,
			creator: args.creator ?? 'Unknown Creator',
			platform: args.platform ?? 'IG',
			handles: args.handle ?? ''
		}
	});
	console.log(`template: ${result.template}`);
	console.log(`overlays: ${result.overlays.join(', ')}`);
	console.log(`✓ ${result.outputFile}`);
	console.log(
		`  ${result.width}x${result.height} · ${result.durationSeconds.toFixed(2)}s · sha256 ${result.sha256}`
	);
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href &&
	basename(process.argv[1]) === 'brand-showrunner-video.mjs'
) {
	main();
}
