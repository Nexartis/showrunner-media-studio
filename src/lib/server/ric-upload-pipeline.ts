// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import { createHash, randomUUID } from 'node:crypto';
import { areWebvhDidsEquivalent, isCanonicalContentDid, isCanonicalMediaDid } from '../did/ocme-did';
import { parseRetryAfterMs } from './resilience';
import type {
	PipelineProgressEvent,
	PipelineResult,
	PublishMetadata,
	PublishResponse,
	UploadMetadata,
	UploadPipelineConfig
} from '../platform/contracts/ric-types';

interface UploadSource {
	readonly size: number;
	readonly name: string;
	readonly type: string;
	readonly expectedSha256?: string;
	slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

const MB = 1024 * 1024;
const GB = 1024 * MB;
const R2_MIN_PART_SIZE_BYTES = 5 * MB;
const R2_MAX_PART_SIZE_BYTES = 5 * GB;
const R2_MULTIPART_MAX_PARTS = 10_000;
const PRESIGNED_REFRESH_AGE_MS = 6_900_000;
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
const DEFAULT_PART_TIMEOUT_MS = 180_000;
const DEFAULT_FINALIZE_POLL_BASE_TIMEOUT_MS = 90 * 60_000;
const FINALIZE_POLL_EXTRA_MS_PER_GIB = 20 * 60_000;
const MAX_FINALIZE_POLL_TIMEOUT_MS = 4 * 60 * 60_000;
const DEFAULT_FINALIZE_POLL_INTERVAL_MS = 2_000;
const MAX_FINALIZE_POLL_INTERVAL_MS = 30_000;
const MAX_RETRY_AFTER_MS = 60_000;

function computeDefaultFinalizePollTimeoutMs(fileSizeBytes: number): number {
	const extraGib = Math.max(0, Math.ceil((Math.max(0, fileSizeBytes) - GB) / GB));
	return Math.min(
		MAX_FINALIZE_POLL_TIMEOUT_MS,
		DEFAULT_FINALIZE_POLL_BASE_TIMEOUT_MS + extraGib * FINALIZE_POLL_EXTRA_MS_PER_GIB
	);
}

interface FinalizePayloadData {
	contentDid?: string;
	draftId?: string;
	mediaDid?: string;
	storageKey?: string;
	status?: string;
	finalizeJobId?: string;
	pollPath?: string;
	jobId?: string;
	pollUrl?: string;
}

interface RicGatewayEnvelope<T = unknown> {
	success: boolean;
	data?: T;
	error?: string;
	message?: string;
	enrollUrl?: string;
	requestId?: string;
}

export class RicHttpError extends Error {
	readonly statusCode: number;
	readonly requestId?: string;
	readonly code?: string;
	readonly enrollUrl?: string;
	readonly retryAfterMs?: number;

	constructor(
		message: string,
		statusCode: number,
		options?: { requestId?: string; code?: string; enrollUrl?: string; retryAfterMs?: number }
	) {
		super(message);
		this.name = 'RicHttpError';
		this.statusCode = statusCode;
		this.requestId = options?.requestId;
		this.code = options?.code;
		this.enrollUrl = options?.enrollUrl;
		this.retryAfterMs = options?.retryAfterMs;
	}
}

function getOptimalChunkSize(fileSize: number): number {
	if (fileSize <= 25 * MB) return Math.max(fileSize, 1);
	if (fileSize <= 200 * MB) return 10 * MB;
	if (fileSize <= 1 * GB) return 15 * MB;
	return 25 * MB;
}

async function computeFileSha256(
	file: UploadSource,
	chunkSize: number,
	signal: AbortSignal,
	onProgress: (ratio: number) => void
): Promise<string> {
	const hash = createHash('sha256');
	let offset = 0;
	while (offset < file.size) {
		if (signal.aborted) {
			throw new DOMException('Pipeline cancelled', 'AbortError');
		}
		const end = Math.min(offset + chunkSize, file.size);
		const buf = Buffer.from(await file.slice(offset, end).arrayBuffer());
		if (buf.length !== end - offset) {
			throw new Error('Short read while hashing upload');
		}
		hash.update(buf);
		offset = end;
		onProgress(file.size > 0 ? offset / file.size : 1);
	}
	return hash.digest('hex');
}

function isRetryableStatus(status: number | undefined): boolean {
	return status === undefined || status === 408 || status === 429 || status >= 500;
}

function boundedRetryAfterMs(headerValue: string | null | undefined): number | undefined {
	const parsed = parseRetryAfterMs(headerValue);
	if (parsed === null || parsed === undefined || !Number.isFinite(parsed) || parsed < 0) {
		return undefined;
	}
	return Math.min(MAX_RETRY_AFTER_MS, Math.max(250, parsed));
}

function combineAbortSignals(outer: AbortSignal | undefined, timeoutMs: number): AbortSignal {
	const timeoutSignal = AbortSignal.timeout(timeoutMs);
	return outer ? AbortSignal.any([outer, timeoutSignal]) : timeoutSignal;
}

function resolveSameOriginGatewayPath(rawPathOrUrl: string, gatewayUrl: string): string | null {
	try {
		const gatewayOrigin = new URL(gatewayUrl).origin;
		const resolved = new URL(rawPathOrUrl, gatewayUrl);
		if (resolved.origin !== gatewayOrigin) return null;
		return `${resolved.pathname}${resolved.search}`;
	} catch {
		return null;
	}
}

async function sleepWithAbort(ms: number, signal: AbortSignal): Promise<void> {
	if (signal.aborted) throw new DOMException('Pipeline cancelled', 'AbortError');
	await new Promise<void>((resolve, reject) => {
		const timer = setTimeout(() => {
			signal.removeEventListener('abort', onAbort);
			resolve();
		}, ms);
		const onAbort = () => {
			clearTimeout(timer);
			reject(new DOMException('Pipeline cancelled', 'AbortError'));
		};
		signal.addEventListener('abort', onAbort, { once: true });
	});
}

export class UploadPipeline {
	private readonly config: Required<
		Pick<
			UploadPipelineConfig,
			| 'gatewayUrl'
			| 'accessToken'
			| 'maxConcurrency'
			| 'maxRetries'
			| 'baseRetryDelayMs'
			| 'dupCheckTimeoutMs'
			| 'dupCheckRetries'
			| 'requestTimeoutMs'
			| 'partTimeoutMs'
			| 'uploadCorrelationId'
		>
	> & {
		finalizePollTimeoutMs?: number;
		finalizePollIntervalMs?: number;
		fetchFn: typeof fetch;
		onPipelineProgress?: (event: PipelineProgressEvent) => void;
	};

	constructor(config: UploadPipelineConfig) {
		this.config = {
			gatewayUrl: config.gatewayUrl.replace(/\/+$/, ''),
			accessToken: config.accessToken,
			fetchFn: config.fetchFn ?? globalThis.fetch.bind(globalThis),
			maxConcurrency: config.maxConcurrency ?? 3,
			maxRetries: config.maxRetries ?? 4,
			baseRetryDelayMs: config.baseRetryDelayMs ?? 2000,
			dupCheckTimeoutMs: config.dupCheckTimeoutMs ?? 30_000,
			dupCheckRetries: config.dupCheckRetries ?? 1,
			requestTimeoutMs: config.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS,
			partTimeoutMs: config.partTimeoutMs ?? DEFAULT_PART_TIMEOUT_MS,
			finalizePollTimeoutMs: config.finalizePollTimeoutMs,
			finalizePollIntervalMs: config.finalizePollIntervalMs,
			uploadCorrelationId: config.uploadCorrelationId ?? `ric-${randomUUID()}`,
			onPipelineProgress: config.onPipelineProgress
		};
	}

	private async gatewayRequest<T>(
		path: string,
		init: RequestInit = {}
	): Promise<RicGatewayEnvelope<T>> {
		const url = `${this.config.gatewayUrl}${path}`;
		const headers: Record<string, string> = {
			authorization: `Bearer ${this.config.accessToken}`,
			'x-request-id': this.config.uploadCorrelationId
		};
		if (init.body && typeof init.body === 'string') {
			headers['content-type'] = 'application/json';
		}
		if (init.headers) {
			new Headers(init.headers).forEach((value, key) => {
				headers[key] = value;
			});
		}

		const response = await this.config.fetchFn(url, {
			...init,
			headers,
			credentials: 'omit',
			signal: init.signal ?? AbortSignal.timeout(this.config.requestTimeoutMs)
		});

		let body: RicGatewayEnvelope<T>;
		if (response.status === 204 || response.headers.get('content-length') === '0') {
			body = { success: true };
		} else {
			try {
				body = (await response.json()) as RicGatewayEnvelope<T>;
			} catch {
				throw new RicHttpError(
					`Gateway returned non-JSON response (${response.status} ${response.statusText})`,
					response.status
				);
			}
		}

		if (!response.ok) {
			const code = typeof body.error === 'string' && body.error.trim() ? body.error.trim() : undefined;
			const detailMessage =
				typeof body.message === 'string' && body.message.trim() ? body.message.trim() : undefined;
			const enrollUrl =
				typeof body.enrollUrl === 'string' && body.enrollUrl.trim()
					? body.enrollUrl.trim()
					: undefined;
			let message =
				code && detailMessage && detailMessage !== code
					? `${code}: ${detailMessage}`
					: detailMessage || code || `HTTP ${response.status} ${response.statusText}`;
			if (enrollUrl && !message.includes(enrollUrl)) {
				message = `${message} (Initialize creator identity at ${enrollUrl})`;
			}
			const retryAfterMs = boundedRetryAfterMs(response.headers.get('retry-after'));
			throw new RicHttpError(message, response.status, {
				requestId: body.requestId,
				code,
				enrollUrl,
				retryAfterMs
			});
		}
		return body;
	}

	start(file: UploadSource, metadata: UploadMetadata) {
		const progressCallbacks: Array<(event: PipelineProgressEvent) => void> = [];
		if (this.config.onPipelineProgress) {
			progressCallbacks.push(this.config.onPipelineProgress);
		}
		const abortController = new AbortController();
		let cancelled = false;
		let paused = false;
		let activeUploadSession: { uploadId: string; storageKey: string } | null = null;

		const emitProgress = (partial: Partial<PipelineProgressEvent> & { phase: PipelineProgressEvent['phase'] }) => {
			const event: PipelineProgressEvent = {
				percent: 0,
				bytesUploaded: 0,
				bytesTotal: file.size,
				speedBps: 0,
				etaSeconds: 0,
				...partial
			};
			for (const cb of progressCallbacks) cb(event);
		};

		const complete = this.executePipeline(
			file,
			metadata,
			abortController.signal,
			emitProgress,
			(session) => {
				activeUploadSession = session;
			},
			() => paused
		).catch((err) => {
			if (!cancelled) {
				const isPermanentAuth =
					err instanceof RicHttpError &&
					(err.statusCode === 401 ||
						err.statusCode === 403 ||
						err.code === 'CREATOR_DID_REQUIRED');
				const isAsyncFinalizeFailed =
					err instanceof RicHttpError && err.code === 'ASYNC_FINALIZE_FAILED';
				emitProgress({
					phase: 'error',
					error: {
						type: isPermanentAuth ? 'auth' : 'unknown',
						isRetryable:
							err instanceof RicHttpError
								? !isPermanentAuth && !isAsyncFinalizeFailed && isRetryableStatus(err.statusCode)
								: true,
						message: err instanceof Error ? err.message : String(err),
						detail: err instanceof Error ? err.stack ?? err.message : String(err)
					}
				});
			}
			throw err;
		});

		return {
			complete,
			onProgress: (cb: (event: PipelineProgressEvent) => void) => {
				progressCallbacks.push(cb);
			},
			pause: () => {
				paused = true;
			},
			resume: () => {
				paused = false;
			},
			cancel: async () => {
				cancelled = true;
				abortController.abort();
				if (activeUploadSession && activeUploadSession.uploadId !== 'existing') {
					await this.gatewayRequest('/api/upload/abort', {
						method: 'POST',
						body: JSON.stringify(activeUploadSession)
					}).catch(() => undefined);
				}
			},
			get isPaused() {
				return paused;
			}
		};
	}

	async publish(draftId: string, metadata: PublishMetadata): Promise<PublishResponse> {
		this.config.onPipelineProgress?.({
			phase: 'publishing',
			percent: 0.95,
			bytesUploaded: 0,
			bytesTotal: 0,
			speedBps: 0,
			etaSeconds: 0
		});

		if (isCanonicalContentDid(draftId)) {
			// A canonical identifier addresses an existing record. Read it back once.
			// A failed read is not permission to attempt another publication.
			const existing = await this.gatewayRequest<{
				did?: string;
				status?: string;
				isOwner?: boolean;
				deactivated?: boolean;
				permanentlyDeletedAt?: string | null;
				mediaFiles?: Array<{ did?: string }>;
				mediaIds?: string[];
				splitSheetId?: string | null;
			}>(`/api/content/${encodeURIComponent(draftId)}`);
			const detail = existing.data;
			const mediaDid = detail?.mediaFiles?.[0]?.did || detail?.mediaIds?.[0];
			if (
				existing.success !== true ||
				!detail ||
				!areWebvhDidsEquivalent(detail.did, draftId) ||
				detail.isOwner !== true ||
				detail.status !== 'active' ||
				detail.deactivated ||
				detail.permanentlyDeletedAt ||
				!isCanonicalMediaDid(mediaDid)
			) {
				throw new Error('Cannot confirm the active Registry record and its media. Check the saved upload before continuing.');
			}
			this.config.onPipelineProgress?.({
				phase: 'complete',
				percent: 1,
				bytesUploaded: 0,
				bytesTotal: 0,
				speedBps: 0,
				etaSeconds: 0
			});
			return {
				contentDid: draftId,
				mediaDid,
				splitSheetDid: detail.splitSheetId || null,
				status: 'active'
			};
		}

		const result = await this.gatewayRequest<PublishResponse>(
			`/api/content/${encodeURIComponent(draftId)}/publish`,
			{
				method: 'POST',
				body: JSON.stringify(metadata)
			}
		);
		if (!result.success || !result.data) {
			throw new Error(result.error || 'Publish failed');
		}
		this.config.onPipelineProgress?.({
			phase: 'complete',
			percent: 1,
			bytesUploaded: 0,
			bytesTotal: 0,
			speedBps: 0,
			etaSeconds: 0
		});
		return result.data;
	}

	private async executePipeline(
		file: UploadSource,
		metadata: UploadMetadata,
		signal: AbortSignal,
		emitProgress: (partial: Partial<PipelineProgressEvent> & { phase: PipelineProgressEvent['phase'] }) => void,
		setSession: (session: { uploadId: string; storageKey: string }) => void,
		isPaused: () => boolean
	): Promise<PipelineResult> {
		if (file.size === 0) {
			throw new Error('Cannot upload a 0-byte file');
		}
		if ((metadata.finalizeMode as string | undefined) === 'replacement-stage') {
			throw new RicHttpError(
				'finalizeMode "replacement-stage" was retired by RIC Gateway (Train M); use "draft".',
				400,
				{ code: 'RETIRED_FINALIZE_MODE' }
			);
		}

		// 1. Hash
		emitProgress({ phase: 'hashing', percent: 0 });
		const hashChunkSize = getOptimalChunkSize(file.size);
		const fileHash = await computeFileSha256(file, hashChunkSize, signal, (ratio) => {
			emitProgress({ phase: 'hashing', percent: ratio * 0.15 });
		});

		if (file.expectedSha256 !== undefined && fileHash !== file.expectedSha256) {
			throw new Error('Upload hash differs from the verified master');
		}

		// 2. Duplicate preflight
		emitProgress({ phase: 'checking', percent: 0.15 });
		const dup = await this.checkDuplicateWithRetry(
			fileHash,
			file.name,
			file.size,
			metadata.identityContext,
			signal
		);
		if (dup.isDuplicate) {
			const existingKey =
				(Array.isArray(dup.existingFiles) ? dup.existingFiles[0] : undefined) ||
				dup.existingStorageKey;
			if (!existingKey) {
				throw new Error('Duplicate detected but no existing file reference found.');
			}
			const resumeStorageKey = dup.existingStorageKey || existingKey;
			if (isCanonicalContentDid(dup.existingContentDid) && dup.isPartialUpload === false) {
				emitProgress({ phase: 'complete', percent: 1, isDuplicate: true });
				return {
					contentDid: dup.existingContentDid,
					storageKey: resumeStorageKey,
					fileHash,
					isDuplicate: true,
					reusedExistingBytes: true
				};
			}

			emitProgress({ phase: 'finalizing', percent: 0.8, isDuplicate: true });
			const dupFin = await this.finalizeWithMetadata(
				'existing',
				resumeStorageKey,
				[],
				file,
				metadata,
				fileHash,
				signal,
				emitProgress
			);
			emitProgress({ phase: 'complete', percent: 1, isDuplicate: true });
			return {
				contentDid: dupFin.draftId || dupFin.contentDid || '',
				storageKey: dupFin.storageKey || resumeStorageKey,
				fileHash,
				isDuplicate: false,
				reusedExistingBytes: true
			};
		}

		// 3. Init upload
		emitProgress({ phase: 'initializing', percent: 0.2 });
		const initRes = await this.gatewayRequest<{
			uploadId: string;
			storageKey: string;
			chunkSize?: number;
			totalChunks?: number;
			completedParts?: Array<{ partNumber: number; etag: string }>;
			presignedUrls?: string[];
		}>('/api/upload/init', {
			method: 'POST',
			body: JSON.stringify({
				filename: metadata.filename || file.name,
				mimeType: metadata.mimeType || file.type || 'application/octet-stream',
				fileSize: file.size,
				clientProfile: 'desktop',
				fileHash
			}),
			signal: combineAbortSignals(signal, this.config.requestTimeoutMs)
		});
		if (!initRes.success || !initRes.data) {
			throw new Error(initRes.error || 'Upload init failed');
		}
		const init = initRes.data;
		setSession({ uploadId: init.uploadId, storageKey: init.storageKey });

		if (init.uploadId === 'existing') {
			emitProgress({ phase: 'finalizing', percent: 0.9 });
			const fin = await this.finalizeWithMetadata(
				init.uploadId,
				init.storageKey,
				[],
				file,
				metadata,
				fileHash,
				signal,
				emitProgress
			);
			emitProgress({ phase: 'complete', percent: 0.95 });
			return {
				contentDid: fin.draftId || fin.contentDid || '',
				storageKey: fin.storageKey || init.storageKey,
				fileHash,
				isDuplicate: false
			};
		}

		const chunkSize =
			typeof init.chunkSize === 'number' &&
			init.chunkSize > 0 &&
			init.chunkSize <= R2_MAX_PART_SIZE_BYTES &&
			(file.size <= R2_MIN_PART_SIZE_BYTES || init.chunkSize >= R2_MIN_PART_SIZE_BYTES)
				? init.chunkSize
				: getOptimalChunkSize(file.size);
		const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));
		if (totalChunks > R2_MULTIPART_MAX_PARTS) {
			throw new Error(`File exceeds maximum ${R2_MULTIPART_MAX_PARTS} multipart chunks`);
		}

		const completedByPart = new Map<number, string>();
		for (const p of init.completedParts ?? []) {
			if (p.partNumber >= 1 && p.partNumber <= totalChunks && p.etag) {
				completedByPart.set(p.partNumber, p.etag.replace(/"/g, ''));
			}
		}

		let presignedUrls = [...(init.presignedUrls ?? [])];
		let urlsIssuedAtMs = Date.now();
		let refreshPromise: Promise<void> | null = null;
		const ensureFreshPresignedUrls = async () => {
			if (presignedUrls.length === 0) return;
			if (Date.now() - urlsIssuedAtMs < PRESIGNED_REFRESH_AGE_MS) return;
			if (!refreshPromise) {
				const remainingParts: number[] = [];
				for (let p = 1; p <= totalChunks; p++) {
					if (!completedByPart.has(p)) remainingParts.push(p);
				}
				refreshPromise = this.gatewayRequest<{ presignedUrls?: string[] }>('/api/upload/refresh-urls', {
					method: 'POST',
					body: JSON.stringify({
						uploadId: init.uploadId,
						storageKey: init.storageKey,
						totalChunks,
						remainingParts
					}),
					signal: combineAbortSignals(signal, this.config.requestTimeoutMs)
				})
					.then((res) => {
						const refreshed = res.data?.presignedUrls;
						if (refreshed?.length) {
							if (refreshed.length === totalChunks) {
								presignedUrls = refreshed;
							} else if (refreshed.length === remainingParts.length) {
								const next =
									presignedUrls.length === totalChunks
										? [...presignedUrls]
										: new Array<string>(totalChunks).fill('');
								for (let idx = 0; idx < remainingParts.length; idx += 1) {
									const partNum = remainingParts[idx]!;
									next[partNum - 1] = refreshed[idx] ?? '';
								}
								presignedUrls = next;
							} else {
								presignedUrls = refreshed;
							}
							urlsIssuedAtMs = Date.now();
						}
					})
					.finally(() => {
						refreshPromise = null;
					});
			}
			await refreshPromise;
		};

		// 4. Upload remaining chunks
		const pendingParts: number[] = [];
		for (let p = 1; p <= totalChunks; p++) {
			if (!completedByPart.has(p)) pendingParts.push(p);
		}

		let bytesUploaded = 0;
		for (const partNum of completedByPart.keys()) {
			const start = (partNum - 1) * chunkSize;
			const end = Math.min(start + chunkSize, file.size);
			bytesUploaded += end - start;
		}
		let sessionBytesUploaded = 0;
		const startMs = Date.now();

		const uploadSinglePart = async (partNumber: number): Promise<void> => {
			while (isPaused()) {
				await sleepWithAbort(250, signal);
			}
			const start = (partNumber - 1) * chunkSize;
			const end = Math.min(start + chunkSize, file.size);
			const chunkBuf = Buffer.from(await file.slice(start, end).arrayBuffer());
			if (chunkBuf.length !== end - start) {
				throw new Error('Short read while uploading part');
			}

			let lastErr: unknown;
			for (let attempt = 1; attempt <= this.config.maxRetries + 1; attempt++) {
				if (signal.aborted) throw new DOMException('Pipeline cancelled', 'AbortError');
				await ensureFreshPresignedUrls();
				const presignedUrl = presignedUrls[partNumber - 1];
				const usedPresignedUrl = Boolean(presignedUrl);
				const partSignal = combineAbortSignals(signal, this.config.partTimeoutMs);
				try {
					if (presignedUrl) {
						const r2Res = await globalThis.fetch(presignedUrl, {
							method: 'PUT',
							body: chunkBuf,
							signal: partSignal,
							credentials: 'omit'
						});
						if (!r2Res.ok) {
							if (r2Res.status === 403) {
								urlsIssuedAtMs = 0;
							}
							throw new RicHttpError(
								`Direct R2 upload failed for part ${partNumber}: HTTP ${r2Res.status}`,
								r2Res.status,
								{ retryAfterMs: boundedRetryAfterMs(r2Res.headers.get('retry-after')) }
							);
						}
						const etag = r2Res.headers.get('etag')?.replace(/"/g, '');
						if (!etag) {
							throw new RicHttpError(`R2 did not return ETag for part ${partNumber}`, 502);
						}
						completedByPart.set(partNumber, etag);
					} else {
						const query = new URLSearchParams({
							uploadId: init.uploadId,
							storageKey: init.storageKey,
							partNumber: String(partNumber)
						});
						const chunkRes = await this.config.fetchFn(
							`${this.config.gatewayUrl}/api/upload/chunk?${query}`,
							{
								method: 'POST',
								headers: {
									authorization: `Bearer ${this.config.accessToken}`,
									'content-type': 'application/octet-stream',
									'x-request-id': this.config.uploadCorrelationId
								},
								body: chunkBuf,
								signal: partSignal,
								credentials: 'omit'
							}
						);
						const chunkJson = (await chunkRes.json().catch(() => ({}))) as {
							data?: { etag?: string };
							etag?: string;
							error?: string;
						};
						if (!chunkRes.ok) {
							throw new RicHttpError(
								chunkJson.error || `Chunk upload HTTP ${chunkRes.status}`,
								chunkRes.status,
								{ retryAfterMs: boundedRetryAfterMs(chunkRes.headers.get('retry-after')) }
							);
						}
						const etag = (chunkJson.data?.etag || chunkJson.etag || '').replace(/"/g, '');
						if (!etag) {
							throw new Error(`Missing ETag from gateway chunk ${partNumber}`);
						}
						completedByPart.set(partNumber, etag);
					}

					bytesUploaded += chunkBuf.byteLength;
					sessionBytesUploaded += chunkBuf.byteLength;
					const elapsedSec = Math.max((Date.now() - startMs) / 1000, 0.1);
					const speedBps = sessionBytesUploaded / elapsedSec;
					const remaining = Math.max(0, file.size - bytesUploaded);
					const etaSeconds = speedBps > 0 ? remaining / speedBps : 0;
					const ratio = file.size > 0 ? bytesUploaded / file.size : 1;
					emitProgress({
						phase: 'uploading',
						percent: 0.25 + ratio * 0.65,
						bytesUploaded,
						speedBps,
						etaSeconds
					});
					return;
				} catch (err) {
					lastErr = err;
					if (signal.aborted) throw err;
					const status = err instanceof RicHttpError ? err.statusCode : undefined;
					// Only retry 403 for expired direct-R2 presigned PUT URLs; Gateway /api/upload/chunk
					// returns 403 for permanent storage-key ownership mismatches (#543).
					const retryableExpiredPresign = usedPresignedUrl && status === 403;
					if (!isRetryableStatus(status) && !retryableExpiredPresign) {
						throw err;
					}
					if (attempt <= this.config.maxRetries) {
						const retryAfter = err instanceof RicHttpError ? err.retryAfterMs : undefined;
						const baseBackoff = Math.min(30_000, this.config.baseRetryDelayMs * 2 ** (attempt - 1));
						const jitter = Math.floor(Math.random() * Math.min(500, Math.max(50, baseBackoff * 0.25)));
						const delayMs = retryAfter ?? baseBackoff + jitter;
						await sleepWithAbort(delayMs, signal);
					}
				}
			}
			throw lastErr instanceof Error ? lastErr : new Error(`Part ${partNumber} failed after retries`);
		};

		let cursor = 0;
		const workerCount = Math.min(Math.max(1, this.config.maxConcurrency), Math.max(1, pendingParts.length));
		await Promise.all(
			Array.from({ length: workerCount }, async () => {
				while (cursor < pendingParts.length) {
					const partNumber = pendingParts[cursor++];
					if (partNumber !== undefined) {
						await uploadSinglePart(partNumber);
					}
				}
			})
		);

		// 5. Finalize
		emitProgress({ phase: 'finalizing', percent: 0.92, bytesUploaded: file.size });
		const orderedParts = Array.from({ length: totalChunks }, (_, idx) => {
			const partNumber = idx + 1;
			const etag = completedByPart.get(partNumber);
			if (!etag) throw new Error(`Missing ETag for part ${partNumber}`);
			return { partNumber, etag };
		});

		const fin = await this.finalizeWithMetadata(
			init.uploadId,
			init.storageKey,
			orderedParts,
			file,
			metadata,
			fileHash,
			signal,
			emitProgress
		);
		emitProgress({ phase: 'complete', percent: 0.95, bytesUploaded: file.size });
		return {
			contentDid: fin.draftId || fin.contentDid || '',
			storageKey: fin.storageKey || init.storageKey,
			fileHash,
			isDuplicate: false
		};
	}

	private async finalizeWithMetadata(
		uploadId: string,
		storageKey: string,
		parts: Array<{ partNumber: number; etag: string }>,
		file: UploadSource,
		metadata: UploadMetadata,
		fileHash: string,
		signal: AbortSignal,
		emitProgress: (partial: Partial<PipelineProgressEvent> & { phase: PipelineProgressEvent['phase'] }) => void
	): Promise<{ contentDid?: string; draftId?: string; mediaDid?: string; storageKey?: string }> {
		const finRes = await this.gatewayRequest<FinalizePayloadData>('/api/upload/finalize', {
			method: 'POST',
			body: JSON.stringify({
				uploadId,
				storageKey,
				parts,
				metadata: {
					...metadata,
					filename: metadata.filename || file.name,
					mimeType: metadata.mimeType || file.type,
					fileSize: metadata.fileSize || file.size,
					fileHash
				}
			}),
			signal: combineAbortSignals(signal, this.config.requestTimeoutMs)
		});
		const data = finRes.data ?? {};
		if (data.draftId || data.contentDid) {
			return data;
		}
		// Gateway P09 (#543): uploads >= 500 MiB return HTTP 202 with
		// `{ status: 'processing', finalizeJobId, pollPath }`. Poll same-origin
		// status endpoint with finalizing heartbeats until resolved or failed.
		const rawPoll =
			data.pollPath?.trim() ||
			data.pollUrl?.trim() ||
			(data.finalizeJobId?.trim()
				? `/api/upload/finalize/status?jobId=${encodeURIComponent(data.finalizeJobId.trim())}`
				: data.jobId?.trim()
					? `/api/upload/finalize/status?jobId=${encodeURIComponent(data.jobId.trim())}`
					: '');
		if (!rawPoll) {
			return data;
		}
		const pollPath = resolveSameOriginGatewayPath(rawPoll, this.config.gatewayUrl);
		if (!pollPath) {
			throw new RicHttpError(
				'RIC Gateway async finalize returned a cross-origin poll URL; refusing to forward credentials.',
				502,
				{ code: 'ASYNC_FINALIZE_INVALID_POLL_URL' }
			);
		}
		const pollTimeoutMs =
			this.config.finalizePollTimeoutMs ?? computeDefaultFinalizePollTimeoutMs(file.size);
		const deadline = Date.now() + pollTimeoutMs;
		const fixedIntervalMs = this.config.finalizePollIntervalMs;
		let nextIntervalMs = fixedIntervalMs ?? DEFAULT_FINALIZE_POLL_INTERVAL_MS;
		while (Date.now() < deadline) {
			if (signal.aborted) throw new DOMException('Pipeline cancelled', 'AbortError');
			emitProgress({ phase: 'finalizing', percent: 0.94, bytesUploaded: file.size });
			try {
				const pollRes = await this.gatewayRequest<{
					status?: string;
					error?: string;
					contentDid?: string;
					draftId?: string;
					mediaDid?: string;
					storageKey?: string;
					result?: {
						contentDid?: string;
						draftId?: string;
						mediaDid?: string;
						storageKey?: string;
					};
				}>(pollPath, {
					method: 'GET',
					signal: combineAbortSignals(signal, Math.min(this.config.requestTimeoutMs, 30_000))
				});
				const pd = pollRes.data;
				if (pd?.status === 'failed') {
					const detail = pd.error?.trim();
					throw new RicHttpError(
						detail
							? `RIC Gateway async finalize failed: ${detail}`
							: 'RIC Gateway async finalize failed.',
						500,
						{ code: 'ASYNC_FINALIZE_FAILED', requestId: pollRes.requestId }
					);
				}
				const resolved = pd?.result ?? pd;
				if (resolved?.draftId || resolved?.contentDid) {
					return {
						contentDid: resolved.contentDid,
						draftId: resolved.draftId,
						mediaDid: resolved.mediaDid,
						storageKey: resolved.storageKey || data.storageKey || storageKey
					};
				}
				if (pd?.status === 'succeeded') {
					throw new RicHttpError(
						'RIC Gateway async finalize succeeded but returned neither draftId nor contentDid.',
						502,
						{ code: 'ASYNC_FINALIZE_EMPTY_RESULT', requestId: pollRes.requestId }
					);
				}
			} catch (err) {
				if (signal.aborted) throw err;
				if (err instanceof RicHttpError) {
					if (
						err.code === 'ASYNC_FINALIZE_FAILED' ||
						err.code === 'ASYNC_FINALIZE_EMPTY_RESULT' ||
						!isRetryableStatus(err.statusCode)
					) {
						throw err;
					}
					if (err.retryAfterMs) {
						await sleepWithAbort(err.retryAfterMs, signal);
						continue;
					}
				}
			}
			await sleepWithAbort(nextIntervalMs, signal);
			if (fixedIntervalMs === undefined) {
				nextIntervalMs = Math.min(MAX_FINALIZE_POLL_INTERVAL_MS, Math.round(nextIntervalMs * 1.5));
			}
		}
		throw new RicHttpError(
			`RIC Gateway async finalize timed out after ${Math.round(pollTimeoutMs / 1000)}s.`,
			504,
			{ code: 'ASYNC_FINALIZE_TIMEOUT' }
		);
	}

	private async checkDuplicateWithRetry(
		fileHash: string,
		fileName: string,
		fileSize: number,
		identityContext: UploadMetadata['identityContext'],
		signal: AbortSignal
	): Promise<{
		isDuplicate: boolean;
		existingFiles: string[];
		existingContentDid?: string;
		existingStorageKey?: string;
		isPartialUpload?: boolean;
	}> {
		let lastError: unknown;
		const maxAttempts = 1 + this.config.dupCheckRetries;
		for (let i = 0; i < maxAttempts; i++) {
			if (signal.aborted) throw new DOMException('Pipeline cancelled', 'AbortError');
			try {
				const res = await this.gatewayRequest<{
					isDuplicate: boolean;
					existingFiles: string[];
					existingContentDid?: string;
					existingStorageKey?: string;
					isPartialUpload?: boolean;
				}>('/api/upload/check-duplicate', {
					method: 'POST',
					body: JSON.stringify({
						fileHash,
						fileName,
						fileSize,
						...(identityContext ? { identityContext } : {})
					}),
					signal: AbortSignal.any([signal, AbortSignal.timeout(this.config.dupCheckTimeoutMs)])
				});
				if (res.success && res.data) {
					return res.data;
				}
				throw new Error(res.error || 'Duplicate preflight failed');
			} catch (err) {
				lastError = err;
				const status = err instanceof RicHttpError ? err.statusCode : undefined;
				if (!isRetryableStatus(status)) break;
				if (i < maxAttempts - 1) {
					const retryAfter = err instanceof RicHttpError ? err.retryAfterMs : undefined;
					await sleepWithAbort(retryAfter ?? 2000, signal);
				}
			}
		}
		throw lastError instanceof Error ? lastError : new Error('Duplicate preflight failed after retries');
	}
}
