// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import * as env from '$app/env/private';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, isAbsolute, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';
import {
	getBrandingMediaCacheEpoch,
	listBrandingReviews,
	resolveIncomingRoot
} from '$lib/server/branding-service';
import { checkContainment, resolveMediaRoots } from '$lib/server/media-boundary';
import { TRANSIENT_STORAGE_ERROR_CODES } from '$lib/server/working-storage';
import { localApiError, requireLocalControlPlane } from '../../local/_control-plane';

// Short-lived media path cache keyed by epoch+root+sha+variant+expectedRender so HTML5 <video>
// multi-range requests resolve in <1ms without re-scanning the entire SMB intake folder,
// while any rebrand/save/promote immediately invalidates via the shared epoch.
const MEDIA_TARGET_CACHE_TTL_MS = 5_000;
const mediaTargetCache = new Map<
	string,
	{ at: number; canonical: string; renderId: string | null }
>();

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
	const mediaRoots = resolveMediaRoots(runtime);
	const root = resolveIncomingRoot(mediaRoots);
	const expected = event.url.searchParams.get('render');
	const cacheKey = `${getBrandingMediaCacheEpoch()}|${root}|${sha}|${variant}|${expected ?? ''}`;
	const cached = mediaTargetCache.get(cacheKey);
	let canonical: string;
	if (cached && Date.now() - cached.at < MEDIA_TARGET_CACHE_TTL_MS && existsSync(cached.canonical)) {
		canonical = cached.canonical;
	} else {
		const list = listBrandingReviews(runtime);
		const item = list.items.find((entry) => entry.sourceSha256 === sha);
		if (!item) {
			return localApiError('branding_media_not_found', 404, 'No incoming branding item matches that SHA.');
		}
		const targetPath = variant === 'branded' ? item.brandedPath : item.filePath;
		if (!targetPath || (variant === 'branded' && expected && item.renderId !== expected)) {
			mediaTargetCache.delete(cacheKey);
			return localApiError('branding_preview_changed', 409, 'Refresh the current branded preview.');
		}
		const absPath = isAbsolute(targetPath) ? targetPath : resolve(root, targetPath);
		const containment = checkContainment(absPath, [...mediaRoots.roots, root]);
		if (!containment.allowed || !containment.canonical || !existsSync(containment.canonical)) {
			mediaTargetCache.delete(cacheKey);
			return localApiError('branding_media_unavailable', 404, 'Media file is not available on disk.');
		}
		canonical = containment.canonical;
		if (mediaTargetCache.size > 256) {
			const oldest = mediaTargetCache.keys().next().value;
			if (oldest !== undefined) mediaTargetCache.delete(oldest);
		}
		mediaTargetCache.set(cacheKey, {
			at: Date.now(),
			canonical,
			renderId: item.renderId ?? null
		});
	}

	let total: number;
	try {
		total = statSync(canonical).size;
	} catch (err) {
		mediaTargetCache.delete(cacheKey);
		const code = (err as NodeJS.ErrnoException)?.code;
		if (code === 'ENOENT') {
			return localApiError('branding_media_unavailable', 404, 'Media file is not available on disk.');
		}
		if (code && TRANSIENT_STORAGE_ERROR_CODES.has(code)) {
			return Response.json(
				{
					ok: false,
					error: 'working_storage_offline',
					message: 'Working storage is temporarily busy while reading media.'
				},
				{ status: 503, headers: { 'cache-control': 'no-store', 'retry-after': '2' } }
			);
		}
		return localApiError('branding_media_stat_failed', 500, 'Could not inspect media file on disk.');
	}
	const mime = contentTypeFor(canonical);
	const rangeHeader = event.request.headers.get('range');

	if (rangeHeader) {
		const match = /^bytes=(\d*)-(\d*)$/u.exec(rangeHeader.trim());
		if (!match || (!match[1] && !match[2])) {
			return new Response(null, {
				status: 416,
				headers: { 'content-range': `bytes */${total}` }
			});
		}
		let start: number;
		let end: number;
		if (!match[1]) {
			const suffixLen = Number(match[2]);
			if (!Number.isFinite(suffixLen) || suffixLen <= 0) {
				return new Response(null, {
					status: 416,
					headers: { 'content-range': `bytes */${total}` }
				});
			}
			start = Math.max(0, total - suffixLen);
			end = total - 1;
		} else {
			start = Number(match[1]);
			end = match[2] ? Math.min(total - 1, Number(match[2])) : total - 1;
		}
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
