// SPDX-License-Identifier: MIT
import * as env from '$app/env/private';
import type { RequestEvent } from '@sveltejs/kit';
import {
	createDjMixImportService,
	DjMixImportError,
	type DjMixImportSource
} from '$lib/server/dj-mix-import';
import { classifiedFilesystemRefusal } from '$lib/server/local-request-guard';
import { resolveMediaRoots } from '$lib/server/media-boundary';
import { isResponse, localApiError, requireLocalControlPlane } from '../_control-plane';

export function importContext(event: RequestEvent) {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;
	const runtime: Record<string, unknown> = { ...env, ...event.platform?.env };
	const media = resolveMediaRoots(runtime);
	const service = createDjMixImportService({
		...context,
		artifactRoot: media.artifactRoot,
		sourceRoots: media.roots,
		ffmpegPath:
			typeof runtime.MEDIA_STUDIO_FFMPEG_PATH === 'string'
				? runtime.MEDIA_STUDIO_FFMPEG_PATH
				: undefined,
		ffprobePath:
			typeof runtime.MEDIA_STUDIO_FFPROBE_PATH === 'string'
				? runtime.MEDIA_STUDIO_FFPROBE_PATH
				: undefined
	});
	return { ...context, media, service, runtime };
}

async function* chunks(body: ReadableStream<Uint8Array>) {
	const reader = body.getReader();
	try {
		for (;;) {
			const result = await reader.read();
			if (result.done) return;
			if (result.value.byteLength) yield result.value;
		}
	} finally {
		reader.releaseLock();
	}
}

export async function importInput(
	event: RequestEvent
): Promise<{ source: DjMixImportSource; fields: Record<string, unknown> }> {
	if (event.request.headers.get('content-type')?.split(';')[0].trim() === 'application/json') {
		const fields = await event.request.json();
		if (!fields || typeof fields !== 'object' || typeof fields.sourcePath !== 'string')
			throw new DjMixImportError(
				'dj_mix_import_request_invalid',
				'A local sourcePath is required.'
			);
		return { source: { sourcePath: fields.sourcePath }, fields };
	}
	const fileName =
		event.url.searchParams.get('fileName') ?? event.request.headers.get('x-source-file-name') ?? '';
	if (!event.request.body)
		throw new DjMixImportError('dj_mix_import_request_invalid', 'Choose a media file.');
	const length = event.request.headers.get('content-length');
	return {
		source: {
			fileName,
			chunks: chunks(event.request.body),
			...(length === null ? {} : { advertisedByteLength: Number(length) })
		},
		fields: Object.fromEntries(event.url.searchParams)
	};
}

export function importFailure(error: unknown) {
	const fsError = classifiedFilesystemRefusal(error);
	if (fsError?.status === 507)
		return localApiError(fsError.errorClass, fsError.status, 'Insufficient media storage space.');
	if (error instanceof DjMixImportError)
		return localApiError(error.code, error.status, error.message);
	if (
		error &&
		typeof error === 'object' &&
		'code' in error &&
		'status' in error &&
		'message' in error &&
		typeof error.status === 'number'
	)
		return localApiError(String(error.code), error.status, String(error.message));
	return localApiError(
		'dj_mix_import_failed',
		400,
		error instanceof Error ? error.message : 'Media import failed.'
	);
}
