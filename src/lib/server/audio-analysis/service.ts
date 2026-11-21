// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';
import {
	AUDIO_FEATURE_ENGINE,
	ANALYSIS_SAMPLE_RATE,
	createAudioFeatureAccumulator,
	validateAudioAnalysis,
	type AudioAnalysis
} from '../../dj-mix/audio-features.ts';
import { checkContainment } from '../media-boundary.ts';
import { canonicalJson, sha256File } from '../../../../mcp/render-core.ts';

export function audioAnalysisDigest(
	analysis: Omit<AudioAnalysis, 'sha256'> | AudioAnalysis
): string {
	const body: Partial<AudioAnalysis> = { ...analysis };
	delete body.sha256;
	return createHash('sha256').update(canonicalJson(body)).digest('hex');
}
export function audioAnalysisPath(artifactRoot: string, id: string): string {
	if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('audio_analysis_id_invalid');
	return join(artifactRoot, 'audio-analysis', `${id}.json`);
}
export function readAudioAnalysis(artifactRoot: string, id: string): AudioAnalysis {
	const analysis: unknown = JSON.parse(readFileSync(audioAnalysisPath(artifactRoot, id), 'utf8'));
	validateAudioAnalysis(analysis);
	if (analysis.id !== id || audioAnalysisDigest(analysis) !== analysis.sha256)
		throw new Error('audio_analysis_integrity_mismatch');
	return analysis;
}
export function audioAnalysisId(sourceSha256: string): string {
	if (!/^[a-f0-9]{64}$/.test(sourceSha256)) throw new Error('audio_analysis_source_hash_invalid');
	return createHash('sha256')
		.update(
			canonicalJson({
				engine: AUDIO_FEATURE_ENGINE,
				sourceSha256,
				sampleRate: ANALYSIS_SAMPLE_RATE,
				hopSeconds: 0.1
			})
		)
		.digest('hex');
}
/** Read existing full-recording coarse features; never starts analysis or enables reactivity. */
export async function readCachedAudioAnalysisForSource(input: {
	sourcePath: string;
	sourceSha256: string;
	sourceRoots: readonly string[];
	artifactRoot: string;
	durationSeconds: number;
}): Promise<AudioAnalysis | null> {
	const id = audioAnalysisId(input.sourceSha256),
		verdict = checkContainment(input.sourcePath, [...input.sourceRoots]);
	if (!verdict.allowed) throw new Error('audio_analysis_source_refused');
	if ((await sha256File(verdict.canonical)) !== input.sourceSha256)
		throw new Error('audio_analysis_source_hash_mismatch');
	const path = audioAnalysisPath(input.artifactRoot, id);
	if (!existsSync(path)) return null;
	if (!lstatSync(path).isFile()) throw new Error('audio_analysis_cache_not_regular');
	const analysis = readAudioAnalysis(input.artifactRoot, id);
	if (
		analysis.sourceSha256 !== input.sourceSha256 ||
		!Number.isFinite(input.durationSeconds) ||
		Math.abs(analysis.durationSeconds - input.durationSeconds) > 0.1
	)
		throw new Error('audio_analysis_source_clock_mismatch');
	return analysis;
}
const active = new Map<string, Promise<AudioAnalysis>>();
export async function analyzeLocalAudio(input: {
	sourcePath: string;
	sourceSha256: string;
	sourceRoots: readonly string[];
	artifactRoot: string;
	ffmpegPath?: string;
	timeoutMs?: number;
}): Promise<AudioAnalysis> {
	if (!/^[a-f0-9]{64}$/.test(input.sourceSha256))
		throw new Error('audio_analysis_source_hash_invalid');
	const verdict = checkContainment(input.sourcePath, [...input.sourceRoots]);
	if (!verdict.allowed) throw new Error('audio_analysis_source_refused');
	if ((await sha256File(verdict.canonical)) !== input.sourceSha256)
		throw new Error('audio_analysis_source_hash_mismatch');
	const id = audioAnalysisId(input.sourceSha256);
	const path = audioAnalysisPath(input.artifactRoot, id);
	if (existsSync(path)) return readAudioAnalysis(input.artifactRoot, id);
	const key = path;
	const existing = active.get(key);
	if (existing) return existing;
	const work = (async () => {
		const accumulator = createAudioFeatureAccumulator();
		await new Promise<void>((resolvePromise, reject) => {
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
					'-ar',
					String(ANALYSIS_SAMPLE_RATE),
					'-t',
					'86400',
					'-f',
					'f32le',
					'pipe:1'
				],
				{ stdio: ['ignore', 'pipe', 'pipe'] }
			);
			let remainder = Buffer.alloc(0);
			let stderr = '';
			let timedOut = false;
			const timer = setTimeout(() => {
				timedOut = true;
				child.kill('SIGKILL');
			}, input.timeoutMs ?? 600_000);
			child.stdout.on('data', (chunk: Buffer) => {
				const bytes = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
				const length = bytes.length - (bytes.length % 4);
				const samples = new Float32Array(length / 4);
				for (let i = 0; i < samples.length; i += 1) samples[i] = bytes.readFloatLE(i * 4);
				accumulator.push(samples);
				remainder = Buffer.from(bytes.subarray(length));
			});
			child.stderr.on('data', (chunk: Buffer) => {
				stderr = (stderr + chunk.toString()).slice(-4096);
			});
			child.once('error', (error) => {
				clearTimeout(timer);
				reject(new Error(`audio_analysis_process_failed:${error.message}`));
			});
			child.once('close', (code) => {
				clearTimeout(timer);
				if (timedOut || code !== 0 || remainder.length)
					reject(
						new Error(`audio_analysis_process_failed:${timedOut ? 'timeout' : stderr || code}`)
					);
				else resolvePromise();
			});
		});
		const measured = accumulator.finish();
		if (!measured.frames.length) throw new Error('audio_analysis_empty');
		if ((await sha256File(verdict.canonical)) !== input.sourceSha256)
			throw new Error('audio_analysis_source_changed');
		const body: Omit<AudioAnalysis, 'sha256'> = {
			id,
			engine: AUDIO_FEATURE_ENGINE,
			sourceSha256: input.sourceSha256,
			...measured
		};
		const analysis: AudioAnalysis = {
			...body,
			sha256: audioAnalysisDigest(body)
		};
		validateAudioAnalysis(analysis);
		mkdirSync(join(input.artifactRoot, 'audio-analysis'), {
			recursive: true,
			mode: 0o700
		});
		const temporary = `${path}.${randomUUID()}.work`;
		try {
			writeFileSync(temporary, canonicalJson(analysis), {
				encoding: 'utf8',
				mode: 0o600
			});
			renameSync(temporary, path);
		} finally {
			rmSync(temporary, { force: true });
		}
		return analysis;
	})();
	active.set(key, work);
	try {
		return await work;
	} finally {
		active.delete(key);
	}
}
