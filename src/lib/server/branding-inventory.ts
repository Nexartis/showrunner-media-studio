// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	readFileSync,
	readdirSync,
	renameSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

export interface BrandingInventoryLabel {
	title: string;
	artist: string;
	handle: string;
	platform: string;
	template: string;
}

export interface BrandingInventoryItem {
	sourceSha256: string;
	fileName: string;
	filePath: string;
	byteLength: number;
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	codec: string | null;
	modifiedAt: string;
	isTest: boolean;
	probeError: string | null;
	brandedPath: string | null;
	label: BrandingInventoryLabel;
}

interface HashCacheEntry {
	size: number;
	mtimeMs: number;
	sha256: string;
}

interface ManifestEntry {
	source?: string;
	title?: string;
	creator?: string;
	artist?: string;
	handles?: string;
	handle?: string;
	platform?: string;
	template?: string;
}

function hashCachePath(): string {
	return (
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE ??
		resolve(process.cwd(), '.media-studio/branding-hashes.json')
	);
}

function loadHashCache(): Record<string, HashCacheEntry> {
	const path = hashCachePath();
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8'));
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		// The hash cache is derived state; a missing or corrupt cache costs a
		// re-hash and must never block the label inventory.
		return {};
	}
}

function saveHashCache(cache: Record<string, HashCacheEntry>): void {
	const path = hashCachePath();
	mkdirSync(dirname(path), { recursive: true });
	const temp = `${path}.${process.pid}.tmp`;
	writeFileSync(temp, `${JSON.stringify(cache, null, 2)}\n`, { mode: 0o600 });
	renameSync(temp, path);
}

function contentSha(
	filePath: string,
	size: number,
	mtimeMs: number,
	cache: Record<string, HashCacheEntry>
): string {
	const cached = cache[filePath];
	if (
		cached &&
		cached.size === size &&
		cached.mtimeMs === mtimeMs &&
		/^[a-f0-9]{64}$/.test(cached.sha256)
	) {
		return cached.sha256;
	}
	const sha256 = createHash('sha256').update(readFileSync(filePath)).digest('hex');
	cache[filePath] = { size, mtimeMs, sha256 };
	return sha256;
}

function labelManifestPath(root: string): string | null {
	const candidates = [
		process.env.MEDIA_STUDIO_LABEL_MANIFEST,
		join(root, '_label-manifest.json'),
		join(root, 'label-manifest.json'),
		join(process.cwd(), '.media-studio', 'label-manifest.json')
	].filter((value): value is string => Boolean(value));
	return candidates.find((candidate) => existsSync(candidate)) ?? null;
}

function loadManifest(root: string): {
	path: string | null;
	byName: Map<string, ManifestEntry>;
	byPath: Map<string, ManifestEntry>;
} {
	const path = labelManifestPath(root);
	const byName = new Map<string, ManifestEntry>();
	const byPath = new Map<string, ManifestEntry>();
	if (!path) return { path, byName, byPath };
	try {
		const parsed = JSON.parse(readFileSync(path, 'utf8'));
		const entries = Array.isArray(parsed)
			? parsed
			: Array.isArray(parsed?.entries)
				? parsed.entries
				: [];
		for (const entry of entries as ManifestEntry[]) {
			if (!entry || typeof entry.source !== 'string') continue;
			byPath.set(entry.source, entry);
			byName.set(basename(entry.source), entry);
		}
	} catch {
		// A malformed manifest must not block the curator; the filename proposal remains visible.
	}
	return { path, byName, byPath };
}

function inferLabel(fileName: string): BrandingInventoryLabel {
	const stem = fileName
		.replace(/\.(mp4|mov|m4v)$/i, '')
		.replace(/__upload-[A-Za-z0-9]+$/i, '')
		.replace(/___?upload-[A-Za-z0-9]+$/i, '')
		.replace(/[_-]+/g, ' ')
		.replace(/\s+/g, ' ')
		.trim();
	const byMatch = stem.match(/^(.*?)\s+by\s+(.+)$/i);
	if (byMatch) {
		return {
			title: byMatch[1].trim(),
			artist: byMatch[2].trim(),
			handle: '',
			platform: 'X',
			template: 'aimvs-music-video-v1'
		};
	}
	const splitMatch = stem.match(/^(.+?)\s+[—–-]\s+(.+)$/);
	if (splitMatch) {
		return {
			title: splitMatch[2].trim(),
			artist: splitMatch[1].trim(),
			handle: '',
			platform: 'X',
			template: 'aimvs-music-video-v1'
		};
	}
	return {
		title: stem || fileName,
		artist: 'AIMVS Creator',
		handle: '',
		platform: 'X',
		template: 'aimvs-music-video-v1'
	};
}

function labelFor(
	filePath: string,
	fileName: string,
	manifest: { byName: Map<string, ManifestEntry>; byPath: Map<string, ManifestEntry> }
): BrandingInventoryLabel {
	const entry = manifest.byPath.get(filePath) ?? manifest.byName.get(fileName);
	if (entry) {
		return {
			title: String(entry.title ?? '').trim() || inferLabel(fileName).title,
			artist: String(entry.creator ?? entry.artist ?? '').trim() || 'AIMVS Creator',
			handle: (() => {
				const raw = String(entry.handles ?? entry.handle ?? '').trim();
				if (!raw) return '';
				if (/^X:\s*@/.test(raw)) return raw;
				return `X: ${raw.startsWith('@') ? raw : `@${raw}`}`;
			})(),
			platform: String(entry.platform ?? 'X').trim() || 'X',
			template: String(entry.template ?? 'aimvs-music-video-v1').trim() || 'aimvs-music-video-v1'
		};
	}
	return inferLabel(fileName);
}

interface ProbeResult {
	durationSeconds: number | null;
	width: number | null;
	height: number | null;
	codec: string | null;
	error: string | null;
}

interface ProbeCacheEntry extends ProbeResult {
	size: number;
	mtimeMs: number;
}

const MAX_PROBE_CACHE_ENTRIES = 500;
const probeCache = new Map<string, ProbeCacheEntry>();

export function clearBrandingProbeCache(): void {
	probeCache.clear();
}

function probe(filePath: string, size: number, mtimeMs: number): ProbeResult {
	const cached = probeCache.get(filePath);
	if (cached && cached.size === size && cached.mtimeMs === mtimeMs) {
		probeCache.delete(filePath);
		probeCache.set(filePath, cached);
		return {
			durationSeconds: cached.durationSeconds,
			width: cached.width,
			height: cached.height,
			codec: cached.codec,
			error: cached.error
		};
	}
	const result = spawnSync(
		'ffprobe',
		[
			'-v',
			'error',
			'-show_entries',
			'format=duration:stream=codec_type,codec_name,width,height',
			'-of',
			'json',
			filePath
		],
		{ encoding: 'utf8', timeout: 20_000 }
	);
	let probeResult: ProbeResult;
	if (result.status !== 0) {
		probeResult = {
			durationSeconds: null,
			width: null,
			height: null,
			codec: null,
			error: result.stderr?.trim().slice(0, 400) || 'probe_failed'
		};
	} else {
		try {
			const parsed = JSON.parse(result.stdout) as {
				format?: { duration?: string };
				streams?: Array<{
					codec_type?: string;
					codec_name?: string;
					width?: number;
					height?: number;
				}>;
			};
			const video = parsed.streams?.find((stream) => stream.codec_type === 'video');
			const duration = Number(parsed.format?.duration);
			probeResult = {
				durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : null,
				width: video?.width ?? null,
				height: video?.height ?? null,
				codec: video?.codec_name ?? null,
				error: null
			};
		} catch {
			probeResult = {
				durationSeconds: null,
				width: null,
				height: null,
				codec: null,
				error: 'probe_json_invalid'
			};
		}
	}
	probeCache.delete(filePath);
	while (probeCache.size >= MAX_PROBE_CACHE_ENTRIES) {
		const oldest = probeCache.keys().next();
		if (oldest.done) break;
		probeCache.delete(oldest.value);
	}
	probeCache.set(filePath, { ...probeResult, size, mtimeMs });
	return probeResult;
}

function findBrandedPath(root: string, fileName: string): string | null {
	const stem = fileName.replace(/(\.mp4|\.mov|\.m4v)$/i, '');
	let entries: Array<{ name: string; isDirectory: () => boolean }>;
	try {
		entries = readdirSync(root, { withFileTypes: true });
	} catch {
		// An unreadable intake root yields no prior branded output; the review row
		// still renders from the source file and the curator sees `branded: false`.
		return null;
	}
	for (const entry of entries) {
		if (!entry.isDirectory() || !entry.name.startsWith('_branded')) continue;
		const candidate = join(root, entry.name, `${stem}__music-video.mp4`);
		if (existsSync(candidate)) return candidate;
	}
	return null;
}

export function scanIncomingVideos(root: string): {
	root: string;
	manifestPath: string | null;
	items: BrandingInventoryItem[];
} {
	const manifest = loadManifest(root);
	const hashCache = loadHashCache();
	let hashCacheDirty = false;
	const entries = readdirSync(root, { withFileTypes: true })
		.filter((entry) => entry.isFile() && /\.(mp4|mov|m4v)$/i.test(entry.name))
		.sort((a, b) => a.name.localeCompare(b.name));

	const items = entries.map((entry) => {
		const filePath = join(root, entry.name);
		const stat = statSync(filePath);
		const probeResult =
			stat.size > 0
				? probe(filePath, stat.size, stat.mtimeMs)
				: {
						durationSeconds: null,
						width: null,
						height: null,
						codec: null,
						error: 'zero_byte_source'
					};
		const before = hashCache[filePath];
		const hash = contentSha(filePath, stat.size, stat.mtimeMs, hashCache);
		if (!before || before.sha256 !== hash) hashCacheDirty = true;
		return {
			sourceSha256: hash,
			fileName: entry.name,
			filePath,
			byteLength: stat.size,
			durationSeconds: probeResult.durationSeconds,
			width: probeResult.width,
			height: probeResult.height,
			codec: probeResult.codec,
			modifiedAt: stat.mtime.toISOString(),
			isTest: /(^invite[_-]|^temp[_-]|^test[_-]|dev[_-]test)/i.test(entry.name),
			probeError: probeResult.error,
			brandedPath: findBrandedPath(root, entry.name),
			label: labelFor(filePath, entry.name, manifest)
		};
	});
	if (hashCacheDirty) saveHashCache(hashCache);
	return { root, manifestPath: manifest.path, items };
}
