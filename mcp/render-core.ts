// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
/**
 * Shared renderer mechanics for the native FFmpeg renderers.
 *
 * Every helper here is deliberately free of a specific renderer's error class:
 * callers pass a `makeError(code, message, retryable?)` factory so the
 * compilation renderer keeps its `compilation_*` codes verbatim while another
 * renderer can mint its own classification from the same mechanics.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	createReadStream,
	existsSync,
	lstatSync,
	readFileSync,
	realpathSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

export type MakeError = (code: string, message: string, retryable?: boolean) => Error;

/**
 * Build a `MakeError` bound to one error class plus an optional code prefix.
 *
 * The compilation renderer passes its full codes (`compilation_*`) and leaves
 * the prefix empty; a prefixed caller passes suffixes and receives
 * `<prefix>_<suffix>` codes without repeating the prefix at every call site.
 */
export function createClassifiedErrorFactory<E extends Error>(
	ErrorClass: new (code: string, message: string, retryable?: boolean) => E,
	prefix = ''
): MakeError {
	return (code, message, retryable = false) =>
		new ErrorClass(prefix ? `${prefix}_${code}` : code, message, retryable);
}

export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== 'object') return JSON.stringify(value);
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
	return `{${Object.entries(value as Record<string, unknown>)
		.filter(([, child]) => child !== undefined)
		.sort(([left], [right]) => left.localeCompare(right))
		.map(([key, child]) => `${JSON.stringify(key)}:${canonicalJson(child)}`)
		.join(',')}}`;
}

export async function sha256File(path: string): Promise<string> {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(path)) hash.update(chunk);
	return hash.digest('hex');
}

export function isInside(root: string, candidate: string): boolean {
	const child = relative(root, candidate);
	return child === '' || (!child.startsWith('..') && !isAbsolute(child));
}

export function filterPath(path: string): string {
	return path
		.replaceAll('\\', '\\\\')
		.replaceAll("'", "\\'")
		.replaceAll(':', '\\:')
		.replaceAll(',', '\\,');
}

export function assertDimension(value: number, name: string): number {
	if (!Number.isSafeInteger(value) || value < 64 || value > 7680 || value % 2 !== 0) {
		throw new Error(`${name}_must_be_an_even_integer_between_64_and_7680`);
	}
	return value;
}

export interface SourcePathCodes {
	missing: string;
	outside: string;
}

/**
 * One symlink policy for every renderer input: a symlink is refused at the
 * `lstat` check (never followed into an allowed root), otherwise the resolved
 * path must live inside a configured source root.
 */
export function safeInputPath(
	path: string,
	sourceRoots: readonly string[],
	makeError: MakeError,
	codes: SourcePathCodes,
	label = 'Source'
): string {
	const absolute = resolve(path);
	let stats;
	try {
		stats = lstatSync(absolute);
	} catch {
		throw makeError(codes.missing, `${label} is not a file: ${path}`);
	}
	if (stats.isSymbolicLink() || !stats.isFile()) {
		throw makeError(codes.missing, `${label} is not a file: ${path}`);
	}
	const canonical = realpathSync(absolute);
	if (!sourceRoots.some((root) => isInside(root, canonical))) {
		throw makeError(codes.outside, `${label} is outside configured intake roots: ${path}`);
	}
	return canonical;
}

export interface RunFfmpegOptions {
	makeError: MakeError;
	rendererName: string;
	startCode: string;
	failureCode: string;
	timeoutCode?: string;
	labelFilterCode?: string;
	labelFilterMessage?: string;
}

export function runFfmpeg(
	command: string,
	args: readonly string[],
	timeoutMs: number,
	options: RunFfmpegOptions
): Promise<void> {
	return new Promise((resolvePromise, reject) => {
		let settled = false;
		const settle = (error?: Error) => {
			if (settled) return;
			settled = true;
			if (error) reject(error);
			else resolvePromise();
		};
		const child = spawn(command, args, { stdio: ['ignore', 'ignore', 'pipe'] });
		let stderr = '';
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			child.kill('SIGKILL');
		}, timeoutMs);
		child.stderr.on('data', (chunk: Buffer) => {
			stderr = `${stderr}${chunk.toString()}`.slice(-16_384);
		});
		child.once('error', (error) => {
			clearTimeout(timer);
			settle(
				options.makeError(
					options.startCode,
					`${options.rendererName} could not start: ${error.message}`,
					true
				)
			);
		});
		child.once('exit', (code, signal) => {
			clearTimeout(timer);
			if (code === 0) {
				settle();
				return;
			}
			if (options.labelFilterCode && stderr.includes("No such filter: 'drawtext'")) {
				settle(
					options.makeError(
						options.labelFilterCode,
						options.labelFilterMessage ??
							'This FFmpeg runtime does not include the drawtext filter required for labels'
					)
				);
				return;
			}
			const reason = timedOut
				? `timed out after ${String(timeoutMs)}ms`
				: String(signal ?? code ?? 'unknown');
			settle(
				options.makeError(
					timedOut && options.timeoutCode ? options.timeoutCode : options.failureCode,
					`${options.rendererName} failed (${reason}): ${stderr || 'no diagnostic'}`,
					true
				)
			);
		});
	});
}

export interface ArtifactEvidence {
	sha256: string;
	byteLength: number;
}

// The digest deliberately never rides render-plan.json: that file is compared
// byte-for-byte to the request for idempotency.
export function writeArtifactEvidence(directory: string, evidence: ArtifactEvidence): void {
	writeFileSync(
		join(directory, 'artifact-evidence.json'),
		canonicalJson({ byteLength: evidence.byteLength, sha256: evidence.sha256 }),
		{ encoding: 'utf8', mode: 0o600 }
	);
}

export function readArtifactEvidence(directory: string): string | null {
	const evidencePath = join(directory, 'artifact-evidence.json');
	return existsSync(evidencePath) ? readFileSync(evidencePath, 'utf8') : null;
}

export function parseArtifactEvidence(
	raw: string,
	identifier: string,
	makeError: MakeError,
	code: string
): Partial<ArtifactEvidence> | null {
	try {
		return JSON.parse(raw) as Partial<ArtifactEvidence> | null;
	} catch {
		throw makeError(code, `Artifact evidence is unreadable: ${identifier}`);
	}
}

export interface PersistedArtifactSpec {
	destination: string;
	outputPath: string;
	identifier: string;
	artifactUri: string;
	makeError: MakeError;
	codes: { incomplete: string; digestMismatch: string };
	label?: string;
}

/**
 * Proof-of-promotion read. A replay must return the digest that was bound to
 * the promoted artifact, never a freshly computed one: recompute the digest of
 * the bytes on disk and refuse when they no longer match the persisted
 * evidence. A missing or malformed evidence file means the artifact set is
 * incomplete; a digest, byteLength, or non-empty mismatch means the bytes were
 * tampered with or truncated.
 */
export async function verifyPersistedArtifact(spec: PersistedArtifactSpec): Promise<{
	artifactUri: string;
	byteLength: number;
	sha256: string;
}> {
	const { destination, outputPath, identifier, makeError, codes } = spec;
	const label = spec.label ?? 'artifact';
	const sentenceLabel = `${label.charAt(0).toUpperCase()}${label.slice(1)}`;
	const raw = readArtifactEvidence(destination);
	if (raw === null) {
		throw makeError(codes.incomplete, `Existing ${label} has no artifact evidence: ${identifier}`);
	}
	const evidence = parseArtifactEvidence(raw, identifier, makeError, codes.incomplete);
	if (
		evidence === null ||
		typeof evidence !== 'object' ||
		typeof evidence.sha256 !== 'string' ||
		!/^[a-f0-9]{64}$/u.test(evidence.sha256) ||
		typeof evidence.byteLength !== 'number' ||
		!Number.isSafeInteger(evidence.byteLength) ||
		evidence.byteLength <= 0
	) {
		throw makeError(codes.incomplete, `Artifact evidence is malformed: ${identifier}`);
	}
	const bytes = statSync(outputPath).size;
	if (bytes === 0) {
		throw makeError(codes.digestMismatch, `${sentenceLabel} artifact is empty: ${identifier}`);
	}
	const sha256 = await sha256File(outputPath);
	if (sha256 !== evidence.sha256 || bytes !== evidence.byteLength) {
		throw makeError(
			codes.digestMismatch,
			`${sentenceLabel} artifact does not match its promoted digest evidence: ${identifier}`
		);
	}
	return {
		artifactUri: spec.artifactUri,
		byteLength: evidence.byteLength,
		sha256: evidence.sha256
	};
}

export type VideoEncoder = 'software-h264' | 'mac-hardware-h264' | 'prores';

export function videoEncoderArgs(
	encoder: VideoEncoder | undefined,
	platform: NodeJS.Platform = process.platform
): string[] {
	if (encoder === 'mac-hardware-h264' && platform === 'darwin') {
		return ['-c:v', 'h264_videotoolbox', '-b:v', '14M'];
	}
	if (encoder === 'prores') {
		return platform === 'darwin'
			? ['-c:v', 'prores_videotoolbox', '-profile:v', '3']
			: ['-c:v', 'prores_aw', '-profile:v', '3'];
	}
	return ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18'];
}

export const OUTPUT_AUDIO_SAMPLE_RATE = 48_000;

export function audioOutputArgs(sampleRate = OUTPUT_AUDIO_SAMPLE_RATE): string[] {
	return ['-ar', String(sampleRate)];
}

export function faststartOutputArgs(): string[] {
	return ['-movflags', '+faststart'];
}

export function deterministicThreadArgs(): string[] {
	return ['-threads', '1'];
}
