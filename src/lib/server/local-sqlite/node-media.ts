// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { writeOmarchyMediaSidecarAtomic } from '../omarchy-media-sidecar.ts';
import { spawn } from 'node:child_process';
import {
	chmodSync,
	closeSync,
	copyFileSync,
	existsSync,
	fstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readdirSync,
	readSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
	writeSync
} from 'node:fs';
import { basename, join } from 'node:path';
import { homedir } from 'node:os';
import { probeLinuxVaapiHevcMain10Async } from '../linux-hw-probe.ts';

import type { SourceCustodyEvidence } from '../../intake/contracts.ts';

import type {
	CustodiedArtifact,
	FinishingManifest,
	MediaProbe,
	QualityFinding,
	QualityReport
} from '../../media/contracts.ts';
import { CHANNEL_BUMPER_PROFILE_V1 } from '../../media/contracts.ts';
import {
	buildDerivativeManifest,
	buildFinishingManifest,
	inspectDeliveryBumper,
	inspectImportedSource,
	inspectRawSeedanceBumper
} from '../../media/qc.ts';
import {
	canonicalFinishingSnapshot,
	compileFinishingRenderPlan,
	createDefaultFinishingProfile,
	normalizeFinishingProfile,
	type FinishingProfile as StudioFinishingProfile
} from '../../finishing/index.ts';
import {
	compileNativeFinishingCommand,
	type LoudnessMeasurement
} from '../quality/native-finishing.ts';
import {
	createFinishingProgressTracker,
	type FinishingProgressSample
} from '../quality/progress.ts';
import {
	buildAssDocument,
	buildCaptionExtractArgs,
	buildCaptionTranscriptionArgs,
	dropEmptySrtCues,
	parseSrt
} from '../quality/captions.ts';

const MAX_PROCESS_OUTPUT_BYTES = 2 * 1024 * 1024;
const libx265Main10SupportCache = new Map<string, boolean>();

async function supportsLibx265Main10(ffmpegPath: string, timeoutMs: number): Promise<boolean> {
	const cached = libx265Main10SupportCache.get(ffmpegPath);
	if (cached !== undefined) return cached;
	try {
		const res = await runProcess(ffmpegPath, ['-hide_banner', '-h', 'encoder=libx265'], Math.min(timeoutMs, 10_000));
		const supported = /\byuv420p10le\b/u.test(res.stdout);
		libx265Main10SupportCache.set(ffmpegPath, supported);
		return supported;
	} catch {
		libx265Main10SupportCache.set(ffmpegPath, false);
		return false;
	}
}

export function resolveVaapiLockPath(
	env: Record<string, string | undefined> = process.env
): string {
	const candidates = [
		env.XDG_RUNTIME_DIR?.trim(),
		env.MEDIA_STUDIO_LOCAL_STATE_ROOT?.trim(),
		join(homedir(), '.local', 'state', 'showrunner-media-studio')
	].filter((dir): dir is string => Boolean(dir));
	let lockDir = candidates[candidates.length - 1]!;
	for (const candidate of candidates) {
		try {
			mkdirSync(candidate, { recursive: true, mode: 0o700 });
			lockDir = candidate;
			break;
		} catch {
			// Fall back to next private user-owned directory.
		}
	}
	return join(lockDir, 'showrunner-media-studio-vaapi-encode.lock');
}

export async function runWithVaapiLock<T>(
	timeoutMs: number,
	fn: () => Promise<T>,
	options?: {
		lockPath?: string;
		staleMs?: number;
		pollMs?: number;
		minWaitMs?: number;
	}
): Promise<T> {
	// Stateful V4L2/VA-API hardware encoders (e.g. Apple Silicon Omarchy AVE) can refuse concurrent
	// sessions with EBUSY across parallel worker processes. Serialize hardware encodes via a private lockfile.
	const lockPath = options?.lockPath ?? resolveVaapiLockPath();
	const staleMs = options?.staleMs ?? 30_000;
	const pollMs = options?.pollMs ?? 60;
	const minWaitMs = options?.minWaitMs ?? 15_000;
	const deadline = Date.now() + Math.max(timeoutMs, minWaitMs);
	let fd: number | null = null;
	while (fd === null) {
		try {
			fd = openSync(lockPath, 'wx', 0o600);
			try {
				writeSync(fd, `${process.pid}\n`);
			} catch {
				// Best-effort holder PID write; lock fd is already held.
			}
		} catch (error) {
			const code = (error as NodeJS.ErrnoException | null)?.code;
			if (code !== 'EEXIST') throw error;
			try {
				const st = statSync(lockPath);
				if (Date.now() - st.mtimeMs > staleMs) {
					let shouldEvict = false;
					try {
						const raw = readFileSync(lockPath, 'utf8').trim();
						const parsedPid = /^\d+$/u.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
						if (!Number.isSafeInteger(parsedPid) || parsedPid <= 0) {
							shouldEvict = true;
						} else {
							try {
								process.kill(parsedPid, 0);
								shouldEvict = false;
							} catch (killErr) {
								shouldEvict = (killErr as NodeJS.ErrnoException | null)?.code === 'ESRCH';
							}
						}
					} catch (readErr) {
						if ((readErr as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
							continue;
						}
						shouldEvict = true;
					}
					if (shouldEvict) {
						try {
							const latestSt = statSync(lockPath);
							if (latestSt.ino === st.ino && latestSt.mtimeMs === st.mtimeMs) {
								rmSync(lockPath, { force: true });
							}
						} catch {
							// Already removed or replaced by a concurrent waiter.
						}
						continue;
					}
				}
			} catch {
				continue;
			}
			if (Date.now() >= deadline) {
				throw new Error('vaapi_encode_lock_timeout', { cause: error });
			}
			await new Promise((resolve) => setTimeout(resolve, pollMs));
		}
	}
	try {
		return await fn();
	} finally {
		let ownsLockPath = false;
		try {
			const ownedStat = fstatSync(fd);
			const pathStat = statSync(lockPath);
			ownsLockPath = ownedStat.ino === pathStat.ino && ownedStat.dev === pathStat.dev;
		} catch {
			// Lockfile disappeared or is unreadable; skip unlink.
		}
		try {
			closeSync(fd);
		} catch {
			// Already closed.
		}
		if (ownsLockPath) {
			rmSync(lockPath, { force: true });
		}
	}
}

export interface FixturePipelineOptions {
	artifactRoot: string;
	jobId: string;
	durationSeconds: number;
	createdAt: string;
	ffmpegPath?: string;
	ffprobePath?: string;
	timeoutMs?: number;
	sourceWidth?: number;
	sourceHeight?: number;
	finishing?: StudioFinishingProfile;
	logoFiles?: Readonly<Record<string, string>>;
	fontFiles?: Readonly<Record<string, string>>;
	hardwareH264Available?: boolean;
	captionsAssFile?: string;
	captionsFontsDirectory?: string;
	whisperPath?: string;
	whisperModelPaths?: Partial<Record<'base' | 'small', string>>;
	/** Legacy base-model path retained for existing local configurations. */
	whisperModelPath?: string;
	captionsFontFile?: string;
	captionsFontFamily?: string;
	onProgress?: (sample: FinishingProgressSample) => void;
	sourceArtifact?: PipelineArtifact;
	sourceEvidence?: SourceCustodyEvidence;
}

export interface PipelineArtifact {
	role: 'raw' | 'delivery';
	privateLocator: string;
	sha256: string;
	byteLength: number;
	mediaType: SourceCustodyEvidence['sourceMediaType'];
	probe: MediaProbe;
}

export interface FixturePipelineResult {
	raw: PipelineArtifact;
	delivery?: PipelineArtifact;
	qualityReport: QualityReport;
	finishingManifest?: FinishingManifest;
	provenance: Record<string, unknown>;
	findings: readonly QualityFinding[];
	passed: boolean;
}

export function resolveCaptionModelPath(
	options: Pick<FixturePipelineOptions, 'whisperModelPath' | 'whisperModelPaths'>,
	model: 'base' | 'small'
): string | undefined {
	return (
		options.whisperModelPaths?.[model] ?? (model === 'base' ? options.whisperModelPath : undefined)
	);
}

export class FixturePipelineError extends Error {
	constructor(
		message: string,
		readonly result?: FixturePipelineResult
	) {
		super(message);
		this.name = 'FixturePipelineError';
	}
}

export function canonicalJson(value: unknown): string {
	if (value === null || typeof value === 'string' || typeof value === 'boolean') {
		return JSON.stringify(value);
	}
	if (typeof value === 'number') {
		if (!Number.isFinite(value)) throw new TypeError('non_finite_json_number');
		return JSON.stringify(value);
	}
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	if (typeof value !== 'object') throw new TypeError('unsupported_json_value');
	return `{${Object.entries(value)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`)
		.join(',')}}`;
}

export function sha256Text(value: string): string {
	return createHash('sha256').update(value).digest('hex');
}

export function sha256File(path: string): string {
	const hash = createHash('sha256');
	const descriptor = openSync(path, 'r');
	const buffer = Buffer.allocUnsafe(1024 * 1024);
	try {
		let bytesRead = 0;
		do {
			bytesRead = readSync(descriptor, buffer, 0, buffer.byteLength, null);
			if (bytesRead > 0) hash.update(buffer.subarray(0, bytesRead));
		} while (bytesRead > 0);
	} finally {
		closeSync(descriptor);
	}
	return hash.digest('hex');
}

async function runProcess(
	command: string,
	args: readonly string[],
	timeoutMs: number,
	onStdoutLine?: (line: string) => void
): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, [...args], { stdio: ['ignore', 'pipe', 'pipe'] });
		let stdout = '';
		let stderr = '';
		let stdoutLineBuffer = '';
		let exceeded = false;
		const append = (current: string, chunk: Buffer): string => {
			const next = current + chunk.toString('utf8');
			if (Buffer.byteLength(next) > MAX_PROCESS_OUTPUT_BYTES) {
				exceeded = true;
				child.kill('SIGKILL');
				return next.slice(0, MAX_PROCESS_OUTPUT_BYTES);
			}
			return next;
		};
		child.stdout.on('data', (chunk: Buffer) => {
			stdout = append(stdout, chunk);
			if (onStdoutLine) {
				stdoutLineBuffer += chunk.toString('utf8');
				const lines = stdoutLineBuffer.split('\n');
				stdoutLineBuffer = lines.pop() ?? '';
				for (const line of lines) onStdoutLine(line);
			}
		});
		child.stderr.on('data', (chunk: Buffer) => {
			stderr = append(stderr, chunk);
		});
		const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
		child.once('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once('close', (code, signal) => {
			clearTimeout(timer);
			if (onStdoutLine && stdoutLineBuffer) onStdoutLine(stdoutLineBuffer);
			if (code === 0 && !exceeded) return resolve({ stdout, stderr });
			const detail = exceeded
				? 'process output exceeded limit'
				: signal
					? `terminated by ${signal}`
					: `exited ${code}`;
			reject(new Error(`${command} ${detail}: ${stderr.slice(-2_000)}`));
		});
	});
}

async function prepareGeneratedCaptions(input: {
	ffmpegPath: string;
	whisperPath: string;
	modelPath: string | undefined;
	fontFile: string | undefined;
	fontFamily: string;
	rawPath: string;
	directory: string;
	width: number;
	height: number;
	timeoutMs: number;
}): Promise<{
	assFile: string;
	fontsDirectory: string;
	evidence: Record<string, unknown>;
}> {
	if (!input.modelPath) throw new Error('finishing_captions_model_required');
	if (!existsSync(input.modelPath)) throw new Error('finishing_captions_model_missing');
	if (!input.fontFile) throw new Error('finishing_captions_font_required');
	if (!existsSync(input.fontFile)) throw new Error('finishing_captions_font_missing');

	let filters: { stdout: string; stderr: string };
	try {
		filters = await runProcess(input.ffmpegPath, ['-hide_banner', '-filters'], input.timeoutMs);
	} catch {
		throw new Error('finishing_captions_filter_probe_failed');
	}
	if (!/\bass\s+V->V\b/u.test(`${filters.stdout}\n${filters.stderr}`))
		throw new Error('finishing_captions_ass_filter_unavailable');
	try {
		await runProcess(input.whisperPath, ['-h'], input.timeoutMs);
	} catch {
		throw new Error('finishing_captions_whisper_unavailable');
	}

	const wavFile = join(input.directory, '.captions.wav');
	const outputPrefix = join(input.directory, 'captions');
	const srtFile = `${outputPrefix}.srt`;
	const assFile = join(input.directory, 'captions.ass');
	const fontsDirectory = join(input.directory, 'caption-fonts');
	try {
		await runProcess(
			input.ffmpegPath,
			buildCaptionExtractArgs(input.rawPath, wavFile),
			input.timeoutMs
		);
	} catch {
		throw new Error('finishing_captions_audio_extract_failed');
	}
	try {
		await runProcess(
			input.whisperPath,
			buildCaptionTranscriptionArgs({
				modelFile: input.modelPath,
				wavFile,
				outputPrefix
			}),
			input.timeoutMs
		);
	} catch {
		throw new Error('finishing_captions_transcription_failed');
	} finally {
		rmSync(wavFile, { force: true });
	}
	if (!existsSync(srtFile)) throw new Error('finishing_captions_srt_missing');
	const normalized = dropEmptySrtCues(readFileSync(srtFile, 'utf8'));
	const cues = parseSrt(normalized.srt);
	const srtTemp = `${srtFile}.${process.pid}.tmp`;
	writeFileSync(srtTemp, `${normalized.srt.trim()}\n`, { mode: 0o400 });
	renameSync(srtTemp, srtFile);
	chmodSync(srtFile, 0o400);
	const assTemp = `${assFile}.${process.pid}.tmp`;
	writeFileSync(
		assTemp,
		buildAssDocument({
			cues,
			width: input.width,
			height: input.height,
			fontFamily: input.fontFamily
		}),
		{ mode: 0o400 }
	);
	renameSync(assTemp, assFile);
	chmodSync(assFile, 0o400);
	mkdirSync(fontsDirectory, { recursive: true, mode: 0o700 });
	const stagedFont = join(fontsDirectory, basename(input.fontFile));
	copyFileSync(input.fontFile, stagedFont);
	chmodSync(stagedFont, 0o400);
	return {
		assFile,
		fontsDirectory,
		evidence: {
			schema: 'aimvs-media-captions/v1',
			engine: 'whisper.cpp',
			cueCount: cues.length,
			emptyCuesDropped: normalized.dropped,
			modelSha256: sha256File(input.modelPath),
			fontSha256: sha256File(stagedFont),
			srtSha256: sha256File(srtFile),
			assSha256: sha256File(assFile)
		}
	};
}

function rational(value: unknown): number {
	if (typeof value !== 'string') return 0;
	const [numerator, denominator = '1'] = value.split('/');
	const result = Number(numerator) / Number(denominator);
	return Number.isFinite(result) ? result : 0;
}

function bitDepth(pixelFormat: string, raw: unknown): number {
	const explicit = Number(raw);
	if (Number.isInteger(explicit) && explicit > 0) return explicit;
	if (/10(?:le|be)?$/u.test(pixelFormat) || pixelFormat.includes('p10')) return 10;
	if (/12(?:le|be)?$/u.test(pixelFormat) || pixelFormat.includes('p12')) return 12;
	return 8;
}

function atomOffset(path: string, atom: string): number {
	const descriptor = openSync(path, 'r');
	const needle = Buffer.from(atom);
	const chunk = Buffer.allocUnsafe(64 * 1024);
	let carry = Buffer.alloc(0);
	let offset = 0;
	try {
		for (;;) {
			const bytesRead = readSync(descriptor, chunk, 0, chunk.byteLength, null);
			if (bytesRead === 0) return -1;
			const bytes = Buffer.concat([carry, chunk.subarray(0, bytesRead)]);
			const found = bytes.indexOf(needle);
			if (found >= 0) return offset - carry.byteLength + found;
			carry = Buffer.from(bytes.subarray(Math.max(0, bytes.byteLength - (needle.byteLength - 1))));
			offset += bytesRead;
		}
	} finally {
		closeSync(descriptor);
	}
}

function hasFastStart(path: string): boolean {
	const moov = atomOffset(path, 'moov');
	const mdat = atomOffset(path, 'mdat');
	return moov >= 0 && mdat >= 0 && moov < mdat;
}

async function measureLoudness(ffmpegPath: string, path: string, timeoutMs: number) {
	const { stderr } = await runProcess(
		ffmpegPath,
		[
			'-nostdin',
			'-hide_banner',
			'-i',
			path,
			'-vn',
			'-af',
			'loudnorm=I=-24:TP=-2:LRA=7:print_format=json',
			'-f',
			'null',
			'-'
		],
		timeoutMs
	);
	const start = stderr.lastIndexOf('{');
	const end = stderr.lastIndexOf('}');
	if (start < 0 || end <= start) throw new Error('ffmpeg_loudness_evidence_missing');
	const report = JSON.parse(stderr.slice(start, end + 1)) as {
		input_i?: string;
		input_tp?: string;
		input_lra?: string;
		input_thresh?: string;
		target_offset?: string;
	};
	const loudnessLufs = Number(report.input_i);
	const truePeakDbtp = Number(report.input_tp);
	const loudness: LoudnessMeasurement = {
		input_i: loudnessLufs,
		input_tp: truePeakDbtp,
		input_lra: Number(report.input_lra),
		input_thresh: Number(report.input_thresh),
		target_offset: Number(report.target_offset)
	};
	if (Object.values(loudness).some((value) => !Number.isFinite(value))) {
		throw new Error('ffmpeg_loudness_evidence_invalid');
	}
	return { loudnessLufs, truePeakDbtp, loudness };
}

export async function probeMedia(
	ffprobePath: string,
	ffmpegPath: string,
	path: string,
	timeoutMs: number,
	includeLoudness: boolean
): Promise<MediaProbe> {
	const { stdout } = await runProcess(
		ffprobePath,
		['-v', 'error', '-print_format', 'json', '-show_streams', '-show_format', path],
		timeoutMs
	);
	const parsed = JSON.parse(stdout) as {
		streams?: Array<Record<string, unknown>>;
		format?: Record<string, unknown>;
	};
	const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
	const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio');
	if (!video || !audio) throw new Error('fixture_media_streams_missing');
	const codec = String(video.codec_name ?? '');
	if (codec !== 'hevc' && codec !== 'h264') throw new Error('fixture_video_codec_unsupported');
	const audioCodec = String(audio.codec_name ?? '');
	if (audioCodec !== 'aac' && audioCodec !== 'pcm_s16le') {
		throw new Error('fixture_audio_codec_unsupported');
	}
	const formatName = String(parsed.format?.format_name ?? '');
	if (!formatName.split(',').some((name) => name === 'mov' || name === 'mp4')) {
		throw new Error('fixture_media_container_unsupported');
	}
	const pixelFormat = String(video.pix_fmt ?? '');
	const durationSeconds = Number(parsed.format?.duration ?? video.duration);
	const measured = includeLoudness ? await measureLoudness(ffmpegPath, path, timeoutMs) : undefined;
	return {
		container: 'mp4',
		videoCodec: codec,
		pixelFormat,
		bitDepth: bitDepth(pixelFormat, video.bits_per_raw_sample),
		width: Number(video.width),
		height: Number(video.height),
		framesPerSecond: rational(video.avg_frame_rate ?? video.r_frame_rate),
		durationSeconds,
		audioCodec: audioCodec === 'aac' ? 'aac' : 'pcm',
		...(measured
			? { loudnessLufs: measured.loudnessLufs, truePeakDbtp: measured.truePeakDbtp }
			: {}),
		fastStart: hasFastStart(path)
	};
}

function artifact(
	path: string,
	role: PipelineArtifact['role'],
	probe: MediaProbe
): PipelineArtifact {
	return {
		role,
		privateLocator: path,
		sha256: sha256File(path),
		byteLength: statSync(path).size,
		mediaType: 'video/mp4',
		probe
	};
}

function qualityReport(artifactSha256: string, findings: readonly QualityFinding[]): QualityReport {
	return {
		schema: 'media-studio-quality-report/v1',
		profileId: 'ai-music-video-channel-bumper',
		profileRevision: '1',
		artifactSha256,
		passed: findings.every((finding) => finding.severity !== 'blocker'),
		findings
	};
}

export async function runFixtureMediaPipeline(
	options: FixturePipelineOptions
): Promise<FixturePipelineResult> {
	if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.test(options.jobId)) {
		throw new Error('fixture_job_id_invalid');
	}
	const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
	const ffprobePath = options.ffprobePath ?? 'ffprobe';
	const timeoutMs = options.timeoutMs ?? 120_000;
	const width = options.sourceWidth ?? 1920;
	const height = options.sourceHeight ?? 1080;
	const directory = join(options.artifactRoot, options.jobId);
	const rawPath = join(directory, 'raw.mp4');
	const deliveryPath = join(directory, 'delivery.mp4');
	// Unique per attempt: two callers must never write the same temp file.
	const rawTemp = join(directory, `.raw.${randomUUID()}.tmp.mp4`);
	const deliveryTemp = join(directory, `.delivery.${randomUUID()}.tmp.mp4`);
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	// A crashed attempt can leave temp bytes behind; a fresh attempt owns the
	// job (the queued->running claim is exclusive) and clears them.
	for (const name of readdirSync(directory)) {
		if (
			(name.startsWith('.raw.') || name.startsWith('.delivery.')) &&
			name.endsWith('.tmp.mp4')
		) {
			rmSync(join(directory, name), { force: true });
		}
	}
	if ((!options.sourceArtifact && existsSync(rawPath)) || existsSync(deliveryPath)) {
		throw new Error('fixture_artifact_already_exists');
	}
	if (options.sourceArtifact && !options.sourceEvidence) {
		throw new Error('fixture_source_evidence_required');
	}
	try {
		const [ffmpegVersion, ffprobeVersion] = await Promise.all([
			runProcess(ffmpegPath, ['-version'], timeoutMs),
			runProcess(ffprobePath, ['-version'], timeoutMs)
		]);
		const tools = {
			ffmpeg: ffmpegVersion.stdout.split('\n')[0]?.trim(),
			ffprobe: ffprobeVersion.stdout.split('\n')[0]?.trim()
		};
		let fixtureRecipeSha256: string | undefined;
		let raw: PipelineArtifact;
		let rawFindings: readonly QualityFinding[];
		if (options.sourceArtifact) {
			const currentSize = statSync(options.sourceArtifact.privateLocator).size;
			const currentSha256 = sha256File(options.sourceArtifact.privateLocator);
			if (
				currentSize !== options.sourceArtifact.byteLength ||
				currentSha256 !== options.sourceArtifact.sha256
			) {
				throw new Error('fixture_source_custody_mismatch');
			}
			const rawProbe = await probeMedia(
				ffprobePath,
				ffmpegPath,
				options.sourceArtifact.privateLocator,
				timeoutMs,
				false
			);
			raw = { ...options.sourceArtifact, probe: rawProbe };
			rawFindings = inspectImportedSource(rawProbe);
		} else {
			const hasX265Main10 = await supportsLibx265Main10(ffmpegPath, timeoutMs);
			const vaapiDevice = process.env.MEDIA_STUDIO_VAAPI_DEVICE?.trim() || '/dev/dri/renderD128';
			const useVaapiMain10 =
				!hasX265Main10 &&
				process.platform === 'linux' &&
				(await runWithVaapiLock(timeoutMs, () =>
					probeLinuxVaapiHevcMain10Async({ ffmpegPath, vaapiDevice })
				));
			const vaapiEncodeArgs = [
				'-nostdin',
				'-hide_banner',
				'-loglevel',
				'error',
				'-vaapi_device',
				vaapiDevice,
				'-f',
				'lavfi',
				'-i',
				`testsrc2=size=${width}x${height}:rate=24:duration=${options.durationSeconds}`,
				'-f',
				'lavfi',
				'-i',
				`sine=frequency=440:sample_rate=48000:duration=${options.durationSeconds}`,
				'-map_metadata',
				'-1',
				'-vf',
				'format=p010,hwupload',
				'-c:v',
				'hevc_vaapi',
				'-profile:v',
				'main10',
				'-tag:v',
				'hvc1',
				'-c:a',
				'aac',
				'-b:a',
				'192k',
				'-shortest',
				'-movflags',
				'+faststart',
				'-y',
				rawTemp
			];
			const softwareEncodeArgs = [
				'-nostdin',
				'-hide_banner',
				'-loglevel',
				'error',
				'-f',
				'lavfi',
				'-i',
				`testsrc2=size=${width}x${height}:rate=24:duration=${options.durationSeconds}`,
				'-f',
				'lavfi',
				'-i',
				`sine=frequency=440:sample_rate=48000:duration=${options.durationSeconds}`,
				'-map_metadata',
				'-1',
				'-c:v',
				'libx265',
				'-preset',
				'ultrafast',
				'-pix_fmt',
				'yuv420p10le',
				'-x265-params',
				'log-level=error:repeat-headers=1',
				'-tag:v',
				'hvc1',
				'-c:a',
				'aac',
				'-b:a',
				'192k',
				'-shortest',
				'-movflags',
				'+faststart',
				'-y',
				rawTemp
			];
			let rawVideoEncodingLabel = 'libx265-main10-ultrafast';
			if (useVaapiMain10) {
				try {
					await runWithVaapiLock(timeoutMs, () => runProcess(ffmpegPath, vaapiEncodeArgs, timeoutMs));
					rawVideoEncodingLabel = 'hevc_vaapi-main10';
				} catch {
					rmSync(rawTemp, { force: true });
					await runProcess(ffmpegPath, softwareEncodeArgs, timeoutMs);
					rawVideoEncodingLabel = 'libx265-main10-ultrafast';
				}
			} else {
				await runProcess(ffmpegPath, softwareEncodeArgs, timeoutMs);
			}
			fixtureRecipeSha256 = sha256Text(
				canonicalJson({
					schema: 'media-studio-local-fixture-recipe/v1',
					video: { source: 'testsrc2', width, height, framesPerSecond: 24 },
					audio: { source: 'sine', frequencyHz: 440, sampleRateHz: 48_000 },
					durationSeconds: options.durationSeconds,
					encoding: { video: rawVideoEncodingLabel, audio: 'aac-192k', fastStart: true }
				})
			);
			renameSync(rawTemp, rawPath);
			chmodSync(rawPath, 0o400);
			const rawProbe = await probeMedia(ffprobePath, ffmpegPath, rawPath, timeoutMs, false);
			raw = artifact(rawPath, 'raw', rawProbe);
			rawFindings = inspectRawSeedanceBumper(rawProbe);
		}
		const rawProbe = raw.probe;
		const inputPath = raw.privateLocator;
		const sourceProvenance = options.sourceArtifact
			? { source: 'custodied-source', sourceEvidence: options.sourceEvidence }
			: { source: 'deterministic-local-fixture', fixtureRecipeSha256 };
		if (rawFindings.some((finding) => finding.severity === 'blocker')) {
			const report = qualityReport(raw.sha256, rawFindings);
			const provenance = {
				schema: 'media-studio-provenance/v1',
				jobId: options.jobId,
				...sourceProvenance,
				rawSha256: raw.sha256,
				qualityReportSha256: sha256Text(canonicalJson(report)),
				tools,
				createdAt: options.createdAt
			};
			throw new FixturePipelineError('fixture_raw_qc_failed', {
				raw,
				qualityReport: report,
				provenance,
				findings: rawFindings,
				passed: false
			});
		}

		const source: CustodiedArtifact = {
			custodyId: `${options.jobId}:raw`,
			sha256: raw.sha256,
			byteLength: raw.byteLength,
			privateLocator: raw.privateLocator,
			probe: raw.probe
		};
		const finishingProfile = normalizeFinishingProfile(
			options.finishing ?? createDefaultFinishingProfile()
		);
		const renderPlan = compileFinishingRenderPlan({
			profile: finishingProfile,
			durationSeconds: options.durationSeconds,
			engine: 'native-ffmpeg'
		});
		const renderPlanSha256 = sha256Text(canonicalJson(renderPlan));
		let captionsAssFile = options.captionsAssFile;
		let captionsFontsDirectory = options.captionsFontsDirectory;
		let captionsEvidence: Record<string, unknown> | undefined;
		if (renderPlan.captions.enabled && !captionsAssFile) {
			const prepared = await prepareGeneratedCaptions({
				ffmpegPath,
				whisperPath: options.whisperPath ?? 'whisper-cli',
				modelPath: resolveCaptionModelPath(options, renderPlan.captions.model),
				fontFile: options.captionsFontFile,
				fontFamily: options.captionsFontFamily ?? 'Inter',
				rawPath: inputPath,
				directory,
				width: renderPlan.frame.width ?? rawProbe.width,
				height: renderPlan.frame.height ?? rawProbe.height,
				timeoutMs
			});
			captionsAssFile = prepared.assFile;
			captionsFontsDirectory = prepared.fontsDirectory;
			captionsEvidence = prepared.evidence;
		}
		const progress = createFinishingProgressTracker({
			durationUs: options.durationSeconds * 1_000_000
		});
		const observeProgress = (line: string) => {
			const sample = progress.ingest(line);
			if (sample) options.onProgress?.(sample);
		};
		const baseFinishingManifest = buildFinishingManifest({
			source,
			createdAt: options.createdAt
		});
		let finishingManifest: FinishingManifest;
		if (
			canonicalFinishingSnapshot(finishingProfile) ===
			canonicalFinishingSnapshot(createDefaultFinishingProfile())
		) {
			const finishingCommand = [...baseFinishingManifest.command];
			finishingCommand.splice(3, 0, '-loglevel', 'error');
			finishingCommand.splice(5, 0, '-progress', 'pipe:1', '-nostats');
			const preset = finishingCommand.indexOf('slow');
			if (preset >= 0) finishingCommand[preset] = 'veryfast';
			const output = finishingCommand.indexOf('OUTPUT');
			if (output < 0) throw new Error('fixture_finishing_output_missing');
			finishingCommand.splice(output, 0, '-threads', '1', '-y');
			finishingManifest = { ...baseFinishingManifest, command: finishingCommand };
			await runProcess(
				ffmpegPath,
				finishingCommand
					.slice(1)
					.map((value) =>
						value === 'INPUT' ? inputPath : value === 'OUTPUT' ? deliveryTemp : value
					),
				timeoutMs,
				observeProgress
			);
		} else {
			const loudness = renderPlan.audio.normalize
				? (await measureLoudness(ffmpegPath, inputPath, timeoutMs)).loudness
				: undefined;
			const command = compileNativeFinishingCommand(renderPlan, {
				inputFile: inputPath,
				outputFile: deliveryTemp,
				mainDimensions: { width: rawProbe.width, height: rawProbe.height },
				logoFiles: options.logoFiles,
				fontFiles: options.fontFiles,
				hardwareH264Available: options.hardwareH264Available,
				...(loudness ? { loudness } : {}),
				...(captionsAssFile ? { captionsAssFile } : {}),
				...(captionsFontsDirectory ? { captionsFontsDirectory } : {})
			});
			const manifestCommand = compileNativeFinishingCommand(renderPlan, {
				inputFile: 'INPUT',
				outputFile: 'OUTPUT',
				mainDimensions: { width: rawProbe.width, height: rawProbe.height },
				logoFiles: Object.fromEntries(
					renderPlan.overlays
						.filter((overlay) => overlay.kind === 'logo')
						.map((overlay, index) => [overlay.assetId, `LOGO_${index}`])
				),
				fontFiles: Object.fromEntries(
					Object.keys(options.fontFiles ?? {})
						.sort()
						.map((key, index) => [key, `FONT_${index}.ttf`])
				),
				hardwareH264Available: options.hardwareH264Available,
				...(loudness ? { loudness } : {}),
				...(captionsAssFile ? { captionsAssFile: 'CAPTIONS.ass' } : {}),
				...(captionsFontsDirectory ? { captionsFontsDirectory: 'CAPTION_FONTS' } : {})
			});
			finishingManifest = {
				...baseFinishingManifest,
				profileId: finishingProfile.id,
				command: ['ffmpeg', ...manifestCommand.args]
			};
			await runProcess(ffmpegPath, command.args, timeoutMs, observeProgress);
		}
		renameSync(deliveryTemp, deliveryPath);
		chmodSync(deliveryPath, 0o400);
		const deliveryProbe = await probeMedia(ffprobePath, ffmpegPath, deliveryPath, timeoutMs, true);
		const delivery = artifact(deliveryPath, 'delivery', deliveryProbe);
		try {
			await writeOmarchyMediaSidecarAtomic(deliveryPath, {
				sha256: delivery.sha256,
				durationSeconds: deliveryProbe.durationSeconds,
				mimeType: 'video/mp4',
				title: `${options.jobId} (${finishingProfile.id})`,
				createdAt: options.createdAt,
				projectSlug: options.jobId,
				takeGroupId: `tg_${options.jobId}`,
				takeNumber: 1,
				width: deliveryProbe.width,
				height: deliveryProbe.height,
				fpsNum: Math.round(deliveryProbe.framesPerSecond) || 24,
				fpsDen: 1,
				videoCodec: deliveryProbe.videoCodec,
				audioCodec: deliveryProbe.audioCodec === 'none' ? null : deliveryProbe.audioCodec,
				integratedLufs: deliveryProbe.loudnessLufs ?? null,
				truePeakDbtp: deliveryProbe.truePeakDbtp ?? null,
				triageState: 'needs_review',
				tags: [finishingProfile.id, 'showrunner-delivery'],
				crateHints: ['showrunner-media-studio']
			});
		} catch (err) {
			console.warn('[omarchy-media-sidecar] showrunner delivery sidecar warning:', err);
		}
		const deliveryReport = inspectDeliveryBumper({
			artifact: {
				custodyId: `${options.jobId}:delivery`,
				sha256: delivery.sha256,
				byteLength: delivery.byteLength,
				privateLocator: delivery.privateLocator,
				probe: delivery.probe
			},
			profile: {
				...CHANNEL_BUMPER_PROFILE_V1,
				width: renderPlan.frame.width ?? CHANNEL_BUMPER_PROFILE_V1.width,
				height: renderPlan.frame.height ?? CHANNEL_BUMPER_PROFILE_V1.height
			}
		});
		const findings = [...rawFindings, ...deliveryReport.findings];
		const report = qualityReport(delivery.sha256, findings);
		const finishingManifestSha256 = sha256Text(canonicalJson(finishingManifest));
		const derivativeManifest = buildDerivativeManifest({
			ingredient: source,
			successor: {
				custodyId: `${options.jobId}:delivery`,
				sha256: delivery.sha256,
				byteLength: delivery.byteLength,
				privateLocator: delivery.privateLocator,
				probe: delivery.probe
			},
			finishingManifestSha256,
			createdAt: options.createdAt
		});
		const derivativeManifestSha256 = sha256Text(canonicalJson(derivativeManifest));
		const qualityReportSha256 = sha256Text(canonicalJson(report));
		const provenance = {
			schema: 'media-studio-provenance/v1',
			jobId: options.jobId,
			...sourceProvenance,
			rawSha256: raw.sha256,
			deliverySha256: delivery.sha256,
			finishingManifestSha256,
			renderPlan,
			renderPlanSha256,
			derivativeManifest,
			derivativeManifestSha256,
			qualityReportSha256,
			tools,
			...(captionsEvidence ? { captions: captionsEvidence } : {}),
			createdAt: options.createdAt
		};
		return {
			raw,
			delivery,
			qualityReport: report,
			finishingManifest,
			provenance,
			findings,
			passed: report.passed
		};
	} finally {
		rmSync(rawTemp, { force: true });
		rmSync(deliveryTemp, { force: true });
	}
}
