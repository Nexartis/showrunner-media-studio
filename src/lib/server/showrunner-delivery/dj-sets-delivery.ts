// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import { createReadStream, openAsBlob } from 'node:fs';
import { lstat } from 'node:fs/promises';
import { basename } from 'node:path';
import {
	assertDeliverableSplitSheet,
	compileRegistrySharesFile,
	type DjSetsRegistrySharesFile
} from '../../dj-mix/split-sheet-export.ts';
import type { DeliverableSplitSheet } from '../../dj-mix/split-sheet-export.ts';
import type { DeliveryPort, TransferReceipt, UploadTicket } from './contracts.ts';
import { DeliveryPortError, createDeliveryPort, DELIVERY_ENV_NAMES } from './port.ts';
import { ensureVideoBinding, type DeliveryVideoBindingResult } from './did-gate.ts';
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

export type DjSetsDeliveryErrorCode =
	| 'dj_sets_delivery_artifact_missing'
	| 'dj_sets_delivery_artifact_digest_mismatch'
	| 'dj_sets_delivery_upload_failed'
	| VideoDidRefusalCode;

export class DjSetsDeliveryError extends Error {
	readonly code: DjSetsDeliveryErrorCode;
	readonly status: number;

	constructor(code: DjSetsDeliveryErrorCode, message: string, status = 422) {
		super(`${message} (${code})`);
		this.name = 'DjSetsDeliveryError';
		this.code = code;
		this.status = status;
	}
}

export interface DjSetsDeliveryArtifact {
	path: string;
	sha256: string;
	bytes: number;
}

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

async function digestArtifact(path: string): Promise<DjSetsDeliveryArtifact> {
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
	for await (const chunk of createReadStream(path)) hash.update(chunk as Buffer);
	return { path, sha256: hash.digest('hex'), bytes: info.size };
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

async function uploadBytes(
	fetchImpl: typeof fetch,
	ticket: UploadTicket,
	artifact: DjSetsDeliveryArtifact
): Promise<number> {
	const body = await openAsBlob(artifact.path, { type: DJ_SETS_ARTIFACT_CONTENT_TYPE });
	const response = await fetchImpl(ticket.targetUrl, {
		method: 'PUT',
		headers: { 'content-type': DJ_SETS_ARTIFACT_CONTENT_TYPE },
		body
	});
	if (!response.ok) {
		throw new DjSetsDeliveryError(
			'dj_sets_delivery_upload_failed',
			`Showrunner rejected the artifact upload with HTTP ${response.status}`,
			502
		);
	}
	return response.status;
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
	const artifact = await digestArtifact(options.artifactPath);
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
		sha256: artifact.sha256
	});

	let upload: DjSetsDeliveryResult['upload'] = { status: 'skipped' };
	if (options.transferBytes !== false) {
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
			httpStatus: await uploadBytes(runtimeFetch, ticket, artifact)
		};
	}

	return {
		idempotencyKey,
		ticket,
		upload,
		receipt: await pollQuietly(port, idempotencyKey),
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
