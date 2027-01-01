// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	linkSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { distributionClaim } from '../src/lib/distribution/distribution-claim.mjs';
import {
	resolveLinuxConfigDir,
	resolveLinuxDataDir,
	resolveLinuxInstallRoot,
	resolveLinuxXdgDataHome,
	stopOwnedLinuxProcesses
} from './linux-process-control.mjs';

export { distributionClaim };

const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const LINUX_GSTREAMER_CHECK = join(REPO_ROOT, 'desktop/package/check-gstreamer.sh');
const LINUX_ICON_SIZES = ['48x48', '128x128', '256x256', '512x512', '1024x1024'];

const action = process.argv[2]?.toLowerCase() || 'install';

/**
 * @param {string} cmd
 * @param {string[]} args
 * @param {import('node:child_process').SpawnSyncOptions} [options]
 */
function run(cmd, args, options = {}) {
	const res = spawnSync(cmd, args, {
		stdio: 'inherit',
		cwd: REPO_ROOT,
		...options
	});
	if (res.error) throw res.error;
	if (res.status !== 0) {
		throw new Error(`${cmd} exited with code ${res.status}`);
	}
	return res;
}

export function buildLinuxLauncherScript() {
	return `#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
set -euo pipefail

SELF_PATH="$(readlink -f "\${BASH_SOURCE[0]}")"
BIN_DIR="$(cd "$(dirname "\${SELF_PATH}")" && pwd)"
ROOT_DIR="$(cd "\${BIN_DIR}/.." && pwd)"
APP_BIN="\${BIN_DIR}/Showrunner-MediaStudio"
RUNTIME_DIR="\${ROOT_DIR}/StudioRuntime"
RUNTIME_NODE="\${RUNTIME_DIR}/node"
RUNTIME_ENTRY="\${RUNTIME_DIR}/build/index.js"
XDG_DATA="\${XDG_DATA_HOME:-\${HOME}/.local/share}"
ENV_FILE="\${XDG_CONFIG_HOME:-\${HOME}/.config}/showrunner-media-studio/env"

if [ -f "\${ENV_FILE}" ] && [ ! -L "\${ENV_FILE}" ] && [ -O "\${ENV_FILE}" ]; then
	while IFS= read -r line || [ -n "\${line}" ]; do
		line="\${line#"\${line%%[![:space:]]*}"}"
		[ -z "\${line}" ] && continue
		[[ "\${line}" == \\#* ]] && continue
		if [[ "\${line}" =~ ^export[[:space:]]+(.+)$ ]]; then
			line="\${BASH_REMATCH[1]}"
		fi
		[[ "\${line}" == *=* ]] || continue
		key="\${line%%=*}"
		val="\${line#*=}"
		key="\${key#"\${key%%[![:space:]]*}"}"
		key="\${key%"\${key##*[![:space:]]}"}"
		val="\${val#"\${val%%[![:space:]]*}"}"
		val="\${val%"\${val##*[![:space:]]}"}"
		if [ "\${#val}" -ge 2 ] && [[ "\${val}" == \\'*\\' ]]; then
			val="\${val:1:\${#val}-2}"
		elif [ "\${#val}" -ge 2 ] && [[ "\${val}" == \\"*\\" ]]; then
			val="\${val:1:\${#val}-2}"
		fi
		[ -n "\${val}" ] || continue
		case "\${key}" in
			NODE_COMPILE_CACHE)
				norm_cache="$(realpath -m -- "\${val}" 2>/dev/null || printf '%s' "\${val}" | sed -E 's#/+#/#g')"
				if [ "\${norm_cache}" != "/tmp" ] && [[ "\${norm_cache}" != /tmp/* ]] && [ -z "\${!key:-}" ]; then
					export "\${key}=\${val}"
				fi
				;;
			SHOWRUNNER_BASE_URL|SHOWRUNNER_ALLOWED_ORIGINS|MEDIA_STUDIO_DATA_DIR|MEDIA_STUDIO_INTAKE_ROOT|MEDIA_STUDIO_ARTIFACT_ROOT|MEDIA_STUDIO_VAAPI_DEVICE|MEDIA_STUDIO_FFMPEG_THREADS|MEDIA_STUDIO_ONNX_THREADS|MEDIA_STUDIO_SHARP_CONCURRENCY|MEDIA_STUDIO_DISABLE_AUTOPILOT|DJ_SETS_VIDEO_ENCODER|LIBVA_DRIVER_NAME|LIBVA_DRIVERS_PATH|WEBKIT_DISABLE_DMABUF_RENDERER|WEBKIT_DISABLE_COMPOSITING_MODE|WEBKIT_DMABUF_RENDERER_FORCE_SHM|GDK_BACKEND)
				if [ -z "\${!key:-}" ]; then
					export "\${key}=\${val}"
				fi
				;;
		esac
	done < "\${ENV_FILE}"
fi

DATA_DIR="\${MEDIA_STUDIO_DATA_DIR:-\${XDG_DATA}/showrunner-mediastudio/data}"
LOCK_FILE="\${DATA_DIR}/media-studio-desktop.lock.json"

is_owned_pid() {
	local pid="$1"
	[[ "\${pid}" =~ ^[0-9]+$ ]] || return 1
	[ "\${pid}" -gt 1 ] || return 1
	[ "\${pid}" -ne "$$" ] || return 1
	[ -d "/proc/\${pid}" ] || return 1
	[ -O "/proc/\${pid}" ] || return 1
	local exe exe_base cmdline argv0
	exe="$(readlink "/proc/\${pid}/exe" 2>/dev/null || true)"
	exe="\${exe% (deleted)}"
	if [ "\${exe}" = "\${APP_BIN}" ] || [ "\${exe}" = "\${RUNTIME_NODE}" ]; then
		return 0
	fi
	cmdline="$(tr '\\0' '\\n' < "/proc/\${pid}/cmdline" 2>/dev/null || true)"
	argv0="$(head -n1 <<<"\${cmdline}")"
	if [ "\${argv0}" = "\${APP_BIN}" ]; then
		return 0
	fi
	exe_base="\${exe##*/}"
	if [[ "\${exe_base}" == "node" || "\${exe_base}" =~ ^node[0-9]+$ ]]; then
		if grep -Fxq "\${RUNTIME_ENTRY}" <<<"\${cmdline}"; then
			return 0
		fi
	fi
	return 1
}

stop_owned_processes() {
	local -a pids=()
	local seen=" "
	if [ -f "\${LOCK_FILE}" ]; then
		local lock_pid
		lock_pid="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p' "\${LOCK_FILE}" | head -n1 || true)"
		if [ -n "\${lock_pid}" ] && is_owned_pid "\${lock_pid}"; then
			pids+=("\${lock_pid}")
			seen="\${seen}\${lock_pid} "
		fi
	fi
	local proc_dir p
	for proc_dir in /proc/[0-9]*; do
		p="\${proc_dir#/proc/}"
		case "\${seen}" in
			*" \${p} "*) continue ;;
		esac
		if is_owned_pid "\${p}"; then
			pids+=("\${p}")
			seen="\${seen}\${p} "
		fi
	done

	if [ "\${#pids[@]}" -gt 0 ]; then
		for p in "\${pids[@]}"; do
			kill -TERM "\${p}" 2>/dev/null || true
		done
		local i=0
		while [ "\${i}" -lt 25 ]; do
			local still_alive=0
			for p in "\${pids[@]}"; do
				if is_owned_pid "\${p}"; then
					still_alive=1
					break
				fi
			done
			[ "\${still_alive}" = "0" ] && break
			sleep 0.1
			i=$((i + 1))
		done
		for p in "\${pids[@]}"; do
			if is_owned_pid "\${p}"; then
				kill -KILL "\${p}" 2>/dev/null || true
			fi
		done
	fi

	if [ -f "\${LOCK_FILE}" ]; then
		local lp
		lp="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p' "\${LOCK_FILE}" | head -n1 || true)"
		if [ -z "\${lp}" ] || ! kill -0 "\${lp}" 2>/dev/null; then
			rm -f "\${LOCK_FILE}"
		fi
	fi
}

if [ "\${1:-}" = "--status" ]; then
	VERSION="unknown"
	if [ -f "\${RUNTIME_DIR}/package.json" ]; then
		VERSION="$(sed -nE 's/^[[:space:]]*"version"[[:space:]]*:[[:space:]]*"([^"]+)".*/\\1/p' "\${RUNTIME_DIR}/package.json" | head -n1 || printf 'unknown')"
	fi
	DESKTOP_PORT="5180"
	RUNTIME_PORT="5191"
	LOCK_STATE="absent"
	if [ -f "\${LOCK_FILE}" ]; then
		LOCK_PID="$(sed -nE 's/.*"pid"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p' "\${LOCK_FILE}" | head -n1 || true)"
		LOCK_DPORT="$(sed -nE 's/.*"port"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p' "\${LOCK_FILE}" | head -n1 || true)"
		LOCK_RPORT="$(sed -nE 's/.*"runtimePort"[[:space:]]*:[[:space:]]*([0-9]+).*/\\1/p' "\${LOCK_FILE}" | head -n1 || true)"
		[ -n "\${LOCK_DPORT}" ] && DESKTOP_PORT="\${LOCK_DPORT}"
		[ -n "\${LOCK_RPORT}" ] && RUNTIME_PORT="\${LOCK_RPORT}"
		if [ -n "\${LOCK_PID}" ] && kill -0 "\${LOCK_PID}" 2>/dev/null; then
			LOCK_STATE="pid \${LOCK_PID} (running)"
		else
			LOCK_STATE="pid \${LOCK_PID:-unknown} (stale)"
		fi
	fi
	DESKTOP_HEALTH="offline"
	RUNTIME_HEALTH="offline"
	if command -v curl >/dev/null 2>&1; then
		if curl -fsS --max-time 2 "http://127.0.0.1:\${DESKTOP_PORT}/health" >/dev/null 2>&1; then
			DESKTOP_HEALTH="online (http://127.0.0.1:\${DESKTOP_PORT}/health)"
		fi
		if curl -fsS --max-time 2 "http://127.0.0.1:\${RUNTIME_PORT}/api/health" >/dev/null 2>&1; then
			RUNTIME_HEALTH="online (http://127.0.0.1:\${RUNTIME_PORT}/api/health)"
		fi
	else
		DESKTOP_HEALTH="unprobed (curl not installed)"
		RUNTIME_HEALTH="unprobed (curl not installed)"
	fi
	echo "=== Showrunner Media Studio (Linux / Omarchy) ==="
	echo "Version:      \${VERSION}"
	echo "Install Root: \${ROOT_DIR}"
	echo "Binary:       \${APP_BIN}"
	echo "Runtime:      \${RUNTIME_DIR}"
	echo "Data Dir:     \${DATA_DIR}"
	echo "Lockfile:     \${LOCK_STATE}"
	echo "Desktop HTTP: \${DESKTOP_HEALTH}"
	echo "Runtime API:  \${RUNTIME_HEALTH}"
	echo "Session:      desktop=\${XDG_CURRENT_DESKTOP:-unknown} wayland=\${WAYLAND_DISPLAY:-unset} hyprland=$([ -n "\${HYPRLAND_INSTANCE_SIGNATURE:-}" ] && printf 'active' || printf 'inactive') gdk=\${GDK_BACKEND:-wayland,x11}"
	if command -v ffmpeg >/dev/null 2>&1; then
		FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
		FFMPEG_ENCODERS="$(ffmpeg -hide_banner -encoders 2>/dev/null || true)"
		DRAWTEXT_STATE="WARNING: drawtext missing"
		if grep -q '\\bdrawtext\\b' <<<"\${FFMPEG_FILTERS}"; then
			DRAWTEXT_STATE="drawtext OK"
		fi
		VAAPI_DEV="\${MEDIA_STUDIO_VAAPI_DEVICE:-/dev/dri/renderD128}"
		VAAPI_STATE="vaapi unavailable"
		if grep -q '\\bh264_vaapi\\b' <<<"\${FFMPEG_ENCODERS}" && [ -r "\${VAAPI_DEV}" ] && [ -w "\${VAAPI_DEV}" ]; then
			VAAPI_STATE="vaapi OK (\${VAAPI_DEV})"
		elif grep -q '\\bh264_vaapi\\b' <<<"\${FFMPEG_ENCODERS}" && [ -e "\${VAAPI_DEV}" ]; then
			VAAPI_STATE="vaapi encoder present (device \${VAAPI_DEV} lacks R/W permission)"
		elif grep -q '\\bh264_vaapi\\b' <<<"\${FFMPEG_ENCODERS}"; then
			VAAPI_STATE="vaapi encoder present (device \${VAAPI_DEV} absent)"
		fi
		echo "FFmpeg:       $(command -v ffmpeg) (\${DRAWTEXT_STATE}; \${VAAPI_STATE})"
	else
		echo "FFmpeg:       NOT FOUND (install ffmpeg)"
	fi
	bash "\${BIN_DIR}/check-gstreamer.sh" --status || true
	exit 0
elif [ "\${1:-}" = "--stop" ]; then
	stop_owned_processes
	exit 0
fi

bash "\${BIN_DIR}/check-gstreamer.sh"
SOFTWARE_GL=0
FORWARD_ARGS=()
for arg in "$@"; do
	if [ "\${arg}" = "--software-gl" ]; then
		SOFTWARE_GL=1
	else
		FORWARD_ARGS+=("\${arg}")
	fi
done

export MEDIA_STUDIO_RUNTIME_ROOT="\${RUNTIME_DIR}"

export GDK_BACKEND="\${GDK_BACKEND:-wayland,x11}"
export WEBKIT_DISABLE_DMABUF_RENDERER="\${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
if [ "\${SOFTWARE_GL}" = "1" ]; then
	export WEBKIT_DISABLE_COMPOSITING_MODE=1
fi
exec "\${APP_BIN}" "\${FORWARD_ARGS[@]}"
`;
}

/** @param {string[]} argv */
function parseSiteUrlFlag(argv) {
	for (let i = 0; i < argv.length; i += 1) {
		const a = argv[i];
		if ((a === '--site-url' || a === '--site') && argv[i + 1]) {
			return argv[i + 1];
		}
		if (a.startsWith('--site-url=')) return a.slice('--site-url='.length);
		if (a.startsWith('--site=')) return a.slice('--site='.length);
	}
	return '';
}

/** @param {string} siteUrl */
function validateSiteUrl(siteUrl) {
	const httpsRe = /^https:\/\/[^\s'"$\\`]+$/u;
	const loopbackRe = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])(:[0-9]{1,5})?(\/[^\s'"$\\`]*)?$/u;
	if (!httpsRe.test(siteUrl) && !loopbackRe.test(siteUrl)) {
		throw new Error('--site-url must be an https:// origin or loopback http:// origin.');
	}
}

/** @param {string} file */
function ownedLinuxSettings(file) {
	const stat = lstatSync(file, { throwIfNoEntry: false });
	if (!stat) return false;
	if (!stat.isFile() || typeof process.getuid !== 'function' || stat.uid !== process.getuid()) {
		throw new Error(`Refusing to replace settings without an owned regular file at ${file}`);
	}
	return true;
}

/**
 * @param {string} configDir
 * @param {string} siteUrl
 */
export function updateLinuxEnvSiteUrl(configDir, siteUrl) {
	if (!siteUrl) return;
	validateSiteUrl(siteUrl);
	const cleanUrl = siteUrl.replace(/\/+$/u, '');
	mkdirSync(configDir, { recursive: true, mode: 0o700 });
	chmodSync(configDir, 0o700);
	const envFile = join(configDir, 'env');
	const preserved = [];
	const siteUrlLineRe = /^\s*(?:export\s+)?SHOWRUNNER_BASE_URL\s*=/u;
	if (ownedLinuxSettings(envFile)) {
		for (const line of readFileSync(envFile, 'utf8').split(/\r?\n/u)) {
			if (line && !siteUrlLineRe.test(line)) preserved.push(line);
		}
	}
	preserved.push(`SHOWRUNNER_BASE_URL='${cleanUrl}'`);
	const dir = mkdtempSync(`${envFile}.stage.`);
	const tmpEnv = join(dir, 'new');
	try {
		writeFileSync(tmpEnv, `${preserved.join('\n')}\n`, { mode: 0o600 });
		chmodSync(tmpEnv, 0o600);
		ownedLinuxSettings(envFile);
		renameSync(tmpEnv, envFile);
	} finally {
		removeInstallStage(dir);
	}
}

/** @param {string} installRoot */
function hasLinuxUpgradeBackups(installRoot) {
	// Both installers save originals before publishing. An empty previous/
	// after manual recovery is harmless. Never follow links into a stage.
	const stage = /^\.stage\.(?:[A-Za-z0-9]{6}|[A-Za-z0-9]{8})$/u;
	try {
		if (!lstatSync(installRoot, { throwIfNoEntry: false })) return false;
		for (const entry of readdirSync(installRoot, { withFileTypes: true })) {
			if (!entry.isDirectory() || !stage.test(entry.name)) continue;
			const saved = join(installRoot, entry.name, 'previous');
			if (!lstatSync(saved, { throwIfNoEntry: false })?.isDirectory()) continue;
			for (const name of ['bin', 'StudioRuntime']) {
				if (lstatSync(join(saved, name), { throwIfNoEntry: false })) return true;
			}
		}
		return false;
	} catch (cause) {
		throw new Error(
			'Cannot inspect Studio upgrade backups. Check permissions on the install directory and .stage.*/previous before retrying.',
			{ cause }
		);
	}
}

/** Cleanup after commit must never initiate rollback. @param {string} dir */
function removeInstallStage(dir) {
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch (error) {
		console.warn(`Could not clean install stage ${dir}`, error);
	}
}

/** Keep each entry on its own filesystem. Hard links preserve even a dangling
 * symlink without moving or following it before the atomic replacement. */
function linuxIntegration() {
	/** @type {{dir:string, target:string, saved:boolean, published:boolean}[]} */
	const entries = [];
	return {
		/** @param {string} target */
		prepare(target) {
			const stat = lstatSync(target, { throwIfNoEntry: false });
			if (stat && !stat.isFile() && !stat.isSymbolicLink()) {
				throw new Error(`Cannot replace ${target}`);
			}
			const dir = mkdtempSync(`${target}.stage.`);
			entries.push({ dir, target, saved: !!stat, published: false });
			if (stat) linkSync(target, join(dir, 'previous'));
			return join(dir, 'new');
		},
		publish() {
			for (const entry of entries) {
				renameSync(join(entry.dir, 'new'), entry.target);
				entry.published = true;
			}
		},
		/** @param {boolean} rollback */
		finish(rollback) {
			for (const { dir, target, saved, published } of entries.reverse()) {
				if (rollback && published) {
					try {
						if (saved) renameSync(join(dir, 'previous'), target);
						else rmSync(target, { force: true });
					} catch (error) {
						console.error(`Could not restore ${target}. Keeping ${dir}`, error);
						continue;
					}
				}
				removeInstallStage(dir);
			}
		}
	};
}

/** @param {string} action */
async function handleMac(action) {
	if (action === 'install') {
		console.log('[desktop-installer] Running macOS install script...');
		run('bash', [join(REPO_ROOT, 'scripts/install-desktop.sh')]);
	} else if (action === 'uninstall') {
		console.log('[desktop-installer] Running macOS uninstall script...');
		run('bash', [join(REPO_ROOT, 'scripts/uninstall-desktop.sh'), ...process.argv.slice(3)]);
	} else if (action === 'status') {
		const app1 = '/Applications/Showrunner-MediaStudio.app';
		const app2 = join(homedir(), 'Applications/Showrunner-MediaStudio.app');
		const installed = existsSync(app1) ? app1 : existsSync(app2) ? app2 : null;
		console.log('=== Showrunner Media Studio Desktop Status (macOS) ===');
		console.log('Application Bundle:', installed || 'Not installed');
		console.log(
			'CLI Launcher:',
			existsSync(join(homedir(), '.local/bin/showrunner-studio')) ? 'Present' : 'Not installed'
		);
	}
}

/** @param {string} action */
async function handleWindows(action) {
	const psScript =
		action === 'uninstall' ? 'scripts/uninstall-desktop.ps1' : 'scripts/install-desktop.ps1';
	console.log(`[desktop-installer] Running Windows PowerShell script: ${psScript}...`);
	const extraArgs = process.argv
		.slice(3)
		.map((arg) => (arg.toLowerCase() === '--purge' ? '-Purge' : arg));
	run('powershell', [
		'-NoProfile',
		'-ExecutionPolicy',
		'Bypass',
		'-File',
		join(REPO_ROOT, psScript),
		...extraArgs
	]);
}

/** @param {string} action */
async function handleLinux(action) {
	const xdgDataHome = resolveLinuxXdgDataHome();
	const installRoot = resolveLinuxInstallRoot();
	const dataDir = resolveLinuxDataDir();
	const configDir = resolveLinuxConfigDir();
	const appsDir = join(xdgDataHome, 'applications');
	const hicolorDir = join(xdgDataHome, 'icons/hicolor');
	const desktopFile = join(appsDir, 'showrunner-mediastudio.desktop');
	const binDir = join(homedir(), '.local/bin');
	const launcherBin = join(binDir, 'showrunner-studio');

	if (action === 'install') {
		if (hasLinuxUpgradeBackups(installRoot)) {
			throw new Error(
				'Possible interrupted Studio upgrade. Keep all staged files. Verify bin, StudioRuntime, desktop entries and site settings. Restore or archive the backups in .stage.*/previous before retrying.'
			);
		}
		console.log(
			'[desktop-installer] Installing self-contained Showrunner Media Studio for Linux / Omarchy...'
		);
		run('bash', [LINUX_GSTREAMER_CHECK]);
		const siteUrl = parseSiteUrlFlag(process.argv.slice(3));
		if (siteUrl) {
			validateSiteUrl(siteUrl);
			ownedLinuxSettings(join(configDir, 'env'));
		}

		// 1. Build icons
		run('node', [join(REPO_ROOT, 'scripts/build-icons.mjs')]);

		// 2. Build and verify self-contained StudioRuntime (adapter-node + native addons + workers)
		run('node', [join(REPO_ROOT, 'scripts/desktop-runtime.mjs'), '--verify']);

		// 3. Compile Deno Desktop Linux binary
		const linuxEngineArgs = process.arch === 'arm64' ? ['--engine', 'quickjs'] : [];
		if (linuxEngineArgs.length > 0) {
			console.log('[desktop-installer] Compiling ARM64 Linux Deno Desktop with --engine quickjs');
		}
		run(
			'deno',
			[
				'desktop',
				'--backend',
				'webview',
				...linuxEngineArgs,
				'--no-check',
				'-o',
				'Showrunner-MediaStudio',
				'--allow-net',
				'--allow-read',
				'--allow-write',
				'--allow-env',
				'--allow-run',
				'main.ts'
			],
			{ cwd: join(REPO_ROOT, 'desktop') }
		);

		const compiledOut = join(REPO_ROOT, 'desktop/Showrunner-MediaStudio');
		if (!existsSync(compiledOut)) {
			throw new Error(`Compiled Linux binary/bundle not found at ${compiledOut}`);
		}
		const runtimeSrc = join(REPO_ROOT, 'desktop/package/runtime');
		if (!existsSync(join(runtimeSrc, 'build', 'index.js'))) {
			throw new Error(`StudioRuntime build/index.js not found at ${runtimeSrc}`);
		}

		if (process.arch === 'arm64') {
			run(process.execPath, [join(SCRIPT_DIR, 'verify-linux-arm64.mjs'), '--host', compiledOut]);
		}
		mkdirSync(configDir, { recursive: true, mode: 0o700 });
		chmodSync(configDir, 0o700);

		// 4. Finish staging before interrupting a working installation.
		mkdirSync(installRoot, { recursive: true });
		mkdirSync(binDir, { recursive: true });
		mkdirSync(appsDir, { recursive: true });
		mkdirSync(hicolorDir, { recursive: true });

		const stageDir = mkdtempSync(join(installRoot, '.stage.'));
		const prevDir = join(stageDir, 'previous');
		const components = ['bin', 'StudioRuntime'];
		const published = new Set();
		const integration = linuxIntegration();
		try {
			mkdirSync(join(stageDir, 'bin'));
			mkdirSync(prevDir);
			if (statSync(compiledOut).isDirectory()) {
				const bundleExec = join(compiledOut, 'Showrunner-MediaStudio');
				if (!existsSync(bundleExec)) {
					throw new Error(`Compiled Linux launcher not found inside bundle ${compiledOut}`);
				}
				rmSync(join(stageDir, 'bin'), { recursive: true, force: true });
				run('cp', ['-a', compiledOut, join(stageDir, 'bin')]);
			} else {
				run('cp', [compiledOut, join(stageDir, 'bin/Showrunner-MediaStudio')]);
			}
			// Remove stray Deno-emitted .desktop files from bin/
			for (const entry of readdirSync(join(stageDir, 'bin'))) {
				if (/^com\.deno\.desktop\..*\.desktop$/u.test(entry)) {
					rmSync(join(stageDir, 'bin', entry), { force: true });
				}
			}
			chmodSync(join(stageDir, 'bin/Showrunner-MediaStudio'), 0o755);

			const stagedRuntime = join(stageDir, 'StudioRuntime');
			run('cp', ['-a', runtimeSrc, stagedRuntime]);
			run('node', [
				join(REPO_ROOT, 'scripts/stage-portable-node.mjs'),
				join(stagedRuntime, 'node')
			]);
			if (process.arch === 'arm64') {
				run(process.execPath, [
					join(SCRIPT_DIR, 'verify-linux-arm64.mjs'),
					'--host',
					join(stageDir, 'bin'),
					stagedRuntime
				]);
			}

			// Unified Wayland/Hyprland/Omarchy launcher inside installRoot/bin
			copyFileSync(LINUX_GSTREAMER_CHECK, join(stageDir, 'bin/check-gstreamer.sh'));
			const stagedLauncher = join(stageDir, 'bin/showrunner-studio');
			writeFileSync(stagedLauncher, buildLinuxLauncherScript(), { mode: 0o755 });
			chmodSync(stagedLauncher, 0o755);

			symlinkSync(join(installRoot, 'bin/showrunner-studio'), integration.prepare(launcherBin));
			const icons = join(stageDir, 'icons');
			run('node', [
				join(REPO_ROOT, 'scripts/build-icons.mjs'),
				'--linux-hicolor',
				icons,
				'--slug',
				'showrunner-mediastudio'
			]);
			for (const size of LINUX_ICON_SIZES) {
				const path = join(size, 'apps', 'showrunner-mediastudio.png');
				const icon = join(icons, path);
				if (!existsSync(icon)) continue;
				mkdirSync(join(hicolorDir, size, 'apps'), { recursive: true });
				copyFileSync(icon, integration.prepare(join(hicolorDir, path)));
			}
			const content = `[Desktop Entry]
Type=Application
Version=1.0
Name=Showrunner Media Studio
GenericName=Broadcast Media Workstation
Comment=Connect to your Showrunner, monitor video downloads, brand & compile shows
Exec="${launcherBin}" %u
Icon=showrunner-mediastudio
Terminal=false
Categories=AudioVideo;Video;AudioVideoEditing;
Keywords=showrunner;video;broadcast;media;studio;
StartupWMClass=com.deno.desktop.showrunner-mediastudio
SingleMainWindow=true
StartupNotify=true
MimeType=x-scheme-handler/showrunner;x-scheme-handler/aimvs;
`;
			writeFileSync(integration.prepare(desktopFile), content, 'utf8');

			// 5. Only remove components we actually published. A failed backup
			// can leave the original runtime in its live location.
			await stopOwnedLinuxProcesses(installRoot, { dataDir });
			for (const name of components) {
				const live = join(installRoot, name);
				if (lstatSync(live, { throwIfNoEntry: false })) renameSync(live, join(prevDir, name));
			}
			for (const name of components) {
				renameSync(join(stageDir, name), join(installRoot, name));
				published.add(name);
			}
			integration.publish();
			if (siteUrl) updateLinuxEnvSiteUrl(configDir, siteUrl);
		} catch (error) {
			integration.finish(true);
			for (const name of components) {
				const live = join(installRoot, name);
				const backup = join(prevDir, name);
				if (published.has(name)) rmSync(live, { recursive: true, force: true });
				if (lstatSync(backup, { throwIfNoEntry: false })) renameSync(backup, live);
			}
			// If restoration itself fails, leave the remaining originals intact.
			removeInstallStage(stageDir);
			throw error;
		}
		integration.finish(false);
		removeInstallStage(stageDir);

		spawnSync('update-desktop-database', [appsDir]);
		spawnSync('gtk-update-icon-cache', ['-f', '-t', hicolorDir]);
		spawnSync('xdg-mime', [
			'default',
			'showrunner-mediastudio.desktop',
			'x-scheme-handler/showrunner'
		]);
		spawnSync('xdg-mime', ['default', 'showrunner-mediastudio.desktop', 'x-scheme-handler/aimvs']);

		if (siteUrl)
			console.log(`✓ Saved default Showrunner Cubi URL to ${join(configDir, 'env')} (chmod 600)`);
		console.log(`✓ Linux / Omarchy self-contained install complete: ${installRoot}`);
		console.log(`✓ Launcher: ${launcherBin}`);
		console.log(`✓ Desktop entry: ${desktopFile}`);
	} else if (action === 'status') {
		if (existsSync(launcherBin)) {
			run(launcherBin, ['--status']);
			return;
		}
		console.log('=== Showrunner Media Studio Desktop Status (Linux / Omarchy) ===');
		console.log('Install Root:', existsSync(installRoot) ? installRoot : 'Not installed');
		console.log(
			'Bundled Runtime:',
			existsSync(join(installRoot, 'StudioRuntime/build/index.js')) ? 'Present' : 'Absent'
		);
		console.log('CLI Launcher:', existsSync(launcherBin) ? launcherBin : 'Not installed');
		console.log('Desktop Entry:', existsSync(desktopFile) ? desktopFile : 'Not installed');
	} else if (action === 'uninstall') {
		console.log('[desktop-installer] Uninstalling Linux desktop integration...');
		await stopOwnedLinuxProcesses(installRoot, { dataDir });
		if (existsSync(desktopFile)) rmSync(desktopFile, { force: true });
		if (existsSync(launcherBin)) rmSync(launcherBin, { force: true });
		for (const size of LINUX_ICON_SIZES) {
			const iconPath = join(hicolorDir, size, 'apps', 'showrunner-mediastudio.png');
			if (existsSync(iconPath)) rmSync(iconPath, { force: true });
		}
		rmSync(join(installRoot, 'bin'), { recursive: true, force: true });
		rmSync(join(installRoot, 'StudioRuntime'), { recursive: true, force: true });
		if (
			process.argv
				.slice(3)
				.some((arg) => arg.toLowerCase() === '--purge' || arg.toLowerCase() === '-purge')
		) {
			if (existsSync(installRoot)) rmSync(installRoot, { recursive: true, force: true });
			if (existsSync(configDir)) rmSync(configDir, { recursive: true, force: true });
		}
		spawnSync('update-desktop-database', [appsDir]);
		spawnSync('gtk-update-icon-cache', ['-f', '-t', hicolorDir]);
		console.log('✓ Linux uninstall complete.');
	}
}

async function main() {
	const currentPlatform = platform();
	console.log(`=== Showrunner Media Studio Desktop Installer (${action}) ===`);
	console.log(`Platform: ${currentPlatform}`);
	const claim = distributionClaim(currentPlatform, process.env);
	console.log(
		`[desktop-installer] distribution=${claim.code} signed=${claim.signed} notarized=${claim.notarized}`
	);
	if (claim.status === 'refused') {
		throw new Error(claim.code);
	}

	if (currentPlatform === 'darwin') {
		await handleMac(action);
	} else if (currentPlatform === 'win32') {
		await handleWindows(action);
	} else if (currentPlatform === 'linux') {
		await handleLinux(action);
	} else {
		throw new Error(`Unsupported platform: ${currentPlatform}`);
	}
}

const invokedDirectly =
	process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1]);
if (invokedDirectly) {
	main().catch((err) => {
		console.error('[desktop-installer] Error:', err.message);
		process.exit(1);
	});
}
