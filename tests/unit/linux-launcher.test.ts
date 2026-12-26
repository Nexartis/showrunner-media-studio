// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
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

describe.skipIf(process.platform !== 'linux')('Linux installer recovery', () => {
	it.each(['archive', 'source'])(
		'restores the pair on failed swaps and preserves the site on failed %s upgrades',
		(kind) => {
			const { home, bin, inspect, env } = fixture();
			const root = join(home, '.local/share/showrunner-mediastudio');
			const config = join(home, '.config/showrunner-media-studio/env');
			const previous = "OTHER=keep\n export SHOWRUNNER_BASE_URL='https://old.example'\n";
			function put(path: string, content: string) {
				mkdirSync(dirname(path), { recursive: true });
				writeFileSync(path, content, { mode: 0o700 });
			}
			put(config, previous);
			put(join(root, 'bin/old'), 'launcher');
			put(join(root, 'StudioRuntime/old'), 'runtime');
			put(join(root, 'data/keep'), 'user data');
			for (const tool of [
				inspect,
				...[
					'node',
					'deno',
					'ffmpeg',
					'xdg-mime',
					'gtk-update-icon-cache',
					'update-desktop-database'
				].map((name) => join(bin, name))
			]) {
				put(tool, '#!/bin/bash\nexit 0\n');
			}
			// Use only disposable build outputs. Never stop processes on the test host.
			const args = ['--site', 'https://fresh.example/'];
			let command: string;
			if (kind === 'archive') {
				command = 'bash';
				const script = build
					.split("<<'INSTALLER'")[1]
					.split('\n')
					.slice(1)
					.join('\n')
					.split('\nINSTALLER\n')[0];
				put(join(home, 'install.sh'), script.replace('\nstop_existing_install\n', '\n:\n'));
				put(join(bin, 'showrunner-studio'), '#!/bin/bash\nexit 0\n');
				put(join(home, 'StudioRuntime/new'), 'runtime');
				put(join(home, 'share/applications/showrunner-mediastudio.desktop'), 'Exec=studio\n');
				put(
					join(bin, 'mv'),
					`#!/bin/bash
from="\${@: -2:1}"
to="\${@: -1}"
if [[ $FAIL == backup && "$from" == "$LIVE/StudioRuntime" ]] ||
	[[ $FAIL != "" && $FAIL != backup && "$to" == "$LIVE/StudioRuntime" && "$from" != */previous/* ]] ||
	[[ $FAIL == restore && "$from" == */previous/bin ]]; then
	echo "fixture: $FAIL" >&2
	exit 71
fi
exec /usr/bin/mv "$@"
`
				);
				args.unshift(join(home, 'install.sh'));
			} else {
				command = process.execPath;
				for (const file of [
					'scripts/desktop-installer.mjs',
					'scripts/linux-process-control.mjs',
					'src/lib/distribution/distribution-claim.mjs',
					helper
				]) {
					put(join(home, file), readFileSync(file, 'utf8'));
				}
				put(join(home, 'desktop/Showrunner-MediaStudio'), 'launcher');
				put(join(home, 'desktop/package/runtime/build/index.js'), 'runtime');
				put(join(home, 'scripts/verify-linux-arm64.mjs'), '// No native binary in this fixture.');
				const preload = join(home, 'fixture.mjs');
				put(
					preload,
					`import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
const rename = fs.renameSync;
fs.renameSync = (from, to) => {
	const { FAIL, LIVE } = process.env;
	if ((FAIL === 'backup' && from === LIVE + '/StudioRuntime') ||
		(FAIL && FAIL !== 'backup' && to === LIVE + '/StudioRuntime' && !from.includes('/previous/')) ||
		(FAIL === 'restore' && from.endsWith('/previous/bin'))) throw new Error('fixture: ' + FAIL);
	rename(from, to);
};
const list = fs.readdirSync;
fs.readdirSync = (dir, ...args) => dir === '/proc' ? [] : list(dir, ...args);
syncBuiltinESMExports();`
				);
				args.unshift(
					'--import',
					pathToFileURL(preload).href,
					join(home, 'scripts/desktop-installer.mjs'),
					'install'
				);
			}
			function run(fail: string) {
				return spawnSync(command, args, {
					env: { ...env, FAIL: fail, LIVE: root },
					encoding: 'utf8',
					timeout: 5000
				});
			}
			const stages = () => readdirSync(root).filter((entry) => entry.startsWith('.stage.'));
			for (const step of ['backup', 'publish', 'restore']) {
				const failed = run(step);
				expect(failed.status, failed.stderr).toBeGreaterThan(0);
				expect(failed.stderr).toContain('fixture: ' + step);
				if (step === 'restore') {
					// Both originals must survive a failed automatic recovery.
					expect(stages()).toHaveLength(1);
					const saved = join(root, stages()[0], 'previous');
					for (const name of ['bin', 'StudioRuntime']) {
						renameSync(join(saved, name), join(root, name));
					}
				} else {
					expect(stages()).toEqual([]);
				}
				expect(readFileSync(join(root, 'bin/old'), 'utf8')).toBe('launcher');
				expect(readFileSync(join(root, 'StudioRuntime/old'), 'utf8')).toBe('runtime');
				expect(readFileSync(config, 'utf8')).toBe(previous);
				expect(readFileSync(join(root, 'data/keep'), 'utf8')).toBe('user data');
			}

			// A directory collision must fail, not silently nest the new entry inside it.
			const launcher = join(home, '.local/bin/showrunner-studio');
			const desktop = join(home, '.local/share/applications/showrunner-mediastudio.desktop');
			for (const destination of [launcher, desktop]) {
				mkdirSync(destination, { recursive: true });
				const late = run('');
				expect(late.status, late.stderr).toBeGreaterThan(0);
				expect(late.stderr).toContain(destination);
				expect(readFileSync(config, 'utf8')).toBe(previous);
				expect(readdirSync(destination)).toEqual([]);
				rmSync(destination, { recursive: true });
			}
			const installed = run('');
			expect(installed.status, installed.stderr).toBe(0);
			expect(existsSync(launcher)).toBe(true);
			expect(readFileSync(config, 'utf8')).toBe(
				"OTHER=keep\nSHOWRUNNER_BASE_URL='https://fresh.example'\n"
			);
			expect(readFileSync(join(root, 'data/keep'), 'utf8')).toBe('user data');
		}
	);
});
