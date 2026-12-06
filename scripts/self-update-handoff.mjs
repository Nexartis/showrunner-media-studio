#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Detached Self-Update Handoff Helper for Co-Drive Self-Evolution.
// Runs outside the running desktop app's process group so Showrunner Media Studio
// can safely build, verify, replace, sign, relaunch, health-probe, and auto-rollback
// `/Applications/Showrunner-MediaStudio.app` without mid-update self-termination.

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
	const out = {};
	for (let i = 2; i < argv.length; i += 1) {
		const a = argv[i];
		if (a.startsWith('--')) {
			const k = a.slice(2);
			const next = argv[i + 1];
			if (next && !next.startsWith('--')) {
				out[k] = next;
				i += 1;
			} else {
				out[k] = 'true';
			}
		}
	}
	return out;
}

const args = parseArgs(process.argv);
const mode = args.mode === 'rollback' ? 'rollback' : 'install';
const worktreePath = args.worktree ? resolve(args.worktree) : process.cwd();
const statusFile = args.statusFile ? resolve(args.statusFile) : join(process.cwd(), '.media-studio', 'self-dev-install-status.json');
const signingWorkspace = args.signingWorkspace ? resolve(args.signingWorkspace) : process.env.OZZYDEV_WORKSPACE_ROOT || '';
const appDest = args.appDest ? resolve(args.appDest) : '/Applications/Showrunner-MediaStudio.app';
const healthUrl = args.healthUrl || 'http://127.0.0.1:5191/api/local/showrunner/autopilot';
const jobId = args.jobId || `selfupd-${Date.now()}`;
const commitSha = args.commitSha || null;
const branch = args.branch || null;
const slug = args.slug || null;

const logLines = [];
function writeStatus(phase, extra = {}) {
	mkdirSync(dirname(statusFile), { recursive: true });
	const entry = {
		jobId,
		mode,
		slug,
		branch,
		commitSha,
		worktreePath,
		appDest,
		phase,
		updatedAt: new Date().toISOString(),
		logs: logLines.slice(-40),
		...extra
	};
	const tmp = `${statusFile}.${process.pid}.tmp`;
	writeFileSync(tmp, `${JSON.stringify(entry, null, 2)}\n`, 'utf8');
	renameSync(tmp, statusFile);
}

function note(msg) {
	logLines.push(`[${new Date().toISOString()}] ${msg}`);
}

function buildUpdaterEnv(extra = {}) {
	const home = homedir();
	const required = [
		'/opt/homebrew/bin',
		'/opt/homebrew/sbin',
		'/usr/local/bin',
		join(home, '.local', 'share', 'pnpm'),
		join(home, '.volta', 'bin'),
		'/usr/bin',
		'/bin',
		'/usr/sbin',
		'/sbin'
	];
	const existing = String(extra.PATH ?? process.env.PATH ?? '')
		.split(':')
		.map((s) => s.trim())
		.filter(Boolean);
	const merged = [];
	for (const p of [...required, ...existing]) {
		if (!merged.includes(p)) merged.push(p);
	}
	return { ...process.env, ...extra, PATH: merged.join(':') };
}

async function runCmd(bin, cmdArgs, opts = {}) {
	const res = await execFileAsync(bin, cmdArgs, {
		maxBuffer: 16 * 1024 * 1024,
		timeout: opts.timeoutMs ?? 600_000,
		cwd: opts.cwd ?? worktreePath,
		env: buildUpdaterEnv(opts.env ?? {})
	});
	return { stdout: String(res.stdout ?? ''), stderr: String(res.stderr ?? '') };
}

async function stopRunningApp() {
	note('Requesting graceful quit for Showrunner Media Studio...');
	await runCmd('osascript', ['-e', 'tell application "Showrunner Media Studio" to quit'], { timeoutMs: 10_000 }).catch(() => {});
	await new Promise((r) => setTimeout(r, 2500));

	// Check remaining PIDs anchored to appDest via lifecycle helper if available
	const lifecycleScript = join(worktreePath, 'scripts', 'desktop-app-lifecycle.mjs');
	if (existsSync(lifecycleScript)) {
		try {
			await runCmd(process.execPath, [lifecycleScript, 'check-stopped', appDest], { timeoutMs: 10_000 });
			note('Desktop app stopped cleanly.');
			return;
		} catch (err) {
			const msg = `${err?.stdout ?? ''} ${err?.stderr ?? ''} ${err?.message ?? ''}`;
			const pidMatches = msg.match(/PIDs?\s+([0-9,\s]+)/iu);
			if (pidMatches) {
				const pids = pidMatches[1]
					.split(/[,\s]+/u)
					.map((s) => Number(s.trim()))
					.filter((n) => Number.isSafeInteger(n) && n > 1 && n !== process.pid);
				for (const pid of pids) {
					try {
						process.kill(pid, 'SIGTERM');
					} catch {
						// already exited
					}
				}
				await new Promise((r) => setTimeout(r, 2500));
				for (const pid of pids) {
					try {
						process.kill(pid, 'SIGKILL');
					} catch {
						// already exited
					}
				}
			}
		}
	}
}

async function waitForHealth(timeoutMs = 35_000) {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		try {
			const res = await fetch(healthUrl, { signal: AbortSignal.timeout(3000) });
			if (res.ok) return true;
		} catch {
			// not ready yet
		}
		await new Promise((r) => setTimeout(r, 1200));
	}
	return false;
}

function findLatestBackup(destApp) {
	const parentDir = dirname(destApp);
	const prefix = `${destApp.split('/').pop()}.backup-`;
	if (!existsSync(parentDir)) return null;
	const candidates = readdirSync(parentDir)
		.filter((name) => name.startsWith(prefix))
		.map((name) => {
			const full = join(parentDir, name);
			return { full, mtimeMs: statSync(full).mtimeMs };
		})
		.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return candidates[0]?.full ?? null;
}

async function performRollback(reason) {
	const backup = findLatestBackup(appDest);
	if (!backup) {
		note(`Rollback requested (${reason}) but no backup bundle found.`);
		writeStatus('failed', { error: `${reason} (no backup bundle available for rollback)` });
		return false;
	}
	note(`Rolling back ${appDest} from backup ${backup}...`);
	writeStatus('rolling_back', { backupPath: backup, rollbackReason: reason });
	await stopRunningApp();
	const failedCopy = `${appDest}.failed-${Date.now()}`;
	if (existsSync(appDest)) {
		renameSync(appDest, failedCopy);
	}
	renameSync(backup, appDest);
	if (existsSync(failedCopy)) {
		rmSync(failedCopy, { recursive: true, force: true });
	}
	await runCmd('open', [appDest], { timeoutMs: 15_000 });
	const healthy = await waitForHealth(30_000);
	note(healthy ? 'Rollback bundle relaunched and verified healthy.' : 'Rollback relaunched (health probe timed out).');
	writeStatus(mode === 'rollback' ? (healthy ? 'rolled_back' : 'failed') : 'rolled_back', {
		restoredFrom: backup,
		healthyAfterRollback: healthy,
		...(mode === 'install' ? { error: `Auto-rolled back after failed health check: ${reason}` } : {})
	});
	return healthy;
}

async function main() {
	if (mode === 'rollback') {
		writeStatus('rolling_back', { startedAt: new Date().toISOString() });
		await performRollback('operator_requested_rollback');
		return;
	}

	writeStatus('building', { startedAt: new Date().toISOString() });
	try {
		// Step 1: Pre-build & verify runtime BEFORE touching the running app!
		note('Step 1/4: Pre-building & verifying StudioRuntime before stopping live app...');
		await runCmd(process.execPath, [join(worktreePath, 'scripts', 'desktop-runtime.mjs'), '--verify'], {
			timeoutMs: 300_000
		});
		note('StudioRuntime pre-build verified.');

		// Step 2: Stop running app cleanly
		writeStatus('stopping_app');
		note('Step 2/4: Stopping running desktop app...');
		await stopRunningApp();

		// Step 3: Run canonical signed desktop installer (preserves atomic .backup-* bundle)
		writeStatus('installing');
		note('Step 3/4: Running scripts/install-desktop.sh (signed bundle + backup)...');
		await runCmd('bash', [join(worktreePath, 'scripts', 'install-desktop.sh')], {
			timeoutMs: 420_000,
			env: signingWorkspace ? { OZZYDEV_WORKSPACE_ROOT: signingWorkspace } : {}
		});
		note('Signed desktop bundle installed cleanly.');

		// Step 4: Relaunch and health-probe
		writeStatus('relaunching');
		note('Step 4/4: Relaunching Showrunner-MediaStudio.app and probing health...');
		await runCmd('open', [appDest], { timeoutMs: 15_000 });
		const healthy = await waitForHealth(35_000);
		if (!healthy) {
			await performRollback('New build failed loopback health probe within 35s');
			return;
		}
		note('New build is live and verified healthy on 127.0.0.1:5191.');
		writeStatus('verified', {
			completedAt: new Date().toISOString(),
			backupAvailable: findLatestBackup(appDest)
		});
	} catch (err) {
		const msg = err instanceof Error ? err.message : String(err);
		note(`Self-update failed: ${msg}`);
		// If the app was already stopped, relaunch existing/backup app so operator is never stranded
		const healthyNow = await waitForHealth(3_000);
		if (!healthyNow) {
			await performRollback(msg);
		} else {
			writeStatus('failed', { error: msg, completedAt: new Date().toISOString() });
		}
	}
}

main().catch((err) => {
	note(`Fatal updater error: ${err instanceof Error ? err.message : String(err)}`);
	writeStatus('failed', { error: err instanceof Error ? err.message : String(err) });
	process.exit(1);
});
