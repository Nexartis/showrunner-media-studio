// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createReadStream, statSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { env } from '$env/dynamic/private';
import { checkContainment, resolveMediaRoots } from '$lib/server/media-boundary';
import type { RequestHandler } from './$types';
import { requireLocalControlPlane } from '../../local/_control-plane';

const JSON_HEADERS = { 'content-type': 'application/json' } as const;

function refuse(status: number, errorClass: string, detail?: string): Response {
	return new Response(
		JSON.stringify(detail === undefined ? { error: errorClass } : { error: errorClass, detail }),
		{ status, headers: JSON_HEADERS }
	);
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
		return refuse(404, 'file_not_found_or_forbidden', verdict.allowed ? 'not_found' : verdict.reason);
	}

	let stat: ReturnType<typeof statSync>;
	try {
		stat = statSync(target);
	} catch {
		return refuse(404, 'file_not_found_or_forbidden', 'stat_failed');
	}
	if (!stat.isFile()) return refuse(400, 'not_a_file');

	const totalSize = stat.size;
	const rangeHeader = request.headers.get('range');

	if (rangeHeader) {
		const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
		if (!match) return refuse(416, 'range_unsatisfiable', `bytes */${totalSize}`);

		const [, rawStart, rawEnd] = match;
		const start = rawStart === '' ? 0 : Number.parseInt(rawStart, 10);
		const end = rawEnd === '' ? totalSize - 1 : Number.parseInt(rawEnd, 10);

		if (Number.isNaN(start) || Number.isNaN(end) || start > end || start >= totalSize) {
			return new Response(null, {
				status: 416,
				headers: { 'Content-Range': `bytes */${totalSize}` }
			});
		}

		const boundedEnd = Math.min(end, totalSize - 1);
		const chunkSize = boundedEnd - start + 1;
		const webStream = Readable.toWeb(
			createReadStream(target, { start, end: boundedEnd })
		) as unknown as ReadableStream;

		return new Response(webStream, {
			status: 206,
			headers: {
				'Content-Range': `bytes ${start}-${boundedEnd}/${totalSize}`,
				'Accept-Ranges': 'bytes',
				'Content-Length': String(chunkSize),
				'Content-Type': 'video/mp4',
				'Cache-Control': 'no-store'
			}
		});
	}

	const webStream = Readable.toWeb(createReadStream(target)) as unknown as ReadableStream;

	return new Response(webStream, {
		status: 200,
		headers: {
			'Accept-Ranges': 'bytes',
			'Content-Length': String(totalSize),
			'Content-Type': 'video/mp4',
			'Cache-Control': 'no-store'
		}
	});
};
