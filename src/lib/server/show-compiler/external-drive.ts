// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	closeSync,
	existsSync,
	lstatSync,
	openSync,
	readdirSync,
	readSync,
	realpathSync,
	statSync
} from 'node:fs';
import { opendir, stat as statAsync } from 'node:fs/promises';
import { basename, extname, join, relative, resolve, sep } from 'node:path';
import { getEnabledStorageLocationsForRole } from '../storage-locations.ts';

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv)$/iu;
const SKIP_DIR_NAMES = new Set([
	'$RECYCLE.BIN',
	'System Volume Information',
	'.Trashes',
	'.Spotlight-V100',
	'.fseventsd',
	'.TemporaryItems',
	'#recycle',
	'@eaDir',
	'@tmp',
	'.streams'
]);
const SKIP_VOLUMES = new Set(['Macintosh HD', 'Preboot', 'Recovery', 'VM', 'Update']);
const BUMPER_HINT_RE = /\b(bumper|end\s*cap|endcap|ident|premiere|viewer\s*discretion|parody|sponsor|roku|promo|opening|intro|outro)\b/iu;

export interface ExternalDriveEntry {
	path: string;
	relPath: string;
	fileName: string;
	folder: string;
	title: string;
	artist: string;
	kind: 'clip' | 'bumper';
	bytes: number;
	modifiedAt: string;
	admittedId: string | null;
}

export interface ExternalDriveVolumeInfo {
	id?: string;
	name: string;
	root: string;
	kind?: 'local' | 'external' | 'nas';
	totalFiles: number;
	truncated?: boolean;
	folders: Array<{ name: string; count: number }>;
}

export interface ExternalVolumeDescriptor {
	id: string;
	name: string;
	root: string;
	kind: 'local' | 'external' | 'nas';
	maxScanDepth: number;
}

interface CachedScan {
	volumeId: string;
	volumeName: string;
	volumeRoot: string;
	volumeKind: 'local' | 'external' | 'nas';
	scannedAt: number;
	truncated: boolean;
	entries: Omit<ExternalDriveEntry, 'admittedId'>[];
	folders: Array<{ name: string; count: number }>;
}

const scanCacheByRoot = new Map<string, CachedScan>();
const CACHE_TTL_MS = 60_000;

export function discoverMountedExternalVolumes(): ExternalVolumeDescriptor[] {
	const results: ExternalVolumeDescriptor[] = [];
	const seenRoots = new Set<string>();

	// 1. User-configured storage locations assigned the `media_library` role come first
	try {
		for (const loc of getEnabledStorageLocationsForRole('media_library')) {
			const root = resolve(loc.path);
			if (seenRoots.has(root)) continue;
			seenRoots.add(root);
			results.push({
				id: loc.id,
				name: loc.label,
				root,
				kind: loc.kind,
				maxScanDepth: loc.maxScanDepth
			});
		}
	} catch {
		// Fall back to /Volumes discovery
	}

	// 2. Also surface any mounted external volumes under /Volumes not yet configured
	const volumesRoot = '/Volumes';
	if (existsSync(volumesRoot)) {
		try {
			const discovered = readdirSync(volumesRoot, { withFileTypes: true })
				.filter((ent) => !ent.name.startsWith('.') && !SKIP_VOLUMES.has(ent.name))
				.map((ent) => ({ name: ent.name, root: resolve(join(volumesRoot, ent.name)) }))
				.filter(({ root }) => {
					if (seenRoots.has(root)) return false;
					try {
						const st = lstatSync(root);
						if (st.isSymbolicLink()) return false;
						return st.isDirectory();
					} catch {
						return false;
					}
				});
			discovered.sort((a, b) => {
				const al = /luna/iu.test(a.name) ? 0 : 1;
				const bl = /luna/iu.test(b.name) ? 0 : 1;
				return al - bl || a.name.localeCompare(b.name);
			});
			for (const vol of discovered) {
				seenRoots.add(vol.root);
				results.push({
					id: `vol-${vol.name}`,
					name: vol.name,
					root: vol.root,
					kind: 'external',
					maxScanDepth: 6
				});
			}
		} catch {
			// Ignore /Volumes errors
		}
	}

	return results;
}

function parseArtistAndTitle(fileName: string, folder: string): { artist: string; title: string } {
	const stem = basename(fileName, extname(fileName))
		.replace(/\s*\(\d+\)\s*$/u, '')
		.replace(/[_-]+branded$/iu, '')
		.trim();
	const isBumperFolder = /bumper/iu.test(folder);

	// Pattern 1: "Artist - Title"
	const dashMatch = stem.match(/^([^–—-]{2,48})\s+[-–—]\s+(.{2,})$/u);
	if (dashMatch) {
		return {
			artist: dashMatch[1].replace(/_/g, ' ').trim(),
			title: dashMatch[2].replace(/_/g, ' ').trim()
		};
	}

	// Pattern 2: "Artist_Title_Words" (common on LunaVega888 root: e.g. NahPlaya_Whole_team.mp4)
	if (!isBumperFolder && stem.includes('_')) {
		const parts = stem.split('_').filter(Boolean);
		if (parts.length >= 2 && parts[0].length >= 2 && parts[0].length <= 32) {
			const artist = parts[0].replace(/([a-z])([A-Z])/gu, '$1 $2').trim();
			const title = parts.slice(1).join(' ').replace(/\s+/gu, ' ').trim();
			if (title.length >= 2) {
				return { artist, title };
			}
		}
	}

	const cleanTitle = stem.replace(/_/g, ' ').replace(/\s+/gu, ' ').trim() || fileName;
	return {
		artist: isBumperFolder ? 'Luna Vega' : 'External Drive',
		title: cleanTitle
	};
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((resolvePromise) => {
				timer = setTimeout(() => resolvePromise(fallback), ms);
			})
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

async function scanVolumeAsync(vol: ExternalVolumeDescriptor): Promise<CachedScan> {
	const entries: Omit<ExternalDriveEntry, 'admittedId'>[] = [];
	const folderCounts = new Map<string, number>();
	const maxFiles = vol.kind === 'nas' ? 1500 : 8000;
	const maxEntriesPerDir = vol.kind === 'nas' ? 1500 : 20000;
	const maxDurationMs = vol.kind === 'nas' ? 3500 : 12000;
	const opTimeoutMs = vol.kind === 'nas' ? 2000 : 5000;
	const startedAt = Date.now();
	let truncated = false;

	const walk = async (dir: string, topFolder: string, depth: number): Promise<void> => {
		if (truncated || depth > vol.maxScanDepth) return;
		if (entries.length >= maxFiles || Date.now() - startedAt > maxDurationMs) {
			truncated = true;
			return;
		}
		const handle = await withTimeout(
			opendir(dir).catch(() => null),
			opTimeoutMs,
			null
		);
		if (!handle) {
			if (Date.now() - startedAt > maxDurationMs) truncated = true;
			return;
		}
		const subdirs: Array<{ path: string; bucket: string }> = [];
		let seenInDir = 0;
		try {
			for (;;) {
				if (
					entries.length >= maxFiles ||
					seenInDir >= maxEntriesPerDir ||
					Date.now() - startedAt > maxDurationMs
				) {
					truncated = true;
					break;
				}
				const ent = await withTimeout(
					handle.read().catch(() => null),
					opTimeoutMs,
					null
				);
				if (!ent) break;
				seenInDir += 1;
				if (ent.name.startsWith('.') || SKIP_DIR_NAMES.has(ent.name)) continue;
				const full = join(dir, ent.name);
				if (ent.isDirectory()) {
					subdirs.push({ path: full, bucket: topFolder || ent.name });
				} else if (VIDEO_EXT_RE.test(ent.name)) {
					const st = await withTimeout(
						statAsync(full).catch(() => null),
						opTimeoutMs,
						null
					);
					if (!st || !st.isFile() || st.size <= 0) continue;
					const folder = topFolder || 'Root Library';
					folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
					const relPath = relative(vol.root, full);
					const { artist, title } = parseArtistAndTitle(ent.name, folder);
					const isBumper =
						folder.toLowerCase().includes('bumper') || BUMPER_HINT_RE.test(ent.name);
					entries.push({
						path: full,
						relPath,
						fileName: ent.name,
						folder,
						title,
						artist,
						kind: isBumper ? 'bumper' : 'clip',
						bytes: st.size,
						modifiedAt: new Date(st.mtimeMs).toISOString()
					});
				}
			}
		} finally {
			await handle.close().catch(() => {});
		}
		for (const sub of subdirs) {
			if (truncated || Date.now() - startedAt > maxDurationMs) {
				truncated = true;
				break;
			}
			await walk(sub.path, sub.bucket, depth + 1);
		}
	};

	await walk(vol.root, '', 0);

	// Sort newest modified first so fresh files surface quickly
	entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.title.localeCompare(b.title));

	const folders = [...folderCounts.entries()]
		.map(([name, count]) => ({ name, count }))
		.sort((a, b) => {
			if (a.name === 'Root Library') return -1;
			if (b.name === 'Root Library') return 1;
			if (a.name === '_Bumpers') return -1;
			if (b.name === '_Bumpers') return 1;
			return b.count - a.count;
		});

	return {
		volumeId: vol.id,
		volumeName: vol.name,
		volumeRoot: vol.root,
		volumeKind: vol.kind,
		scannedAt: Date.now(),
		truncated,
		entries,
		folders
	};
}

export async function listExternalDriveEntries(options: {
	q?: string;
	folder?: string;
	kind?: string;
	volume?: string;
	offset?: number;
	limit?: number;
	refresh?: boolean;
	admittedByPath: Map<string, string>;
}): Promise<{
	connected: boolean;
	volume: ExternalDriveVolumeInfo | null;
	volumes: Array<{ id: string; name: string; root: string; kind: 'local' | 'external' | 'nas' }>;
	items: ExternalDriveEntry[];
	total: number;
	nextOffset: number | null;
}> {
	const volumes = discoverMountedExternalVolumes();
	if (volumes.length === 0) {
		scanCacheByRoot.clear();
		return { connected: false, volume: null, volumes: [], items: [], total: 0, nextOffset: null };
	}

	const requestedVol = (options.volume ?? '').trim();
	const selected =
		(requestedVol
			? volumes.find(
					(v) => v.id === requestedVol || v.root === requestedVol || v.name === requestedVol
				)
			: null) ?? volumes[0]!;

	let cached = scanCacheByRoot.get(selected.root);
	if (options.refresh || !cached || Date.now() - cached.scannedAt > CACHE_TTL_MS) {
		cached = await scanVolumeAsync(selected);
		scanCacheByRoot.set(selected.root, cached);
	}

	const q = (options.q ?? '').trim().toLowerCase();
	const folder = (options.folder ?? '').trim();
	const kind = (options.kind ?? '').trim();
	const offset = Math.max(0, Math.trunc(options.offset ?? 0));
	const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 60)));

	const filtered = cached.entries.filter((entry) => {
		if (folder && entry.folder !== folder) return false;
		if (kind === 'clip' && entry.kind !== 'clip') return false;
		if (kind === 'bumper' && entry.kind !== 'bumper') return false;
		if (q) {
			const hay = `${entry.title} ${entry.artist} ${entry.fileName} ${entry.folder}`.toLowerCase();
			if (!q.split(/\s+/u).every((term) => hay.includes(term))) return false;
		}
		return true;
	});

	const slice = filtered.slice(offset, offset + limit).map((entry) => ({
		...entry,
		admittedId: options.admittedByPath.get(resolve(entry.path)) ?? null
	}));

	return {
		connected: true,
		volume: {
			id: cached.volumeId,
			name: cached.volumeName,
			root: cached.volumeRoot,
			kind: cached.volumeKind,
			totalFiles: cached.entries.length,
			truncated: cached.truncated,
			folders: cached.folders
		},
		volumes: volumes.map((v) => ({ id: v.id, name: v.name, root: v.root, kind: v.kind })),
		items: slice,
		total: filtered.length,
		nextOffset: offset + slice.length < filtered.length ? offset + slice.length : null
	};
}

export function probeExternalDriveVideo(filePath: string): {
	durationSeconds: number;
	width: number;
	height: number;
	fps: number;
	videoCodec: string;
	audioCodec: string | null;
	hasAudio: boolean;
	sha256: string;
	bytes: number;
	mtimeMs: number;
	title: string;
	artist: string;
	kind: 'clip' | 'bumper';
	folder: string;
	volumeName: string;
} {
	const volumes = discoverMountedExternalVolumes();
	const requested = resolve(filePath);
	const matchedVolume = volumes.find(
		(v) => requested.startsWith(`${resolve(v.root)}${sep}`) && existsSync(requested)
	);
	if (!matchedVolume) {
		throw new Error('external_drive_file_not_found');
	}
	const real = realpathSync(requested);
	const realRoot = realpathSync(matchedVolume.root);
	if (!real.startsWith(`${realRoot}${sep}`) || !VIDEO_EXT_RE.test(real)) {
		throw new Error('external_drive_file_invalid');
	}
	const st = statSync(real);
	if (!st.isFile() || st.size <= 0) {
		throw new Error('external_drive_file_empty');
	}

	const ffprobeBin = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
	const stdout = execFileSync(
		ffprobeBin,
		[
			'-v',
			'error',
			'-show_entries',
			'format=duration:stream=codec_type,codec_name,width,height,r_frame_rate,duration',
			'-of',
			'json',
			real
		],
		{ encoding: 'utf8', timeout: 20_000, maxBuffer: 1024 * 1024 }
	);
	const parsed = JSON.parse(stdout) as {
		format?: { duration?: string };
		streams?: Array<{
			codec_type?: string;
			codec_name?: string;
			width?: number;
			height?: number;
			r_frame_rate?: string;
			duration?: string;
		}>;
	};
	const video = (parsed.streams ?? []).find((s) => s.codec_type === 'video');
	const audio = (parsed.streams ?? []).find((s) => s.codec_type === 'audio');
	const vDur = Number(video?.duration);
	const fDur = Number(parsed.format?.duration);
	const durationSeconds =
		Number.isFinite(vDur) && vDur > 0 ? vDur : Number.isFinite(fDur) && fDur > 0 ? fDur : 0;
	if (!durationSeconds || !video?.width || !video?.height) {
		throw new Error('external_drive_probe_failed');
	}

	let fps = 30;
	if (video.r_frame_rate && video.r_frame_rate.includes('/')) {
		const [n, d] = video.r_frame_rate.split('/').map(Number);
		if (d > 0 && Number.isFinite(n / d)) fps = Math.round((n / d) * 100) / 100;
	}

	const hash = createHash('sha256');
	const fd = openSync(real, 'r');
	try {
		const chunk = Buffer.allocUnsafe(1024 * 1024);
		for (;;) {
			const bytesRead = readSync(fd, chunk, 0, chunk.length, null);
			if (bytesRead <= 0) break;
			hash.update(bytesRead === chunk.length ? chunk : chunk.subarray(0, bytesRead));
		}
	} finally {
		closeSync(fd);
	}
	const sha256 = hash.digest('hex');
	const rel = relative(realRoot, real);
	const folder = rel.includes(sep) ? rel.split(sep)[0] : 'Root Library';
	const { artist, title } = parseArtistAndTitle(basename(real), folder);
	const isBumper =
		folder.toLowerCase().includes('bumper') ||
		BUMPER_HINT_RE.test(basename(real)) ||
		durationSeconds < 45;

	return {
		durationSeconds,
		width: video.width,
		height: video.height,
		fps,
		videoCodec: video.codec_name || 'h264',
		audioCodec: audio?.codec_name || null,
		hasAudio: Boolean(audio),
		sha256,
		bytes: st.size,
		mtimeMs: st.mtimeMs,
		title,
		artist,
		kind: isBumper ? 'bumper' : 'clip',
		folder,
		volumeName: matchedVolume.name
	};
}
