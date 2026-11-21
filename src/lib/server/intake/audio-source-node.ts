// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
	chmodSync,
	closeSync,
	constants,
	existsSync,
	fstatSync,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	readSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
	writeSync
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, relative, resolve, sep } from 'node:path';

import type {
	AudioMediaType,
	AudioProbe,
	CustodiedAudioSource
} from '../../intake/audio-contracts.ts';

export const DEFAULT_MAX_AUDIO_SOURCE_BYTES = 16 * 1024 ** 3;
export const AUDIO_INTAKE_MAX_FILE_BYTES = DEFAULT_MAX_AUDIO_SOURCE_BYTES;

const EXTENSION_TYPES: Record<string, AudioMediaType> = {
	'.wav': 'audio/wav',
	'.aif': 'audio/aiff',
	'.aiff': 'audio/aiff',
	'.flac': 'audio/flac',
	'.mp3': 'audio/mpeg',
	'.m4a': 'audio/mp4'
};

export function audioMediaTypeForFileName(fileName: string): AudioMediaType {
	const type = EXTENSION_TYPES[extname(fileName).toLowerCase()];
	if (!type) throw new Error('source_media_type_unsupported');
	return type;
}

function runProcess(
	command: string,
	args: string[],
	timeoutMs: number
): Promise<{ stdout: string; stderr: string }> {
	return new Promise((resolvePromise, reject) => {
		const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
		const stdout: Buffer[] = [];
		const stderr: Buffer[] = [];
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill('SIGKILL');
			reject(new Error(`audio_source_probe_timeout: ${command}`));
		}, timeoutMs);
		child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
		child.stderr.on('data', (chunk: Buffer) => stderr.push(chunk));
		child.once('error', (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(error);
		});
		child.once('close', (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			if (code !== 0) {
				reject(
					new Error(
						`audio_source_probe_failed: ${command} exited ${code}: ${Buffer.concat(stderr).toString('utf8').trim()}`
					)
				);
				return;
			}
			resolvePromise({
				stdout: Buffer.concat(stdout).toString('utf8'),
				stderr: Buffer.concat(stderr).toString('utf8')
			});
		});
	});
}

export function parseAudioProbe(input: unknown): AudioProbe {
	if (input === null || typeof input !== 'object') throw new Error('audio_source_probe_invalid');
	const parsed = input as {
		streams?: Array<Record<string, unknown>>;
		format?: Record<string, unknown>;
	};
	const audio = parsed.streams?.find((stream) => stream.codec_type === 'audio');
	if (!audio) throw new Error('audio_source_stream_missing');
	const durationSeconds = Number(parsed.format?.duration ?? audio.duration);
	const sampleRate = Number(audio.sample_rate);
	const channels = Number(audio.channels);
	if (
		!Number.isFinite(durationSeconds) ||
		durationSeconds <= 0 ||
		!Number.isFinite(sampleRate) ||
		sampleRate <= 0 ||
		!Number.isInteger(channels) ||
		channels < 1
	) {
		throw new Error('audio_source_probe_invalid');
	}
	const rawBitDepth = Number(audio.bits_per_raw_sample ?? audio.bits_per_sample ?? 0);
	return {
		durationSeconds,
		sampleRate,
		channels,
		codec: String(audio.codec_name ?? 'unknown'),
		bitDepth: Number.isFinite(rawBitDepth) && rawBitDepth > 0 ? rawBitDepth : 0
	};
}

function sha256File(path: string): string {
	const digest = createHash('sha256');
	const descriptor = openSync(path, 'r');
	const buffer = Buffer.allocUnsafe(1024 * 1024);
	try {
		for (;;) {
			const bytesRead = readSync(descriptor, buffer, 0, buffer.byteLength, null);
			if (bytesRead === 0) break;
			digest.update(buffer.subarray(0, bytesRead));
		}
	} finally {
		closeSync(descriptor);
	}
	return digest.digest('hex');
}

function assertContainedSource(sourcePath: string, sourceRoots: readonly string[]): string {
	if (!isAbsolute(sourcePath) || sourcePath.includes('\0')) {
		throw new Error('source_media_path_invalid');
	}
	const lexicalPath = resolve(sourcePath);
	const info = lstatSync(lexicalPath);
	if (!info.isFile() || info.isSymbolicLink()) {
		throw new Error('source_media_regular_file_required');
	}
	const realPath = realpathSync(lexicalPath);
	const contained = sourceRoots.some((root) => {
		const realRoot = realpathSync(resolve(root));
		const fromRoot = relative(realRoot, realPath);
		return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
	});
	if (!contained) throw new Error('source_media_outside_configured_roots');
	return realPath;
}

async function probeAudio(
	ffprobePath: string,
	path: string,
	timeoutMs: number
): Promise<AudioProbe> {
	const { stdout } = await runProcess(
		ffprobePath,
		[
			'-v',
			'error',
			'-select_streams',
			'a:0',
			'-show_streams',
			'-show_format',
			'-of',
			'json',
			path
		],
		timeoutMs
	);
	return parseAudioProbe(JSON.parse(stdout));
}

export async function custodyLocalAudioSource(input: {
	sourcePath: string;
	sourceRoots: readonly string[];
	artifactRoot: string;
	ffmpegPath: string;
	ffprobePath: string;
	timeoutMs: number;
	maxBytes?: number;
}): Promise<CustodiedAudioSource> {
	if (input.sourceRoots.length === 0) throw new Error('source_media_roots_not_configured');
	const sourcePath = assertContainedSource(input.sourcePath, input.sourceRoots);
	const originalFileName = basename(sourcePath);
	const extension = extname(originalFileName).toLowerCase();
	const sourceMediaType = audioMediaTypeForFileName(originalFileName);
	const maxBytes = input.maxBytes ?? DEFAULT_MAX_AUDIO_SOURCE_BYTES;
	const sourcesRoot = resolve(input.artifactRoot, 'audio-sources', 'sha256');
	const tempRoot = resolve(sourcesRoot, '.tmp');
	mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
	const tempPath = resolve(tempRoot, `${randomUUID()}.part`);
	const sourceFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
	const sourceDescriptor = openSync(sourcePath, sourceFlags);
	let destinationDescriptor: number | undefined;
	try {
		const before = fstatSync(sourceDescriptor);
		if (before.size <= 0 || before.size > maxBytes) throw new Error('source_media_size_invalid');
		destinationDescriptor = openSync(
			tempPath,
			constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
			0o600
		);
		const digest = createHash('sha256');
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let copied = 0;
		for (;;) {
			const bytesRead = readSync(sourceDescriptor, buffer, 0, buffer.byteLength, null);
			if (bytesRead === 0) break;
			copied += bytesRead;
			if (copied > maxBytes) throw new Error('source_media_size_invalid');
			digest.update(buffer.subarray(0, bytesRead));
			let written = 0;
			while (written < bytesRead) {
				written += writeSync(destinationDescriptor, buffer, written, bytesRead - written);
			}
		}
		fsyncSync(destinationDescriptor);
		closeSync(destinationDescriptor);
		destinationDescriptor = undefined;
		const after = fstatSync(sourceDescriptor);
		if (
			copied !== before.size ||
			after.size !== before.size ||
			after.mtimeMs !== before.mtimeMs ||
			after.ctimeMs !== before.ctimeMs
		) {
			throw new Error('source_media_changed_during_custody');
		}
		const sourceSha256 = digest.digest('hex');
		if (sha256File(tempPath) !== sourceSha256) {
			throw new Error('source_media_custody_verification_failed');
		}
		const destination = resolve(
			sourcesRoot,
			sourceSha256.slice(0, 2),
			`${sourceSha256}${extension}`
		);
		mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
		if (existsSync(destination)) {
			if (statSync(destination).size !== copied || sha256File(destination) !== sourceSha256) {
				throw new Error('source_media_cas_conflict');
			}
			rmSync(tempPath, { force: true });
		} else {
			renameSync(tempPath, destination);
			const directoryDescriptor = openSync(dirname(destination), constants.O_RDONLY);
			try {
				fsyncSync(directoryDescriptor);
			} finally {
				closeSync(directoryDescriptor);
			}
		}
		chmodSync(destination, 0o400);
		const probe = await probeAudio(input.ffprobePath, destination, input.timeoutMs);
		return {
			sourceSha256,
			sourceByteLength: copied,
			sourceMediaType,
			sourceFileName: originalFileName,
			privateLocator: destination,
			probe
		};
	} finally {
		if (destinationDescriptor !== undefined) closeSync(destinationDescriptor);
		closeSync(sourceDescriptor);
		rmSync(tempPath, { force: true });
	}
}
