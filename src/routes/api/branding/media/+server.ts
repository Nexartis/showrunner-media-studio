// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import { listBrandingReviews, resolveIncomingRoot } from '$lib/server/branding-service';
import { checkContainment, resolveMediaRoots } from '$lib/server/media-boundary';
import { localApiError, requireLocalControlPlane } from '../../local/_control-plane';

function contentTypeFor(filePath: string): string {
	switch (extname(filePath).toLowerCase()) {
		case '.mov':
			return 'video/quicktime';
		case '.m4v':
			return 'video/x-m4v';
		case '.webm':
			return 'video/webm';
		default:
			return 'video/mp4';
	}
}

export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;

	const sha = event.url.searchParams.get('sha')?.trim() ?? '';
	const variant = event.url.searchParams.get('variant') === 'original' ? 'original' : 'branded';
	if (!/^[a-f0-9]{64}$/u.test(sha)) {
		return localApiError('branding_media_sha_invalid', 400, 'Provide a valid 64-char source SHA-256.');
	}

	const runtime = { ...env, ...(event.platform?.env ?? {}) } as Record<string, unknown>;
	const list = listBrandingReviews(runtime);
	const item = list.items.find((entry) => entry.sourceSha256 === sha);
	if (!item) {
		return localApiError('branding_media_not_found', 404, 'No incoming branding item matches that SHA.');
	}

	const expectedPreview = event.url.searchParams.get('preview');
	if (variant === 'branded' && expectedPreview !== null &&
		(!item.brandedPath || item.previewSha256 !== expectedPreview)) {
		return localApiError('branding_preview_changed', 409, 'Reload to watch the current branded preview.');
	}
	const targetPath = variant === 'branded' && item.brandedPath ? item.brandedPath : item.filePath;
	const mediaRoots = resolveMediaRoots(runtime);
	const root = resolveIncomingRoot(mediaRoots);
	const absPath = isAbsolute(targetPath) ? targetPath : resolve(root, targetPath);
	const containment = checkContainment(absPath, [...mediaRoots.roots, root]);
	if (!containment.allowed || !containment.canonical || !existsSync(containment.canonical)) {
		return localApiError('branding_media_unavailable', 404, 'Media file is not available on disk.');
	}

	const canonical = containment.canonical;
	const stat = statSync(canonical);
	const total = stat.size;
	const mime = contentTypeFor(canonical);
	const rangeHeader = event.request.headers.get('range');

	if (rangeHeader) {
		const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
		if (!match) {
			return new Response(null, {
				status: 416,
				headers: { 'content-range': `bytes */${total}` }
			});
		}
		const start = match[1] ? Number(match[1]) : Math.max(0, total - Number(match[2] || 0));
		const end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
		if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
			return new Response(null, {
				status: 416,
				headers: { 'content-range': `bytes */${total}` }
			});
		}
		const chunkSize = end - start + 1;
		const nodeStream = createReadStream(canonical, { start, end });
		const webStream = Readable.toWeb(nodeStream) as ReadableStream;
		return new Response(webStream, {
			status: 206,
			headers: {
				'content-type': mime,
				'content-length': String(chunkSize),
				'content-range': `bytes ${start}-${end}/${total}`,
				'accept-ranges': 'bytes',
				'cache-control': 'no-store'
			}
		});
	}

	const nodeStream = createReadStream(canonical);
	const webStream = Readable.toWeb(nodeStream) as ReadableStream;
	return new Response(webStream, {
		status: 200,
		headers: {
			'content-type': mime,
			'content-length': String(total),
			'accept-ranges': 'bytes',
			'cache-control': 'no-store'
		}
	});
};
