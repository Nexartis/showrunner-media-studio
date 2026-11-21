// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
	AUDIO_DETAIL_ENGINE,
	AUDIO_DETAIL_SAMPLE_RATE,
	AUDIO_DETAIL_HOP_SECONDS,
	validateAudioDetail,
	type AudioDetail
} from '../../dj-mix/audio-detail.ts';
import { checkContainment } from '../media-boundary.ts';
import { canonicalJson, sha256File } from '../../../../mcp/render-core.ts';

export function audioDetailDigest(value: Omit<AudioDetail, 'sha256'> | AudioDetail): string {
	const body: Partial<AudioDetail> = { ...value };
	delete body.sha256;
	return createHash('sha256').update(canonicalJson(body)).digest('hex');
}
const active = new Map<string, Promise<AudioDetail>>();
export async function analyzeLocalAudioDetail(input: {
	sourcePath: string;
	sourceSha256: string;
	sourceRoots: readonly string[];
	artifactRoot: string;
	startSeconds: number;
	endSeconds: number;
	ffmpegPath?: string;
	timeoutMs?: number;
}): Promise<AudioDetail> {
	if (!/^[a-f0-9]{64}$/.test(input.sourceSha256))
		throw new Error('audio_detail_source_hash_invalid');
	if (
		![input.startSeconds, input.endSeconds].every(Number.isFinite) ||
		input.startSeconds < 0 ||
		input.endSeconds <= input.startSeconds ||
		input.endSeconds > 86400 ||
		input.endSeconds - input.startSeconds > 120
	)
		throw new Error('audio_detail_range_invalid');
	if (input.timeoutMs !== undefined && (!Number.isFinite(input.timeoutMs) || input.timeoutMs <= 0))
		throw new Error('audio_detail_timeout_invalid');
	const start = Math.round(input.startSeconds * AUDIO_DETAIL_SAMPLE_RATE);
	const end = Math.round(input.endSeconds * AUDIO_DETAIL_SAMPLE_RATE);
	if (end <= start || end - start > 120 * AUDIO_DETAIL_SAMPLE_RATE)
		throw new Error('audio_detail_range_invalid');
	const verdict = checkContainment(input.sourcePath, [...input.sourceRoots]);
	if (!verdict.allowed) throw new Error('audio_detail_source_refused');
	const assertSource = async () => {
		if ((await sha256File(verdict.canonical)) !== input.sourceSha256)
			throw new Error('audio_detail_source_hash_mismatch');
	};
	await assertSource();
	const id = createHash('sha256')
		.update(
			canonicalJson({
				engine: AUDIO_DETAIL_ENGINE,
				sourceSha256: input.sourceSha256,
				sampleRate: AUDIO_DETAIL_SAMPLE_RATE,
				hopSeconds: AUDIO_DETAIL_HOP_SECONDS,
				startSample: start,
				endSample: end
			})
		)
		.digest('hex');
	const folder = join(input.artifactRoot, 'audio-analysis', 'detail');
	const path = join(folder, id + '.json');
	if (existsSync(path)) {
		const cached: unknown = JSON.parse(readFileSync(path, 'utf8'));
		validateAudioDetail(cached);
		if (
			cached.id !== id ||
			cached.sourceSha256 !== input.sourceSha256 ||
			cached.startSample !== start ||
			cached.endSample > end ||
			audioDetailDigest(cached) !== cached.sha256
		)
			throw new Error('audio_detail_integrity_mismatch');
		await assertSource();
		return cached;
	}
	const prior = active.get(path);
	if (prior) return prior;
	const work = (async () => {
		const waveform: AudioDetail['waveform'] = [],
			frames: AudioDetail['frames'] = [];
		let lowState = 0,
			highState = 0,
			total = 0,
			count = 0,
			square = 0,
			lowSquare = 0,
			midSquare = 0,
			highSquare = 0,
			minimum = 0,
			maximum = 0,
			previousRms = 0;
		const lowAlpha = 1 - Math.exp((-2 * Math.PI * 180) / AUDIO_DETAIL_SAMPLE_RATE);
		const highAlpha = 1 - Math.exp((-2 * Math.PI * 2000) / AUDIO_DETAIL_SAMPLE_RATE);
		function flush() {
			if (!count) return;
			const rms = Math.sqrt(square / count);
			frames.push({
				timeSeconds: (start + total - count) / AUDIO_DETAIL_SAMPLE_RATE,
				rms,
				peak: Math.max(-minimum, maximum),
				low: Math.sqrt(lowSquare / count),
				mid: Math.sqrt(midSquare / count),
				high: Math.sqrt(highSquare / count),
				onset: Math.max(0, rms - previousRms)
			});
			waveform.push([minimum, maximum]);
			previousRms = rms;
			count = square = lowSquare = midSquare = highSquare = minimum = maximum = 0;
		}
		await new Promise<void>((resolve, reject) => {
			// Decode from source origin: no input seeking/priming ambiguity. Output is
			// bounded by exact resampled-clock sample trim and a byte ceiling.
			const child = spawn(
				input.ffmpegPath ?? 'ffmpeg',
				[
					'-nostdin',
					'-hide_banner',
					'-loglevel',
					'error',
					'-i',
					verdict.canonical,
					'-map',
					'0:a:0',
					'-vn',
					'-ac',
					'1',
					'-af',
					`aresample=${AUDIO_DETAIL_SAMPLE_RATE},atrim=start_sample=${start}:end_sample=${end}`,
					'-ar',
					String(AUDIO_DETAIL_SAMPLE_RATE),
					'-f',
					'f32le',
					'pipe:1'
				],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
			let remainder = Buffer.alloc(0),
				bytes = 0,
				stderr = '',
				failure = '';
			const timer = setTimeout(
				() => {
					failure = 'timeout';
					child.kill('SIGKILL');
				},
				Math.min(input.timeoutMs ?? 120000, 600000)
			);
			child.stdout.on('data', (chunk: Buffer) => {
				bytes += chunk.length;
				if (bytes > (end - start) * 4) {
					failure = 'output_limit';
					child.kill('SIGKILL');
					return;
				}
				const data = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
				const length = data.length - (data.length % 4);
				for (let i = 0; i < length; i += 4) {
					const raw = data.readFloatLE(i);
					if (!Number.isFinite(raw)) {
						failure = 'nonfinite_pcm';
						child.kill('SIGKILL');
						return;
					}
					const x = Math.max(-1, Math.min(1, raw));
					lowState += lowAlpha * (x - lowState);
					highState += highAlpha * (x - highState);
					const mid = highState - lowState,
						high = x - highState;
					square += x * x;
					lowSquare += lowState * lowState;
					midSquare += mid * mid;
					highSquare += high * high;
					minimum = Math.min(minimum, x);
					maximum = Math.max(maximum, x);
					count++;
					total++;
					if (count === 80) flush();
				}
				remainder = Buffer.from(data.subarray(length));
			});
			child.stderr.on('data', (b: Buffer) => {
				stderr = (stderr + b.toString()).slice(-4096);
			});
			child.once('error', (error) => {
				clearTimeout(timer);
				reject(new Error(`audio_detail_process_failed:${error.message}`));
			});
			child.once('close', (code) => {
				clearTimeout(timer);
				if (failure || code !== 0 || remainder.length)
					reject(new Error(`audio_detail_process_failed:${failure || stderr || code}`));
				else resolve();
			});
		});
		flush();
		if (!total) throw new Error('audio_detail_empty');
		await assertSource();
		const body: Omit<AudioDetail, 'sha256'> = {
			schema: 'aimvs-audio-detail/v1',
			id,
			engine: AUDIO_DETAIL_ENGINE,
			sourceSha256: input.sourceSha256,
			sampleRate: AUDIO_DETAIL_SAMPLE_RATE,
			hopSeconds: AUDIO_DETAIL_HOP_SECONDS,
			startSample: start,
			endSample: start + total,
			startSeconds: start / AUDIO_DETAIL_SAMPLE_RATE,
			endSeconds: (start + total) / AUDIO_DETAIL_SAMPLE_RATE,
			durationSeconds: total / AUDIO_DETAIL_SAMPLE_RATE,
			waveform,
			frames
		};
		const detail: AudioDetail = { ...body, sha256: audioDetailDigest(body) };
		validateAudioDetail(detail);
		mkdirSync(folder, { recursive: true, mode: 0o700 });
		const temporary = path + '.' + randomUUID() + '.work';
		try {
			writeFileSync(temporary, canonicalJson(detail), { mode: 0o600 });
			renameSync(temporary, path);
		} finally {
			rmSync(temporary, { force: true });
		}
		return detail;
	})();
	active.set(path, work);
	try {
		return await work;
	} finally {
		active.delete(path);
	}
}
