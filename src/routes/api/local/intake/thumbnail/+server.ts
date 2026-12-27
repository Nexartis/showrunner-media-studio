// SPDX-License-Identifier: MIT
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { extname, isAbsolute, join, resolve } from 'node:path';
import * as env from '$app/env/private';
import { refusalBody } from '$lib/server/api-response';
import { checkContainment, resolveMediaRoots } from '$lib/server/media-boundary';
import type { RequestHandler } from './$types';
import { requireLocalControlPlane } from '../../_control-plane';

const VIDEO_EXTS = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const JSON_HEADERS = { 'content-type': 'application/json' } as const;
const THUMB_CACHE_VERSION = 'v2';
// Tiny JPEGs (<5.5 KB at 960px wide) are almost always pure-black intro fade frames.
const MIN_NON_BLACK_BYTES = 5_500;

const inflight = new Map<string, Promise<string | null>>();

function detectLetterboxCrop(
	ffmpegBin: string,
	inputPath: string,
	seekSeconds: string
): Promise<string | null> {
	return new Promise((resolveCrop) => {
		const child = spawn(
			ffmpegBin,
			[
				'-hide_banner',
				'-ss',
				seekSeconds,
				'-i',
				inputPath,
				'-frames:v',
				'3',
				'-vf',
				'cropdetect=24:16:0',
				'-f',
				'null',
				'-'
			],
			{ stdio: ['ignore', 'ignore', 'pipe'] }
		);
		let stderr = '';
		child.stderr?.on('data', (chunk: Buffer) => {
			if (stderr.length < 16_384) stderr += chunk.toString('utf8');
		});
		const timer = setTimeout(() => {
			try {
				child.kill('SIGKILL');
			} catch {
				// ignore
			}
			resolveCrop(null);
		}, 6_000);
		child.once('error', () => {
			clearTimeout(timer);
			resolveCrop(null);
		});
		child.once('close', () => {
			clearTimeout(timer);
			const matches = [...stderr.matchAll(/crop=(\d+):(\d+):(\d+):(\d+)/g)];
			const last = matches.at(-1);
			if (!last) {
				resolveCrop(null);
				return;
			}
			const w = Number(last[1]);
			const h = Number(last[2]);
			const x = Number(last[3]);
			const y = Number(last[4]);
			// Only apply crop if it trims a meaningful letterbox/pillarbox while keeping real frame area.
			if (w >= 320 && h >= 180 && (x > 8 || y > 8)) {
				resolveCrop(`crop=${w}:${h}:${x}:${y}`);
				return;
			}
			resolveCrop(null);
		});
	});
}

function runFfmpegFrame(
	ffmpegBin: string,
	inputPath: string,
	outputPath: string,
	seekSeconds: string,
	cropFilter: string | null
): Promise<number> {
	return new Promise((resolveBytes) => {
		const vf = cropFilter ? `${cropFilter},scale=960:-2` : 'scale=960:-2';
		const child = spawn(
			ffmpegBin,
			[
				'-hide_banner',
				'-loglevel',
				'error',
				'-y',
				'-ss',
				seekSeconds,
				'-i',
				inputPath,
				'-frames:v',
				'1',
				'-vf',
				vf,
				'-q:v',
				'3',
				outputPath
			],
			{ stdio: 'ignore' }
		);
		const timer = setTimeout(() => {
			try {
				child.kill('SIGKILL');
			} catch {
				// ignore
			}
			resolveBytes(0);
		}, 12_000);
		child.once('error', () => {
			clearTimeout(timer);
			resolveBytes(0);
		});
		child.once('close', (code) => {
			clearTimeout(timer);
			if (code === 0 && existsSync(outputPath)) {
				try {
					resolveBytes(statSync(outputPath).size);
					return;
				} catch {
					resolveBytes(0);
					return;
				}
			}
			resolveBytes(0);
		});
	});
}

async function ensureCachedThumbnail(
	ffmpegBin: string,
	canonicalVideoPath: string,
	cacheFilePath: string
): Promise<string | null> {
	if (existsSync(cacheFilePath)) {
		try {
			if (statSync(cacheFilePath).size > 0) return cacheFilePath;
		} catch {
			// regenerate
		}
	}
	const existing = inflight.get(cacheFilePath);
	if (existing) return existing;

	const work = (async () => {
		try {
			// Prefer mid-video frames so intro fades-from-black never yield black cards,
			// falling back cleanly to earlier timestamps for short clips.
			const seekCandidates = ['00:00:15', '00:00:30', '00:00:06', '00:00:02', '00:00:00'];
			let bestSize = 0;
			for (const ts of seekCandidates) {
				const crop = await detectLetterboxCrop(ffmpegBin, canonicalVideoPath, ts);
				const bytes = await runFfmpegFrame(
					ffmpegBin,
					canonicalVideoPath,
					cacheFilePath,
					ts,
					crop
				);
				if (bytes >= MIN_NON_BLACK_BYTES) {
					return cacheFilePath;
				}
				if (bytes > bestSize) {
					bestSize = bytes;
				}
			}
			return bestSize > 0 && existsSync(cacheFilePath) ? cacheFilePath : null;
		} finally {
			inflight.delete(cacheFilePath);
		}
	})();
	inflight.set(cacheFilePath, work);
	return work;
}

export const GET: RequestHandler = async (event) => {
	const gate = requireLocalControlPlane(event);
	if (gate instanceof Response) return gate;

	const rawPath = event.url.searchParams.get('path')?.trim() ?? '';
	if (!rawPath) {
		return new Response(
			JSON.stringify(refusalBody('missing_path', 'path query parameter is required')),
			{ status: 400, headers: JSON_HEADERS }
		);
	}

	const runtime: Record<string, unknown> = {
		...process.env,
		...env,
		...(event.platform?.env ?? {})
	};

	let artifactRoot: string;
	let roots: string[];
	try {
		({ artifactRoot, roots } = resolveMediaRoots(runtime));
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		return new Response(
			JSON.stringify(refusalBody('source_media_roots_invalid', message)),
			{ status: 500, headers: JSON_HEADERS }
		);
	}

	let containment = isAbsolute(rawPath)
		? checkContainment(resolve(rawPath), roots)
		: checkContainment(resolve(artifactRoot, rawPath), roots);
	if (!containment.allowed && !isAbsolute(rawPath)) {
		for (const root of roots) {
			const trial = checkContainment(resolve(root, rawPath), roots);
			if (trial.allowed) {
				containment = trial;
				break;
			}
		}
	}
	if (!containment.allowed) {
		return new Response(
			JSON.stringify(refusalBody(containment.reason, 'Path is outside allowed media roots')),
			{ status: containment.reason === 'source_not_found' ? 404 : 403, headers: JSON_HEADERS }
		);
	}

	const ext = extname(containment.canonical).toLowerCase();
	if (!VIDEO_EXTS.has(ext)) {
		return new Response(
			JSON.stringify(refusalBody('unsupported_media_type', `Thumbnails require a video file (got ${ext})`)),
			{ status: 415, headers: JSON_HEADERS }
		);
	}

	let stat;
	try {
		stat = statSync(containment.canonical);
		if (!stat.isFile()) {
			return new Response(JSON.stringify(refusalBody('source_not_found', 'Not a file')), {
				status: 404,
				headers: JSON_HEADERS
			});
		}
	} catch {
		return new Response(JSON.stringify(refusalBody('source_not_found', 'File not found')), {
			status: 404,
			headers: JSON_HEADERS
		});
	}

	const cacheDir = join(artifactRoot, 'intake-thumbs');
	mkdirSync(cacheDir, { recursive: true });
	const digest = createHash('sha256')
		.update(`${THUMB_CACHE_VERSION}:${containment.canonical}:${stat.size}:${Math.trunc(stat.mtimeMs)}`)
		.digest('hex')
		.slice(0, 32);
	const cacheFile = join(cacheDir, `${digest}.jpg`);

	const ffmpegBin =
		typeof runtime.MEDIA_STUDIO_FFMPEG_PATH === 'string' && runtime.MEDIA_STUDIO_FFMPEG_PATH.trim()
			? runtime.MEDIA_STUDIO_FFMPEG_PATH.trim()
			: 'ffmpeg';

	const generated = await ensureCachedThumbnail(ffmpegBin, containment.canonical, cacheFile);
	if (!generated) {
		return new Response(
			JSON.stringify(refusalBody('thumbnail_extraction_failed', 'Could not extract video frame')),
			{ status: 502, headers: JSON_HEADERS }
		);
	}

	try {
		const bytes = readFileSync(generated);
		return new Response(bytes, {
			status: 200,
			headers: {
				'content-type': 'image/jpeg',
				'content-length': String(bytes.byteLength),
				'cache-control': 'public, max-age=86400'
			}
		});
	} catch {
		return new Response(
			JSON.stringify(refusalBody('thumbnail_read_failed', 'Could not read cached thumbnail')),
			{ status: 500, headers: JSON_HEADERS }
		);
	}
};
