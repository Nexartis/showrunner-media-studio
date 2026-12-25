// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { realpath as realpathAsync, stat as statAsync } from 'node:fs/promises';
import { basename, extname, relative, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import {
	discoverMountedVolumesAsync,
	getEnabledStorageLocationsForRole,
	readMountTableAsync,
	readStorageLocations
} from '../storage-locations.ts';

const execFileAsync = promisify(execFile);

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
const BUMPER_HINT_RE =
	/\b(bumper|end\s*cap|endcap|ident|premiere|viewer\s*discretion|parody|sponsor|roku|promo|opening|intro|outro)\b/iu;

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
	scanError?: string | null;
	folders: Array<{ name: string; count: number }>;
}

interface ExternalVolumeDescriptor {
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
	scanError: string | null;
	entries: Omit<ExternalDriveEntry, 'admittedId'>[];
	folders: Array<{ name: string; count: number }>;
}

const scanCacheByKey = new Map<string, CachedScan>();
const MAX_SCAN_CACHE_ENTRIES = 32;
const CACHE_TTL_MS = 60_000;

export function invalidateExternalDriveCache(): void {
	scanCacheByKey.clear();
}

function setBoundedCache(key: string, scan: CachedScan): void {
	if (scanCacheByKey.size >= MAX_SCAN_CACHE_ENTRIES && !scanCacheByKey.has(key)) {
		const oldestKey = scanCacheByKey.keys().next().value;
		if (oldestKey) scanCacheByKey.delete(oldestKey);
	}
	scanCacheByKey.set(key, scan);
}

async function discoverMountedExternalVolumesAsync(): Promise<ExternalVolumeDescriptor[]> {
	const results: ExternalVolumeDescriptor[] = [];
	const seenRoots = new Set<string>();
	// Track ALL configured storage roots (including paused or archive-only volumes) so
	// unconfigured /Volumes auto-discovery never resurrects paused or non-media_library drives.
	const allConfiguredRoots = new Set(readStorageLocations().map((loc) => resolve(loc.path)));
	const mounts = await readMountTableAsync();

	// 1. User-configured storage locations assigned the `media_library` role come first
	try {
		for (const loc of getEnabledStorageLocationsForRole('media_library', mounts)) {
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
		// Fall back to mounted volume discovery
	}

	// 2. Also surface unconfigured mounted volumes under /Volumes
	try {
		const discovered = (await discoverMountedVolumesAsync(mounts))
			.filter((vol) => {
				const root = resolve(vol.path);
				return !seenRoots.has(root) && !allConfiguredRoots.has(root);
			})
			.sort((a, b) => a.name.localeCompare(b.name));
		for (const vol of discovered) {
			const root = resolve(vol.path);
			seenRoots.add(root);
			results.push({
				id: `vol-${vol.name}`,
				name: vol.name,
				root,
				kind: vol.kind,
				maxScanDepth: vol.kind === 'nas' ? 3 : 6
			});
		}
	} catch {
		// Ignore discovery errors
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

	// Pattern 2: "Artist_Title_Words"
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
		artist: isBumperFolder ? 'Station Bumper' : 'External Storage',
		title: cleanTitle
	};
}

/** Branded exports can have opaque storage names. Tags supply display text only. */
export function externalDriveCredits(
	fileName: string,
	folder: string,
	tags?: Record<string, unknown>
) {
	const fallback = parseArtistAndTitle(fileName, folder);
	const field = (name: string) => {
		const value = Object.entries(tags ?? {}).find(([key]) => key.toLowerCase() === name)?.[1];
		if (typeof value !== 'string') return '';
		const clean = value.replace(/\s+/gu, ' ').trim();
		return clean.length <= 240 && !/\p{Cc}/u.test(clean) ? clean : '';
	};
	const credit = field('artist');
	return {
		title: field('title') || fallback.title,
		artist: credit || fallback.artist,
		allowCreatorLookup: !credit || credit.toLowerCase() === fallback.artist.toLowerCase()
	};
}

function isSafeSingleFolderName(folder: string): boolean {
	if (!folder) return true;
	if (folder === 'Root Library') return true;
	if (folder === '.' || folder === '..') return false;
	if (folder.includes('/') || folder.includes('\\') || folder.includes('\0')) return false;
	return true;
}

// Isolated worker script executed in a short-lived child process so SMB/NAS I/O
// NEVER occupies StudioRuntime's main event loop or libuv threadpool.
const ISOLATED_SCAN_SCRIPT = `
const fs = require('node:fs');
const path = require('node:path');
const cfg = JSON.parse(process.argv[1]);
const VIDEO_RE = /\\.(mp4|mov|m4v|webm|mkv)$/iu;
const SKIP = new Set(cfg.skipDirs);
const startedAt = Date.now();
const files = [];
const topDirs = [];
const folderCounts = Object.create(null);
let truncated = false;
let scanError = null;

try {
  const rootDir = fs.opendirSync(cfg.root);
  let ent;
  let rootSeen = 0;
  try {
    while ((ent = rootDir.readSync())) {
      rootSeen++;
      if (rootSeen > cfg.maxEntriesPerDir) { truncated = true; break; }
      if (ent.name.startsWith('.') || SKIP.has(ent.name) || ent.isSymbolicLink()) continue;
      const full = path.join(cfg.root, ent.name);
      if (ent.isDirectory()) {
        topDirs.push(ent.name);
        if (!(ent.name in folderCounts)) folderCounts[ent.name] = 0;
      } else if (VIDEO_RE.test(ent.name)) {
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.size > 0) {
            folderCounts['Root Library'] = (folderCounts['Root Library'] || 0) + 1;
            files.push({ full, folder: 'Root Library', fileName: ent.name, bytes: st.size, mtimeMs: st.mtimeMs });
          }
        } catch {}
      }
    }
  } finally {
    try { rootDir.closeSync(); } catch {}
  }
} catch (err) {
  scanError = (err && err.code) ? String(err.code) : 'scan_failed';
}

const queue = [];
if (!scanError) {
  if (cfg.targetFolder && cfg.targetFolder !== 'Root Library') {
    // Strictly validate targetFolder is a real immediate child directory of cfg.root
    if (topDirs.includes(cfg.targetFolder)) {
      queue.push({ dir: path.join(cfg.root, cfg.targetFolder), topFolder: cfg.targetFolder, depth: 1 });
    }
  } else if (!cfg.targetFolder) {
    for (const name of topDirs) {
      queue.push({ dir: path.join(cfg.root, name), topFolder: name, depth: 1 });
    }
  }
}

let globalBudgetHit = false;
while (queue.length > 0 && !globalBudgetHit) {
  if (files.length >= cfg.maxFiles || Date.now() - startedAt > cfg.maxDurationMs) {
    truncated = true;
    globalBudgetHit = true;
    break;
  }
  const { dir, topFolder, depth } = queue.shift();
  if (depth > cfg.maxDepth) continue;
  let handle;
  try { handle = fs.opendirSync(dir); } catch { continue; }
  let seen = 0;
  try {
    let ent;
    while ((ent = handle.readSync())) {
      seen++;
      if (files.length >= cfg.maxFiles || Date.now() - startedAt > cfg.maxDurationMs) {
        truncated = true;
        globalBudgetHit = true;
        break;
      }
      if (seen > cfg.maxEntriesPerDir) {
        // Per-directory cap stops only THIS folder so sibling NAS folders still get scanned
        truncated = true;
        break;
      }
      if (ent.name.startsWith('.') || SKIP.has(ent.name) || ent.isSymbolicLink()) continue;
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (depth < cfg.maxDepth) {
          queue.push({ dir: full, topFolder, depth: depth + 1 });
        }
      } else if (VIDEO_RE.test(ent.name)) {
        try {
          const st = fs.statSync(full);
          if (st.isFile() && st.size > 0) {
            folderCounts[topFolder] = (folderCounts[topFolder] || 0) + 1;
            files.push({ full, folder: topFolder, fileName: ent.name, bytes: st.size, mtimeMs: st.mtimeMs });
          }
        } catch {}
      }
    }
  } finally {
    try { handle.closeSync(); } catch {}
  }
}

process.stdout.write(JSON.stringify({ truncated, scanError, folderCounts, files }));
`;

async function scanVolumeAsync(vol: ExternalVolumeDescriptor, targetFolder = ''): Promise<CachedScan> {
	const safeTargetFolder = isSafeSingleFolderName(targetFolder) ? targetFolder : '';
	const cfg = {
		root: vol.root,
		targetFolder: safeTargetFolder,
		skipDirs: [...SKIP_DIR_NAMES],
		maxDepth: vol.maxScanDepth,
		maxFiles: vol.kind === 'nas' ? 1500 : 8000,
		maxEntriesPerDir: vol.kind === 'nas' ? (safeTargetFolder ? 800 : 200) : 20000,
		maxDurationMs: vol.kind === 'nas' ? 4000 : 10000
	};
	const timeoutMs = vol.kind === 'nas' ? 6000 : 14000;

	let parsed: {
		truncated?: boolean;
		scanError?: string | null;
		folderCounts?: Record<string, number>;
		files?: Array<{ full: string; folder: string; fileName: string; bytes: number; mtimeMs: number }>;
	} = { truncated: true, scanError: null, folderCounts: {}, files: [] };

	try {
		const { stdout } = await execFileAsync(
			process.execPath,
			['-e', ISOLATED_SCAN_SCRIPT, JSON.stringify(cfg)],
			{ timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }
		);
		parsed = JSON.parse(stdout) as typeof parsed;
	} catch (err) {
		const killed = Boolean((err as { killed?: boolean })?.killed);
		parsed = {
			truncated: true,
			scanError: killed
				? 'Storage scan timed out — check macOS Network/Removable Volumes permission or NAS responsiveness.'
				: 'Could not scan storage volume.',
			folderCounts: {},
			files: []
		};
	}

	const entries: Omit<ExternalDriveEntry, 'admittedId'>[] = (parsed.files ?? []).map((f) => {
		const relPath = relative(vol.root, f.full);
		const { artist, title } = parseArtistAndTitle(f.fileName, f.folder);
		const isBumper =
			f.folder.toLowerCase().includes('bumper') || BUMPER_HINT_RE.test(f.fileName);
		return {
			path: f.full,
			relPath,
			fileName: f.fileName,
			folder: f.folder,
			title,
			artist,
			kind: isBumper ? 'bumper' : 'clip',
			bytes: f.bytes,
			modifiedAt: new Date(f.mtimeMs).toISOString()
		};
	});

	entries.sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt) || a.title.localeCompare(b.title));

	const folders = Object.entries(parsed.folderCounts ?? {})
		.map(([name, count]) => ({ name, count }))
		.sort((a, b) => {
			if (a.name === 'Root Library') return -1;
			if (b.name === 'Root Library') return 1;
			if (a.name === '_Bumpers') return -1;
			if (b.name === '_Bumpers') return 1;
			return b.count - a.count || a.name.localeCompare(b.name);
		});

	const friendlyError =
		parsed.scanError === 'EPERM' || parsed.scanError === 'EACCES'
			? 'Permission denied — allow Network/Removable Volumes access for Showrunner Media Studio in macOS Privacy & Security settings.'
			: (parsed.scanError ?? null);

	return {
		volumeId: vol.id,
		volumeName: vol.name,
		volumeRoot: vol.root,
		volumeKind: vol.kind,
		scannedAt: Date.now(),
		truncated: Boolean(parsed.truncated),
		scanError: friendlyError,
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
	const volumes = await discoverMountedExternalVolumesAsync();
	if (volumes.length === 0) {
		scanCacheByKey.clear();
		return { connected: false, volume: null, volumes: [], items: [], total: 0, nextOffset: null };
	}

	const requestedVol = (options.volume ?? '').trim();
	const selected =
		(requestedVol
			? volumes.find(
					(v) => v.id === requestedVol || v.root === requestedVol || v.name === requestedVol
				)
			: null) ?? volumes[0]!;

	const rawFolder = (options.folder ?? '').trim();
	const folder = isSafeSingleFolderName(rawFolder) ? rawFolder : '';
	const cacheKey = selected.kind === 'nas' && folder ? `${selected.root}::${folder}` : selected.root;
	let cached = scanCacheByKey.get(cacheKey);
	if (options.refresh || !cached || Date.now() - cached.scannedAt > CACHE_TTL_MS) {
		cached = await scanVolumeAsync(selected, selected.kind === 'nas' ? folder : '');
		// Never cache failed/permission-denied empty scans so retrying after clicking Allow works immediately
		if (!cached.scanError) {
			setBoundedCache(cacheKey, cached);
		}
	}

	const q = (options.q ?? '').trim().toLowerCase();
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
			scanError: cached.scanError,
			folders: cached.folders
		},
		volumes: volumes.map((v) => ({ id: v.id, name: v.name, root: v.root, kind: v.kind })),
		items: slice,
		total: filtered.length,
		nextOffset: offset + slice.length < filtered.length ? offset + slice.length : null
	};
}

function sha256FileStream(filePath: string): Promise<string> {
	return new Promise((resolveHash, rejectHash) => {
		const hash = createHash('sha256');
		const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
		stream.on('data', (chunk) => hash.update(chunk));
		stream.on('error', rejectHash);
		stream.on('end', () => resolveHash(hash.digest('hex')));
	});
}

export async function probeExternalDriveVideo(filePath: string): Promise<{
	realPath: string;
	allowCreatorLookup: boolean;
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
}> {
	const volumes = await discoverMountedExternalVolumesAsync();
	const requested = resolve(filePath);
	const matchedVolume = volumes.find(
		(v) => requested.startsWith(`${resolve(v.root)}${sep}`) && existsSync(requested)
	);
	if (!matchedVolume) {
		throw new Error('external_drive_file_not_found');
	}
	const real = await realpathAsync(requested);
	const realRoot = await realpathAsync(matchedVolume.root);
	if (!real.startsWith(`${realRoot}${sep}`) || !VIDEO_EXT_RE.test(real)) {
		throw new Error('external_drive_file_invalid');
	}
	const st = await statAsync(real);
	if (!st.isFile() || st.size <= 0) {
		throw new Error('external_drive_file_empty');
	}

	const ffprobeBin = process.env.MEDIA_STUDIO_FFPROBE_PATH?.trim() || 'ffprobe';
	const { stdout } = await execFileAsync(
		ffprobeBin,
		[
			'-v',
			'error',
			'-show_entries',
			'format=duration:format_tags=artist,title:stream=codec_type,codec_name,width,height,r_frame_rate,duration',
			'-of',
			'json',
			real
		],
		{ encoding: 'utf8', timeout: 25_000, maxBuffer: 1024 * 1024 }
	);
	const parsed = JSON.parse(stdout) as {
		format?: { duration?: string; tags?: Record<string, unknown> };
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

	const sha256 = await sha256FileStream(real);
	const rel = relative(realRoot, real);
	const folder = rel.includes(sep) ? rel.split(sep)[0] : 'Root Library';
	const { artist, title, allowCreatorLookup } = externalDriveCredits(
		basename(real),
		folder,
		parsed.format?.tags
	);
	const isBumper =
		folder.toLowerCase().includes('bumper') ||
		BUMPER_HINT_RE.test(basename(real)) ||
		durationSeconds < 45;

	return {
		realPath: real,
		allowCreatorLookup,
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
