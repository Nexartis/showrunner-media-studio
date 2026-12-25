// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// User-Configurable Storage Locations & Roles Registry.
// Lets operators attach local folders, external USB drives, and network NAS shares
// (e.g. SMB/NFS mounts under /Volumes) and assign explicit roles:
//   - media_library:     Browsable & admissible in Show Compiler + readable by Media Boundary
//   - published_archive: Long-term archive destination for published broadcast masters before local SSD prune

import { execFile, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import {
	lstat as lstatAsync,
	readdir as readdirAsync,
	statfs as statfsAsync
} from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import { promisify } from 'node:util';
import { withTimeout, writeJsonAtomicSync } from './atomic-file.ts';
import { parseWorkingStorage, WORKING_STORAGE_FILE } from './working-storage-plan.ts';
import { resolveDesktopIntakeRoot } from './local-showrunner-session.ts';

const execFileAsync = promisify(execFile);

export type StorageRole = 'media_library' | 'published_archive';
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
		description:
			'Automatically archive verified published broadcast masters & manifests before pruning local SSD copies.'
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

export interface MountEntry {
	fsType: string;
	source: string;
}

interface StorageConfigFile {
	schema: 'aimvs-storage-locations/v1';
	updatedAt: string;
	locations: StorageLocation[];
}

const SKIP_VOLUMES = new Set(['Macintosh HD', 'Preboot', 'Recovery', 'VM', 'Update']);
const FORBIDDEN_PREFIX_ROOTS = [
	'/System',
	'/Library',
	'/usr',
	'/bin',
	'/sbin',
	'/etc',
	'/private/etc',
	'/private/var/db',
	'/private/var/root',
	'/private/var/log',
	'/private/var/run',
	'/var/db',
	'/var/root',
	'/var/log',
	'/var/run',
	'/dev',
	'/Applications'
];
const FORBIDDEN_EXACT_ROOTS = new Set(['/', '/Volumes', '/Users', '/private', '/var']);
const FORBIDDEN_SEGMENTS = new Set([
	'.git',
	'.ozzydev',
	'.serena',
	'.svelte-kit',
	'.wrangler',
	'node_modules',
	'.npmrc',
	'.netrc',
	'.git-credentials',
	'.aws',
	'.ssh',
	'.gnupg',
	'.docker',
	'.kube'
]);

function storageConfigPath(): string {
	const explicit = process.env.MEDIA_STUDIO_STORAGE_CONFIG_PATH?.trim();
	if (explicit) return resolve(explicit);
	const intakeRoot = resolveDesktopIntakeRoot();
	return join(dirname(resolve(intakeRoot)), 'storage-locations.json');
}

function normalizeForCompare(pathValue: string): string {
	const normalized = pathValue.normalize('NFC');
	return process.platform === 'darwin' || process.platform === 'win32'
		? normalized.toLowerCase()
		: normalized;
}

function resolveWithExistingAncestor(resolved: string): string {
	const trailing: string[] = [];
	let cursor = resolved;
	for (;;) {
		try {
			const real = realpathSync(cursor);
			return trailing.length ? join(real, ...trailing.reverse()) : real;
		} catch {
			const parent = dirname(cursor);
			if (parent === cursor) return resolved;
			trailing.push(basename(cursor));
			cursor = parent;
		}
	}
}

let cachedCanonicalHome: string | null = null;
function canonicalHomeComparable(): string {
	if (!cachedCanonicalHome) {
		cachedCanonicalHome = normalizeForCompare(resolveWithExistingAncestor(resolve(homedir())));
	}
	return cachedCanonicalHome;
}

export function validateStoragePath(
	rawPath: string
): { ok: true; path: string } | { ok: false; error: string } {
	const trimmed = String(rawPath ?? '').trim();
	if (!trimmed || !isAbsolute(trimmed)) {
		return {
			ok: false,
			error: 'Storage path must be an absolute filesystem path (e.g. /Volumes/MediaArchive).'
		};
	}
	const resolved = resolve(trimmed);
	const canonical = resolveWithExistingAncestor(resolved);
	const home = canonicalHomeComparable();
	const forbiddenExact = new Set([...FORBIDDEN_EXACT_ROOTS].map(normalizeForCompare));
	const forbiddenPrefixes = FORBIDDEN_PREFIX_ROOTS.map(normalizeForCompare);
	for (const candidate of [resolved, canonical]) {
		const comparable = normalizeForCompare(candidate);
		if (forbiddenExact.has(comparable) || comparable === home) {
			return { ok: false, error: `Refusing overly broad root path: ${resolved}` };
		}
		for (const prefix of forbiddenPrefixes) {
			if (comparable === prefix || comparable.startsWith(`${prefix}${sep}`)) {
				return { ok: false, error: `Refusing protected system path: ${resolved}` };
			}
		}
		const segments = candidate.split(/[/\\]+/u).filter(Boolean);
		for (const seg of segments) {
			if (FORBIDDEN_SEGMENTS.has(seg.toLowerCase())) {
				return { ok: false, error: `Refusing protected credential/repo segment: ${seg}` };
			}
		}
	}
	return { ok: true, path: resolved };
}

/**
 * Validates an SMB URL and strips any embedded plaintext password so secrets
 * are never persisted to disk or rendered into the UI DOM.
 */
export function sanitizeSmbUrl(rawUrl: unknown): string | null {
	if (typeof rawUrl !== 'string') return null;
	const trimmed = rawUrl.trim();
	if (!trimmed) return null;
	for (let i = 0; i < trimmed.length; i += 1) {
		const code = trimmed.charCodeAt(i);
		if (code <= 0x1f || code === 0x7f) return null;
	}
	try {
		const parsed = new URL(trimmed);
		if (parsed.protocol !== 'smb:' || !parsed.hostname) return null;
		parsed.password = '';
		return parsed.toString();
	} catch {
		return null;
	}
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
		id:
			typeof raw.id === 'string' && raw.id.trim()
				? raw.id.trim()
				: `storage-${randomUUID().slice(0, 8)}`,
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

let cachedLocationsEntry: { cfgPath: string; sig: string; locations: StorageLocation[] } | null = null;

export function readStorageLocations(): StorageLocation[] {
	const cfgPath = storageConfigPath();
	try {
		const st = statSync(cfgPath);
		const sig = `${st.dev}:${st.ino}:${st.size}:${st.mtimeMs}:${st.ctimeMs}`;
		if (cachedLocationsEntry && cachedLocationsEntry.cfgPath === cfgPath && cachedLocationsEntry.sig === sig) {
			return cachedLocationsEntry.locations.map((loc) => ({ ...loc, roles: [...loc.roles] }));
		}
		const parsed = JSON.parse(readFileSync(cfgPath, 'utf8')) as Partial<StorageConfigFile>;
		if (!Array.isArray(parsed.locations)) return [];
		const locations = parsed.locations
			.map((loc) => sanitizeLocation(loc))
			.filter((loc): loc is StorageLocation => Boolean(loc));
		cachedLocationsEntry = { cfgPath, sig, locations };
		return locations.map((loc) => ({ ...loc, roles: [...loc.roles] }));
	} catch {
		cachedLocationsEntry = null;
		return [];
	}
}

const PINNED_MESSAGE =
	'Choose another working location and restart Studio before changing or removing this volume.';
function pinned(id: string): boolean {
	try {
		const active = process.env.MEDIA_STUDIO_WORKING_STORAGE;
		if (active && parseWorkingStorage(active).locationId === id) return true;
		if (process.env.MEDIA_STUDIO_DESKTOP_RUNTIME !== '1' || !process.env.MEDIA_STUDIO_DB_PATH)
			return false;
		const path = join(dirname(process.env.MEDIA_STUDIO_DB_PATH), WORKING_STORAGE_FILE);
		return existsSync(path) && parseWorkingStorage(readFileSync(path, 'utf8')).locationId === id;
	} catch {
		// Fail closed on malformed working-storage metadata so a pinned volume cannot be detached.
		return true;
	}
}

function writeStorageLocations(locations: StorageLocation[]): StorageLocation[] {
	const cfgPath = storageConfigPath();
	const sanitized = locations
		.map((loc) => sanitizeLocation(loc))
		.filter((loc): loc is StorageLocation => Boolean(loc));
	const payload: StorageConfigFile = {
		schema: 'aimvs-storage-locations/v1',
		updatedAt: new Date().toISOString(),
		locations: sanitized
	};
	writeJsonAtomicSync(cfgPath, payload, 0o600);
	return sanitized;
}

function parseMountOutput(stdout: string): Map<string, MountEntry> {
	const table = new Map<string, MountEntry>();
	for (const line of stdout.split('\n')) {
		const match = line.match(/^(.+?)\s+on\s+(.+?)\s+\(([^,)]+)/u);
		if (!match) continue;
		const [, source, mountPoint, fsType] = match;
		table.set(resolve(mountPoint.trim()), {
			source: source.trim(),
			fsType: fsType.trim().toLowerCase()
		});
	}
	return table;
}

function readMountTableSync(): Map<string, MountEntry> {
	try {
		const out = execFileSync('mount', [], { encoding: 'utf8', timeout: 3000 });
		return parseMountOutput(out);
	} catch {
		return new Map();
	}
}

let mountTableCache: { at: number; table: Map<string, MountEntry> } | null = null;
let mountTableInFlight: Promise<Map<string, MountEntry>> | null = null;
let lastMountTableTimedOut = false;
const MOUNT_TABLE_CACHE_TTL_MS = 3_500;

export function isLastMountTableTimedOut(): boolean {
	return lastMountTableTimedOut;
}

export function invalidateMountTableCache(): void {
	mountTableCache = null;
	lastMountTableTimedOut = false;
	capacityCache.clear();
}

export async function readMountTableAsync(options?: {
	bypassCache?: boolean;
}): Promise<Map<string, MountEntry>> {
	const now = Date.now();
	if (
		!options?.bypassCache &&
		mountTableCache &&
		now - mountTableCache.at < MOUNT_TABLE_CACHE_TTL_MS
	) {
		return mountTableCache.table;
	}
	if (!options?.bypassCache && mountTableInFlight) {
		return mountTableInFlight;
	}
	const run = (async () => {
		try {
			const { stdout } = await execFileAsync('mount', [], {
				encoding: 'utf8',
				timeout: 3000,
				killSignal: 'SIGKILL'
			});
			const table = parseMountOutput(stdout);
			mountTableCache = { at: Date.now(), table };
			lastMountTableTimedOut = false;
			return table;
		} catch {
			lastMountTableTimedOut = true;
			return mountTableCache?.table ?? new Map();
		}
	})().finally(() => {
		if (mountTableInFlight === run) mountTableInFlight = null;
	});
	mountTableInFlight = run;
	return run;
}

/**
 * Matches `/Volumes/Share` AND any subfolder `/Volumes/Share/Archive/Sub` against the
 * longest mounted volume root in the kernel mount table (zero SMB network I/O).
 */
export function findMountForPath(
	targetPath: string,
	mounts: Map<string, MountEntry>
): { mountPoint: string; entry: MountEntry } | null {
	const resolved = resolve(targetPath);
	let bestPoint = '';
	let bestEntry: MountEntry | null = null;
	for (const [mountPoint, entry] of mounts.entries()) {
		if (mountPoint === '/') continue;
		if (resolved === mountPoint || resolved.startsWith(`${mountPoint}${sep}`)) {
			if (mountPoint.length > bestPoint.length) {
				bestPoint = mountPoint;
				bestEntry = entry;
			}
		}
	}
	return bestEntry ? { mountPoint: bestPoint, entry: bestEntry } : null;
}

export function isStoragePathMounted(
	targetPath: string,
	mounts?: Map<string, MountEntry>
): boolean {
	const resolved = resolve(targetPath);
	if (resolved.startsWith('/Volumes/')) {
		const table = mounts ?? readMountTableSync();
		return Boolean(findMountForPath(resolved, table));
	}
	return existsSync(resolved);
}

const capacityCache = new Map<
	string,
	{
		at: number;
		result: {
			online: boolean;
			totalBytes: number | null;
			freeBytes: number | null;
			usedBytes: number | null;
			usedPercent: number | null;
		};
	}
>();
const CAPACITY_CACHE_TTL_MS = 10_000;

async function statCapacityAsync(
	targetPath: string,
	mounts: Map<string, MountEntry>
): Promise<{
	online: boolean;
	totalBytes: number | null;
	freeBytes: number | null;
	usedBytes: number | null;
	usedPercent: number | null;
}> {
	const offline = {
		online: false,
		totalBytes: null,
		freeBytes: null,
		usedBytes: null,
		usedPercent: null
	};
	const resolved = resolve(targetPath);

	// For /Volumes/* mounts (external USB / SMB NAS), probe via short-lived `df -k` child process
	// so a slow/sleeping SMB share or macOS TCC dialog can NEVER block Node's main thread or libuv pool.
	if (resolved.startsWith('/Volumes/')) {
		const mountMatch = findMountForPath(resolved, mounts);
		if (!mountMatch) {
			for (const key of capacityCache.keys()) {
				if (resolved === key || resolved.startsWith(`${key}/`) || key.startsWith(`${resolved}/`)) {
					capacityCache.delete(key);
				}
			}
			return offline;
		}
		const cached = capacityCache.get(mountMatch.mountPoint);
		if (cached && Date.now() - cached.at < CAPACITY_CACHE_TTL_MS) {
			return cached.result;
		}
		try {
			const { stdout } = await execFileAsync('df', ['-k', mountMatch.mountPoint], {
				timeout: 2500,
				killSignal: 'SIGKILL'
			});
			const row = stdout.trim().split('\n').at(-1)?.trim();
			if (row) {
				const parts = row.split(/\s+/u);
				const blocksIdx = parts.findIndex(
					(p, idx) =>
						idx > 0 &&
						/^\d+$/u.test(p) &&
						/^\d+$/u.test(parts[idx + 1] ?? '') &&
						/^\d+$/u.test(parts[idx + 2] ?? '')
				);
				if (blocksIdx >= 1) {
					const totalBytes = Number(parts[blocksIdx]) * 1024;
					const usedBytes = Number(parts[blocksIdx + 1]) * 1024;
					const freeBytes = Number(parts[blocksIdx + 2]) * 1024;
					const usedPercent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : null;
					const result = { online: true, totalBytes, freeBytes, usedBytes, usedPercent };
					capacityCache.set(mountMatch.mountPoint, { at: Date.now(), result });
					return result;
				}
			}
		} catch {
			// Mounted in kernel table, capacity temporarily unavailable
		}
		return { online: true, totalBytes: null, freeBytes: null, usedBytes: null, usedPercent: null };
	}

	const st = await withTimeout(
		lstatAsync(resolved).catch(() => null),
		1500,
		null
	);
	if (!st || !st.isDirectory()) return offline;
	const fsStat = await withTimeout(
		statfsAsync(resolved).catch(() => null),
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

export async function listStorageLocationStatusesAsync(
	mounts?: Map<string, MountEntry>
): Promise<StorageLocationStatus[]> {
	const list = readStorageLocations();
	const table = mounts ?? (await readMountTableAsync());
	return Promise.all(
		list.map(async (loc) => ({
			...loc,
			...(await statCapacityAsync(loc.path, table))
		}))
	);
}

export async function discoverMountedVolumesAsync(
	mounts?: Map<string, MountEntry>
): Promise<DiscoveredVolume[]> {
	const volumesRoot = '/Volumes';
	const configured = readStorageLocations();
	const configuredByPath = new Map(configured.map((loc) => [resolve(loc.path), loc.id]));
	const table = mounts ?? (await readMountTableAsync());

	const dirEntries = await withTimeout(
		readdirAsync(volumesRoot, { withFileTypes: true }).catch(() => []),
		1500,
		[]
	);
	const candidates = dirEntries
		.filter((ent) => !ent.name.startsWith('.') && !SKIP_VOLUMES.has(ent.name))
		.map((ent) => ({ name: ent.name, path: resolve(join(volumesRoot, ent.name)) }))
		// Only inspect genuine mounted volumes in kernel mount table (never lstatAsync SMB mounts on libuv)
		.filter(({ path }) => table.has(path));

	const resolved = await Promise.all(
		candidates.map(async ({ name, path }) => {
			const mountInfo = table.get(path);
			const isNas = Boolean(
				mountInfo && ['smbfs', 'afpfs', 'nfs', 'webdav'].includes(mountInfo.fsType)
			);
			let smbUrl: string | null = null;
			if (isNas && mountInfo?.fsType === 'smbfs' && mountInfo.source.startsWith('//')) {
				smbUrl = sanitizeSmbUrl(`smb:${mountInfo.source}`);
			}
			const cap = await statCapacityAsync(path, table);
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
	return resolved;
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
}):
	| { ok: true; location: StorageLocation; locations: StorageLocation[] }
	| { ok: false; error: string } {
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
		if (
			pinned(prev.id) &&
			(!next.enabled ||
				next.path !== prev.path ||
				next.kind !== prev.kind ||
				next.smbUrl !== prev.smbUrl)
		)
			return { ok: false, error: PINNED_MESSAGE };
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
	return { ok: true, location: saved, locations: written };
}

export function updateStorageLocationById(
	id: string,
	patch: Partial<
		Pick<StorageLocation, 'label' | 'kind' | 'smbUrl' | 'roles' | 'enabled' | 'maxScanDepth'>
	>
):
	| { ok: true; location: StorageLocation; locations: StorageLocation[] }
	| { ok: false; error: string } {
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
	if (
		pinned(prev.id) &&
		(!updated.enabled || updated.kind !== prev.kind || updated.smbUrl !== prev.smbUrl)
	)
		return { ok: false, error: PINNED_MESSAGE };
	existing[idx] = updated;
	const written = writeStorageLocations(existing);
	return { ok: true, location: updated, locations: written };
}

export function removeStorageLocationById(id: string): {
	ok: boolean;
	removed: boolean;
	locations: StorageLocation[];
	error?: string;
} {
	const existing = readStorageLocations();
	if (pinned(id)) return { ok: false, removed: false, locations: existing, error: PINNED_MESSAGE };
	const filtered = existing.filter((loc) => loc.id !== id);
	const removed = filtered.length !== existing.length;
	const written = removed ? writeStorageLocations(filtered) : existing;
	return { ok: true, removed, locations: written };
}

export function getConfiguredStorageLocationsForRole(role: StorageRole): StorageLocation[] {
	return readStorageLocations().filter((loc) => loc.enabled && loc.roles.includes(role));
}

export function getEnabledStorageLocationsForRole(
	role: StorageRole,
	mounts?: Map<string, MountEntry>
): StorageLocation[] {
	const candidates = getConfiguredStorageLocationsForRole(role);
	if (candidates.length === 0) return [];
	const needsMountCheck = candidates.some((c) => resolve(c.path).startsWith('/Volumes/'));
	const table = mounts ?? (needsMountCheck ? readMountTableSync() : undefined);
	return candidates.filter((loc) => isStoragePathMounted(loc.path, table));
}

export function getPrimaryStoragePathForRole(
	role: StorageRole,
	mounts?: Map<string, MountEntry>
): string | null {
	const matches = getEnabledStorageLocationsForRole(role, mounts);
	return matches.length > 0 ? matches[0]!.path : null;
}

const reconnectInFlightById = new Map<
	string,
	Promise<{ ok: boolean; message: string; permissionRequired?: boolean; location?: StorageLocationStatus }>
>();

function isMacPermissionOrCancelError(message: string): boolean {
	return /\(-128\)|\(-1743\)|\(-1719\)|user canceled|not authorized to send apple events|operation not permitted/iu.test(
		message
	);
}

export async function reconnectNasStorageLocation(
	id: string
): Promise<{
	ok: boolean;
	message: string;
	permissionRequired?: boolean;
	location?: StorageLocationStatus;
}> {
	const existingOp = reconnectInFlightById.get(id);
	if (existingOp) return existingOp;
	const op = (async () => {
		const existing = readStorageLocations();
		const loc = existing.find((item) => item.id === id);
		if (!loc) return { ok: false, message: `Storage location not found: ${id}` };
		const beforeMounts = await readMountTableAsync({ bypassCache: true });
		if (isStoragePathMounted(loc.path, beforeMounts)) {
			return {
				ok: true,
				message: `${loc.label} is already connected.`,
				location: { ...loc, ...(await statCapacityAsync(loc.path, beforeMounts)) }
			};
		}
		const safeSmbUrl = sanitizeSmbUrl(loc.smbUrl);
		if (!safeSmbUrl) {
			return { ok: false, message: `${loc.label} has no valid SMB URL configured for auto-reconnect.` };
		}
		const sharePath = new URL(safeSmbUrl).pathname.replace(/^\/+|\/+$/gu, '');
		if (!sharePath) {
			return {
				ok: false,
				message: `${loc.label} SMB URL must include a share name (e.g. smb://nas.local/ShareName).`
			};
		}
		if (process.platform !== 'darwin') {
			return { ok: false, message: 'Automatic SMB reconnect is currently supported on macOS.' };
		}
		try {
			await execFileAsync(
				'osascript',
				['-e', 'on run argv', '-e', 'mount volume (item 1 of argv)', '-e', 'end run', '--', safeSmbUrl],
				{
					timeout: 30_000,
					killSignal: 'SIGKILL'
				}
			);
			invalidateMountTableCache();
			const afterMounts = await readMountTableAsync({ bypassCache: true });
			const status: StorageLocationStatus = {
				...loc,
				...(await statCapacityAsync(loc.path, afterMounts))
			};
			return {
				ok: status.online,
				message: status.online
					? `Mounted ${loc.label}.`
					: `Mount command completed, waiting for ${loc.path}.`,
				location: status
			};
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Failed to reconnect SMB share.';
			return {
				ok: false,
				permissionRequired: isMacPermissionOrCancelError(msg),
				message: msg
			};
		}
	})().finally(() => {
		if (reconnectInFlightById.get(id) === op) reconnectInFlightById.delete(id);
	});
	reconnectInFlightById.set(id, op);
	return op;
}

export async function openNativeSmbConnectDialog(
	rawHostOrUrl?: string
): Promise<{ ok: boolean; message: string }> {
	if (process.platform !== 'darwin') {
		return { ok: false, message: 'Native Finder SMB dialog is only available on macOS.' };
	}
	const raw = String(rawHostOrUrl ?? '').trim();
	const url = !raw
		? 'smb://'
		: raw.startsWith('smb://')
			? sanitizeSmbUrl(raw)
			: sanitizeSmbUrl(`smb://${raw}`);
	if (!url) {
		return {
			ok: false,
			message: 'Enter a valid SMB host or URL (e.g. nas.local or smb://nas.local).'
		};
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

export async function openMacPrivacyFilesSettings(): Promise<{ ok: boolean; message: string }> {
	if (process.platform !== 'darwin') {
		return { ok: false, message: 'macOS Privacy Settings deep link is only available on macOS.' };
	}
	try {
		await execFileAsync(
			'open',
			['x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders'],
			{ timeout: 10_000 }
		);
		return {
			ok: true,
			message:
				'Opened macOS System Settings → Privacy & Security → Files & Folders. Enable Showrunner Media Studio for Network/Removable Volumes.'
		};
	} catch (err) {
		return {
			ok: false,
			message: err instanceof Error ? err.message : 'Could not open macOS Privacy Settings.'
		};
	}
}
