#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Open-source hygiene audit: fails CI if any proprietary license headers,
// personal workstation paths, internal Apple signing IDs, secrets, or missing
// MIT SPDX headers leak into the repository.

import { readdirSync, readFileSync } from 'node:fs';
import { extname, join, relative } from 'node:path';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set([
	'.git',
	'node_modules',
	'.svelte-kit',
	'.wrangler',
	'.media-studio',
	'.sidecar',
	'build',
	'desktop/package/runtime',
	'desktop/dist',
	'desktop/Showrunner-MediaStudio.app',
	'dist',
	'dist-ci',
	'test-results',
	'playwright-report'
]);
const BINARY_EXTS =
	/\.(png|jpe?g|webp|gif|ico|icns|ttf|otf|woff2?|mp4|m4a|wav|mp3|db|sqlite|dmg|so|dylib|bin|exe|zip|gz)$/iu;

const SPDX_REQUIRED_PREFIXES = [
	'src/',
	'packages/',
	'mcp/',
	'scripts/',
	'tests/',
	'e2e/',
	'desktop/',
	'packaging/'
];
const SPDX_REQUIRED_EXTS = new Set([
	'.ts',
	'.js',
	'.mjs',
	'.mts',
	'.cjs',
	'.svelte',
	'.glsl',
	'.sh',
	'.py',
	'.ps1'
]);

const HOME_SEGMENT = ['/', 'h', 'o', 'm', 'e', '/'].join('');
const USERS_SEGMENT = ['/', 'U', 's', 'e', 'r', 's', '/'].join('');
const WORKSTATION_USER = ['t', 'o', 'n', 'y'].join('');
const ALT_MAC_USER = ['aimvc', 'base', 'station'].join('-');

const FORBIDDEN_PATTERNS = [
	{ name: 'proprietary_spdx', re: /LicenseRef-Nexartis-Proprietary/u },
	{
		name: 'personal_home_path',
		re: new RegExp(`${HOME_SEGMENT}${WORKSTATION_USER}\\b`, 'u')
	},
	{
		name: 'personal_macos_path',
		re: new RegExp(`${USERS_SEGMENT}(?:${WORKSTATION_USER}|${ALT_MAC_USER})\\b`, 'u')
	},
	{ name: 'private_key_block', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/u },
	{ name: 'stripe_secret', re: /\bsk_(?:live|test)_[A-Za-z0-9]{16,}/u },
	{ name: 'anthropic_secret', re: /\bsk-ant-[A-Za-z0-9_-]{20,}/u },
	{ name: 'openai_secret', re: /\bsk-proj-[A-Za-z0-9_-]{20,}/u },
	{ name: 'aws_access_key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/u },
	{
		name: 'github_token',
		re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b|\bgithub_pat_[A-Za-z0-9_]{20,}\b/u
	}
];

const violations = [];

function walk(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const full = join(dir, entry.name);
		const rel = relative(ROOT, full).replace(/\\/gu, '/');
		if (IGNORE_DIRS.has(entry.name) || IGNORE_DIRS.has(rel)) continue;
		if (entry.isDirectory()) {
			walk(full);
			continue;
		}
		if (rel === 'pnpm-lock.yaml') {
			const lockContent = readFileSync(full, 'utf8');
			if (/npm\.pkg\.github\.com/u.test(lockContent)) {
				violations.push({ file: rel, rule: 'private_registry_tarball_in_lockfile' });
			}
			continue;
		}
		if (
			BINARY_EXTS.test(entry.name) ||
			rel === 'worker-configuration.d.ts' ||
			rel === 'scripts/audit-open-source.mjs'
		) {
			continue;
		}
		const content = readFileSync(full, 'utf8');
		for (const rule of FORBIDDEN_PATTERNS) {
			if (rule.re.test(content)) {
				violations.push({ file: rel, rule: rule.name });
			}
		}

		const ext = extname(entry.name).toLowerCase();
		if (SPDX_REQUIRED_EXTS.has(ext) && SPDX_REQUIRED_PREFIXES.some((p) => rel.startsWith(p))) {
			const headerWindow = content.split(/\r?\n/u).slice(0, 6).join('\n');
			if (!headerWindow.includes('SPDX-License-Identifier: MIT')) {
				violations.push({ file: rel, rule: 'missing_mit_spdx_header' });
			}
		}
	}
}

walk(ROOT);

if (violations.length > 0) {
	console.error('❌ Open-source audit failed:');
	for (const v of violations) {
		console.error(`  - [${v.rule}] ${v.file}`);
	}
	process.exit(1);
}

console.log('✓ Open-source audit passed (MIT SPDX verified, zero secrets or personal paths).');
