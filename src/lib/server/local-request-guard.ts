// SPDX-License-Identifier: MIT
import { isStreamingMediaUpload } from '../intake/media-upload.ts';

/**
 * Bounded request-body readers and refusal classifiers for the local sidecar.
 *
 * Node's `request.json()` materializes an arbitrarily large body before any
 * schema check. Local JSON and multipart routes read through these helpers so
 * the declared Content-Length and the streamed byte count are both capped.
 * The classifiers keep node-only custody errors (`source-media-node.ts`) out
 * of the universal route bundle while still returning their exact class/status.
 */

/**
 * Project bundles carry base64 media, so the local import cap is generous but
 * finite.
 */
export const MAX_LOCAL_IMPORT_BYTES = 768 * 1024 * 1024;

/**
 * JSON control messages (compilation plans, final review, agent chat) are small
 * structured payloads. 2 MB is far above any real request and far below the
 * point where materializing the body is a denial-of-service lever.
 */
export const MAX_LOCAL_JSON_BYTES = 2 * 1024 * 1024;

export class RequestBodyError extends Error {
	constructor(
		readonly errorClass: 'request_body_too_large' | 'request_content_length_required',
		readonly status: 411 | 413,
		message: string
	) {
		super(message);
		this.name = 'RequestBodyError';
	}
}

function declaredContentLength(request: Request): number | undefined {
	const raw = request.headers.get('content-length');
	if (raw === null) return undefined;
	if (!/^\d+$/u.test(raw.trim())) {
		throw new RequestBodyError(
			'request_body_too_large',
			413,
			'The declared request body length is invalid'
		);
	}
	return Number(raw);
}

/** Refuse a declared body over the cap before reading a single byte. */
export function assertDeclaredContentLength(
	request: Request,
	maxBytes: number
): number | undefined {
	const declared = declaredContentLength(request);
	if (declared !== undefined && declared > maxBytes) {
		throw new RequestBodyError(
			'request_body_too_large',
			413,
			`Request body must be smaller than ${Math.floor(maxBytes / (1024 * 1024))} MB`
		);
	}
	return declared;
}

/** Keep the adapter's former budget for every desktop route except raw media. */
export function desktopRequestBody(
	request: Request,
	pathname: string,
	limit = 2 * 1024 ** 3
): Request | Response {
	if (!request.body || isStreamingMediaUpload(pathname, request)) return request;
	// Node's HTTP parser already enforces declared lengths. Count chunked bytes ourselves.
	try {
		if (assertDeclaredContentLength(request, limit) !== undefined) return request;
	} catch (error) {
		if (!(error instanceof RequestBodyError)) throw error;
		return Response.json({ ok: false, error: error.errorClass }, { status: error.status });
	}
	let read = 0;
	const body = request.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				read += chunk.byteLength;
				if (read > limit)
					throw new RequestBodyError(
						'request_body_too_large',
						413,
						'Request body exceeds the desktop limit.'
					);
				controller.enqueue(chunk);
			}
		})
	);
	return new Request(request, { body, duplex: 'half' } as RequestInit);
}

/** Stream a request body into memory under a hard byte cap. */
export async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
	assertDeclaredContentLength(request, maxBytes);
	if (!request.body) return new Uint8Array(0);
	const reader = request.body.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	try {
		for (;;) {
			const { done, value } = await reader.read();
			if (done) break;
			if (!value) continue;
			total += value.byteLength;
			if (total > maxBytes) {
				await reader.cancel().catch(() => undefined);
				throw new RequestBodyError(
					'request_body_too_large',
					413,
					`Request body must be smaller than ${Math.floor(maxBytes / (1024 * 1024))} MB`
				);
			}
			chunks.push(value);
		}
	} finally {
		reader.releaseLock();
	}
	const bytes = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		bytes.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return bytes;
}

export async function readBoundedJson(request: Request, maxBytes: number): Promise<unknown> {
	const bytes = await readBoundedBytes(request, maxBytes);
	return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
}

/**
 * Source custody lives in a node-only module; routes classify its refusal by
 * shape so no `node:fs` import leaks into the universal route bundle.
 */
export function classifiedSourceMediaRefusal(
	error: unknown
): { errorClass: string; status: number; message: string } | undefined {
	if (!(error instanceof Error)) return undefined;
	const candidate = error as Error & { errorClass?: unknown; status?: unknown };
	if (
		typeof candidate.errorClass === 'string' &&
		candidate.errorClass.startsWith('source_media_') &&
		typeof candidate.status === 'number'
	) {
		return {
			errorClass: candidate.errorClass,
			status: candidate.status,
			message: candidate.message
		};
	}
	return undefined;
}

export function classifiedFilesystemRefusal(
	error: unknown
): { errorClass: string; status: number } | undefined {
	const code = (error as { code?: string } | null)?.code;
	if (code === 'ENOSPC' || code === 'EDQUOT')
		return { errorClass: 'source_media_storage_full', status: 507 };
	if (code === 'ENOENT') return { errorClass: 'source_media_missing', status: 404 };
	if (code === 'EACCES' || code === 'EPERM') {
		return { errorClass: 'source_media_unreadable', status: 403 };
	}
	return undefined;
}
