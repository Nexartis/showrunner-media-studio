// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/** Render the exact saved DJ Sets plan and publish its measured readback. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
	compileProgram,
	type Program,
	type ProgramMedia,
	type ProgramPlan,
	type ProgrammingInputs
} from './dj-sets-program.mts';
import {
	acquireProductionLock,
	pruneSegments,
	reuseSegment,
	saveSegment,
	segmentRenderKey
} from './dj-sets-render-cache.mts';

const run = promisify(execFile);
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = resolve(
	process.env.DJ_SETS_OUT ?? join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2')
);
const WIDTH = Number(process.env.DJ_SETS_WIDTH ?? 1920);
const HEIGHT = Number(process.env.DJ_SETS_HEIGHT ?? 1080);
const SAMPLE_RATE = 48_000;
const ENCODER = process.env.DJ_SETS_VIDEO_ENCODER ?? 'h264_videotoolbox';
const VIDEO_BITRATE = process.env.DJ_SETS_VIDEO_BITRATE ?? '18M';

const arg = (flag: string) => {
	const position = process.argv.indexOf(flag);
	return position < 0 ? undefined : process.argv[position + 1];
};

async function readJson<T>(file: string, optional = false): Promise<T> {
	try {
		return JSON.parse(await readFile(file, 'utf8')) as T;
	} catch (error) {
		if (optional && (error as NodeJS.ErrnoException).code === 'ENOENT') return null as T;
		throw error;
	}
}

async function ffmpeg(args: string[]): Promise<void> {
	await run('ffmpeg', ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
		maxBuffer: 16 * 1024 * 1024
	});
}

async function probeStreams<T>(path: string, options: string[] = []): Promise<T[]> {
	const { stdout } = await run('ffprobe', [
		'-v',
		'error',
		...options,
		'-show_streams',
		'-of',
		'json',
		path
	]);
	return (JSON.parse(stdout) as { streams: T[] }).streams;
}

async function renderSegment(options: {
	segment: ProgramPlan['segments'][number];
	pauseFrames: number;
	fps: number;
	fadeFrames: number;
	media?: ProgramMedia;
	gainDb: number;
	videoPath: string;
	audioPath: string;
}): Promise<void> {
	const { segment, pauseFrames, fps, fadeFrames, media, gainDb, videoPath, audioPath } = options;
	const frames = segment.frameCount + pauseFrames;
	const seconds = segment.frameCount / fps;
	const fade = Math.min(fadeFrames / fps, seconds / 2);
	const endFade = seconds - fade;
	const font = '/System/Library/Fonts/Helvetica.ttc';
	const card = 'card' in segment ? segment.card : undefined;
	if (!media && !card) throw new Error(`render_source_missing: ${segment.id}`);
	const input = media
		? ['-i', media.path]
		: ['-f', 'lavfi', '-i', `color=c=${card?.color}:s=${WIDTH}x${HEIGHT}:r=${fps}`];
	const hasAudio =
		media &&
		(media.hasAudio ??
			(await probeStreams<{ codec_type: string }>(media.path)).some(
				(stream) => stream.codec_type === 'audio'
			));
	if (!hasAudio) input.push('-f', 'lavfi', '-i', `anullsrc=r=${SAMPLE_RATE}:cl=stereo`);
	const cardText = card
		? [
				`drawbox=x=iw*0.1:y=ih*0.23:w=iw*0.8:h=ih*0.005:color=white@0.65:t=fill`,
				`drawtext=fontfile=${font}:text='${card.heading}':fontcolor=white:fontsize=${Math.max(14, Math.round(HEIGHT * 0.065))}:x=(w-tw)/2:y=h*0.42`,
				`drawtext=fontfile=${font}:text='${card.subheading}':fontcolor=white@0.82:fontsize=${Math.max(14, Math.round(HEIGHT * 0.034))}:x=(w-tw)/2:y=h*0.55`
			]
		: [];
	const video = [
		'setpts=PTS-STARTPTS',
		`fps=${fps}`,
		`scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos:out_color_matrix=bt709:out_range=tv`,
		`pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
		'setsar=1',
		'format=yuv420p',
		...cardText,
		`tpad=stop_mode=clone:stop_duration=${seconds}`,
		`trim=end_frame=${segment.frameCount}`,
		`fade=t=in:d=${fade}`,
		`fade=t=out:st=${endFade}:d=${fade}`,
		...(pauseFrames ? [`tpad=stop_mode=add:stop=${pauseFrames}`] : [])
	].join(',');
	const audio = [
		'asetpts=PTS-STARTPTS',
		`aresample=${SAMPLE_RATE}`,
		...(gainDb ? [`volume=${gainDb}dB`] : []),
		`afade=t=in:d=${fade}`,
		`afade=t=out:st=${endFade}:d=${fade}`,
		`atrim=end_sample=${Math.round(seconds * SAMPLE_RATE)}`,
		'apad',
		`atrim=end_sample=${Math.round((frames * SAMPLE_RATE) / fps)}`
	].join(',');
	await ffmpeg([
		...input,
		'-filter_complex',
		`[0:v]${video}[v];[${hasAudio ? 0 : 1}:a]${audio}[a]`,
		'-map',
		'[v]',
		'-c:v',
		ENCODER,
		'-b:v',
		VIDEO_BITRATE,
		'-profile:v',
		'high',
		'-pix_fmt',
		'yuv420p',
		'-color_range',
		'tv',
		'-colorspace',
		'bt709',
		'-color_primaries',
		'bt709',
		'-color_trc',
		'bt709',
		'-bf',
		'0',
		'-video_track_timescale',
		String(fps),
		'-frames:v',
		String(frames),
		videoPath,
		'-map',
		'[a]',
		'-c:a',
		'pcm_s24le',
		'-ar',
		String(SAMPLE_RATE),
		'-ac',
		'2',
		audioPath
	]);
}

function concatEntry(file: string, seconds: number): string {
	return `file '${file.replace(/'/g, "'\\''")}'\nduration ${seconds.toFixed(9)}`;
}

type AudioMix = { planDigest: string; gainByStartFrame: Record<string, number> };

export async function renderComp(
	comp: Program,
	plan: ProgramPlan,
	byId: Map<string, ProgramMedia>,
	mix?: AudioMix
): Promise<string> {
	if (mix && mix.planDigest !== plan.digest) throw new Error('render_audio_mix_plan_changed');
	const production = 'productionMedia' in plan && plan.productionMedia;
	if (production) {
		if (plan.segments.some(({ kind }) => kind === 'generated')) {
			throw new Error('review_video_missing: cannot render a programme with a placeholder');
		}
	}
	const usedMedia = new Set(
		plan.segments.filter(({ kind }) => kind === 'clip' || kind === 'bumper').map(({ id }) => id)
	);
	for (const id of usedMedia) {
		const media = byId.get(id);
		if (!media?.sha256) {
			if (production) throw new Error(`render_source_hash_missing: ${id}`);
			continue;
		}
		const hash = createHash('sha256');
		for await (const chunk of createReadStream(media.path)) hash.update(chunk);
		if (hash.digest('hex') !== media.sha256) throw new Error(`render_source_changed: ${id}`);
	}
	const dir = join(OUT, comp.id);
	await mkdir(dir, { recursive: true });
	const scratch = await mkdtemp(join(dir, '.render-'));
	try {
		const videoList: string[] = [];
		const audioList: string[] = [];
		const cacheRoot = join(dir, '.segment-cache');
		const retained = new Set<string>();
		const renderer = createHash('sha256')
			.update(await readFile(fileURLToPath(import.meta.url)))
			.digest('hex');
		const { stdout: ffmpegBuild } = await run('ffmpeg', ['-version']);
		let reused = 0;
		let rendered = 0;
		for (const [index, segment] of plan.segments.entries()) {
			if (segment.kind === 'pause') continue;
			const next = plan.segments[index + 1];
			const pauseFrames = next?.kind === 'pause' ? next.frameCount : 0;
			const videoPath = join(scratch, `${index}.mp4`);
			const audioPath = join(scratch, `${index}.wav`);
			const gainDb = mix?.gainByStartFrame[String(segment.startFrame)] ?? 0;
			if (!Number.isFinite(gainDb) || gainDb < -24 || gainDb > 8)
				throw new Error(`render_audio_gain_invalid: ${segment.id}`);
			const media = byId.get(segment.id);
			const key = media?.sha256
				? segmentRenderKey({
						renderer,
						ffmpegBuild,
						sourceSha256: media.sha256,
						hasAudio: media.hasAudio ?? null,
						frames: segment.frameCount,
						pauseFrames,
						fps: plan.fps,
						fadeFrames: plan.fadeFrames,
						gainDb,
						width: WIDTH,
						height: HEIGHT,
						sampleRate: SAMPLE_RATE,
						encoder: ENCODER,
						bitrate: VIDEO_BITRATE
					})
				: undefined;
			if (key) retained.add(key);
			if (key && (await reuseSegment(cacheRoot, key, videoPath, audioPath))) {
				reused += 1;
			} else {
				await renderSegment({
					segment,
					pauseFrames,
					fps: plan.fps,
					fadeFrames: plan.fadeFrames,
					media,
					gainDb,
					videoPath,
					audioPath
				});
				rendered += 1;
				if (key) await saveSegment(cacheRoot, key, videoPath, audioPath);
			}
			const seconds = (segment.frameCount + pauseFrames) / plan.fps;
			videoList.push(concatEntry(videoPath, seconds));
			audioList.push(concatEntry(audioPath, seconds));
		}
		const videoConcat = join(scratch, 'video.txt');
		const audioConcat = join(scratch, 'audio.txt');
		await Promise.all([
			writeFile(videoConcat, videoList.join('\n') + '\n'),
			writeFile(audioConcat, audioList.join('\n') + '\n')
		]);
		const pcm = join(scratch, 'programme-audio.wav');
		await ffmpeg([
			'-f',
			'concat',
			'-safe',
			'0',
			'-i',
			audioConcat,
			'-map',
			'0:a:0',
			'-c:a',
			'copy',
			pcm
		]);
		const draft = join(scratch, 'draft.mp4');
		await ffmpeg([
			'-f',
			'concat',
			'-safe',
			'0',
			'-i',
			videoConcat,
			'-i',
			pcm,
			'-map',
			'0:v:0',
			'-map',
			'1:a:0',
			'-c:v',
			'copy',
			'-c:a',
			'aac',
			'-b:a',
			'256k',
			'-video_track_timescale',
			String(plan.fps),
			'-movie_timescale',
			String(SAMPLE_RATE),
			'-metadata',
			`title=${plan.title}`,
			'-movflags',
			'+faststart',
			draft
		]);
		const streams = await probeStreams<{
			codec_type: string;
			nb_read_packets: string;
			duration_ts: number;
			time_base: string;
			start_pts: number;
			width: number;
			height: number;
		}>(draft, ['-count_packets']);
		const video = streams.find((stream) => stream.codec_type === 'video');
		const audio = streams.find((stream) => stream.codec_type === 'audio');
		const sampleCount = (plan.totalFrames * SAMPLE_RATE) / plan.fps;
		if (
			!video ||
			video.width !== WIDTH ||
			video.height !== HEIGHT ||
			Number(video.nb_read_packets) !== plan.totalFrames ||
			video.duration_ts !== plan.targetFrames ||
			video.time_base !== `1/${plan.fps}` ||
			video.start_pts !== 0 ||
			!audio ||
			audio.duration_ts !== sampleCount ||
			audio.time_base !== `1/${SAMPLE_RATE}` ||
			audio.start_pts !== 0
		) {
			throw new Error(
				`dj_sets_target_duration_mismatch: ${JSON.stringify({ targetFrames: plan.targetFrames, video, audio })}`
			);
		}
		const { size, mtimeMs } = await stat(draft);
		const evidence = {
			schema: 'aimvs-compilation/v1',
			compId: comp.id,
			title: plan.title,
			targetSeconds: plan.targetFrames / plan.fps,
			fps: plan.fps,
			totalFrames: Number(video.nb_read_packets),
			targetFrames: plan.targetFrames,
			generatedSeconds: plan.generatedSeconds,
			planDigest: plan.digest,
			pcm: {
				path: 'programme-audio.wav',
				samples: audio.duration_ts,
				sampleRate: SAMPLE_RATE,
				format: 'pcm_s24le'
			},
			audioMix: mix?.gainByStartFrame ?? {},
			segmentCache: { reused, rendered },
			artifact: {
				bytes: size,
				mtimeMs,
				width: WIDTH,
				height: HEIGHT,
				audioSamples: audio.duration_ts
			}
		};
		const sidecar = join(scratch, 'render-plan.json');
		const readback = join(scratch, 'compilation.json');
		await Promise.all([
			writeFile(sidecar, JSON.stringify(plan, null, 2) + '\n'),
			writeFile(readback, JSON.stringify(evidence, null, 2) + '\n')
		]);
		const finalPath = join(dir, `dj-sets-${comp.id}-v2.mp4`);
		await rename(draft, finalPath);
		await rename(pcm, join(dir, 'programme-audio.wav'));
		await rename(sidecar, join(dir, 'render-plan.json'));
		await rename(readback, join(dir, 'compilation.json'));
		await pruneSegments(cacheRoot, retained);
		console.log(`segments reused=${reused} rendered=${rendered}`);
		return finalPath;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

async function main(): Promise<void> {
	const compId = arg('--comp') ?? '';
	if (!/^comp-\d{2}$/u.test(compId)) throw new Error('usage: --comp comp-NN');
	const release = await acquireProductionLock(join(OUT, compId));
	try {
		const [catalog, state, manifest, metadata] = await Promise.all([
			readJson<ProgrammingInputs['catalog']>(join(OUT, 'catalog-v2.json')),
			readJson<{ comps: Program[] }>(join(OUT, 'state-v2.json')),
			readJson<ProgrammingInputs['manifest']>(join(OUT, 'manifest-v2.json'), true),
			readJson<ProgrammingInputs['metadata']>(join(dirname(OUT), 'showrunner-metadata.json'), true)
		]);
		const comp = state.comps.find((entry) => entry.id === compId);
		if (!comp) throw new Error(`comp_not_in_state: ${compId}`);
		const plan = compileProgram(comp, { catalog, manifest, metadata });
		const expected = arg('--plan-digest');
		if (expected && expected !== plan.digest)
			throw new Error('render_plan_changed: reopen the editor and review the current order');
		const mixFile = arg('--audio-mix');
		const mix = mixFile ? await readJson<AudioMix>(mixFile) : undefined;
		const path = await renderComp(
			comp,
			plan,
			new Map(catalog.items.map((item) => [item.id, item])),
			mix
		);
		console.log(
			`rendered ${basename(path)} frames=${plan.totalFrames} exact=true digest=${plan.digest}`
		);
	} finally {
		await release();
	}
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(error);
		process.exitCode = 1;
	});
}
