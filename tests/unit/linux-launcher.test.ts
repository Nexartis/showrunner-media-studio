// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	renameSync,
	rmSync,
	symlinkSync,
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

	it('forwards the site once and leaves Linux settings to the desktop installer', () => {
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
			`#!/bin/bash
if [[ "$1 $2" == "run desktop:install" ]]; then
	printf '%s\n' "$@" >> "$HOME/forwarded"
	exit "$INSTALL_STATUS"
fi
`,
			{ mode: 0o755 }
		);
		const install = (status: number, ...args: string[]) =>
			spawnSync('bash', ['install-studio.sh', ...args], {
				env: { ...env, INSTALL_STATUS: String(status) },
				timeout: 5000
			});
		expect(install(3, '--site', 'https://fresh.example/').status).toBe(3);
		expect(readFileSync(path, 'utf8')).toBe(original);
		expect(install(0, '--site-url=https://fresh.example/').status).toBe(0);
		expect(readFileSync(path, 'utf8')).toBe(original);
		expect(install(0).status).toBe(0);
		const call = 'run\ndesktop:install\n';
		const withSite = call + '--site-url\nhttps://fresh.example\n';
		expect(readFileSync(join(home, 'forwarded'), 'utf8')).toBe(withSite + withSite + call);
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
			const iconPath = 'icons/hicolor/48x48/apps/showrunner-mediastudio.png';
			put(
				join(bin, 'node'),
				`#!/bin/bash
if [[ "$2" == --linux-hicolor ]]; then
	mkdir -p "$3/48x48/apps"
	printf new > "$3/48x48/apps/showrunner-mediastudio.png"
fi
`
			);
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
				put(join(home, 'share', iconPath), 'new');
				put(join(home, 'NOTICE'), 'new');
				put(join(home, 'share/applications/showrunner-mediastudio.desktop'), 'Exec=studio\n');
				put(
					join(bin, 'mv'),
					`#!/bin/bash
from="\${@: -2:1}"
to="\${@: -1}"
if [[ $FAIL == backup && "$from" == "$LIVE/StudioRuntime" ]] ||
	[[ -n $FAIL_AT && "$to" == "$FAIL_AT" ]] ||
	[[ ( $FAIL == publish || $FAIL == restore ) && "$to" == "$LIVE/StudioRuntime" && "$from" != */previous/* ]] ||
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
		(process.env.FAIL_AT && to === process.env.FAIL_AT) ||
		((FAIL === 'publish' || FAIL === 'restore') && to === LIVE + '/StudioRuntime' && !from.includes('/previous/')) ||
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
			function run(fail: string, failAt = '', withSite = true) {
				return spawnSync(command, withSite ? args : args.slice(0, -2), {
					env: {
						...env,
						// Emulate inherited options on both clean and interrupted archive installs.
						...(kind === 'archive' && { BASHOPTS: 'failglob' }),
						...(kind === 'archive' && fail === 'late' && { SHELLOPTS: 'noglob' }),
						FAIL: fail,
						FAIL_AT: failAt,
						LIVE: root
					},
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
					const [stage] = stages();
					const saved = join(root, stage, 'previous');
					if (process.getuid?.() !== 0) {
						chmodSync(saved, 0o600);
						const denied = run('', '', false);
						chmodSync(saved, 0o700);
						expect(denied.status).toBe(1);
						expect(denied.stderr).toContain('Cannot inspect Studio upgrade backups');
						expect(denied.stderr).not.toContain(home);
					}
					for (const name of ['bin', 'StudioRuntime']) {
						// Stop even with only one component still awaiting manual recovery.
						const retry = run('late', config);
						expect(retry.status).toBe(1);
						expect(retry.stderr).toContain('interrupted Studio upgrade');
						expect(retry.stderr).toContain('.stage.*/previous');
						expect(retry.stderr).not.toContain('fresh.example');
						expect(stages()).toEqual([stage]);
						expect(existsSync(join(root, name))).toBe(false);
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
			const icon = join(home, '.local/share', iconPath);
			const notice = join(root, 'NOTICE');
			put(icon, 'old');
			put(notice, 'old');
			const unrelated = launcher + '.123.tmp';
			put(unrelated, 'unrelated');
			// Neither unrelated directories nor links to apparent backups are recovery stages.
			put(join(root, '.stage.unrelated/previous/bin/keep'), 'untouched');
			symlinkSync('.stage.unrelated', join(root, '.stage.abc123'));
			mkdirSync(join(root, '.stage.abc12345'));
			symlinkSync('../.stage.unrelated/previous', join(root, '.stage.abc12345/previous'));
			const temporaries = () =>
				readdirSync(home, { recursive: true, encoding: 'utf8' })
					.filter((path) => path.includes('.stage.') || path.endsWith('.tmp'))
					.sort();
			// Preserve the earlier failed restore's stage and any unrelated temporary file.
			const retained = temporaries();
			const original = () => {
				expect(readFileSync(join(root, 'bin/old'), 'utf8')).toBe('launcher');
				expect(readFileSync(join(root, 'StudioRuntime/old'), 'utf8')).toBe('runtime');
				expect(readFileSync(config, 'utf8')).toBe(previous);
				expect(readFileSync(join(root, 'data/keep'), 'utf8')).toBe('user data');
				expect(readFileSync(icon, 'utf8')).toBe('old');
				expect(readFileSync(notice, 'utf8')).toBe('old');
				expect(readFileSync(unrelated, 'utf8')).toBe('unrelated');
				expect(readdirSync(dirname(config))).toEqual(['env']);
				expect(temporaries()).toEqual(retained);
			};
			for (const destination of [launcher, desktop]) {
				put(join(destination, 'sentinel'), 'user obstruction');
				const blocked = run('');
				expect(blocked.status, blocked.stderr).toBeGreaterThan(0);
				expect(blocked.stderr).toContain(destination);
				original();
				expect(readdirSync(destination)).toEqual(['sentinel']);
				expect(readFileSync(join(destination, 'sentinel'), 'utf8')).toBe('user obstruction');
				rmSync(destination, { recursive: true });
			}
			// Fail the final settings rename after publishing previously absent entries.
			const absent = run('late', config);
			expect(absent.status, absent.stderr).toBeGreaterThan(0);
			expect(absent.stderr).toContain('fixture: late');
			original();
			expect(readdirSync(dirname(launcher))).toEqual(['showrunner-studio.123.tmp']);
			expect(readdirSync(dirname(desktop))).toEqual([]);

			// Existing dangling links and desktop metadata must survive partial publication.
			symlinkSync('prior-link', launcher);
			put(desktop, 'prior entry');
			for (const destination of [launcher, icon, desktop, config]) {
				const late = run('late', destination);
				expect(late.status, late.stderr).toBeGreaterThan(0);
				expect(late.stderr).toContain('fixture: late');
				original();
				expect(readlinkSync(launcher)).toBe('prior-link');
				expect(readFileSync(desktop, 'utf8')).toBe('prior entry');
			}
			const savedConfig = join(home, 'prior-env');
			for (const kind of ['link', 'dangling', 'fifo']) {
				renameSync(config, savedConfig);
				if (kind === 'fifo') {
					expect(spawnSync('mkfifo', [config]).status).toBe(0);
				} else {
					symlinkSync(kind === 'link' ? savedConfig : 'missing', config);
				}
				const inode = lstatSync(config).ino;
				const refused = run('');
				expect(refused.status, refused.stderr).toBe(1);
				expect(refused.stderr).toContain('owned regular file');
				expect(lstatSync(config).ino).toBe(inode);
				rmSync(config);
				renameSync(savedConfig, config);
				original();
			}
			const installed = run('');
			expect(installed.status, installed.stderr).toBe(0);
			expect(existsSync(launcher)).toBe(true);
			expect(temporaries()).toEqual(retained);
			expect(readFileSync(icon, 'utf8')).toBe('new');
			expect(readFileSync(notice, 'utf8')).toBe(kind === 'archive' ? 'new' : 'old');
			expect(readFileSync(unrelated, 'utf8')).toBe('unrelated');
			expect(readFileSync(config, 'utf8')).toBe(
				"OTHER=keep\nSHOWRUNNER_BASE_URL='https://fresh.example'\n"
			);
			expect(readFileSync(join(root, 'data/keep'), 'utf8')).toBe('user data');
			renameSync(config, savedConfig);
			symlinkSync(savedConfig, config);
			const noSite = run('', '', false);
			expect(noSite.status, noSite.stderr).toBe(0);
			expect(readlinkSync(config)).toBe(savedConfig);
			expect(temporaries()).toEqual(retained);
		}
	);
});
