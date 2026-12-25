// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';

it('boots the Windows adapter from a foreign directory with bundled fonts and per-user state', () => {
	const root = mkdtempSync(join(tmpdir(), 'studio boot '));
	try {
		const runtime = join(root, 'Studio App', 'runtime');
		const data = join(root, 'Local Data', 'Showrunner Media Studio', 'data');
		const build = join(runtime, 'build');
		mkdirSync(build, { recursive: true });
		writeFileSync(join(build, 'index.js'), `
			const env = process.env;
			console.log(JSON.stringify([
				process.cwd(), env.MEDIA_STUDIO_FONT_DIR, env.MEDIA_STUDIO_DB_PATH,
				env.MEDIA_STUDIO_ARTIFACT_ROOT, env.MEDIA_STUDIO_DESKTOP_RUNTIME, env.MEDIA_STUDIO_RUNTIME
			]));
		`);
		const probe = spawnSync(process.execPath, [resolve('packaging/windows/start-studio.mts')], {
			cwd: root,
			env: { ...process.env, MEDIA_STUDIO_RUNTIME_ROOT: runtime, MEDIA_STUDIO_DATA_DIR: data },
			encoding: 'utf8'
		});
		expect(probe.status, probe.stderr).toBe(0);
		expect(JSON.parse(probe.stdout)).toEqual([
			realpathSync(data), join(runtime, 'static', 'fonts'), join(data, 'control-plane.db'),
			join(data, 'artifacts'), '1', 'local'
		]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('prefers runtime build/client/fonts when present in the bundled Windows runtime', () => {
	const root = mkdtempSync(join(tmpdir(), 'studio boot fonts '));
	try {
		const runtime = join(root, 'Studio App', 'runtime');
		const data = join(root, 'Local Data', 'Showrunner Media Studio', 'data');
		const build = join(runtime, 'build');
		const clientFonts = join(build, 'client', 'fonts');
		mkdirSync(clientFonts, { recursive: true });
		writeFileSync(join(build, 'index.js'), `
			console.log(JSON.stringify({ fontDir: process.env.MEDIA_STUDIO_FONT_DIR }));
		`);
		const probe = spawnSync(process.execPath, [resolve('packaging/windows/start-studio.mts')], {
			cwd: root,
			env: { ...process.env, MEDIA_STUDIO_RUNTIME_ROOT: runtime, MEDIA_STUDIO_DATA_DIR: data },
			encoding: 'utf8'
		});
		expect(probe.status, probe.stderr).toBe(0);
		expect(JSON.parse(probe.stdout)).toEqual({
			fontDir: join(runtime, 'build', 'client', 'fonts')
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
