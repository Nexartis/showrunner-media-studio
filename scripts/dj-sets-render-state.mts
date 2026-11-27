/**
 * Render one compilation from the editor state (saved order), applying the
 * no-trim / bumpers / generated-fill / 0.1 s pause / 0.5 s fade rules.
 *
 *   npx tsx scripts/dj-sets-render-state.mts --comp comp-01
 */
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { planCompilationFit, type CompilationFitPlan, type CompilationFitSegment } from '../src/lib/dj-mix/compilation-fit.ts';

const run = promisify(execFile);
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2');
const TARGET_SECONDS = 1800;
const FPS = 30;
const PAUSE_SECONDS = 0.1;
const FADE_SECONDS = 0.5;

type CatalogItem = { id: string; path: string; name: string; kind: 'clip' | 'bumper'; durationSeconds: number };
type Media = { id: string; path: string; durationSeconds: number; hasAudio: boolean };

async function probeAudio(path: string): Promise<boolean> {
	const { stdout } = await run('ffprobe', [
		'-v', 'error', '-print_format', 'json', '-show_streams', path
	]);
	const info = JSON.parse(stdout) as { streams?: { codec_type?: string }[] };
	return (info.streams ?? []).some((stream) => stream.codec_type === 'audio');
}

async function normalizeVideo(source: Media, durationSeconds: number, outPath: string, extraPauseSeconds = 0): Promise<void> {
	const total = durationSeconds + extraPauseSeconds;
	const fade = Math.min(FADE_SECONDS, durationSeconds / 2);
	const fadeOutStart = Math.max(0, durationSeconds - fade);
	const pad = extraPauseSeconds > 0 ? `,tpad=stop_mode=add:stop_duration=${extraPauseSeconds}` : '';
	const apad = extraPauseSeconds > 0 ? `,apad=pad_dur=${extraPauseSeconds}` : '';
	const args = ['-y', '-i', source.path];
	if (!source.hasAudio) args.push('-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo');
	args.push(
		'-t', String(total),
		'-vf', `scale=1280:720:force_original_aspect_ratio=decrease,pad=1280:720:(ow-iw)/2:(oh-ih)/2,fps=${FPS},format=yuv420p,fade=t=in:st=0:d=${fade},fade=t=out:st=${fadeOutStart}:d=${fade}${pad}`,
		'-af', `afade=t=in:st=0:d=${fade},afade=t=out:st=${fadeOutStart}:d=${fade}${apad}`,
		'-c:v', 'h264_videotoolbox', '-b:v', '3M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	);
	await run('ffmpeg', args, { maxBuffer: 64 * 1024 * 1024 });
}

async function renderGenerated(durationSeconds: number, outPath: string, extraPauseSeconds = 0): Promise<void> {
	const total = durationSeconds + extraPauseSeconds;
	const fade = Math.min(FADE_SECONDS, durationSeconds / 2);
	const pad = extraPauseSeconds > 0 ? `,tpad=stop_mode=add:stop_duration=${extraPauseSeconds}` : '';
	const font = '/System/Library/Fonts/Helvetica.ttc';
	const vf =
		`drawtext=fontfile=${font}:text='AIMVS':fontcolor=0xE7E9EE:fontsize=150:x=(w-text_w)/2:y=(h-text_h)/2-30,` +
		`drawtext=fontfile=${font}:text='AI MUSIC VIDEO SHOW':fontcolor=0x98A2B3:fontsize=36:x=(w-text_w)/2:y=(h-text_h)/2+80,` +
		`fade=t=in:st=0:d=${fade},fade=t=out:st=${Math.max(0, durationSeconds - fade)}:d=${fade}${pad}`;
	await run('ffmpeg', [
		'-y', '-f', 'lavfi', '-i', `color=c=0x0b0d12:s=1280x720:r=${FPS}`,
		'-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
		'-t', String(total),
		'-vf', vf,
		'-c:v', 'h264_videotoolbox', '-b:v', '3M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	], { maxBuffer: 32 * 1024 * 1024 });
}

async function renderTail(outPath: string): Promise<void> {
	await run('ffmpeg', [
		'-y', '-f', 'lavfi', '-i', `color=c=black:s=1280x720:r=${FPS}`,
		'-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo',
		'-t', '1.0',
		'-c:v', 'h264_videotoolbox', '-g', '1', '-b:v', '1M', '-pix_fmt', 'yuv420p',
		'-c:a', 'aac', '-ar', '48000', '-ac', '2',
		'-shortest', '-f', 'mpegts', outPath
	], { maxBuffer: 16 * 1024 * 1024 });
}

async function renderComp(compId: string, plan: CompilationFitPlan, byId: Map<string, Media>): Promise<string> {
	const dir = join(OUT, compId);
	await mkdir(dir, { recursive: true });
	const list: string[] = [];
	let index = 0;
	const segments = plan.segments as CompilationFitSegment[];
	for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
		const segment = segments[segmentIndex];
		if (segment.kind === 'pause') continue;
		index += 1;
		const out = join(dir, `seg-${String(index).padStart(4, '0')}.ts`);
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
		list.push(`file '${out.replace(/'/g, "'\\''")}'`);
	}
	index += 1;
	const tail = join(dir, `seg-${String(index).padStart(4, '0')}-tail.ts`);
	await renderTail(tail);
	list.push(`file '${tail.replace(/'/g, "'\\''")}'`);
	const listPath = join(dir, 'concat.txt');
	await writeFile(listPath, list.join('\n') + '\n');
	const finalPath = join(dir, `dj-sets-${compId}-v2.mp4`);
	await run('ffmpeg', [
		'-y', '-f', 'concat', '-safe', '0', '-i', listPath,
		'-c', 'copy', '-t', String(TARGET_SECONDS), '-movflags', '+faststart', finalPath
	], { maxBuffer: 64 * 1024 * 1024 });
	return finalPath;
}

async function main() {
	const flag = process.argv.indexOf('--comp');
	const compId = flag >= 0 ? process.argv[flag + 1] : '';
	if (!/^comp-\d{2}$/u.test(compId)) throw new Error('usage: --comp comp-NN');
	const catalog = JSON.parse(await readFile(join(OUT, 'catalog-v2.json'), 'utf8')) as { items: CatalogItem[] };
	const state = JSON.parse(await readFile(join(OUT, 'state-v2.json'), 'utf8')) as {
		comps: { id: string; clipIds: string[] }[];
	};
	const comp = state.comps.find((entry) => entry.id === compId);
	if (!comp) throw new Error(`comp not in state: ${compId}`);
	const catalogById = new Map(catalog.items.map((item) => [item.id, item]));
	const clips = comp.clipIds.map((id) => {
		const item = catalogById.get(id);
		if (!item) throw new Error(`clip not in catalog: ${id}`);
		return { id: item.id, durationSeconds: item.durationSeconds };
	});
	const bumpers = catalog.items
		.filter((item) => item.kind === 'bumper')
		.map((item) => ({ id: item.id, durationSeconds: item.durationSeconds }));
	const plan = planCompilationFit({
		targetSeconds: TARGET_SECONDS,
		fps: FPS,
		pauseSeconds: PAUSE_SECONDS,
		fadeSeconds: FADE_SECONDS,
		clips,
		bumpers
	});
	const byId = new Map<string, Media>();
	for (const item of [...catalog.items.filter((entry) => entry.kind === 'clip'), ...catalog.items.filter((entry) => entry.kind === 'bumper')]) {
		byId.set(item.id, {
			id: item.id,
			path: item.path,
			durationSeconds: item.durationSeconds,
			hasAudio: await probeAudio(item.path)
		});
	}
	const path = await renderComp(compId, plan, byId);
	console.log(`rendered ${basename(path)} frames=${plan.totalFrames} exact=${plan.totalFrames === TARGET_SECONDS * FPS} generated=${plan.generatedSeconds.toFixed(3)}s`);
}

main().catch((error) => {
	console.error(error);
	process.exit(1);
});
