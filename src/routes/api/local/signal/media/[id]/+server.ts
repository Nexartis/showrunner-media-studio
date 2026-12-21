// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import { getEmbeddedSignalRuntime } from '$lib/server/signal-runtime';
import { isResponse, localApiError, requireLocalControlPlane } from '../../../_control-plane';

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (isResponse(context)) return context;

	const runtime = await getEmbeddedSignalRuntime();
	const row = await runtime.db
		.prepare(`SELECT storage_path, mime FROM research_media WHERE id = ?`)
		.bind(event.params.id)
		.first<{ storage_path: string; mime: string }>();
	if (!row) return localApiError('media_not_found', 404, 'Research media asset not found.');

	const root = resolve(runtime.workspaceRoot);
	const abs = resolve(root, row.storage_path);
	if (!abs.startsWith(root + sep)) {
		return localApiError('invalid_media_path', 403, 'Refused path outside SIGNAL workspace.');
	}
	let handle: Awaited<ReturnType<typeof open>> | undefined;
	let handedOff = false;
	try {
		const [realRoot, realAbs] = await Promise.all([realpath(root), realpath(abs)]);
		if (!realAbs.startsWith(realRoot + sep)) {
			return localApiError('invalid_media_path', 403, 'Refused path outside SIGNAL workspace.');
		}
		handle = await open(realAbs, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
		const stat = await handle.stat();
		if (!stat.isFile()) {
			return localApiError('media_file_missing', 404, 'Media file missing on disk.');
		}
		const nodeStream = handle.createReadStream({ start: 0, autoClose: true });
		handedOff = true;
		const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;
		return new Response(webStream, {
			status: 200,
			headers: {
				'content-type': row.mime || 'image/jpeg',
				'content-length': String(stat.size),
				'cache-control': 'private, max-age=3600'
			}
		});
	} catch {
		return localApiError('media_file_missing', 404, 'Media file missing on disk.');
	} finally {
		if (handle && !handedOff) {
			await handle.close().catch(() => {});
		}
	}
};
