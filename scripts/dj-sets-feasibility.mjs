// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Measurement tool, not a claim. It reports what the staged collection can
// actually place into a 30:00 frame-exact programme under the planner's rules.
//
// Run: pnpm exec tsx scripts/dj-sets-feasibility.mjs [--json]
// (plain `node` cannot import the TypeScript planner; the guard below is loud.)

import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { extname, join, resolve } from 'node:path';

const DEFAULT_SOURCE_DIR =
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media';
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.webm', '.avi']);

let planner;
try {
	planner = await import('../src/lib/dj-mix/assembly.ts');
} catch (error) {
	console.error(
		`dj-sets-feasibility: cannot load the TypeScript planner (${error?.code ?? error}).\n` +
			'Run it with the repo toolchain: pnpm exec tsx scripts/dj-sets-feasibility.mjs'
	);
	process.exit(2);
}

const { planAssembly, defaultMaxFillClipFrames } = planner;

function argument(name) {
	const index = process.argv.indexOf(`--${name}`);
	if (index < 0) return undefined;
	const value = process.argv[index + 1];
	if (value === undefined || value.startsWith('--')) {
		console.error(`dj-sets-feasibility: --${name} requires a value`);
		process.exit(2);
	}
	return value;
}

function numberArgument(name, fallback) {
	const raw = argument(name);
	if (raw === undefined) return fallback;
	const value = Number(raw);
	if (!Number.isFinite(value)) {
		console.error(`dj-sets-feasibility: --${name} must be a finite number`);
		process.exit(2);
	}
	return value;
}

function walkMediaFiles(root) {
	const files = [];
	const visit = (directory) => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const path = join(directory, entry.name);
			if (entry.isDirectory()) visit(path);
			else if (entry.isFile() && VIDEO_EXTENSIONS.has(extname(entry.name).toLowerCase()))
				files.push(path);
		}
	};
	visit(root);
	return files.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function ffprobePath() {
	return process.env.MEDIA_STUDIO_FFPROBE_PATH ?? 'ffprobe';
}

function ffprobeAvailable(probe) {
	const result = spawnSync(probe, ['-version'], { encoding: 'utf8', timeout: 10_000 });
	return result.status === 0;
}

function probeDurationSeconds(probe, file) {
	const result = spawnSync(
		probe,
		['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', file],
		{ encoding: 'utf8', timeout: 30_000 }
	);
	if (result.status !== 0) return null;
	const value = Number.parseFloat(String(result.stdout ?? '').trim());
	return Number.isFinite(value) && value > 0 ? value : null;
}

function syntheticClips(fps) {
	return Array.from({ length: 100 }, (_, index) => {
		const frames = 480 + (index % 11) * 6;
		return {
			id: `synthetic-${String(index + 1).padStart(3, '0')}`,
			durationSeconds: frames / fps
		};
	});
}

function formatSeconds(seconds) {
	const whole = Math.floor(seconds);
	const hundredths = Math.round((seconds - whole) * 100);
	return `${whole}.${String(hundredths).padStart(2, '0')}s`;
}

function formatFrameSeconds(frames, fps) {
	return `${formatSeconds(frames / fps)} (${frames} frames @${fps}fps)`;
}

function refusalSummary(error) {
	return {
		refused: true,
		code: typeof error?.code === 'string' ? error.code : 'unknown_error',
		message: error?.message ?? String(error),
		detail: error?.detail ?? null
	};
}

const targetSeconds = numberArgument('target', 1_800);
const fps = numberArgument('fps', 30);
const minFillSeconds = numberArgument('min-fill-seconds', 0);
const maxFillClipFrames = numberArgument(
	'max-fill-frames',
	defaultMaxFillClipFrames(Number.isInteger(fps) ? fps : 30)
);
const requestedExactStrategy = argument('exact-strategy') ?? 'generate';
const asJson = process.argv.includes('--json');

if (!Number.isInteger(fps) || fps < 1) {
	console.error('dj-sets-feasibility: --fps must be a positive integer');
	process.exit(2);
}
if (!Number.isInteger(maxFillClipFrames) || maxFillClipFrames < 1) {
	console.error('dj-sets-feasibility: --max-fill-frames must be a positive integer');
	process.exit(2);
}
if (!['generate', 'loop', 'trim', 'fail'].includes(requestedExactStrategy)) {
	console.error('dj-sets-feasibility: --exact-strategy must be generate|loop|trim|fail');
	process.exit(2);
}

const sourceDir = resolve(argument('source') ?? DEFAULT_SOURCE_DIR);
const probe = ffprobePath();
const targetFrames = Math.round(targetSeconds * fps);

let sourceKind;
let sourceNote;
let clips;
let mediaFiles = [];
let probed = 0;
let skipped = 0;

const hasDirectory = existsSync(sourceDir) && statSync(sourceDir).isDirectory();
const hasProbe = ffprobeAvailable(probe);

if (hasDirectory && hasProbe) {
	sourceKind = 'media';
	mediaFiles = walkMediaFiles(sourceDir);
	clips = [];
	for (const file of mediaFiles) {
		const duration = probeDurationSeconds(probe, file);
		if (duration === null) {
			skipped += 1;
			continue;
		}
		probed += 1;
		const id = file.slice(sourceDir.length + 1);
		clips.push({ id, durationSeconds: duration });
	}
	sourceNote = `${mediaFiles.length} video files found, ${probed} probed, ${skipped} unreadable`;
	if (clips.length === 0) {
		sourceKind = 'synthetic';
		sourceNote = `no readable media in ${sourceDir}; synthetic 100-clip fixture used`;
		clips = syntheticClips(fps);
	}
} else {
	sourceKind = 'synthetic';
	sourceNote = hasDirectory
		? `${probe} unavailable; synthetic 100-clip fixture used`
		: `${sourceDir} missing; synthetic 100-clip fixture used`;
	clips = syntheticClips(fps);
}

const clipFrames = clips.map((clip) => Math.round(clip.durationSeconds * fps));
const collectionFrames = clipFrames.reduce((sum, frames) => sum + frames, 0);

const orderedStrategy = collectionFrames > targetFrames ? 'trim' : 'generate';
let orderedAttempt;
try {
	const plan = planAssembly({
		targetSeconds,
		fps,
		clips,
		fillStrategy: orderedStrategy,
		minFillSeconds,
		maxFillClipFrames
	});
	orderedAttempt = {
		refused: false,
		strategy: orderedStrategy,
		exact: plan.targetFrames === targetFrames,
		placedFrames: plan.placedFrames,
		fillFrames: plan.fillFrames,
		fillJobs: plan.fillJobs,
		trimmedFrames: plan.trimmedFrames,
		omittedClipIds: [...plan.omittedClipIds],
		segmentFrames: plan.segments.reduce((sum, segment) => sum + segment.frameCount, 0)
	};
} catch (error) {
	orderedAttempt = { ...refusalSummary(error), strategy: orderedStrategy };
}

let prefixClips = [];
let prefixFrames = 0;
for (const clip of clips) {
	const frames = Math.round(clip.durationSeconds * fps);
	if (prefixFrames + frames > targetFrames) break;
	prefixClips.push(clip);
	prefixFrames += frames;
}

let exactPlan;
try {
	const plan = planAssembly({
		targetSeconds,
		fps,
		clips: prefixClips,
		fillStrategy: requestedExactStrategy,
		minFillSeconds,
		maxFillClipFrames
	});
	const segmentFrames = plan.segments.reduce((sum, segment) => sum + segment.frameCount, 0);
	exactPlan = {
		refused: false,
		strategy: requestedExactStrategy,
		clipsUsed: prefixClips.length,
		placedFrames: plan.placedFrames,
		fillFrames: plan.fillFrames,
		fillJobs: plan.fillJobs,
		exact: segmentFrames === plan.targetFrames && plan.targetFrames === targetFrames,
		segmentFrames
	};
} catch (error) {
	exactPlan = { ...refusalSummary(error), strategy: requestedExactStrategy };
}

const fullGenerationJobs = Math.ceil(targetFrames / maxFillClipFrames);
const pass = exactPlan.refused === false && exactPlan.exact === true;

const report = {
	tool: 'dj-sets-feasibility',
	schema: 'aimvs-dj-sets-feasibility-report/v1',
	source: { kind: sourceKind, path: sourceDir, note: sourceNote },
	target: {
		targetSeconds,
		fps,
		targetFrames,
		minFillSeconds,
		maxFillClipFrames,
		maxFillClipSeconds: maxFillClipFrames / fps
	},
	collection: {
		clips: clips.length,
		probing: { videoFiles: mediaFiles.length, probed, skipped },
		collectionFrames,
		achievableSeconds: collectionFrames / fps,
		gapFrames: Math.max(0, targetFrames - collectionFrames),
		overrunFrames: Math.max(0, collectionFrames - targetFrames)
	},
	orderedAttempt,
	exactPlan,
	comfyLimit: {
		maxFillClipFrames,
		maxFillClipSeconds: maxFillClipFrames / fps,
		fullGenerationJobs,
		fullGenerationNote:
			'If the entire 30:00 programme had to be generated rather than sourced, this is the minimum job count at the per-generation limit.'
	},
	exactness: pass ? 'PASS' : 'FAIL'
};

if (asJson) {
	console.log(JSON.stringify(report, null, 2));
} else {
	const lines = [
		`dj-sets-feasibility — source: ${sourceKind === 'media' ? 'ffprobe media' : 'synthetic fixture'}`,
		`  source path : ${sourceDir}`,
		`  source note : ${sourceNote}`,
		`  target      : ${targetSeconds}s at ${fps}fps = ${formatFrameSeconds(targetFrames, fps)}`,
		`  total clips : ${clips.length}`,
		`  achievable  : ${formatFrameSeconds(collectionFrames, fps)}`,
		`  gap         : ${formatFrameSeconds(Math.max(0, targetFrames - collectionFrames), fps)}`,
		`  overrun     : ${formatFrameSeconds(Math.max(0, collectionFrames - targetFrames), fps)}`,
		'',
		`ordered-set attempt (all clips, ${orderedAttempt.strategy}):`
	];
	if (orderedAttempt.refused) {
		lines.push(`  REFUSED     : ${orderedAttempt.code}`);
		lines.push(`  detail      : ${JSON.stringify(orderedAttempt.detail)}`);
	} else {
		lines.push(`  exact       : ${orderedAttempt.exact ? 'yes' : 'no'}`);
		lines.push(`  placed/fill : ${orderedAttempt.placedFrames} / ${orderedAttempt.fillFrames} frames`);
		lines.push(`  fillJobs    : ${orderedAttempt.fillJobs}`);
		lines.push(`  trimmed     : ${orderedAttempt.trimmedFrames} frames`);
		lines.push(`  segment sum : ${orderedAttempt.segmentFrames} frames`);
	}
	lines.push('', `exact plan (longest fitting prefix, ${requestedExactStrategy} fills):`);
	if (exactPlan.refused) {
		lines.push(`  REFUSED     : ${exactPlan.code}`);
		lines.push(`  detail      : ${JSON.stringify(exactPlan.detail)}`);
	} else {
		lines.push(`  clips used  : ${exactPlan.clipsUsed} of ${clips.length}`);
		lines.push(`  placed/fill : ${exactPlan.placedFrames} / ${exactPlan.fillFrames} frames`);
		lines.push(`  fillJobs    : ${exactPlan.fillJobs}`);
		lines.push(`  segment sum : ${exactPlan.segmentFrames} / ${targetFrames} frames`);
		lines.push(`  exactness   : ${exactPlan.exact ? 'PASS' : 'FAIL'}`);
	}
	lines.push(
		'',
		`Comfy limit : ${maxFillClipFrames} frames = ${formatSeconds(maxFillClipFrames / fps)} per generation job`,
		`  fill from gap: ${exactPlan.refused ? 'n/a' : exactPlan.fillJobs} job(s)`,
		`  whole-program generation fallback: ${fullGenerationJobs} job(s) for ${formatSeconds(targetSeconds)}`,
		'',
		`VERDICT     : ${pass ? 'exactness PASS' : 'exactness FAIL'}`
	);
	console.log(lines.join('\n'));
}

process.exit(pass ? 0 : 1);
