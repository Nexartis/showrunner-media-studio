// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Brand one source video with an AIMVS finishing template using the product's
// own finishing code path (createShowFinishingProfile -> compileFinishingRenderPlan
// -> compileNativeFinishingCommand). This is the native-ffmpeg adapter the
// supervised sidecar executes; it is the same plan/command the desktop app
// produces, run headlessly for production testing and operator review.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { createShowFinishingProfile } from '../src/lib/finishing/presets.ts';
import { compileFinishingRenderPlan } from '../src/lib/finishing/render-plan.ts';
import { compileNativeFinishingCommand } from '../src/lib/server/quality/native-finishing.ts';

const cwd = process.cwd();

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

const args = parseArgs(process.argv.slice(2));
const source = args.source ? resolve(cwd, args.source) : undefined;
if (!source || !existsSync(source)) {
	console.error('usage: tsx scripts/brand-showrunner-video.mjs --source <file> [--preset music-video] [--title T] [--creator C] [--handle @h] [--platform IG] [--logo <png>] [--out <dir>] [--encoder mac-hardware-h264|software-h264]');
	process.exit(2);
}

const presetId = args.preset ?? 'music-video';
const encoder = args.encoder ?? 'mac-hardware-h264';
const logoPath = args.logo ? resolve(cwd, args.logo) : resolve(cwd, 'static/assets/aimvs-logo-min.png');
const fontPath = resolve(cwd, 'static/fonts/inter-700-normal.ttf');
const outDir = args.out ? resolve(cwd, args.out) : resolve(cwd, '.media-studio/branded');
mkdirSync(outDir, { recursive: true });

const stem = basename(source, extname(source));
const title = args.title ?? stem.replace(/__upload-.*$/u, '').replace(/[_]+/gu, ' ').trim();
const creator = args.creator ?? 'AIMVS Creator';
const platform = args.platform ?? 'IG';
const handles = args.handle ?? '@aimvshow';

function probe(file) {
	const result = spawnSync(
		'ffprobe',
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

const probeResult = probe(source);
console.log(`source: ${basename(source)}`);
console.log(`  ${probeResult.width}x${probeResult.height} · ${probeResult.durationSeconds.toFixed(2)}s`);

const profile = createShowFinishingProfile({
	presetId,
	durationSeconds: probeResult.durationSeconds,
	attribution: { title, creator, platform, handles },
	...(existsSync(logoPath) ? { logoAssetId: 'aimvs-channel-mark' } : {})
});

profile.output = { ...profile.output, encoder };

const plan = compileFinishingRenderPlan({
	profile,
	durationSeconds: probeResult.durationSeconds,
	engine: 'native-ffmpeg'
});

const outputFile = join(outDir, `${stem}__${presetId}.mp4`);
const compiled = compileNativeFinishingCommand(plan, {
	inputFile: source,
	outputFile,
	mainDimensions: { width: probeResult.width, height: probeResult.height },
	...(existsSync(logoPath) ? { logoFiles: { 'aimvs-channel-mark': logoPath } } : {}),
	fontFiles: { Inter: fontPath },
	hardwareH264Available: encoder === 'mac-hardware-h264'
});

console.log(`template: ${profile.name} (${profile.id})`);
console.log(`overlays: ${plan.overlays.map((overlay) => overlay.id).join(', ')}`);
console.log(`encoder: ${encoder}`);
console.log('rendering…');

const run = spawnSync('ffmpeg', compiled.args, { stdio: ['ignore', 'inherit', 'inherit'] });
if (run.status !== 0) {
	console.error(`ffmpeg_failed: exit ${run.status}`);
	process.exit(1);
}

const sha256 = createHash('sha256').update(readFileSync(outputFile)).digest('hex');
const outProbe = probe(outputFile);
console.log(`✓ ${outputFile}`);
console.log(`  ${outProbe.width}x${outProbe.height} · ${outProbe.durationSeconds.toFixed(2)}s · sha256 ${sha256}`);
