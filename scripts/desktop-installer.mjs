// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { homedir, platform } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = fileURLToPath(new URL('.', import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');

const action = process.argv[2]?.toLowerCase() || 'install';

/**
 * @param {string} platform
 * @param {Record<string, string | undefined>} [env]
 */
export function distributionClaim(platform, env = {}) {
	const claimSigned = env.AIMVS_CLAIM_SIGNED === '1';
	/** @param {unknown} value */
	const present = (value) => typeof value === 'string' && value.trim().length > 0;
	if (platform === 'linux') {
		return { status: 'script_only', code: 'linux_package_unshipped', signed: false, notarized: false };
	}
	if (platform === 'darwin') {
		const ready = present(env.APPLE_DEVELOPER_ID);
		if (claimSigned && !ready) {
			return { status: 'refused', code: 'notarize_identity_missing', signed: false, notarized: false };
		}
		return {
			status: ready ? 'ready_to_sign' : 'unsigned_local_bundle',
			code: ready ? 'ready_to_sign' : 'notarize_identity_missing',
			signed: false,
			notarized: false
		};
	}
	if (platform === 'win32') {
		const ready = present(env.WINDOWS_SIGNER);
		if (claimSigned && !ready) {
			return { status: 'refused', code: 'windows_signer_missing', signed: false, notarized: false };
		}
		return {
			status: ready ? 'ready_to_sign' : 'unsigned_local_bundle',
			code: ready ? 'ready_to_sign' : 'windows_signer_missing',
			signed: false,
			notarized: false
		};
	}
	return { status: 'refused', code: 'unsupported_platform', signed: false, notarized: false };
}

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
		console.log('CLI Launcher:', existsSync(join(homedir(), '.local/bin/showrunner-studio')) ? 'Present' : 'Not installed');
	}
}

/** @param {string} action */
async function handleWindows(action) {
	const psScript = action === 'uninstall' ? 'scripts/uninstall-desktop.ps1' : 'scripts/install-desktop.ps1';
	console.log(`[desktop-installer] Running Windows PowerShell script: ${psScript}...`);
	const extraArgs = process.argv.slice(3).map(arg => arg.toLowerCase() === '--purge' ? '-Purge' : arg);
	run('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(REPO_ROOT, psScript), ...extraArgs]);
}

/** @param {string} action */
async function handleLinux(action) {
	const appsDir = join(homedir(), '.local/share/applications');
	const desktopFile = join(appsDir, 'showrunner-mediastudio.desktop');
	const binDir = join(homedir(), '.local/bin');
	const destBinary = join(binDir, 'showrunner-mediastudio');

	if (action === 'install') {
		console.log('[desktop-installer] Installing Showrunner Media Studio for Linux...');
		// 1. Build icons
		run('node', [join(REPO_ROOT, 'scripts/build-icons.mjs')]);

		// 2. Build SvelteKit bundle
		run('pnpm', ['run', 'build']);

		// 3. Compile Deno Desktop
		run('deno', [
			'desktop',
			'--backend',
			'webview',
			'--no-check',
			'-o',
			'Showrunner-MediaStudio',
			'--allow-net',
			'--allow-read',
			'--allow-write',
			'--allow-env',
			'--allow-run=ffmpeg,ffprobe',
			'main.ts'
		], { cwd: join(REPO_ROOT, 'desktop') });

		// 4. Install binary
		mkdirSync(binDir, { recursive: true });
		const compiledBin = join(REPO_ROOT, 'desktop/Showrunner-MediaStudio');
		if (existsSync(compiledBin)) {
			run('cp', [compiledBin, destBinary]);
			run('chmod', ['+x', destBinary]);
		}

		// 5. Install Desktop entry & icons
		mkdirSync(appsDir, { recursive: true });
		const iconPath = join(REPO_ROOT, 'static/assets/app-icon-1024.png');
		const content = `[Desktop Entry]
Name=Showrunner Media Studio
Comment=The AI Music Video Show · Desktop Production Workstation
Exec=${destBinary} %u
Icon=${iconPath}
Terminal=false
Type=Application
Categories=AudioVideo;Video;AudioVideoEditing;
MimeType=x-scheme-handler/showrunner;x-scheme-handler/aimvs;
StartupWMClass=showrunner-mediastudio
`;
		writeFileSync(desktopFile, content, 'utf8');

		if (existsSync('/usr/bin/xdg-desktop-menu')) {
			spawnSync('xdg-desktop-menu', ['install', desktopFile]);
		}
		if (existsSync('/usr/bin/xdg-mime')) {
			spawnSync('xdg-mime', ['default', 'showrunner-mediastudio.desktop', 'x-scheme-handler/showrunner']);
			spawnSync('xdg-mime', ['default', 'showrunner-mediastudio.desktop', 'x-scheme-handler/aimvs']);
		}

		console.log(`✓ Linux installation complete: ${destBinary}`);
		console.log(`✓ Desktop entry: ${desktopFile}`);
	} else if (action === 'uninstall') {
		console.log('[desktop-installer] Uninstalling Linux desktop integration...');
		if (existsSync(desktopFile)) rmSync(desktopFile, { force: true });
		if (existsSync(destBinary)) rmSync(destBinary, { force: true });
		if (process.argv.slice(3).some((arg) => arg.toLowerCase() === '--purge' || arg.toLowerCase() === '-purge')) {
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
