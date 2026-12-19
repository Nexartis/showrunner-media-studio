#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Stage a truly self-contained, portable Node.js runtime binary into StudioRuntime.
//
// Homebrew Node on macOS and distro-packaged Node on Arch / Omarchy dynamically
// link against dozens of host libraries (libnode, abseil, icu4c, openssl, etc.),
// which crash immediately when copied into a standalone desktop bundle.
//
// This helper checks whether the candidate binary is portable (links only to
// OS system libraries). If not, it downloads and SHA-256-verifies the matching
// official standalone Node.js binary from nodejs.org and caches it locally.
//
// Usage: node scripts/stage-portable-node.mjs <dest-path>

import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export function isPortableNodeBinary(binaryPath, currentPlatform = process.platform) {
	if (!existsSync(binaryPath)) return { portable: false, reason: 'binary_missing' };

	if (currentPlatform === 'darwin') {
		const res = spawnSync('otool', ['-L', binaryPath], { encoding: 'utf8' });
		if (res.status !== 0) return { portable: false, reason: 'otool_failed' };
		const lines = (res.stdout || '')
			.split('\n')
			.slice(1)
			.map((line) => line.trim().split(/\s+/u)[0])
			.filter(Boolean);
		const bad = lines.filter(
			(lib) =>
				!lib.startsWith('/usr/lib/') && !lib.startsWith('/System/Library/')
		);
		return bad.length === 0
			? { portable: true, reason: 'ok' }
			: { portable: false, reason: `non_system_dylibs:${bad.slice(0, 3).join(',')}` };
	}

	if (currentPlatform === 'linux') {
		const res = spawnSync('ldd', [binaryPath], { encoding: 'utf8' });
		if (res.status !== 0) return { portable: false, reason: 'ldd_failed' };
		const output = res.stdout || '';
		// Official Linux Node binaries only link glibc/libstdc++/libgcc_s/libm/libdl/librt/libpthread.
		const forbidden = /(libnode|libicu|libssl|libcrypto|libuv|libbrotli|libsimdjson|libada|libnghttp2)/iu;
		if (forbidden.test(output)) {
			const match = forbidden.exec(output)?.[0] ?? 'shared_dep';
			return { portable: false, reason: `distro_shared_lib:${match}` };
		}
		return { portable: true, reason: 'ok' };
	}

	return { portable: true, reason: 'ok' };
}

function nodeDistArch(arch = process.arch) {
	if (arch === 'arm64') return 'arm64';
	if (arch === 'x64') return 'x64';
	throw new Error(`Unsupported architecture for portable Node staging: ${arch}`);
}

function nodeDistOs(plat = process.platform) {
	if (plat === 'darwin') return 'darwin';
	if (plat === 'linux') return 'linux';
	if (plat === 'win32') return 'win';
	throw new Error(`Unsupported platform for portable Node staging: ${plat}`);
}

async function fetchOfficialStandaloneNode(version, osName, archName) {
	const isWin = osName === 'win';
	const binName = isWin ? 'node.exe' : 'node';
	const cacheBase = join(homedir(), '.cache', 'showrunner-media-studio', 'node');
	const cachedBin = join(cacheBase, `${version}-${osName}-${archName}`, binName);
	if (existsSync(cachedBin)) {
		const check = isPortableNodeBinary(cachedBin);
		if (check.portable) return cachedBin;
		rmSync(cachedBin, { force: true });
	}

	const baseName = `node-${version}-${osName}-${archName}`;
	const archiveName = isWin ? `${baseName}.zip` : `${baseName}.tar.gz`;
	const distBase = `https://nodejs.org/dist/${version}`;
	console.log(`[stage-portable-node] Fetching official standalone Node ${version} (${osName}-${archName})...`);

	const sumsRes = await fetch(`${distBase}/SHASUMS256.txt`);
	if (!sumsRes.ok) {
		throw new Error(`Failed to download SHASUMS256.txt for Node ${version} (HTTP ${sumsRes.status})`);
	}
	const sumsText = await sumsRes.text();
	const sumLine = sumsText
		.split('\n')
		.map((l) => l.trim())
		.find((l) => l.endsWith(`  ${archiveName}`));
	if (!sumLine) {
		throw new Error(`Official SHA-256 entry not found for ${archiveName}`);
	}
	const expectedSha256 = sumLine.split(/\s+/u)[0];

	const archiveRes = await fetch(`${distBase}/${archiveName}`);
	if (!archiveRes.ok) {
		throw new Error(`Failed to download ${archiveName} (HTTP ${archiveRes.status})`);
	}
	const bytes = Buffer.from(await archiveRes.arrayBuffer());
	const actualSha256 = createHash('sha256').update(bytes).digest('hex');
	if (actualSha256 !== expectedSha256) {
		throw new Error(
			`SHA-256 mismatch for ${archiveName}: expected ${expectedSha256}, got ${actualSha256}`
		);
	}

	const scratch = join(tmpdir(), `portable-node-${process.pid}-${Date.now()}`);
	mkdirSync(scratch, { recursive: true });
	try {
		const archivePath = join(scratch, archiveName);
		writeFileSync(archivePath, bytes);
		let extractedBin;
		if (isWin) {
			const psRes = spawnSync(
				'powershell.exe',
				[
					'-NoProfile',
					'-NonInteractive',
					'-Command',
					`Expand-Archive -LiteralPath '${archivePath.replace(/'/gu, "''")}' -DestinationPath '${scratch.replace(/'/gu, "''")}' -Force`
				],
				{ stdio: 'inherit' }
			);
			if (psRes.status !== 0) {
				const tarFallback = spawnSync('tar', ['-xf', archivePath, '-C', scratch], { stdio: 'inherit' });
				if (tarFallback.status !== 0) {
					throw new Error(`zip extraction failed for ${archiveName}`);
				}
			}
			extractedBin = join(scratch, baseName, 'node.exe');
		} else {
			const extracted = spawnSync(
				'tar',
				['-xzf', archivePath, '-C', scratch, `${baseName}/bin/node`],
				{ stdio: 'inherit' }
			);
			if (extracted.status !== 0) {
				throw new Error(`tar extraction failed for ${archiveName}`);
			}
			extractedBin = join(scratch, baseName, 'bin', 'node');
		}
		const check = isPortableNodeBinary(extractedBin);
		if (!check.portable) {
			throw new Error(`Downloaded Node binary failed portability check: ${check.reason}`);
		}
		mkdirSync(dirname(cachedBin), { recursive: true });
		copyFileSync(extractedBin, cachedBin);
		if (!isWin) chmodSync(cachedBin, 0o755);
		console.log(`[stage-portable-node] Verified SHA-256 & cached standalone Node at ${cachedBin}`);
		return cachedBin;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

export async function stagePortableNode(destPath) {
	const resolvedDest = resolve(destPath);
	const explicit = process.env.MEDIA_STUDIO_PORTABLE_NODE_BIN?.trim();
	const candidates = [explicit, process.execPath].filter(Boolean);

	let chosen = null;
	for (const candidate of candidates) {
		const verdict = isPortableNodeBinary(candidate);
		if (verdict.portable) {
			chosen = candidate;
			break;
		}
		console.log(`[stage-portable-node] Host node (${candidate}) is not portable (${verdict.reason})`);
	}

	if (!chosen) {
		const version = process.env.MEDIA_STUDIO_NODE_VERSION?.trim() || process.version;
		chosen = await fetchOfficialStandaloneNode(version, nodeDistOs(), nodeDistArch());
	}

	mkdirSync(dirname(resolvedDest), { recursive: true });
	copyFileSync(chosen, resolvedDest);
	if (process.platform !== 'win32') chmodSync(resolvedDest, 0o755);

	// Smoke-test the staged binary right in place.
	const smoke = spawnSync(resolvedDest, ['--version'], { encoding: 'utf8', timeout: 5000 });
	if (smoke.status !== 0) {
		throw new Error(
			`Staged portable Node binary failed --version check: ${smoke.stderr || smoke.stdout}`
		);
	}
	console.log(`[stage-portable-node] Staged verified portable Node ${(smoke.stdout || '').trim()} -> ${resolvedDest}`);
	return resolvedDest;
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
	const dest = process.argv[2];
	if (!dest) {
		console.error('Usage: node scripts/stage-portable-node.mjs <dest-path>');
		process.exit(2);
	}
	stagePortableNode(dest).catch((error) => {
		console.error(`stage-portable-node: ${error instanceof Error ? error.message : String(error)}`);
		process.exit(3);
	});
}
