import { randomUUID } from 'node:crypto';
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

import { createDefaultFinishingProfile } from '../../finishing/index.ts';
import {
	admitIntakeBatch,
	fixtureSourceSubmissionDigest,
	intakeSha256
} from '../../intake/batch.ts';
import type {
	FixtureSubmission,
	IntakeProvenance,
	SourceMediaType,
	WatchedFileSample
} from '../../intake/contracts.ts';
import { watchedFileKey, watchedPrompt } from '../../intake/watched-folder.ts';
import type { ControlPlaneStore, CustodiedSourceMedia } from '../local-sqlite/contracts.ts';
import { probeMedia, sha256File } from '../local-sqlite/node-media.ts';

const DEFAULT_MAX_SOURCE_BYTES = 512 * 1024 * 1024;

export interface WatchedSourceBinding {
	id: string;
	path: string;
	projectId: string;
	promptTemplate: string;
	briefRevision: number;
	durationSeconds: number;
	submittedBy: string;
	authorityDecisionId: string;
}

function mediaTypeForFileName(fileName: string): SourceMediaType {
	const extension = extname(fileName).toLowerCase();
	if (extension === '.mp4' || extension === '.m4v') return 'video/mp4';
	if (extension === '.mov') return 'video/quicktime';
	throw new Error('source_media_type_unsupported');
}

function assertContainedSource(sourcePath: string, sourceRoots: readonly string[]): string {
	if (!isAbsolute(sourcePath) || sourcePath.includes('\0')) {
		throw new Error('source_media_path_invalid');
	}
	const lexicalPath = resolve(sourcePath);
	const info = lstatSync(lexicalPath);
	if (!info.isFile() || info.isSymbolicLink())
		throw new Error('source_media_regular_file_required');
	const realPath = realpathSync(lexicalPath);
	const contained = sourceRoots.some((root) => {
		const realRoot = realpathSync(resolve(root));
		const fromRoot = relative(realRoot, realPath);
		return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
	});
	if (!contained) throw new Error('source_media_outside_configured_roots');
	return realPath;
}

function verifiedExistingCas(path: string, sha256: string, byteLength: number): boolean {
	return existsSync(path) && statSync(path).size === byteLength && sha256File(path) === sha256;
}

async function finalizeTempSourceMedia(input: {
	tempPath: string;
	sourcesRoot: string;
	originalFileName: string;
	sourceMediaType: SourceMediaType;
	byteLength: number;
	expectedSha256?: string;
	ffmpegPath: string;
	ffprobePath: string;
	timeoutMs: number;
}): Promise<CustodiedSourceMedia> {
	const sourceSha256 = sha256File(input.tempPath);
	if (input.expectedSha256 && sourceSha256 !== input.expectedSha256) {
		throw new Error('source_media_digest_mismatch');
	}
	const extension = input.sourceMediaType === 'video/quicktime' ? '.mov' : '.mp4';
	const destination = resolve(
		input.sourcesRoot,
		sourceSha256.slice(0, 2),
		`${sourceSha256}${extension}`
	);
	mkdirSync(dirname(destination), { recursive: true, mode: 0o700 });
	if (existsSync(destination)) {
		if (!verifiedExistingCas(destination, sourceSha256, input.byteLength)) {
			throw new Error('source_media_cas_conflict');
		}
		rmSync(input.tempPath, { force: true });
	} else {
		renameSync(input.tempPath, destination);
		const directoryDescriptor = openSync(dirname(destination), constants.O_RDONLY);
		try {
			fsyncSync(directoryDescriptor);
		} finally {
			closeSync(directoryDescriptor);
		}
	}
	chmodSync(destination, 0o400);
	if (!verifiedExistingCas(destination, sourceSha256, input.byteLength)) {
		throw new Error('source_media_custody_verification_failed');
	}
	const probe = await probeMedia(
		input.ffprobePath,
		input.ffmpegPath,
		destination,
		input.timeoutMs,
		false
	);
	return {
		sourceSha256,
		sourceByteLength: input.byteLength,
		sourceMediaType: input.sourceMediaType,
		sourceFileName: input.originalFileName,
		privateLocator: destination,
		probe
	};
}

export async function custodyLocalSourceMedia(input: {
	sourcePath: string;
	sourceRoots: readonly string[];
	artifactRoot: string;
	ffmpegPath: string;
	ffprobePath: string;
	timeoutMs: number;
	maxBytes?: number;
}): Promise<CustodiedSourceMedia> {
	if (input.sourceRoots.length === 0) throw new Error('source_media_roots_not_configured');
	const sourcePath = assertContainedSource(input.sourcePath, input.sourceRoots);
	const originalFileName = basename(sourcePath);
	const sourceMediaType = mediaTypeForFileName(originalFileName);
	const maxBytes = input.maxBytes ?? DEFAULT_MAX_SOURCE_BYTES;
	const sourcesRoot = resolve(input.artifactRoot, 'sources', 'sha256');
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
		const buffer = Buffer.allocUnsafe(1024 * 1024);
		let copied = 0;
		for (;;) {
			const bytesRead = readSync(sourceDescriptor, buffer, 0, buffer.byteLength, null);
			if (bytesRead === 0) break;
			copied += bytesRead;
			if (copied > maxBytes) throw new Error('source_media_size_invalid');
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
		return await finalizeTempSourceMedia({
			tempPath,
			sourcesRoot,
			originalFileName,
			sourceMediaType,
			byteLength: copied,
			ffmpegPath: input.ffmpegPath,
			ffprobePath: input.ffprobePath,
			timeoutMs: input.timeoutMs
		});
	} finally {
		if (destinationDescriptor !== undefined) closeSync(destinationDescriptor);
		closeSync(sourceDescriptor);
		rmSync(tempPath, { force: true });
	}
}

export async function custodyRemoteSourceMedia(input: {
	chunks: AsyncIterable<Uint8Array>;
	sourceFileName: string;
	artifactRoot: string;
	ffmpegPath: string;
	ffprobePath: string;
	timeoutMs: number;
	advertisedByteLength?: number;
	expectedSha256?: string;
	maxBytes?: number;
}): Promise<CustodiedSourceMedia> {
	if (
		!input.sourceFileName.trim() ||
		input.sourceFileName.includes('\0') ||
		basename(input.sourceFileName) !== input.sourceFileName
	) {
		throw new Error('source_media_file_name_invalid');
	}
	if (input.expectedSha256 && !/^[a-f0-9]{64}$/u.test(input.expectedSha256)) {
		throw new Error('source_media_digest_invalid');
	}
	const sourceMediaType = mediaTypeForFileName(input.sourceFileName);
	const maxBytes = input.maxBytes ?? DEFAULT_MAX_SOURCE_BYTES;
	if (
		input.advertisedByteLength !== undefined &&
		(!Number.isSafeInteger(input.advertisedByteLength) ||
			input.advertisedByteLength <= 0 ||
			input.advertisedByteLength > maxBytes)
	) {
		throw new Error('source_media_size_invalid');
	}
	const sourcesRoot = resolve(input.artifactRoot, 'sources', 'sha256');
	const tempRoot = resolve(sourcesRoot, '.tmp');
	mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
	const tempPath = resolve(tempRoot, `${randomUUID()}.part`);
	let destinationDescriptor: number | undefined;
	try {
		destinationDescriptor = openSync(
			tempPath,
			constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL,
			0o600
		);
		let copied = 0;
		for await (const chunk of input.chunks) {
			if (!(chunk instanceof Uint8Array)) throw new Error('source_media_stream_chunk_invalid');
			copied += chunk.byteLength;
			if (copied > maxBytes) throw new Error('source_media_size_invalid');
			let written = 0;
			while (written < chunk.byteLength) {
				written += writeSync(destinationDescriptor, chunk, written, chunk.byteLength - written);
			}
		}
		if (copied <= 0) throw new Error('source_media_size_invalid');
		if (input.advertisedByteLength !== undefined && copied !== input.advertisedByteLength) {
			throw new Error('source_media_length_mismatch');
		}
		fsyncSync(destinationDescriptor);
		closeSync(destinationDescriptor);
		destinationDescriptor = undefined;
		return await finalizeTempSourceMedia({
			tempPath,
			sourcesRoot,
			originalFileName: input.sourceFileName,
			sourceMediaType,
			byteLength: copied,
			...(input.expectedSha256 ? { expectedSha256: input.expectedSha256 } : {}),
			ffmpegPath: input.ffmpegPath,
			ffprobePath: input.ffprobePath,
			timeoutMs: input.timeoutMs
		});
	} finally {
		if (destinationDescriptor !== undefined) closeSync(destinationDescriptor);
		rmSync(tempPath, { force: true });
	}
}

export async function admitWatchedFolderSources(input: {
	store: ControlPlaneStore;
	binding: WatchedSourceBinding;
	samples: readonly WatchedFileSample[];
}): Promise<{ created: number; duplicate: number }> {
	const items = await Promise.all(
		input.samples.map(async (sample) => {
			const sourceMedia = await input.store.custodyLocalSourceMedia({
				sourcePath: resolve(input.binding.path, sample.name)
			});
			const sourceKey = watchedFileKey(input.binding.id, sample);
			const sourceDigest = await intakeSha256(sourceKey);
			const submission: FixtureSubmission = {
				mode: 'fixture',
				projectId: input.binding.projectId,
				briefRevision: input.binding.briefRevision,
				prompt: watchedPrompt(input.binding.promptTemplate, sample),
				output: {
					resolution: '1080p',
					aspectRatio: '16:9',
					durationSeconds: input.binding.durationSeconds
				},
				finishing: {
					...createDefaultFinishingProfile(),
					output: {
						...createDefaultFinishingProfile().output!,
						preset: 'landscape',
						normalizeAudio: true
					}
				},
				referencesRightsComplete: true,
				spendApproval: { approved: true, amountUsd: 0, currency: 'USD' }
			};
			const provenance: IntakeProvenance = {
				sourceSystem: 'watched-folder',
				externalId: `file-${sourceDigest.slice(0, 40)}`,
				idempotencyKey: `watch-${sourceDigest.slice(0, 40)}`,
				sourceUpdatedAt: new Date(sample.mtimeMs).toISOString(),
				title: sample.name,
				sourceSha256: sourceMedia.sourceSha256,
				sourceByteLength: sourceMedia.sourceByteLength,
				sourceMediaType: sourceMedia.sourceMediaType,
				sourceFileName: sourceMedia.sourceFileName
			};
			return {
				submission,
				provenance,
				sourceMedia,
				specDigest: await fixtureSourceSubmissionDigest(submission, sourceMedia)
			};
		})
	);
	const batchDigest = await intakeSha256(items.map((item) => item.provenance));
	const admitted = await admitIntakeBatch({
		batchId: `watch-${input.binding.id}-${batchDigest.slice(0, 32)}`,
		items,
		lookup: (jobId) => input.store.getFixtureGenerationJob(jobId),
		create: ({ jobId, provenance, lineage, index }) => {
			const item = items[index];
			if (!item) throw new Error('watched_folder_batch_index_invalid');
			return input.store.createFixtureGenerationJob({
				id: jobId,
				projectId: item.submission.projectId,
				briefRevision: item.submission.briefRevision,
				prompt: item.submission.prompt,
				resolution: item.submission.output.resolution,
				aspectRatio: item.submission.output.aspectRatio,
				durationSeconds: item.submission.output.durationSeconds,
				finishing: item.submission.finishing,
				intake: provenance,
				lineage,
				sourceMedia: item.sourceMedia,
				specDigest: item.specDigest,
				submittedBy: input.binding.submittedBy,
				authorityDecisionId: input.binding.authorityDecisionId
			});
		}
	});
	return {
		created: admitted.receipt.createdCount,
		duplicate: admitted.receipt.duplicateCount
	};
}
