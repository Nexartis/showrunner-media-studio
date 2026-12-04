// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, join, relative, resolve, sep } from 'node:path';

const VIDEO_EXT_RE = /\.(mp4|mov|m4v|webm|mkv)$/iu;
const SKIP_DIR_NAMES = new Set([
	'$RECYCLE.BIN',
	'System Volume Information',
	'.Trashes',
	'.Spotlight-V100',
	'.fseventsd',
	'.TemporaryItems'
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
	name: string;
	root: string;
	totalFiles: number;
	folders: Array<{ name: string; count: number }>;
}

interface CachedScan {
	volumeName: string;
	volumeRoot: string;
	scannedAt: number;
	entries: Omit<ExternalDriveEntry, 'admittedId'>[];
	folders: Array<{ name: string; count: number }>;
}

let cachedScan: CachedScan | null = null;
const CACHE_TTL_MS = 60_000;

export function discoverMountedExternalVolumes(): Array<{ name: string; root: string }> {
	const volumesRoot = '/Volumes';
	if (!existsSync(volumesRoot)) return [];
	try {
		const list = readdirSync(volumesRoot, { withFileTypes: true })
			.filter((ent) => !ent.name.startsWith('.') && !SKIP_VOLUMES.has(ent.name))
			.map((ent) => ({ name: ent.name, root: join(volumesRoot, ent.name) }))
			.filter(({ root }) => {
				try {
					const st = lstatSync(root);
					if (st.isSymbolicLink()) return false;
					return st.isDirectory();
				} catch {
					return false;
				}
			});
		// Prioritize LunaVega drives first when multiple volumes are connected
		list.sort((a, b) => {
			const al = /luna/iu.test(a.name) ? 0 : 1;
			const bl = /luna/iu.test(b.name) ? 0 : 1;
			return al - bl || a.name.localeCompare(b.name);
		});
		return list;
	} catch {
		return [];
	}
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

function scanVolume(volumeName: string, volumeRoot: string): CachedScan {
	const entries: Omit<ExternalDriveEntry, 'admittedId'>[] = [];
	const folderCounts = new Map<string, number>();

	const walk = (dir: string, topFolder: string) => {
		let dirEntries;
		try {
			dirEntries = readdirSync(dir, { withFileTypes: true });
		} catch {
			return;
		}
		for (const ent of dirEntries) {
			if (ent.name.startsWith('.') || SKIP_DIR_NAMES.has(ent.name)) continue;
			const full = join(dir, ent.name);
			if (ent.isDirectory()) {
				const bucket = topFolder || ent.name;
				walk(full, bucket);
			} else if (VIDEO_EXT_RE.test(ent.name)) {
				let size: number;
				let mtimeMs: number;
				try {
					const st = statSync(full);
					if (!st.isFile() || st.size <= 0) continue;
					size = st.size;
					mtimeMs = st.mtimeMs;
				} catch {
					continue;
				}
				const folder = topFolder || 'Root Library';
				folderCounts.set(folder, (folderCounts.get(folder) ?? 0) + 1);
				const relPath = relative(volumeRoot, full);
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
					bytes: size,
					modifiedAt: new Date(mtimeMs).toISOString()
				});
			}
		}
	};

	walk(volumeRoot, '');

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
		volumeName,
		volumeRoot,
		scannedAt: Date.now(),
		entries,
		folders
	};
}

export function listExternalDriveEntries(options: {
	q?: string;
	folder?: string;
	kind?: string;
	offset?: number;
	limit?: number;
	refresh?: boolean;
	admittedByPath: Map<string, string>;
}): {
	connected: boolean;
	volume: ExternalDriveVolumeInfo | null;
	items: ExternalDriveEntry[];
	total: number;
	nextOffset: number | null;
} {
	const volumes = discoverMountedExternalVolumes();
	if (volumes.length === 0) {
		cachedScan = null;
		return { connected: false, volume: null, items: [], total: 0, nextOffset: null };
	}

	const primary = volumes[0];
	if (
		options.refresh ||
		!cachedScan ||
		cachedScan.volumeRoot !== primary.root ||
		Date.now() - cachedScan.scannedAt > CACHE_TTL_MS
	) {
		cachedScan = scanVolume(primary.name, primary.root);
	}

	const q = (options.q ?? '').trim().toLowerCase();
	const folder = (options.folder ?? '').trim();
	const kind = (options.kind ?? '').trim();
	const offset = Math.max(0, Math.trunc(options.offset ?? 0));
	const limit = Math.max(1, Math.min(200, Math.trunc(options.limit ?? 60)));

	const filtered = cachedScan.entries.filter((entry) => {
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
			name: cachedScan.volumeName,
			root: cachedScan.volumeRoot,
			totalFiles: cachedScan.entries.length,
			folders: cachedScan.folders
		},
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

	const sha256 = createHash('sha256').update(readFileSync(real)).digest('hex');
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
