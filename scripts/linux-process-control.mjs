// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Ownership-verified Linux process lifecycle helpers.
// Replaces unsafe substring `pkill -f` with lockfile + `/proc/<pid>/exe` and
// `/proc/<pid>/cmdline` verification before escalating SIGTERM -> SIGKILL.

import {
	existsSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	realpathSync,
	rmSync,
	statSync
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';

/** @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env] */
export function resolveLinuxXdgDataHome(env = process.env) {
	const raw = env.XDG_DATA_HOME?.trim();
	return raw && raw.length > 0 ? resolve(raw) : join(homedir(), '.local', 'share');
}

/** @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env] */
export function resolveLinuxInstallRoot(env = process.env) {
	return join(resolveLinuxXdgDataHome(env), 'showrunner-mediastudio');
}

/** @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env] */
export function resolveLinuxDataDir(env = process.env) {
	const explicit = env.MEDIA_STUDIO_DATA_DIR?.trim();
	return explicit && explicit.length > 0
		? resolve(explicit)
		: join(resolveLinuxInstallRoot(env), 'data');
}

/** @param {NodeJS.ProcessEnv | Record<string, string | undefined>} [env] */
export function resolveLinuxConfigDir(env = process.env) {
	const raw = env.XDG_CONFIG_HOME?.trim();
	const base = raw && raw.length > 0 ? resolve(raw) : join(homedir(), '.config');
	return join(base, 'showrunner-media-studio');
}

/** @param {string} target */
function safeRealpath(target) {
	try {
		return realpathSync(target);
	} catch {
		return resolve(target);
	}
}

/** @param {number} pid */
function isPidAlive(pid) {
	if (!Number.isSafeInteger(pid) || pid <= 1) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (error) {
		return /** @type {NodeJS.ErrnoException} */ (error)?.code === 'EPERM';
	}
}

/**
 * @param {number} pid
 * @returns {string[]}
 */
function readProcCmdline(pid) {
	try {
		const raw = readFileSync(`/proc/${pid}/cmdline`);
		return raw
			.toString('utf8')
			.split('\0')
			.filter((part) => part.length > 0);
	} catch {
		return [];
	}
}

/**
 * @param {number} pid
 * @returns {string}
 */
function readProcExe(pid) {
	try {
		return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/u, '');
	} catch {
		return '';
	}
}

/**
 * Verify that `pid` is owned by the current user and belongs specifically to
 * the given Linux Showrunner Media Studio `installRoot`.
 * @param {number} pid
 * @param {string} installRoot
 * @returns {boolean}
 */
export function isOwnedLinuxStudioPid(pid, installRoot) {
	if (process.platform !== 'linux') return false;
	if (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid) return false;
	const procDir = `/proc/${pid}`;
	let info;
	try {
		info = statSync(procDir);
	} catch {
		return false;
	}
	if (typeof process.getuid === 'function' && info.uid !== process.getuid()) {
		return false;
	}

	const roots = new Set([resolve(installRoot), safeRealpath(installRoot)]);
	/** @type {Set<string>} */
	const expectedAppBins = new Set();
	/** @type {Set<string>} */
	const expectedRuntimeNodes = new Set();
	/** @type {Set<string>} */
	const expectedRuntimeEntries = new Set();
	for (const root of roots) {
		expectedAppBins.add(join(root, 'bin', 'Showrunner-MediaStudio'));
		expectedRuntimeNodes.add(join(root, 'StudioRuntime', 'node'));
		expectedRuntimeEntries.add(join(root, 'StudioRuntime', 'build', 'index.js'));
	}

	const exe = readProcExe(pid);
	const argv = readProcCmdline(pid);
	if (exe && (expectedAppBins.has(exe) || expectedRuntimeNodes.has(exe))) {
		return true;
	}
	if (argv.length > 0 && expectedAppBins.has(argv[0])) {
		return true;
	}
	const exeBase = exe ? basename(exe) : '';
	const isNodeProcess =
		expectedRuntimeNodes.has(exe) || exeBase === 'node' || /^node\d*$/u.test(exeBase);
	if (isNodeProcess && argv.some((arg) => expectedRuntimeEntries.has(arg))) {
		return true;
	}
	return false;
}

/**
 * Discover all running PIDs owned by the current user for `installRoot` using
 * the desktop lockfile first, then `/proc/<pid>` ownership verification.
 * @param {string} installRoot
 * @param {{ dataDir?: string }} [options]
 * @returns {number[]}
 */
export function findOwnedLinuxStudioPids(installRoot, options = {}) {
	if (process.platform !== 'linux') return [];
	const dataDir = options.dataDir ?? resolveLinuxDataDir();
	const lockPath = join(dataDir, 'media-studio-desktop.lock.json');
	/** @type {Set<number>} */
	const candidates = new Set();

	if (existsSync(lockPath)) {
		try {
			const parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
			const lockPid = Number(parsed?.pid);
			if (Number.isSafeInteger(lockPid) && lockPid > 1 && lockPid !== process.pid) {
				candidates.add(lockPid);
			}
		} catch {
			// Ignore malformed lockfile; `/proc` scan still checks owned processes.
		}
	}

	try {
		for (const entry of readdirSync('/proc')) {
			if (!/^\d+$/u.test(entry)) continue;
			const pid = Number.parseInt(entry, 10);
			if (pid > 1 && pid !== process.pid) candidates.add(pid);
		}
	} catch {
		// `/proc` unavailable
	}

	/** @type {number[]} */
	const owned = [];
	for (const pid of candidates) {
		if (isOwnedLinuxStudioPid(pid, installRoot)) {
			owned.push(pid);
		}
	}
	return owned;
}

/**
 * Gracefully stop all verified owned Showrunner Media Studio processes for
 * `installRoot`: SIGTERM -> wait up to `graceMs` (default 2500ms) -> SIGKILL.
 * @param {string} installRoot
 * @param {{ graceMs?: number; dataDir?: string }} [options]
 * @returns {Promise<{ stoppedPids: number[]; forceKilledPids: number[] }>}
 */
export async function stopOwnedLinuxProcesses(installRoot, options = {}) {
	if (process.platform !== 'linux') {
		return { stoppedPids: [], forceKilledPids: [] };
	}
	const graceMs = options.graceMs ?? 2500;
	const dataDir = options.dataDir ?? resolveLinuxDataDir();
	const lockPath = join(dataDir, 'media-studio-desktop.lock.json');
	const pids = findOwnedLinuxStudioPids(installRoot, { dataDir });

	for (const pid of pids) {
		try {
			process.kill(pid, 'SIGTERM');
		} catch {
			// Already exited
		}
	}

	const deadline = Date.now() + graceMs;
	while (Date.now() < deadline) {
		const remaining = pids.filter((pid) => isPidAlive(pid) && isOwnedLinuxStudioPid(pid, installRoot));
		if (remaining.length === 0) break;
		await new Promise((r) => setTimeout(r, 100));
	}

	/** @type {number[]} */
	const forceKilledPids = [];
	for (const pid of pids) {
		if (isPidAlive(pid) && isOwnedLinuxStudioPid(pid, installRoot)) {
			try {
				process.kill(pid, 'SIGKILL');
				forceKilledPids.push(pid);
			} catch {
				// Already exited
			}
		}
	}

	if (forceKilledPids.length > 0) {
		const killDeadline = Date.now() + 800;
		while (Date.now() < killDeadline) {
			if (forceKilledPids.every((pid) => !isPidAlive(pid))) break;
			await new Promise((r) => setTimeout(r, 50));
		}
	}

	// Clean up stale lockfile only if its recorded PID is confirmed dead.
	if (existsSync(lockPath)) {
		try {
			const parsed = JSON.parse(readFileSync(lockPath, 'utf8'));
			const lockPid = Number(parsed?.pid);
			if (!Number.isSafeInteger(lockPid) || !isPidAlive(lockPid)) {
				rmSync(lockPath, { force: true });
			}
		} catch {
			// Leave unreadable lockfile untouched
		}
	}

	return { stoppedPids: pids, forceKilledPids };
}
