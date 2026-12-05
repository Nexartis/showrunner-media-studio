// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// User-Configurable Storage Locations & Roles Registry.
// Lets operators attach local folders, external USB drives, and network NAS shares
// (e.g. Synology SMB mounts under /Volumes) and assign explicit roles:
//   - media_library:     Browsable & admissible in Show Compiler + readable by Media Boundary
//   - published_archive: Long-term archive destination for published broadcast masters before local SSD prune
//   - intake_downloads:  Storage target for Showrunner intake / Brand & Label review downloads
//   - render_scratch:    Scratch / working space for heavy render caches

import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	statfsSync,
	writeFileSync
} from 'node:fs';
import { lstat as lstatAsync, readdir as readdirAsync, statfs as statfsAsync } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { resolveDesktopIntakeRoot } from './local-showrunner-session.ts';

const execFileAsync = promisify(execFile);

export type StorageRole =
	| 'media_library'
	| 'published_archive'
	| 'intake_downloads'
	| 'render_scratch';

export type StorageKind = 'local' | 'external' | 'nas';

export interface StorageRoleMeta {
	id: StorageRole;
	label: string;
	description: string;
}

export const STORAGE_ROLE_CATALOG: StorageRoleMeta[] = [
	{
		id: 'media_library',
		label: 'Media Library',
		description: 'Browse, audition, and admit video clips & bumpers in Show Compiler.'
	},
	{
		id: 'published_archive',
		label: 'Published Archive',
		description: 'Automatically archive published broadcast wheels & manifests before local SSD prune.'
	},
	{
		id: 'intake_downloads',
		label: 'Intake & Downloads',
		description: 'Preferred storage location for Showrunner downloads and branded masters.'
	},
	{
		id: 'render_scratch',
		label: 'Render Scratch',
		description: 'Workspace for heavy intermediate render segments and temporary audio/video buffers.'
	}
];

const VALID_ROLES = new Set<StorageRole>(STORAGE_ROLE_CATALOG.map((r) => r.id));
const VALID_KINDS = new Set<StorageKind>(['local', 'external', 'nas']);

export interface StorageLocation {
	id: string;
	label: string;
	path: string;
	kind: StorageKind;
	smbUrl?: string | null;
	roles: StorageRole[];
	enabled: boolean;
	maxScanDepth: number;
	addedAt: string;
	updatedAt: string;
}

export interface StorageLocationStatus extends StorageLocation {
	online: boolean;
	totalBytes: number | null;
	freeBytes: number | null;
	usedBytes: number | null;
	usedPercent: number | null;
}

export interface DiscoveredVolume {
	name: string;
	path: string;
	kind: StorageKind;
	smbUrl: string | null;
	configuredId: string | null;
	totalBytes: number | null;
	freeBytes: number | null;
	usedPercent: number | null;
}

interface StorageConfigFile {
	schema: 'aimvs-storage-locations/v1';
	updatedAt: string;
	locations: StorageLocation[];
}

const SKIP_VOLUMES = new Set(['Macintosh HD', 'Preboot', 'Recovery', 'VM', 'Update']);
const FORBIDDEN_ROOTS = new Set([
	'/',
	'/System',
	'/Library',
	'/usr',
	'/bin',
	'/sbin',
	'/etc',
	'/private',
	'/var',
	'/dev',
	'/Applications'
]);
const FORBIDDEN_SEGMENTS = new Set(['.ssh', '.aws', '.gnupg', '.kube', '.git']);

export function storageConfigPath(): string {
	const explicit = process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH?.trim();
	if (explicit) return resolve(explicit);
	const intakeRoot = resolveDesktopIntakeRoot();
	return join(dirname(resolve(intakeRoot)), 'storage-locations.json');
}

export function validateStoragePath(rawPath: string): { ok: true; path: string } | { ok: false; error: string } {
	const trimmed = String(rawPath ?? '').trim();
	if (!trimmed || !isAbsolute(trimmed)) {
		return { ok: false, error: 'Storage path must be an absolute filesystem path (e.g. /Volumes/MyNAS).' };
	}
	const resolved = resolve(trimmed);
	if (FORBIDDEN_ROOTS.has(resolved)) {
		return { ok: false, error: `Refusing protected system path: ${resolved}` };
	}
	const segments = resolved.split(/[/\\]+/u).filter(Boolean);
	for (const seg of segments) {
		if (FORBIDDEN_SEGMENTS.has(seg.toLowerCase())) {
			return { ok: false, error: `Refusing protected credential/repo segment: ${seg}` };
		}
	}
	return { ok: true, path: resolved };
}

export function sanitizeSmbUrl(rawUrl: unknown): string | null {
	if (typeof rawUrl !== 'string') return null;
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	if (!/^smb:\/\/[a-zA-Z0-9._@:%/-]+$/u.test(trimmed)) return null;
	return trimmed;
}

function sanitizeRoles(raw: unknown): StorageRole[] {
	if (!Array.isArray(raw)) return ['media_library'];
	const out: StorageRole[] = [];
	const seen = new Set<StorageRole>();
	for (const item of raw) {
		if (typeof item === 'string' && VALID_ROLES.has(item as StorageRole)) {
			const role = item as StorageRole;
			if (!seen.has(role)) {
				seen.add(role);
				out.push(role);
			}
		}
	}
	return out;
}

function sanitizeKind(raw: unknown, pathValue: string, smbUrl?: string | null): StorageKind {
	if (typeof raw === 'string' && VALID_KINDS.has(raw as StorageKind)) {
		return raw as StorageKind;
	}
	if (smbUrl) return 'nas';
	if (pathValue.startsWith('/Volumes/')) return 'external';
	return 'local';
}

function sanitizeLocation(raw: Partial<StorageLocation>): StorageLocation | null {
	if (!raw || typeof raw.path !== 'string') return null;
	const check = validateStoragePath(raw.path);
	if (!check.ok) return null;
	const smbUrl = sanitizeSmbUrl(raw.smbUrl);
	const kind = sanitizeKind(raw.kind, check.path, smbUrl);
	const defaultDepth = kind === 'nas' ? 3 : 8;
	const rawDepth = Number(raw.maxScanDepth);
	const maxScanDepth =
		Number.isFinite(rawDepth) && rawDepth >= 1 ? Math.min(12, Math.round(rawDepth)) : defaultDepth;
	const now = new Date().toISOString();
	return {
		id: typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : `storage-${randomUUID().slice(0, 8)}`,
		label:
			typeof raw.label === 'string' && raw.label.trim()
				? raw.label.trim().slice(0, 120)
				: basename(check.path) || 'Storage',
		path: check.path,
		kind,
		smbUrl,
		roles: sanitizeRoles(raw.roles),
		enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
		maxScanDepth,
		addedAt: typeof raw.addedAt === 'string' && raw.addedAt ? raw.addedAt : now,
		updatedAt: typeof raw.updatedAt === 'string' && raw.updatedAt ? raw.updatedAt : now
	};
}

export function readStorageLocations(): StorageLocation[] {
	const cfgPath = storageConfigPath();
	if (!existsSync(cfgPath)) return [];
	try {
		const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as Partial<StorageConfigFile>;
		if (!Array.isArray(parsed.locations)) return [];
		return parsed.locations
			.map((loc) => sanitizeLocation(loc))
			.filter((loc): loc is StorageLocation => Boolean(loc));
	} catch {
		return [];
	}
}

export function writeStorageLocations(locations: StorageLocation[]): StorageLocation[] {
	const cfgPath = storageConfigPath();
	mkdirSync(dirname(cfgPath), { recursive: true });
	const sanitized = locations
		.map((loc) => sanitizeLocation(loc))
		.filter((loc): loc is StorageLocation => Boolean(loc));
	const payload: StorageConfigFile = {
		schema: 'aimvs-storage-locations/v1',
		updatedAt: new Date().toISOString(),
		locations: sanitized
	};
	const tmp = `${cfgPath}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
	renameSync(tmp, cfgPath);
	return sanitized;
}

function statCapacity(targetPath: string): {
	online: boolean;
	totalBytes: number | null;
	freeBytes: number | null;
	usedBytes: number | null;
	usedPercent: number | null;
} {
	if (!existsSync(targetPath)) {
		return { online: false, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
	}
	try {
		const st = lstatSync(targetPath);
		if (!st.isDirectory()) {
			return { online: false, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
		}
		const fsStat = statfsSync(targetPath);
		const totalBytes = fsStat.blocks * fsStat.bsize;
		const freeBytes = fsStat.bavail * fsStat.bsize;
		const usedBytes = Math.max(0, totalBytes - freeBytes);
		const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : null;
		return { online: true, totalBytes, freeBytes, usedBytes, usedPercent };
	} catch {
		return { online: true, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
	}
}

export function inspectStorageLocation(loc: StorageLocation): StorageLocationStatus {
	return {
		...loc,
		...statCapacity(loc.path)
	};
}

async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((res) => {
				timer = setTimeout(() => res(fallback), ms);
			})
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}

async function statCapacityAsync(targetPath: string): Promise<{
	online: boolean;
	totalBytes: number | null;
	freeBytes: number | null;
	usedBytes: number | null;
	usedPercent: number | null;
}> {
	const offline = { online: false, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
	// For /Volumes/* mounts (external USB / SMB NAS), probe via short-lived `df -k` child process
	// so a slow/sleeping SMB share or macOS TCC dialog can NEVER block Node's main thread or libuv pool.
	if (targetPath.startsWith('/Volumes/')) {
		const mounts = readMountTable();
		if (!mounts.has(resolve(targetPath))) return offline;
		try {
			const { stdout } = await execFileAsync('df', ['-k', targetPath], {
				timeout: 2500,
				killSignal: 'SIGKILL'
			});
			const lines = stdout.trim().split('\n');
			const row = lines.at(-1)?.trim();
			if (row) {
				const parts = row.split(/\s+/u);
				// On macOS `df -k`: Filesystem 1024-blocks Used Available Capacity ... Mounted on
				const blocksIdx = parts.findIndex((p, idx) => idx > 0 && /^\d+$/u.test(p) && /^\d+$/u.test(parts[idx + 1] ?? '') && /^\d+$/u.test(parts[idx + 2] ?? ''));
				if (blocksIdx >= 1) {
					const totalBytes = Number(parts[blocksIdx]) * 1024;
					const usedBytes = Number(parts[blocksIdx + 1]) * 1024;
					const freeBytes = Number(parts[blocksIdx + 2]) * 1024;
					const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : null;
					return { online: true, totalBytes, freeBytes, usedBytes, usedPercent };
				}
			}
		} catch {
			// Mounted in kernel table, capacity temporarily unavailable
		}
		return { online: true, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
	}

	const st = await withTimeout(
		lstatAsync(targetPath).catch(() => null),
		1500,
		null
	);
	if (!st || !st.isDirectory()) return offline;
	const fsStat = await withTimeout(
		statfsAsync(targetPath).catch(() => null),
		1500,
		null
	);
	if (!fsStat) {
		return { online: true, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
	}
	const totalBytes = fsStat.blocks * fsStat.bsize;
	const freeBytes = fsStat.bavail * fsStat.bsize;
	const usedBytes = Math.max(0, totalBytes - freeBytes);
	const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : null;
	return { online: true, totalBytes, freeBytes, usedBytes, usedPercent };
}

export async function listStorageLocationStatusesAsync(): Promise<StorageLocationStatus[]> {
	const list = readStorageLocations();
	return Promise.all(
		list.map(async (loc) => ({
			...loc,
			...(await statCapacityAsync(loc.path))
		}))
	);
}

export async function discoverMountedVolumesAsync(): Promise<DiscoveredVolume[]> {
	const volumesRoot = '/Volumes';
	const configured = readStorageLocations();
	const configuredByPath = new Map(configured.map((loc) => [resolve(loc.path), loc.id]));
	const mounts = readMountTable();

	const dirEntries = await withTimeout(
		readdirAsync(volumesRoot, { withFileTypes: true }).catch(() => []),
		1500,
		[]
	);
	const candidates = dirEntries
		.filter((ent) => !ent.name.startsWith('.') && !SKIP_VOLUMES.has(ent.name))
		.map((ent) => ({ name: ent.name, path: resolve(join(volumesRoot, ent.name)) }));

	const resolved = await Promise.all(
		candidates.map(async ({ name, path }) => {
			const st = await withTimeout(
				lstatAsync(path).catch(() => null),
				1500,
				null
			);
			if (!st || st.isSymbolicLink() || !st.isDirectory()) return null;
			const mountInfo = mounts.get(path);
			const isNas = Boolean(
				mountInfo && ['smbfs', 'afpfs', 'nfs', 'webdav'].includes(mountInfo.fsType)
			);
			let smbUrl: string | null = null;
			if (isNas && mountInfo?.fsType === 'smbfs' && mountInfo.source.startsWith('//')) {
				smbUrl = sanitizeSmbUrl(`smb:${mountInfo.source}`);
			}
			const cap = await statCapacityAsync(path);
			return {
				name,
				path,
				kind: (isNas ? 'nas' : 'external') as StorageKind,
				smbUrl,
				configuredId: configuredByPath.get(path) ?? null,
				totalBytes: cap.totalBytes,
				freeBytes: cap.freeBytes,
				usedPercent: cap.usedPercent
			};
		})
	);
	return resolved.filter((item): item is DiscoveredVolume => Boolean(item));
}

export function listStorageLocationStatuses(): StorageLocationStatus[] {
	return readStorageLocations().map(inspectStorageLocation);
}

function readMountTable(): Map<string, { fsType: string; source: string }> {
	const table = new Map<string, { fsType: string; source: string }>();
	try {
		const out = execFileSync('mount', [], { encoding: 'utf8', timeout: 3000 });
		for (const line of out.split('\n')) {
			const match = line.match(/^(.+?)\s+on\s+(.+?)\s+\(([^,)]+)/u);
			if (!match) continue;
			const [, source, mountPoint, fsType] = match;
			table.set(resolve(mountPoint.trim()), {
				source: source.trim(),
				fsType: fsType.trim().toLowerCase()
			});
		}
	} catch {
		// mount unavailable or sandboxed
	}
	return table;
}

export function discoverMountedVolumes(): DiscoveredVolume[] {
	const volumesRoot = '/Volumes';
	if (!existsSync(volumesRoot)) return [];
	const configured = readStorageLocations();
	const configuredByPath = new Map(configured.map((loc) => [resolve(loc.path), loc.id]));
	const mounts = readMountTable();

	try {
		const entries = readdirSync(volumesRoot, { withFileTypes: true })
			.filter((ent) => !ent.name.startsWith('.') && !SKIP_VOLUMES.has(ent.name))
			.map((ent) => ({ name: ent.name, path: resolve(join(volumesRoot, ent.name)) }))
			.filter(({ path }) => {
				try {
					const st = lstatSync(path);
					return !st.isSymbolicLink() && st.isDirectory();
				} catch {
					return false;
				}
			});

		return entries.map(({ name, path }) => {
			const mountInfo = mounts.get(path);
			const isNas = Boolean(
				mountInfo && ['smbfs', 'afpfs', 'nfs', 'webdav'].includes(mountInfo.fsType)
			);
			let smbUrl: string | null = null;
			if (isNas && mountInfo?.fsType === 'smbfs' && mountInfo.source.startsWith('//')) {
				smbUrl = sanitizeSmbUrl(`smb:${mountInfo.source}`);
			}
			const cap = statCapacity(path);
			return {
				name,
				path,
				kind: isNas ? 'nas' : 'external',
				smbUrl,
				configuredId: configuredByPath.get(path) ?? null,
				totalBytes: cap.totalBytes,
				freeBytes: cap.freeBytes,
				usedPercent: cap.usedPercent
			};
		});
	} catch {
		return [];
	}
}

export function addOrUpdateStorageLocation(input: {
	id?: string;
	label?: string;
	path: string;
	kind?: StorageKind;
	smbUrl?: string | null;
	roles?: StorageRole[];
	enabled?: boolean;
	maxScanDepth?: number;
}): { ok: true; location: StorageLocationStatus; locations: StorageLocationStatus[] } | { ok: false; error: string } {
	const check = validateStoragePath(input.path);
	if (!check.ok) return check;
	const existing = readStorageLocations();
	const now = new Date().toISOString();
	const matchIdx = existing.findIndex(
		(loc) => (input.id && loc.id === input.id) || resolve(loc.path) === check.path
	);

	let saved: StorageLocation;
	if (matchIdx >= 0) {
		const prev = existing[matchIdx]!;
		const next = sanitizeLocation({
			...prev,
			label: input.label ?? prev.label,
			path: check.path,
			kind: input.kind ?? prev.kind,
			smbUrl: input.smbUrl !== undefined ? input.smbUrl : prev.smbUrl,
			roles: input.roles !== undefined ? input.roles : prev.roles,
			enabled: input.enabled !== undefined ? input.enabled : prev.enabled,
			maxScanDepth: input.maxScanDepth !== undefined ? input.maxScanDepth : prev.maxScanDepth,
			updatedAt: now
		});
		if (!next) return { ok: false, error: 'Invalid storage location configuration.' };
		existing[matchIdx] = next;
		saved = next;
	} else {
		const created = sanitizeLocation({
			id: input.id,
			label: input.label,
			path: check.path,
			kind: input.kind,
			smbUrl: input.smbUrl,
			roles: input.roles ?? ['media_library'],
			enabled: input.enabled ?? true,
			maxScanDepth: input.maxScanDepth,
			addedAt: now,
			updatedAt: now
		});
		if (!created) return { ok: false, error: 'Invalid storage location configuration.' };
		existing.push(created);
		saved = created;
	}

	const written = writeStorageLocations(existing);
	return {
		ok: true,
		location: inspectStorageLocation(saved),
		locations: written.map(inspectStorageLocation)
	};
}

export function updateStorageLocationById(
	id: string,
	patch: Partial<Pick<StorageLocation, 'label' | 'kind' | 'smbUrl' | 'roles' | 'enabled' | 'maxScanDepth'>>
): { ok: true; location: StorageLocationStatus; locations: StorageLocationStatus[] } | { ok: false; error: string } {
	const existing = readStorageLocations();
	const idx = existing.findIndex((loc) => loc.id === id);
	if (idx < 0) return { ok: false, error: `Storage location not found: ${id}` };
	const prev = existing[idx]!;
	const updated = sanitizeLocation({
		...prev,
		...patch,
		id: prev.id,
		path: prev.path,
		addedAt: prev.addedAt,
		updatedAt: new Date().toISOString()
	});
	if (!updated) return { ok: false, error: 'Invalid storage update.' };
	existing[idx] = updated;
	const written = writeStorageLocations(existing);
	return {
		ok: true,
		location: inspectStorageLocation(updated),
		locations: written.map(inspectStorageLocation)
	};
}

export function removeStorageLocationById(id: string): {
	ok: boolean;
	removed: boolean;
	locations: StorageLocationStatus[];
} {
	const existing = readStorageLocations();
	const filtered = existing.filter((loc) => loc.id !== id);
	const removed = filtered.length !== existing.length;
	const written = removed ? writeStorageLocations(filtered) : existing;
	return {
		ok: true,
		removed,
		locations: written.map(inspectStorageLocation)
	};
}

export function isStoragePathMounted(targetPath: string): boolean {
	const resolved = resolve(targetPath);
	if (resolved.startsWith('/Volumes/')) {
		return readMountTable().has(resolved);
	}
	return existsSync(resolved);
}

export function getEnabledStorageLocationsForRole(role: StorageRole): StorageLocation[] {
	return readStorageLocations().filter(
		(loc) => loc.enabled && loc.roles.includes(role) && isStoragePathMounted(loc.path)
	);
}

export function getPrimaryStoragePathForRole(role: StorageRole): string | null {
	const matches = getEnabledStorageLocationsForRole(role);
	return matches.length > 0 ? matches[0]!.path : null;
}

export async function reconnectNasStorageLocation(
	id: string
): Promise<{ ok: boolean; message: string; location?: StorageLocationStatus }> {
	const existing = readStorageLocations();
	const loc = existing.find((item) => item.id === id);
	if (!loc) return { ok: false, message: `Storage location not found: ${id}` };
	if (existsSync(loc.path)) {
		return { ok: true, message: `${loc.label} is already connected.`, location: inspectStorageLocation(loc) };
	}
	if (!loc.smbUrl) {
		return { ok: false, message: `${loc.label} has no SMB URL configured for auto-reconnect.` };
	}
	if (process.platform !== 'darwin') {
		return { ok: false, message: 'Automatic SMB reconnect is currently supported on macOS.' };
	}
	try {
		const escaped = loc.smbUrl.replace(/["\\]/gu, '\\$&');
		await execFileAsync('osascript', ['-e', `mount volume "${escaped}"`], { timeout: 30_000 });
		const status = inspectStorageLocation(loc);
		return {
			ok: status.online,
			message: status.online ? `Mounted ${loc.label}.` : `Mount command completed, waiting for ${loc.path}.`,
			location: status
		};
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'Failed to reconnect SMB share.'
		};
	}
}

export async function openNativeSmbConnectDialog(rawHostOrUrl?: string): Promise<{ ok: boolean; message: string }> {
	if (process.platform !== 'darwin') {
		return { ok: false, message: 'Native Finder SMB dialog is only available on macOS.' };
	}
	const raw = String(rawHostOrUrl ?? '').trim();
	const url = raw.startsWith('smb://')
		? sanitizeSmbUrl(raw)
		: raw
			? sanitizeSmbUrl(`smb://${raw}`)
			: 'smb://';
	if (!url) {
		return { ok: false, message: 'Enter a valid SMB host or URL (e.g. DS923plus.local or smb://DS923plus.local).' };
	}
	try {
		await execFileAsync('open', [url], { timeout: 10_000 });
		return { ok: true, message: `Opened macOS Connect to Server for ${url}.` };
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'Could not open Finder Connect dialog.'
		};
	}
}
