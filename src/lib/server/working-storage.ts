// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import { constants, readFileSync } from 'node:fs';
import {
	access,
	lstat,
	mkdir,
	readFile,
	realpath,
	rename,
	rm,
	unlink,
	writeFile
} from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { withTimeout, writeJsonAtomicSync } from './atomic-file.ts';
import {
	findMountForPath,
	isLastMountTableTimedOut,
	readMountTableAsync,
	readStorageLocations,
	type MountEntry,
	type StorageLocation
} from './storage-locations.ts';
import {
	parseWorkingStorage,
	WORKING_STORAGE_FILE,
	WORKING_STORAGE_MARKER,
	workingDirectory,
	type WorkingStorage
} from './working-storage-plan.ts';

export const STORAGE_OFFLINE =
	'Working storage is unavailable. Reconnect the selected volume in Settings. Studio will not write media to a different drive.';

const WORKSPACE_FOLDERS = ['intake', 'artifacts', 'signal'] as const;

function settingsFile(): string {
	const db = process.env.MEDIA_STUDIO_DB_PATH;
	if (!db || process.env.MEDIA_STUDIO_DESKTOP_RUNTIME !== '1')
		throw new Error('Working storage requires the desktop app.');
	return join(dirname(resolve(db)), WORKING_STORAGE_FILE);
}

function readPreference(): WorkingStorage | null {
	try {
		return parseWorkingStorage(readFileSync(settingsFile(), 'utf8'));
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
		throw error;
	}
}

function activePlan(): WorkingStorage | null {
	const active = process.env.MEDIA_STUDIO_WORKING_STORAGE;
	return active ? parseWorkingStorage(active) : null;
}

export function checkMountedLocation(
	location: StorageLocation,
	mounts: Map<string, MountEntry>
): boolean {
	const mount = findMountForPath(location.path, mounts);
	if (location.kind === 'nas') {
		if (!mount || !['smbfs', 'cifs', 'nfs', 'afpfs', 'webdav'].includes(mount.entry.fsType))
			return false;
		if (location.smbUrl) {
			try {
				const desired = new URL(location.smbUrl);
				const actual = new URL('smb:' + mount.entry.source);
				return (
					actual.hostname.toLowerCase() === desired.hostname.toLowerCase() &&
					decodeURIComponent(actual.pathname).replace(/\/$/u, '') ===
						decodeURIComponent(desired.pathname).replace(/\/$/u, '')
				);
			} catch {
				return false;
			}
		}
		return true;
	}
	return location.kind === 'external' || location.path.startsWith('/Volumes/')
		? Boolean(mount)
		: true;
}

async function verifyLocation(
	plan: WorkingStorage,
	table?: Map<string, MountEntry>
): Promise<void> {
	const loc = readStorageLocations().find(
		(l) => l.id === plan.locationId && l.enabled && l.path === plan.volume
	);
	if (!loc) throw new Error(STORAGE_OFFLINE);
	const needsMountCheck =
		loc.kind === 'nas' || loc.kind === 'external' || loc.path.startsWith('/Volumes/');
	if (needsMountCheck) {
		const mountTable = table ?? (await readMountTableAsync());
		if (!checkMountedLocation(loc, mountTable)) {
			if (!table && isLastMountTableTimedOut()) {
				throw Object.assign(new Error(STORAGE_OFFLINE), { code: 'ETIMEDOUT' });
			}
			throw new Error(STORAGE_OFFLINE);
		}
	}
	const root = workingDirectory(plan);
	const marker = join(root, WORKING_STORAGE_MARKER);
	// Run all identity/symlink/marker/folder checks in one parallel batch (collapses 4+ sequential SMB RTTs to 1).
	const [realRoot, realVol, markerStat, markerContent] = await Promise.all([
		realpath(root),
		realpath(plan.volume),
		lstat(marker),
		readFile(marker, 'utf8'),
		...WORKSPACE_FOLDERS.map(async (folder) => {
			const dir = join(root, folder);
			if (!(await lstat(dir)).isDirectory()) throw new Error(STORAGE_OFFLINE);
			await access(dir, constants.R_OK | constants.W_OK);
		})
	]);
	// Never trust a stale mountpoint, a replacement share, or a redirected workspace.
	if (realRoot !== join(realVol, 'Showrunner-Media-Studio', plan.workspace))
		throw new Error(STORAGE_OFFLINE);
	if (!markerStat.isFile() || markerContent.trim() !== plan.identity)
		throw new Error(STORAGE_OFFLINE);
}

export const TRANSIENT_STORAGE_ERROR_CODES = new Set([
	'EMFILE',
	'ENFILE',
	'EIO',
	'ESTALE',
	'EBUSY',
	'EAGAIN',
	'ETIMEDOUT',
	'ENOTCONN',
	'EHOSTDOWN',
	'EHOSTUNREACH',
	'ENETDOWN',
	'ENETUNREACH',
	'ECONNRESET',
	'ENXIO',
	'EINTR'
]);

let checking: Promise<boolean> | undefined;
let checkingIdentity: string | null = null;
let lastCheckTimedOut = false;
let lastCheckErrorCode: string | null = null;
let lastVerifiedAt: string | null = null;
let lastVerifiedIdentity: string | null = null;
let consecutiveFailures = 0;

export function isWorkingStorageCheckTimedOut(): boolean {
	return lastCheckTimedOut;
}
export function getWorkingStorageLastErrorCode(): string | null {
	return lastCheckErrorCode;
}
export function getWorkingStorageDiagnostics(): {
	timedOut: boolean;
	lastErrorCode: string | null;
	lastVerifiedAt: string | null;
	consecutiveFailures: number;
} {
	return {
		timedOut: lastCheckTimedOut,
		lastErrorCode: lastCheckErrorCode,
		lastVerifiedAt,
		consecutiveFailures
	};
}

export async function workingStorageAvailable(mounts?: Map<string, MountEntry>): Promise<boolean> {
	const active = activePlan();
	if (!active) {
		lastCheckTimedOut = false;
		lastCheckErrorCode = null;
		lastVerifiedAt = null;
		lastVerifiedIdentity = null;
		consecutiveFailures = 0;
		return true;
	}
	if (lastVerifiedIdentity && lastVerifiedIdentity !== active.identity) {
		lastVerifiedAt = null;
		lastVerifiedAtMs = 0;
		consecutiveFailures = 0;
	}
	if (checking && checkingIdentity !== active.identity) {
		checking = undefined;
	}
	// Coalesce simultaneous startup requests for the same identity.
	// Retry transient I/O or timeouts once with short backoff while failing fast on permanent errors.
	const TIMEOUT = Symbol('working-storage-timeout');
	type CheckOutcome = { ok: true } | { ok: false; code: string | null };
	const check = (useMounts?: Map<string, MountEntry>): Promise<CheckOutcome> =>
		verifyLocation(active, useMounts).then(
			() => ({ ok: true as const }),
			(error: unknown) => ({
				ok: false as const,
				code: typeof (error as NodeJS.ErrnoException)?.code === 'string'
					? (error as NodeJS.ErrnoException).code!
					: null
			})
		);
	const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
	checkingIdentity = active.identity;
	checking ??= (async () => {
		const attempts = [4000, 5000];
		for (let i = 0; i < attempts.length; i++) {
			const outcome = await withTimeout<CheckOutcome | typeof TIMEOUT>(
				check(i === 0 ? mounts : undefined),
				attempts[i]!,
				TIMEOUT
			);
			if (outcome !== TIMEOUT && outcome.ok) {
				lastCheckTimedOut = false;
				lastCheckErrorCode = null;
				const verifiedNow = Date.now();
				lastVerifiedAtMs = verifiedNow;
				lastSuccessfulVerifyMs = verifiedNow;
				lastVerifiedAt = new Date(verifiedNow).toISOString();
				lastVerifiedIdentity = active.identity;
				consecutiveFailures = 0;
				return true;
			}
			const isTimeout = outcome === TIMEOUT;
			const code = isTimeout ? 'ETIMEDOUT' : outcome.code;
			const isTransient = isTimeout || Boolean(code && TRANSIENT_STORAGE_ERROR_CODES.has(code));
			if (!isTransient || i === attempts.length - 1) {
				lastCheckTimedOut = isTimeout;
				lastCheckErrorCode = code;
				lastVerifiedAtMs = 0;
				if (!isTransient) {
					lastSuccessfulVerifyMs = 0;
				}
				consecutiveFailures += 1;
				return false;
			}
			await delay(250);
		}
		return false;
	})().finally(() => {
		checking = undefined;
		checkingIdentity = null;
	});
	return checking;
}

let lastVerifiedAtMs = 0;
let lastSuccessfulVerifyMs = 0;

export function invalidateWorkingStorageCache(): void {
	lastVerifiedAtMs = 0;
	lastSuccessfulVerifyMs = 0;
}

/**
 * Short positive TTL wrapper for hot-path request gates (e.g. hooks.server.ts)
 * so concurrent `/api/*` calls do not spawn `mount` + 10 SMB syscalls on every
 * request during heavy FFmpeg renders or multi-GB uploads. Negative outcomes are
 * never cached; readiness/storage endpoints still call `workingStorageAvailable()`.
 */
export async function workingStorageAvailableCached(
	ttlMs = 6_000,
	mounts?: Map<string, MountEntry>
): Promise<boolean> {
	const active = activePlan();
	if (!active) return true;
	if (
		ttlMs > 0 &&
		lastVerifiedIdentity === active.identity &&
		lastVerifiedAtMs > 0 &&
		Date.now() - lastVerifiedAtMs < ttlMs
	) {
		return true;
	}
	return workingStorageAvailable(mounts);
}

/**
 * Bounded read-only grace wrapper for `GET`/`HEAD` requests during brief SMB
 * stalls (e.g., Synology disk spin-up or heavy render I/O): if the exact same
 * workspace identity verified online within `graceMs` AND the volume is STILL
 * mounted in the kernel mount table AND the failure was strictly a transient
 * I/O/timeout errno (never marker mismatch, never `EACCES`/`EPERM`, never
 * unmounted), return `true` so read-only UI refreshes don't flash spurious 503s.
 * Mutating requests and background writers MUST continue calling strict checks.
 */
export async function workingStorageReadGraceAvailable(
	ttlMs = 6_000,
	graceMs = 15_000
): Promise<boolean> {
	const active = activePlan();
	if (!active) return true;
	const now = Date.now();
	if (
		ttlMs > 0 &&
		lastVerifiedIdentity === active.identity &&
		lastVerifiedAtMs > 0 &&
		now - lastVerifiedAtMs < ttlMs
	) {
		return true;
	}
	const prevVerifiedAtMs = lastVerifiedIdentity === active.identity ? lastSuccessfulVerifyMs : 0;
	const ok = await workingStorageAvailable();
	if (ok) return true;
	const transient =
		lastCheckTimedOut ||
		Boolean(lastCheckErrorCode && TRANSIENT_STORAGE_ERROR_CODES.has(lastCheckErrorCode));
	if (
		graceMs > 0 &&
		transient &&
		prevVerifiedAtMs > 0 &&
		Date.now() - prevVerifiedAtMs < graceMs
	) {
		const loc = readStorageLocations().find(
			(l) => l.id === active.locationId && l.enabled && l.path === active.volume
		);
		if (loc && checkMountedLocation(loc, await readMountTableAsync())) {
			return true;
		}
	}
	return false;
}

export async function workingStorageStatus(mounts?: Map<string, MountEntry>) {
	if (process.env.MEDIA_STUDIO_DESKTOP_RUNTIME !== '1' || !process.env.MEDIA_STUDIO_DB_PATH)
		return null;
	const selected = readPreference();
	const active = activePlan();
	return {
		activeId: active?.locationId ?? null,
		activePath: active ? workingDirectory(active) : null,
		selectedId: selected?.locationId ?? null,
		selectedPath: selected ? workingDirectory(selected) : null,
		restartRequired:
			active?.locationId !== selected?.locationId ||
			active?.volume !== selected?.volume ||
			active?.identity !== selected?.identity,
		online: await workingStorageAvailable(mounts)
	};
}

let saving = false;
export async function selectWorkingStorage(locationId: string) {
	if (saving) throw new Error('A storage change is already in progress.');
	saving = true;
	try {
		const file = settingsFile();
		const previous = readPreference() ?? activePlan();
		const loc = readStorageLocations().find((l) => l.id === locationId && l.enabled);
		if (!loc || !checkMountedLocation(loc, await readMountTableAsync({ bypassCache: true })))
			throw new Error(STORAGE_OFFLINE);
		if (!(await lstat(loc.path)).isDirectory())
			throw new Error('Choose an existing storage folder.');
		const identity = previous?.identity ?? randomUUID();
		const plan: WorkingStorage = {
			schema: 'studio-working-storage/v1',
			locationId,
			volume: loc.path,
			identity,
			workspace: previous?.workspace ?? 'studio-' + identity.slice(0, 12)
		};
		const root = workingDirectory(plan);
		const parent = dirname(root);
		await mkdir(parent, { recursive: true, mode: 0o700 });
		if (!(await lstat(parent)).isDirectory()) throw new Error('Invalid workspace parent.');
		let created = false;
		try {
			await mkdir(root, { mode: 0o700 });
			created = true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
		}
		if (created) {
			try {
				for (const dir of WORKSPACE_FOLDERS) await mkdir(join(root, dir), { mode: 0o700 });
				await writeFile(join(root, WORKING_STORAGE_MARKER), identity, { flag: 'wx', mode: 0o600 });
			} catch (error) {
				await rm(root, { recursive: true, force: true }).catch(() => {});
				throw error;
			}
		}
		await verifyLocation(plan);
		// A successful capacity query does not prove that Studio can publish files atomically.
		for (const dir of WORKSPACE_FOLDERS) {
			const probe = join(root, dir, '.probe-' + randomUUID());
			let owned = probe;
			await writeFile(probe, identity, { flag: 'wx', mode: 0o600 });
			try {
				await rename(probe, probe + '.ok');
				owned += '.ok';
				if ((await readFile(owned, 'utf8')) !== identity)
					throw new Error('Storage read-back failed.');
			} finally {
				await unlink(owned);
			}
		}
		writeJsonAtomicSync(file, plan, 0o600);
		invalidateWorkingStorageCache();
	} finally {
		saving = false;
	}
}
