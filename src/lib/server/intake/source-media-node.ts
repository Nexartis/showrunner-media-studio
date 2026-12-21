// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import {
	chmodSync,
	closeSync,
	constants,
	copyFileSync,
	existsSync,
	fstatSync,
	fsyncSync,
	linkSync,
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
import { assertMediaSpace, validMediaSize } from './media-size.ts';

/**
 * Classified source-media refusal. Carrying the HTTP status with the class
 * stops filesystem errors (ENOENT/EACCES) and ffprobe failures from surfacing
 * as an unclassified 500 at the intake routes.
 */
export class SourceMediaError extends Error {
	constructor(
		readonly errorClass: string,
		readonly status: number,
		message: string
	) {
		super(message);
		this.name = 'SourceMediaError';
	}
}

function classifySourceFsError(error: unknown): never {
	const code = (error as { code?: string } | null)?.code;
	if (code === 'ENOENT') {
		throw new SourceMediaError('source_media_missing', 404, 'The source media file does not exist');
	}
	if (code === 'EACCES' || code === 'EPERM') {
		throw new SourceMediaError(
			'source_media_unreadable',
			403,
			'The source media file is not readable'
		);
	}
	throw error;
}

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
	let info;
	try {
		info = lstatSync(lexicalPath);
	} catch (error) {
		classifySourceFsError(error);
	}
	if (!info.isFile() || info.isSymbolicLink())
		throw new Error('source_media_regular_file_required');
	let realPath: string;
	try {
		realPath = realpathSync(lexicalPath);
	} catch (error) {
		classifySourceFsError(error);
	}
	const contained = sourceRoots.some((root) => {
		let realRoot: string;
		try {
			realRoot = realpathSync(resolve(root));
		} catch (error) {
			classifySourceFsError(error);
		}
		const fromRoot = relative(realRoot, realPath);
		return fromRoot !== '..' && !fromRoot.startsWith(`..${sep}`) && !isAbsolute(fromRoot);
	});
	if (!contained) throw new Error('source_media_outside_configured_roots');
	return realPath;
}

/** Read-only source evidence used to bind authority BEFORE custody writes. */
export interface SourceMediaInspection {
	sourceSha256: string;
	sourceByteLength: number;
	sourceMediaType: SourceMediaType;
	sourceFileName: string;
}

function changedAfterAuthorization(): SourceMediaError {
	return new SourceMediaError(
		'source_media_changed_after_authorization',
		409,
		'The source media changed after authority evaluation; admit the exact current bytes again'
	);
}

/**
 * Inspect a contained source file WITHOUT writing anything.
 *
 * The JSON intake route authorizes on this evidence, then custody re-verifies
 * the same digest and size before promoting any bytes. That keeps authority
 * bound to the exact bytes the job will record instead of only the declared
 * submission metadata.
 */
export function inspectLocalSourceMedia(
	sourcePath: string,
	sourceRoots: readonly string[]
): SourceMediaInspection {
	if (sourceRoots.length === 0) throw new Error('source_media_roots_not_configured');
	const realPath = assertContainedSource(sourcePath, sourceRoots);
	const sourceFileName = basename(realPath);
	const sourceMediaType = mediaTypeForFileName(sourceFileName);
	const before = statSync(realPath);
	if (!before.isFile() || before.size <= 0) throw new Error('source_media_size_invalid');
	const sourceSha256 = sha256File(realPath);
	const after = statSync(realPath);
	if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
		throw new SourceMediaError(
			'source_media_changed_during_inspection',
			409,
			'The source media changed while its custody evidence was being read'
		);
	}
	return {
		sourceSha256,
		sourceByteLength: after.size,
		sourceMediaType,
		sourceFileName
	};
}

/**
 * Digest the streamed-upload authority resource binds to. It covers the file
 * name, the advertised byte length (when the client declared one) and the
 * client-declared content digest, so a denied or altered upload cannot be
 * replayed against a different body.
 */
export async function sourceStreamSubmissionDigest(input: {
	fileName: string;
	advertisedByteLength?: number;
	sha256: string;
}): Promise<string> {
	return intakeSha256({
		fileName: input.fileName,
		advertisedByteLength: input.advertisedByteLength,
		sha256: input.sha256
	});
}

export interface IncomingSourceAdmission {
	incomingPath: string | null;
	brandingReady: boolean;
	brandingErrorClass?: string;
	brandingErrorMessage?: string;
}

const INCOMING_STEM_MAX_LENGTH = 96;
const INCOMING_MAX_COLLISION_SUFFIX = 999;

function safeIncomingStem(fileName: string): string {
	const raw = basename(fileName);
	const extension = extname(raw);
	const withoutExtension = extension ? raw.slice(0, raw.length - extension.length) : raw;
	const sanitized = withoutExtension
		.replace(/[^A-Za-z0-9._-]+/gu, '_')
		.replace(/^[._-]+/u, '')
		.slice(0, INCOMING_STEM_MAX_LENGTH);
	return sanitized || 'source';
}

function incomingAdmissionFailure(error: unknown): IncomingSourceAdmission {
	const code = (error as { code?: string } | null)?.code;
	const unwritable =
		code === 'EACCES' ||
		code === 'EPERM' ||
		code === 'EROFS' ||
		code === 'ENOTDIR' ||
		code === 'EEXIST' ||
		code === 'ENOSPC';
	return {
		incomingPath: null,
		brandingReady: false,
		brandingErrorClass: unwritable
			? 'branding_incoming_root_unwritable'
			: 'branding_incoming_link_failed',
		brandingErrorMessage: unwritable
			? 'The Branding Review incoming root is not writable, so the source cannot appear for review'
			: 'The custodied source could not be linked into the Branding Review incoming root'
	};
}

/**
 * Make a custodied source visible to Branding Review. Custody writes into the
 * content-addressed store; Branding scans the incoming root, so the CAS file is
 * hard-linked there under a safe basename (collision -> deterministic suffix).
 *
 * Never a silent skip: an unwritable or unusable incoming root returns
 * `brandingReady: false` with a named class so the operator sees the break.
 */
export function admitSourceMediaToIncoming(input: {
	sourceMedia: CustodiedSourceMedia;
	incomingRoot: string;
}): IncomingSourceAdmission {
	const extension = input.sourceMedia.sourceMediaType === 'video/quicktime' ? '.mov' : '.mp4';
	const stem = safeIncomingStem(input.sourceMedia.sourceFileName);
	let root: string;
	try {
		root = resolve(input.incomingRoot);
		mkdirSync(root, { recursive: true, mode: 0o700 });
	} catch (error) {
		return incomingAdmissionFailure(error);
	}
	// `linkSync` follows a symlinked locator, which would publish bytes outside
	// the custody store under an admitted name. The locator must itself be the
	// regular CAS file custody produced.
	let locatorInfo;
	try {
		locatorInfo = lstatSync(input.sourceMedia.privateLocator);
	} catch (error) {
		return incomingAdmissionFailure(error);
	}
	if (!locatorInfo.isFile() || locatorInfo.isSymbolicLink()) {
		throw new SourceMediaError(
			'source_media_regular_file_required',
			400,
			'The custodied source locator must be a regular file, never a symlink'
		);
	}
	for (let suffix = 1; suffix <= INCOMING_MAX_COLLISION_SUFFIX; suffix += 1) {
		const name = suffix === 1 ? `${stem}${extension}` : `${stem}-${suffix}${extension}`;
		const candidate = resolve(root, name);
		if (existsSync(candidate)) {
			if (
				statSync(candidate).size === input.sourceMedia.sourceByteLength &&
				sha256File(candidate) === input.sourceMedia.sourceSha256
			) {
				return { incomingPath: candidate, brandingReady: true };
			}
			continue;
		}
		try {
			linkSync(input.sourceMedia.privateLocator, candidate);
		} catch (error) {
			const code = (error as { code?: string } | null)?.code;
			if (code === 'EEXIST') continue;
			if (code !== 'EXDEV' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EPERM')
				return incomingAdmissionFailure(error);
			try {
				copyFileSync(input.sourceMedia.privateLocator, candidate, constants.COPYFILE_EXCL);
			} catch (copyError) {
				if ((copyError as { code?: string } | null)?.code === 'EEXIST') continue;
				return incomingAdmissionFailure(copyError);
			}
			chmodSync(candidate, 0o400);
			if (
				statSync(candidate).size !== input.sourceMedia.sourceByteLength ||
				sha256File(candidate) !== input.sourceMedia.sourceSha256
			) {
				rmSync(candidate, { force: true });
				return {
					incomingPath: null,
					brandingReady: false,
					brandingErrorClass: 'branding_incoming_verification_failed',
					brandingErrorMessage:
						'The copied source did not verify against its custody digest and was removed'
				};
			}
			return { incomingPath: candidate, brandingReady: true };
		}
		// A hard link is only proof if the linked path is a regular file with the
		// admitted size and digest. Anything else is removed and refused.
		const linked = (() => {
			try {
				const linkedInfo = lstatSync(candidate);
				return (
					linkedInfo.isFile() &&
					linkedInfo.size === input.sourceMedia.sourceByteLength &&
					sha256File(candidate) === input.sourceMedia.sourceSha256
				);
			} catch {
				return false;
			}
		})();
		if (!linked) {
			rmSync(candidate, { force: true });
			throw new SourceMediaError(
				'source_media_custody_link_verification_failed',
				409,
				'The linked source did not verify against its custody digest and was removed'
			);
		}
		return { incomingPath: candidate, brandingReady: true };
	}
	return {
		incomingPath: null,
		brandingReady: false,
		brandingErrorClass: 'branding_incoming_namespace_exhausted',
		brandingErrorMessage:
			'No unique safe file name was available in the Branding Review incoming root'
	};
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
	// Probe the staged bytes BEFORE promotion: a failed ffprobe must never leave
	// a content-addressed file behind that no job evidence points at.
	let probe: Awaited<ReturnType<typeof probeMedia>>;
	try {
		probe = await probeMedia(
			input.ffprobePath,
			input.ffmpegPath,
			input.tempPath,
			input.timeoutMs,
			false
		);
	} catch {
		throw new SourceMediaError(
			'source_media_probe_failed',
			422,
			'The source media could not be probed as a supported video'
		);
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
	/** Digest authorized before custody; a mismatch means the file drifted. */
	expectedSha256?: string;
	/** Byte length authorized before custody; a mismatch means the file drifted. */
	expectedByteLength?: number;
}): Promise<CustodiedSourceMedia> {
	if (input.sourceRoots.length === 0) throw new Error('source_media_roots_not_configured');
	const sourcePath = assertContainedSource(input.sourcePath, input.sourceRoots);
	const originalFileName = basename(sourcePath);
	const sourceMediaType = mediaTypeForFileName(originalFileName);
	const sourcesRoot = resolve(input.artifactRoot, 'sources', 'sha256');
	const tempRoot = resolve(sourcesRoot, '.tmp');
	mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
	const tempPath = resolve(tempRoot, `${randomUUID()}.part`);
	const sourceFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
	let sourceDescriptor: number;
	try {
		sourceDescriptor = openSync(sourcePath, sourceFlags);
	} catch (error) {
		classifySourceFsError(error);
	}
	let destinationDescriptor: number | undefined;
	try {
		const before = fstatSync(sourceDescriptor);
		if (!validMediaSize(before.size, input.maxBytes)) throw new Error('source_media_size_invalid');
		assertMediaSpace(tempRoot, before.size);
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
			if (copied > before.size) throw new Error('source_media_changed_during_custody');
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
		// Re-verify the exact evidence authority evaluated. A concurrent edit
		// between inspection and custody must refuse, never bind a job to bytes
		// the operator never authorized.
		if (input.expectedByteLength !== undefined && copied !== input.expectedByteLength) {
			throw changedAfterAuthorization();
		}
		if (input.expectedSha256 !== undefined && sha256File(tempPath) !== input.expectedSha256) {
			throw changedAfterAuthorization();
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
	if (
		input.advertisedByteLength !== undefined &&
		!validMediaSize(input.advertisedByteLength, input.maxBytes)
	) {
		throw new Error('source_media_size_invalid');
	}
	const sourcesRoot = resolve(input.artifactRoot, 'sources', 'sha256');
	const tempRoot = resolve(sourcesRoot, '.tmp');
	mkdirSync(tempRoot, { recursive: true, mode: 0o700 });
	assertMediaSpace(tempRoot, input.advertisedByteLength);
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
			if (chunk.byteLength === 0) continue;
			copied += chunk.byteLength;
			if (!validMediaSize(copied, input.maxBytes)) throw new Error('source_media_size_invalid');
			if (input.advertisedByteLength !== undefined && copied > input.advertisedByteLength)
				throw new Error('source_media_length_mismatch');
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
