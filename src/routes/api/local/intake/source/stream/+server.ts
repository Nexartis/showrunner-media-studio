import type { RequestHandler } from './$types';

import { platformGuardResponse } from '$lib/auth/platform-guards';
import { apiError, apiOk } from '$lib/server/api-response';
import { isResponse, requireLocalControlPlane } from '../../../_control-plane';

function requestId(): string {
	return crypto.randomUUID();
}

function readStream(stream: ReadableStream<Uint8Array>): AsyncIterable<Uint8Array> {
	return {
		async *[Symbol.asyncIterator]() {
			const reader = stream.getReader();
			try {
				for (;;) {
					const { done, value } = await reader.read();
					if (done) return;
					if (value && value.byteLength > 0) yield value;
				}
			} finally {
				reader.releaseLock();
			}
		}
	};
}

export const POST: RequestHandler = async (event) => {
	const id = requestId();
	try {
		const context = requireLocalControlPlane(event);
		if (isResponse(context)) return context;
		const sourceFileName = (
			event.url.searchParams.get('fileName') ??
			event.request.headers.get('x-source-file-name') ??
			''
		).trim();
		if (!sourceFileName) throw new Error('source_media_file_name_invalid');
		const body = event.request.body;
		if (!body) throw new Error('source_media_request_invalid');
		const contentLength = event.request.headers.get('content-length');
		const advertisedByteLength = contentLength === null ? undefined : Number(contentLength);
		const expectedSha256 =
			event.request.headers.get('x-source-sha256')?.trim().toLowerCase() || undefined;
		const sourceMedia = await context.store.custodyRemoteSourceMedia({
			chunks: readStream(body),
			sourceFileName,
			...(advertisedByteLength === undefined ? {} : { advertisedByteLength }),
			...(expectedSha256 === undefined ? {} : { expectedSha256 })
		});
		return apiOk(sourceMedia, id, { status: 201 });
	} catch (error) {
		if (error instanceof SyntaxError) {
			return apiError(
				'source_media_request_invalid',
				'Source intake metadata is malformed.',
				id,
				400
			);
		}
		if (error instanceof Error && error.message.startsWith('source_media_')) {
			return apiError(
				error.message,
				'Streamed source media was refused before custody completed.',
				id,
				400
			);
		}
		return platformGuardResponse(error);
	}
};
