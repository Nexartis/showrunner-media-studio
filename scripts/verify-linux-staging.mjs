#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

// Stage and verify exact Linux release archives, detached signatures, and
// strictly increasing version pairs above the protected v1.3.1 baseline.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const STAGING_SCHEMA = 'showrunner-media-studio-linux-staging/v1';
export const BASELINE_PROTECTED_VERSION = '1.3.1';
export const DENO_ARM64_PIN = '2.9.9';
export const VALID_SIGNER_KINDS = new Set(['none', 'gpg', 'minisign']);
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const GIT_SHA_RE = /^[0-9a-f]{40}$/;
const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/** @param {string} value */
export function parseSemver(value) {
	const match = SEMVER_RE.exec(String(value).trim());
	if (!match) {
		throw new Error(`Invalid semantic version: ${value}`);
	}
	return {
		major: Number(match[1]),
		minor: Number(match[2]),
		patch: Number(match[3]),
		prerelease: match[4] ? match[4].split('.') : []
	};
}

/** @param {string} left @param {string} right */
export function compareSemver(left, right) {
	const a = parseSemver(left);
	const b = parseSemver(right);
	for (const field of /** @type {const} */ (['major', 'minor', 'patch'])) {
		if (a[field] !== b[field]) return a[field] - b[field];
	}
	if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
	if (a.prerelease.length === 0) return 1;
	if (b.prerelease.length === 0) return -1;
	const len = Math.max(a.prerelease.length, b.prerelease.length);
	for (let i = 0; i < len; i++) {
		const ai = a.prerelease[i];
		const bi = b.prerelease[i];
		if (ai === undefined) return -1;
		if (bi === undefined) return 1;
		if (ai === bi) continue;
		const aNum = /^\d+$/.test(ai);
		const bNum = /^\d+$/.test(bi);
		if (aNum && bNum) return Number(ai) - Number(bi);
		if (aNum) return -1;
		if (bNum) return 1;
		return ai < bi ? -1 : 1;
	}
	return 0;
}

/** @param {string} filePath */
function hashFile(filePath) {
	if (!existsSync(filePath)) {
		throw new Error(`Missing required file: ${filePath}`);
	}
	const stat = statSync(filePath);
	if (!stat.isFile() || stat.size <= 0) {
		throw new Error(`Expected non-empty regular file: ${filePath}`);
	}
	const bytes = readFileSync(filePath);
	const sha256 = createHash('sha256').update(bytes).digest('hex');
	return { bytes: stat.size, sha256, buffer: bytes };
}

/** @param {string} version */
export function expectedTarballs(version) {
	parseSemver(version);
	return [
		{
			arch: 'arm64',
			versioned: `showrunner-media-studio-${version}-linux-arm64.tar.gz`,
			stable: 'showrunner-media-studio-linux-arm64.tar.gz'
		},
		{
			arch: 'x64',
			versioned: `showrunner-media-studio-${version}-linux-x64.tar.gz`,
			stable: 'showrunner-media-studio-linux-x64.tar.gz'
		}
	];
}

/** @param {string} signerKind */
function signatureExtension(signerKind) {
	if (signerKind === 'gpg') return '.asc';
	if (signerKind === 'minisign') return '.minisig';
	return null;
}

/** @param {string} dir @param {string} version */
export function inspectTarballs(dir, version) {
	const pairs = expectedTarballs(version);
	/** @type {Record<string, { versioned: string; stable: string; bytes: number; sha256: string }>} */
	const artifacts = {};
	/** @type {Array<{ name: string; sha256: string; bytes: number }>} */
	const checksumEntries = [];

	for (const pair of pairs) {
		const stablePath = join(dir, pair.stable);
		const versionedPath = join(dir, pair.versioned);
		const stableInfo = hashFile(stablePath);
		const versionedInfo = hashFile(versionedPath);

		if (
			stableInfo.bytes !== versionedInfo.bytes ||
			stableInfo.sha256 !== versionedInfo.sha256 ||
			Buffer.compare(stableInfo.buffer, versionedInfo.buffer) !== 0
		) {
			throw new Error(
				`Byte mismatch between stable (${pair.stable}) and versioned (${pair.versioned}) Linux ${pair.arch} tarballs`
			);
		}

		for (const fileName of [pair.stable, pair.versioned]) {
			const sidecarPath = join(dir, `${fileName}.sha256`);
			if (!existsSync(sidecarPath)) {
				throw new Error(`Missing checksum sidecar: ${sidecarPath}`);
			}
			const sidecarText = readFileSync(sidecarPath, 'utf8').trim();
			const expectedLine = `${stableInfo.sha256}  ${fileName}`;
			if (sidecarText !== expectedLine) {
				throw new Error(
					`Checksum sidecar mismatch for ${fileName}: expected "${expectedLine}", got "${sidecarText}"`
				);
			}
			checksumEntries.push({
				name: fileName,
				sha256: stableInfo.sha256,
				bytes: stableInfo.bytes
			});
		}

		artifacts[pair.arch] = {
			versioned: pair.versioned,
			stable: pair.stable,
			bytes: stableInfo.bytes,
			sha256: stableInfo.sha256
		};
	}

	checksumEntries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
	const sumsText =
		checksumEntries.map((entry) => `${entry.sha256}  ${entry.name}`).join('\n') + '\n';

	return { artifacts, checksumEntries, sumsText };
}

/** @param {string} dir @param {string} version */
export function writeLinuxSums(dir, version) {
	const { sumsText, artifacts } = inspectTarballs(dir, version);
	const sumsPath = join(dir, 'SHA256SUMS.linux.txt');
	writeFileSync(sumsPath, sumsText, 'utf8');
	return { sumsPath, sumsText, artifacts };
}

/**
 * @param {{
 *   dir: string;
 *   version: string;
 *   sourceSha: string;
 *   signerKind?: string;
 *   signerId?: string;
 *   requireSigned?: boolean;
 *   requireAboveBaseline?: boolean;
 * }} options
 */
export function writeStagingManifest(options) {
	const {
		dir,
		version,
		sourceSha,
		signerKind = 'none',
		signerId = '',
		requireSigned = false,
		requireAboveBaseline = false
	} = options;

	parseSemver(version);
	if (!GIT_SHA_RE.test(sourceSha)) {
		throw new Error(`Invalid 40-char git source SHA: ${sourceSha}`);
	}
	if (!VALID_SIGNER_KINDS.has(signerKind)) {
		throw new Error(`Unsupported signer kind: ${signerKind}`);
	}
	if (requireAboveBaseline && compareSemver(version, BASELINE_PROTECTED_VERSION) <= 0) {
		throw new Error(
			`Staged version ${version} must be strictly greater than protected baseline ${BASELINE_PROTECTED_VERSION}`
		);
	}
	if (requireSigned && signerKind === 'none') {
		throw new Error(
			'Linux signing is required but no managed detached signer (gpg or minisign) was configured'
		);
	}

	const { artifacts, checksumEntries, sumsText } = inspectTarballs(dir, version);
	const sumsPath = join(dir, 'SHA256SUMS.linux.txt');
	if (existsSync(sumsPath)) {
		const existingSums = readFileSync(sumsPath, 'utf8');
		if (existingSums !== sumsText) {
			throw new Error('Existing SHA256SUMS.linux.txt does not match exact staged Linux tarballs');
		}
	} else {
		writeFileSync(sumsPath, sumsText, 'utf8');
	}
	const sumsInfo = hashFile(sumsPath);

	const ext = signatureExtension(signerKind);
	/** @type {Array<{ target: string; signature: string; bytes: number; sha256: string }>} */
	const signatures = [];
	if (ext) {
		const targets = [...checksumEntries.map((entry) => entry.name), 'SHA256SUMS.linux.txt'];
		for (const target of targets) {
			const sigName = `${target}${ext}`;
			const sigInfo = hashFile(join(dir, sigName));
			signatures.push({
				target,
				signature: sigName,
				bytes: sigInfo.bytes,
				sha256: sigInfo.sha256
			});
		}
	}

	const manifest = {
		schema: STAGING_SCHEMA,
		version,
		sourceSha,
		baselineProtectedVersion: BASELINE_PROTECTED_VERSION,
		aboveProtectedBaseline: compareSemver(version, BASELINE_PROTECTED_VERSION) > 0,
		denoArm64Pin: DENO_ARM64_PIN,
		signed: signerKind !== 'none',
		signerKind,
		signerId: signerKind === 'none' ? null : signerId || signerKind,
		sumsFile: {
			name: 'SHA256SUMS.linux.txt',
			bytes: sumsInfo.bytes,
			sha256: sumsInfo.sha256
		},
		artifacts,
		signatures
	};

	const manifestPath = join(dir, 'linux-staging-manifest.json');
	writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
	return manifest;
}

/**
 * @param {{
 *   dir: string;
 *   requireSigned?: boolean;
 *   requireAboveBaseline?: boolean;
 *   expectedVersion?: string;
 *   expectedSourceSha?: string;
 *   expectedArm64Sha256?: string;
 *   expectedX64Sha256?: string;
 * }} options
 */
export function verifyStagingDirectory(options) {
	const {
		dir,
		requireSigned = false,
		requireAboveBaseline = false,
		expectedVersion = '',
		expectedSourceSha = '',
		expectedArm64Sha256 = '',
		expectedX64Sha256 = ''
	} = options;

	const manifestPath = join(dir, 'linux-staging-manifest.json');
	if (!existsSync(manifestPath)) {
		throw new Error(`Missing staging manifest: ${manifestPath}`);
	}
	const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
	if (manifest.schema !== STAGING_SCHEMA) {
		throw new Error(`Unexpected staging manifest schema: ${manifest.schema}`);
	}
	if (manifest.denoArm64Pin !== DENO_ARM64_PIN) {
		throw new Error(`Expected Deno ARM64 pin ${DENO_ARM64_PIN}, got ${manifest.denoArm64Pin}`);
	}
	if (!GIT_SHA_RE.test(String(manifest.sourceSha ?? ''))) {
		throw new Error(`Invalid sourceSha in staging manifest: ${manifest.sourceSha}`);
	}
	parseSemver(manifest.version);

	if (expectedVersion && manifest.version !== expectedVersion) {
		throw new Error(
			`Staged version mismatch: expected ${expectedVersion}, got ${manifest.version}`
		);
	}
	if (expectedSourceSha && manifest.sourceSha !== expectedSourceSha) {
		throw new Error(
			`Staged source SHA mismatch: expected ${expectedSourceSha}, got ${manifest.sourceSha}`
		);
	}
	if (requireAboveBaseline && compareSemver(manifest.version, BASELINE_PROTECTED_VERSION) <= 0) {
		throw new Error(
			`Staged version ${manifest.version} must be strictly greater than protected baseline ${BASELINE_PROTECTED_VERSION}`
		);
	}

	const { artifacts, checksumEntries, sumsText } = inspectTarballs(dir, manifest.version);
	for (const arch of /** @type {const} */ (['arm64', 'x64'])) {
		const recorded = manifest.artifacts?.[arch];
		const actual = artifacts[arch];
		if (!recorded) {
			throw new Error(`Staging manifest missing ${arch} artifact record`);
		}
		if (
			recorded.versioned !== actual.versioned ||
			recorded.stable !== actual.stable ||
			recorded.bytes !== actual.bytes ||
			recorded.sha256 !== actual.sha256
		) {
			throw new Error(`Staged ${arch} tarball bytes diverged from manifest`);
		}
	}

	const sumsPath = join(dir, 'SHA256SUMS.linux.txt');
	const actualSums = readFileSync(sumsPath, 'utf8');
	if (actualSums !== sumsText) {
		throw new Error('SHA256SUMS.linux.txt does not match exact staged Linux tarballs');
	}
	const sumsInfo = hashFile(sumsPath);
	if (
		manifest.sumsFile?.sha256 !== sumsInfo.sha256 ||
		manifest.sumsFile?.bytes !== sumsInfo.bytes
	) {
		throw new Error('SHA256SUMS.linux.txt digest/size diverged from staging manifest');
	}

	if (expectedArm64Sha256) {
		const norm = expectedArm64Sha256.trim().toLowerCase();
		if (!SHA256_HEX_RE.test(norm)) {
			throw new Error(`Invalid expected ARM64 SHA-256: ${expectedArm64Sha256}`);
		}
		if (artifacts.arm64.sha256 !== norm) {
			throw new Error(
				`Linux ARM64 tarball digest mismatch: expected ${norm}, got ${artifacts.arm64.sha256}`
			);
		}
	}
	if (expectedX64Sha256) {
		const norm = expectedX64Sha256.trim().toLowerCase();
		if (!SHA256_HEX_RE.test(norm)) {
			throw new Error(`Invalid expected x64 SHA-256: ${expectedX64Sha256}`);
		}
		if (artifacts.x64.sha256 !== norm) {
			throw new Error(
				`Linux x64 tarball digest mismatch: expected ${norm}, got ${artifacts.x64.sha256}`
			);
		}
	}

	if (!VALID_SIGNER_KINDS.has(manifest.signerKind)) {
		throw new Error(`Invalid signerKind in manifest: ${manifest.signerKind}`);
	}
	const expectSigned = Boolean(manifest.signed);
	if (expectSigned !== (manifest.signerKind !== 'none')) {
		throw new Error('Inconsistent signed flag and signerKind in staging manifest');
	}
	if (requireSigned && !expectSigned) {
		throw new Error(
			'Detached Linux signatures are required, but staged bundle is unsigned (signerKind=none)'
		);
	}

	if (expectSigned) {
		const ext = signatureExtension(manifest.signerKind);
		const requiredTargets = [...checksumEntries.map((entry) => entry.name), 'SHA256SUMS.linux.txt'];
		if (
			!Array.isArray(manifest.signatures) ||
			manifest.signatures.length !== requiredTargets.length
		) {
			throw new Error(
				`Expected ${requiredTargets.length} detached signature records, got ${manifest.signatures?.length ?? 0}`
			);
		}
		const byTarget = new Map(
			/** @type {Array<{ target: string; signature: string; bytes: number; sha256: string }>} */ (
				manifest.signatures
			).map((s) => /** @type {const} */ ([s.target, s]))
		);
		for (const target of requiredTargets) {
			const record = byTarget.get(target);
			if (!record || record.signature !== `${target}${ext}`) {
				throw new Error(`Missing detached signature record for ${target}`);
			}
			const sigInfo = hashFile(join(dir, record.signature));
			if (sigInfo.bytes !== record.bytes || sigInfo.sha256 !== record.sha256) {
				throw new Error(`Detached signature bytes diverged for ${record.signature}`);
			}
		}
	}

	return manifest;
}

/**
 * Verify a two-version upgrade/rollback qualification pair above 1.3.1.
 * @param {string} firstDir
 * @param {string} secondDir
 * @param {{ requireSigned?: boolean }} [options]
 */
export function verifyStagingPair(firstDir, secondDir, options = {}) {
	const { requireSigned = false } = options;
	const first = verifyStagingDirectory({
		dir: firstDir,
		requireSigned,
		requireAboveBaseline: true
	});
	const second = verifyStagingDirectory({
		dir: secondDir,
		requireSigned,
		requireAboveBaseline: true
	});
	if (compareSemver(second.version, first.version) <= 0) {
		throw new Error(
			`Second staged version (${second.version}) must be strictly greater than first staged version (${first.version})`
		);
	}
	if (first.artifacts.arm64.sha256 === second.artifacts.arm64.sha256) {
		throw new Error('Qualification pair must not reuse identical Linux ARM64 archive bytes');
	}
	if (first.artifacts.x64.sha256 === second.artifacts.x64.sha256) {
		throw new Error('Qualification pair must not reuse identical Linux x64 archive bytes');
	}
	return { first, second };
}

/** @param {string[]} argv */
function parseArgs(argv) {
	/** @type {Record<string, string | boolean>} */
	const flags = {};
	/** @type {string[]} */
	const positionals = [];
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!arg.startsWith('--')) {
			positionals.push(arg);
			continue;
		}
		const name = arg.slice(2);
		if (
			name === 'require-signed' ||
			name === 'require-above-baseline' ||
			name === 'write-sums' ||
			name === 'write-manifest' ||
			name === 'verify' ||
			name === 'verify-pair'
		) {
			flags[name] = true;
		} else {
			const value = argv[++i];
			if (value === undefined) {
				throw new Error(`Missing value for --${name}`);
			}
			flags[name] = value;
		}
	}
	return { flags, positionals };
}

if (import.meta.url === `file://${process.argv[1]}`) {
	try {
		const { flags, positionals } = parseArgs(process.argv.slice(2));
		if (flags['write-sums']) {
			const dir = positionals[0];
			if (!dir)
				throw new Error('Usage: verify-linux-staging.mjs --write-sums <dir> --version <ver>');
			const result = writeLinuxSums(dir, String(flags.version ?? ''));
			console.log(
				`linux-staging: wrote SHA256SUMS.linux.txt (arm64=${result.artifacts.arm64.sha256}, x64=${result.artifacts.x64.sha256})`
			);
		} else if (flags['write-manifest']) {
			const dir = positionals[0];
			if (!dir) {
				throw new Error(
					'Usage: verify-linux-staging.mjs --write-manifest <dir> --version <ver> --source-sha <sha>'
				);
			}
			const manifest = writeStagingManifest({
				dir,
				version: String(flags.version ?? ''),
				sourceSha: String(flags['source-sha'] ?? ''),
				signerKind: String(flags['signer-kind'] ?? 'none'),
				signerId: String(flags['signer-id'] ?? ''),
				requireSigned: Boolean(flags['require-signed']),
				requireAboveBaseline: Boolean(flags['require-above-baseline'])
			});
			console.log(
				`linux-staging: staged v${manifest.version} (signed=${manifest.signed}, signer=${manifest.signerKind}, arm64=${manifest.artifacts.arm64.sha256})`
			);
		} else if (flags.verify) {
			const dir = positionals[0];
			if (!dir) throw new Error('Usage: verify-linux-staging.mjs --verify <dir> [options]');
			const manifest = verifyStagingDirectory({
				dir,
				requireSigned: Boolean(flags['require-signed']),
				requireAboveBaseline: Boolean(flags['require-above-baseline']),
				expectedVersion: String(flags['expected-version'] ?? ''),
				expectedSourceSha: String(flags['expected-source-sha'] ?? ''),
				expectedArm64Sha256: String(flags['expected-arm64-sha256'] ?? ''),
				expectedX64Sha256: String(flags['expected-x64-sha256'] ?? '')
			});
			console.log(
				`linux-staging: verified v${manifest.version} (signed=${manifest.signed}, signer=${manifest.signerKind}, arm64=${manifest.artifacts.arm64.sha256}, x64=${manifest.artifacts.x64.sha256})`
			);
		} else if (flags['verify-pair']) {
			const [firstDir, secondDir] = positionals;
			if (!firstDir || !secondDir) {
				throw new Error(
					'Usage: verify-linux-staging.mjs --verify-pair <dirA> <dirB> [--require-signed]'
				);
			}
			const { first, second } = verifyStagingPair(firstDir, secondDir, {
				requireSigned: Boolean(flags['require-signed'])
			});
			console.log(
				`linux-staging: verified increasing pair v${first.version} -> v${second.version} above ${BASELINE_PROTECTED_VERSION} (signed=${first.signed && second.signed})`
			);
		} else {
			throw new Error('Specify one of --write-sums, --write-manifest, --verify, or --verify-pair');
		}
	} catch (err) {
		console.error(`linux-staging: ${err instanceof Error ? err.message : String(err)}`);
		process.exit(3);
	}
}
