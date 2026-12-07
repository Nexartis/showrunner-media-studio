// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, renameSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { distributionClaim } from '../src/lib/distribution/distribution-claim.mjs';

export { distributionClaim };

const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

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
	const installRoot = join(homedir(), '.local/share/showrunner-mediastudio');
	const appsDir = join(homedir(), '.local/share/applications');
	const iconsDir = join(homedir(), '.local/share/icons/hicolor/1024x1024/apps');
	const desktopFile = join(appsDir, 'showrunner-mediastudio.desktop');
	const iconDest = join(iconsDir, 'showrunner-mediastudio.png');
	const binDir = join(homedir(), '.local/bin');
	const destBinary = join(installRoot, 'bin/Showrunner-MediaStudio');
	const launcherBin = join(binDir, 'showrunner-studio');

	if (action === 'install') {
		console.log('[desktop-installer] Installing self-contained Showrunner Media Studio for Linux / Omarchy...');
		// 1. Build icons
		run('node', [join(REPO_ROOT, 'scripts/build-icons.mjs')]);

		// 2. Build and verify self-contained StudioRuntime (adapter-node + native addons + fonts + assets + workers)
		run('node', [join(REPO_ROOT, 'scripts/desktop-runtime.mjs'), '--verify']);

		// 3. Compile Deno Desktop Linux binary
		// On 16 KB-page Linux aarch64 hosts (e.g. Apple Silicon Omarchy/Asahi),
		// Deno's default V8 libdenort shared library crashes in ld-linux static init;
		// `--engine quickjs` avoids V8's 4 KB-page allocator assumption and boots cleanly.
		const pageSizeRes = spawnSync('getconf', ['PAGESIZE'], { encoding: 'utf8' });
		const pageSize = Number((pageSizeRes.stdout || '').trim()) || 4096;
		const linuxEngineArgs =
			process.arch === 'arm64' && pageSize > 4096 ? ['--engine', 'quickjs'] : [];
		if (linuxEngineArgs.length > 0) {
			console.log(
				`[desktop-installer] Detected ${pageSize}-byte ARM64 pages; building Deno Desktop with --engine quickjs`
			);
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

		// 4. Stage self-contained runtime + node + compiled binary
		mkdirSync(join(installRoot, 'bin'), { recursive: true });
		mkdirSync(binDir, { recursive: true });
		mkdirSync(iconsDir, { recursive: true });

		const compiledOut = join(REPO_ROOT, 'desktop/Showrunner-MediaStudio');
		if (!existsSync(compiledOut)) {
			throw new Error(`Compiled Linux binary/bundle not found at ${compiledOut}`);
		}
		if (statSync(compiledOut).isDirectory()) {
			// Deno 2.9+ `deno desktop` emits a bundle directory containing the native
			// webview launcher (`Showrunner-MediaStudio`) alongside its companion
			// `Showrunner-MediaStudio.so` runtime library.
			const bundleExec = join(compiledOut, 'Showrunner-MediaStudio');
			if (!existsSync(bundleExec)) {
				throw new Error(`Compiled Linux launcher not found inside bundle ${compiledOut}`);
			}
			rmSync(join(installRoot, 'bin'), { recursive: true, force: true });
			run('cp', ['-a', compiledOut, join(installRoot, 'bin')]);
			run('chmod', ['+x', destBinary]);
		} else {
			run('cp', [compiledOut, destBinary]);
			run('chmod', ['+x', destBinary]);
		}

		const runtimeSrc = join(REPO_ROOT, 'desktop/package/runtime');
		const runtimeDest = join(installRoot, 'StudioRuntime');
		rmSync(runtimeDest, { recursive: true, force: true });
		run('cp', ['-a', runtimeSrc, runtimeDest]);
		run('node', [join(REPO_ROOT, 'scripts/stage-portable-node.mjs'), join(runtimeDest, 'node')]);

		// 5. Write Wayland/Hyprland/Omarchy launcher
		const launcherScript = `#!/usr/bin/env bash
set -euo pipefail
if [ "\${1:-}" = "--status" ]; then
	echo "=== Showrunner Media Studio (Linux / Omarchy) ==="
	echo "Install Root: ${installRoot}"
	echo "Binary:       ${destBinary}"
	echo "Runtime:      ${runtimeDest}"
	if command -v ffmpeg >/dev/null 2>&1; then
		FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
		if grep -q '\\bdrawtext\\b' <<<"\${FFMPEG_FILTERS}"; then
			echo "FFmpeg:       $(command -v ffmpeg) (drawtext OK)"
		else
			echo "FFmpeg:       $(command -v ffmpeg) (WARNING: drawtext filter missing)"
		fi
	else
		echo "FFmpeg:       NOT FOUND (install ffmpeg)"
	fi
	exit 0
elif [ "\${1:-}" = "--stop" ]; then
	pkill -f "${destBinary}" 2>/dev/null || true
	pkill -f "${runtimeDest}/build/index.js" 2>/dev/null || true
	exit 0
fi
export MEDIA_STUDIO_RUNTIME_ROOT="${runtimeDest}"
export GDK_BACKEND="\${GDK_BACKEND:-wayland,x11}"
export WEBKIT_DISABLE_DMABUF_RENDERER="\${WEBKIT_DISABLE_DMABUF_RENDERER:-1}"
export WEBKIT_DISABLE_COMPOSITING_MODE="\${WEBKIT_DISABLE_COMPOSITING_MODE:-1}"
exec "${destBinary}" "$@"
`;
		writeFileSync(launcherBin, launcherScript, { mode: 0o755 });

		// 6. Install hicolor icon and XDG Desktop entry
		const iconSrc = join(REPO_ROOT, 'static/assets/app-icon-1024.png');
		if (existsSync(iconSrc)) {
			run('cp', [iconSrc, iconDest]);
		}
		mkdirSync(appsDir, { recursive: true });
		const content = `[Desktop Entry]
Name=Showrunner Media Studio
GenericName=Broadcast Media Workstation
Comment=Connect to your Showrunner, monitor video downloads, brand & compile shows
Exec=${launcherBin} %u
Icon=showrunner-mediastudio
Terminal=false
Type=Application
Categories=AudioVideo;Video;AudioVideoEditing;
MimeType=x-scheme-handler/showrunner;x-scheme-handler/aimvs;
StartupWMClass=Showrunner-MediaStudio
`;
		const desktopTemp = `${desktopFile}.${process.pid}.tmp`;
		writeFileSync(desktopTemp, content, 'utf8');
		renameSync(desktopTemp, desktopFile);

		spawnSync('update-desktop-database', [appsDir]);
		spawnSync('xdg-mime', [
			'default',
			'showrunner-mediastudio.desktop',
			'x-scheme-handler/showrunner'
		]);
		spawnSync('xdg-mime', [
			'default',
			'showrunner-mediastudio.desktop',
			'x-scheme-handler/aimvs'
		]);

		console.log(`✓ Linux / Omarchy self-contained install complete: ${installRoot}`);
		console.log(`✓ Launcher: ${launcherBin}`);
		console.log(`✓ Desktop entry: ${desktopFile}`);
	} else if (action === 'status') {
		console.log('=== Showrunner Media Studio Desktop Status (Linux / Omarchy) ===');
		console.log('Install Root:', existsSync(installRoot) ? installRoot : 'Not installed');
		console.log('Bundled Runtime:', existsSync(join(installRoot, 'StudioRuntime/build/index.js')) ? 'Present' : 'Absent');
		console.log('CLI Launcher:', existsSync(launcherBin) ? launcherBin : 'Not installed');
		console.log('Desktop Entry:', existsSync(desktopFile) ? desktopFile : 'Not installed');
	} else if (action === 'uninstall') {
		console.log('[desktop-installer] Uninstalling Linux desktop integration...');
		if (existsSync(desktopFile)) rmSync(desktopFile, { force: true });
		if (existsSync(launcherBin)) rmSync(launcherBin, { force: true });
		if (existsSync(iconDest)) rmSync(iconDest, { force: true });
		rmSync(join(installRoot, 'bin'), { recursive: true, force: true });
		rmSync(join(installRoot, 'StudioRuntime'), { recursive: true, force: true });
		if (
			process.argv
				.slice(3)
				.some((arg) => arg.toLowerCase() === '--purge' || arg.toLowerCase() === '-purge')
		) {
			if (existsSync(installRoot)) rmSync(installRoot, { recursive: true, force: true });
			const configDir = join(homedir(), '.config/showrunner-mediastudio');
			if (existsSync(configDir)) rmSync(configDir, { recursive: true, force: true });
		}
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
