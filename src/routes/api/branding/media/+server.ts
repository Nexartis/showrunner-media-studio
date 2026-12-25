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

// Short-lived media path cache keyed by sha+variant+expectedRender so HTML5 <video>
// multi-range requests resolve in <1ms without re-scanning the entire SMB intake folder.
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
	const expected = event.url.searchParams.get('render');
	const cacheKey = `${sha}|${variant}|${expected ?? ''}`;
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
		const mediaRoots = resolveMediaRoots(runtime);
		const root = resolveIncomingRoot(mediaRoots);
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
