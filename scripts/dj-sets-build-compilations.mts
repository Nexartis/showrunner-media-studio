/**
 * DJ Sets — build exact 30:00 compilation drafts from a branded collection.
 *
 * Usage:
 *   npx tsx scripts/dj-sets-build-compilations.mts --plan-only
 *   npx tsx scripts/dj-sets-build-compilations.mts --render <index>
 *   npx tsx scripts/dj-sets-build-compilations.mts --render-all [--resume]
 *
 * Plan: partition the ordered collection into ~30:00 buckets, use the tested
 * `planAssembly` to reach exact target frames (loop-fill for the tail), then
 * render by normalizing each clip to a common MPEG-TS profile and concat-copying.
 * This is a DRAFT builder; generated (Comfy) fill is the production upgrade.
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planAssembly } from '../src/lib/dj-mix/assembly.ts';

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
const VIDEO_ARGS = ['-c:v', 'h264_videotoolbox', '-b:v', '3M', '-pix_fmt', 'yuv420p'];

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

function partition(clipsClip: Clip[]) {
	const comps: Clip[][] = [];
	let bucket: Clip[] = [];
	let sum = 0;
	for (const c of clipsClip) {
		if (bucket.length > 0 && sum + c.durationSeconds > TARGET_SECONDS + 0.5) {
			comps.push(bucket);
			bucket = [];
			sum = 0;
		}
		bucket.push(c);
		sum += c.durationSeconds;
	}
	if (bucket.length) comps.push(bucket);
	return comps;
}

function buildPlan(index: number, clips: Clip[]) {
	const targetFrames = Math.round(TARGET_SECONDS * FPS);
	const totalFrames = clips.reduce((sum, c) => sum + Math.round(c.durationSeconds * FPS), 0);
	const fillStrategy = totalFrames > targetFrames ? 'trim' : 'loop';
	const assembly = planAssembly({
		targetSeconds: TARGET_SECONDS,
		fps: FPS,
		fillStrategy,
		minFillSeconds: 0,
		clips: clips.map((c, i) => ({ id: `${index}-${i}-${basename(c.path)}`, durationSeconds: c.durationSeconds }))
	});
	const byId = new Map(clips.map((c, i) => [`${index}-${i}-${basename(c.path)}`, c]));
	return { index, assembly, byId };
}

async function normalizeSegment(clip: Clip, durationSeconds: number, outPath: string) {
	const args = ['-y', '-i', clip.path];
	if (!clip.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
	args.push(
		'-t', String(durationSeconds),
		'-vf', `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p`,
		...VIDEO_ARGS,
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest',
		'-f', 'mpegts',
		outPath
	);
	await run('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
}

async function renderComp(index: number, clips: Clip[]) {
	const dir = join(OUT, `comp-${String(index).padStart(2, '0')}`);
	await mkdir(dir, { recursive: true });
	const { assembly, byId } = buildPlan(index, clips);
	const list: string[] = [];
	let segN = 0;
	for (const seg of assembly.segments) {
		segN += 1;
		const out = join(dir, `seg-${String(segN).padStart(3, '0')}.ts`);
		if (seg.kind === 'placed') {
			const clip = byId.get(seg.clipId);
			if (!clip) throw new Error(`missing clip ${seg.clipId}`);
			const seconds = seg.frameCount / FPS;
			await normalizeSegment(clip, seconds, out);
		} else {
			const lastClip = byId.get(assembly.segments.filter((s: any) => s.kind === 'placed').at(-1)?.clipId);
			if (!lastClip) throw new Error('fill with no placed clip');
			const seconds = seg.frameCount / FPS;
			const args = [
				'-y', '-stream_loop', '-1', '-i', lastClip.path,
				'-t', String(seconds),
				'-vf', `scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease,pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p`,
				...VIDEO_ARGS,
				'-c:a', 'aac', '-ar', '48000', '-ac', '2',
				'-shortest', '-f', 'mpegts', out
			];
			await run('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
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
	return { finalPath, measured, assembly };
}

async function main() {
	const args = new Set(process.argv.slice(2));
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
	const groups = partition(clips);
	console.log(`source=${SOURCE}\nvideos=${clips.length} comps=${groups.length} target=${TARGET_SECONDS}s`);
	const manifest: any = { source: SOURCE, targetSeconds: TARGET_SECONDS, fps: FPS, comps: [] };
	for (let i = 0; i < groups.length; i++) {
		const index = i + 1;
		const { assembly } = buildPlan(index, groups[i]);
		const sumFrames = assembly.segments.reduce((s: number, x: any) => s + x.frameCount, 0);
		const exact = sumFrames === Math.round(TARGET_SECONDS * FPS);
		await writeFile(join(PLANS, `comp-${String(index).padStart(2, '0')}.json`), JSON.stringify(assembly, null, 2) + '\n');
		manifest.comps.push({
			index, clips: groups[i].length, sourceSeconds: groups[i].reduce((s, c) => s + c.durationSeconds, 0),
			frames: sumFrames, exact
		});
		console.log(`comp ${index}: clips=${groups[i].length} src=${manifest.comps.at(-1).sourceSeconds.toFixed(1)}s frames=${sumFrames} exact=${exact}`);
	}
	await writeFile(join(PLANS, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
	console.log('plans written to', PLANS);

	if (args.has('--plan-only')) return;
	if (args.has('--render-all')) {
		for (const c of manifest.comps) {
			const finalPath = join(OUT, `comp-${String(c.index).padStart(2, '0')}`, `dj-sets-comp-${String(c.index).padStart(2, '0')}-draft.mp4`);
			if (args.has('--resume') && existsSync(finalPath)) {
				console.log(`comp ${c.index}: exists, skip`);
				continue;
			}
			const t0 = Date.now();
			const r = await renderComp(c.index, groups[c.index - 1]);
			console.log(`comp ${c.index}: rendered ${r.finalPath} measured=${r.measured}s (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
		}
		return;
	}
	const renderArg = process.argv.find((a) => a.startsWith('--render=')) ?? null;
	if (renderArg) {
		const index = Number(renderArg.split('=')[1]);
		if (!(index >= 1 && index <= groups.length)) throw new Error(`bad comp index ${index}`);
		const t0 = Date.now();
		const r = await renderComp(index, groups[index - 1]);
		console.log(`comp ${index}: rendered ${r.finalPath} measured=${r.measured}s (${((Date.now() - t0) / 1000).toFixed(0)}s)`);
	}
}

main().catch((e) => {
	console.error(e);
	process.exit(1);
});
