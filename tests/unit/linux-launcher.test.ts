// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const helper = 'desktop/package/check-gstreamer.sh';
const build = readFileSync('desktop/package/build-linux.sh', 'utf8');
const roots: string[] = [];

function fixture() {
	const home = mkdtempSync(join(tmpdir(), 'studio linux '));
	roots.push(home);
	const bin = join(home, 'bin');
	mkdirSync(bin);
	copyFileSync(helper, join(bin, 'check-gstreamer.sh'));
	const inspect = join(bin, 'gst-inspect-1.0');
	const env = { HOME: home, PATH: `${bin}:/usr/bin:/bin` };
	return { home, bin, inspect, env };
}

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it('provisions GStreamer in both desktop source kit package lists', () => {
	const kit = readFileSync('scripts/build-source-kit.mjs', 'utf8');
	expect(kit).toContain('has_gstreamer_elements || MISSING_PACMAN+=(gst-plugins-good)');
	expect(kit).toContain('has_gstreamer_elements || MISSING_APT+=(gstreamer1.0-plugins-good)');
	expect(kit).toContain('MISSING_APT+=(gstreamer1.0-tools)');
	// Standalone commands make a failed index update fatal under set -e.
	expect(kit).toMatch(/sudo apt-get update\n\s+sudo apt-get install/);
});

describe.skipIf(process.platform !== 'linux')('WebKitGTK prerequisites', () => {
	it('distinguishes missing diagnostics from unavailable elements', () => {
		const { bin, inspect } = fixture();
		const check = () =>
			spawnSync('/bin/bash', [helper, '--status'], { env: { PATH: bin }, encoding: 'utf8' });
		const unknown = check();
		expect(unknown.status).toBe(0);
		expect(unknown.stderr).toContain('unverified');
		expect(unknown.stdout).toBe('');
		writeFileSync(inspect, '#!/bin/bash\n[[ "$1" != scaletempo ]]\n', { mode: 0o755 });
		const optional = check();
		expect(optional.status).toBe(0);
		expect(optional.stderr).toContain('scaletempo unavailable');
		expect(optional.stdout).toBe('');
	});

	it('saves a new site only after Linux installation succeeds', () => {
		const { home, bin, inspect, env } = fixture();
		const config = join(home, '.config', 'showrunner-media-studio');
		const path = join(config, 'env');
		mkdirSync(config, { recursive: true });
		const original = [
			'EXTRA=kept',
			"SHOWRUNNER_BASE_URL='https://prior.example'",
			" export SHOWRUNNER_BASE_URL='https://exported.example'",
			"   SHOWRUNNER_BASE_URL = 'https://indented.example'",
			''
		].join('\n');
		writeFileSync(path, original);
		for (const tool of [inspect, join(bin, 'node'), join(bin, 'deno'), join(bin, 'ffmpeg')]) {
			writeFileSync(tool, '#!/bin/bash\nexit 0\n', { mode: 0o755 });
		}
		writeFileSync(
			join(bin, 'pnpm'),
			'#!/bin/bash\nif [[ "$1 $2" == "run desktop:install" ]]; then exit "$INSTALL_STATUS"; fi\n',
			{ mode: 0o755 }
		);
		const install = (status: number) =>
			spawnSync('bash', ['install-studio.sh', '--site', 'https://fresh.example/'], {
				env: { ...env, INSTALL_STATUS: String(status) },
				timeout: 5000
			});
		expect(install(3).status).toBe(3);
		expect(readFileSync(path, 'utf8')).toBe(original);
		expect(install(0).status).toBe(0);
		expect(readFileSync(path, 'utf8')).toBe(
			"EXTRA=kept\nSHOWRUNNER_BASE_URL='https://fresh.example'\n"
		);
	});

	it('refuses the actual standalone installer and launcher before writes or execution', () => {
		const { home, bin, inspect, env } = fixture();
		writeFileSync(inspect, '#!/bin/bash\nexit 1\n', { mode: 0o755 });
		const install = join(home, 'install.sh');
		const launch = join(bin, 'showrunner-studio');
		for (const [name, path] of [
			['INSTALLER', install],
			['LAUNCHER', launch]
		]) {
			const script = build
				.split(`<<'${name}'`)[1]
				.split('\n')
				.slice(1)
				.join('\n')
				.split(`\n${name}\n`)[0];
			writeFileSync(path, script);
		}
		const commands = [
			['bash', install],
			['bash', launch],
			['bash', 'install-studio.sh'],
			[process.execPath, 'scripts/desktop-installer.mjs', 'install']
		];
		for (const [cmd, script, ...args] of commands) {
			const result = spawnSync(cmd, [script, ...args, '--site-url', 'https://studio.example'], {
				env,
				encoding: 'utf8',
				timeout: 5000
			});
			expect(result.status, script).toBe(1);
			expect(result.stderr, script).toContain('autoaudiosink unavailable');
			expect(existsSync(join(home, '.config')), script).toBe(false);
			expect(existsSync(join(home, '.local')), script).toBe(false);
		}
	});
});
