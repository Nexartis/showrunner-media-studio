// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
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

it('sets safety/ONNX model dirs, creates disk-backed NODE_COMPILE_CACHE, and respects user intake/artifact roots', () => {
	const root = mkdtempSync(join(tmpdir(), 'studio boot parity '));
	try {
		const runtime = join(root, 'Studio App', 'runtime');
		const data = join(root, 'Local Data', 'Showrunner Media Studio', 'data');
		const customIntake = join(root, 'Custom Intake');
		const customArtifacts = join(root, 'Custom Artifacts');
		const build = join(runtime, 'build');
		mkdirSync(build, { recursive: true });
		writeFileSync(
			join(build, 'index.js'),
			`
			const env = process.env;
			console.log(JSON.stringify({
				safetyModelDir: env.MEDIA_STUDIO_SAFETY_MODEL_DIR,
				safetyAllowDownload: env.MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD,
				onnxModelDir: env.MEDIA_STUDIO_ONNX_MODEL_DIR,
				nodeCompileCache: env.NODE_COMPILE_CACHE,
				intakeRoot: env.MEDIA_STUDIO_INTAKE_ROOT,
				artifactRoot: env.MEDIA_STUDIO_ARTIFACT_ROOT,
				sourceRoots: env.MEDIA_STUDIO_SOURCE_ROOTS_JSON
			}));
		`
		);

		const env = { ...process.env };
		delete env.MEDIA_STUDIO_SAFETY_MODEL_DIR;
		delete env.MEDIA_STUDIO_SAFETY_ALLOW_DOWNLOAD;
		delete env.MEDIA_STUDIO_ONNX_MODEL_DIR;
		delete env.MEDIA_STUDIO_INCOMING_ROOT;
		delete env.MEDIA_STUDIO_SOURCE_ROOTS_JSON;
		delete env.MEDIA_STUDIO_CURATION_ROOTS_JSON;

		const probe = spawnSync(process.execPath, [resolve('packaging/windows/start-studio.mts')], {
			cwd: root,
			env: {
				...env,
				MEDIA_STUDIO_RUNTIME_ROOT: runtime,
				MEDIA_STUDIO_DATA_DIR: data,
				NODE_COMPILE_CACHE: '//tmp/../tmp/must-be-ignored',
				MEDIA_STUDIO_INTAKE_ROOT: customIntake,
				MEDIA_STUDIO_ARTIFACT_ROOT: customArtifacts
			},
			encoding: 'utf8'
		});
		expect(probe.status, probe.stderr).toBe(0);
		const expectedCache = join(data, 'cache', 'node-compile-cache');
		expect(JSON.parse(probe.stdout)).toEqual({
			safetyModelDir: join(data, 'models'),
			safetyAllowDownload: '1',
			onnxModelDir: join(data, 'models', 'onnx'),
			nodeCompileCache: expectedCache,
			intakeRoot: customIntake,
			artifactRoot: customArtifacts,
			sourceRoots: JSON.stringify([customIntake, customArtifacts])
		});
		expect(existsSync(expectedCache)).toBe(true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

it('keeps Windows launcher and package-windows.mjs installer parity aligned', () => {
	const psLauncher = readFileSync(resolve('packaging/windows/showrunner-media-studio.ps1'), 'utf8');
	for (const key of [
		'MEDIA_STUDIO_DISABLE_AUTOPILOT',
		'MEDIA_STUDIO_DATA_DIR',
		'MEDIA_STUDIO_INTAKE_ROOT',
		'MEDIA_STUDIO_ARTIFACT_ROOT',
		'DJ_SETS_VIDEO_ENCODER',
		'MEDIA_STUDIO_FFMPEG_THREADS',
		'MEDIA_STUDIO_ONNX_THREADS',
		'MEDIA_STUDIO_SHARP_CONCURRENCY',
		'NODE_COMPILE_CACHE'
	]) {
		expect(psLauncher).toContain(`"${key}"`);
	}
	expect(psLauncher).toContain('[CmdletBinding(PositionalBinding=$false)]');
	expect(psLauncher).toContain('[Parameter(ValueFromRemainingArguments=$true)][string[]]$ForwardArgs');
	expect(psLauncher).toContain("'^export\\s+(.+)$'");
	expect(psLauncher).toContain('function Test-IsTmpCompileCachePath');
	expect(psLauncher).toContain("if ($part -eq '..')");
	expect(psLauncher).toContain('Test-IsTmpCompileCachePath $val');
	expect(psLauncher).toContain('Test-IsTmpCompileCachePath $ExistingCompileCache');
	expect(psLauncher).toContain('Join-Path $DataDir "cache\\node-compile-cache"');
	expect(psLauncher.indexOf('$env:NODE_COMPILE_CACHE = Join-Path $DataDir')).toBeLessThan(
		psLauncher.indexOf('& $NodeExe $ServerEntry')
	);

	const startStudioSrc = readFileSync(resolve('packaging/windows/start-studio.mts'), 'utf8');
	expect(startStudioSrc).toContain('enableCompileCache');

	const pkgWin = readFileSync(resolve('scripts/package-windows.mjs'), 'utf8');
	expect(pkgWin).toContain("^\\\\s*(?:export\\\\s+)?SHOWRUNNER_BASE_URL\\\\s*=");
	expect(pkgWin).toContain('showrunner-media-studio.ps1\\`" \\`"%1\\`"');
});
