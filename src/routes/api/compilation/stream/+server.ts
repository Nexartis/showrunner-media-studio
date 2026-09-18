// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createReadStream, existsSync, realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { isAbsolute, relative, resolve } from 'node:path';
import { Readable } from 'node:stream';
import type { RequestHandler } from './$types';

const ALLOWED_ROOTS = [
	resolve(process.cwd(), '../_WORKSPACE-DOCS'),
	resolve(process.cwd(), '_WORKSPACE-DOCS'),
	resolve(process.cwd(), 'static'),
	resolve(process.cwd(), 'showrunner-uploads'),
	resolve(process.cwd(), '../_WORKSPACE-DOCS/aimvs-test-run-20260917'),
	resolve(process.cwd(), '..'),
	resolve(tmpdir()),
	realpathSync(tmpdir())
];

function isSafePath(targetPath: string): boolean {
	const absolute = resolve(targetPath);
	const canonical = existsSync(absolute) ? realpathSync(absolute) : absolute;
	return ALLOWED_ROOTS.some((root) => {
		const rel = relative(root, canonical);
		return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
	});
}

export const GET: RequestHandler = async ({ url, request }) => {
	const filePathParam = url.searchParams.get('path');
	if (!filePathParam) {
		return new Response(JSON.stringify({ error: 'path_parameter_required' }), {
			status: 400,
			headers: { 'content-type': 'application/json' }
		});
	}

	let targetPath = filePathParam;
	if (!isAbsolute(targetPath)) {
		targetPath = resolve(process.cwd(), targetPath);
		if (!existsSync(targetPath)) {
			// Also check relative to workspace root
			const workspacePath = resolve(process.cwd(), '..', filePathParam);
			if (existsSync(workspacePath)) {
				targetPath = workspacePath;
			}
		}
	}

	if (!existsSync(targetPath) || !isSafePath(targetPath)) {
		return new Response(JSON.stringify({ error: 'file_not_found_or_forbidden', path: targetPath }), {
			status: 404,
			headers: { 'content-type': 'application/json' }
		});
	}

	const stat = statSync(targetPath);
	if (!stat.isFile()) {
		return new Response(JSON.stringify({ error: 'not_a_file' }), {
			status: 400,
			headers: { 'content-type': 'application/json' }
		});
	}

	const totalSize = stat.size;
	const rangeHeader = request.headers.get('range');

	if (rangeHeader) {
		const parts = rangeHeader.replace(/bytes=/, '').split('-');
		const start = parseInt(parts[0], 10);
		const end = parts[1] ? parseInt(parts[1], 10) : totalSize - 1;

		if (isNaN(start) || start >= totalSize || end >= totalSize || start > end) {
			return new Response(null, {
				status: 416,
				headers: { 'Content-Range': `bytes */${totalSize}` }
			});
		}

		const chunkSize = end - start + 1;
		const nodeStream = createReadStream(targetPath, { start, end });
		const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;

		return new Response(webStream, {
			status: 206,
			headers: {
				'Content-Range': `bytes ${start}-${end}/${totalSize}`,
				'Accept-Ranges': 'bytes',
				'Content-Length': String(chunkSize),
				'Content-Type': 'video/mp4'
			}
		});
	}

	const nodeStream = createReadStream(targetPath);
	const webStream = Readable.toWeb(nodeStream) as unknown as ReadableStream;

	return new Response(webStream, {
		status: 200,
		headers: {
			'Accept-Ranges': 'bytes',
			'Content-Length': String(totalSize),
			'Content-Type': 'video/mp4'
		}
	});
};
