// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createReadStream, statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import * as env from '$app/env/private';
import { refusalBody } from '$lib/server/api-response';
import { checkContainment, resolveMediaRoots } from '$lib/server/media-boundary';
import type { RequestHandler } from './$types';
import { requireLocalControlPlane } from '../../local/_control-plane';

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

const CONTENT_TYPES: Record<string, string> = {
	'.mp4': 'video/mp4',
	'.webm': 'video/webm',
	'.mov': 'video/quicktime',
	'.m4v': 'video/x-m4v',
	'.json': 'application/json',
	'.txt': 'text/plain',
	'.wav': 'audio/wav',
	'.aif': 'audio/aiff',
	'.aiff': 'audio/aiff',
	'.flac': 'audio/flac',
	'.mp3': 'audio/mpeg',
	'.m4a': 'audio/mp4',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.webp': 'image/webp',
	'.gif': 'image/gif'
};

function contentTypeFor(path: string): string {
	return CONTENT_TYPES[extname(path).toLowerCase()] ?? 'application/octet-stream';
}

const REFUSAL_MESSAGES: Record<string, string> = {
	path_parameter_required: 'A media path is required.',
	media_roots_invalid: 'The configured media intake boundary is invalid.',
	file_not_found_or_forbidden: 'The requested media file is not available.',
	not_a_file: 'The requested path is not a file.'
};

function refuse(status: number, errorClass: string, detail?: string): Response {
	const body = refusalBody(
		errorClass,
		REFUSAL_MESSAGES[errorClass] ?? 'The media request was refused.'
	);
	return new Response(JSON.stringify(detail === undefined ? body : { ...body, detail }), {
		status,
		headers: JSON_HEADERS
	});
}

function unsatisfiable(totalSize: number): Response {
	return new Response(null, {
		status: 416,
		headers: { 'Content-Range': `bytes */${totalSize}` }
	});
}

function fullBody(target: string, totalSize: number): Response {
	const webStream = Readable.toWeb(createReadStream(target)) as unknown as ReadableStream;
	return new Response(webStream, {
		status: 200,
		headers: {
			'Accept-Ranges': 'bytes',
			'Content-Length': String(totalSize),
			'Content-Type': contentTypeFor(target),
			'Cache-Control': 'no-store'
		}
	});
}

/**
 * Range-capable media stream for the operator's local preview players.
 *
 * Containment is delegated to `media-boundary` — this route holds no root list
 * of its own, so it cannot drift from the render path.
 */
export const GET: RequestHandler = async (event) => {
	const context = requireLocalControlPlane(event);
	if (context instanceof Response) return context;

	const { url, request, platform } = event;
	const filePathParam = url.searchParams.get('path');
	if (!filePathParam) return refuse(400, 'path_parameter_required');

	let runtime: Record<string, unknown>;
	let artifactRoot: string;
	let roots: string[];
	let candidates: string[];
	try {
		runtime = { ...env, ...(platform?.env ?? {}) } as Record<string, unknown>;
		({ artifactRoot, roots } = resolveMediaRoots(runtime));
		candidates = isAbsolute(filePathParam)
			? [filePathParam]
			: [resolve(process.cwd(), filePathParam), join(artifactRoot, filePathParam)];
	} catch {
		// A malformed intake-root configuration refuses loudly rather than
		// silently serving from a narrower (or wider) boundary.
		return refuse(500, 'media_roots_invalid');
	}

	let target: string | undefined;
	for (const candidate of candidates) {
		const verdict = checkContainment(candidate, roots);
		if (verdict.allowed) {
			target = verdict.canonical;
			break;
		}
	}

	if (!target) {
		// Report the class, never the resolved filesystem path of a denial.
		const verdict = checkContainment(candidates[0], roots);
		return refuse(
			404,
			'file_not_found_or_forbidden',
			verdict.allowed ? 'not_found' : verdict.reason
		);
	}

	let stat: ReturnType<typeof statSync>;
	try {
		stat = statSync(target);
	} catch {
		return refuse(404, 'file_not_found_or_forbidden', 'stat_failed');
	}
	if (!stat.isFile()) return refuse(400, 'not_a_file');

	const totalSize = stat.size;
	const rangeHeader = request.headers.get('range')?.trim();

	if (rangeHeader) {
		// RFC 9110 §14.2: only `bytes` is a supported range unit. A range in any
		// other unit (`items=0-1`, …) must be ignored — the full representation is
		// served as 200 — never answered 416.
		if (!rangeHeader.toLowerCase().startsWith('bytes=')) return fullBody(target, totalSize);

		// `bytes=-N` is the LAST N bytes. A suffix of zero is unsatisfiable, and
		// a multi-range request is ignored (the whole representation is served)
		// rather than answered 416.
		const spec = rangeHeader.slice('bytes='.length);
		if (spec.includes(',')) return fullBody(target, totalSize);

		const match = /^(\d*)-(\d*)$/u.exec(spec);
		if (!match || (match[1] === '' && match[2] === '')) return unsatisfiable(totalSize);
		if (totalSize === 0) return unsatisfiable(totalSize);

		const [, rawStart, rawEnd] = match;
		let start: number;
		let end: number;
		if (rawStart === '') {
			const suffixLength = Number.parseInt(rawEnd, 10);
			if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) return unsatisfiable(totalSize);
			start = Math.max(0, totalSize - suffixLength);
			end = totalSize - 1;
		} else {
			start = Number.parseInt(rawStart, 10);
			end = rawEnd === '' ? totalSize - 1 : Number.parseInt(rawEnd, 10);
			if (
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(end) ||
				start > end ||
				start >= totalSize
			)
				return unsatisfiable(totalSize);
			end = Math.min(end, totalSize - 1);
		}

		const chunkSize = end - start + 1;
		const webStream = Readable.toWeb(
			createReadStream(target, { start, end })
		) as unknown as ReadableStream;

		return new Response(webStream, {
			status: 206,
			headers: {
				'Content-Range': `bytes ${start}-${end}/${totalSize}`,
				'Accept-Ranges': 'bytes',
				'Content-Length': String(chunkSize),
				'Content-Type': contentTypeFor(target),
				'Cache-Control': 'no-store'
			}
		});
	}

	return fullBody(target, totalSize);
};
