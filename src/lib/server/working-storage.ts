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
	if (!loc || !checkMountedLocation(loc, table ?? (await readMountTableAsync())))
		throw new Error(STORAGE_OFFLINE);
	const root = workingDirectory(plan);
	// Never trust a stale mountpoint, a replacement share, or a redirected workspace.
	if (
		(await realpath(root)) !==
		join(await realpath(plan.volume), 'Showrunner-Media-Studio', plan.workspace)
	)
		throw new Error(STORAGE_OFFLINE);
	const marker = join(root, WORKING_STORAGE_MARKER);
	if (!(await lstat(marker)).isFile() || (await readFile(marker, 'utf8')).trim() !== plan.identity)
		throw new Error(STORAGE_OFFLINE);
	await Promise.all(
		WORKSPACE_FOLDERS.map(async (folder) => {
			const dir = join(root, folder);
			if (!(await lstat(dir)).isDirectory()) throw new Error(STORAGE_OFFLINE);
			await access(dir, constants.R_OK | constants.W_OK);
		})
	);
}

let checking: Promise<boolean> | undefined;
let lastCheckTimedOut = false;
let lastCheckErrorCode: string | null = null;
export function isWorkingStorageCheckTimedOut(): boolean {
	return lastCheckTimedOut;
}
export function getWorkingStorageLastErrorCode(): string | null {
	return lastCheckErrorCode;
}
export async function workingStorageAvailable(): Promise<boolean> {
	const active = activePlan();
	if (!active) {
		lastCheckTimedOut = false;
		lastCheckErrorCode = null;
		return true;
	}
	// Coalesce simultaneous startup requests. Never cache a positive check across polls.
	// A synchronous startup scan or heavy FFmpeg SMB burst can delay metadata syscalls.
	// Retry once on a stalled check. Every attempt must verify the share and marker.
	const TIMEOUT = Symbol('working-storage-timeout');
	type CheckOutcome = { ok: true } | { ok: false; code: string | null };
	const check = (): Promise<CheckOutcome> =>
		verifyLocation(active).then(
			() => ({ ok: true as const }),
			(error: unknown) => ({
				ok: false as const,
				code: typeof (error as NodeJS.ErrnoException)?.code === 'string'
					? (error as NodeJS.ErrnoException).code!
					: null
			})
		);
	checking ??= (async () => {
		const first = await withTimeout<CheckOutcome | typeof TIMEOUT>(check(), 8000, TIMEOUT);
		if (first !== TIMEOUT) {
			lastCheckTimedOut = false;
			lastCheckErrorCode = first.ok ? null : first.code;
			return first.ok;
		}
		const second = await withTimeout<CheckOutcome | typeof TIMEOUT>(check(), 8000, TIMEOUT);
		lastCheckTimedOut = second === TIMEOUT;
		if (second === TIMEOUT) {
			lastCheckErrorCode = 'ETIMEDOUT';
			return false;
		}
		lastCheckErrorCode = second.ok ? null : second.code;
		return second.ok;
	})().finally(() => {
		checking = undefined;
	});
	return checking;
}

export async function workingStorageStatus() {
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
		online: await workingStorageAvailable()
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
		if (!loc || !checkMountedLocation(loc, await readMountTableAsync()))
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
	} finally {
		saving = false;
	}
}
