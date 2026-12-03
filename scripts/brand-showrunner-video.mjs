// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Brand one source video with an AIMVS finishing template using the product's
// own finishing code path (createShowFinishingProfile -> compileFinishingRenderPlan
// -> compileNativeFinishingCommand). This is the native-ffmpeg adapter the
// supervised sidecar executes; it is the same plan/command the desktop app
// produces, run headlessly for production testing and operator review.

import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

import { createShowFinishingProfile } from '../src/lib/finishing/presets.ts';
import { compileFinishingRenderPlan } from '../src/lib/finishing/render-plan.ts';
import { compileNativeFinishingCommand } from '../src/lib/server/quality/native-finishing.ts';

const cwd = process.cwd();

function resolveBinary(envKey, fallback) {
	const value = process.env[envKey]?.trim();
	return value || fallback;
}

function resolveBundledAsset(relFromStatic, explicitPath) {
	if (explicitPath) return resolve(cwd, explicitPath);
	const runtimeRoot = process.env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		...(runtimeRoot ? [resolve(runtimeRoot, 'static', relFromStatic)] : []),
		resolve(cwd, 'static', relFromStatic)
	];
	return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

function resolveFontFile(fileName, explicitPath) {
	if (explicitPath) return resolve(cwd, explicitPath);
	const fontDir = process.env.MEDIA_STUDIO_FONT_DIR?.trim();
	const runtimeRoot = process.env.MEDIA_STUDIO_RUNTIME_ROOT?.trim();
	const candidates = [
		...(fontDir ? [resolve(fontDir, fileName)] : []),
		...(runtimeRoot ? [resolve(runtimeRoot, 'static', 'fonts', fileName)] : []),
		resolve(cwd, 'static', 'fonts', fileName)
	];
	return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export function probeVideo(file) {
	const result = spawnSync(
		resolveBinary('MEDIA_STUDIO_FFPROBE_PATH', 'ffprobe'),
		[
			'-v',
			'error',
			'-select_streams',
			'v:0',
			'-show_entries',
			'stream=width,height',
			'-show_entries',
			'format=duration',
			'-of',
			'json',
			file
		],
		{ encoding: 'utf8' }
	);
	if (result.status !== 0) throw new Error(`ffprobe_failed: ${result.stderr.trim()}`);
	const parsed = JSON.parse(result.stdout);
	const stream = parsed.streams?.[0] ?? {};
	const durationSeconds = Number(parsed.format?.duration);
	if (!Number.isFinite(durationSeconds) || durationSeconds <= 0)
		throw new Error('source_duration_invalid');
	return { width: Number(stream.width), height: Number(stream.height), durationSeconds };
}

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
 */
export function brandedOutputPath(options) {
	const source = resolve(cwd, options.source);
	const presetId = options.presetId ?? 'music-video';
	const outDir = resolve(cwd, options.outDir ?? '.media-studio/branded');
	const stem = basename(source, extname(source));
	const variant = options.variantId ? `__${options.variantId}` : '';
	return resolve(outDir, `${stem}${variant}__${presetId}.mp4`);
}

/**
 * Render one source video through the AIMVS finishing template.
 * Returns the delivery path, its digest, and the template's overlay ids.
 */
export function brandVideo(options) {
	const source = resolve(cwd, options.source);
	if (!existsSync(source)) throw new Error(`source_not_found: ${source}`);
	const presetId = options.presetId ?? 'music-video';
	const encoder =
		options.encoder ?? (process.platform === 'darwin' ? 'mac-hardware-h264' : 'software-h264');
	const logoPath = resolveBundledAsset('assets/aimvs-logo-min.png', options.logoPath);
	const interFontPath = resolveFontFile('inter-700-normal.ttf', options.fontPath);
	const poppinsMediumPath = resolveFontFile('poppins-500-normal.ttf');
	const poppinsRegularPath = resolveFontFile('poppins-400-normal.ttf');
	const poppinsBoldPath = resolveFontFile('poppins-700-normal.ttf');
	const poppinsPrimary = existsSync(poppinsMediumPath)
		? poppinsMediumPath
		: existsSync(poppinsRegularPath)
			? poppinsRegularPath
			: interFontPath;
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
		'poppins:700': existsSync(poppinsBoldPath) ? poppinsBoldPath : poppinsPrimary,
		'Poppins:700': existsSync(poppinsBoldPath) ? poppinsBoldPath : poppinsPrimary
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
	const profile = createShowFinishingProfile({
		presetId,
		durationSeconds: probe.durationSeconds,
		...(options.attribution ? { attribution: options.attribution } : {}),
		...(existsSync(logoPath) ? { logoAssetId: 'aimvs-channel-mark' } : {})
	});
	profile.output = { ...profile.output, encoder };

	const plan = compileFinishingRenderPlan({
		profile,
		durationSeconds: probe.durationSeconds,
		engine: 'native-ffmpeg'
	});
	const compiled = compileNativeFinishingCommand(plan, {
		inputFile: source,
		outputFile,
		mainDimensions: { width: probe.width, height: probe.height },
		...(existsSync(logoPath) ? { logoFiles: { 'aimvs-channel-mark': logoPath } } : {}),
		fontFiles,
		hardwareH264Available: encoder === 'mac-hardware-h264'
	});
	const run = spawnSync(resolveBinary('MEDIA_STUDIO_FFMPEG_PATH', 'ffmpeg'), compiled.args, {
		stdio: ['ignore', 'ignore', 'inherit']
	});
	if (run.status !== 0) throw new Error(`ffmpeg_failed: exit ${run.status}`);
	const hash = createHash('sha256');
	const fd = openSync(outputFile, 'r');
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
	const sha256 = hash.digest('hex');
	return {
		outputFile,
		sha256,
		width: probe.width,
		height: probe.height,
		durationSeconds: probe.durationSeconds,
		template: profile.id,
		overlays: plan.overlays.map((overlay) => overlay.id)
	};
}

function parseArgs(argv) {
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
		presetId: args.preset,
		encoder: args.encoder,
		logoPath: args.logo,
		attribution: {
			title,
			creator: args.creator ?? 'AIMVS Creator',
			platform: args.platform ?? 'IG',
			handles: args.handle ?? '@aimvshow'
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
