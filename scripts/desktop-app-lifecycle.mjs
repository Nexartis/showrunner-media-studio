// SPDX-License-Identifier: MIT
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, resolve, join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

/** @typedef {{pid:number, ppid:number, executable:string}} AppProcess */

/** @param {string} output @returns {AppProcess[]} */
export function parseProcessList(output) {
	return output.split('\n').flatMap((line) => {
		const match = /^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line);
		return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), executable: match[3] }] : [];
	});
}

/** @returns {AppProcess[]} */
export function listProcesses() {
	return parseProcessList(
		execFileSync('/bin/ps', ['-ww', '-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
	);
}

/** Exact executable containment; names or argument substrings confer no ownership.
 * @param {string} app @param {AppProcess[]} processes */
export function bundleProcesses(app, processes) {
	const prefix = join(resolve(app), 'Contents') + sep;
	return processes.filter((row) => row.executable.startsWith(prefix));
}

/** @param {string} app @param {() => AppProcess[]} [inventory] */
export function assertAppStopped(app, inventory = listProcesses) {
	const running = bundleProcesses(app, inventory());
	if (running.length)
		throw new Error(
			`desktop_app_running: Close ${app} before replacing it (PIDs ${running.map((p) => p.pid).join(', ')})`
		);
}

/** @param {string} app
 * @param {{inventory?:()=>AppProcess[], signal?:(pid:number, signal:NodeJS.Signals)=>void, timeoutMs?:number}} [options] */
export async function stopAppBundle(app, options = {}) {
	const { inventory = listProcesses, signal = process.kill, timeoutMs = 15000 } = options;
	const owned = bundleProcesses(app, inventory());
	for (const target of owned) {
		// Recheck the exact PID/executable/parent immediately before signalling.
		const current = bundleProcesses(app, inventory()).find((p) => p.pid === target.pid);
		if (!current || current.executable !== target.executable || current.ppid !== target.ppid)
			continue;
		try {
			signal(target.pid, 'SIGTERM');
		} catch (error) {
			if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'ESRCH') throw error;
		}
	}
	const deadline = Date.now() + timeoutMs;
	while (bundleProcesses(app, inventory()).length) {
		if (Date.now() >= deadline)
			throw new Error(
				`desktop_app_stop_timeout: ${app} is still running; no broad or forced kill was attempted`
			);
		await new Promise((done) => setTimeout(done, 100));
	}
	return { stoppedPids: owned.map((p) => p.pid) };
}

/** @param {string} path */
function requireBundle(path) {
	if (!path.endsWith('.app') || lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory())
		throw new Error('desktop_bundle_invalid: Expected a real .app directory');
}

/** Keep only the newest `keep` real `.backup-*` directories for a destination app bundle.
 * Prevents multi-gigabyte disk exhaustion across repeated local installs while preserving rollback.
 * @param {string} destination
 * @param {{keep?:number, preserve?:string|null}} [options]
 * @returns {string[]} paths removed */
export function pruneOldAppBackups(destination, options = {}) {
	const target = resolve(destination);
	const keep = Math.max(0, Number.isFinite(options.keep) ? Number(options.keep) : 1);
	const preserve = options.preserve ? resolve(options.preserve) : null;
	const parent = dirname(target);
	const prefix = `${basename(target)}.backup-`;
	if (!existsSync(parent)) return [];
	/** @type {Array<{path:string, stamp:number, name:string}>} */
	const backups = [];
	for (const entry of readdirSync(parent)) {
		if (!entry.startsWith(prefix)) continue;
		const full = join(parent, entry);
		try {
			const st = lstatSync(full);
			if (st.isSymbolicLink() || !st.isDirectory()) continue;
			const match = /\.backup-(\d+)-/.exec(entry);
			const stamp = match ? Number(match[1]) : st.mtimeMs;
			backups.push({ path: full, stamp, name: entry });
		} catch {
			// Skip vanished or unreadable backup entries.
		}
	}
	backups.sort((a, b) => b.stamp - a.stamp || b.name.localeCompare(a.name));
	const kept = new Set(backups.slice(0, keep).map((b) => b.path));
	if (preserve) kept.add(preserve);
	const removed = [];
	for (const candidate of backups) {
		if (kept.has(candidate.path)) continue;
		try {
			rmSync(candidate.path, { recursive: true, force: true });
			removed.push(candidate.path);
		} catch {
			// Best-effort cleanup; never fail a completed installation on backup pruning.
		}
	}
	return removed;
}

/** A staged same-volume rename keeps the previous app recoverable.
 * @param {string} staged @param {string} destination
 * @param {{inventory?:()=>AppProcess[], rename?:typeof renameSync, keepBackups?:number}} [options] */
export function replaceAppBundle(staged, destination, options = {}) {
	const { inventory = listProcesses, rename = renameSync, keepBackups = 1 } = options;
	const source = resolve(staged),
		target = resolve(destination);
	if (source === target || source.startsWith(target + sep) || target.startsWith(source + sep))
		throw new Error('desktop_bundle_overlap: Staged and installed apps must be separate');
	requireBundle(source);
	if (
		!existsSync(join(source, 'Contents/Info.plist')) ||
		!readdirSync(join(source, 'Contents/MacOS')).length
	)
		throw new Error('desktop_bundle_incomplete: Missing app metadata or executable');
	const targetStat = lstatSync(target, { throwIfNoEntry: false });
	if (targetStat) requireBundle(target);
	assertAppStopped(target, inventory);
	const backup = targetStat ? `${target}.backup-${Date.now()}-${randomUUID()}` : null;
	if (backup) rename(target, backup);
	try {
		rename(source, target);
	} catch (error) {
		if (backup && !lstatSync(target, { throwIfNoEntry: false })) {
			try {
				rename(backup, target);
			} catch (rollbackError) {
				const rollbackMsg =
					rollbackError instanceof Error ? rollbackError.message : String(rollbackError);
				const primaryMsg = error instanceof Error ? error.message : String(error);
				throw new Error(
					`desktop_bundle_replace_rollback_failed: ${primaryMsg} (rollback failed: ${rollbackMsg}; prior bundle preserved at ${backup})`,
					{ cause: rollbackError }
				);
			}
		}
		throw error;
	}
	const prunedBackups =
		existsSync(target) && keepBackups >= 0
			? pruneOldAppBackups(target, { keep: keepBackups, preserve: backup })
			: [];
	return { destination: target, backup, prunedBackups };
}

/** @param {string} app */
export function archiveAppBundle(app) {
	const target = resolve(app);
	requireBundle(target);
	assertAppStopped(target);
	const archive = `${target}.uninstalled-${Date.now()}-${randomUUID()}`;
	renameSync(target, archive);
	return { removed: target, archive };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
	try {
		const [action, app, destination] = process.argv.slice(2);
		if (!app) throw new Error('desktop_app_path_required');
		if (action === 'check-stopped') assertAppStopped(app);
		else if (action === 'stop') console.log(JSON.stringify(await stopAppBundle(app)));
		else if (action === 'replace' && destination)
			console.log(JSON.stringify(replaceAppBundle(app, destination)));
		else if (action === 'archive') console.log(JSON.stringify(archiveAppBundle(app)));
		else throw new Error('desktop_app_action_invalid');
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exitCode = 1;
	}
}
