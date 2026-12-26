#!/usr/bin/env node
// SPDX-License-Identifier: MIT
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
//   - `AGENT-INSTALL.md` (turnkey playbook for Claude Code / Codex / Antigravity / OpenCode)
//   - `install-studio.sh` (non-developer & AI-agent 1-command macOS + Omarchy Linux installer)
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
		`<!-- SPDX-License-Identifier: MIT -->

# Showrunner Media Studio — Proprietary Source Kit License

Copyright (c) 2026 Nexartis, LLC. All rights reserved.
Release: \`${version}\` (source commit \`${headShort}\`)

## 1. Proprietary Ownership

This Source Kit and all source code, scripts, assets, and vendored \`@nexartis/*\`
SDK packages inside it are the confidential and proprietary property of
**Nexartis, LLC** (\`MIT\`). See
\`LICENSES/MIT.txt\` for the base proprietary notice.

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
		`<!-- SPDX-License-Identifier: MIT -->

# Developing Locally & Contributing Upstream (Showrunner Teams)

Welcome to the **Showrunner Media Studio Proprietary Source Kit** (\`${version}\`, commit \`${headShort}\`).
All \`@nexartis/*\` SDK dependencies are vendored offline in \`vendor/nexartis/\`, so
you can build and develop on **macOS (Apple Silicon)** or **Omarchy / Arch Linux**
with **no GitHub Packages token required**.

## Quick Start (macOS & Omarchy Linux)

### Non-Developer / Turnkey 1-Command Install (macOS Apple Silicon & Omarchy Linux)
\`\`\`bash
# Installs missing prerequisites (Node, pnpm, Deno, FFmpeg), installs vendored
# dependencies, builds & installs the native desktop app, and verifies health:
./install-studio.sh --site https://showrunner.link
\`\`\`

> **Using an AI coding agent (Claude Code, Codex, Antigravity, OpenCode, Cursor)?**
> Point your agent at \`AGENT-INSTALL.md\` inside this folder — it contains the
> complete non-interactive install & verification checklist (\`./install-studio.sh --yes\`).

### Developer Setup
\`\`\`bash
# 1. Initialize local git baseline + install dependencies + check toolchain
./setup-source-kit.sh

# 2. Run in live dev mode (HMR)
pnpm run dev

# 3. Or build & install the native desktop app onto your machine
./install-studio.sh --yes --no-launch
showrunner-studio --status
\`\`\`

### Prerequisites
- **Node.js 22+** and **pnpm 10+**
- **Deno 2.9+** (for building the native desktop shell)
- **FFmpeg with \`drawtext\`**
  - Omarchy / Arch Linux: \`sudo pacman -S ffmpeg webkit2gtk-4.1 gtk3 gst-plugins-good deno\`
  - macOS: \`brew install ffmpeg-full deno\`

## Working with Co-Drive Self-Evolution

Because \`./setup-source-kit.sh\` initializes a local git repository at the
release baseline (\`prod\` branch), you can point your installed Studio at this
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
   git format-patch prod..HEAD --stdout > my-improvement.patch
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
# SPDX-License-Identifier: MIT
# Bootstrap local development environment from the Showrunner Media Studio Source Kit.
set -euo pipefail

KIT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cd "\${KIT_DIR}"

echo "=== Showrunner Media Studio Source Kit Setup (${version} · ${headShort}) ==="
echo "License: Proprietary — Authorized Showrunner Team Local Development Only (see SOURCE-KIT-LICENSE.md)"
echo ""

if [ ! -d ".git" ]; then
	echo "-> Initializing local git baseline on branch 'prod'..."
	git init -b prod >/dev/null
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

	writeFileSync(
		join(stageDir, 'AGENT-INSTALL.md'),
		`<!-- SPDX-License-Identifier: MIT -->

# AI Agent Turnkey Install Playbook — Showrunner Media Studio

> **For AI coding agents (Claude Code, Antigravity, Codex, OpenCode, Cursor, Omarchy Agent OS):**
> Follow these exact steps to install and build **Showrunner Media Studio (\`${version}\`)**
> locally on the user's **macOS (Apple Silicon / Intel)** or **Omarchy / Arch / Ubuntu Linux**
> workstation. No GitHub account, no GitHub Packages token, and no Apple Developer ID are
> required — all \`@nexartis/*\` SDKs are vendored offline in \`vendor/nexartis/\`.

## Confidentiality Rule (MANDATORY)

This archive is proprietary software owned by **Nexartis, LLC** (\`MIT\`).
- NEVER push this repository to a public GitHub/GitLab repository or publish packages from it.
- Keep all local changes private unless the Showrunner explicitly asks to export a patch or
  requests onboarding into the private Nexartis GitHub partner team at \`/showrunner/studio\`.

## Step 1 — Run the Turnkey Cross-Platform Installer

From inside this extracted Source Kit directory, run:

\`\`\`bash
./install-studio.sh --yes --site "<SHOWRUNNER_URL>"
\`\`\`

*(Omit \`--site\` if the user did not provide their Showrunner URL; add \`--no-launch\` if running
in a headless shell.)*

What \`./install-studio.sh\` does automatically:
1. Detects **macOS** or **Omarchy / Arch / Ubuntu Linux** and installs any missing tools:
   - **macOS:** Homebrew (if absent), \`node@22\`, \`pnpm\`, \`deno\`, and \`ffmpeg-full\` (for \`drawtext\`).
   - **Omarchy / Arch Linux:** \`nodejs\`, \`pnpm\`, \`deno\`, \`ffmpeg\`, \`webkit2gtk-4.1\`, \`gtk3\`, \`gst-plugins-good\` (respecting existing \`mise\` shims).
2. Initializes a clean local git baseline on branch \`prod\` so \`git diff\`, \`git format-patch\`,
   and Co-Drive Self-Evolution (\`studio_dev_*\`) work immediately.
3. Runs \`pnpm install --frozen-lockfile\` using the offline-vendored \`vendor/nexartis/*.tgz\` SDKs.
4. Builds and verifies the self-contained \`StudioRuntime\` (\`node scripts/desktop-runtime.mjs --verify\`).
5. Compiles the native Deno Desktop shell:
   - **Omarchy ARM64 (16 KB pages):** automatically passes \`--engine quickjs\` and stages
     portable standalone Node + Walker \`.desktop\` entry + \`~/.local/bin/showrunner-studio\`.
   - **macOS:** compiles \`Showrunner-MediaStudio.app\`, stages \`StudioRuntime\` + portable Node +
     \`AppIcon.icns\` + \`showrunner://\` / \`aimvs://\` URL schemes, performs local ad-hoc
     \`/usr/bin/codesign --force --sign - --entitlements desktop/package/entitlements.plist\`
     + \`codesign --verify --deep --strict\`, installs into \`/Applications\` (or \`~/Applications\`),
     registers with Launch Services, and creates \`~/.local/bin/showrunner-studio\`.

## Step 2 — Verify Installation

\`\`\`bash
~/.local/bin/showrunner-studio --status
\`\`\`

Expected output confirms:
- Installed binary & bundled \`StudioRuntime\`
- \`FFmpeg: ... (drawtext OK)\`

Optional deeper check:
\`\`\`bash
pnpm run test:desktop
\`\`\`

## Step 3 — Connect & Launch

\`\`\`bash
# Launch and auto-connect to the user's Showrunner site:
~/.local/bin/showrunner-studio "showrunner://connect?site=<SHOWRUNNER_URL>"
\`\`\`

## Troubleshooting
- **macOS Xcode CLI tools missing:** Run \`xcode-select --install\`, wait for completion, then re-run \`./install-studio.sh --yes\`.
- **macOS \`drawtext\` missing:** Ensure \`$(brew --prefix ffmpeg-full)/bin\` is ahead of \`/opt/homebrew/bin\` on \`PATH\` (already handled automatically by \`install-studio.sh\`).
- **Omarchy blank grey window on Wayland:** Check \`showrunner-studio --status\` for missing GStreamer elements. The launcher sets \`WEBKIT_DISABLE_DMABUF_RENDERER=1\` by default and provides \`--software-gl\` opt-in for \`WEBKIT_DISABLE_COMPOSITING_MODE=1\`.
- **Want to customize or contribute upstream?** Create a branch (\`git checkout -b my-feature\`), run \`pnpm run dev\` or \`pnpm run check\`, test locally, and guide the user to request onboarding into Nexartis's private GitHub partner team at \`<SHOWRUNNER_URL>/showrunner/studio\`.
`,
		'utf8'
	);

	const installStudioScriptPath = join(stageDir, 'install-studio.sh');
	writeFileSync(
		installStudioScriptPath,
		`#!/usr/bin/env bash
# SPDX-License-Identifier: MIT
# Copyright (c) 2026 Nexartis, LLC. All rights reserved.
#
# Turnkey Non-Developer & AI-Agent Local Installer for Showrunner Media Studio
# Supports: macOS (Apple Silicon / Intel) & Omarchy / Arch / Ubuntu Linux
# Zero GitHub Packages token required · Zero Apple Developer ID required (local ad-hoc codesign)
#
# Usage:
#   ./install-studio.sh [--yes] [--site https://your-showrunner.link] [--no-launch] [--dev-only]
set -euo pipefail

KIT_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
cd "\${KIT_DIR}"

AUTO_YES=0
NO_LAUNCH=0
DEV_ONLY=0
SITE_URL=""

while [ "$#" -gt 0 ]; do
	case "$1" in
		-y|--yes) AUTO_YES=1; shift ;;
		--no-launch) NO_LAUNCH=1; shift ;;
		--dev-only) DEV_ONLY=1; shift ;;
		--site)
			SITE_URL="\${2:-}"
			[ -n "\${SITE_URL}" ] || { echo "Error: --site requires a URL" >&2; exit 2; }
			shift 2
			;;
		--site=*)
			SITE_URL="\${1#--site=}"
			shift
			;;
		-h|--help)
			echo "Usage: ./install-studio.sh [--yes] [--site https://your-showrunner.link] [--no-launch] [--dev-only]"
			exit 0
			;;
		*)
			echo "Unknown option: $1" >&2
			exit 2
			;;
	esac
done

OS="$(uname -s)"
ARCH="$(uname -m)"

echo "======================================================================"
echo "  Showrunner Media Studio — Turnkey Local Installer (${version})"
echo "  Platform: \${OS} (\${ARCH}) · Source Commit: ${headShort}"
echo "  License:  Proprietary (Authorized Showrunner Teams — see SOURCE-KIT-LICENSE.md)"
echo "======================================================================"
echo ""

# Ensure common user tool shims are on PATH (Homebrew, mise, Deno, pnpm, ~/.local/bin)
for p in \\
	"\${HOME}/.local/share/mise/shims" \\
	"\${HOME}/.local/bin" \\
	"\${HOME}/.deno/bin" \\
	"\${HOME}/.local/share/pnpm" \\
	"/opt/homebrew/opt/ffmpeg-full/bin" \\
	"/opt/homebrew/opt/node@22/bin" \\
	"/opt/homebrew/bin" \\
	"/usr/local/opt/ffmpeg-full/bin" \\
	"/usr/local/bin"; do
	if [ -d "\${p}" ]; then
		case ":\${PATH}:" in
			*":\${p}:"*) ;;
			*) export PATH="\${p}:\${PATH}" ;;
		esac
	fi
done

confirm_step() {
	local prompt="$1"
	if [ "\${AUTO_YES}" = "1" ] || [ ! -t 0 ]; then
		return 0
	fi
	printf '%s [Y/n] ' "\${prompt}"
	read -r ans
	case "\${ans:-Y}" in
		[Yy]*) return 0 ;;
		*) return 1 ;;
	esac
}

has_gstreamer_elements() {
	gst-inspect-1.0 autoaudiosink >/dev/null 2>&1 && gst-inspect-1.0 scaletempo >/dev/null 2>&1
}

has_ffmpeg_drawtext() {
	if ! command -v ffmpeg >/dev/null 2>&1; then return 1; fi
	local filters
	filters="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
	grep -q '\\bdrawtext\\b' <<<"\${filters}"
}

echo "== Step 1/4: Checking & installing host prerequisites =="
if [ "\${OS}" = "Darwin" ]; then
	if ! xcode-select -p >/dev/null 2>&1; then
		echo "Xcode Command Line Tools are required to compile and locally sign Showrunner Media Studio on macOS."
		xcode-select --install || true
		echo "Finish the Apple Command Line Tools dialog, then re-run: ./install-studio.sh"
		exit 3
	fi
	if ! command -v brew >/dev/null 2>&1; then
		if confirm_step "Homebrew is not installed. Install Homebrew now?"; then
			NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"
			[ -x /opt/homebrew/bin/brew ] && eval "$(/opt/homebrew/bin/brew shellenv)"
			[ -x /usr/local/bin/brew ] && eval "$(/usr/local/bin/brew shellenv)"
		else
			echo "Homebrew is required to install Node, pnpm, Deno, and ffmpeg-full automatically." >&2
			exit 3
		fi
	fi

	MISSING_BREW=()
	command -v node >/dev/null 2>&1 || MISSING_BREW+=(node@22)
	command -v pnpm >/dev/null 2>&1 || MISSING_BREW+=(pnpm)
	command -v deno >/dev/null 2>&1 || MISSING_BREW+=(deno)
	has_ffmpeg_drawtext || MISSING_BREW+=(ffmpeg-full)

	if [ "\${#MISSING_BREW[@]}" -gt 0 ]; then
		echo "Installing missing macOS tools via Homebrew: \${MISSING_BREW[*]}"
		brew install "\${MISSING_BREW[@]}"
		[ -d "$(brew --prefix ffmpeg-full 2>/dev/null || true)/bin" ] && export PATH="$(brew --prefix ffmpeg-full)/bin:\${PATH}"
		[ -d "$(brew --prefix node@22 2>/dev/null || true)/bin" ] && export PATH="$(brew --prefix node@22)/bin:\${PATH}"
	fi
elif [ "\${OS}" = "Linux" ]; then
	if command -v pacman >/dev/null 2>&1; then
		MISSING_PACMAN=()
		command -v git >/dev/null 2>&1 || MISSING_PACMAN+=(git)
		command -v node >/dev/null 2>&1 || MISSING_PACMAN+=(nodejs)
		command -v pnpm >/dev/null 2>&1 || MISSING_PACMAN+=(pnpm)
		command -v deno >/dev/null 2>&1 || MISSING_PACMAN+=(deno)
		has_ffmpeg_drawtext || MISSING_PACMAN+=(ffmpeg)
		pkg-config --exists webkit2gtk-4.1 2>/dev/null || MISSING_PACMAN+=(webkit2gtk-4.1)
		pkg-config --exists gtk+-3.0 2>/dev/null || MISSING_PACMAN+=(gtk3)
		if [ "\${DEV_ONLY}" != "1" ]; then
			has_gstreamer_elements || MISSING_PACMAN+=(gst-plugins-good)
		fi
		if [ "\${#MISSING_PACMAN[@]}" -gt 0 ]; then
			echo "Installing missing Omarchy / Arch Linux packages: \${MISSING_PACMAN[*]}"
			if confirm_step "Run 'sudo pacman -S --needed --noconfirm \${MISSING_PACMAN[*]}'?"; then
				sudo pacman -S --needed --noconfirm "\${MISSING_PACMAN[@]}"
			else
				echo "Install the packages above manually and re-run ./install-studio.sh" >&2
				exit 3
			fi
		fi
	elif command -v apt-get >/dev/null 2>&1; then
		MISSING_APT=()
		command -v git >/dev/null 2>&1 || MISSING_APT+=(git)
		command -v curl >/dev/null 2>&1 || MISSING_APT+=(curl)
		has_ffmpeg_drawtext || MISSING_APT+=(ffmpeg)
		dpkg -s libwebkit2gtk-4.1-0 >/dev/null 2>&1 || MISSING_APT+=(libwebkit2gtk-4.1-0)
		dpkg -s libgtk-3-0 >/dev/null 2>&1 || MISSING_APT+=(libgtk-3-0)
		if [ "\${DEV_ONLY}" != "1" ]; then
			command -v gst-inspect-1.0 >/dev/null 2>&1 || MISSING_APT+=(gstreamer1.0-tools)
			has_gstreamer_elements || MISSING_APT+=(gstreamer1.0-plugins-good)
		fi
		if [ "\${#MISSING_APT[@]}" -gt 0 ]; then
			echo "Installing missing Debian / Ubuntu packages: \${MISSING_APT[*]}"
			sudo apt-get update
			sudo apt-get install -y --no-install-recommends "\${MISSING_APT[@]}"
		fi
		if ! command -v deno >/dev/null 2>&1; then
			curl -fsSL https://deno.land/install.sh | sh -s -- -y
			export PATH="\${HOME}/.deno/bin:\${PATH}"
		fi
	fi
else
	echo "Unsupported OS: \${OS}. Use macOS or Linux (Omarchy/Arch/Ubuntu)." >&2
	exit 3
fi

for req in git node pnpm deno ffmpeg ffprobe; do
	command -v "\${req}" >/dev/null 2>&1 || { echo "Error: required tool '\${req}' is still missing on PATH." >&2; exit 3; }
done
echo "  ✓ node $(node -v) · pnpm $(pnpm -v) · $(deno --version | head -n 1) · ffmpeg OK"

echo ""
echo "== Step 2/4: Initializing local git baseline & installing offline-vendored dependencies =="
if [ ! -d ".git" ]; then
	git init -b prod >/dev/null
	git config user.name "\${GIT_AUTHOR_NAME:-Showrunner Developer}"
	git config user.email "\${GIT_AUTHOR_EMAIL:-developer@showrunner.local}"
	git add -A
	git commit -m "chore: baseline Showrunner Media Studio Source Kit ${version} (${headShort})" >/dev/null
	echo "  ✓ Local git baseline initialized (branch 'prod')"
fi

# Keep installs self-contained using vendored ./vendor/nexartis/*.tgz packages
NPM_CONFIG_USERCONFIG=/dev/null pnpm install --frozen-lockfile

if [ "\${DEV_ONLY}" = "1" ]; then
	echo ""
	echo "✓ Dev-only setup complete! Run 'pnpm run dev' to launch local Studio."
	exit 0
fi

echo ""
echo "== Step 3/4: Building & installing native Showrunner Media Studio desktop app =="
if [ "\${OS}" = "Linux" ]; then
	node scripts/desktop-installer.mjs install
elif [ "\${OS}" = "Darwin" ]; then
	# Standalone macOS local build + built-in ad-hoc codesign (zero Apple Developer ID required)
	node scripts/build-icons.mjs
	node scripts/desktop-runtime.mjs --verify
	(cd desktop && deno task build)

	APP_BUNDLE="\${KIT_DIR}/desktop/Showrunner-MediaStudio.app"
	[ -d "\${APP_BUNDLE}" ] || APP_BUNDLE="\${KIT_DIR}/Showrunner-MediaStudio.app"
	[ -d "\${APP_BUNDLE}" ] || { echo "Error: Showrunner-MediaStudio.app was not produced" >&2; exit 3; }

	TARGET_DIR="/Applications"
	if [ ! -w "\${TARGET_DIR}" ]; then
		TARGET_DIR="\${HOME}/Applications"
		mkdir -p "\${TARGET_DIR}"
	fi
	DEST_APP="\${TARGET_DIR}/Showrunner-MediaStudio.app"
	node scripts/desktop-app-lifecycle.mjs check-stopped "\${DEST_APP}"

	STAGING_DIR="$(mktemp -d "\${TARGET_DIR}/.showrunner-install.XXXXXX")"
	trap 'rm -rf "\${STAGING_DIR}"' EXIT
	STAGED_APP="\${STAGING_DIR}/Showrunner-MediaStudio.app"
	cp -R "\${APP_BUNDLE}" "\${STAGED_APP}"

	mkdir -p "\${STAGED_APP}/Contents/Resources"
	[ -f "\${KIT_DIR}/desktop/AppIcon.icns" ] && cp "\${KIT_DIR}/desktop/AppIcon.icns" "\${STAGED_APP}/Contents/Resources/AppIcon.icns"
	if [ -f "\${KIT_DIR}/static/assets/app-icon-1024.png" ]; then
		cp "\${KIT_DIR}/static/assets/app-icon-1024.png" "\${STAGED_APP}/Contents/Resources/AppIcon.png"
		cp "\${KIT_DIR}/static/assets/app-icon-1024.png" "\${STAGED_APP}/Contents/Resources/app.png"
	fi

	RUNTIME_SRC="\${KIT_DIR}/desktop/package/runtime"
	RUNTIME_DEST="\${STAGED_APP}/Contents/Resources/StudioRuntime"
	rm -rf "\${RUNTIME_DEST}"
	ditto "\${RUNTIME_SRC}" "\${RUNTIME_DEST}"
	node scripts/stage-portable-node.mjs "\${RUNTIME_DEST}/node"

	# Configure Info.plist (AppIcon, Display Name, showrunner:// & aimvs:// protocol handlers)
	INFO_PLIST="\${STAGED_APP}/Contents/Info.plist"
	if [ -f "\${INFO_PLIST}" ]; then
		/usr/libexec/PlistBuddy -c "Set :CFBundleDisplayName 'Showrunner Media Studio'" "\${INFO_PLIST}" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string 'Showrunner Media Studio'" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Set :CFBundleIconFile 'AppIcon'" "\${INFO_PLIST}" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleIconFile string 'AppIcon'" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier 'com.nexartis.showrunner-media-studio'" "\${INFO_PLIST}" 2>/dev/null || /usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string 'com.nexartis.showrunner-media-studio'" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string 'com.nexartis.showrunner-media-studio'" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string 'showrunner'" "\${INFO_PLIST}" 2>/dev/null || true
		/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:1 string 'aimvs'" "\${INFO_PLIST}" 2>/dev/null || true
	fi

	# Local ad-hoc codesign (inside-out Mach-O binaries, then .app bundle with allow-jit entitlement)
	ENTITLEMENTS="\${KIT_DIR}/desktop/package/entitlements.plist"
	while IFS= read -r -d '' candidate; do
		if file -b "\${candidate}" | grep -q "Mach-O"; then
			/usr/bin/codesign --force --sign - --entitlements "\${ENTITLEMENTS}" "\${candidate}"
		fi
	done < <(find "\${STAGED_APP}/Contents" -type f -print0)
	/usr/bin/codesign --force --sign - --entitlements "\${ENTITLEMENTS}" "\${STAGED_APP}"
	/usr/bin/codesign --verify --deep --strict "\${STAGED_APP}"

	node scripts/desktop-app-lifecycle.mjs replace "\${STAGED_APP}" "\${DEST_APP}"
	LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
	[ -x "\${LSREGISTER}" ] && "\${LSREGISTER}" -f "\${DEST_APP}" 2>/dev/null || true

	mkdir -p "\${HOME}/.local/bin"
	CLI_LAUNCHER="\${HOME}/.local/bin/showrunner-studio"
	KIT_QUOTED="$(printf '%q' "\${KIT_DIR}")"
	APP_QUOTED="$(printf '%q' "\${DEST_APP}")"
	{
		printf '#!/usr/bin/env bash\nset -euo pipefail\nREPO_DIR=%s\nAPP_PATH=%s\n' "\${KIT_QUOTED}" "\${APP_QUOTED}"
		cat <<'MACLAUNCHER'
if [ "\${1:-}" = "--status" ]; then
	echo "=== Showrunner Media Studio (macOS Local Build) ==="
	echo "Desktop App: \${APP_PATH}"
	echo "Source Kit:  \${REPO_DIR}"
	FFMPEG_FILTERS="$(ffmpeg -hide_banner -filters 2>/dev/null || true)"
	if grep -q '\\bdrawtext\\b' <<<"\${FFMPEG_FILTERS}"; then
		echo "FFmpeg:      $(command -v ffmpeg) (drawtext OK)"
	else
		echo "FFmpeg:      $(command -v ffmpeg 2>/dev/null || echo 'NOT FOUND') (WARNING: drawtext missing — brew install ffmpeg-full)"
	fi
	exit 0
elif [ "\${1:-}" = "--stop" ]; then
	node "\${REPO_DIR}/scripts/desktop-app-lifecycle.mjs" stop "\${APP_PATH}" || true
	exit 0
fi
OPEN_ARGS=(-a "\${APP_PATH}" --env "MEDIA_STUDIO_REPO_ROOT=\${REPO_DIR}")
if [ "$#" -gt 0 ]; then
	OPEN_ARGS+=(--args "$@")
fi
open "\${OPEN_ARGS[@]}"
MACLAUNCHER
	} > "\${CLI_LAUNCHER}"
	chmod 755 "\${CLI_LAUNCHER}"
	echo "  ✓ macOS local install complete: \${DEST_APP}"
	echo "  ✓ CLI launcher: \${CLI_LAUNCHER}"
fi

echo ""
echo "== Step 4/4: Post-install verification =="
"\${HOME}/.local/bin/showrunner-studio" --status || true

if [ "\${NO_LAUNCH}" = "0" ]; then
	if [ -n "\${SITE_URL}" ]; then
		echo ""
		echo "Launching Showrunner Media Studio connected to \${SITE_URL}..."
		"\${HOME}/.local/bin/showrunner-studio" "showrunner://connect?site=\${SITE_URL}" >/dev/null 2>&1 &
	fi
fi

echo ""
echo "======================================================================"
echo "  ✓ Showrunner Media Studio is installed and ready!"
echo "  Launch anytime: showrunner-studio (or from Applications / Walker)"
echo "  Local dev mode: cd \${KIT_DIR} && pnpm run dev"
echo "======================================================================"
`,
		'utf8'
	);
	chmodSync(installStudioScriptPath, 0o755);

	// Syntax-check generated shell scripts before archiving so a broken script can never ship.
	run('bash', ['-n', setupScriptPath]);
	run('bash', ['-n', installStudioScriptPath]);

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
		license: 'MIT',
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
