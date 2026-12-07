#!/usr/bin/env node
// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Build the self-contained, offline-buildable Proprietary Source Kit tarball
// for licensed Showrunners and their active production teams.
//
// What it packages:
//   - Clean `git archive HEAD` snapshot (no .git history, no secrets, no local DBs)
//   - Offline-vendored `@nexartis/*.tgz` SDK packages under `vendor/nexartis/`
//   - Rewritten `.npmrc`, `package.json`, and freshly generated `pnpm-lock.yaml`
//     so `pnpm install --frozen-lockfile` works with ZERO GitHub Packages auth
//   - `SOURCE-KIT-LICENSE.md` (Nexartis Proprietary Local Development License)
//   - `CONTRIBUTING-SHOWRUNNER.md` (how to develop locally & onboard to GitHub)
//   - `setup-source-kit.sh` (initializes local git baseline + installs deps)
//   - Machine-readable SHA-256 receipt (`showrunner-media-studio-source-kit/v1`)
//
// Usage: node scripts/build-source-kit.mjs [--plan] [--verify]
// exit: 0 ok · 2 usage · 3 classified refusal

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	readdirSync,
	realpathSync,
	rmSync,
	statSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DIST_DIR = join(REPO_ROOT, 'desktop', 'dist');
const APP_NAME = 'Showrunner-MediaStudio';

const args = new Set(process.argv.slice(2));
const PLAN = args.has('--plan');
const VERIFY = args.has('--verify');
for (const a of args) {
	if (a !== '--plan' && a !== '--verify') {
		console.error('build-source-kit: usage: node scripts/build-source-kit.mjs [--plan] [--verify]');
		process.exit(2);
	}
}

function refuse(code, message, remedy) {
	console.error(`build-source-kit: ${code}: ${message}`);
	if (remedy) console.error(`  remedy: ${remedy}`);
	process.exit(3);
}

function run(cmd, cmdArgs, opts = {}) {
	const res = spawnSync(cmd, cmdArgs, {
		cwd: opts.cwd ?? REPO_ROOT,
		encoding: 'utf8',
		stdio: opts.stdio ?? 'pipe',
		env: opts.env ?? process.env
	});
	if (res.error) refuse('source_kit_exec_error', `${cmd}: ${res.error.message}`);
	if (res.status !== 0) {
		const detail = `${res.stderr ?? ''}\n${res.stdout ?? ''}`.trim().slice(-1200);
		refuse('source_kit_cmd_failed', `${cmd} ${cmdArgs.join(' ')} exited ${res.status}${detail ? `\n${detail}` : ''}`);
	}
	return res;
}

function sha256File(filePath) {
	const hash = createHash('sha256');
	hash.update(readFileSync(filePath));
	return hash.digest('hex');
}

function discoverInstalledNexartisPackages() {
	const found = new Map();
	const scopeDir = join(REPO_ROOT, 'node_modules', '@nexartis');
	if (existsSync(scopeDir)) {
		for (const entry of readdirSync(scopeDir)) {
			const realDir = realpathSync(join(scopeDir, entry));
			const pkgPath = join(realDir, 'package.json');
			if (!existsSync(pkgPath)) continue;
			const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
			if (typeof pkg.name === 'string' && pkg.name.startsWith('@nexartis/')) {
				found.set(pkg.name, { name: pkg.name, version: pkg.version, dir: realDir });
			}
		}
	}
	// Also scan pnpm store for any transitive @nexartis/* packages.
	const pnpmDir = join(REPO_ROOT, 'node_modules', '.pnpm');
	if (existsSync(pnpmDir)) {
		for (const storeEntry of readdirSync(pnpmDir)) {
			if (!storeEntry.startsWith('@nexartis+')) continue;
			const nestedScope = join(pnpmDir, storeEntry, 'node_modules', '@nexartis');
			if (!existsSync(nestedScope)) continue;
			for (const entry of readdirSync(nestedScope)) {
				const realDir = realpathSync(join(nestedScope, entry));
				const pkgPath = join(realDir, 'package.json');
				if (!existsSync(pkgPath)) continue;
				const pkg = JSON.parse(readFileSync(pkgPath, 'utf8'));
				if (typeof pkg.name === 'string' && pkg.name.startsWith('@nexartis/') && !found.has(pkg.name)) {
					found.set(pkg.name, { name: pkg.name, version: pkg.version, dir: realDir });
				}
			}
		}
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const rootPkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const version = rootPkg.version || '0.0.0';
const headSha = run('git', ['rev-parse', 'HEAD']).stdout.trim();
const headShort = headSha.slice(0, 12);
const bundleBase = `${APP_NAME}-${version}-source-kit`;
const tarballPath = join(DIST_DIR, `${bundleBase}.tar.gz`);
const receiptPath = join(DIST_DIR, `${bundleBase}.receipt.json`);
const nexartisPkgs = discoverInstalledNexartisPackages();

console.log(`build-source-kit plan (${APP_NAME} ${version} · commit ${headShort})`);
console.log(`  tarball          ${tarballPath}`);
console.log(`  receipt          ${receiptPath}`);
console.log(`  vendored @nexartis packages (${nexartisPkgs.length}):`);
for (const p of nexartisPkgs) {
	console.log(`    - ${p.name}@${p.version}`);
}
console.log(`  verify offline   ${VERIFY ? 'yes (isolated pnpm install with zero GitHub auth)' : 'no (pass --verify to test)'}`);

if (PLAN) {
	console.log('\nbuild-source-kit: --plan only; nothing was built or written.');
	process.exit(0);
}

if (nexartisPkgs.length === 0) {
	refuse(
		'source_kit_nexartis_deps_missing',
		'No installed @nexartis/* packages found in node_modules.',
		'Run pnpm install --frozen-lockfile first so @nexartis/* SDKs can be vendored offline.'
	);
}

const workDir = mkdtempSync(join(tmpdir(), 'showrunner-source-kit-'));
try {
	const stageDir = join(workDir, bundleBase);
	mkdirSync(stageDir, { recursive: true });

	console.log('\n== Step 1/5: Exporting clean tracked source snapshot (git archive HEAD) ==');
	const archiveTmp = join(workDir, 'archive.tar');
	run('git', ['archive', '--format=tar', '--output', archiveTmp, 'HEAD']);
	run('tar', ['-xf', archiveTmp, '-C', stageDir]);

	console.log('== Step 2/5: Packing offline-vendored @nexartis/* SDK tarballs ==');
	const vendorDir = join(stageDir, 'vendor', 'nexartis');
	mkdirSync(vendorDir, { recursive: true });

	const vendoredSpecifiers = new Map();
	const vendoredManifest = [];
	for (const pkg of nexartisPkgs) {
		const slug = pkg.name.replace(/^@nexartis\//u, '');
		const tgzName = `nexartis-${slug}-${pkg.version}.tgz`;
		const tgzPath = join(vendorDir, tgzName);
		// Pack with npm-standard `package/` root prefix so pnpm resolves file:./vendor/... cleanly.
		const packStage = join(workDir, `pack-${slug}`);
		mkdirSync(packStage, { recursive: true });
		run('cp', ['-a', pkg.dir, join(packStage, 'package')]);
		// Strip any nested node_modules symlinks inside the packed SDK directory.
		rmSync(join(packStage, 'package', 'node_modules'), { recursive: true, force: true });
		run('tar', ['-czf', tgzPath, '-C', packStage, 'package']);
		const spec = `file:./vendor/nexartis/${tgzName}`;
		vendoredSpecifiers.set(pkg.name, spec);
		vendoredManifest.push({
			name: pkg.name,
			version: pkg.version,
			file: `vendor/nexartis/${tgzName}`,
			sha256: sha256File(tgzPath),
			bytes: statSync(tgzPath).size
		});
	}

	console.log('== Step 3/5: Rewriting .npmrc, package.json & lockfile for zero-token offline install ==');
	const npmrcPath = join(stageDir, '.npmrc');
	const originalNpmrc = existsSync(npmrcPath) ? readFileSync(npmrcPath, 'utf8') : '';
	const cleanedNpmrc = originalNpmrc
		.split('\n')
		.filter((line) => !line.includes('npm.pkg.github.com'))
		.join('\n')
		.trim();
	writeFileSync(
		npmrcPath,
		`# Showrunner Media Studio Proprietary Source Kit\n# @nexartis/* SDK packages are vendored offline in ./vendor/nexartis/\n${cleanedNpmrc}\n`,
		'utf8'
	);

	const stagedPkgPath = join(stageDir, 'package.json');
	const stagedPkg = JSON.parse(readFileSync(stagedPkgPath, 'utf8'));
	stagedPkg.dependencies = stagedPkg.dependencies ?? {};
	for (const [depName, spec] of vendoredSpecifiers.entries()) {
		if (depName in stagedPkg.dependencies) {
			stagedPkg.dependencies[depName] = spec;
		}
	}
	stagedPkg.pnpm = stagedPkg.pnpm ?? {};
	stagedPkg.pnpm.overrides = stagedPkg.pnpm.overrides ?? {};
	// Remove version-pinned @nexartis overrides that would bypass the vendored file: tarballs.
	for (const key of Object.keys(stagedPkg.pnpm.overrides)) {
		if (key.startsWith('@nexartis/')) delete stagedPkg.pnpm.overrides[key];
	}
	for (const [depName, spec] of vendoredSpecifiers.entries()) {
		stagedPkg.pnpm.overrides[depName] = spec;
	}
	writeFileSync(stagedPkgPath, `${JSON.stringify(stagedPkg, null, '\t')}\n`, 'utf8');

	// Regenerate a clean lockfile bound to the vendored tarballs with ZERO GitHub auth!
	rmSync(join(stageDir, 'pnpm-lock.yaml'), { force: true });
	const cleanEnv = { ...process.env, NPM_CONFIG_USERCONFIG: '/dev/null' };
	delete cleanEnv.NODE_AUTH_TOKEN;
	delete cleanEnv.NPM_TOKEN;
	delete cleanEnv.GITHUB_TOKEN;
	run('pnpm', ['install', '--lockfile-only', '--ignore-scripts'], {
		cwd: stageDir,
		env: cleanEnv,
		stdio: 'inherit'
	});

	console.log('== Step 4/5: Writing Proprietary Source Kit license, contributor guide & bootstrap script ==');
	writeFileSync(
		join(stageDir, 'SOURCE-KIT-LICENSE.md'),
		`<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Showrunner Media Studio — Proprietary Source Kit License

Copyright (c) 2026 Nexartis, LLC. All rights reserved.
Release: \`${version}\` (source commit \`${headShort}\`)

## 1. Proprietary Ownership

This Source Kit and all source code, scripts, assets, and vendored \`@nexartis/*\`
SDK packages inside it are the confidential and proprietary property of
**Nexartis, LLC** (\`LicenseRef-Nexartis-Proprietary\`). See
\`LICENSES/LicenseRef-Nexartis-Proprietary.txt\` for the base proprietary notice.

## 2. Limited Grant for Active Showrunners & Teams

Subject to your active Showrunner Cubi v2 agreement and team membership,
Nexartis, LLC grants you a **limited, revocable, non-exclusive,
non-transferable, internal license** to:

1. Download, inspect, compile, and run Showrunner Media Studio locally on
   macOS and Linux / Omarchy workstations operated by your Showrunner team.
2. Customize and develop local enhancements or integrations for your own
   Showrunner production workflows (including using the built-in Co-Drive
   Self-Evolution \`studio_dev_*\` tools).
3. Submit proposed improvements, bug fixes, or patches back to Nexartis, LLC.

## 3. Restrictions (Closed Source)

You may **NOT**:

- Redistribute, publish, mirror, or upload this Source Kit (or any modified
  copy or compiled derivative) to any public repository, package registry, or
  third party outside your active Showrunner team.
- Sublicense, sell, lease, or offer this software as a standalone competing
  product or hosted service.
- Remove or alter copyright notices, SPDX license headers, or attribution files.

## 4. Upstream Contributions & Private GitHub Onboarding

If you build improvements you would like merged into the official Showrunner
Media Studio release:

- Request onboarding into Nexartis's private Showrunner contributor GitHub team
  directly from your Showrunner dashboard at **\`/showrunner/studio\`**, or
  attach a verified \`git format-patch\` bundle for review.
- All upstream contributions are governed by the ownership and assignment terms
  in \`CONTRIBUTING.md\`.

Legal & commercial licensing inquiries: **legal@nexartis.com**
`,
		'utf8'
	);

	writeFileSync(
		join(stageDir, 'CONTRIBUTING-SHOWRUNNER.md'),
		`<!-- SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary -->

# Developing Locally & Contributing Upstream (Showrunner Teams)

Welcome to the **Showrunner Media Studio Proprietary Source Kit** (\`${version}\`, commit \`${headShort}\`).
All \`@nexartis/*\` SDK dependencies are vendored offline in \`vendor/nexartis/\`, so
you can build and develop on **macOS (Apple Silicon)** or **Omarchy / Arch Linux**
with **no GitHub Packages token required**.

## Quick Start (macOS & Omarchy Linux)

\`\`\`bash
# 1. Initialize local git baseline + install dependencies + check toolchain
./setup-source-kit.sh

# 2. Run in live dev mode (HMR)
pnpm run dev

# 3. Or build & install the native desktop app onto your machine
pnpm run desktop:install
showrunner-studio --status
\`\`\`

### Prerequisites
- **Node.js 22+** and **pnpm 10+**
- **Deno 2.9+** (for building the native desktop shell)
- **FFmpeg with \`drawtext\`**
  - Omarchy / Arch Linux: \`sudo pacman -S ffmpeg webkit2gtk-4.1 gtk3 deno\`
  - macOS: \`brew install ffmpeg-full deno\`

## Working with Co-Drive Self-Evolution

Because \`./setup-source-kit.sh\` initializes a local git repository at the
release baseline (\`main\` branch), you can point your installed Studio at this
directory (\`MEDIA_STUDIO_REPO_ROOT=$(pwd)\`) and use Co-Drive's \`studio_dev_*\`
isolated worktrees, verification gates, and detached self-updates locally.

## Submitting Improvements & Joining Our Private GitHub

We love collaborating with Showrunners! Keep this source private (see
\`SOURCE-KIT-LICENSE.md\`). When you have a change you want to share upstream:

1. **Option A — Join Our Private GitHub Contributor Team (Recommended for ongoing work):**
   Open **\`/showrunner/studio\`** in your Showrunner dashboard and submit a
   **Private GitHub Onboarding Request** with your GitHub handle and a brief note
   on what you're building. Once approved, we onboard you into our private
   Nexartis partner team so you can push branches and open PRs directly.
2. **Option B — Export a Verified Patch Bundle:**
   \`\`\`bash
   git format-patch main..HEAD --stdout > my-improvement.patch
   \`\`\`
   Upload or summarize your patch in **\`/showrunner/studio\`** so our team can
   review it and onboard you.
`,
		'utf8'
	);

	const setupScriptPath = join(stageDir, 'setup-source-kit.sh');
	writeFileSync(
		setupScriptPath,
		`#!/usr/bin/env bash
# SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
# Bootstrap local development environment from the Showrunner Media Studio Source Kit.
set -euo pipefail

KIT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cd "\${KIT_DIR}"

echo "=== Showrunner Media Studio Source Kit Setup (${version} · ${headShort}) ==="
echo "License: Proprietary — Authorized Showrunner Team Local Development Only (see SOURCE-KIT-LICENSE.md)"
echo ""

if [ ! -d ".git" ]; then
	echo "-> Initializing local git baseline on branch 'main'..."
	git init -b main >/dev/null
	git config user.name "\${GIT_AUTHOR_NAME:-Showrunner Developer}"
	git config user.email "\${GIT_AUTHOR_EMAIL:-developer@showrunner.local}"
	git add -A
	git commit -m "chore: baseline Showrunner Media Studio Source Kit ${version} (${headShort})" >/dev/null
	echo "   ✓ Local git baseline ready (use 'git checkout -b my-feature' for changes)"
fi

echo "-> Installing dependencies (offline-vendored @nexartis/* SDKs)..."
pnpm install --frozen-lockfile

echo ""
echo "-> Toolchain check:"
command -v node >/dev/null 2>&1 && echo "   ✓ node $(node -v)" || echo "   ! node missing (install Node 22+)"
command -v pnpm >/dev/null 2>&1 && echo "   ✓ pnpm $(pnpm -v)" || echo "   ! pnpm missing (install pnpm 10+)"
command -v deno >/dev/null 2>&1 && echo "   ✓ $(deno --version | head -n 1)" || echo "   ! deno missing (needed for desktop builds)"
if command -v ffmpeg >/dev/null 2>&1; then
	FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
	if grep -q '\\bdrawtext\\b' <<<"\${FFMPEG_FILTERS}"; then
		echo "   ✓ ffmpeg ($(command -v ffmpeg), drawtext OK)"
	else
		echo "   ! ffmpeg found, but drawtext filter is missing"
	fi
else
	echo "   ! ffmpeg missing (install ffmpeg / brew install ffmpeg-full)"
fi

echo ""
echo "Ready! Common commands:"
echo "  pnpm run dev                 # Local SvelteKit dev server"
echo "  pnpm run desktop:install     # Build & install native macOS or Omarchy Linux app"
echo "  pnpm run test:unit           # Run unit test suite"
echo "  See CONTRIBUTING-SHOWRUNNER.md to submit changes or request private GitHub onboarding."
`,
		'utf8'
	);
	chmodSync(setupScriptPath, 0o755);

	console.log('== Step 5/5: Creating Source Kit archive & SHA-256 receipt ==');
	mkdirSync(DIST_DIR, { recursive: true });
	run('tar', ['-czf', tarballPath, '-C', workDir, bundleBase]);

	const digest = sha256File(tarballPath);
	const bytes = statSync(tarballPath).size;
	const receipt = {
		schema: 'showrunner-media-studio-source-kit/v1',
		artifact: `${bundleBase}.tar.gz`,
		version,
		source_sha: headSha,
		license: 'LicenseRef-Nexartis-Proprietary',
		distribution_policy: 'authenticated-showrunner-teams-only',
		tarball_sha256: digest,
		tarball_bytes: bytes,
		offline_vendored_nexartis_packages: vendoredManifest,
		recordedAt: new Date().toISOString()
	};
	writeFileSync(receiptPath, `${JSON.stringify(receipt, null, 2)}\n`, 'utf8');

	if (VERIFY) {
		console.log('\n== Verify: Testing isolated extraction & zero-GitHub-token pnpm install ==');
		const verifyDir = mkdtempSync(join(tmpdir(), 'showrunner-source-kit-verify-'));
		try {
			run('tar', ['-xzf', tarballPath, '-C', verifyDir]);
			const extracted = join(verifyDir, bundleBase);
			run('pnpm', ['install', '--frozen-lockfile'], {
				cwd: extracted,
				env: cleanEnv,
				stdio: 'inherit'
			});
			run('node', [
				'-e',
				"const DB = require('better-sqlite3'); console.log('verify better-sqlite3:', new DB(':memory:').prepare('SELECT 1 AS ok').get())"
			], { cwd: extracted, stdio: 'inherit' });
			console.log('✓ Verified: Source Kit extracts and installs cleanly with ZERO GitHub Packages auth!');
		} finally {
			rmSync(verifyDir, { recursive: true, force: true });
		}
	}

	console.log(`\nbuild-source-kit: ok — ${tarballPath} (${(bytes / 1024 / 1024).toFixed(2)} MiB, sha256=${digest})`);
	console.log(`build-source-kit: receipt written to ${receiptPath}`);
} finally {
	rmSync(workDir, { recursive: true, force: true });
}
