// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import { ricDiskSource } from '../ric-disk-source.ts';
import {
	assertDeliverableSplitSheet,
	compileRegistrySharesFile,
	type DjSetsRegistrySharesFile
} from '../../dj-mix/split-sheet-export.ts';
import type { DeliverableSplitSheet } from '../../dj-mix/split-sheet-export.ts';
import { transferReceiptSchema, type DeliveryPort, type SubmitRequest, type TransferReceipt, type UploadTicket } from './contracts.ts';
import { DeliveryPortError, createDeliveryPort, DELIVERY_ENV_NAMES } from './port.ts';
import {
	deliverySplitSignature,
	ensureVideoBinding,
	type DeliveryVideoBindingResult
} from './did-gate.ts';
import type { VideoDidRefusalCode } from '../../did/video-did-binding.ts';

/**
 * DJ Sets -> Showrunner delivery lane.
 *
 * This is the single seam the DJ Sets finalize step uses. The artifact bytes,
 * the split sheet and the Registry integer shares travel as ONE idempotent
 * delivery: the idempotency key is derived from (project, revision, artifact
 * digest), so a retried upload can never duplicate a Showrunner receipt.
 *
 * When the service credential is not provisioned the port refuses loudly with
 * `showrunner_transfer_unconfigured`; nothing here ever fakes a ticket.
 */

export const DJ_SETS_UPLOAD_IDEMPOTENCY_PREFIX = 'dj-sets-upload';
export const DJ_SETS_ARTIFACT_CONTENT_TYPE = 'video/mp4';
const SINGLE_PUT_CHUNK_BYTES = 4 * 1024 * 1024;

export interface DeliveryDiskSource {
	readonly size: number;
	slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

function diskSourceStream(
	source: DeliveryDiskSource,
	chunkBytes = SINGLE_PUT_CHUNK_BYTES
): ReadableStream<Uint8Array> {
	let offset = 0;
	return new ReadableStream<Uint8Array>({
		async pull(controller) {
			if (offset >= source.size) {
				controller.close();
				return;
			}
			const end = Math.min(offset + chunkBytes, source.size);
			try {
				const chunk = new Uint8Array(await source.slice(offset, end).arrayBuffer());
				offset = end;
				controller.enqueue(chunk);
				if (offset >= source.size) controller.close();
			} catch (error) {
				controller.error(
					error instanceof DjSetsDeliveryError
						? error
						: new DjSetsDeliveryError(
								'dj_sets_delivery_artifact_digest_mismatch',
								error instanceof Error
									? error.message
									: 'The artifact changed while streaming the upload'
							)
				);
			}
		}
	});
}

export type DjSetsDeliveryErrorCode =
	| 'dj_sets_delivery_artifact_missing'
	| 'dj_sets_delivery_artifact_digest_mismatch'
	| 'dj_sets_delivery_upload_failed'
	| VideoDidRefusalCode;

export class DjSetsDeliveryError extends Error {
	readonly code: DjSetsDeliveryErrorCode;
	readonly status: number;
	/** The Showrunner's classified refusal code, when the server named one. */
	readonly remoteCode?: string;

	constructor(code: DjSetsDeliveryErrorCode, message: string, status = 422, remoteCode?: string) {
		super(`${message} (${code})`);
		this.name = 'DjSetsDeliveryError';
		this.code = code;
		this.status = status;
		if (remoteCode) this.remoteCode = remoteCode;
	}
}

async function remoteRefusalCode(response: Response): Promise<string | undefined> {
	try {
		const payload = (await response.clone().json()) as { code?: unknown; error?: unknown };
		const candidate =
			typeof payload?.code === 'string'
				? payload.code
				: typeof payload?.error === 'string'
					? payload.error
					: undefined;
		return candidate && /^[a-z0-9_]+$/u.test(candidate) ? candidate : undefined;
	} catch {
		return undefined;
	}
}

export interface DjSetsDeliveryArtifact {
	path: string;
	sha256: string;
	bytes: number;
}

const measuredFiles = new WeakMap<DjSetsDeliveryArtifact, Awaited<ReturnType<typeof lstat>>>();

export interface DjSetsDeliveryOptions {
	env: Record<string, string | undefined>;
	artifactPath: string;
	projectId: string;
	revision: number;
	splitSheet: DeliverableSplitSheet;
	artifactSha256?: string;
	/** Label carried into the video DID binding (draft branding). */
	label?: string;
	/** Registry identities, when known; the binding is `pending` without both. */
	contentDid?: string | null;
	creatorDid?: string | null;
	mediaDid?: string | null;
	/** Source/analysis digests the artifact was composed from. */
	sourceSha256s?: string[];
	/** Showrunner show playlist the compilation becomes the wheel of. */
	playlistId?: string;
	/** Defaults to the artifact's own directory. */
	artifactRoot?: string;
	/** Injected for tests; the live lane always builds the real port. */
	port?: DeliveryPort;
	/** Test seam: a fake port can skip the browser-side byte transfer. */
	transferBytes?: boolean;
	now?: () => Date;
}

export interface DjSetsDeliveryResult {
	idempotencyKey: string;
	ticket: UploadTicket;
	upload: { status: 'uploaded' | 'skipped'; httpStatus?: number };
	receipt: TransferReceipt | null;
	splitSheet: DeliverableSplitSheet;
	registryShares: DjSetsRegistrySharesFile;
	artifact: DjSetsDeliveryArtifact;
	didBinding: DeliveryVideoBindingResult;
}

/** Deterministic, retry-safe upload key: same project+revision+bytes => same key. */
export function djSetsUploadIdempotencyKey(input: {
	projectId: string;
	revision: number;
	artifactSha256: string;
}): string {
	return [
		DJ_SETS_UPLOAD_IDEMPOTENCY_PREFIX,
		input.projectId,
		`r${input.revision}`,
		input.artifactSha256.slice(0, 16)
	].join(':');
}

/** Digest the exact delivery artifact (regular file, no symlink). */
export async function digestDeliveryArtifact(path: string): Promise<DjSetsDeliveryArtifact> {
	let info: Awaited<ReturnType<typeof lstat>>;
	try {
		info = await lstat(path);
	} catch {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_missing',
			'The rendered artifact is missing from disk'
		);
	}
	if (!info.isFile() || info.isSymbolicLink()) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_missing',
			'The delivery artifact must be a regular file'
		);
	}
	const hash = createHash('sha256');
	let bytesRead = 0;
	for await (const chunk of createReadStream(path)) {
		hash.update(chunk as Buffer);
		bytesRead += (chunk as Buffer).length;
	}
	const after = await lstat(path);
	if (
		bytesRead !== info.size ||
		after.size !== info.size ||
		after.ino !== info.ino ||
		after.dev !== info.dev ||
		after.mtimeMs !== info.mtimeMs ||
		after.ctimeMs !== info.ctimeMs
	) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			'The artifact changed while its delivery digest was being measured'
		);
	}
	const artifact = { path, sha256: hash.digest('hex'), bytes: info.size };
	measuredFiles.set(artifact, after);
	return artifact;
}

function isReceiptNotFound(error: unknown): boolean {
	return (
		error instanceof DeliveryPortError &&
		(error.code === 'showrunner_transfer_receipt_not_found' ||
			(error.code === 'showrunner_transfer_request_failed' && error.details.status === 404))
	);
}

async function pollQuietly(
	port: DeliveryPort,
	idempotencyKey: string
): Promise<TransferReceipt | null> {
	try {
		return await port.poll({ idempotencyKey });
	} catch (error) {
		if (isReceiptNotFound(error)) return null;
		throw error;
	}
}

function assertArtifactReceipt(
	receipt: TransferReceipt | null,
	artifact: DjSetsDeliveryArtifact,
	requireIdentity = false
): void {
	if (!receipt) return;
	if (
		(receipt.artifactSha256 !== undefined && receipt.artifactSha256 !== artifact.sha256) ||
		(receipt.bytes !== undefined && receipt.bytes !== artifact.bytes) ||
		(requireIdentity && (receipt.artifactSha256 !== artifact.sha256 || receipt.bytes !== artifact.bytes))
	) {
		throw new DeliveryPortError(
			'showrunner_transfer_invalid_response',
			'Showrunner returned a receipt for different or unverified artifact bytes'
		);
	}
}

export async function transferDeliverySource(
	fetchImpl: typeof fetch,
	ticket: UploadTicket,
	artifact: DjSetsDeliveryArtifact,
	source: DeliveryDiskSource,
	env: Record<string, string | undefined>
): Promise<number> {
	const capHeaders: Record<string, string> = ticket.uploadToken
		? { 'x-upload-token': ticket.uploadToken }
		: {};
	const receiver = env.SHOWRUNNER_BASE_URL?.trim();
	const serviceToken = env.SHOWRUNNER_SERVICE_TOKEN?.trim();
	if (receiver && serviceToken && new URL(ticket.targetUrl).origin === new URL(receiver).origin) {
		capHeaders.authorization = `Bearer ${serviceToken}`;
	}
	const uploadPlan = ticket.uploadPlan;
	if (source.size !== artifact.bytes) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			'The artifact changed size between digest and upload'
		);
	}
	if (uploadPlan && uploadPlan.strategy === 'multipart') {
		if (
			!Number.isSafeInteger(uploadPlan.partSize) ||
			uploadPlan.partSize <= 0 ||
			uploadPlan.partSize > 64 * 1024 * 1024 ||
			uploadPlan.partCount !== Math.ceil(source.size / uploadPlan.partSize)
		) {
			throw new DjSetsDeliveryError(
				'dj_sets_delivery_upload_failed',
				'Showrunner returned an invalid multipart plan (expected complete coverage with parts up to 64 MiB)',
				502
			);
		}
		let lastStatus = 0;
		for (let index = 0; index < uploadPlan.partCount; index += 1) {
			const start = index * uploadPlan.partSize;
			const end = Math.min(start + uploadPlan.partSize, source.size);
			let partBuffer: ArrayBuffer;
			try {
				partBuffer = await source.slice(start, end).arrayBuffer();
			} catch (error) {
				if (error instanceof DjSetsDeliveryError) throw error;
				throw new DjSetsDeliveryError(
					'dj_sets_delivery_artifact_digest_mismatch',
					error instanceof Error
						? error.message
						: 'The artifact changed while reading an upload part'
				);
			}
			const partSha256 = createHash('sha256').update(new Uint8Array(partBuffer)).digest('hex');
			const partUrl = new URL(ticket.targetUrl);
			partUrl.searchParams.set('part', String(index + 1));
			const response = await fetchImpl(partUrl.toString(), {
				method: 'PUT',
				redirect: 'error',
				headers: {
					...capHeaders,
					'content-type': 'application/octet-stream',
					'x-part-sha256': partSha256
				},
				body: new Blob([partBuffer])
			});
			if (!response.ok) {
				const remoteCode = await remoteRefusalCode(response);
				throw new DjSetsDeliveryError(
					'dj_sets_delivery_upload_failed',
					`Showrunner rejected part ${index + 1}/${uploadPlan.partCount} with HTTP ${response.status}${
						remoteCode ? ` (${remoteCode})` : ''
					}`,
					502,
					remoteCode
				);
			}
			lastStatus = response.status;
			const receipt = transferReceiptSchema.safeParse(
				await response
					.clone()
					.json()
					.catch(() => null)
			);
			if (
				receipt.success &&
				receipt.data.kind === 'upload' &&
				receipt.data.stage &&
				receipt.data.stage !== 'ticketed'
			) {
				if (receipt.data.idempotencyKey !== ticket.idempotencyKey) {
					throw new DeliveryPortError(
						'showrunner_transfer_invalid_response',
						'Showrunner returned custody for another delivery request'
					);
				}
				assertArtifactReceipt(receipt.data, artifact, true);
				return lastStatus;
			}
		}
		return lastStatus;
	}

	const response = await fetchImpl(ticket.targetUrl, {
		method: 'PUT',
		redirect: 'error',
		headers: {
			...capHeaders,
			'content-type': DJ_SETS_ARTIFACT_CONTENT_TYPE,
			'content-length': String(source.size)
		},
		body: diskSourceStream(source),
		duplex: 'half'
	} as RequestInit);
	if (!response.ok) {
		const remoteCode = await remoteRefusalCode(response);
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_upload_failed',
			`Showrunner rejected the artifact upload with HTTP ${response.status}${
				remoteCode ? ` (${remoteCode})` : ''
			}`,
			502,
			remoteCode
		);
	}
	return response.status;
}

async function uploadBytes(
	fetchImpl: typeof fetch,
	ticket: UploadTicket,
	artifact: DjSetsDeliveryArtifact,
	env: Record<string, string | undefined>
): Promise<number> {
	const measured = measuredFiles.get(artifact);
	let current: Awaited<ReturnType<typeof lstat>>;
	try {
		current = await lstat(artifact.path);
	} catch {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			'The artifact changed after hashing and before its upload'
		);
	}
	if (
		!measured ||
		!current.isFile() ||
		current.isSymbolicLink() ||
		current.size !== measured.size ||
		current.ino !== measured.ino ||
		current.dev !== measured.dev ||
		current.mtimeMs !== measured.mtimeMs ||
		current.ctimeMs !== measured.ctimeMs
	) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			'The artifact changed after hashing and before its upload'
		);
	}
	let source: ReturnType<typeof ricDiskSource>;
	try {
		source = ricDiskSource(
			artifact.path,
			basename(artifact.path),
			DJ_SETS_ARTIFACT_CONTENT_TYPE,
			artifact.sha256,
			{
				dev: measured.dev,
				ino: measured.ino,
				size: measured.size,
				mtimeMs: measured.mtimeMs,
				ctimeMs: measured.ctimeMs
			}
		);
	} catch (error) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			error instanceof Error
				? error.message
				: 'The artifact changed after hashing and before its upload'
		);
	}
	return transferDeliverySource(fetchImpl, ticket, artifact, source, env);
}

/**
 * Deliver one finished DJ Set to Showrunner.
 *
 * Refusal order is deliberate: an unresolved split sheet refuses BEFORE any
 * network call, then a missing or mutated artifact refuses, and only then is
 * the delivery port consulted (which itself refuses when credentials are not
 * provisioned).
 */
export async function deliverDjSet(options: DjSetsDeliveryOptions): Promise<DjSetsDeliveryResult> {
	assertDeliverableSplitSheet(options.splitSheet);
	const artifact = await digestDeliveryArtifact(options.artifactPath);
	if (options.artifactSha256 !== undefined && options.artifactSha256 !== artifact.sha256) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			'The artifact on disk no longer matches the rendered digest'
		);
	}

	// The DID binding gate runs before any network call: the bytes on disk, the
	// split sheet and the draft revision must all describe ONE video.
	const didBinding = await ensureVideoBinding({
		artifactPath: options.artifactPath,
		artifactSha256: artifact.sha256,
		projectId: options.projectId,
		revision: options.revision,
		splitSheet: options.splitSheet,
		...(options.label === undefined ? {} : { label: options.label }),
		...(options.contentDid === undefined ? {} : { contentDid: options.contentDid }),
		...(options.creatorDid === undefined ? {} : { creatorDid: options.creatorDid }),
		...(options.mediaDid === undefined ? {} : { mediaDid: options.mediaDid }),
		...(options.sourceSha256s === undefined ? {} : { sourceSha256s: options.sourceSha256s }),
		...(options.artifactRoot === undefined ? {} : { artifactRoot: options.artifactRoot }),
		...(options.now === undefined ? {} : { now: options.now })
	});

	const port =
		options.port ??
		createDeliveryPort({
			env: options.env
		});
	const idempotencyKey = djSetsUploadIdempotencyKey({
		projectId: options.projectId,
		revision: options.revision,
		artifactSha256: artifact.sha256
	});
	const ticket = await port.requestUpload({
		idempotencyKey,
		draftDid: `dj-sets:${options.projectId}:r${options.revision}`,
		filename: basename(artifact.path),
		contentType: DJ_SETS_ARTIFACT_CONTENT_TYPE,
		bytes: artifact.bytes,
		sha256: artifact.sha256,
		...(options.playlistId === undefined ? {} : { playlistId: options.playlistId }),
		splitSheet: options.splitSheet,
		splitSheetSignature: deliverySplitSignature(options.splitSheet)
	});

	// Validate durable custody before retransmitting a wheel on retry. The ticket
	// request above still checks the playlist and split-sheet identity remotely.
	let receipt = await pollQuietly(port, idempotencyKey);
	assertArtifactReceipt(receipt, artifact);
	const alreadyQueued =
		receipt?.artifactSha256 === artifact.sha256 &&
		receipt.bytes === artifact.bytes &&
		['encode_queued', 'encoding', 'encode_ready', 'submitted'].includes(receipt.stage ?? '');
	let upload: DjSetsDeliveryResult['upload'] = { status: 'skipped' };
	if (options.transferBytes !== false && !alreadyQueued) {
		const runtimeFetch =
			typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined;
		if (!runtimeFetch) {
			throw new DeliveryPortError(
				'showrunner_transfer_transport_unavailable',
				'No fetch implementation is available to upload the artifact'
			);
		}
		upload = {
			status: 'uploaded',
			httpStatus: await uploadBytes(runtimeFetch, ticket, artifact, options.env)
		};
		receipt = await pollQuietly(port, idempotencyKey);
		assertArtifactReceipt(receipt, artifact, true);
	}

	return {
		idempotencyKey,
		ticket,
		upload,
		receipt,
		splitSheet: options.splitSheet,
		registryShares: compileRegistrySharesFile(options.splitSheet),
		artifact,
		didBinding
	};
}

/** Durable receipt lookup for a delivery the operator can retry safely. */
export async function lookupDjSetsDeliveryReceipt(options: {
	env: Record<string, string | undefined>;
	lookup: { idempotencyKey?: string; receiptId?: string };
	port?: DeliveryPort;
}): Promise<TransferReceipt> {
	const port = options.port ?? createDeliveryPort({ env: options.env });
	return port.receipt(options.lookup);
}

/** The environment names the delivery lane needs, for refusal messages. */
export function missingDeliveryEnv(
	env: Record<string, string | undefined>
): readonly (typeof DELIVERY_ENV_NAMES)[number][] {
	return DELIVERY_ENV_NAMES.filter((name) => {
		const value = env[name];
		return typeof value !== 'string' || value.trim().length === 0;
	});
}

export interface DjSetsSubmitOptions {
	env: Record<string, string | undefined>;
	artifactPath: string;
	artifactSha256?: string;
	projectId: string;
	revision: number;
	/** Showrunner show playlist that already carries the encoded wheel. */
	playlistId: string;
	/** Target broadcaster channel; the Showrunner deployment default when omitted. */
	channelId?: string;
	splitSheet: DeliverableSplitSheet;
	artifactRoot?: string;
	port?: DeliveryPort;
	now?: () => Date;
}

export interface DjSetsSubmitResult {
	idempotencyKey: string;
	receipt: TransferReceipt;
	artifact: DjSetsDeliveryArtifact;
	didBinding: DeliveryVideoBindingResult;
}

/**
 * Submit an ALREADY DELIVERED DJ Set to the broadcaster.
 *
 * The submit is the third hop of one delivery: `deliverDjSet` uploads the
 * artifact and the Showrunner queues the encode; this verb publishes the ready
 * show wheel to the broadcaster's channel. The idempotency key is recomputed
 * from the same (project, revision, artifact digest) tuple, so submit can never
 * target bytes other than the ones that were delivered. The DID gate and the
 * balanced split sheet are re-verified before the network call.
 */
export async function submitDjSetToBroadcaster(
	options: DjSetsSubmitOptions
): Promise<DjSetsSubmitResult> {
	assertDeliverableSplitSheet(options.splitSheet);
	const artifact = await digestDeliveryArtifact(options.artifactPath);
	if (options.artifactSha256 !== undefined && options.artifactSha256 !== artifact.sha256) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_artifact_digest_mismatch',
			'The artifact on disk no longer matches the delivered digest'
		);
	}
	const didBinding = await ensureVideoBinding({
		artifactPath: options.artifactPath,
		artifactSha256: artifact.sha256,
		projectId: options.projectId,
		revision: options.revision,
		splitSheet: options.splitSheet,
		...(options.artifactRoot === undefined ? {} : { artifactRoot: options.artifactRoot }),
		...(options.now === undefined ? {} : { now: options.now })
	});
	const port = options.port ?? createDeliveryPort({ env: options.env });
	const idempotencyKey = djSetsUploadIdempotencyKey({
		projectId: options.projectId,
		revision: options.revision,
		artifactSha256: artifact.sha256
	});
	const request: SubmitRequest = {
		idempotencyKey,
		playlistId: options.playlistId,
		...(options.channelId === undefined ? {} : { channelId: options.channelId })
	};
	const receipt = await port.submit(request);
	assertArtifactReceipt(receipt, artifact, true);
	if (options.channelId !== undefined && receipt.submission?.channelId !== options.channelId) {
		throw new DeliveryPortError(
			'showrunner_transfer_invalid_response',
			'Showrunner returned a submission for a different broadcaster channel'
		);
	}
	return { idempotencyKey, receipt, artifact, didBinding };
}
