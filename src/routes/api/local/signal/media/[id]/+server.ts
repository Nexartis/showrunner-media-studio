// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { readFile } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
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
	try {
		const bytes = await readFile(abs);
		return new Response(bytes, {
			status: 200,
			headers: {
				'content-type': row.mime || 'image/jpeg',
				'cache-control': 'private, max-age=3600'
			}
		});
	} catch {
		return localApiError('media_file_missing', 404, 'Media file missing on disk.');
	}
};
