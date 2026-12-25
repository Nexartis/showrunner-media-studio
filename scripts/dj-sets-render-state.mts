// SPDX-License-Identifier: MIT
/** Render the exact saved DJ Sets plan and publish its measured readback. */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { promisify } from 'node:util';
import { link, mkdir, mkdtemp, readFile, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Program, ProgramMedia, ProgramPlan } from './dj-sets-program.mts';
import { readSavedProduction } from './dj-sets-production-gate.mts';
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
const ENCODER =
	process.env.DJ_SETS_VIDEO_ENCODER ??
	(process.platform === 'darwin' ? 'h264_videotoolbox' : 'libx264');
const VIDEO_BITRATE = process.env.DJ_SETS_VIDEO_BITRATE ?? '18M';

const arg = (flag: string) => {
	const position = process.argv.indexOf(flag);
	return position < 0 ? undefined : process.argv[position + 1];
};

async function readJson<T>(file: string): Promise<T> {
	return JSON.parse(await readFile(file, 'utf8')) as T;
}

const FFMPEG_BIN = process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg';
const FFPROBE_BIN = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';

function resolveFfmpegThreads(): number | null {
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

const FFMPEG_THREADS = resolveFfmpegThreads();
const FFMPEG_THREAD_ARGS = FFMPEG_THREADS !== null ? ['-threads', String(FFMPEG_THREADS)] : [];
const FFMPEG_FILTER_THREAD_ARGS =
	FFMPEG_THREADS !== null ? ['-filter_complex_threads', String(FFMPEG_THREADS)] : [];
const HARDWARE_ENCODER_FALLBACK_RE =
	/(h264_vaapi|vaapi|vaInitialize|Failed to initialise VAAPI|h264_nvenc|nvenc|Cannot load libcuda|No NVENC capable devices|OpenEncodeSessionEx failed|h264_videotoolbox|videotoolbox|vtenc|cannot create compression session)/i;

function isHardwareEncoderFailure(error: unknown): boolean {
	const err = error as { stderr?: string; message?: string } | null;
	return HARDWARE_ENCODER_FALLBACK_RE.test(`${err?.stderr ?? ''} ${err?.message ?? ''}`);
}

function buildVideoEncodeOptions(encoder: string): {
	preInputArgs: string[];
	filterSuffix: string;
	codecArgs: string[];
} {
	if (encoder === 'h264_vaapi') {
		return {
			preInputArgs: [
				'-vaapi_device',
				process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128'
			],
			filterSuffix: ',format=nv12,hwupload',
			codecArgs: [
				...FFMPEG_THREAD_ARGS,
				'-c:v',
				'h264_vaapi',
				'-bf',
				'0',
				'-b:v',
				VIDEO_BITRATE,
				'-profile:v',
				'high'
			]
		};
	}
	if (encoder === 'h264_nvenc') {
		return {
			preInputArgs: [],
			filterSuffix: '',
			codecArgs: [
				...FFMPEG_THREAD_ARGS,
				'-c:v',
				'h264_nvenc',
				'-preset',
				'p4',
				'-b:v',
				VIDEO_BITRATE,
				'-profile:v',
				'high',
				'-pix_fmt',
				'yuv420p'
			]
		};
	}
	return {
		preInputArgs: [],
		filterSuffix: '',
		codecArgs: [
			...FFMPEG_THREAD_ARGS,
			'-c:v',
			encoder,
			'-b:v',
			VIDEO_BITRATE,
			'-profile:v',
			'high',
			'-pix_fmt',
			'yuv420p'
		]
	};
}

async function ffmpeg(args: string[]): Promise<void> {
	await run(FFMPEG_BIN, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args], {
		maxBuffer: 16 * 1024 * 1024
	});
}

async function ffmpegWithHardwareFallback(
	buildArgs: (encoder: string) => string[],
	primaryEncoder = ENCODER
): Promise<void> {
	try {
		await ffmpeg(buildArgs(primaryEncoder));
	} catch (error) {
		if (primaryEncoder !== 'libx264' && isHardwareEncoderFailure(error)) {
			console.warn(
				`[dj-sets-render] hardware encoder ${primaryEncoder} failed; falling back to libx264`
			);
			await ffmpeg(buildArgs('libx264'));
			return;
		}
		throw error;
	}
}

async function probeStreams<T>(path: string, options: string[] = []): Promise<T[]> {
	const { stdout } = await run(FFPROBE_BIN, [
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
	const transitionOut = 'transitionOut' in segment ? segment.transitionOut : undefined;
	const usesVisualXfade = Boolean(
		transitionOut && transitionOut.visualEffect && transitionOut.visualEffect !== 'none'
	);
	const dipColor = transitionOut?.dipColor === 'white' ? 'white' : 'black';
	const edgeEffect = transitionOut?.edgeEffect ?? 'none';
	const holdFrames = usesVisualXfade
		? 0
		: Math.min(pauseFrames, Math.max(0, transitionOut?.holdLastFrameFrames ?? 0));
	const blackPauseFrames = usesVisualXfade ? 0 : Math.max(0, pauseFrames - holdFrames);
	const frames = segment.frameCount + (usesVisualXfade ? 0 : pauseFrames);
	const clipWithHoldFrames = segment.frameCount + holdFrames;
	const seconds = segment.frameCount / fps;
	const inFadeTargetFrames =
		'fadeInFrames' in segment && typeof segment.fadeInFrames === 'number'
			? segment.fadeInFrames
			: fadeFrames;
	const outFadeTargetFrames = usesVisualXfade ? 0 : (transitionOut?.fadeOutFrames ?? fadeFrames);
	const maxHalfFrames = Math.floor((clipWithHoldFrames - 1) / 2);
	const pictureFadeInFrames = Math.max(0, Math.min(inFadeTargetFrames, maxHalfFrames));
	const pictureFadeOutFrames = Math.max(0, Math.min(outFadeTargetFrames, maxHalfFrames));
	const audioFadeInSec = Math.max(0, Math.min(inFadeTargetFrames / fps, seconds / 2));
	const audioFadeOutSec = Math.max(0, Math.min(outFadeTargetFrames / fps, seconds / 2));
	const audioCurve = transitionOut?.audioCurve ?? 'tri';
	const endFade = Math.max(0, seconds - audioFadeOutSec);
	const fxStartSec = Math.max(0, (clipWithHoldFrames - Math.max(pictureFadeOutFrames, Math.round(fps * 0.6))) / fps).toFixed(3);
	const edgeEffectFilter =
		!usesVisualXfade && edgeEffect === 'blur'
			? `gblur=sigma=12:enable='gte(t,${fxStartSec})'`
			: !usesVisualXfade && edgeEffect === 'desaturate'
				? `hue=s=0:enable='gte(t,${fxStartSec})'`
				: !usesVisualXfade && edgeEffect === 'vignette'
					? `vignette=angle=PI/4:enable='gte(t,${fxStartSec})'`
					: null;
	const fadeColorSuffix = dipColor === 'white' ? ':color=white' : '';
	if (!media) throw new Error(`render_source_missing: ${segment.id}`);
	const input = ['-i', media.path];
	const hasAudio = media.hasAudio ??
		(await probeStreams<{ codec_type: string }>(media.path)).some(
			(stream) => stream.codec_type === 'audio'
		);
	if (!hasAudio) input.push('-f', 'lavfi', '-i', `anullsrc=r=${SAMPLE_RATE}:cl=stereo`);
	const video = [
		'setpts=PTS-STARTPTS',
		`fps=${fps}`,
		`scale=${WIDTH}:${HEIGHT}:force_original_aspect_ratio=decrease:force_divisible_by=2:flags=lanczos:out_color_matrix=bt709:out_range=tv`,
		`pad=${WIDTH}:${HEIGHT}:(ow-iw)/2:(oh-ih)/2`,
		'setsar=1',
		'format=yuv420p',
		// Frame-lock base video to segment.frameCount (mirrors audio's apad+atrim symmetry)
		// so AAC container padding or trailing audio fade-outs (up to 60s) hold the final
		// frame cleanly instead of failing render_source_clock_mismatch.
		'tpad=stop_mode=clone:stop_duration=60',
		`trim=end_frame=${segment.frameCount}`,
		'setpts=PTS-STARTPTS',
		...(holdFrames > 0 ? [`tpad=stop_mode=clone:stop=${holdFrames}`] : []),
		...(edgeEffectFilter ? [edgeEffectFilter] : []),
		...(pictureFadeInFrames > 0 ? [`fade=t=in:s=0:n=${pictureFadeInFrames}`] : []),
		...(pictureFadeOutFrames > 0
			? [`fade=t=out:s=${Math.max(0, clipWithHoldFrames - pictureFadeOutFrames)}:n=${pictureFadeOutFrames}${fadeColorSuffix}`]
			: []),
		...(blackPauseFrames > 0 ? [`tpad=stop_mode=add:stop=${blackPauseFrames}:color=${dipColor}`] : []),
		`trim=end_frame=${frames}`,
		'setpts=PTS-STARTPTS'
	].join(',');
	const audio = [
		'asetpts=PTS-STARTPTS',
		`aresample=${SAMPLE_RATE}`,
		...(gainDb ? [`volume=${gainDb}dB`] : []),
		...(audioFadeInSec > 0 ? [`afade=t=in:d=${audioFadeInSec}`] : []),
		...(audioFadeOutSec > 0 ? [`afade=t=out:st=${endFade}:d=${audioFadeOutSec}:curve=${audioCurve}`] : []),
		`atrim=end_sample=${Math.round(seconds * SAMPLE_RATE)}`,
		'apad',
		`atrim=end_sample=${Math.round((frames * SAMPLE_RATE) / fps)}`
	].join(',');
	await ffmpegWithHardwareFallback((activeEncoder) => {
		const enc = buildVideoEncodeOptions(activeEncoder);
		return [
			...enc.preInputArgs,
			...FFMPEG_FILTER_THREAD_ARGS,
			...input,
			'-filter_complex',
			`[0:v]${video}${enc.filterSuffix}[v];[${hasAudio ? 0 : 1}:a]${audio}[a]`,
			'-map',
			'[v]',
			...enc.codecArgs,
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
		];
	});
	const [videoStreams, audioStreams] = await Promise.all([
		probeStreams<{ codec_type: string; nb_frames: string }>(videoPath),
		probeStreams<{ codec_type: string; duration_ts: number; time_base: string }>(audioPath)
	]);
	const videoStream = videoStreams.find((stream) => stream.codec_type === 'video');
	const audioStream = audioStreams.find((stream) => stream.codec_type === 'audio');
	if (Number(videoStream?.nb_frames) !== frames ||
		audioStream?.time_base !== `1/${SAMPLE_RATE}` ||
		audioStream.duration_ts !== Math.round(frames * SAMPLE_RATE / fps)) {
		throw new Error(`render_source_clock_mismatch: ${JSON.stringify({
			id: segment.id, expectedFrames: frames, video: videoStream, audio: audioStream
		})}`);
	}
}

function concatEntry(file: string, seconds: number): string {
	return `file '${file.replace(/'/g, "'\\''")}'\nduration ${seconds.toFixed(9)}`;
}

type AudioMix = { planDigest: string; gainByStartFrame: Record<string, number> };

export async function renderComp(
	comp: Program,
	plan: ProgramPlan,
	byId: Map<string, ProgramMedia>,
	mix?: AudioMix,
	{ review = false, verifyCurrent }: { review?: boolean; verifyCurrent?: () => Promise<unknown> } = {}
): Promise<string> {
	if (mix && mix.planDigest !== plan.digest) throw new Error('render_audio_mix_plan_changed');
	if (plan.segments.some(({ kind }) => kind === 'generated')) {
		throw new Error('review_video_missing: cannot render a programme with a placeholder');
	}
	const usedMedia = new Set(
		plan.segments.filter(({ kind }) => kind === 'clip' || kind === 'bumper').map(({ id }) => id)
	);
	const sourceWitnesses = new Map<string, string>();
	const sourceWitness = async (path: string) => {
		const info = await stat(path);
		if (!info.isFile()) throw new Error('render_source_not_file');
		return [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join(':');
	};
	const assertSource = async (id: string) => {
		const media = byId.get(id);
		if (!media || sourceWitnesses.get(id) !== await sourceWitness(media.path)) {
			throw new Error(`render_source_changed: ${id}`);
		}
	};
	for (const id of usedMedia) {
		const media = byId.get(id);
		if (!media) throw new Error(`render_source_missing: ${id}`);
		sourceWitnesses.set(id, await sourceWitness(media.path));
		if (!media.sha256) {
			continue;
		}
		const hash = createHash('sha256');
		for await (const chunk of createReadStream(media.path)) hash.update(chunk);
		if (hash.digest('hex') !== media.sha256) throw new Error(`render_source_changed: ${id}`);
		await assertSource(id);
	}
	const dir = review ? join(OUT, 'review-renders', comp.id) : join(OUT, comp.id);
	await mkdir(dir, { recursive: true });
	const space = await statfs(dir);
	let keepSegmentCache = !review || space.bavail * space.bsize >= 16 * 1024 ** 3;
	if (!keepSegmentCache) console.log('Low disk space: render will use temporary segments for this review.');
	const scratch = await mkdtemp(join(dir, '.render-'));
	try {
		if (keepSegmentCache) {
			const probe = join(scratch, '.cache-volume-probe');
			await writeFile(probe, '');
			try {
				await link(probe, probe + '.link');
			} catch (error) {
				const { code } = error as NodeJS.ErrnoException;
				if (code !== 'EXDEV' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EPERM') throw error;
				keepSegmentCache = false;
				console.log('The render volume does not support hard links. Using temporary render segments.');
			} finally {
				await Promise.all([probe, probe + '.link'].map((file) => rm(file, { force: true })));
			}
		}
		const videoList: string[] = [];
		const audioList: string[] = [];
		const renderedEntries: Array<{
			videoPath: string;
			audioPath: string;
			frames: number;
			transitionOut?: {
				visualEffect?: string;
				xfadeFrames?: number;
				audioCurve?: string;
			};
		}> = [];
		const cacheRoot = join(dir, '.segment-cache');
		const retained = new Set<string>();
		const renderer = createHash('sha256')
			.update(await readFile(fileURLToPath(import.meta.url)))
			.digest('hex');
		const { stdout: ffmpegBuild } = await run(FFMPEG_BIN, ['-version']);
		let reused = 0;
		let rendered = 0;
		const totalMediaSegments = plan.segments.filter((s) => s.kind !== 'pause').length;
		let completedMediaSegments = 0;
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
			await assertSource(segment.id);
			const segTransitionOut = 'transitionOut' in segment ? segment.transitionOut : undefined;
			const segFadeInFrames =
				'fadeInFrames' in segment && typeof segment.fadeInFrames === 'number'
					? segment.fadeInFrames
					: undefined;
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
						...(segFadeInFrames !== undefined ? { fadeInFrames: segFadeInFrames } : {}),
						...(segTransitionOut
							? {
									fadeOutFrames: segTransitionOut.fadeOutFrames,
									holdLastFrameFrames: segTransitionOut.holdLastFrameFrames,
									audioCurve: segTransitionOut.audioCurve,
									...(segTransitionOut.dipColor && segTransitionOut.dipColor !== 'black'
										? { dipColor: segTransitionOut.dipColor }
										: {}),
									...(segTransitionOut.edgeEffect && segTransitionOut.edgeEffect !== 'none'
										? { edgeEffect: segTransitionOut.edgeEffect }
										: {}),
									...(segTransitionOut.visualEffect && segTransitionOut.visualEffect !== 'none'
										? {
												visualEffect: segTransitionOut.visualEffect,
												effectDurationSeconds: segTransitionOut.effectDurationSeconds
											}
										: {})
								}
							: {}),
						gainDb,
						width: WIDTH,
						height: HEIGHT,
						sampleRate: SAMPLE_RATE,
						encoder: ENCODER,
						bitrate: VIDEO_BITRATE
					})
				: undefined;
			if (key) retained.add(key);
			const segLabel = (media?.title || media?.name || segment.id || '').toString().slice(0, 60);
			if (key && keepSegmentCache && (await reuseSegment(cacheRoot, key, videoPath, audioPath))) {
				reused += 1;
				completedMediaSegments += 1;
				console.log(`segment ${completedMediaSegments}/${totalMediaSegments} cached: ${segLabel}`);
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
				await assertSource(segment.id);
				rendered += 1;
				completedMediaSegments += 1;
				console.log(`segment ${completedMediaSegments}/${totalMediaSegments} rendered: ${segLabel}`);
				if (key && keepSegmentCache) await saveSegment(cacheRoot, key, videoPath, audioPath);
			}
			const usesXfadeOut = Boolean(
				segTransitionOut?.visualEffect && segTransitionOut.visualEffect !== 'none'
			);
			const segTotalFrames = segment.frameCount + (usesXfadeOut ? 0 : pauseFrames);
			const seconds = segTotalFrames / plan.fps;
			videoList.push(concatEntry(videoPath, seconds));
			audioList.push(concatEntry(audioPath, seconds));
			renderedEntries.push({
				videoPath,
				audioPath,
				frames: segTotalFrames,
				transitionOut: segTransitionOut
			});
		}
		const hasVisualXfade =
			renderedEntries.length > 1 &&
			renderedEntries
				.slice(0, -1)
				.some(
					(entry) =>
						entry.transitionOut?.visualEffect &&
						entry.transitionOut.visualEffect !== 'none' &&
						(entry.transitionOut.xfadeFrames ?? 0) > 0
				);
		const pcm = join(scratch, 'programme-audio.wav');
		const draft = join(scratch, 'draft.mp4');
		let expectedVideoFrames = plan.totalFrames;
		if (hasVisualXfade) {
			const inputArgs: string[] = [];
			for (const entry of renderedEntries) {
				inputArgs.push('-i', entry.videoPath, '-i', entry.audioPath);
			}
			const filters: string[] = [];
			for (let i = 0; i < renderedEntries.length; i += 1) {
				filters.push(
					`[${i * 2}:v]fps=${plan.fps},settb=1/${plan.fps},format=yuv420p,setsar=1[vin${i}]`
				);
				filters.push(
					`[${i * 2 + 1}:a]aresample=${SAMPLE_RATE},aformat=sample_fmts=fltp:channel_layouts=stereo[ain${i}]`
				);
			}
			let curV = 'vin0';
			let curA = 'ain0';
			let curFrames = renderedEntries[0].frames;
			for (let i = 1; i < renderedEntries.length; i += 1) {
				const vIn = `vin${i}`;
				const aIn = `ain${i}`;
				const nextV = `vx${i}`;
				const nextA = `ax${i}`;
				const prevTr = renderedEntries[i - 1].transitionOut;
				const fx = prevTr?.visualEffect;
				const rawXfade = prevTr?.xfadeFrames ?? 0;
				if (fx && fx !== 'none' && rawXfade > 0) {
					const overlap = Math.max(
						1,
						Math.min(
							rawXfade,
							Math.floor(curFrames / 2),
							Math.floor(renderedEntries[i].frames / 2)
						)
					);
					const durSec = (overlap / plan.fps).toFixed(4);
					const offsetSec = ((curFrames - overlap) / plan.fps).toFixed(4);
					const curve = prevTr?.audioCurve ?? 'qsin';
					filters.push(
						`[${curV}][${vIn}]xfade=transition=${fx}:duration=${durSec}:offset=${offsetSec},fps=${plan.fps},settb=1/${plan.fps},format=yuv420p,setsar=1[${nextV}]`
					);
					filters.push(
						`[${curA}][${aIn}]acrossfade=d=${durSec}:c1=${curve}:c2=${curve}[${nextA}]`
					);
					curFrames = curFrames + renderedEntries[i].frames - overlap;
				} else {
					filters.push(
						`[${curV}][${curA}][${vIn}][${aIn}]concat=n=2:v=1:a=1[${nextV}_raw][${nextA}]`
					);
					filters.push(
						`[${nextV}_raw]fps=${plan.fps},settb=1/${plan.fps},format=yuv420p,setsar=1[${nextV}]`
					);
					curFrames = curFrames + renderedEntries[i].frames;
				}
				curV = nextV;
				curA = nextA;
			}
			expectedVideoFrames = curFrames;
			const expectedAudioSamples = Math.round((expectedVideoFrames * SAMPLE_RATE) / plan.fps);
			await ffmpegWithHardwareFallback((activeEncoder) => {
				const enc = buildVideoEncodeOptions(activeEncoder);
				const finalFilters = [
					...filters,
					`[${curV}]tpad=stop_mode=clone:stop_duration=1,trim=end_frame=${expectedVideoFrames},setpts=PTS-STARTPTS${enc.filterSuffix}[v_final]`,
					`[${curA}]aresample=${SAMPLE_RATE},apad,atrim=end_sample=${expectedAudioSamples},asetpts=N/SR/TB,asplit=2[a_pcm][a_mp4]`
				];
				return [
					...enc.preInputArgs,
					...FFMPEG_FILTER_THREAD_ARGS,
					...inputArgs,
					'-filter_complex',
					finalFilters.join(';'),
					'-map',
					'[a_pcm]',
					'-c:a',
					'pcm_s24le',
					'-ar',
					String(SAMPLE_RATE),
					'-ac',
					'2',
					pcm,
					'-map',
					'[v_final]',
					'-map',
					'[a_mp4]',
					...enc.codecArgs,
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
				];
			});
		} else {
			const videoConcat = join(scratch, 'video.txt');
			const audioConcat = join(scratch, 'audio.txt');
			await Promise.all([
				writeFile(videoConcat, videoList.join('\n') + '\n'),
				writeFile(audioConcat, audioList.join('\n') + '\n')
			]);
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
		}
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
		const sampleCount = (expectedVideoFrames * SAMPLE_RATE) / plan.fps;
		if (
			!video ||
			video.width !== WIDTH ||
			video.height !== HEIGHT ||
			(!hasVisualXfade &&
				(Number(video.nb_read_packets) !== plan.totalFrames ||
					video.duration_ts !== plan.targetFrames ||
					audio?.duration_ts !== sampleCount)) ||
			(hasVisualXfade && Math.abs(Number(video.nb_read_packets) - expectedVideoFrames) > 4) ||
			video.time_base !== `1/${plan.fps}` ||
			video.start_pts !== 0 ||
			!audio ||
			audio.time_base !== `1/${SAMPLE_RATE}` ||
			audio.start_pts !== 0
		) {
			throw new Error(
				`dj_sets_target_duration_mismatch: ${JSON.stringify({ targetFrames: plan.targetFrames, video, audio })}`
			);
		}
		const { size, mtimeMs } = await stat(draft);
		const pcmInfo = await stat(pcm);
		const pcmStreams = await probeStreams<{ codec_type: string; duration_ts: number }>(pcm);
		const pcmStream = pcmStreams.find((stream) => stream.codec_type === 'audio');
		const effectiveTargetFrames = hasVisualXfade ? expectedVideoFrames : plan.targetFrames;
		const effectivePcmSamples = hasVisualXfade
			? (pcmStream?.duration_ts ?? sampleCount)
			: audio.duration_ts;
		const evidence = {
			schema: 'aimvs-compilation/v1',
			compId: comp.id,
			title: plan.title,
			targetSeconds: effectiveTargetFrames / plan.fps,
			fps: plan.fps,
			totalFrames: Number(video.nb_read_packets),
			targetFrames: effectiveTargetFrames,
			hasVisualXfade,
			generatedSeconds: plan.generatedSeconds,
			planDigest: plan.digest,
			pcm: {
				path: 'programme-audio.wav',
				samples: effectivePcmSamples,
				sampleRate: SAMPLE_RATE,
				format: 'pcm_s24le',
				bytes: pcmInfo.size,
				mtimeMs: pcmInfo.mtimeMs
			},
			audioMix: mix?.gainByStartFrame ?? {},
			segmentCache: { reused, rendered },
			artifact: {
				bytes: size,
				mtimeMs,
				width: WIDTH,
				height: HEIGHT,
				audioSamples: effectivePcmSamples
			}
		};
		const sidecar = join(scratch, 'render-plan.json');
		const readback = join(scratch, 'compilation.json');
		await Promise.all([
			writeFile(sidecar, JSON.stringify(plan, null, 2) + '\n'),
			writeFile(readback, JSON.stringify(evidence, null, 2) + '\n')
		]);
		const finalPath = join(dir, `dj-sets-${comp.id}-v2.mp4`);
		for (const id of usedMedia) await assertSource(id);
		await verifyCurrent?.();
		await rename(draft, finalPath);
		await rename(pcm, join(dir, 'programme-audio.wav'));
		await rename(sidecar, join(dir, 'render-plan.json'));
		await rename(readback, join(dir, 'compilation.json'));
		await pruneSegments(cacheRoot, retained);
		console.log(`segments reused=${reused} rendered=${rendered}`);
		console.log(
			`rendered ${basename(finalPath)} frames=${Number(video.nb_read_packets)} target=${effectiveTargetFrames} exact=${!hasVisualXfade} digest=${plan.digest}`
		);
		return finalPath;
	} finally {
		await rm(scratch, { recursive: true, force: true });
	}
}

async function main(): Promise<void> {
	const compId = arg('--comp') ?? '';
	if (!/^comp-\d{2}$/u.test(compId)) throw new Error('usage: --comp comp-NN');
	const review = process.argv.includes('--review');
	const release = await acquireProductionLock(review ? join(OUT, 'review-renders', compId) : join(OUT, compId));
	try {
		const production = await readSavedProduction(OUT);
		const expectedRevision = arg('--revision');
		const expectedDigest = arg('--plan-digest');
		const { comp, plan } = production.requirePlan(compId, { review, expectedRevision, expectedDigest });
		const { catalog } = production;
		const mixFile = arg('--audio-mix');
		const mix = mixFile ? await readJson<AudioMix>(mixFile) : undefined;
		await renderComp(
			comp,
			plan,
			new Map(catalog.items.map((item) => [item.id, item])),
			mix,
			{ review, verifyCurrent: async () => (await readSavedProduction(OUT)).requirePlan(compId, {
				review, expectedDigest: plan.digest
			}) }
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
