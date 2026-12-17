// SPDX-License-Identifier: MIT
import {
	mkdtempSync,
	mkdirSync,
	chmodSync,
	copyFileSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	symlinkSync,
	writeFileSync,
	existsSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	assertAppStopped,
	bundleProcesses,
	parseProcessList,
	replaceAppBundle,
	stopAppBundle
} from '../../scripts/desktop-app-lifecycle.mjs';

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((p) => rmSync(p, { recursive: true, force: true })));
function fixture() {
	const root = mkdtempSync(join(tmpdir(), 'aimvs-install-'));
	roots.push(root);
	function bundle(name: string, contents: string) {
		const path = join(root, name);
		mkdirSync(join(path, 'Contents/MacOS'), { recursive: true });
		writeFileSync(join(path, 'Contents/Info.plist'), '<plist/>');
		writeFileSync(join(path, 'Contents/MacOS/Studio'), contents);
		return path;
	}
	return { root, bundle, old: bundle('Installed.app', 'old'), staged: bundle('Staged.app', 'new') };
}

describe('macOS bundle ownership and reversible replacement', () => {
	it('uses complete executable paths and never a matching basename or argument substring', () => {
		const app = '/Applications/Showrunner-MediaStudio.app';
		const rows = parseProcessList(
			`1 0 /sbin/launchd\n42 1 ${app}/Contents/MacOS/Showrunner-MediaStudio\n43 42 ${app}/Contents/Resources/laufey_webview\n44 1 /Applications/Other.app/Contents/MacOS/laufey_webview\n45 1 Showrunner-MediaStudio\n46 1 ${app}.backup/Contents/MacOS/Showrunner-MediaStudio`
		);
		expect(bundleProcesses(app, rows).map((p) => p.pid)).toEqual([42, 43]);
		expect(() => assertAppStopped(app, () => rows)).toThrow('desktop_app_running');
	});
	it('signals only a verified bundle PID and rechecks identity before each signal', async () => {
		const app = '/Applications/Showrunner-MediaStudio.app';
		let rows = [
			{ pid: 42, ppid: 1, executable: `${app}/Contents/MacOS/Studio` },
			{ pid: 99, ppid: 1, executable: '/Other/laufey_webview' }
		];
		const signalled: number[] = [];
		await stopAppBundle(app, {
			inventory: () => rows,
			signal: (pid) => {
				signalled.push(pid);
				rows = rows.filter((r) => r.pid !== pid);
			}
		});
		expect(signalled).toEqual([42]);
		expect(rows.map((r) => r.pid)).toEqual([99]);
		let reads = 0;
		await stopAppBundle(app, {
			inventory: () =>
				++reads === 1
					? [{ pid: 42, ppid: 1, executable: `${app}/Contents/MacOS/Studio` }]
					: [{ pid: 42, ppid: 1, executable: '/Other/laufey_webview' }],
			signal: (pid) => {
				signalled.push(pid);
			}
		});
		expect(signalled).toEqual([42]);
	});
	it('refuses replacement while its exact target is running and preserves both bundles', () => {
		const { old, staged } = fixture();
		expect(() =>
			replaceAppBundle(staged, old, {
				inventory: () => [{ pid: 42, ppid: 1, executable: join(old, 'Contents/MacOS/Studio') }]
			})
		).toThrow('desktop_app_running');
		expect(readFileSync(join(old, 'Contents/MacOS/Studio'), 'utf8')).toBe('old');
		expect(existsSync(staged)).toBe(true);
	});
	it('retains the prior bundle as a recoverable backup after replacement', () => {
		const { old, staged } = fixture();
		const result = replaceAppBundle(staged, old, { inventory: () => [] });
		expect(readFileSync(join(old, 'Contents/MacOS/Studio'), 'utf8')).toBe('new');
		expect(result.backup).toBeTruthy();
		expect(readFileSync(join(result.backup!, 'Contents/MacOS/Studio'), 'utf8')).toBe('old');
	});
	it('rotates older .backup-* bundles on replacement while keeping the newest backup intact', () => {
		const { root, bundle, old, staged } = fixture();
		const older1 = bundle('Installed.app.backup-1700000001000-aaaa', 'older1');
		const older2 = bundle('Installed.app.backup-1700000002000-bbbb', 'older2');
		const unrelated = bundle('OtherApp.app.backup-1700000000000-cccc', 'other');
		const result = replaceAppBundle(staged, old, { inventory: () => [] });
		expect(result.backup).toBeTruthy();
		expect(existsSync(result.backup!)).toBe(true);
		expect(existsSync(older1)).toBe(false);
		expect(existsSync(older2)).toBe(false);
		expect(existsSync(unrelated)).toBe(true);
		expect(result.prunedBackups.sort()).toEqual([older1, older2].sort());
		const remaining = readdirSync(root).filter((n) => n.startsWith('Installed.app.backup-'));
		expect(remaining.length).toBe(1);
	});
	it('restores the old bundle when the final rename fails', () => {
		const { old, staged } = fixture();
		expect(() =>
			replaceAppBundle(staged, old, {
				inventory: () => [],
				rename: (source, destination) => {
					if (source === staged) throw new Error('injected_move_failure');
					renameSync(source, destination);
				}
			})
		).toThrow('injected_move_failure');
		expect(readFileSync(join(old, 'Contents/MacOS/Studio'), 'utf8')).toBe('old');
		expect(existsSync(staged)).toBe(true);
	});
	it('refuses symlinked source bundles instead of following them', () => {
		const { root, old, staged } = fixture();
		const alias = join(root, 'Alias.app');
		symlinkSync(staged, alias);
		expect(() => replaceAppBundle(alias, old, { inventory: () => [] })).toThrow(
			'desktop_bundle_invalid'
		);
		expect(readFileSync(join(old, 'Contents/MacOS/Studio'), 'utf8')).toBe('old');
	});
});

describe('generated native CLI launch', () => {
	it('forwards the exact workspace and explicit origin through LaunchServices without changing arguments', () => {
		const { root, old } = fixture();
		const repo = join(root, "workspace with spaces ' and $dollar");
		mkdirSync(repo);
		const bin = join(root, 'bin');
		mkdirSync(bin);
		const log = join(root, 'open-args.json');
		const fakeOpen = join(bin, 'open');
		writeFileSync(
			fakeOpen,
			`#!${process.execPath}\nrequire('node:fs').writeFileSync(process.env.CAPTURE_OPEN_ARGS,JSON.stringify(process.argv.slice(2)));\n`
		);
		chmodSync(fakeOpen, 0o755);
		const installer = readFileSync(join(process.cwd(), 'scripts/install-desktop.sh'), 'utf8');
		const template = installer.match(/cat << EOF > "\$CLI_LAUNCHER"\n[\s\S]*?\nEOF/);
		expect(template).not.toBeNull();
		const launcher = join(root, 'launcher');
		const env = {
			...process.env,
			REPO_ROOT: repo,
			DEST_APP: old,
			CLI_LAUNCHER: launcher,
			CAPTURE_OPEN_ARGS: log,
			PATH: bin + ':' + process.env.PATH
		};
		const generated = spawnSync(
			'bash',
			[
				'-c',
				`REPO_ROOT_QUOTED=$(printf '%q' "$REPO_ROOT")\nDEST_APP_QUOTED=$(printf '%q' "$DEST_APP")\n${template![0]}`
			],
			{ env, encoding: 'utf8' }
		);
		expect(generated.status, generated.stderr).toBe(0);
		const args = ['scene=one two', 'quote"literal', '--flag=$HOME'];
		for (const origin of ['', 'http://127.0.0.1:5276']) {
			const launched = spawnSync('bash', [launcher, ...args], {
				env: { ...env, MEDIA_STUDIO_ORIGIN: origin },
				encoding: 'utf8'
			});
			expect(launched.status, launched.stderr).toBe(0);
			expect(JSON.parse(readFileSync(log, 'utf8'))).toEqual([
				'-a',
				old,
				'--env',
				'CUBICLE_WORKSPACE=' + repo,
				...(origin ? ['--env', 'MEDIA_STUDIO_ORIGIN=' + origin] : []),
				'--args',
				...args
			]);
		}
	});
});

const signingWorkspace = process.env.OZZYDEV_WORKSPACE_ROOT ?? process.env.CUBICLE_WORKSPACE;
const houseSigner = signingWorkspace
	? join(signingWorkspace, 'nexartis-ozzydev/bin/ozzydev-artifact-sign.mjs')
	: '';
describe.skipIf(process.platform !== 'darwin' || !existsSync(houseSigner))(
	'local installer signature promotion',
	() => {
		function finalization() {
			const installer = readFileSync(join(process.cwd(), 'scripts/install-desktop.sh'), 'utf8');
			const begin = installer.indexOf('# Seal the final local bundle');
			const end = installer.indexOf('# 6. Refresh macOS Launch Services', begin);
			expect(begin).toBeGreaterThan(0);
			expect(end).toBeGreaterThan(begin);
			return installer.slice(begin, end);
		}
		it('reseals final metadata through the house signer before replacing the installed bundle', () => {
			const { root, old, staged } = fixture();
			const plist = join(staged, 'Contents/Info.plist');
			const info =
				'<plist version="1.0"><dict><key>CFBundleExecutable</key><string>Studio</string><key>CFBundleIdentifier</key><string>com.nexartis.fixture</string><key>CFBundleDisplayName</key><string>Before</string><key>CFBundlePackageType</key><string>APPL</string></dict></plist>';
			writeFileSync(plist, info);
			copyFileSync('/usr/bin/true', join(staged, 'Contents/MacOS/Studio'));
			const signed = spawnSync(
				process.execPath,
				[houseSigner, '--artifact', staged, '--ad-hoc', '--json'],
				{ encoding: 'utf8' }
			);
			expect(signed.status, signed.stderr + signed.stdout).toBe(0);
			writeFileSync(plist, info.replace('Before', 'After'));
			expect(
				spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', staged]).status
			).not.toBe(0);
			const result = spawnSync('bash', ['-ec', finalization()], {
				env: {
					...process.env,
					REPO_ROOT: root,
					SCRIPT_DIR: join(process.cwd(), 'scripts'),
					SIGN_TOOL: houseSigner,
					STAGED_APP: staged,
					DEST_APP: old
				},
				encoding: 'utf8'
			});
			expect(result.status, result.stderr + result.stdout).toBe(0);
			expect(spawnSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', old]).status).toBe(
				0
			);
			expect(readFileSync(join(old, 'Contents/Info.plist'), 'utf8')).toContain('After');
			const receipts = readdirSync(join(root, '.media-studio/install-receipts'));
			expect(receipts).toHaveLength(1);
			expect(
				JSON.parse(readFileSync(join(root, '.media-studio/install-receipts', receipts[0]), 'utf8'))
					.ok
			).toBe(true);
			expect(readdirSync(root).some((name) => name.startsWith('Installed.app.backup-'))).toBe(true);
		}, 30000);
		it('keeps the installed bundle intact when the canonical signer refuses staged code', () => {
			const { root, old, staged } = fixture();
			const result = spawnSync('bash', ['-ec', finalization()], {
				env: {
					...process.env,
					REPO_ROOT: root,
					SCRIPT_DIR: join(process.cwd(), 'scripts'),
					SIGN_TOOL: houseSigner,
					STAGED_APP: staged,
					DEST_APP: old
				},
				encoding: 'utf8'
			});
			expect(result.status).not.toBe(0);
			expect(readFileSync(join(old, 'Contents/MacOS/Studio'), 'utf8')).toBe('old');
			expect(existsSync(staged)).toBe(true);
			expect(readdirSync(root).some((name) => name.startsWith('Installed.app.backup-'))).toBe(
				false
			);
		}, 30000);
	}
);
