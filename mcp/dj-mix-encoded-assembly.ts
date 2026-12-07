// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { EncodedAssembly } from '../src/lib/dj-mix/encoded-assembly.ts';
import type { DjMixRenderPlan } from '../src/lib/dj-mix/render-plan.ts';
import type { DjMixRenderArtifact, NativeDjMixRenderOptions } from './native-dj-mix-render.ts';
import {
	canonicalJson,
	runFfmpeg,
	safeInputPath,
	sha256File,
	verifyPersistedArtifact,
	writeArtifactEvidence,
	type MakeError
} from './render-core.ts';

const exec = promisify(execFile);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

interface ProbedStream {
	codec_type?: string;
	codec_name?: string;
	width?: number;
	height?: number;
	time_base?: string;
	r_frame_rate?: string;
	nb_frames?: string;
	sample_rate?: string;
}

interface Chapter {
	start: number;
	end: number;
	time_base: string;
	tags?: Record<string, string>;
}

interface MediaProbe {
	streams: ProbedStream[];
	chapters?: Chapter[];
}

function chaptersMatch(left: Chapter[], right: Chapter[]): boolean {
	return (
		left.length === right.length &&
		left.every((chapter, index) => {
			const other = right[index];
			const a = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(chapter.time_base);
			const b = /^([1-9]\d*)\/([1-9]\d*)$/u.exec(other.time_base);
			if (
				!a ||
				!b ||
				![chapter.start, chapter.end, other.start, other.end].every(Number.isSafeInteger)
			)
				return false;
			const leftScale = BigInt(a[1]) * BigInt(b[2]);
			const rightScale = BigInt(b[1]) * BigInt(a[2]);
			return (
				BigInt(chapter.start) * leftScale === BigInt(other.start) * rightScale &&
				BigInt(chapter.end) * leftScale === BigInt(other.end) * rightScale &&
				canonicalJson(chapter.tags ?? {}) === canonicalJson(other.tags ?? {})
			);
		})
	);
}

export async function renderDjMixEncodedAssembly(
	plan: DjMixRenderPlan,
	assembly: EncodedAssembly,
	options: NativeDjMixRenderOptions,
	makeError: MakeError
): Promise<DjMixRenderArtifact> {
	const fail = (code: string, message: string) => makeError('dj_mix_assembly_' + code, message);
	const durationSeconds = assembly.frameCount / assembly.fps;
	const audio = plan.audio.sources[0];
	if (!plan.sourceRevision || options.durationLimitSeconds !== undefined)
		throw fail(
			'full_revision_required',
			'Render the complete encoded assembly from its exact saved draft revision.'
		);
	if (
		plan.audio.sources.length !== 1 ||
		audio.sha256 !== assembly.programAudioSha256 ||
		audio.startOffsetSeconds !== 0 ||
		plan.audio.normalize ||
		plan.audio.joinMode !== 'concat' ||
		plan.video.fps !== assembly.fps ||
		Math.abs(plan.durationSeconds - durationSeconds) > 1 / assembly.fps
	)
		throw fail(
			'clock_mismatch',
			'Encoded assembly does not match the saved program clock or audio.'
		);
	if (durationSeconds > 7200)
		throw fail('duration_limit', 'Encoded assembly exceeds the two-hour verification limit.');

	const roots = options.sourceRoots.filter(existsSync).map((root) => realpathSync(root));
	const safe = (path: string) => {
		if (!isAbsolute(path) || path.includes('\0') || /[\r\n]/u.test(path))
			throw fail('source_refused', 'Encoded assembly inputs must be absolute local paths.');
		return safeInputPath(
			path,
			roots,
			makeError,
			{
				missing: 'dj_mix_assembly_source_missing',
				outside: 'dj_mix_assembly_source_refused'
			},
			'Encoded assembly input'
		);
	};
	const parts = assembly.parts.map((part) => ({ ...part, path: safe(part.filePath) }));
	const soundtrack = safe(assembly.soundtrack.filePath);
	const editEvidence = safe(assembly.editEvidence.filePath);
	const programmeAudio = safe(audio.filePath);
	const sources = [
		...parts.map(({ path, sha256 }) => ({ path, sha256 })),
		{ path: soundtrack, sha256: assembly.soundtrack.sha256 },
		{ path: editEvidence, sha256: assembly.editEvidence.sha256 },
		{ path: programmeAudio, sha256: audio.sha256 }
	];
	const checkInputs = async () => {
		for (const source of sources) {
			if ((await sha256File(source.path)) !== source.sha256)
				throw fail(
					'source_changed',
					'An encoded assembly input no longer matches its saved digest: ' + source.path
				);
		}
	};
	await checkInputs();

	const ffmpegPath = options.ffmpegPath ?? 'ffmpeg';
	const ffprobePath = options.ffprobePath ?? 'ffprobe';
	const timeout = options.timeoutMs ?? 3_600_000;
	const windowSeconds = Math.min(1, durationSeconds / 4);
	async function samplePcm(path: string, start: number): Promise<Buffer> {
		try {
			const { stdout } = await exec(
				ffmpegPath,
				[
					'-v',
					'error',
					'-nostdin',
					'-ss',
					start.toFixed(6),
					'-i',
					path,
					'-t',
					windowSeconds.toFixed(6),
					'-map',
					'0:a:0',
					'-ac',
					'2',
					'-ar',
					'48000',
					'-c:a',
					'pcm_f32le',
					'-f',
					'f32le',
					'-'
				],
				{ encoding: 'buffer', timeout, maxBuffer: 1024 * 1024 }
			);
			return stdout;
		} catch {
			throw fail(
				'soundtrack_mismatch',
				'Could not decode the pinned program audio and soundtrack for comparison.'
			);
		}
	}
	let audibleWindows = 0;
	for (const fraction of [0.1, 0.25, 0.5, 0.75, 0.9]) {
		const start = (durationSeconds - windowSeconds) * fraction;
		const reference = await samplePcm(programmeAudio, start);
		const donorWindow = await samplePcm(soundtrack, start);
		if (reference.length === 0 || donorWindow.length !== reference.length)
			throw fail(
				'soundtrack_mismatch',
				'Soundtrack is incomplete on the saved program audio clock.'
			);
		let referencePower = 0;
		let differencePower = 0;
		for (let n = 0; n < reference.length; n += 4) {
			const sample = reference.readFloatLE(n);
			referencePower += sample ** 2;
			differencePower += (sample - donorWindow.readFloatLE(n)) ** 2;
		}
		const silencePower = (reference.length / 4) * 1e-8;
		if (
			!Number.isFinite(differencePower) ||
			differencePower > Math.max(silencePower, referencePower * 0.04)
		)
			throw fail(
				'soundtrack_mismatch',
				'The pinned AAC donor does not match the saved PCM program audio.'
			);
		if (referencePower > silencePower) audibleWindows++;
	}
	if (audibleWindows === 0)
		throw fail(
			'soundtrack_mismatch',
			'The program has no audible sample window to verify the AAC donor.'
		);
	async function probe(path: string, args: string[]) {
		try {
			return (
				await exec(ffprobePath, ['-v', 'error', ...args, '-i', path], {
					encoding: 'utf8',
					timeout,
					maxBuffer: 64 * 1024 * 1024
				})
			).stdout;
		} catch (error) {
			throw fail(
				'probe_failed',
				'Encoded assembly media probe failed: ' +
					(error instanceof Error ? error.message : String(error))
			);
		}
	}
	async function media(path: string): Promise<MediaProbe> {
		return JSON.parse(
			await probe(path, ['-show_streams', '-show_chapters', '-of', 'json'])
		) as MediaProbe;
	}
	const picture = (stream: ProbedStream | undefined, frames: number) =>
		stream?.codec_name === 'h264' &&
		stream.width === plan.video.width &&
		stream.height === plan.video.height &&
		stream.r_frame_rate === assembly.fps + '/1' &&
		Number(stream.nb_frames) === frames;

	const request = canonicalJson({ schema: 'aimvs-dj-mix-assembly-request/v1', plan });
	const renderId = plan.mixId + '-' + digest(request).slice(0, 16);
	const base = resolve(options.artifactRoot, 'dj-mixes');
	const destination = join(base, renderId);
	const outputPath = join(destination, 'output.mp4');
	const planPath = join(destination, 'render-plan.json');
	const artifactUri = 'media-studio://artifacts/dj-mixes/' + renderId + '/output.mp4';
	async function readPromoted(): Promise<DjMixRenderArtifact> {
		const boundRequest = join(destination, 'render-request.json');
		const verificationPath = join(destination, 'assembly-verification.json');
		if (
			![boundRequest, outputPath, planPath, verificationPath].every(existsSync) ||
			readFileSync(boundRequest, 'utf8') !== request ||
			readFileSync(planPath, 'utf8') !== canonicalJson(plan)
		)
			throw fail(
				'replay_conflict',
				'Existing assembly artifact does not match the saved render request.'
			);
		const evidence = await verifyPersistedArtifact({
			destination,
			outputPath,
			identifier: renderId,
			artifactUri,
			makeError,
			codes: {
				incomplete: 'dj_mix_assembly_replay_conflict',
				digestMismatch: 'dj_mix_assembly_output_changed'
			}
		});
		const verification = JSON.parse(readFileSync(verificationPath, 'utf8')) as {
			outputSha256?: string;
			requestSha256?: string;
			audioSampleRate?: number;
		};
		if (
			verification.requestSha256 !== digest(request) ||
			verification.outputSha256 !== evidence.sha256 ||
			(assembly.expectedSha256 !== undefined && evidence.sha256 !== assembly.expectedSha256)
		)
			throw fail(
				'replay_conflict',
				'Assembly verification does not bind the saved request and artifact.'
			);
		return {
			...evidence,
			outputPath,
			planPath,
			durationSeconds,
			width: plan.video.width,
			height: plan.video.height,
			audioSampleRate: verification.audioSampleRate
		};
	}
	if (existsSync(destination)) return readPromoted();

	for (const part of parts) {
		const { streams } = await media(part.path);
		if (streams.length !== 1 || !picture(streams[0], part.endFrame - part.startFrame))
			throw fail(
				'picture_mismatch',
				'Picture part has the wrong media format or frame count: ' + part.id
			);
	}
	const donor = await media(soundtrack);
	const donorAudio = donor.streams.filter((stream) => stream.codec_type === 'audio');
	if (donorAudio.length !== 1 || donorAudio[0].codec_name !== 'aac')
		throw fail('soundtrack_mismatch', 'The assembly soundtrack donor must have one AAC stream.');
	const packetDigest = async (path: string) =>
		digest(
			await probe(path, [
				'-select_streams',
				'a:0',
				'-show_packets',
				'-show_entries',
				'packet=pts,dts,duration,data_hash',
				'-show_data_hash',
				'sha256',
				'-of',
				'compact=p=0'
			])
		);

	mkdirSync(base, { recursive: true, mode: 0o700 });
	const work = mkdtempSync(join(base, '.encoded-assembly-'));
	const run = (args: string[]) =>
		runFfmpeg(ffmpegPath, ['-v', 'error', '-nostdin', ...args], timeout, {
			makeError,
			rendererName: 'Encoded DJ mix assembly',
			startCode: 'dj_mix_assembly_ffmpeg_start_failed',
			failureCode: 'dj_mix_assembly_ffmpeg_failed',
			timeoutCode: 'dj_mix_assembly_ffmpeg_timeout'
		});
	try {
		const playlist = join(work, 'picture.ffconcat');
		const pending = join(work, 'joined.mp4');
		const output = join(work, 'output.mp4');
		const timescale = assembly.fps * 1000;
		const copy = [
			'-c',
			'copy',
			'-video_track_timescale',
			String(timescale),
			'-movflags',
			'+faststart'
		];
		writeFileSync(
			playlist,
			parts
				.map(
					(part) =>
						"file '" +
						part.path.replaceAll("'", "'\\''") +
						"'\nduration " +
						((part.endFrame - part.startFrame) / assembly.fps).toFixed(12) +
						'\n'
				)
				.join(''),
			{ mode: 0o600 }
		);
		await run([
			'-f',
			'concat',
			'-safe',
			'0',
			'-protocol_whitelist',
			'file',
			'-i',
			playlist,
			'-i',
			soundtrack,
			'-map',
			'0:v:0',
			'-map',
			'1:a:0',
			'-map_metadata',
			'1',
			'-map_chapters',
			'1',
			'-metadata',
			'title=' + assembly.title,
			...copy,
			pending
		]);
		// Concat durations pass through a microsecond clock. Snap video packets to
		// programme frame ticks without touching AAC packets or decoding pictures.
		await run([
			'-i',
			pending,
			'-map',
			'0:v:0',
			'-map',
			'0:a:0',
			'-map_metadata',
			'0',
			'-map_chapters',
			'0',
			'-bsf:v',
			'setts=pts=round(PTS/1000)*1000:dts=round(DTS/1000)*1000:duration=1000',
			...copy,
			output
		]);
		rmSync(pending);
		rmSync(playlist);
		const measured = await media(output);
		const outVideo = measured.streams.find((stream) => stream.codec_type === 'video');
		const outAudio = measured.streams.find((stream) => stream.codec_type === 'audio');
		if (!picture(outVideo, assembly.frameCount) || outVideo?.time_base !== '1/' + timescale)
			throw fail('output_clock_mismatch', 'Encoded assembly output has an unexpected video clock.');
		const packetTimes = (
			await probe(output, [
				'-select_streams',
				'v:0',
				'-show_entries',
				'packet=pts',
				'-of',
				'csv=p=0'
			])
		)
			.trim()
			.split('\n')
			.map(Number)
			.sort((a, b) => a - b);
		if (
			packetTimes.length !== assembly.frameCount ||
			packetTimes.some((pts, i) => pts !== i * 1000)
		)
			throw fail(
				'output_clock_mismatch',
				'Encoded assembly output has incomplete or off-frame presentation timestamps.'
			);
		const audioSha = await packetDigest(soundtrack);
		if (
			audioSha !== (await packetDigest(output)) ||
			outAudio?.codec_name !== 'aac' ||
			outAudio.time_base !== donorAudio[0].time_base ||
			!chaptersMatch(measured.chapters ?? [], donor.chapters ?? [])
		)
			throw fail(
				'output_soundtrack_mismatch',
				'Encoded assembly changed the AAC packet clock or chapter metadata.'
			);
		await run([
			'-xerror',
			'-err_detect',
			'explode',
			'-threads',
			'4',
			'-i',
			output,
			'-map',
			'0:v:0',
			'-map',
			'0:a:0',
			'-f',
			'null',
			'-'
		]);
		await checkInputs();
		const sha256 = await sha256File(output);
		if (assembly.expectedSha256 && sha256 !== assembly.expectedSha256)
			throw fail(
				'output_digest_mismatch',
				'Encoded assembly passed media checks but differed from the expected container digest (' +
					sha256 +
					').'
			);
		writeArtifactEvidence(work, { sha256, byteLength: statSync(output).size });
		writeFileSync(join(work, 'render-request.json'), request, { mode: 0o600 });
		writeFileSync(join(work, 'render-plan.json'), canonicalJson(plan), { mode: 0o600 });
		writeFileSync(
			join(work, 'assembly-verification.json'),
			canonicalJson({
				schema: 'aimvs-dj-mix-assembly-verification/v1',
				requestSha256: digest(request),
				outputSha256: sha256,
				frameCount: assembly.frameCount,
				fps: assembly.fps,
				pictureParts: parts.length,
				audioSampleRate: Number(outAudio.sample_rate),
				aacPacketTimingAndPayloadSha256: audioSha,
				chapters: measured.chapters?.length ?? 0,
				audibleProgramWindows: audibleWindows,
				strictDecode: true
			}),
			{ mode: 0o600 }
		);
		try {
			renameSync(work, destination);
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code;
			if (code !== 'EEXIST' && code !== 'ENOTEMPTY') throw error;
		}
		return await readPromoted();
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}
