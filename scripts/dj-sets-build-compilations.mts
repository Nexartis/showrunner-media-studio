/**
 * DJ Sets — build exact 30:00 compilation drafts from a branded collection.
 *
 * Usage:
 *   npx tsx scripts/dj-sets-build-compilations.mts --plan-only
 *   npx tsx scripts/dj-sets-build-compilations.mts --render <index>
 *   npx tsx scripts/dj-sets-build-compilations.mts --render-all [--resume]
 *   npx tsx scripts/dj-sets-build-compilations.mts --allow-loop-fill --render-all
 *
 * Plan: `planCompilationSet` distributes the ordered collection across as many
 * exactly-30:00 comps as it needs. A source longer than the target is SPLIT
 * across comps (never trimmed); a short tail is closed with a GENERATED fill.
 * Generated fill requires the Comfy driver:
 *
 *   MEDIA_STUDIO_COMFY_BASE_URL=http://127.0.0.1:8188
 *   MEDIA_STUDIO_COMFY_FILL_WORKFLOW=/path/to/api-workflow.json
 *
 * Without that configuration the builder REFUSES
 * (`dj_sets_fill_generator_unconfigured`) instead of silently looping. Loop
 * fill remains available only through the explicit `--allow-loop-fill` flag.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	planCompilationSet,
	type CompilationSetComp
} from '../src/lib/dj-mix/assembly.ts';
import {
	DjSetsFillError,
	createLoopFillPort,
	resolveComfyFillPort,
	type FillPort
} from '../src/lib/server/dj-sets-fill.ts';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const SOURCE =
	process.env.DJ_SETS_SOURCE ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/lunavega-root-2026-11-21-plus';
const OUT =
	process.env.DJ_SETS_OUT ?? join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts');
const PLANS = process.env.DJ_SETS_PLANS ?? join(OUT, 'plans');
const TARGET_SECONDS = Number(process.env.DJ_SETS_TARGET ?? 1800);
const FPS = Number(process.env.DJ_SETS_FPS ?? 30);
const WIDTH = 1280;
const HEIGHT = 720;
const FILL_PROMPT =
	process.env.DJ_SETS_FILL_PROMPT ??
	'Abstract branded interlude for a DJ set: slow camera drift, stage haze, warm practical lights, no text, no faces.';
const VIDEO_ENCODER =
	process.env.DJ_SETS_VIDEO_ENCODER ?? (process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264');
const VIDEO_ARGS = ['-c:v', VIDEO_ENCODER, '-b:v', '3M', '-pix_fmt', 'yuv420p'];

type Clip = { path: string; durationSeconds: number; hasAudio: boolean };

async function probe(path: string): Promise<Clip> {
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path
	]);
	const info = JSON.parse(stdout) as {
		format?: { duration?: string };
		streams?: { codec_type?: string }[];
	};
	const durationSeconds = Number(info.format?.duration ?? 0);
	const hasAudio = (info.streams ?? []).some((s) => s.codec_type === 'audio');
	if (!(durationSeconds > 0)) throw new Error(`unreadable duration: ${path}`);
	return { path, durationSeconds, hasAudio };
}

async function listVideos(dir: string): Promise<string[]> {
	const { stdout } = await run('find', [
		dir, '-type', 'f', '(', '-iname', '*.mp4', '-o', '-iname', '*.mov', '-o', '-iname', '*.m4v', ')'
	]);
	return stdout
		.split('\n')
		.filter(Boolean)
		.filter((p) => !basename(p).startsWith('._'))
		.sort();
}

function buildPlanSet(clips: Clip[], fillStrategy: 'generate' | 'loop') {
	return planCompilationSet({
		targetSeconds: TARGET_SECONDS,
		fps: FPS,
		fillStrategy,
		minFillSeconds: 0,
		clips: clips.map((c, i) => ({
			id: `${i + 1}-${basename(c.path)}`,
			durationSeconds: c.durationSeconds
		}))
	});
}

async function normalizeSegment(clip: Clip, seconds: number, outPath: string, startSeconds = 0) {
	const args = ['-y'];
	if (startSeconds > 0) args.push('-ss', String(startSeconds));
	args.push('-i', clip.path);
	if (!clip.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
	args.push(
		'-t', String(seconds),
		'-vf', `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p`,
		...VIDEO_ARGS,
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest',
		'-f', 'mpegts',
		outPath
	);
	await run('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
}

async function normalizeLooped(inputPath: string, seconds: number, outPath: string) {
	await run(
		'ffmpeg',
		[
			'-y', '-stream_loop', '-1', '-i', inputPath,
			'-t', String(seconds),
			'-vf', `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p`,
			...VIDEO_ARGS,
			'-c:a', 'aac', '-ar', '48000', '-ac', '2',
			'-shortest', '-f', 'mpegts', outPath
		],
		{ maxBuffer: 64 * 1024 * 1024 }
	);
}

function resolveFillPort(
	fillPort: FillPort | null,
	clips: Clip[],
	compIndex: number
): FillPort {
	if (fillPort) return fillPort;
	const lastClip = clips.at(-1);
	if (!lastClip) throw new DjSetsFillError('dj_sets_fill_generator_unconfigured', 'No source clip to loop');
	console.warn(
		`comp ${compIndex}: LOOP FILL (explicit --allow-loop-fill); generated fill is the production path`
	);
	return createLoopFillPort(lastClip.path);
}

async function renderComp(
	comp: CompilationSetComp,
	clips: Clip[],
	fillPort: FillPort | null
) {
	const index = comp.index;
	const dir = join(OUT, `comp-${String(index).padStart(2, '0')}`);
	await mkdir(dir, { recursive: true });
	const byId = new Map(clips.map((c, i) => [`${i + 1}-${basename(c.path)}`, c]));
	const list: string[] = [];
	let segN = 0;
	for (const seg of comp.plan.segments) {
		segN += 1;
		const out = join(dir, `seg-${String(segN).padStart(3, '0')}.ts`);
		const seconds = seg.frameCount / FPS;
		if (seg.kind === 'placed') {
			const clip = byId.get(seg.clipId);
			if (!clip) throw new Error(`missing clip ${seg.clipId}`);
			await normalizeSegment(clip, seconds, out, seg.sourceStartFrame / FPS);
		} else if (seg.strategy === 'loop') {
			const clip = seg.sourceClipId ? byId.get(seg.sourceClipId) : undefined;
			if (!clip) throw new Error(`loop fill with no source clip on comp ${index}`);
			await normalizeLooped(clip.path, seconds, out);
		} else {
			const port = resolveFillPort(fillPort, clips, index);
			if (port.provider === 'loop')
				throw new DjSetsFillError(
					'dj_sets_fill_generator_unconfigured',
					'A generate segment requires the Comfy fill driver'
				);
			const generated = await port.generate({
				jobIndex: seg.jobIndex ?? 0,
				frameCount: seg.frameCount,
				fps: FPS,
				width: WIDTH,
				height: HEIGHT,
				prompt: FILL_PROMPT
			});
			// A generated clip is normalized to the exact planned frames by
			// looping it into the segment window; the plan still owns exactness.
			await normalizeLooped(generated.path, seconds, out);
		}
		list.push(`file '${out.replace(/'/g, "'\\''")}'`);
	}
	const listPath = join(dir, 'concat.txt');
	await writeFile(listPath, list.join('\n') + '\n');
	const finalPath = join(dir, `dj-sets-comp-${String(index).padStart(2, '0')}-draft.mp4`);
	await run('ffmpeg', [
		'-y', '-f', 'concat', '-safe', '0', '-i', listPath,
		'-c', 'copy', '-t', String(TARGET_SECONDS), '-movflags', '+faststart', finalPath
	], { maxBuffer: 64 * 1024 * 1024 });
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', finalPath
	]);
	const measured = Number(stdout.trim());
	return { finalPath, measured, plan: comp.plan };
}

async function main() {
	const args = new Set(process.argv.slice(2));
	const allowLoopFill = args.has('--allow-loop-fill');
	const fillStrategy = allowLoopFill ? 'loop' : 'generate';
	await mkdir(OUT, { recursive: true });
	await mkdir(PLANS, { recursive: true });
	const files = await listVideos(SOURCE);
	const clips: Clip[] = [];
	for (const f of files) {
		try {
			clips.push(await probe(f));
		} catch (e) {
			console.error(`skip ${f}: ${(e as Error).message}`);
		}
	}
	const set = buildPlanSet(clips, fillStrategy);
	const targetFrames = set.targetFrames;
	console.log(
		`source=${SOURCE}\nvideos=${clips.length} comps=${set.comps.length} target=${TARGET_SECONDS}s fill=${fillStrategy}`
	);

	const manifest: Record<string, unknown> = {
		source: SOURCE,
		targetSeconds: TARGET_SECONDS,
		fps: FPS,
		schema: set.schema,
		sourceFrames: set.sourceFrames,
		fillJobs: set.fillJobs,
		splitClips: set.splitClips,
		comps: []
	};
	for (const comp of set.comps) {
		const sumFrames = comp.plan.segments.reduce((sum, segment) => sum + segment.frameCount, 0);
		const exact = sumFrames === targetFrames;
		await writeFile(
			join(PLANS, `comp-${String(comp.index).padStart(2, '0')}.json`),
			JSON.stringify(comp.plan, null, 2) + '\n'
		);
		(manifest.comps as Record<string, unknown>[]).push({
			index: comp.index,
			clips: comp.plan.segments.filter((segment) => segment.kind === 'placed').length,
			sourceSeconds: comp.plan.placedFrames / FPS,
			frames: sumFrames,
			exact,
			fillJobs: comp.plan.fillJobs,
			trimmedFrames: comp.plan.trimmedFrames
		});
		console.log(
			`comp ${comp.index}: placements=${comp.plan.segments.filter((s) => s.kind === 'placed').length} src=${(comp.plan.placedFrames / FPS).toFixed(1)}s frames=${sumFrames} exact=${exact} fillJobs=${comp.plan.fillJobs}`
		);
	}
	await writeFile(join(PLANS, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
	console.log('plans written to', PLANS);

	if (args.has('--plan-only')) return;

	let fillPort: FillPort | null = null;
	if (fillStrategy === 'generate') {
		fillPort = await resolveComfyFillPort({ env: process.env, outputDir: join(OUT, 'fill') });
		if (!fillPort)
			throw new DjSetsFillError(
				'dj_sets_fill_generator_unconfigured',
				'Generated fill needs MEDIA_STUDIO_COMFY_BASE_URL + MEDIA_STUDIO_COMFY_FILL_WORKFLOW. Pass --allow-loop-fill for a loop-fill draft.'
			);
	}
	if (args.has('--render-all')) {
		for (const comp of set.comps) {
			const finalPath = join(
				OUT,
				`comp-${String(comp.index).padStart(2, '0')}`,
				`dj-sets-comp-${String(comp.index).padStart(2, '0')}-draft.mp4`
			);
			if (args.has('--resume') && existsSync(finalPath)) {
				console.log(`comp ${comp.index}: exists, skip`);
				continue;
			}
			const t0 = Date.now();
			const r = await renderComp(comp, clips, fillPort);
			console.log(
				`comp ${comp.index}: rendered ${r.finalPath} measured=${r.measured}s (${((Date.now() - t0) / 1000).toFixed(0)}s)`
			);
		}
		return;
	}
	const renderArg = process.argv.find((a) => a.startsWith('--render=')) ?? null;
	if (renderArg) {
		const index = Number(renderArg.split('=')[1]);
		const comp = set.comps.find((entry) => entry.index === index);
		if (!comp) throw new Error(`bad comp index ${index}`);
		const t0 = Date.now();
		const r = await renderComp(comp, clips, fillPort);
		console.log(
			`comp ${index}: rendered ${r.finalPath} measured=${r.measured}s (${((Date.now() - t0) / 1000).toFixed(0)}s)`
		);
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
