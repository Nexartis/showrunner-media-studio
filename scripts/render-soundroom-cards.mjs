// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Generate 10-second 1080p The SoundRoom Intro ("NOW FEATURING") and Outro
// ("UNTIL NEXT TIME / Thanks for listening.") cards over the clean animated
// noir bar loop + lounge piano audio + transparent 1080p emblem/URL overlay,
// plus duplicate-safe optional attachment onto long (>6m) SoundRoom sets.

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
import { basename, dirname, extname, resolve } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { writeOmarchyMediaSidecarAtomicSync } from '../src/lib/server/omarchy-media-sidecar.ts';
import { probeVideo } from './brand-showrunner-video.mjs';

const cwd = process.cwd();

export const SOUNDROOM_CARD_DURATION_SECONDS = 10;
export const SOUNDROOM_ATTACHED_COMMENT_MARKER = 'soundroom-intro-outro-attached=1';
export const SOUNDROOM_CARD_COMMENT_PREFIX = 'soundroom-card:';

/**
 * @param {string} envKey
 * @param {string} fallback
 */
function resolveBinary(envKey, fallback) {
	const value = process.env[envKey]?.trim();
	return value || fallback;
}

/**
 * @param {string} relPath
 * @param {Record<string, string | undefined>} [env]
 */
function resolveSoundRoomAsset(relPath, env = process.env) {
	const runtimeRoot = env?.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const brandAssetsDir = env?.SHOWRUNNER_BRAND_ASSETS_DIR?.trim();
	const candidates = [
		...(brandAssetsDir ? [resolve(brandAssetsDir, 'soundroom', relPath)] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'static', 'assets', 'soundroom', relPath)] : []),
		resolve(cwd, 'static', 'assets', 'soundroom', relPath)
	];
	return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

/**
 * @param {string} fileName
 * @param {Record<string, string | undefined>} [env]
 */
function resolveFontFile(fileName, env = process.env) {
	const fontDir = env?.MEDIA_STUDIO_FONT_DIR?.trim();
	const runtimeRoot = env?.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		...(fontDir ? [resolve(fontDir, fileName)] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'static', 'fonts', fileName)] : []),
		resolve(cwd, 'static', 'fonts', fileName)
	];
	return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

/**
 * Resolve all SoundRoom card template assets and serif fonts.
 * @param {Record<string, string | undefined>} [env]
 */
export function resolveSoundRoomCardAssets(env = process.env) {
	const backgroundVideo =
		(env?.SHOWRUNNER_SOUNDROOM_BG_LOOP_PATH?.trim() &&
		existsSync(resolve(cwd, env.SHOWRUNNER_SOUNDROOM_BG_LOOP_PATH.trim()))
			? resolve(cwd, env.SHOWRUNNER_SOUNDROOM_BG_LOOP_PATH.trim())
			: null) ?? resolveSoundRoomAsset('noir-bar-clean-10s.mp4', env);

	const emblemOverlay =
		(env?.SHOWRUNNER_SOUNDROOM_OVERLAY_PATH?.trim() &&
		existsSync(resolve(cwd, env.SHOWRUNNER_SOUNDROOM_OVERLAY_PATH.trim()))
			? resolve(cwd, env.SHOWRUNNER_SOUNDROOM_OVERLAY_PATH.trim())
			: null) ?? resolveSoundRoomAsset('emblem-and-url-1080p.png', env);

	const serifRegular = resolveFontFile('merriweather-400-normal.ttf', env);
	const serifBold = resolveFontFile('merriweather-700-normal.ttf', env);
	const serifItalic = resolveFontFile('merriweather-400-italic.ttf', env);
	const serifBoldItalic = resolveFontFile('merriweather-700-italic.ttf', env);

	return {
		backgroundVideo,
		emblemOverlay,
		serifRegular,
		serifBold,
		serifItalic,
		serifBoldItalic
	};
}

/**
 * @param {unknown} value
 */
function sanitizeCardText(value, preserveSpacing = false) {
	const base = String(value ?? '')
		.replace(/[\r\n\t]+/gu, ' ')
		.replace(/[\u2018\u2019]/gu, "'")
		.replace(/[\u201c\u201d]/gu, '"')
		.replace(/[\u2013\u2014]/gu, '-');
	return preserveSpacing ? base.trim() : base.replace(/\s+/gu, ' ').trim();
}

/**
 * @param {unknown} text
 * @param {boolean} [preserveSpacing]
 */
function escapeDrawtext(text, preserveSpacing = false) {
	return sanitizeCardText(text, preserveSpacing)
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
 * Spaced uppercase eyebrow string (e.g. "NOW FEATURING" -> "N O W   F E A T U R I N G").
 * @param {string} label
 */
function spacedCaps(label) {
	return label
		.toUpperCase()
		.split(/\s+/u)
		.map((word) => word.split('').join(' '))
		.join('   ');
}

/**
 * @param {string} filePath
 */
function sha256File(filePath) {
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
 * Build FFmpeg arguments for a 10-second 1080p SoundRoom Intro or Outro card.
 * Coordinates and typography match the SoundRoom Noir Bar reference cards.
 * @param {{
 *   kind: 'intro' | 'outro';
 *   outputFile: string;
 *   creator?: string | null;
 *   title?: string | null;
 *   handles?: string | null;
 *   subtitle?: string | null;
 *   sourceSha256?: string | null;
 *   encoder?: string;
 *   env?: Record<string, string | undefined>;
 * }} options
 */
export function buildSoundRoomCardArgs(options) {
	const {
		kind,
		outputFile,
		creator,
		title,
		handles,
		subtitle,
		sourceSha256,
		encoder = process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264',
		env = process.env
	} = options;

	const assets = resolveSoundRoomCardAssets(env);
	if (!assets.backgroundVideo || !existsSync(assets.backgroundVideo)) {
		throw new Error('soundroom_background_loop_missing: noir-bar-clean-10s.mp4 not found');
	}
	if (!assets.emblemOverlay || !existsSync(assets.emblemOverlay)) {
		throw new Error('soundroom_emblem_overlay_missing: emblem-and-url-1080p.png not found');
	}

	const cleanCreator = sanitizeCardText(creator);
	const cleanTitle = sanitizeCardText(title);
	const cleanHandles = sanitizeCardText(
		String(handles ?? '')
			.split(/\r?\n/u)
			.map((l) => l.trim())
			.find(Boolean) ?? ''
	);
	const cleanSubtitle = sanitizeCardText(subtitle);

	const fReg = escapeFilterFilePath(assets.serifRegular);
	const fBold = escapeFilterFilePath(assets.serifBold);
	const fItal = escapeFilterFilePath(assets.serifItalic);
	const fBoldItal = escapeFilterFilePath(assets.serifBoldItalic);

	// 1080p coordinates calibrated to SoundRoom reference cards (left margin x=112).
	const drawSteps = [];
	if (kind === 'intro') {
		const creatorSize =
			cleanCreator.length > 26
				? Math.max(44, Math.round(78 * (26 / cleanCreator.length)))
				: cleanCreator.length > 18
					? Math.max(58, Math.round(84 * (18 / cleanCreator.length)))
					: 84;
		const titleSize =
			cleanTitle.length > 30 ? Math.max(36, Math.round(54 * (30 / cleanTitle.length))) : 54;

		drawSteps.push(
			`drawtext=fontfile=${fReg}:expansion=none:text='${escapeDrawtext(spacedCaps('NOW FEATURING'), true)}':x=112:y=362:fontsize=21:fontcolor=0xc5a065`,
			...(cleanCreator
				? [
						`drawtext=fontfile=${fBold}:expansion=none:text='${escapeDrawtext(cleanCreator)}':x=112:y=442:fontsize=${creatorSize}:fontcolor=0xf3ebd8`
					]
				: []),
			`drawbox=x=114:y=572:w=76:h=2:color=0xc5a065@0.92:t=fill`,
			...(cleanTitle
				? [
						`drawtext=fontfile=${fBoldItal}:expansion=none:text='${escapeDrawtext(cleanTitle)}':x=112:y=618:fontsize=${titleSize}:fontcolor=0xf3ebd8`
					]
				: []),
			...(cleanSubtitle
				? [
						`drawtext=fontfile=${fReg}:expansion=none:text='${escapeDrawtext(cleanSubtitle)}':x=114:y=698:fontsize=28:fontcolor=0xd2c9b8`
					]
				: []),
			`drawtext=fontfile=${fItal}:expansion=none:text='${escapeDrawtext('Come on in. Stay awhile.')}':x=112:y=944:fontsize=30:fontcolor=0xf3ebd8`
		);
	} else {
		const creatorSize =
			cleanCreator.length > 28 ? Math.max(34, Math.round(48 * (28 / cleanCreator.length))) : 48;
		const titleSize =
			cleanTitle.length > 34 ? Math.max(30, Math.round(42 * (34 / cleanTitle.length))) : 42;

		drawSteps.push(
			`drawtext=fontfile=${fReg}:expansion=none:text='${escapeDrawtext(spacedCaps('UNTIL NEXT TIME'), true)}':x=112:y=350:fontsize=21:fontcolor=0xc5a065`,
			`drawtext=fontfile=${fBold}:expansion=none:text='${escapeDrawtext('Thanks for listening.')}':x=112:y=424:fontsize=82:fontcolor=0xf3ebd8`,
			`drawbox=x=114:y=546:w=76:h=2:color=0xc5a065@0.92:t=fill`,
			...(cleanCreator
				? [
						`drawtext=fontfile=${fBold}:expansion=none:text='${escapeDrawtext(cleanCreator)}':x=112:y=596:fontsize=${creatorSize}:fontcolor=0xf3ebd8`
					]
				: []),
			...(cleanTitle
				? [
						`drawtext=fontfile=${fBoldItal}:expansion=none:text='${escapeDrawtext(cleanTitle)}':x=112:y=670:fontsize=${titleSize}:fontcolor=0xf3ebd8`
					]
				: []),
			...(cleanHandles
				? [
						`drawtext=fontfile=${fReg}:expansion=none:text='${escapeDrawtext(cleanHandles)}':x=114:y=738:fontsize=26:fontcolor=0xb8b0a0`
					]
				: []),
			`drawtext=fontfile=${fItal}:expansion=none:text='${escapeDrawtext('Find your next mood.')}':x=112:y=944:fontsize=30:fontcolor=0xf3ebd8`
		);
	}

	const filterComplex = [
		`[0:v]setpts=PTS-STARTPTS,scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30[bg]`,
		`[1:v]scale=1920:1080,format=rgba[ov]`,
		`[bg][ov]overlay=0:0[comp]`,
		`[comp]${drawSteps.join(',')},fade=t=in:st=0:d=0.5,fade=t=out:st=9.5:d=0.5,format=yuv420p[vout]`,
		`[0:a]asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.5,afade=t=out:st=9.5:d=0.5[aout]`
	].join(';');

	const comment = `${SOUNDROOM_CARD_COMMENT_PREFIX}kind=${kind};source_sha=${sourceSha256 ?? ''}`;
	const args = [
		'-nostdin',
		'-hide_banner',
		'-loglevel',
		'error',
		'-y',
		'-i',
		assets.backgroundVideo,
		'-i',
		assets.emblemOverlay,
		'-filter_complex',
		filterComplex,
		'-map',
		'[vout]',
		'-map',
		'[aout]',
		'-t',
		String(SOUNDROOM_CARD_DURATION_SECONDS)
	];
	if (encoder === 'mac-hardware-h264') {
		args.push('-c:v', 'h264_videotoolbox', '-b:v', '12M', '-maxrate', '16M', '-bufsize', '24M');
	} else {
		args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18');
	}
	args.push(
		'-pix_fmt',
		'yuv420p',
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
		`comment=${comment}`,
		'-movflags',
		'+faststart',
		'-f',
		'mp4',
		outputFile
	);
	return {
		args,
		width: 1920,
		height: 1080,
		durationSeconds: SOUNDROOM_CARD_DURATION_SECONDS,
		comment
	};
}

/**
 * Render a 10-second 1080p SoundRoom Intro or Outro MP4 atomically.
 * @param {{
 *   kind: 'intro' | 'outro';
 *   outputFile: string;
 *   creator?: string | null;
 *   title?: string | null;
 *   handles?: string | null;
 *   subtitle?: string | null;
 *   sourceSha256?: string | null;
 *   encoder?: string;
 *   env?: Record<string, string | undefined>;
 * }} options
 */
export function renderSoundRoomCard(options) {
	const outputFile = resolve(cwd, options.outputFile);
	mkdirSync(dirname(outputFile), { recursive: true });
	const tmpFile = `${outputFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.mp4`;
	const ffmpegBin = resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg');
	const encoder =
		options.encoder ?? (process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264');

	try {
		const primary = buildSoundRoomCardArgs({ ...options, outputFile: tmpFile, encoder });
		let run = spawnSync(ffmpegBin, primary.args, { encoding: 'utf8', timeout: 120_000 });
		if (run.status !== 0 && encoder === 'mac-hardware-h264') {
			const fallback = buildSoundRoomCardArgs({
				...options,
				outputFile: tmpFile,
				encoder: 'software-h264'
			});
			run = spawnSync(ffmpegBin, fallback.args, { encoding: 'utf8', timeout: 180_000 });
		}
		if (run.status !== 0) {
			throw new Error(`soundroom_card_ffmpeg_failed: ${(run.stderr ?? '').trim().slice(-400)}`);
		}
		if (!existsSync(tmpFile) || statSync(tmpFile).size <= 0) {
			throw new Error('soundroom_card_empty_output');
		}
		renameSync(tmpFile, outputFile);
		const sha256 = sha256File(outputFile);
		try {
			writeOmarchyMediaSidecarAtomicSync(outputFile, {
				sha256,
				durationSeconds: SOUNDROOM_CARD_DURATION_SECONDS,
				mimeType: 'video/mp4',
				title: basename(outputFile, extname(outputFile)),
				projectSlug: 'the-soundroom-cards',
				takeGroupId: `tg_soundroom_${options.kind}`,
				takeNumber: 1,
				width: 1920,
				height: 1080,
				videoCodec: 'h264',
				audioCodec: 'aac',
				triageState: 'approved',
				tags: ['soundroom', 'bumper', `soundroom-${options.kind}-card`],
				crateHints: ['the-soundroom']
			});
		} catch {
			// Best-effort sidecar
		}
		return {
			kind: options.kind,
			outputFile,
			sha256,
			width: 1920,
			height: 1080,
			durationSeconds: SOUNDROOM_CARD_DURATION_SECONDS
		};
	} finally {
		try {
			if (existsSync(tmpFile)) unlinkSync(tmpFile);
		} catch {
			// cleaned up or renamed
		}
	}
}

/**
 * Non-blocking child spawn returning `{ status, stdout, stderr }` matching
 * `spawnSync` so HTTP endpoints never freeze the Studio event loop during renders.
 * @param {string} command
 * @param {string[]} args
 * @param {{ timeout?: number }} [options]
 */
function spawnCommandAsync(command, args, options = {}) {
	return new Promise((resolvePromise) => {
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		let timedOut = false;
		const timer =
			options.timeout && options.timeout > 0
				? setTimeout(() => {
						timedOut = true;
						try {
							child.kill('SIGKILL');
						} catch {
							// process already exited
						}
					}, options.timeout)
				: null;
		child.stdout?.on('data', (chunk) => {
			if (stdout.length < 256_000) stdout += String(chunk);
		});
		child.stderr?.on('data', (chunk) => {
			stderr = (stderr + String(chunk)).slice(-8192);
		});
		child.on('error', (err) => {
			if (timer) clearTimeout(timer);
			resolvePromise({ status: 1, stdout, stderr: `${stderr}\n${err.message}`.trim() });
		});
		child.on('close', (code) => {
			if (timer) clearTimeout(timer);
			resolvePromise({
				status: timedOut ? 124 : (code ?? 1),
				stdout,
				stderr: timedOut ? `${stderr}\nffmpeg_timed_out`.trim() : stderr
			});
		});
	});
}

/**
 * Async variant of `renderSoundRoomCard` for Studio HTTP/MCP routes.
 * @param {Parameters<typeof renderSoundRoomCard>[0]} options
 */
export async function renderSoundRoomCardAsync(options) {
	const outputFile = resolve(cwd, options.outputFile);
	mkdirSync(dirname(outputFile), { recursive: true });
	const tmpFile = `${outputFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.mp4`;
	const ffmpegBin = resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg');
	const encoder =
		options.encoder ?? (process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264');

	try {
		const primary = buildSoundRoomCardArgs({ ...options, outputFile: tmpFile, encoder });
		let run = await spawnCommandAsync(ffmpegBin, primary.args, { timeout: 120_000 });
		if (run.status !== 0 && encoder === 'mac-hardware-h264') {
			const fallback = buildSoundRoomCardArgs({
				...options,
				outputFile: tmpFile,
				encoder: 'software-h264'
			});
			run = await spawnCommandAsync(ffmpegBin, fallback.args, { timeout: 180_000 });
		}
		if (run.status !== 0) {
			throw new Error(`soundroom_card_ffmpeg_failed: ${(run.stderr ?? '').trim().slice(-400)}`);
		}
		if (!existsSync(tmpFile) || statSync(tmpFile).size <= 0) {
			throw new Error('soundroom_card_empty_output');
		}
		renameSync(tmpFile, outputFile);
		const sha256 = sha256File(outputFile);
		try {
			writeOmarchyMediaSidecarAtomicSync(outputFile, {
				sha256,
				durationSeconds: SOUNDROOM_CARD_DURATION_SECONDS,
				mimeType: 'video/mp4',
				title: basename(outputFile, extname(outputFile)),
				projectSlug: 'the-soundroom-cards',
				takeGroupId: `tg_soundroom_${options.kind}`,
				takeNumber: 1,
				width: 1920,
				height: 1080,
				videoCodec: 'h264',
				audioCodec: 'aac',
				triageState: 'approved',
				tags: ['soundroom', 'bumper', `soundroom-${options.kind}-card`],
				crateHints: ['the-soundroom']
			});
		} catch {
			// Best-effort sidecar
		}
		return {
			kind: options.kind,
			outputFile,
			sha256,
			width: 1920,
			height: 1080,
			durationSeconds: SOUNDROOM_CARD_DURATION_SECONDS
		};
	} finally {
		try {
			if (existsSync(tmpFile)) unlinkSync(tmpFile);
		} catch {
			// cleaned up or renamed
		}
	}
}

/**
 * Sample a normalized 64x36 RGB patch of the right-side Noir Bar region
 * (bar lamp, glass, bottles, lily — untouched by left-side typography) at `atSeconds`.
 * @param {string} videoPath
 * @param {number} atSeconds
 */
function sampleNoirBarRightPatch(videoPath, atSeconds) {
	const ffmpegBin = resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg');
	const run = spawnSync(
		ffmpegBin,
		[
			'-nostdin',
			'-v',
			'error',
			'-ss',
			Math.max(0, atSeconds).toFixed(2),
			'-i',
			videoPath,
			'-vframes',
			'1',
			'-vf',
			'scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,crop=680:560:1180:320,scale=64:36',
			'-f',
			'rawvideo',
			'-pix_fmt',
			'rgb24',
			'pipe:1'
		],
		{ maxBuffer: 1024 * 1024, timeout: 20_000 }
	);
	if (run.status !== 0 || !Buffer.isBuffer(run.stdout) || run.stdout.length !== 64 * 36 * 3) {
		return null;
	}
	return run.stdout;
}

/**
 * Compute mean absolute per-channel difference (0..255) and Pearson correlation
 * (-1..1) between two equal RGB buffers so dark solid scenes never false-positive.
 * @param {Buffer} a
 * @param {Buffer} b
 */
function compareRgbPatches(a, b) {
	if (!a || !b || a.length !== b.length || a.length === 0) return { diff: 255, corr: 0 };
	const n = a.length;
	let sumDiff = 0;
	let meanA = 0;
	let meanB = 0;
	for (let i = 0; i < n; i += 1) {
		sumDiff += Math.abs(a[i] - b[i]);
		meanA += a[i];
		meanB += b[i];
	}
	meanA /= n;
	meanB /= n;
	let cov = 0;
	let varA = 0;
	let varB = 0;
	for (let i = 0; i < n; i += 1) {
		const da = a[i] - meanA;
		const db = b[i] - meanB;
		cov += da * db;
		varA += da * da;
		varB += db * db;
	}
	const denom = Math.sqrt(varA * varB);
	return {
		diff: Number((sumDiff / n).toFixed(2)),
		corr: denom > 1e-6 ? Number((cov / denom).toFixed(3)) : 0
	};
}

/**
 * Duplicate-prevention guard: detects whether a video already includes a SoundRoom
 * intro and/or outro (either via Studio metadata comment/filename OR via visual
 * right-half Noir Bar match from previously edited sets in DaVinci Resolve).
 * @param {string} sourcePath
 * @param {Record<string, string | undefined>} [env]
 */
export function detectExistingSoundRoomIntroOutro(sourcePath, env = process.env) {
	const resolved = resolve(cwd, sourcePath);
	const ffprobeBin = resolveBinary('MEDIA_STUDIO_FFPROBE_PATH', 'ffprobe');
	const tagRun = spawnSync(
		ffprobeBin,
		[
			'-v',
			'error',
			'-show_entries',
			'format_tags=comment:format=duration',
			'-of',
			'json',
			resolved
		],
		{ encoding: 'utf8', timeout: 20_000 }
	);
	let comment = '';
	let durationSeconds = 0;
	if (tagRun.status === 0 && tagRun.stdout) {
		try {
			const parsed = JSON.parse(tagRun.stdout);
			comment = String(parsed?.format?.tags?.comment ?? '');
			durationSeconds = Number(parsed?.format?.duration ?? 0);
		} catch {
			// Ignore malformed JSON
		}
	}

	if (
		comment.includes(SOUNDROOM_ATTACHED_COMMENT_MARKER) ||
		/__soundroom-with-cards\.(mp4|mov|m4v)$/iu.test(resolved)
	) {
		return {
			hasExistingIntro: true,
			hasExistingOutro: true,
			alreadyEdited: true,
			reason: 'metadata_marker',
			introDiff: null,
			outroDiff: null
		};
	}

	if (comment.startsWith(SOUNDROOM_CARD_COMMENT_PREFIX)) {
		return {
			hasExistingIntro: true,
			hasExistingOutro: true,
			alreadyEdited: true,
			reason: 'source_is_soundroom_card',
			introDiff: null,
			outroDiff: null
		};
	}

	// Visual check for externally edited sets (e.g. DaVinci Resolve): compare right-half
	// Noir Bar region at t=5s and t=duration-5s against the canonical clean background loop.
	const assets = resolveSoundRoomCardAssets(env);
	if (!assets.backgroundVideo || !existsSync(assets.backgroundVideo) || durationSeconds < 12) {
		return {
			hasExistingIntro: false,
			hasExistingOutro: false,
			alreadyEdited: false,
			reason: 'clean',
			introDiff: null,
			outroDiff: null
		};
	}

	const refPatch = sampleNoirBarRightPatch(assets.backgroundVideo, 5.0);
	if (!refPatch) {
		return {
			hasExistingIntro: false,
			hasExistingOutro: false,
			alreadyEdited: false,
			reason: 'clean',
			introDiff: null,
			outroDiff: null
		};
	}

	const headPatch = sampleNoirBarRightPatch(resolved, 5.0);
	const tailPatch = sampleNoirBarRightPatch(resolved, Math.max(0, durationSeconds - 5.0));
	const headCmp = headPatch ? compareRgbPatches(refPatch, headPatch) : null;
	const tailCmp = tailPatch ? compareRgbPatches(refPatch, tailPatch) : null;
	const introDiff = headCmp ? headCmp.diff : null;
	const outroDiff = tailCmp ? tailCmp.diff : null;
	// Require both low pixel error (<8.5) AND high structural correlation (>0.85) with
	// the right-half Noir Bar lamp/glass/lily plate so dark/black scenes never false-positive.
	const hasExistingIntro = Boolean(headCmp && headCmp.diff < 8.5 && headCmp.corr > 0.85);
	const hasExistingOutro = Boolean(tailCmp && tailCmp.diff < 8.5 && tailCmp.corr > 0.85);
	return {
		hasExistingIntro,
		hasExistingOutro,
		alreadyEdited: hasExistingIntro || hasExistingOutro,
		reason: hasExistingIntro || hasExistingOutro ? 'visual_noir_bar_detected' : 'clean',
		introDiff,
		outroDiff,
		introCorr: headCmp ? headCmp.corr : null,
		outroCorr: tailCmp ? tailCmp.corr : null
	};
}

/**
 * Concatenate [Intro] + [Source] + [Outro] into a single 1080p MP4 while refusing
 * duplicate attachment on previously edited sets (unless `force: true`).
 * @param {{
 *   source: string;
 *   introFile: string;
 *   outroFile: string;
 *   outputFile: string;
 *   encoder?: string;
 *   force?: boolean;
 *   env?: Record<string, string | undefined>;
 * }} options
 */
export function attachSoundRoomCardsToVideo(options) {
	const source = resolve(cwd, options.source);
	const introFile = resolve(cwd, options.introFile);
	const outroFile = resolve(cwd, options.outroFile);
	const outputFile = resolve(cwd, options.outputFile);
	const env = options.env ?? process.env;

	if (!existsSync(source)) throw new Error(`source_not_found: ${source}`);
	if (!existsSync(introFile)) throw new Error(`intro_card_not_found: ${introFile}`);
	if (!existsSync(outroFile)) throw new Error(`outro_card_not_found: ${outroFile}`);

	const detection = detectExistingSoundRoomIntroOutro(source, env);
	if (detection.alreadyEdited && !options.force) {
		return {
			attached: false,
			skipped: true,
			reason: 'duplicate_intro_outro_prevented',
			detection
		};
	}

	mkdirSync(dirname(outputFile), { recursive: true });
	const tmpFile = `${outputFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.mp4`;
	const ffmpegBin = resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg');
	const encoder =
		options.encoder ?? (process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264');

	/** @param {string} enc */
	const buildConcatArgs = (enc) => {
		const filterComplex = [
			`[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v0]`,
			`[1:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v1]`,
			`[2:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v2]`,
			`[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]`,
			`[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a1]`,
			`[2:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a2]`,
			`[v0][a0][v1][a1][v2][a2]concat=n=3:v=1:a=1[vout][aout]`
		].join(';');
		const args = [
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-y',
			'-i',
			introFile,
			'-i',
			source,
			'-i',
			outroFile,
			'-filter_complex',
			filterComplex,
			'-map',
			'[vout]',
			'-map',
			'[aout]'
		];
		if (enc === 'mac-hardware-h264') {
			args.push('-c:v', 'h264_videotoolbox', '-b:v', '12M', '-maxrate', '16M', '-bufsize', '24M');
		} else {
			args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18');
		}
		args.push(
			'-pix_fmt',
			'yuv420p',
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
			`comment=Finished by Showrunner Media Studio (The SoundRoom Standard; ${SOUNDROOM_ATTACHED_COMMENT_MARKER})`,
			'-movflags',
			'+faststart',
			'-f',
			'mp4',
			tmpFile
		);
		return args;
	};

	try {
		const probe = probeVideo(source);
		const timeoutMs = Math.max(300_000, Math.round(probe.durationSeconds * 2500));
		let run = spawnSync(ffmpegBin, buildConcatArgs(encoder), {
			encoding: 'utf8',
			timeout: timeoutMs
		});
		if (run.status !== 0 && encoder === 'mac-hardware-h264') {
			run = spawnSync(ffmpegBin, buildConcatArgs('software-h264'), {
				encoding: 'utf8',
				timeout: timeoutMs
			});
		}
		if (run.status !== 0) {
			throw new Error(`soundroom_attach_ffmpeg_failed: ${(run.stderr ?? '').trim().slice(-400)}`);
		}
		if (!existsSync(tmpFile) || statSync(tmpFile).size <= 0) {
			throw new Error('soundroom_attach_empty_output');
		}
		renameSync(tmpFile, outputFile);
		const finalProbe = probeVideo(outputFile);
		const sha256 = sha256File(outputFile);
		return {
			attached: true,
			skipped: false,
			outputFile,
			sha256,
			width: finalProbe.width,
			height: finalProbe.height,
			durationSeconds: finalProbe.durationSeconds,
			detection
		};
	} finally {
		try {
			if (existsSync(tmpFile)) unlinkSync(tmpFile);
		} catch {
			// cleaned up or renamed
		}
	}
}

/**
 * Async variant of `attachSoundRoomCardsToVideo` so long-set concatenation never
 * blocks the Studio HTTP server event loop.
 * @param {Parameters<typeof attachSoundRoomCardsToVideo>[0]} options
 */
export async function attachSoundRoomCardsToVideoAsync(options) {
	const source = resolve(cwd, options.source);
	const introFile = resolve(cwd, options.introFile);
	const outroFile = resolve(cwd, options.outroFile);
	const outputFile = resolve(cwd, options.outputFile);
	const env = options.env ?? process.env;

	if (!existsSync(source)) throw new Error(`source_not_found: ${source}`);
	if (!existsSync(introFile)) throw new Error(`intro_card_not_found: ${introFile}`);
	if (!existsSync(outroFile)) throw new Error(`outro_card_not_found: ${outroFile}`);

	const detection = detectExistingSoundRoomIntroOutro(source, env);
	if (detection.alreadyEdited && !options.force) {
		return {
			attached: false,
			skipped: true,
			reason: 'duplicate_intro_outro_prevented',
			detection
		};
	}

	mkdirSync(dirname(outputFile), { recursive: true });
	const tmpFile = `${outputFile}.${process.pid}.${randomBytes(4).toString('hex')}.tmp.mp4`;
	const ffmpegBin = resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg');
	const encoder =
		options.encoder ?? (process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264');

	/** @param {string} enc */
	const buildConcatArgs = (enc) => {
		const filterComplex = [
			`[0:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v0]`,
			`[1:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v1]`,
			`[2:v]scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p[v2]`,
			`[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a0]`,
			`[1:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a1]`,
			`[2:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo[a2]`,
			`[v0][a0][v1][a1][v2][a2]concat=n=3:v=1:a=1[vout][aout]`
		].join(';');
		const args = [
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-y',
			'-i',
			introFile,
			'-i',
			source,
			'-i',
			outroFile,
			'-filter_complex',
			filterComplex,
			'-map',
			'[vout]',
			'-map',
			'[aout]'
		];
		if (enc === 'mac-hardware-h264') {
			args.push('-c:v', 'h264_videotoolbox', '-b:v', '12M', '-maxrate', '16M', '-bufsize', '24M');
		} else {
			args.push('-c:v', 'libx264', '-preset', 'medium', '-crf', '18');
		}
		args.push(
			'-pix_fmt',
			'yuv420p',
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
			`comment=Finished by Showrunner Media Studio (The SoundRoom Standard; ${SOUNDROOM_ATTACHED_COMMENT_MARKER})`,
			'-movflags',
			'+faststart',
			'-f',
			'mp4',
			tmpFile
		);
		return args;
	};

	try {
		const probe = probeVideo(source);
		const timeoutMs = Math.max(300_000, Math.round(probe.durationSeconds * 2500));
		let run = await spawnCommandAsync(ffmpegBin, buildConcatArgs(encoder), { timeout: timeoutMs });
		if (run.status !== 0 && encoder === 'mac-hardware-h264') {
			run = await spawnCommandAsync(ffmpegBin, buildConcatArgs('software-h264'), {
				timeout: timeoutMs
			});
		}
		if (run.status !== 0) {
			throw new Error(`soundroom_attach_ffmpeg_failed: ${(run.stderr ?? '').trim().slice(-400)}`);
		}
		if (!existsSync(tmpFile) || statSync(tmpFile).size <= 0) {
			throw new Error('soundroom_attach_empty_output');
		}
		renameSync(tmpFile, outputFile);
		const finalProbe = probeVideo(outputFile);
		const sha256 = sha256File(outputFile);
		return {
			attached: true,
			skipped: false,
			outputFile,
			sha256,
			width: finalProbe.width,
			height: finalProbe.height,
			durationSeconds: finalProbe.durationSeconds,
			detection
		};
	} finally {
		try {
			if (existsSync(tmpFile)) unlinkSync(tmpFile);
		} catch {
			// cleaned up or renamed
		}
	}
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href &&
	basename(process.argv[1]) === 'render-soundroom-cards.mjs'
) {
	const argv = process.argv.slice(2);
	/** @type {Record<string, string>} */
	const args = {};
	for (let i = 0; i < argv.length; i += 1) {
		if (!argv[i].startsWith('--')) continue;
		const k = argv[i].slice(2);
		const next = argv[i + 1];
		if (next === undefined || next.startsWith('--')) args[k] = 'true';
		else {
			args[k] = next;
			i += 1;
		}
	}
	if (!args.kind || !args.out) {
		console.error(
			'usage: tsx scripts/render-soundroom-cards.mjs --kind intro|outro --out <file.mp4> --creator C --title T [--handle "X: @h"] [--subtitle S]'
		);
		process.exit(2);
	}
	const res = renderSoundRoomCard({
		kind: args.kind === 'outro' ? 'outro' : 'intro',
		outputFile: args.out,
		creator: args.creator ?? '',
		title: args.title ?? '',
		handles: args.handle ?? '',
		subtitle: args.subtitle ?? '',
		sourceSha256: args.sha ?? ''
	});
	console.log(JSON.stringify(res, null, 2));
}
