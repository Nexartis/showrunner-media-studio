// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { join } from 'node:path';

import {
	createRenderManifest,
	markChunkComplete,
	nextChunk,
	planRenderChunks,
	renderManifestSchema,
	type RenderManifest
} from '../src/lib/dj-mix/render-chunks.ts';

/**
 * Chunked / resumable render orchestration for the native DJ Sets renderer.
 *
 * The encoder writes container segments with `-f segment`; each finished
 * segment is a durable resume point. State lives in a stable directory beside
 * the artifact root identity, so a killed render resumes at the last measured
 * segment instead of starting over. When every chunk is present the segments
 * are concat-copied into the single delivery file.
 *
 * The frame partition comes from `render-chunks.ts`; measured segment seconds
 * (never assumed frame counts) drive the resume offset, so a GOP-aligned split
 * can never create a gap or a duplicated frame.
 */

export const RENDER_CHUNK_STATE_FILE = 'chunk-state.json';
export const SEGMENT_PATTERN = 'chunk-%05d.mp4';

export class DjMixChunkError extends Error {
	readonly code: string;

	constructor(code: string, message: string) {
		super(`${message} (${code})`);
		this.name = 'DjMixChunkError';
		this.code = code;
	}
}

interface ChunkState {
	schemaVersion: 1;
	renderId: string;
	fps: number;
	totalFrames: number;
	chunkSeconds: number;
	manifest: RenderManifest;
	measuredSeconds: Record<string, number>;
}

export interface PrepareChunkedRenderInput {
	artifactRoot: string;
	renderId: string;
	durationSeconds: number;
	fps: number;
	chunkSeconds: number;
	ffprobePath: string;
}

export interface ChunkedRenderPreparation {
	dir: string;
	segmentPattern: string;
	startIndex: number;
	resumeSeconds: number;
	remainingSeconds: number;
	chunkCount: number;
	/** Every chunk is already on disk; skip encoding and concat. */
	complete: boolean;
	manifest: RenderManifest;
}

function probeSeconds(ffprobePath: string, path: string): Promise<number> {
	return new Promise((resolve, reject) => {
		const child = spawn(
			ffprobePath,
			['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', path],
			{ stdio: ['ignore', 'pipe', 'ignore'] }
		);
		let stdout = '';
		child.stdout.on('data', (chunk) => (stdout += String(chunk)));
		child.once('error', reject);
		child.once('close', (code) => {
			if (code !== 0) {
				reject(new Error('render_chunk_probe_failed'));
				return;
			}
			const seconds = Number(stdout.trim());
			if (!Number.isFinite(seconds) || seconds <= 0) {
				reject(new Error('render_chunk_probe_failed'));
				return;
			}
			resolve(seconds);
		});
	});
}

function segmentPath(dir: string, index: number): string {
	return join(dir, `chunk-${String(index).padStart(5, '0')}.mp4`);
}

function sha256Of(path: string): string {
	return createHash('sha256').update(readFileSync(path)).digest('hex');
}

function writeState(dir: string, state: ChunkState): void {
	const path = join(dir, RENDER_CHUNK_STATE_FILE);
	const temp = `${path}.${randomUUID()}.tmp`;
	writeFileSync(temp, JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
	renameSync(temp, path);
}

function readState(dir: string): ChunkState | null {
	const path = join(dir, RENDER_CHUNK_STATE_FILE);
	if (!existsSync(path)) return null;
	try {
		const raw = JSON.parse(readFileSync(path, 'utf8')) as ChunkState;
		const manifest = renderManifestSchema.parse(raw.manifest);
		if (raw.schemaVersion !== 1 || typeof raw.renderId !== 'string') return null;
		return { ...raw, manifest };
	} catch {
		return null;
	}
}

/**
 * Inspect the stable chunk directory and decide where to resume.
 *
 * A segment file is trusted only when it exists, is non-empty and probes as
 * positive duration with a digest; the first unusable index ends the
 * completed prefix and its file is removed so the resumed encode owns it.
 */
export async function prepareChunkedRender(
	input: PrepareChunkedRenderInput
): Promise<ChunkedRenderPreparation> {
	if (!(input.durationSeconds > 0) || !(input.fps > 0) || !(input.chunkSeconds > 0))
		throw new DjMixChunkError(
			'render_chunk_plan_invalid',
			`Chunked render input is invalid: ${JSON.stringify({
				duration: input.durationSeconds,
				fps: input.fps,
				chunkSeconds: input.chunkSeconds
			})}`
		);
	const totalFrames = Math.max(1, Math.round(input.durationSeconds * input.fps));
	const chunkFrames = Math.max(1, Math.round(input.chunkSeconds * input.fps));
	const plan = planRenderChunks({ totalFrames, fps: input.fps, chunkFrames });
	const baseManifest = createRenderManifest({ plan, fps: input.fps, totalFrames });
	const dir = join(input.artifactRoot, 'dj-mixes', `.render-chunks-${input.renderId}`);
	mkdirSync(dir, { recursive: true, mode: 0o700 });

	const existing = readState(dir);
	const sameIdentity =
		existing !== null &&
		existing.renderId === input.renderId &&
		existing.fps === input.fps &&
		existing.totalFrames === totalFrames &&
		existing.chunkSeconds === input.chunkSeconds;
	if (existing && !sameIdentity) rmSync(dir, { recursive: true, force: true });
	if (!existsSync(dir)) mkdirSync(dir, { recursive: true, mode: 0o700 });

	let manifest = baseManifest;
	const measuredSeconds: Record<string, number> = sameIdentity
		? { ...existing.measuredSeconds }
		: {};
	let startIndex = 0;
	let resumeSeconds = 0;
	for (let index = 0; index < plan.length; index += 1) {
		const path = segmentPath(dir, index);
		if (!existsSync(path) || !statSync(path).isFile() || statSync(path).size === 0) break;
		let seconds: number;
		try {
			seconds = await probeSeconds(input.ffprobePath, path);
		} catch {
			rmSync(path, { force: true });
			break;
		}
		manifest = markChunkComplete(manifest, index, sha256Of(path));
		measuredSeconds[String(index)] = seconds;
		resumeSeconds += seconds;
		startIndex = index + 1;
	}
	resumeSeconds = Math.min(resumeSeconds, input.durationSeconds);
	writeState(dir, {
		schemaVersion: 1,
		renderId: input.renderId,
		fps: input.fps,
		totalFrames,
		chunkSeconds: input.chunkSeconds,
		manifest,
		measuredSeconds
	});

	return {
		dir,
		segmentPattern: join(dir, SEGMENT_PATTERN),
		startIndex,
		resumeSeconds,
		remainingSeconds: Math.max(0, input.durationSeconds - resumeSeconds),
		chunkCount: plan.length,
		complete: nextChunk(manifest) === null,
		manifest
	};
}

/** ffmpeg output args that turn one encode pass into resumable segments. */
export function chunkSegmentArgs(
	preparation: ChunkedRenderPreparation,
	chunkSeconds: number
): string[] {
	return [
		'-f',
		'segment',
		'-segment_time',
		String(chunkSeconds),
		'-reset_timestamps',
		'1',
		'-segment_format',
		'mp4',
		'-segment_format_options',
		'movflags=+write_colr',
		'-segment_start_number',
		String(preparation.startIndex),
		preparation.segmentPattern
	];
}

function runCommand(command: string, args: readonly string[], timeoutMs: number): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(command, [...args], { stdio: ['ignore', 'ignore', 'pipe'] });
		let stderr = '';
		child.stderr.on('data', (chunk) => {
			stderr += String(chunk);
			if (stderr.length > 64 * 1024) stderr = stderr.slice(-64 * 1024);
		});
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error('render_chunk_concat_timeout'));
		}, timeoutMs);
		child.once('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		child.once('close', (code) => {
			clearTimeout(timer);
			if (code === 0) resolve();
			else reject(new Error(`render_chunk_concat_failed:${stderr.trim().slice(-400)}`));
		});
	});
}

export interface FinalizeChunkedRenderInput {
	dir: string;
	ffmpegPath: string;
	ffprobePath: string;
	outputPath: string;
	timeoutMs: number;
}

/**
 * Concat every measured segment into the delivery file. Missing or unreadable
 * segments refuse: a partial concat must never masquerade as a finished render.
 */
export async function finalizeChunkedRender(
	input: FinalizeChunkedRenderInput
): Promise<{ segmentCount: number; measuredSeconds: number }> {
	const files = readdirSync(input.dir)
		.filter((name) => /^chunk-\d{5}\.mp4$/u.test(name))
		.sort();
	if (files.length === 0)
		throw new DjMixChunkError('render_chunk_segments_missing', 'No rendered segments exist');
	for (let index = 0; index < files.length; index += 1) {
		if (files[index] !== `chunk-${String(index).padStart(5, '0')}.mp4`)
			throw new DjMixChunkError(
				'render_chunk_segments_gapped',
				`Segment sequence has a gap before ${files[index]}`
			);
	}
	const listPath = join(input.dir, 'concat.txt');
	const list = files.map((name) => `file '${join(input.dir, name).replace(/'/g, "'\\''")}'`);
	writeFileSync(listPath, list.join('\n') + '\n', { encoding: 'utf8', mode: 0o600 });
	await runCommand(
		input.ffmpegPath,
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-y',
			'-f',
			'concat',
			'-safe',
			'0',
			'-i',
			listPath,
			'-c',
			'copy',
			'-movflags',
			'+faststart',
			input.outputPath
		],
		input.timeoutMs
	);
	let measuredSeconds = 0;
	for (const name of files) measuredSeconds += await probeSeconds(input.ffprobePath, join(input.dir, name));
	return { segmentCount: files.length, measuredSeconds };
}

export function discardChunkState(dir: string): void {
	rmSync(dir, { recursive: true, force: true });
}
