#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Publish Showrunner Media Studio release artifacts (macOS DMG, Omarchy/Linux
// ARM64 & x86_64 tarballs + PKGBUILD, and Proprietary Source Kit tarball) from
// `desktop/dist/` into the centralized private Cloudflare R2 release bucket,
// and atomically merge/update `releases/<version>/manifest.json` +
// `releases/latest.json`.
//
// Safe for multi-machine builds: running this on Omarchy Linux uploads the
// Linux ARM64 bundle + Source Kit and merges with any existing macOS DMG or
// Linux x86_64 entries already recorded in the remote manifest.
//
// Usage:
//   node scripts/publish-studio-release.mjs [--bucket <name>] [--dry-run] [--notes <text>]

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(SCRIPT_DIR, '..');
const DIST_DIR = join(REPO_ROOT, 'desktop', 'dist');
const APP_NAME = 'Showrunner-MediaStudio';

function parseArgs(argv) {
	const out = {
		bucket: process.env.STUDIO_RELEASES_BUCKET || 'nexartis-studio-releases',
		dryRun: false,
		force: false,
		notes: ''
	};
	for (let i = 2; i < argv.length; i += 1) {
		const a = argv[i];
		if (a === '--') continue;
		if (a === '--dry-run') out.dryRun = true;
		else if (a === '--force') out.force = true;
		else if (a === '--bucket' && argv[i + 1]) out.bucket = argv[++i];
		else if (a === '--notes' && argv[i + 1]) out.notes = argv[++i];
		else {
			console.error(
				'Usage: node scripts/publish-studio-release.mjs [--bucket <name>] [--dry-run] [--force] [--notes <text>]'
			);
			process.exit(2);
		}
	}
	return out;
}

function sha256File(filePath) {
	const hash = createHash('sha256');
	hash.update(readFileSync(filePath));
	return hash.digest('hex');
}

function runWrangler(wranglerArgs, opts = {}) {
	const res = spawnSync('pnpm', ['exec', 'wrangler', ...wranglerArgs], {
		cwd: REPO_ROOT,
		encoding: 'utf8',
		stdio: opts.stdio ?? 'pipe'
	});
	return res;
}

const opts = parseArgs(process.argv);
const pkg = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8'));
const version = pkg.version || '0.0.0';
const commitSha = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: REPO_ROOT, encoding: 'utf8' }).stdout.trim();
const prefix = `releases/${version}`;

/** Discover all built local artifacts in desktop/dist/. */
function discoverLocalArtifacts() {
	/** @type {Record<string, { localPath: string; r2Key: string; filename: string; contentType: string; bytes: number; sha256: string; signed?: boolean; notarized?: boolean; distributable?: boolean; arch?: string; platform: string; receipt?: Record<string, unknown> }>} */
	const discovered = {};

	const candidates = [
		{
			id: 'macos-arm64',
			file: `${APP_NAME}-${version}.dmg`,
			receipt: `${APP_NAME}-${version}.receipt.json`,
			platform: 'macos',
			arch: 'arm64',
			contentType: 'application/x-apple-diskimage'
		},
		{
			id: 'linux-aarch64',
			file: `${APP_NAME}-${version}-linux-aarch64.tar.gz`,
			receipt: `${APP_NAME}-${version}-linux-aarch64.receipt.json`,
			platform: 'linux',
			arch: 'aarch64',
			contentType: 'application/gzip'
		},
		{
			id: 'linux-x86_64',
			file: `${APP_NAME}-${version}-linux-x86_64.tar.gz`,
			receipt: `${APP_NAME}-${version}-linux-x86_64.receipt.json`,
			platform: 'linux',
			arch: 'x86_64',
			contentType: 'application/gzip'
		},
		{
			id: 'linux-pkgbuild',
			file: 'PKGBUILD',
			receipt: null,
			platform: 'linux',
			arch: 'any',
			contentType: 'text/plain; charset=utf-8'
		},
		{
			id: 'source-kit',
			file: `${APP_NAME}-${version}-source-kit.tar.gz`,
			receipt: `${APP_NAME}-${version}-source-kit.receipt.json`,
			platform: 'source',
			arch: 'cross-platform',
			contentType: 'application/gzip'
		}
	];

	for (const c of candidates) {
		const localPath = join(DIST_DIR, c.file);
		if (!existsSync(localPath)) continue;
		if (c.id === 'linux-pkgbuild') {
			const pkgbuild = readFileSync(localPath, 'utf8');
			for (const required of [
				"options=('!strip' '!debug')",
				"provides=('showrunner-mediastudio')",
				"conflicts=('showrunner-mediastudio')",
				'hicolor-icon-theme',
				'--no-preserve=ownership'
			]) {
				if (!pkgbuild.includes(required)) {
					console.error(
						`publish-studio-release: refusing to publish ${localPath}: missing required PKGBUILD directive ${required}`
					);
					process.exit(3);
				}
			}
		}
		const receiptObj =
			c.receipt && existsSync(join(DIST_DIR, c.receipt))
				? JSON.parse(readFileSync(join(DIST_DIR, c.receipt), 'utf8'))
				: undefined;
		discovered[c.id] = {
			localPath,
			r2Key: `${prefix}/${c.file}`,
			filename: c.file,
			contentType: c.contentType,
			bytes: statSync(localPath).size,
			sha256: sha256File(localPath),
			platform: c.platform,
			arch: c.arch,
			...(typeof receiptObj?.signed === 'boolean' ? { signed: receiptObj.signed } : {}),
			...(typeof receiptObj?.notarized === 'boolean' ? { notarized: receiptObj.notarized } : {}),
			...(typeof receiptObj?.distributable === 'boolean' ? { distributable: receiptObj.distributable } : {}),
			...(receiptObj ? { receipt: receiptObj } : {})
		};
	}
	return discovered;
}

const localArtifacts = discoverLocalArtifacts();
const artifactIds = Object.keys(localArtifacts);
if (artifactIds.length === 0) {
	console.error(`publish-studio-release: no artifacts found in ${DIST_DIR}. Build macOS/Linux/source-kit first.`);
	process.exit(3);
}

console.log(`publish-studio-release (${APP_NAME} ${version} · commit ${commitSha.slice(0, 12)})`);
console.log(`  bucket:  ${opts.bucket}`);
console.log(`  mode:    ${opts.dryRun ? 'DRY RUN' : 'LIVE R2 UPLOAD'}`);
for (const [id, info] of Object.entries(localArtifacts)) {
	console.log(`  + ${id.padEnd(16)} ${info.filename} (${(info.bytes / 1024 / 1024).toFixed(2)} MiB, sha256=${info.sha256.slice(0, 12)}...)`);
}

const scratch = mkdtempSync(join(tmpdir(), 'studio-release-publish-'));
try {
	// Fetch existing manifest for this version so macOS & Linux publishes merge cleanly.
	let existingManifest = null;
	if (!opts.dryRun) {
		const existingPath = join(scratch, 'existing-manifest.json');
		const getRes = runWrangler(['r2', 'object', 'get', `${opts.bucket}/${prefix}/manifest.json`, '--file', existingPath, '--remote']);
		if (getRes.status === 0 && existsSync(existingPath)) {
			try {
				existingManifest = JSON.parse(readFileSync(existingPath, 'utf8'));
				console.log(`  merged with existing remote ${prefix}/manifest.json (${Object.keys(existingManifest.artifacts ?? {}).join(', ')})`);
			} catch {
				existingManifest = null;
			}
		}
	}

	const mergedArtifacts = { ...(existingManifest?.artifacts ?? {}) };
	for (const [id, info] of Object.entries(localArtifacts)) {
		mergedArtifacts[id] = {
			id,
			platform: info.platform,
			arch: info.arch,
			filename: info.filename,
			r2Key: info.r2Key,
			bytes: info.bytes,
			sha256: info.sha256,
			contentType: info.contentType,
			...(info.signed !== undefined ? { signed: info.signed } : {}),
			...(info.notarized !== undefined ? { notarized: info.notarized } : {}),
			...(info.distributable !== undefined ? { distributable: info.distributable } : {}),
			updatedAt: new Date().toISOString()
		};
	}

	const manifest = {
		schema: 'showrunner-media-studio-release-manifest/v1',
		product: 'Showrunner Media Studio',
		version,
		commitSha,
		license: 'MIT',
		licenseSummary:
			'Open-source software licensed under the MIT License (Copyright (c) 2026 Nexartis, LLC). See LICENSE and THIRD-PARTY-NOTICES.md.',
		notes:
			opts.notes ||
			existingManifest?.notes ||
			'Cross-platform macOS Apple Silicon, Windows 11, and Linux/Omarchy desktop workstation + reproducible MIT source archive.',
		publishedAt: new Date().toISOString(),
		artifacts: mergedArtifacts
	};

	const manifestFile = join(scratch, 'manifest.json');
	writeFileSync(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');

	if (opts.dryRun) {
		console.log('\n[dry-run] Manifest preview:');
		console.log(readFileSync(manifestFile, 'utf8'));
		process.exit(0);
	}

	for (const [id, info] of Object.entries(localArtifacts)) {
		const prev = existingManifest?.artifacts?.[id];
		if (
			!opts.force &&
			prev &&
			prev.r2Key === info.r2Key &&
			prev.sha256 === info.sha256 &&
			prev.bytes === info.bytes
		) {
			console.log(`\n-> Skipping ${id} (${info.r2Key}) — remote SHA-256 already matches (${info.sha256.slice(0, 12)}...)`);
			continue;
		}
		console.log(`\n-> Uploading ${id} (${info.r2Key})...`);
		const putRes = runWrangler(
			[
				'r2',
				'object',
				'put',
				`${opts.bucket}/${info.r2Key}`,
				'--file',
				info.localPath,
				'--content-type',
				info.contentType,
				'--remote'
			],
			{ stdio: 'inherit' }
		);
		if (putRes.status !== 0) {
			console.error(`Failed uploading ${info.r2Key}`);
			process.exit(3);
		}
	}

	console.log(`\n-> Publishing ${prefix}/manifest.json and releases/latest.json...`);
	for (const key of [`${prefix}/manifest.json`, 'releases/latest.json']) {
		const putRes = runWrangler(
			[
				'r2',
				'object',
				'put',
				`${opts.bucket}/${key}`,
				'--file',
				manifestFile,
				'--content-type',
				'application/json',
				'--remote'
			],
			{ stdio: 'inherit' }
		);
		if (putRes.status !== 0) {
			console.error(`Failed uploading ${key}`);
			process.exit(3);
		}
	}

	console.log(`\n✓ Published ${APP_NAME} ${version} to R2 bucket "${opts.bucket}" (${Object.keys(mergedArtifacts).join(', ')})`);
} finally {
	rmSync(scratch, { recursive: true, force: true });
}
