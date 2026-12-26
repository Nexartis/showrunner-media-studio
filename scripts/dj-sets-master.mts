// SPDX-License-Identifier: MIT
/**
 * DJ Sets mastering — two-pass EBU R128 loudness + true-peak safety, with a
 * measured readback. Video is copied by default (no generational loss).
 *
 *   npx tsx scripts/dj-sets-master.mts --all
 *   npx tsx scripts/dj-sets-master.mts --comp comp-01 [--target broadcast] [--video reencode]
 */
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { promisify } from 'node:util';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { dirname, join, basename, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireProductionLock } from './dj-sets-render-cache.mts';
import { readSavedProduction } from './dj-sets-production-gate.mts';
import { BROADCAST_MASTER } from './dj-sets-runtime.mjs';

const run = promisify(execFile);
const REPO = dirname(dirname(fileURLToPath(import.meta.url)));
const OUT = resolve(
	process.env.DJ_SETS_OUT ?? join(REPO, '.media-studio', 'artifacts', 'dj-sets-drafts-v2')
);

const TARGETS = {
	publication: { I: -14, TP: -1, LRA: 11 },
	broadcast: { I: BROADCAST_MASTER.integratedLufs, TP: BROADCAST_MASTER.truePeakDbtp, LRA: BROADCAST_MASTER.rangeLufs }
} as const;

type TargetName = keyof typeof TARGETS;

function arg(name: string): string | undefined {
	const index = process.argv.indexOf(name);
	if (index >= 0) return process.argv[index + 1];
	const inline = process.argv.find((value) => value.startsWith(`${name}=`));
	return inline ? inline.split('=').slice(1).join('=') : undefined;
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
const REENCODE_ENCODER = process.env.DJ_SETS_VIDEO_ENCODER?.trim() || 'libx264';
const HARDWARE_ENCODER_FALLBACK_RE =
	/(h264_vaapi|vaapi|vaInitialize|Failed to initialise VAAPI|h264_nvenc|nvenc|Cannot load libcuda|No NVENC capable devices|OpenEncodeSessionEx failed|h264_videotoolbox|videotoolbox|vtenc|cannot create compression session)/i;

function isHardwareEncoderFailure(error: unknown): boolean {
	const err = error as { stderr?: string; message?: string } | null;
	return HARDWARE_ENCODER_FALLBACK_RE.test(`${err?.stderr ?? ''} ${err?.message ?? ''}`);
}

export function buildMasterVideoArgs(videoMode: 'copy' | 'reencode', encoder: string): {
	preInputArgs: string[];
	videoArgs: string[];
} {
	if (videoMode !== 'reencode') {
		return { preInputArgs: [], videoArgs: ['-c:v', 'copy'] };
	}
	if (encoder === 'h264_vaapi') {
		return {
			preInputArgs: [
				'-vaapi_device',
				process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128'
			],
			videoArgs: [
				...FFMPEG_THREAD_ARGS,
				'-vf',
				'format=nv12,hwupload',
				'-c:v',
				'h264_vaapi',
				'-bf',
				'0',
				'-b:v',
				'18M'
			]
		};
	}
	if (encoder === 'h264_nvenc') {
		return {
			preInputArgs: [],
			videoArgs: [
				...FFMPEG_THREAD_ARGS,
				'-c:v',
				'h264_nvenc',
				'-preset',
				'p4',
				'-b:v',
				'18M',
				'-pix_fmt',
				'yuv420p'
			]
		};
	}
	if (encoder === 'h264_videotoolbox') {
		return {
			preInputArgs: [],
			videoArgs: [...FFMPEG_THREAD_ARGS, '-c:v', 'h264_videotoolbox', '-b:v', '18M', '-pix_fmt', 'yuv420p']
		};
	}
	return {
		preInputArgs: [],
		videoArgs: [...FFMPEG_THREAD_ARGS, '-c:v', 'libx264', '-crf', '18', '-preset', 'slow', '-pix_fmt', 'yuv420p']
	};
}

async function measureLoudness(input: string, target: { I: number; TP: number; LRA: number }) {
	const { stderr } = await run(
		FFMPEG_BIN,
		[
			'-nostdin',
			'-hide_banner',
			'-nostats',
			'-i',
			input,
			'-map',
			'0:a:0',
			'-vn',
			'-sn',
			'-dn',
			...FFMPEG_THREAD_ARGS,
			'-af',
			`loudnorm=I=${target.I}:TP=${target.TP}:LRA=${target.LRA}:print_format=json`,
			'-f',
			'null',
			'-'
		],
		{ maxBuffer: 128 * 1024 * 1024 }
	);
	const start = stderr.lastIndexOf('{');
	const end = stderr.lastIndexOf('}');
	if (start < 0 || end < start) throw new Error(`loudnorm measurement failed for ${input}`);
	return JSON.parse(stderr.slice(start, end + 1)) as {
		input_i: string;
		input_tp: string;
		input_lra: string;
		input_thresh: string;
		target_offset: string;
		output_i?: string;
		output_tp?: string;
	};
}

type RenderEvidence = {
	planDigest: string;
	fps: number;
	targetFrames: number;
	totalFrames?: number;
	hasVisualXfade?: boolean;
	pcm?: { path: string; samples: number; sampleRate: number; bytes?: number; mtimeMs?: number };
	audioMix?: Record<string, number>;
	artifact?: { bytes: number; mtimeMs: number };
};

async function readStreams(path: string) {
	const { stdout } = await run(FFPROBE_BIN, ['-v', 'error', '-show_streams', '-of', 'json', path]);
	return (
		JSON.parse(stdout) as {
			streams: Array<{
				codec_type: string;
				codec_name: string;
				nb_frames: string;
				duration_ts: number;
				start_pts: number;
				time_base: string;
				sample_rate: string;
				channels: number;
				width: number;
				height: number;
			}>;
		}
	).streams;
}

async function masterOne(
	input: string,
	output: string,
	title: string,
	targetName: TargetName,
	videoMode: 'copy' | 'reencode',
	evidence: RenderEvidence,
	verifyCurrent: () => Promise<void>
) {
	const target = TARGETS[targetName];
	const renderInfo = await stat(input);
	if (
		evidence.artifact &&
		(renderInfo.size !== evidence.artifact.bytes ||
			renderInfo.mtimeMs !== evidence.artifact.mtimeMs)
	) {
		throw new Error('master_render_artifact_changed');
	}
	const renderArtifact = {
		bytes: renderInfo.size,
		mtimeMs: renderInfo.mtimeMs,
		planDigest: evidence.planDigest,
		audioMix: evidence.audioMix ?? {}
	};
	const rate = BROADCAST_MASTER.sampleRate;
	const samples = (evidence.targetFrames * rate) / evidence.fps;
	const sound = evidence.pcm ? join(dirname(input), 'programme-audio.wav') : input;
	const soundInfo = await stat(sound);
	if (evidence.pcm) {
		if ((evidence.pcm.bytes !== undefined && soundInfo.size !== evidence.pcm.bytes) ||
			(evidence.pcm.mtimeMs !== undefined && soundInfo.mtimeMs !== evidence.pcm.mtimeMs)) {
			throw new Error('master_pcm_artifact_changed');
		}
		const [pcm] = await readStreams(sound);
		if (
			evidence.pcm.path !== basename(sound) ||
			evidence.pcm.sampleRate !== rate ||
			evidence.pcm.samples !== samples ||
			pcm?.codec_name !== 'pcm_s24le' ||
			pcm.duration_ts !== samples ||
			pcm.sample_rate !== String(rate)
		) {
			throw new Error('master_pcm_clock_mismatch');
		}
	}
	// Keep headroom for peaks reconstructed by the AAC encoder.
	const baseTpHeadroom = targetName === 'publication' ? -3 : target.TP - 0.6;
	const temporary = join(dirname(output), `.${basename(output)}.partial.mp4`);
	const audioFormat = `aresample=${rate},apad,atrim=end_sample=${samples},asetpts=N/SR/TB`;
	const attempts: Array<{ tp: number; useLimiter: boolean }> = [
		{ tp: baseTpHeadroom, useLimiter: false },
		{ tp: Math.min(baseTpHeadroom, target.TP - 1.2), useLimiter: true }
	];
	try {
		let streams: Awaited<ReturnType<typeof readStreams>> = [];
		let verified: Awaited<ReturnType<typeof measureLoudness>> = {} as Awaited<
			ReturnType<typeof measureLoudness>
		>;
		let analysisTarget: { I: number; TP: number; LRA: number } = { ...target, TP: baseTpHeadroom };
		let m: Awaited<ReturnType<typeof measureLoudness>> = {} as Awaited<
			ReturnType<typeof measureLoudness>
		>;
		let integrated = NaN;
		let peak = NaN;
		for (let i = 0; i < attempts.length; i++) {
			const { tp, useLimiter } = attempts[i];
			analysisTarget = { ...target, TP: tp };
			m = await measureLoudness(sound, analysisTarget);
			if (![m.input_i, m.input_tp, m.input_lra, m.input_thresh, m.target_offset]
				.every((value) => Number.isFinite(Number(value)))) {
				throw new Error(
					'master_loudness_unmeasurable: The audio has no finite loudness measurement. Silence cannot meet the selected mastering target.'
				);
			}
			const limiter = useLimiter ? `,alimiter=limit=-1.3dB:level=disabled` : '';
			const af =
				`loudnorm=I=${target.I}:TP=${analysisTarget.TP}:LRA=${target.LRA}` +
				`:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}` +
				`:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true${limiter},${audioFormat}`;
			const buildEncodeCmd = (activeEncoder: string) => {
				const { preInputArgs, videoArgs } = buildMasterVideoArgs(videoMode, activeEncoder);
				return [
					'-nostdin',
					'-y',
					...preInputArgs,
					'-i',
					input,
					...(sound === input ? [] : ['-i', sound]),
					'-map',
					'0:v:0',
					'-map',
					sound === input ? '0:a:0' : '1:a:0',
					...(videoMode === 'copy' ? FFMPEG_THREAD_ARGS : []),
					'-af',
					af,
					...videoArgs,
					'-bsf:v',
					'h264_metadata=video_full_range_flag=0:colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1',
					'-color_range',
					'tv',
					'-colorspace',
					'bt709',
					'-color_primaries',
					'bt709',
					'-color_trc',
					'bt709',
					'-c:a',
					'aac',
					'-b:a',
					`${targetName === 'broadcast' ? BROADCAST_MASTER.audioBitrateKbps : 320}k`,
					'-ar',
					String(rate),
					'-ac',
					'2',
					'-video_track_timescale',
					String(evidence.fps),
					'-movie_timescale',
					String(rate),
					'-movflags',
					'+faststart+write_colr',
					'-metadata',
					`title=${title}`,
					temporary
				];
			};
			try {
				await run(FFMPEG_BIN, buildEncodeCmd(REENCODE_ENCODER), {
					maxBuffer: 128 * 1024 * 1024
				});
			} catch (error) {
				if (
					videoMode === 'reencode' &&
					REENCODE_ENCODER !== 'libx264' &&
					isHardwareEncoderFailure(error)
				) {
					console.warn(
						`[dj-sets-master] hardware encoder ${REENCODE_ENCODER} failed; falling back to libx264`
					);
					await run(FFMPEG_BIN, buildEncodeCmd('libx264'), {
						maxBuffer: 128 * 1024 * 1024
					});
				} else {
					throw error;
				}
			}
			[streams, verified] = await Promise.all([
				readStreams(temporary),
				measureLoudness(temporary, target)
			]);
			integrated = Number(verified.input_i);
			peak = Number(verified.input_tp);
			const peakOnlyOvershoot =
				Number.isFinite(integrated) &&
				Number.isFinite(peak) &&
				Math.abs(integrated - target.I) <= 0.5 &&
				peak > target.TP;
			if (!peakOnlyOvershoot || i === attempts.length - 1) break;
		}
		const picture = streams.find(({ codec_type }) => codec_type === 'video');
		const audio = streams.find(({ codec_type }) => codec_type === 'audio');
		const frameTolerance = evidence.hasVisualXfade ? 4 : 0;
		const expectedFrames =
			evidence.hasVisualXfade && typeof evidence.totalFrames === 'number' && evidence.totalFrames > 0
				? evidence.totalFrames
				: evidence.targetFrames;
		const pictureFramesOk =
			Boolean(picture) &&
			Math.abs(Number(picture!.nb_frames) - expectedFrames) <= frameTolerance &&
			Math.abs(picture!.duration_ts - expectedFrames) <= frameTolerance;
		const audioDurationTolerance = evidence.hasVisualXfade ? Math.ceil((4 * rate) / evidence.fps) : 0;
		if (
			!picture ||
			!pictureFramesOk ||
			picture.time_base !== `1/${evidence.fps}` ||
			picture.start_pts !== 0 ||
			!audio ||
			audio.sample_rate !== String(rate) ||
			audio.channels !== 2 ||
			Math.abs(audio.duration_ts - samples) > audioDurationTolerance ||
			audio.start_pts !== 0 ||
			audio.time_base !== `1/${rate}`
		)
			throw new Error('master_export_clock_mismatch');
		if (
			!Number.isFinite(integrated) ||
			!Number.isFinite(peak) ||
			Math.abs(integrated - target.I) > 0.5 ||
			peak > target.TP
		) {
			throw new Error(`master_loudness_out_of_tolerance: ${integrated} LUFS / ${peak} dBTP`);
		}
		const hash = createHash('sha256');
		for await (const bytes of createReadStream(temporary)) hash.update(bytes);
		const { size, mtimeMs } = await stat(temporary);
		const after = await stat(input);
		if (
			after.size !== renderInfo.size ||
			after.mtimeMs !== renderInfo.mtimeMs ||
			after.ino !== renderInfo.ino ||
			after.ctimeMs !== renderInfo.ctimeMs
		) {
			throw new Error('master_render_artifact_changed');
		}
		const soundAfter = await stat(sound);
		if (soundAfter.dev !== soundInfo.dev || soundAfter.ino !== soundInfo.ino ||
			soundAfter.size !== soundInfo.size || soundAfter.mtimeMs !== soundInfo.mtimeMs ||
			soundAfter.ctimeMs !== soundInfo.ctimeMs) {
			throw new Error('master_pcm_artifact_changed');
		}
		await verifyCurrent();
		await rename(temporary, output);
		return {
			output,
			bytes: size,
			mtimeMs,
			renderArtifact,
			sha256: hash.digest('hex'),
			planDigest: evidence.planDigest,
			pcmSource: sound === input ? 'draft_audio' : 'pcm_s24le',
			frames: evidence.targetFrames,
			fps: evidence.fps,
			samples,
			audioRate: rate,
			width: picture.width,
			height: picture.height,
			measured_in_i: Number(m.input_i),
			measured_in_tp: Number(m.input_tp),
			verified_i: integrated,
			verified_tp: peak,
			encodeCeilingDbtp: analysisTarget.TP
		};
	} finally {
		await rm(temporary, { force: true });
	}
}

async function main() {
	const targetName = (arg('--target') ?? 'broadcast') as TargetName;
	if (!(targetName in TARGETS)) throw new Error(`unknown --target ${targetName}`);
	const videoMode = (arg('--video') ?? 'copy') as 'copy' | 'reencode';
	if (!['copy', 'reencode'].includes(videoMode)) throw new Error(`unknown --video ${videoMode}`);
	const review = process.argv.includes('--review');
	if (review && targetName !== 'broadcast') throw new Error('review_master_profile_invalid');
	const renderRoot = review ? join(OUT, 'review-renders') : OUT;
	const production = await readSavedProduction(OUT);
	const expectedRevision = arg('--revision');
	const expectedDigest = arg('--plan-digest');
	const only = arg('--comp');
	const selections = only ? [only] : production.state.comps.map(({ id }) => id);
	const comps = selections.map((id) => production.requirePlan(id, { review, expectedRevision, expectedDigest }));
	const report: unknown[] = [];
	const writeReport = async (name: string, entries: unknown[]) => {
		const destination = join(renderRoot, name);
		const temporary = `${destination}.${process.pid}.tmp`;
		try {
			await writeFile(temporary, JSON.stringify({
				schema: 'aimvs-mastering-report/v1', target: TARGETS[targetName],
				...(targetName === 'broadcast' ? { profile: BROADCAST_MASTER.id } : {}),
				video: videoMode, comps: entries
			}, null, 2) + '\n');
			await rename(temporary, destination);
		} finally {
			await rm(temporary, { force: true });
		}
	};
	for (const requested of comps) {
		if (!/^comp-\d{2}$/u.test(requested.comp.id)) throw new Error('master_compilation_id_invalid');
		const release = await acquireProductionLock(join(renderRoot, requested.comp.id));
		try {
			const readCurrent = async () => {
				const current = await readSavedProduction(OUT);
				return current.requirePlan(requested.comp.id, { review, expectedDigest: requested.plan.digest });
			};
			const { comp, plan } = await readCurrent();
			const input = join(renderRoot, comp.id, `dj-sets-${comp.id}-v2.mp4`);
			const suffix = targetName === 'publication' ? 'mastered' : `mastered-${targetName}`;
			const output = join(renderRoot, comp.id, `dj-sets-${comp.id}-${suffix}.mp4`);
			const title = comp.title || comp.name || comp.id;
			const started = Date.now();
			const evidence = JSON.parse(
				await readFile(join(renderRoot, comp.id, 'compilation.json'), 'utf8')
			) as RenderEvidence;
			if (!evidence.planDigest || evidence.fps < 1 || evidence.targetFrames < 1)
				throw new Error('master_render_evidence_missing');
			if (plan.digest !== evidence.planDigest)
				throw new Error('master_render_plan_changed');
			const result = await masterOne(input, output, title, targetName, videoMode, evidence, async () => { await readCurrent(); });
			const entry = {
				comp: comp.id, title, ...result,
				seconds: Math.round((Date.now() - started) / 1000)
			};
			await writeReport(`mastering-report-${targetName}-${comp.id}.json`, [entry]);
			report.push(entry);
			console.log(
				`${comp.id}: ${basename(output)} target=${targetName} verified I=${result.verified_i} TP=${result.verified_tp} (${Math.round((Date.now() - started) / 1000)}s)`
			);
		} finally {
			await release();
		}
	}
	await mkdir(OUT, { recursive: true });
	if (!report.length) throw new Error('master_compilation_not_found');
	const reportName = `mastering-report-${targetName}${only ? `-${only}` : ''}.json`;
	if (!only) await writeReport(reportName, report);
	console.log(`report written: ${reportName}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
	main().catch((error) => {
		console.error(error);
		process.exit(1);
	});
}
