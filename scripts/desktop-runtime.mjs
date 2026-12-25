// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Assemble the SELF-CONTAINED Studio runtime that ships inside
// Showrunner-MediaStudio.app / Linux & Windows bundles: the adapter-node build,
// the packaged fonts, and a flat node_modules holding ONLY the external native
// packages (`better-sqlite3`, `sharp`, `@huggingface/transformers` /
// `onnxruntime-node`) that cannot be bundled. Every other JS dependency is
// bundled into build/ by `ssr.noExternal`.
//
// Usage: node scripts/desktop-runtime.mjs [--verify] [--out <dir>]
//   --verify  boot the assembled runtime on a loopback port and prove /api/health
//             AND a SQLite-backed local route (the control plane really opened)
//
// exit: 0 ok · 2 usage · 3 classified refusal
import { spawn, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmdirSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { createRequire } from 'node:module';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv.includes('--out')
	? resolve(process.argv[process.argv.indexOf('--out') + 1])
	: join(REPO, 'desktop', 'package', 'runtime');
const VERIFY = process.argv.includes('--verify');

// The exact set the built server keeps external. Anything added here must also
// be listed in vite.config.ts `ssr.external` for the node target, or the build
// will bundle it and its native binding will fail to resolve.
const NATIVE_PACKAGES = ['better-sqlite3', 'sharp', '@huggingface/transformers'];

function fail(code, message, remedy) {
	console.error(`desktop-runtime: ${code}: ${message}`);
	if (remedy) console.error(`  remedy: ${remedy}`);
	process.exit(3);
}

function dirSize(path) {
	let total = 0;
	for (const entry of readdirSync(path)) {
		const full = join(path, entry);
		const stat = statSync(full);
		total += stat.isDirectory() ? dirSize(full) : stat.size;
	}
	return total;
}

console.log('== build (adapter-node, bundled deps) ==');
const PNPM_CMD = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const build = spawnSync(PNPM_CMD, ['run', 'build'], {
	cwd: REPO,
	stdio: 'inherit',
	shell: process.platform === 'win32',
	env: { ...process.env, STUDIO_ADAPTER: 'node' }
});
if (build.status !== 0)
	fail('desktop_runtime_build_failed', `pnpm run build exited ${build.status}`);

const BUILD = join(REPO, 'build');
if (!existsSync(join(BUILD, 'index.js'))) {
	fail('desktop_runtime_build_absent', `expected ${BUILD}/index.js`, 'check the adapter selection');
}

console.log(`== stage ${OUT} ==`);
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const rootPkg = JSON.parse(readFileSync(join(REPO, 'package.json'), 'utf8'));
writeFileSync(
	join(OUT, 'package.json'),
	`${JSON.stringify(
		{
			name: rootPkg.name,
			version: rootPkg.version,
			license: rootPkg.license ?? 'MIT',
			type: rootPkg.type ?? 'module'
		},
		null,
		2
	)}\n`,
	'utf8'
);
cpSync(BUILD, join(OUT, 'build'), { recursive: true });
// adapter-node has one limit for all routes. The desktop hook preserves the
// regular request budget while allowing streamed media to pass through.
// Preserve build/index.js as the launch entry for existing desktop installs.
renameSync(join(OUT, 'build', 'index.js'), join(OUT, 'build', 'server.js'));
let sourceSha = null;
const dirtyCheck = spawnSync('git', ['status', '--porcelain'], { cwd: REPO, encoding: 'utf8' });
if (dirtyCheck.status === 0 && (dirtyCheck.stdout ?? '').trim() === '') {
	const headCheck = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO, encoding: 'utf8' });
	const candidate = (headCheck.stdout ?? '').trim().toLowerCase();
	if (/^[a-f0-9]{40}$/u.test(candidate)) sourceSha = candidate;
}
const shaLine = sourceSha
	? `process.env.MEDIA_STUDIO_SOURCE_SHA ??= ${JSON.stringify(sourceSha)};\n`
	: '';
writeFileSync(
	join(OUT, 'build', 'index.js'),
	`// SPDX-License-Identifier: MIT
const localDesktop = process.env.MEDIA_STUDIO_DESKTOP_RUNTIME === '1' &&
	process.env.MEDIA_STUDIO_RUNTIME === 'local' &&
	process.env.ENVIRONMENT === 'local';
process.env.BODY_SIZE_LIMIT ??= localDesktop ? 'Infinity' : '2G';
${shaLine}await import('./server.js');
`
);
// Prune desktop-only icons and marketing assets from StudioRuntime/build/client/assets
// while keeping web-served studio videos and soundroom branding.
const clientAssetsDir = join(OUT, 'build', 'client', 'assets');
if (existsSync(clientAssetsDir)) {
	rmSync(join(clientAssetsDir, 'aimvs-marketing'), { recursive: true, force: true });
	const pruneDesktopClientAssets = (dir) => {
		for (const entry of readdirSync(dir)) {
			const full = join(dir, entry);
			const info = statSync(full);
			if (info.isDirectory()) {
				pruneDesktopClientAssets(full);
				if (readdirSync(full).length === 0) rmdirSync(full);
			} else {
				const lower = entry.toLowerCase();
				if (lower.endsWith('.icns') || lower.endsWith('.ico') || lower === 'app-icon-1024.png') {
					rmSync(full, { force: true });
				}
			}
		}
	};
	pruneDesktopClientAssets(clientAssetsDir);
}
// SvelteKit adapter-node already copies static/ into build/client/. Avoid
// duplicating 37 MiB of fonts, marketing videos, and desktop icons into
// StudioRuntime/static/; keep only tiny server-referenced assets (e.g.
// static/assets/soundroom/wordmark.png) and fall back to static/fonts only if
// build/client/fonts is absent.
const clientFontsDir = join(OUT, 'build', 'client', 'fonts');
if (!existsSync(clientFontsDir) && existsSync(join(REPO, 'static', 'fonts'))) {
	cpSync(join(REPO, 'static', 'fonts'), join(OUT, 'static', 'fonts'), { recursive: true });
}
const excludedAimvsMarketing = join(REPO, 'static', 'assets', 'aimvs-marketing');
const staticAssetsSrc = join(REPO, 'static', 'assets');
if (existsSync(staticAssetsSrc)) {
	cpSync(staticAssetsSrc, join(OUT, 'static', 'assets'), {
		recursive: true,
		filter: (entryPath) => {
			if (
				entryPath === excludedAimvsMarketing ||
				entryPath.startsWith(`${excludedAimvsMarketing}${sep}`)
			) {
				return false;
			}
			const lower = entryPath.toLowerCase();
			if (
				lower.endsWith('.mp4') ||
				lower.endsWith('.icns') ||
				lower.endsWith('.ico') ||
				lower.endsWith(`${sep}app-icon-1024.png`)
			) {
				return false;
			}
			return true;
		}
	});
}

// Bundle self-contained show-compiler render/master workers so the desktop app
// can execute detached FFmpeg renders without `tsx` or a repo checkout.
const WORKERS = join(OUT, 'workers');
mkdirSync(WORKERS, { recursive: true });
const WORKER_ENTRIES = [
	['packaging/windows/start-studio.mts', 'windows-start.mjs'],
	['scripts/dj-sets-render-state.mts', 'show-compiler-render.mjs'],
	['scripts/dj-sets-master.mts', 'show-compiler-master.mjs'],
	['scripts/brand-showrunner-batch.mjs', 'brand-showrunner-batch.mjs']
];
const repoRequire = createRequire(join(REPO, 'package.json'));
let esbuildApi = null;
for (const candidate of [
	'esbuild',
	join(REPO, 'node_modules', '.pnpm', 'node_modules', 'esbuild', 'lib', 'main.js'),
	...(existsSync(join(REPO, 'node_modules', '.pnpm'))
		? readdirSync(join(REPO, 'node_modules', '.pnpm'))
				.filter((entry) => entry.startsWith('esbuild@'))
				.map((entry) =>
					join(REPO, 'node_modules', '.pnpm', entry, 'node_modules', 'esbuild', 'lib', 'main.js')
				)
		: [])
]) {
	try {
		esbuildApi = repoRequire(candidate);
		if (esbuildApi?.buildSync) break;
	} catch {
		// Try next esbuild resolution path.
	}
}
const ESBUILD_CANDIDATES = [
	join(REPO, 'node_modules', '.bin', 'esbuild'),
	join(REPO, 'node_modules', '.pnpm', 'node_modules', '.bin', 'esbuild')
];
const esbuildBin = ESBUILD_CANDIDATES.find((candidate) => existsSync(candidate));
for (const [entryRel, outName] of WORKER_ENTRIES) {
	const outFile = join(WORKERS, outName);
	if (esbuildApi?.buildSync) {
		try {
			esbuildApi.buildSync({
				entryPoints: [join(REPO, entryRel)],
				bundle: true,
				platform: 'node',
				format: 'esm',
				target: 'node22',
				external: ['sharp', 'better-sqlite3'],
				outfile: outFile
			});
		} catch (error) {
			fail(
				'desktop_runtime_worker_bundle_failed',
				`failed to bundle ${entryRel} into ${outFile}: ${error instanceof Error ? error.message : String(error)}`
			);
		}
		if (!existsSync(outFile)) {
			fail(
				'desktop_runtime_worker_bundle_failed',
				`failed to bundle ${entryRel} into ${outFile}`
			);
		}
		continue;
	}
	const esbuildArgs = [
		join(REPO, entryRel),
		'--bundle',
		'--platform=node',
		'--format=esm',
		'--target=node22',
		'--external:sharp',
		'--external:better-sqlite3',
		`--outfile=${outFile}`
	];
	const bundled = esbuildBin
		? spawnSync(esbuildBin, esbuildArgs, {
				cwd: REPO,
				stdio: 'inherit',
				shell: process.platform === 'win32'
			})
		: spawnSync(PNPM_CMD, ['exec', 'esbuild', ...esbuildArgs], {
				cwd: REPO,
				stdio: 'inherit',
				shell: process.platform === 'win32'
			});
	if (bundled.status !== 0 || !existsSync(outFile)) {
		fail(
			'desktop_runtime_worker_bundle_failed',
			`failed to bundle ${entryRel} into ${outFile}`
		);
	}
}

// Flat node_modules for the native addons. pnpm's store is symlinked, so every
// copy dereferences (a symlink inside the bundle would dangle on a target Mac),
// and each package's own resolvable dependencies come with it — a native addon
// resolves its binding through its own dependency graph, not through ours.
const MODULES = join(OUT, 'node_modules');
mkdirSync(MODULES, { recursive: true });
const copied = [];
const seen = new Set();

// Browser-only WASM runtimes and compile-time type packages are never needed in
// the Node.js StudioRuntime server process.
const SKIPPED_PACKAGES = new Set([
	'onnxruntime-web',
	'node-addon-api',
	'undici-types',
	'type-fest'
]);

function shouldSkipPackage(name) {
	return SKIPPED_PACKAGES.has(name) || name.startsWith('@types/');
}

function copyPackage(name, fromDir) {
	if (seen.has(name) || shouldSkipPackage(name)) return;
	seen.add(name);
	cpSync(fromDir, join(MODULES, name), { recursive: true, dereference: true });
	copied.push(name);
	let pkg;
	try {
		pkg = JSON.parse(readFileSync(join(fromDir, 'package.json'), 'utf8'));
	} catch {
		return;
	}
	const deps = [
		...Object.keys(pkg.dependencies ?? {}),
		...Object.keys(pkg.optionalDependencies ?? {})
	];
	for (const dep of deps) {
		if (shouldSkipPackage(dep)) continue;
		const depDir = packageDir(fromDir, dep);
		if (depDir) copyPackage(dep, depDir);
	}
}

/**
 * Resolve a package's directory. `pkg/package.json` is not always exported, so
 * fall back to resolving the entry point and walking up to the owning manifest.
 */
function packageDir(fromDir, name) {
	const require = createRequire(join(fromDir, 'package.json'));
	// Some packages expose `./package` instead of `./package.json`.
	for (const subpath of ['package.json', 'package']) {
		try {
			return dirname(require.resolve(`${name}/${subpath}`));
		} catch {
			/* try the next subpath, then the entry point */
		}
	}
	let entry;
	try {
		entry = require.resolve(name);
	} catch {
		return null;
	}
	let dir = dirname(entry);
	while (dir !== dirname(dir)) {
		const manifest = join(dir, 'package.json');
		if (existsSync(manifest)) {
			try {
				if (JSON.parse(readFileSync(manifest, 'utf8')).name === name) return dir;
			} catch {
				/* keep walking */
			}
		}
		dir = dirname(dir);
	}
	return null;
}

for (const name of NATIVE_PACKAGES) {
	const dir = packageDir(REPO, name);
	if (!dir) fail('desktop_runtime_native_absent', `missing package ${name}`);
	copyPackage(name, dir);
}

// Prune foreign-platform native binaries and CUDA/TensorRT providers from
// onnxruntime-node so macOS/Linux bundles only ship the target CPU runtime
// (unless MEDIA_STUDIO_BUNDLE_CUDA=1 explicitly opts into CUDA libraries).
const bundleCuda = process.env.MEDIA_STUDIO_BUNDLE_CUDA === '1';
const ortRoot = join(MODULES, 'onnxruntime-node');
const ortBinRoot = join(ortRoot, 'bin');
if (existsSync(ortBinRoot)) {
	for (const abi of readdirSync(ortBinRoot)) {
		const abiDir = join(ortBinRoot, abi);
		if (!statSync(abiDir).isDirectory()) continue;
		for (const plat of readdirSync(abiDir)) {
			const platDir = join(abiDir, plat);
			if (plat !== process.platform) {
				rmSync(platDir, { recursive: true, force: true });
				continue;
			}
			if (statSync(platDir).isDirectory()) {
				for (const arch of readdirSync(platDir)) {
					const archDir = join(platDir, arch);
					if (arch !== process.arch) {
						rmSync(archDir, { recursive: true, force: true });
						continue;
					}
					if (!bundleCuda && statSync(archDir).isDirectory()) {
						for (const file of readdirSync(archDir)) {
							if (/^(?:lib)?onnxruntime_providers_(?:cuda|tensorrt|shared)\./iu.test(file)) {
								rmSync(join(archDir, file), { force: true });
							}
						}
					}
				}
			}
		}
	}
}
rmSync(join(ortRoot, 'script'), { recursive: true, force: true });

// Prune browser-only bundles and source/types from @huggingface/transformers
// (keep only the Node.js entrypoints referenced by package.json exports.node).
const hfDistDir = join(MODULES, '@huggingface', 'transformers', 'dist');
if (existsSync(hfDistDir)) {
	for (const entry of readdirSync(hfDistDir)) {
		if (entry !== 'transformers.node.mjs' && entry !== 'transformers.node.cjs') {
			rmSync(join(hfDistDir, entry), { recursive: true, force: true });
		}
	}
}
rmSync(join(MODULES, '@huggingface', 'transformers', 'types'), { recursive: true, force: true });
rmSync(join(MODULES, '@huggingface', 'transformers', 'src'), { recursive: true, force: true });

// Prune foreign better-sqlite3 prebuilds and build sources.
const bs3Root = join(MODULES, 'better-sqlite3');
if (existsSync(bs3Root)) {
	const bs3Prebuilds = join(bs3Root, 'prebuilds');
	const targetPrefix = `${process.platform}-${process.arch}`;
	if (existsSync(bs3Prebuilds) && statSync(bs3Prebuilds).isDirectory()) {
		for (const entry of readdirSync(bs3Prebuilds)) {
			const matchesTarget =
				entry === `${targetPrefix}.node` ||
				entry === targetPrefix ||
				entry.startsWith(`${targetPrefix}-`);
			if (!matchesTarget) {
				rmSync(join(bs3Prebuilds, entry), { recursive: true, force: true });
			}
		}
	}
	for (const unused of ['deps', 'src', 'binding.gyp']) {
		rmSync(join(bs3Root, unused), { recursive: true, force: true });
	}
}

// Strip source maps, TypeScript declaration files, and empty directories from bundled node_modules.
function pruneRuntimeMetadata(dir) {
	for (const entry of readdirSync(dir)) {
		const full = join(dir, entry);
		const info = statSync(full);
		if (info.isDirectory()) {
			pruneRuntimeMetadata(full);
		} else if (
			entry.endsWith('.map') ||
			entry.endsWith('.d.ts') ||
			entry.endsWith('.d.mts') ||
			entry.endsWith('.d.cts') ||
			entry.endsWith('.tsbuildinfo')
		) {
			rmSync(full, { force: true });
		}
	}
	if (dir !== MODULES && readdirSync(dir).length === 0) {
		rmdirSync(dir);
	}
}
pruneRuntimeMetadata(MODULES);

const manager = {
	schema: 'showrunner-media-studio-runtime/v1',
	entry: 'build/index.js',
	node: process.version,
	platform: `${process.platform}-${process.arch}`,
	nativePackages: copied,
	bytes: dirSize(OUT),
	recordedAt: new Date().toISOString()
};
console.log(`assembled ${OUT} (${(manager.bytes / 1024 / 1024).toFixed(1)} MiB)`);
console.log(JSON.stringify(manager, null, 2));

if (!VERIFY) process.exit(0);

// Fail verification if any empty directories survived pruning in StudioRuntime/node_modules.
function findEmptyDirs(dir) {
	const empty = [];
	const entries = readdirSync(dir);
	if (dir !== MODULES && entries.length === 0) {
		empty.push(dir);
		return empty;
	}
	for (const entry of entries) {
		const full = join(dir, entry);
		if (statSync(full).isDirectory()) {
			empty.push(...findEmptyDirs(full));
		}
	}
	return empty;
}
const remainingEmptyDirs = findEmptyDirs(MODULES);
if (remainingEmptyDirs.length > 0) {
	fail(
		'desktop_runtime_verify_failed',
		`empty directories remain in StudioRuntime/node_modules: ${remainingEmptyDirs.slice(0, 5).join(', ')}`
	);
}

// --- self-verification: boot it, prove a SQLite-backed route answers ---------
const host = '127.0.0.1';
const reservation = createServer();
reservation.listen(0, host);
await once(reservation, 'listening');
const { port } = reservation.address();
await new Promise((done, reject) => reservation.close((error) => (error ? reject(error) : done())));
const origin = `http://${host}:${port}`;
const nonce = randomUUID();
const dataDir = mkdtempSync(join(tmpdir(), 'showrunner-verify-'));

// Verify @huggingface/transformers loads cleanly from the pruned StudioRuntime
// without onnxruntime-web or any repo node_modules fallback.
if (existsSync(join(MODULES, 'onnxruntime-web'))) {
	fail('desktop_runtime_verify_failed', 'onnxruntime-web must not be bundled in StudioRuntime');
}
const transformersEntryUrl = pathToFileURL(
	join(MODULES, '@huggingface', 'transformers', 'dist', 'transformers.node.mjs')
).href;
const transformersSmoke = spawnSync(
	process.execPath,
	[
		'--input-type=module',
		'-e',
		`const mod = await import(${JSON.stringify(transformersEntryUrl)}); if (typeof mod?.pipeline !== 'function' || !mod?.env) { process.exit(1); } console.log('transformers-ok:' + mod.env.version);`
	],
	{
		cwd: OUT,
		encoding: 'utf8',
		env: { ...process.env, NODE_PATH: '' },
		timeout: 30_000
	}
);
if (transformersSmoke.status !== 0) {
	fail(
		'desktop_runtime_verify_failed',
		`@huggingface/transformers smoke import failed: ${(transformersSmoke.stderr || transformersSmoke.stdout || '').trim()}`
	);
}
console.log(`verified: ${(transformersSmoke.stdout || '').trim()}`);

const resolvedFontDir = existsSync(join(OUT, 'build', 'client', 'fonts'))
	? join(OUT, 'build', 'client', 'fonts')
	: join(OUT, 'static', 'fonts');

function startVerification(bodySizeLimit) {
	const env = {
		...process.env,
		PORT: String(port),
		HOST: host,
		ORIGIN: origin,
		MEDIA_STUDIO_DESKTOP_RUNTIME: '1',
		MEDIA_STUDIO_RUNTIME: 'local',
		MEDIA_STUDIO_SIDECAR_NONCE: nonce,
		ENVIRONMENT: 'local',
		MEDIA_STUDIO_DB_PATH: join(dataDir, 'control-plane.db'),
		MEDIA_STUDIO_FONT_DIR: resolvedFontDir,
		MEDIA_STUDIO_ARTIFACT_ROOT: join(dataDir, 'artifacts')
	};
	// Exercise the packaged default independently of the invoking shell.
	delete env.BODY_SIZE_LIMIT;
	if (bodySizeLimit) env.BODY_SIZE_LIMIT = bodySizeLimit;
	return spawn(process.execPath, [join(OUT, 'build', 'index.js')], {
		cwd: dataDir,
		env,
		stdio: ['ignore', 'pipe', 'pipe']
	});
}
let child;
let log = '';
const appendLog = (data) => (log = (log + data).slice(-12000));
const probe = (path) =>
	fetch(origin + path, {
		headers: { 'x-sidecar-nonce': nonce },
		redirect: 'error',
		signal: AbortSignal.timeout(1500)
	});

async function verify(bodySizeLimit) {
	for (let i = 0; i < 60 && child.exitCode === null && child.signalCode === null; i += 1) {
		const response = await probe('/api/health').catch(() => null);
		if (response) {
			const { ok, data } = await response.json();
			if (
				!response.ok ||
				!ok ||
				data?.service !== 'musicvideoshow-media-studio' ||
				data?.ownership !== 'confirmed'
			) {
				throw new Error(
					`Loopback health did not confirm the assembled process (HTTP ${response.status})`
				);
			}
			const local = await probe('/api/local/drafts?projectId=runtime-probe');
			const draft = await local.json();
			if (!local.ok || draft.ok !== true || draft.project !== null || draft.spec !== null) {
				throw new Error(`Isolated SQLite read failed (HTTP ${local.status})`);
			}
			for (const bytes of [600 * 1024, 1200 * 1024]) {
				const result = await fetch(origin + '/api/local/dj-mix', {
					method: 'PUT',
					headers: { origin, 'content-type': 'application/json' },
					body: JSON.stringify({ padding: 'x'.repeat(bytes) }),
					signal: AbortSignal.timeout(5000)
				});
				const payload = await result.json();
				const overrideRefuses = bodySizeLimit && bytes > 1024 * 1024;
				if (overrideRefuses) {
					if (
						![400, 413].includes(result.status) ||
						payload.error === 'dj_mix_draft_request_invalid'
					)
						throw new Error('Packaged BODY_SIZE_LIMIT override was not enforced');
				} else if (result.status !== 400 || payload.error !== 'dj_mix_draft_request_invalid') {
					throw new Error(
						`Large structured draft did not reach typed validation (HTTP ${result.status})`
					);
				}
			}
			return;
		}
		await setTimeout(250);
	}
	throw new Error('Assembled process did not answer loopback health');
}

let verificationError;
try {
	for (const bodySizeLimit of [undefined, '1M']) {
		child = startVerification(bodySizeLimit);
		child.stdout.on('data', appendLog);
		child.stderr.on('data', appendLog);
		child.on('error', appendLog);
		const closed = new Promise((done) => child.once('close', done));
		try {
			await verify(bodySizeLimit);
		} catch (error) {
			verificationError = error;
		} finally {
			child.kill('SIGTERM');
			const stopped = await Promise.race([
				closed.then(() => true),
				setTimeout(2500, false, { ref: false })
			]);
			if (!stopped) {
				child.kill('SIGKILL');
				await closed;
			}
		}
		if (verificationError) break;
	}
} finally {
	rmSync(dataDir, { recursive: true, force: true });
}
if (verificationError) {
	console.error(log.split('\n').slice(-15).join('\n'));
	fail(
		'desktop_runtime_verify_failed',
		verificationError.message,
		'a local route answering 503 means the control plane never opened; read the log above'
	);
}
console.log(
	`verified: owned loopback process on ${origin} opened an isolated control plane; large JSON default and explicit body cap verified`
);
