import {
	mkdtempSync,
	mkdirSync,
	chmodSync,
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
