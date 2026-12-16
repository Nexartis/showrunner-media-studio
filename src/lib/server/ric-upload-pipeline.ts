// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import { createHash, randomUUID } from 'node:crypto';
import { isCanonicalContentDid } from '../did/ocme-did';
import type {
	PipelineProgressEvent,
	PipelineResult,
	PublishMetadata,
	PublishResponse,
	UploadMetadata,
	UploadPipelineConfig
} from '../platform/contracts/ric-types';

const MB = 1024 * 1024;
const GB = 1024 * MB;
const R2_MIN_PART_SIZE_BYTES = 5 * MB;
const R2_MAX_PART_SIZE_BYTES = 5 * GB;
const R2_MULTIPART_MAX_PARTS = 10_000;
const PRESIGNED_REFRESH_AGE_MS = 6_900_000;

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

	constructor(
		message: string,
		statusCode: number,
		options?: { requestId?: string; code?: string; enrollUrl?: string }
	) {
		super(message);
		this.name = 'RicHttpError';
		this.statusCode = statusCode;
		this.requestId = options?.requestId;
		this.code = options?.code;
		this.enrollUrl = options?.enrollUrl;
	}
}

function getOptimalChunkSize(fileSize: number): number {
	if (fileSize <= 25 * MB) return Math.max(fileSize, 1);
	if (fileSize <= 200 * MB) return 10 * MB;
	if (fileSize <= 1 * GB) return 15 * MB;
	return 25 * MB;
}

async function computeFileSha256(
	file: File,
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
		hash.update(buf);
		offset = end;
		onProgress(file.size > 0 ? offset / file.size : 1);
	}
	return hash.digest('hex');
}

function isRetryableStatus(status: number | undefined): boolean {
	return status === undefined || status === 408 || status === 429 || status >= 500;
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
			| 'uploadCorrelationId'
		>
	> & {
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
			credentials: 'omit'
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
			throw new RicHttpError(message, response.status, {
				requestId: body.requestId,
				code,
				enrollUrl
			});
		}
		return body;
	}

	start(file: File, metadata: UploadMetadata) {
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
				const isCreatorDidRequired =
					err instanceof RicHttpError && err.code === 'CREATOR_DID_REQUIRED';
				emitProgress({
					phase: 'error',
					error: {
						type:
							err instanceof RicHttpError &&
							(err.statusCode === 401 || err.statusCode === 403 || isCreatorDidRequired)
								? 'auth'
								: 'unknown',
						isRetryable:
							err instanceof RicHttpError
								? !isCreatorDidRequired && isRetryableStatus(err.statusCode)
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
			try {
				const existing = await this.gatewayRequest<{
					mediaFiles?: Array<{ did?: string }>;
					mediaIds?: string[];
					splitSheetId?: string | null;
				}>(`/api/content/${encodeURIComponent(draftId)}`);
				if (existing.success && existing.data) {
					const mediaDid =
						existing.data.mediaFiles?.[0]?.did || existing.data.mediaIds?.[0] || '';
					const res: PublishResponse = {
						contentDid: draftId,
						mediaDid,
						splitSheetDid: existing.data.splitSheetId || null,
						status: 'active'
					};
					this.config.onPipelineProgress?.({
						phase: 'complete',
						percent: 1,
						bytesUploaded: 0,
						bytesTotal: 0,
						speedBps: 0,
						etaSeconds: 0
					});
					return res;
				}
			} catch {
				// Fall through to canonical stub response
			}
			const fallback: PublishResponse = {
				contentDid: draftId,
				mediaDid: '',
				splitSheetDid: null,
				status: 'active'
			};
			this.config.onPipelineProgress?.({
				phase: 'complete',
				percent: 1,
				bytesUploaded: 0,
				bytesTotal: 0,
				speedBps: 0,
				etaSeconds: 0
			});
			return fallback;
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
		file: File,
		metadata: UploadMetadata,
		signal: AbortSignal,
		emitProgress: (partial: Partial<PipelineProgressEvent> & { phase: PipelineProgressEvent['phase'] }) => void,
		setSession: (session: { uploadId: string; storageKey: string }) => void,
		isPaused: () => boolean
	): Promise<PipelineResult> {
		if (file.size === 0) {
			throw new Error('Cannot upload a 0-byte file');
		}

		// 1. Hash
		emitProgress({ phase: 'hashing', percent: 0 });
		const hashChunkSize = getOptimalChunkSize(file.size);
		const fileHash = await computeFileSha256(file, hashChunkSize, signal, (ratio) => {
			emitProgress({ phase: 'hashing', percent: ratio * 0.15 });
		});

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
			const dupFinalize = await this.gatewayRequest<{
				contentDid?: string;
				draftId?: string;
				storageKey?: string;
			}>('/api/upload/finalize', {
				method: 'POST',
				body: JSON.stringify({
					uploadId: 'existing',
					storageKey: resumeStorageKey,
					parts: [],
					metadata: {
						title: metadata.title,
						filename: file.name,
						mimeType: file.type || metadata.mimeType,
						fileSize: file.size,
						fileHash,
						...(metadata.durationSeconds !== undefined
							? { durationSeconds: metadata.durationSeconds }
							: {}),
						...(metadata.thumbnailBase64 ? { thumbnailBase64: metadata.thumbnailBase64 } : {}),
						...(metadata.identityContext ? { identityContext: metadata.identityContext } : {}),
						...(metadata.finalizeMode ? { finalizeMode: metadata.finalizeMode } : {})
					}
				})
			});
			if (!dupFinalize.success || !dupFinalize.data) {
				throw new Error('Failed to create draft from existing file.');
			}
			emitProgress({ phase: 'complete', percent: 1, isDuplicate: true });
			return {
				contentDid: dupFinalize.data.draftId || dupFinalize.data.contentDid || '',
				storageKey: dupFinalize.data.storageKey || resumeStorageKey,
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
			signal
		});
		if (!initRes.success || !initRes.data) {
			throw new Error(initRes.error || 'Upload init failed');
		}
		const init = initRes.data;
		setSession({ uploadId: init.uploadId, storageKey: init.storageKey });

		if (init.uploadId === 'existing') {
			emitProgress({ phase: 'finalizing', percent: 0.9 });
			const fin = await this.finalizeWithMetadata(init.uploadId, init.storageKey, [], file, metadata, fileHash);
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
					})
				})
					.then((res) => {
						if (res.data?.presignedUrls?.length) {
							presignedUrls = res.data.presignedUrls;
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
		const startMs = Date.now();

		const uploadSinglePart = async (partNumber: number): Promise<void> => {
			while (isPaused()) {
				await sleepWithAbort(250, signal);
			}
			const start = (partNumber - 1) * chunkSize;
			const end = Math.min(start + chunkSize, file.size);
			const chunkBuf = Buffer.from(await file.slice(start, end).arrayBuffer());

			let lastErr: unknown;
			for (let attempt = 1; attempt <= this.config.maxRetries + 1; attempt++) {
				if (signal.aborted) throw new DOMException('Pipeline cancelled', 'AbortError');
				await ensureFreshPresignedUrls();
				const presignedUrl = presignedUrls[partNumber - 1];
				try {
					if (presignedUrl) {
						const r2Res = await globalThis.fetch(presignedUrl, {
							method: 'PUT',
							body: chunkBuf,
							signal,
							credentials: 'omit'
						});
						if (!r2Res.ok) {
							if (r2Res.status === 403) {
								urlsIssuedAtMs = 0;
							}
							throw new RicHttpError(
								`Direct R2 upload failed for part ${partNumber}: HTTP ${r2Res.status}`,
								r2Res.status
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
								signal,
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
								chunkRes.status
							);
						}
						const etag = (chunkJson.data?.etag || chunkJson.etag || '').replace(/"/g, '');
						if (!etag) {
							throw new Error(`Missing ETag from gateway chunk ${partNumber}`);
						}
						completedByPart.set(partNumber, etag);
					}

					bytesUploaded += chunkBuf.byteLength;
					const elapsedSec = Math.max((Date.now() - startMs) / 1000, 0.1);
					const speedBps = bytesUploaded / elapsedSec;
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
					if (!isRetryableStatus(status) && status !== 403) {
						throw err;
					}
					if (attempt <= this.config.maxRetries) {
						const delayMs = Math.min(30_000, this.config.baseRetryDelayMs * 2 ** (attempt - 1));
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
			fileHash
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
		file: File,
		metadata: UploadMetadata,
		fileHash: string
	): Promise<{ contentDid?: string; draftId?: string; storageKey?: string }> {
		const finRes = await this.gatewayRequest<{
			contentDid?: string;
			draftId?: string;
			storageKey?: string;
		}>('/api/upload/finalize', {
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
			})
		});
		return finRes.data ?? {};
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
					await sleepWithAbort(2000, signal);
				}
			}
		}
		throw lastError instanceof Error ? lastError : new Error('Duplicate preflight failed after retries');
	}
}
