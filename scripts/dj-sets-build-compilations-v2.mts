/**
 * DJ Sets — v2 compilation builder (operator rules 2026-11-26).
 *
 *  - NEVER cut a source video short.
 *  - End at EXACTLY 30:00 by filling with bumpers, then a generated AIMVS
 *    bumper for any remainder.
 *  - 0.1 s pause between consecutive videos.
 *  - 0.5 s fade-out at the end and 0.5 s fade-in at the start of every video.
 *
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --plan-only
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --comp 1
 *   npx tsx scripts/dj-sets-build-compilations-v2.mts --all [--resume]
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	planCompilationFit,
	type CompilationFitPlan,
	type CompilationFitSegment
} from '../src/lib/dj-mix/compilation-fit.ts';

const run = promisify(execFile);
const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = dirname(HERE);
const COLLECTION =
	process.env.DJ_SETS_SOURCE ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/lunavega-root-2026-11-21-plus';
const BUMPERS =
	process.env.DJ_SETS_BUMPERS ??
	'/Users/tony/Desktop/My Cubicle OS/ai-music-video-show-broadcast-builder/source-media/_Bumpers';
const OUT = process.env.DJ_SETS_OUT ?? join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2');
const PLANS = join(OUT, 'plans');
const TARGET_SECONDS = Number(process.env.DJ_SETS_TARGET ?? 1800);
const FPS = Number(process.env.DJ_SETS_FPS ?? 30);
const PAUSE_SECONDS = Number(process.env.DJ_SETS_PAUSE ?? 0.1);
const FADE_SECONDS = Number(process.env.DJ_SETS_FADE ?? 0.5);
const TARGET_FRAMES = Math.round(TARGET_SECONDS * FPS);
const PAUSE_FRAMES = Math.round(PAUSE_SECONDS * FPS);

type Media = { id: string; path: string; durationSeconds: number; hasAudio: boolean };

async function probe(path: string): Promise<Media> {
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', path
	]);
	const info = JSON.parse(stdout) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
	const durationSeconds = Number(info.format?.duration ?? 0);
	if (!(durationSeconds > 0)) throw new Error(`unreadable duration: ${path}`);
	return {
		id: path,
		path,
		durationSeconds,
		hasAudio: (info.streams ?? []).some((stream) => stream.codec_type === 'audio')
	};
}

async function listVideos(dir: string): Promise<string[]> {
	const { stdout } = await run('find', [
		dir, '-type', 'f', '(', '-iname', '*.mp4', '-o', '-iname', '*.mov', '-o', '-iname', '*.m4v', ')'
	]);
	return stdout.split('\n').filter(Boolean).filter((path) => !basename(path).startsWith('._')).sort();
}

async function probeAll(dir: string): Promise<Media[]> {
	const media: Media[] = [];
	for (const path of await listVideos(dir)) {
		try {
			media.push(await probe(path));
		} catch (error) {
			console.error(`skip ${path}: ${(error as Error).message}`);
		}
	}
	return media;
}

function framesOf(seconds: number): number {
	return Math.round(seconds * FPS);
}

/** Greedy no-trim partition: every clip stays whole; fitting is by frames. */
function partition(clips: Media[]): { comps: Media[][]; skipped: Media[] } {
	const usable = clips.filter((clip) => framesOf(clip.durationSeconds) <= TARGET_FRAMES);
	const skipped = clips.filter((clip) => framesOf(clip.durationSeconds) > TARGET_FRAMES);
	const comps: Media[][] = [];
	let bucket: Media[] = [];
	for (const clip of usable) {
		const candidate = [...bucket, clip];
		const used =
			candidate.reduce((sum, item) => sum + framesOf(item.durationSeconds), 0) +
			PAUSE_FRAMES * Math.max(0, candidate.length - 1);
		if (used > TARGET_FRAMES && bucket.length > 0) {
			comps.push(bucket);
			bucket = [clip];
		} else {
			bucket = candidate;
		}
	}
	if (bucket.length > 0) comps.push(bucket);
	return { comps, skipped };
}

function buildPlan(index: number, clips: Media[], bumpers: Media[]): CompilationFitPlan {
	return planCompilationFit({
		targetSeconds: TARGET_SECONDS,
		fps: FPS,
		pauseSeconds: PAUSE_SECONDS,
		fadeSeconds: FADE_SECONDS,
		clips: clips.map((clip) => ({ id: clip.path, durationSeconds: clip.durationSeconds })),
		bumpers: bumpers.map((bumper) => ({ id: bumper.path, durationSeconds: bumper.durationSeconds }))
	});
}

async function normalizeVideo(
	source: Media,
	durationSeconds: number,
	outPath: string,
	extraPauseSeconds = 0
): Promise<void> {
	const total = durationSeconds + extraPauseSeconds;
	const fade = Math.min(FADE_SECONDS, durationSeconds / 2);
	const fadeOutStart = Math.max(0, durationSeconds - fade);
	const pad = extraPauseSeconds > 0 ? `,tpad=stop_mode=add:stop_duration=${extraPauseSeconds}` : '';
	const apad = extraPauseSeconds > 0 ? `,apad=pad_dur=${extraPauseSeconds}` : '';
	const args = ['-y', '-i', source.path];
	if (!source.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
	args.push(
		'-t', String(total),
		'-vf',
		`scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p,fade=t=in:st=0:d=${fade},fade=t=out:st=${fadeOutStart}:d=${fade}${pad}`,
		'-af', `afade=t=in:st=0:d=${fade},afade=t=out:st=${fadeOutStart}:d=${fade}${apad}`,
		'-c:v', 'h264_videotoolbox', '-b:v', '3M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	);
	await run('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
}

async function renderGenerated(
	durationSeconds: number,
	outPath: string,
	extraPauseSeconds = 0
): Promise<void> {
	const total = durationSeconds + extraPauseSeconds;
	const fade = Math.min(FADE_SECONDS, durationSeconds / 2);
	const pad = extraPauseSeconds > 0 ? `,tpad=stop_mode=add:stop_duration=${extraPauseSeconds}` : '';
	const font = '/System/Library/Fonts/Helvetica.ttc';
	const vf =
		`drawtext=fontfile=${font}:text='AIMVS':fontcolor=0xE7E9EE:fontsize=150:x=(w-text_w)/2:y=(h-text_h)/2-30,` +
		`drawtext=fontfile=${font}:text='AI MUSIC VIDEO SHOW':fontcolor=0x98A2B3:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2+80,` +
		`fade=t=in:st=0:d=${fade},fade=t=out:st=${Math.max(0, durationSeconds - fade)}:d=${fade}${pad}`;
	await run('ffmpeg', [
		'-y',
		'-f', 'lavfi', '-i', `color=c=0x0b0d12:s=1280x720:r=${FPS}`,
		'-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
		'-t', String(total),
		'-vf', vf,
		'-c:v', 'h264_videotoolbox', '-b:v', '3M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	], { maxBuffer: 32 * 1024 * 1024 });
}

async function renderTail(outPath: string): Promise<void> {
	// A keyframe-dense 0.5 s tail so the final `-t 1800` cut lands exactly on
	// the target instead of the last keyframe before it.
	await run('ffmpeg', [
		'-y',
		'-f', 'lavfi', '-i', `color=c=black:s=1280x720:r=${FPS}`,
		'-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
		'-t', '1.0',
		'-c:v', 'h264_videotoolbox', '-g', '1', '-b:v', '1M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	], { maxBuffer: 16 * 1024 * 1024 });
}

function escapeConcat(path: string): string {
	return `file '${path.replace(/'/g, "'\\''")}'`;
}

async function renderComp(index: number, plan: CompilationFitPlan, byId: Map<string, Media>): Promise<{ path: string; measured: number }> {
	const dir = join(OUT, `comp-${String(index).padStart(2, '0')}`);
	await mkdir(dir, { recursive: true });
	const list: string[] = [];
	let indexSeg = 0;
	const segments = plan.segments as CompilationFitSegment[];
	for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
		const segment = segments[segmentIndex];
		if (segment.kind === 'pause') continue;
		indexSeg += 1;
		const out = join(dir, `seg-${String(indexSeg).padStart(4, '0')}.ts`);
		const next = segments[segmentIndex + 1];
		const extraPause = next && next.kind === 'pause' ? next.durationSeconds : 0;
		if (segment.kind === 'generated') {
			// A 1-frame generated bumper produces an invalid TS; pad it to 0.2 s
			// and let the keyframe-dense tail + `-t 1800` trim the excess.
			await renderGenerated(Math.max(segment.durationSeconds, 0.2), out, extraPause);
		} else {
			const media = byId.get(segment.id);
			if (!media) throw new Error(`missing media ${segment.id}`);
			await normalizeVideo(media, segment.durationSeconds, out, extraPause);
		}
		list.push(escapeConcat(out));
	}
	indexSeg += 1;
	const tail = join(dir, `seg-${String(indexSeg).padStart(4, '0')}-tail.ts`);
	await renderTail(tail);
	list.push(escapeConcat(tail));
	const listPath = join(dir, 'concat.txt');
	await writeFile(listPath, list.join('\n') + '\n');
	const finalPath = join(dir, `dj-sets-comp-${String(index).padStart(2, '0')}-v2.mp4`);
	await run('ffmpeg', [
		'-y', '-f', 'concat', '-safe', '0', '-i', listPath,
		'-c', 'copy', '-t', String(TARGET_SECONDS), '-movflags', '+faststart', finalPath
	], { maxBuffer: 64 * 1024 * 1024 });
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', finalPath
	]);
	return { path: finalPath, measured: Number(stdout.trim()) };
}

async function main() {
	const args = new Set(process.argv.slice(2));
	await mkdir(PLANS, { recursive: true });
	const [clips, bumpers] = await Promise.all([probeAll(COLLECTION), probeAll(BUMPERS)]);
	const { comps, skipped } = partition(clips);
	console.log(`clips=${clips.length} bumpers=${bumpers.length} comps=${comps.length} skipped(>target)=${skipped.length}`);
	for (const clip of skipped) {
		console.log(`SKIP (longer than ${TARGET_SECONDS}s, never trimmed): ${clip.durationSeconds.toFixed(1)}s ${basename(clip.path)}`);
	}
	const byId = new Map([...clips, ...bumpers].map((media) => [media.path, media]));
	const manifest: any = {
		schema: 'aimvs-dj-sets-compilations/v2',
		collection: COLLECTION,
		bumpers: BUMPERS,
		targetSeconds: TARGET_SECONDS,
		fps: FPS,
		pauseSeconds: PAUSE_SECONDS,
		fadeSeconds: FADE_SECONDS,
		skipped: skipped.map((clip) => ({ path: clip.path, durationSeconds: clip.durationSeconds })),
		comps: [] as any[]
	};
	for (let i = 0; i < comps.length; i += 1) {
		const index = i + 1;
		const plan = buildPlan(index, comps[i], bumpers);
		await writeFile(join(PLANS, `comp-${String(index).padStart(2, '0')}.json`), JSON.stringify(plan, null, 2) + '\n');
		const clipped = plan.segments.filter((segment) => segment.kind === 'clip');
		const bumpersUsed = plan.segments.filter((segment) => segment.kind === 'bumper');
		const exact = plan.totalFrames === TARGET_FRAMES;
		const noTrim = clipped.every((segment) => {
			const media = byId.get(segment.id);
			return media ? segment.frameCount === framesOf(media.durationSeconds) : false;
		});
		manifest.comps.push({
			index,
			clipCount: clipped.length,
			bumperCount: bumpersUsed.length,
			generatedSeconds: Number(plan.generatedSeconds.toFixed(3)),
			totalFrames: plan.totalFrames,
			exact,
			noTrim,
			segments: plan.segments.map((segment) => ({
				kind: segment.kind,
				id: segment.id,
				startFrame: segment.startFrame,
				frameCount: segment.frameCount,
				durationSeconds: Number(segment.durationSeconds.toFixed(3))
			}))
		});
		console.log(
			`comp ${index}: clips=${clipped.length} bumpers=${bumpersUsed.length} generated=${plan.generatedSeconds.toFixed(2)}s frames=${plan.totalFrames} exact=${exact} noTrim=${noTrim}`
		);
	}
	await writeFile(join(OUT, 'manifest-v2.json'), JSON.stringify(manifest, null, 2) + '\n');
	console.log(`plans written to ${PLANS}`);

	if (args.has('--plan-only')) return;
	let renderIndex: number | null = null;
	if (!args.has('--all')) {
		const compFlag = process.argv.indexOf('--comp');
		const inline = process.argv.find((arg) => arg.startsWith('--comp='));
		if (compFlag >= 0) renderIndex = Number(process.argv[compFlag + 1]);
		else if (inline) renderIndex = Number(inline.split('=')[1]);
	}
	const targets = args.has('--all')
		? manifest.comps.map((comp: any) => comp.index)
		: renderIndex
			? [renderIndex]
			: [];
	for (const index of targets) {
		const comp = manifest.comps.find((entry: any) => entry.index === index);
		if (!comp) continue;
		const plan = JSON.parse(
			await readFile(join(PLANS, `comp-${String(index).padStart(2, '0')}.json`), 'utf8')
		) as CompilationFitPlan;
		const finalPath = join(OUT, `comp-${String(index).padStart(2, '0')}`, `dj-sets-comp-${String(index).padStart(2, '0')}-v2.mp4`);
		if (args.has('--resume') && existsSync(finalPath)) {
			console.log(`comp ${index}: exists, skip`);
			continue;
		}
		const started = Date.now();
		const result = await renderComp(index, plan, byId);
		console.log(`comp ${index}: ${result.path} measured=${result.measured}s (${((Date.now() - started) / 1000).toFixed(0)}s)`);
	}
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
