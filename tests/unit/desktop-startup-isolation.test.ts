// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
	buildLinuxLauncherScript,
	updateLinuxEnvSiteUrl
} from '../../scripts/desktop-installer.mjs';

describe('desktop-installer Linux env & launcher hardening', () => {
	it('strips export SHOWRUNNER_BASE_URL=... and indented variants while preserving other keys', () => {
		const root = mkdtempSync(join(tmpdir(), 'sms-env-siteurl-'));
		try {
			const configDir = join(root, 'config');
			mkdirSync(configDir, { recursive: true, mode: 0o700 });
			const envFile = join(configDir, 'env');
			writeFileSync(
				envFile,
				[
					'# User overrides',
					"export SHOWRUNNER_BASE_URL='https://old.example'",
					'  SHOWRUNNER_BASE_URL = https://older.example',
					'MEDIA_STUDIO_ONNX_THREADS=4',
					"MEDIA_STUDIO_SHARP_CONCURRENCY='2'",
					'NODE_COMPILE_CACHE=/var/cache/studio-node'
				].join('\n') + '\n',
				'utf8'
			);

			updateLinuxEnvSiteUrl(configDir, 'https://fresh.example/');

			const lines = readFileSync(envFile, 'utf8')
				.trim()
				.split('\n');
			expect(lines).toEqual([
				'# User overrides',
				'MEDIA_STUDIO_ONNX_THREADS=4',
				"MEDIA_STUDIO_SHARP_CONCURRENCY='2'",
				'NODE_COMPILE_CACHE=/var/cache/studio-node',
				"SHOWRUNNER_BASE_URL='https://fresh.example'"
			]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('launcher script allows expanded tuning keys, rejects /tmp NODE_COMPILE_CACHE, and verifies VA-API R/W permission', () => {
		const script = buildLinuxLauncherScript();
		expect(script).toContain('NODE_COMPILE_CACHE');
		expect(script).toContain('WEBKIT_DMABUF_RENDERER_FORCE_SHM');
		expect(script).toContain('GDK_BACKEND');
		expect(script).toContain('MEDIA_STUDIO_ONNX_THREADS');
		expect(script).toContain('MEDIA_STUDIO_SHARP_CONCURRENCY');
		expect(script).toContain('lacks R/W permission');
		expect(script).toContain('[ -r "${VAAPI_DEV}" ] && [ -w "${VAAPI_DEV}" ]');

		if (process.platform !== 'linux') return;
		if (typeof process.getuid === 'function' && process.getuid() === 0) return;

		const root = mkdtempSync(join(tmpdir(), 'sms-launcher-probe-'));
		try {
			const installRoot = join(root, 'install');
			const binDir = join(installRoot, 'bin');
			const fakeBin = join(root, 'fake-bin');
			const configHome = join(root, 'xdg-config');
			const dataHome = join(root, 'xdg-data');
			mkdirSync(binDir, { recursive: true });
			mkdirSync(join(installRoot, 'StudioRuntime'), { recursive: true });
			mkdirSync(fakeBin, { recursive: true });
			mkdirSync(join(configHome, 'showrunner-media-studio'), { recursive: true });
			mkdirSync(dataHome, { recursive: true });

			copyFileSync('desktop/package/check-gstreamer.sh', join(binDir, 'check-gstreamer.sh'));
			const inspector = join(fakeBin, 'gst-inspect-1.0');
			writeFileSync(inspector, '#!/bin/bash\nexit 0\n', { mode: 0o755 });
			const launcherPath = join(binDir, 'showrunner-studio');
			writeFileSync(launcherPath, script, { mode: 0o755 });
			chmodSync(launcherPath, 0o755);

			const fakeApp = join(binDir, 'Showrunner-MediaStudio');
			writeFileSync(
				fakeApp,
				`#!/usr/bin/env bash
printf 'CACHE=%s\\nONNX=%s\\nSHARP=%s\\nSHM=%s\\nGDK=%s\\n' "\${NODE_COMPILE_CACHE:-}" "\${MEDIA_STUDIO_ONNX_THREADS:-}" "\${MEDIA_STUDIO_SHARP_CONCURRENCY:-}" "\${WEBKIT_DMABUF_RENDERER_FORCE_SHM:-}" "\${GDK_BACKEND:-}"
`,
				{ mode: 0o755 }
			);
			chmodSync(fakeApp, 0o755);

			const fakeFfmpeg = join(fakeBin, 'ffmpeg');
			writeFileSync(
				fakeFfmpeg,
				`#!/usr/bin/env bash
if [ "\${2:-}" = "-filters" ]; then
  echo " ... drawtext V->V Draw text"
elif [ "\${2:-}" = "-encoders" ]; then
  echo " V..... h264_vaapi H.264/AVC (VAAPI)"
fi
`,
				{ mode: 0o755 }
			);
			chmodSync(fakeFfmpeg, 0o755);

			const fakeDevice = join(root, 'renderD128');
			writeFileSync(fakeDevice, '');
			chmodSync(fakeDevice, 0o000);

			const envFile = join(configHome, 'showrunner-media-studio', 'env');
			writeFileSync(
				envFile,
				[
					'NODE_COMPILE_CACHE=/tmp/bad-cache',
					'MEDIA_STUDIO_ONNX_THREADS=3',
					'MEDIA_STUDIO_SHARP_CONCURRENCY=2',
					'WEBKIT_DMABUF_RENDERER_FORCE_SHM=1',
					'GDK_BACKEND=wayland'
				].join('\n') + '\n',
				'utf8'
			);

			const cleanEnv = { ...process.env };
			delete cleanEnv.NODE_COMPILE_CACHE;
			delete cleanEnv.MEDIA_STUDIO_ONNX_THREADS;
			delete cleanEnv.MEDIA_STUDIO_SHARP_CONCURRENCY;
			delete cleanEnv.WEBKIT_DMABUF_RENDERER_FORCE_SHM;
			delete cleanEnv.GDK_BACKEND;

			const runEnv = {
				...cleanEnv,
				PATH: `${fakeBin}:${cleanEnv.PATH ?? '/usr/bin:/bin'}`,
				XDG_CONFIG_HOME: configHome,
				XDG_DATA_HOME: dataHome,
				MEDIA_STUDIO_VAAPI_DEVICE: fakeDevice
			};

			const launchRes = spawnSync('bash', [launcherPath], { env: runEnv, encoding: 'utf8' });
			expect(launchRes.status, launchRes.stderr).toBe(0);
			expect(launchRes.stdout).toContain('CACHE=\n');
			expect(launchRes.stdout).toContain('ONNX=3\n');
			expect(launchRes.stdout).toContain('SHARP=2\n');
			expect(launchRes.stdout).toContain('SHM=1\n');
			expect(launchRes.stdout).toContain('GDK=wayland\n');

			const statusNoPerm = spawnSync('bash', [launcherPath, '--status'], {
				env: runEnv,
				encoding: 'utf8'
			});
			expect(statusNoPerm.status, statusNoPerm.stderr).toBe(0);
			expect(statusNoPerm.stdout).toContain(`lacks R/W permission`);

			chmodSync(fakeDevice, 0o600);
			const statusOk = spawnSync('bash', [launcherPath, '--status'], {
				env: runEnv,
				encoding: 'utf8'
			});
			expect(statusOk.status, statusOk.stderr).toBe(0);
			expect(statusOk.stdout).toContain(`vaapi OK (${fakeDevice})`);
			expect(statusOk.stdout).toContain('autoaudiosink and scaletempo OK');

			writeFileSync(inspector, '#!/bin/bash\n[[ "$1" != autoaudiosink ]]\n');
			const missing = spawnSync('bash', [launcherPath], { env: runEnv, encoding: 'utf8' });
			expect(missing.status).toBe(1);
			expect(missing.stderr).toContain('autoaudiosink unavailable');
			expect(missing.stdout).not.toContain('CACHE=');
			const diagnostic = spawnSync('bash', [launcherPath, '--status'], {
				env: runEnv,
				encoding: 'utf8'
			});
			expect(diagnostic.status).toBe(0);
			expect(diagnostic.stderr).toContain('gst-plugins-good');
		} finally {
			try {
				chmodSync(join(root, 'renderD128'), 0o600);
			} catch {
				// Already removed or absent.
			}
			rmSync(root, { recursive: true, force: true });
		}
	});

	it('keeps build-linux.sh PKGBUILD, desktop entry, and --site-url regex aligned', () => {
		const buildLinux = readFileSync(resolve('desktop/package/build-linux.sh'), 'utf8');
		expect(buildLinux).toContain(
			"grep -vE '^[[:space:]]*(export[[:space:]]+)?SHOWRUNNER_BASE_URL[[:space:]]*='"
		);
		expect(buildLinux).toContain('SingleMainWindow=true');
		expect(buildLinux).toContain('StartupNotify=true');
		const dependencies =
			"depends=('bash' 'ffmpeg' 'webkit2gtk-4.1' 'gtk3' 'gst-plugins-good' 'hicolor-icon-theme')";
		expect(buildLinux).toContain(dependencies);
		expect(readFileSync('.github/workflows/release.yml', 'utf8')).toContain(dependencies);
		expect(buildLinux).toContain('/usr/share/doc/\\${pkgname}/README.md');
		expect(buildLinux).toContain('lacks R/W permission');
	});
});
