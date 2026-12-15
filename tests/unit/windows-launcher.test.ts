// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'win32')(
	'launches from outside the Windows bundle with packaged fonts and per-user state',
	() => {
		const root = mkdtempSync(join(tmpdir(), 'studio launcher '));
		try {
			const app = join(root, 'Studio App');
			const entry = join(app, 'runtime', 'build');
			const launcher = join(app, 'showrunner-media-studio.ps1');
			const profile = join(root, 'Local Data');
			const data = join(profile, 'Showrunner Media Studio', 'data');
			const output = join(root, 'probe.json');
			mkdirSync(entry, { recursive: true });
			copyFileSync(resolve('packaging/windows/showrunner-media-studio.ps1'), launcher);
			// Stand in for the server without opening a port or using an operator profile.
			writeFileSync(
				join(entry, 'index.js'),
				`const e = process.env;
require('node:fs').writeFileSync(e.PROBE_FILE, JSON.stringify({
  cwd: process.cwd(), fonts: e.MEDIA_STUDIO_FONT_DIR, db: e.MEDIA_STUDIO_DB_PATH,
  artifacts: e.MEDIA_STUDIO_ARTIFACT_ROOT, host: e.HOST,
  runtime: e.MEDIA_STUDIO_RUNTIME, environment: e.ENVIRONMENT
}));
process.exitCode = 7;`
			);
			const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: profile, PROBE_FILE: output };
			for (const key of Object.keys(env)) {
				if (key.startsWith('MEDIA_STUDIO_')) delete env[key];
			}
			const result = spawnSync(
				'powershell.exe',
				[
					'-NoProfile',
					'-NonInteractive',
					'-ExecutionPolicy',
					'Bypass',
					'-File',
					launcher,
					'-NoBrowser'
				],
				{ cwd: root, env, timeout: 10000, encoding: 'utf8' }
			);
			expect(result.status, result.stderr).toBe(7);
			expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({
				cwd: data,
				fonts: join(app, 'runtime', 'static', 'fonts'),
				db: join(data, 'control-plane.db'),
				artifacts: join(data, 'artifacts'),
				host: '127.0.0.1',
				runtime: 'local',
				environment: 'local'
			});
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	},
	15000
);
