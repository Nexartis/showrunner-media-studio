#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

// Stage and fail-closed verify exact Linux release archives, cryptographic
// detached signatures (GPG or Minisign), pinned SHA-256 digests, SLSA build
// provenance, and strictly increasing version pairs above the protected v1.3.1
// baseline.
import { spawnSync } from 'node:child_process';
import { createHash, createPublicKey, verify as cryptoVerify } from 'node:crypto';
import {
	chmodSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

export const STAGING_SCHEMA = 'showrunner-media-studio-linux-staging/v1';
export const BASELINE_PROTECTED_VERSION = '1.3.1';
export const DENO_ARM64_PIN = '2.9.9';
export const VALID_SIGNER_KINDS = new Set(['gpg', 'minisign']);
export const SLSA_PROVENANCE_PREDICATE = 'https://slsa.dev/provenance/v1';
export const RELEASE_WORKFLOW_PATH = '.github/workflows/release.yml';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const GIT_SHA_RE = /^[0-9a-f]{40}$/;
const RUN_ID_RE = /^[1-9][0-9]*$/;
const GPG_KEY_ID_RE = /^(?:0[xX])?([0-9a-fA-F]{16,40})$/;
const MINISIGN_KEY_ID_RE = /^(?:minisign:)?([0-9a-fA-F]{16})$/i;
const SEMVER_RE =
	/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?$/;
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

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

/** @param {string} version */
function assertAboveBaseline(version) {
	if (compareSemver(version, BASELINE_PROTECTED_VERSION) <= 0) {
		throw new Error(
			`Staged version ${version} must be strictly greater than protected baseline ${BASELINE_PROTECTED_VERSION}`
		);
	}
}

/** @param {unknown} name @param {string} label */
export function assertSafeFileName(name, label = 'file name') {
	if (typeof name !== 'string' || name.length === 0) {
		throw new Error(`Invalid ${label}: must be a non-empty string`);
	}
	if (
		name === '.' ||
		name === '..' ||
		name.includes('/') ||
		name.includes('\\') ||
		name.includes('\0') ||
		name.includes('..') ||
		basename(name) !== name
	) {
		throw new Error(`Unsafe ${label} (path traversal rejected): ${name}`);
	}
	return name;
}

/** @param {string} dir @param {string} fileName @param {string} [label] */
function safeResolveInDir(dir, fileName, label = 'file') {
	assertSafeFileName(fileName, label);
	const resolvedDir = resolve(dir);
	const resolvedPath = resolve(resolvedDir, fileName);
	if (dirname(resolvedPath) !== resolvedDir) {
		throw new Error(`Path escapes staging directory: ${fileName}`);
	}
	return resolvedPath;
}

/** @param {string} filePath */
function assertRegularNonSymlinkFile(filePath) {
	if (!existsSync(filePath)) {
		throw new Error(`Missing required file: ${filePath}`);
	}
	const stat = lstatSync(filePath);
	if (stat.isSymbolicLink()) {
		throw new Error(`Refusing symbolic link in staging path: ${filePath}`);
	}
	if (!stat.isFile() || stat.size <= 0) {
		throw new Error(`Expected non-empty regular file: ${filePath}`);
	}
	return stat;
}

/** @param {string} dir @param {string} fileName @param {string} [label] */
function hashRegularFileInDir(dir, fileName, label = 'file') {
	const filePath = safeResolveInDir(dir, fileName, label);
	const stat = assertRegularNonSymlinkFile(filePath);
	const buffer = readFileSync(filePath);
	const sha256 = createHash('sha256').update(buffer).digest('hex');
	return { path: filePath, bytes: stat.size, sha256, buffer };
}

/** @param {string} value @param {string} label */
function normalizeExpectedSha256(value, label) {
	if (typeof value !== 'string' || value.trim().length === 0) {
		throw new Error(`Missing required pinned ${label} SHA-256 digest`);
	}
	const norm = value.trim().toLowerCase();
	if (!SHA256_HEX_RE.test(norm)) {
		throw new Error(`Invalid pinned ${label} SHA-256 digest: ${value}`);
	}
	return norm;
}

/** @param {unknown} value @param {string} label */
function normalizeStagingRunId(value, label = 'stagingRunId') {
	if (value === undefined || value === null || String(value).trim() === '') {
		return null;
	}
	const norm = String(value).trim();
	if (!RUN_ID_RE.test(norm)) {
		throw new Error(`Invalid ${label}: expected positive integer run ID, got "${value}"`);
	}
	return norm;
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
	throw new Error(`Unsupported signer kind: ${signerKind} (expected gpg or minisign)`);
}

/**
 * Parse a Minisign public key (either single-line base64 or 2-line `.pub` text).
 * @param {string} input
 */
export function parseMinisignPublicKey(input) {
	const raw = String(input ?? '').trim();
	if (!raw) {
		throw new Error('Missing trusted Minisign public key');
	}
	const lines = raw
		.split(/\r?\n/)
		.map((l) => l.trim())
		.filter((l) => l.length > 0);
	let b64;
	if (lines.length === 1) {
		b64 = lines[0];
	} else if (lines.length === 2 && lines[0].startsWith('untrusted comment:')) {
		b64 = lines[1];
	} else {
		throw new Error('Malformed Minisign public key format');
	}
	const decoded = Buffer.from(b64, 'base64');
	if (decoded.length !== 42 || decoded.toString('base64') !== b64) {
		throw new Error('Malformed Minisign public key length or base64 encoding');
	}
	const alg = decoded.subarray(0, 2).toString('ascii');
	if (alg !== 'Ed') {
		throw new Error(`Unsupported Minisign public key algorithm: ${alg}`);
	}
	const keyId = Buffer.from(decoded.subarray(2, 10));
	const rawPubKey = Buffer.from(decoded.subarray(10, 42));
	const keyObject = createPublicKey({
		key: Buffer.concat([ED25519_SPKI_PREFIX, rawPubKey]),
		format: 'der',
		type: 'spki'
	});
	const keyIdHex = keyId.toString('hex').toUpperCase();
	return { keyId, keyIdHex, rawPubKey, keyObject };
}

/**
 * Cryptographically verify a Minisign detached signature against a trusted
 * Ed25519 public key (supports both prehashed `ED` BLAKE2b-512 and legacy `Ed`).
 * @param {{
 *   targetBuffer: Buffer;
 *   signatureText: string;
 *   minisignPublicKey: string;
 *   expectedSignerId?: string;
 *   targetName: string;
 * }} params
 */
export function verifyMinisignDetachedSignature({
	targetBuffer,
	signatureText,
	minisignPublicKey,
	expectedSignerId = '',
	targetName
}) {
	const pub = parseMinisignPublicKey(minisignPublicKey);
	if (expectedSignerId) {
		const m = MINISIGN_KEY_ID_RE.exec(expectedSignerId.trim());
		if (!m || m[1].toUpperCase() !== pub.keyIdHex) {
			throw new Error(
				`Minisign signer ID mismatch for ${targetName}: expected ${expectedSignerId}, trusted key is minisign:${pub.keyIdHex}`
			);
		}
	}

	const normalized = String(signatureText ?? '')
		.replace(/\r\n/g, '\n')
		.replace(/\n$/, '');
	const lines = normalized.split('\n');
	if (lines.length !== 4) {
		throw new Error(`Malformed Minisign signature for ${targetName}: expected 4 lines`);
	}
	if (!lines[0].startsWith('untrusted comment:')) {
		throw new Error(`Malformed Minisign signature for ${targetName}: missing untrusted comment`);
	}
	if (!lines[2].startsWith('trusted comment: ')) {
		throw new Error(`Malformed Minisign signature for ${targetName}: missing trusted comment`);
	}
	const sigBlock = Buffer.from(lines[1].trim(), 'base64');
	if (sigBlock.length !== 74 || sigBlock.toString('base64') !== lines[1].trim()) {
		throw new Error(`Malformed Minisign signature block for ${targetName}`);
	}
	const sigAlg = sigBlock.subarray(0, 2).toString('ascii');
	if (sigAlg !== 'ED' && sigAlg !== 'Ed') {
		throw new Error(`Unsupported Minisign signature algorithm "${sigAlg}" for ${targetName}`);
	}
	const sigKeyId = sigBlock.subarray(2, 10);
	if (Buffer.compare(sigKeyId, pub.keyId) !== 0) {
		throw new Error(
			`Minisign key ID mismatch for ${targetName}: signature key ${sigKeyId.toString('hex').toUpperCase()} does not match trusted key ${pub.keyIdHex}`
		);
	}
	const sigBytes = sigBlock.subarray(10, 74);
	const globalSig = Buffer.from(lines[3].trim(), 'base64');
	if (globalSig.length !== 64 || globalSig.toString('base64') !== lines[3].trim()) {
		throw new Error(`Malformed Minisign global signature for ${targetName}`);
	}

	const message =
		sigAlg === 'ED' ? createHash('blake2b512').update(targetBuffer).digest() : targetBuffer;
	if (!cryptoVerify(null, message, pub.keyObject, sigBytes)) {
		throw new Error(`Cryptographic Minisign signature verification failed for ${targetName}`);
	}

	const trustedCommentBody = lines[2].slice('trusted comment: '.length);
	const globalPayload = Buffer.concat([sigBytes, Buffer.from(trustedCommentBody, 'utf8')]);
	if (!cryptoVerify(null, globalPayload, pub.keyObject, globalSig)) {
		throw new Error(`Cryptographic Minisign trusted-comment verification failed for ${targetName}`);
	}

	return { signerKind: 'minisign', signerId: `minisign:${pub.keyIdHex}` };
}

/**
 * Load trusted GPG public key material from inline text or a non-symlink file.
 * @param {{ gpgPublicKey?: string; gpgPublicKeyPath?: string }} options
 */
function resolveGpgPublicKeyMaterial(options) {
	if (typeof options.gpgPublicKey === 'string' && options.gpgPublicKey.trim().length > 0) {
		return options.gpgPublicKey;
	}
	if (typeof options.gpgPublicKeyPath === 'string' && options.gpgPublicKeyPath.trim().length > 0) {
		const keyPath = resolve(options.gpgPublicKeyPath.trim());
		assertRegularNonSymlinkFile(keyPath);
		return readFileSync(keyPath, 'utf8');
	}
	throw new Error(
		'Missing trusted GPG public key (--gpg-public-key) required for fail-closed detached signature verification'
	);
}

/**
 * Load trusted Minisign public key material from inline text or a non-symlink file.
 * @param {{ minisignPublicKey?: string; minisignPublicKeyPath?: string }} options
 */
function resolveMinisignPublicKeyMaterial(options) {
	if (
		typeof options.minisignPublicKey === 'string' &&
		options.minisignPublicKey.trim().length > 0
	) {
		const raw = options.minisignPublicKey.trim();
		if (
			!raw.includes('\n') &&
			!raw.startsWith('untrusted comment:') &&
			existsSync(raw) &&
			!raw.startsWith('RW')
		) {
			const keyPath = resolve(raw);
			assertRegularNonSymlinkFile(keyPath);
			return readFileSync(keyPath, 'utf8');
		}
		return raw;
	}
	if (
		typeof options.minisignPublicKeyPath === 'string' &&
		options.minisignPublicKeyPath.trim().length > 0
	) {
		const keyPath = resolve(options.minisignPublicKeyPath.trim());
		assertRegularNonSymlinkFile(keyPath);
		return readFileSync(keyPath, 'utf8');
	}
	throw new Error(
		'Missing trusted Minisign public key (--minisign-public-key) required for fail-closed detached signature verification'
	);
}

/**
 * Normalize a GPG signer key ID / fingerprint (minimum 64-bit / 16 hex chars).
 * @param {string} value
 */
function normalizeGpgSignerId(value) {
	const match = GPG_KEY_ID_RE.exec(String(value ?? '').trim());
	if (!match) {
		throw new Error(
			`Invalid GPG signer ID "${value}": require at least a 16-hex key ID or 40-hex fingerprint`
		);
	}
	return match[1].toUpperCase();
}

/**
 * Verify a batch of GPG armored detached signatures in a fresh, isolated
 * GNUPGHOME containing ONLY the trusted public key.
 * @param {{
 *   entries: Array<{ targetName: string; targetPath: string; sigPath: string; sigText: string }>;
 *   gpgPublicKeyMaterial: string;
 *   expectedSignerId?: string;
 * }} params
 */
function verifyGpgDetachedSignatures({ entries, gpgPublicKeyMaterial, expectedSignerId = '' }) {
	const normalizedExpected = expectedSignerId ? normalizeGpgSignerId(expectedSignerId) : '';
	const gpgTmpBase = process.platform === 'darwin' ? '/tmp' : tmpdir();
	const workDir = mkdtempSync(join(gpgTmpBase, 'lsg-'));
	try {
		chmodSync(workDir, 0o700);
		const gnupgHome = join(workDir, 'h');
		mkdirSync(gnupgHome, { mode: 0o700 });
		chmodSync(gnupgHome, 0o700);
		const pubKeyFile = join(workDir, 'trusted-public-key.asc');
		writeFileSync(pubKeyFile, gpgPublicKeyMaterial, { mode: 0o600 });

		const gpgEnv = {
			...process.env,
			GNUPGHOME: gnupgHome,
			LC_ALL: 'C'
		};

		const initDir = spawnSync('gpg', ['--batch', '--status-fd', '1', '--import', pubKeyFile], {
			env: gpgEnv,
			encoding: 'utf8'
		});
		if (initDir.error) {
			throw new Error(`Failed to invoke gpg for signature verification: ${initDir.error.message}`);
		}
		if (initDir.status !== 0) {
			throw new Error(
				`Failed to import trusted GPG public key (exit ${initDir.status}): ${initDir.stderr?.trim() || initDir.stdout?.trim()}`
			);
		}

		// Refuse if secret keys were supplied instead of a public key bundle.
		const secList = spawnSync('gpg', ['--batch', '--with-colons', '--list-secret-keys'], {
			env: gpgEnv,
			encoding: 'utf8'
		});
		if (secList.status === 0 && /^sec:/m.test(secList.stdout ?? '')) {
			throw new Error('Refusing secret key material where a trusted GPG public key is required');
		}

		const keyList = spawnSync('gpg', ['--batch', '--with-colons', '--list-keys'], {
			env: gpgEnv,
			encoding: 'utf8'
		});
		if (keyList.status !== 0) {
			throw new Error('Failed to inspect imported trusted GPG public keys');
		}

		/** @type {Set<string>} */
		const trustedPrimaryFprs = new Set();
		/** @type {Set<string>} */
		const trustedAllFprs = new Set();
		let currentRecord = '';
		for (const line of (keyList.stdout ?? '').split(/\r?\n/)) {
			const cols = line.split(':');
			if (cols[0] === 'pub' || cols[0] === 'sub') {
				currentRecord = cols[0];
			} else if (cols[0] === 'fpr' && /^[0-9A-Fa-f]{40}$/.test(cols[9] ?? '')) {
				const fpr = cols[9].toUpperCase();
				trustedAllFprs.add(fpr);
				if (currentRecord === 'pub') {
					trustedPrimaryFprs.add(fpr);
					currentRecord = '';
				}
			}
		}
		if (trustedPrimaryFprs.size === 0) {
			throw new Error('Trusted GPG public key import yielded zero valid public key fingerprints');
		}

		let verifiedPrimaryFpr = '';
		for (const entry of entries) {
			if (!entry.sigText.trimStart().startsWith('-----BEGIN PGP SIGNATURE-----')) {
				throw new Error(
					`Detached GPG signature for ${entry.targetName} must be an ASCII-armored PGP SIGNATURE block`
				);
			}
			const res = spawnSync(
				'gpg',
				['--batch', '--status-fd', '1', '--verify', '--', entry.sigPath, entry.targetPath],
				{ env: gpgEnv, encoding: 'utf8' }
			);
			const statusLines = (res.stdout ?? '')
				.split(/\r?\n/)
				.filter((l) => l.startsWith('[GNUPG:] '))
				.map((l) => l.slice('[GNUPG:] '.length).trim());

			const badTokens = statusLines.filter((l) =>
				/^(BADSIG|ERRSIG|EXPSIG|EXPKEYSIG|REVKEYSIG|NO_PUBKEY)\b/.test(l)
			);
			if (res.status !== 0 || badTokens.length > 0) {
				throw new Error(
					`Cryptographic GPG signature verification failed for ${entry.targetName}: ${badTokens.join('; ') || res.stderr?.trim() || `exit ${res.status}`}`
				);
			}

			const newsigLines = statusLines.filter((l) => l === 'NEWSIG' || l.startsWith('NEWSIG '));
			const goodsigLines = statusLines.filter((l) => l.startsWith('GOODSIG '));
			const validsigLines = statusLines.filter((l) => l.startsWith('VALIDSIG '));
			if (newsigLines.length !== 1 || goodsigLines.length !== 1 || validsigLines.length !== 1) {
				throw new Error(
					`Unexpected GPG signature packet count for ${entry.targetName} (newsig=${newsigLines.length}, goodsig=${goodsigLines.length}, validsig=${validsigLines.length})`
				);
			}

			const tokens = validsigLines[0].split(/\s+/).slice(1);
			const signingFpr = (tokens[0] ?? '').toUpperCase();
			const primaryFpr = (tokens[9] ?? tokens[0] ?? '').toUpperCase();
			if (!/^[0-9A-F]{40}$/.test(signingFpr) || !/^[0-9A-F]{40}$/.test(primaryFpr)) {
				throw new Error(`GPG VALIDSIG missing valid 40-hex fingerprints for ${entry.targetName}`);
			}
			if (!trustedPrimaryFprs.has(primaryFpr) || !trustedAllFprs.has(signingFpr)) {
				throw new Error(
					`GPG signature for ${entry.targetName} was not produced by the trusted public key`
				);
			}
			if (
				normalizedExpected &&
				!primaryFpr.endsWith(normalizedExpected) &&
				!signingFpr.endsWith(normalizedExpected)
			) {
				throw new Error(
					`GPG signer key mismatch for ${entry.targetName}: expected ${normalizedExpected}, got primary=${primaryFpr} signing=${signingFpr}`
				);
			}
			if (!verifiedPrimaryFpr) {
				verifiedPrimaryFpr = primaryFpr;
			} else if (verifiedPrimaryFpr !== primaryFpr) {
				throw new Error(
					`Inconsistent GPG signing keys across staged artifacts (${verifiedPrimaryFpr} vs ${primaryFpr})`
				);
			}
		}

		return { signerKind: 'gpg', signerId: verifiedPrimaryFpr };
	} finally {
		rmSync(workDir, { recursive: true, force: true });
	}
}

/**
 * Verify SLSA build provenance for staged files via `gh attestation verify`
 * (or an injected verifier function for unit testing).
 * @param {{
 *   dir: string;
 *   fileNames: string[];
 *   repo: string;
 *   signerWorkflow?: string;
 *   sourceDigest?: string;
 *   bundlePath?: string;
 *   denySelfHostedRunners?: boolean;
 *   verifier?: (cmd: { filePath: string; fileName: string; args: string[] }) => void;
 * }} options
 */
export function verifyProvenanceAttestations(options) {
	const {
		dir,
		fileNames,
		repo,
		signerWorkflow = `${repo}/${RELEASE_WORKFLOW_PATH}`,
		sourceDigest = '',
		bundlePath = '',
		denySelfHostedRunners = true,
		verifier
	} = options;

	if (!repo || !/^[^/\s]+\/[^/\s]+$/.test(repo.trim())) {
		throw new Error(`Invalid provenance repository "${repo}": expected owner/repo`);
	}
	if (sourceDigest && !GIT_SHA_RE.test(sourceDigest)) {
		throw new Error(`Invalid provenance source digest: ${sourceDigest}`);
	}

	for (const fileName of fileNames) {
		const filePath = safeResolveInDir(dir, fileName, 'provenance subject');
		assertRegularNonSymlinkFile(filePath);
		const args = [
			'attestation',
			'verify',
			filePath,
			'--repo',
			repo.trim(),
			'--signer-workflow',
			signerWorkflow.trim(),
			'--predicate-type',
			SLSA_PROVENANCE_PREDICATE
		];
		if (sourceDigest) {
			args.push('--source-digest', sourceDigest);
		}
		if (denySelfHostedRunners) {
			args.push('--deny-self-hosted-runners');
		}
		if (bundlePath) {
			const resolvedBundle = resolve(bundlePath);
			assertRegularNonSymlinkFile(resolvedBundle);
			args.push('--bundle', resolvedBundle);
		}

		if (typeof verifier === 'function') {
			verifier({ filePath, fileName, args });
			continue;
		}

		const res = spawnSync('gh', args, { encoding: 'utf8' });
		if (res.error) {
			throw new Error(
				`Failed to invoke gh attestation verify for ${fileName}: ${res.error.message}`
			);
		}
		if (res.status !== 0) {
			throw new Error(
				`SLSA provenance attestation verification failed for ${fileName} (exit ${res.status}): ${res.stderr?.trim() || res.stdout?.trim()}`
			);
		}
	}
}

/** @param {string} dir @param {string} version */
export function inspectTarballs(dir, version) {
	const pairs = expectedTarballs(version);
	/** @type {Record<string, { versioned: string; stable: string; bytes: number; sha256: string }>} */
	const artifacts = {};
	/** @type {Array<{ name: string; sha256: string; bytes: number; path: string; buffer: Buffer }>} */
	const checksumEntries = [];

	for (const pair of pairs) {
		const stableInfo = hashRegularFileInDir(dir, pair.stable, `${pair.arch} stable tarball`);
		const versionedInfo = hashRegularFileInDir(
			dir,
			pair.versioned,
			`${pair.arch} versioned tarball`
		);

		if (
			stableInfo.bytes !== versionedInfo.bytes ||
			stableInfo.sha256 !== versionedInfo.sha256 ||
			Buffer.compare(stableInfo.buffer, versionedInfo.buffer) !== 0
		) {
			throw new Error(
				`Byte mismatch between stable (${pair.stable}) and versioned (${pair.versioned}) Linux ${pair.arch} tarballs`
			);
		}

		for (const [fileName, fileInfo] of /** @type {const} */ ([
			[pair.stable, stableInfo],
			[pair.versioned, versionedInfo]
		])) {
			const sidecarName = `${fileName}.sha256`;
			const sidecarInfo = hashRegularFileInDir(dir, sidecarName, 'checksum sidecar');
			const sidecarText = sidecarInfo.buffer.toString('utf8').trim();
			const expectedLine = `${stableInfo.sha256}  ${fileName}`;
			if (sidecarText !== expectedLine) {
				throw new Error(
					`Checksum sidecar mismatch for ${fileName}: expected "${expectedLine}", got "${sidecarText}"`
				);
			}
			checksumEntries.push({
				name: fileName,
				sha256: stableInfo.sha256,
				bytes: stableInfo.bytes,
				path: fileInfo.path,
				buffer: fileInfo.buffer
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
	const sumsPath = safeResolveInDir(dir, 'SHA256SUMS.linux.txt', 'checksums file');
	if (existsSync(sumsPath) && lstatSync(sumsPath).isSymbolicLink()) {
		throw new Error(`Refusing symbolic link at ${sumsPath}`);
	}
	writeFileSync(sumsPath, sumsText, 'utf8');
	return { sumsPath, sumsText, artifacts };
}

/**
 * Cryptographically verify detached signatures for all 5 required targets.
 * @param {{
 *   dir: string;
 *   signerKind: string;
 *   expectedSignerId?: string;
 *   targets: Array<{ name: string; path: string; buffer: Buffer }>;
 *   gpgPublicKey?: string;
 *   gpgPublicKeyPath?: string;
 *   minisignPublicKey?: string;
 *   minisignPublicKeyPath?: string;
 * }} params
 */
function verifyAllDetachedSignatures(params) {
	const {
		dir,
		signerKind,
		expectedSignerId = '',
		targets,
		gpgPublicKey,
		gpgPublicKeyPath,
		minisignPublicKey,
		minisignPublicKeyPath
	} = params;

	if (!VALID_SIGNER_KINDS.has(signerKind)) {
		throw new Error(
			`Linux detached signing is mandatory; unsupported signerKind "${signerKind}" (must be gpg or minisign)`
		);
	}
	const ext = signatureExtension(signerKind);

	/** @type {Array<{ target: string; signature: string; bytes: number; sha256: string; path: string; text: string; targetPath: string; targetBuffer: Buffer }>} */
	const sigRecords = [];
	for (const target of targets) {
		const sigName = `${target.name}${ext}`;
		const sigInfo = hashRegularFileInDir(dir, sigName, `detached signature for ${target.name}`);
		sigRecords.push({
			target: target.name,
			signature: sigName,
			bytes: sigInfo.bytes,
			sha256: sigInfo.sha256,
			path: sigInfo.path,
			text: sigInfo.buffer.toString('utf8'),
			targetPath: target.path,
			targetBuffer: target.buffer
		});
	}

	let verifiedSignerId = '';
	if (signerKind === 'gpg') {
		const gpgPublicKeyMaterial = resolveGpgPublicKeyMaterial({ gpgPublicKey, gpgPublicKeyPath });
		const verified = verifyGpgDetachedSignatures({
			entries: sigRecords.map((r) => ({
				targetName: r.target,
				targetPath: r.targetPath,
				sigPath: r.path,
				sigText: r.text
			})),
			gpgPublicKeyMaterial,
			expectedSignerId
		});
		verifiedSignerId = verified.signerId;
	} else {
		const minisignKeyMaterial = resolveMinisignPublicKeyMaterial({
			minisignPublicKey,
			minisignPublicKeyPath
		});
		for (const r of sigRecords) {
			const verified = verifyMinisignDetachedSignature({
				targetBuffer: r.targetBuffer,
				signatureText: r.text,
				minisignPublicKey: minisignKeyMaterial,
				expectedSignerId,
				targetName: r.target
			});
			verifiedSignerId = verified.signerId;
		}
	}

	return {
		signerId: verifiedSignerId,
		signatures: sigRecords.map(({ target, signature, bytes, sha256 }) => ({
			target,
			signature,
			bytes,
			sha256
		}))
	};
}

/**
 * Write a fail-closed Linux staging manifest ONLY after verifying version > 1.3.1,
 * exact archive & sidecar checksums, and real cryptographic detached signatures
 * against the trusted public key.
 *
 * @param {{
 *   dir: string;
 *   version: string;
 *   sourceSha: string;
 *   signerKind: string;
 *   signerId?: string;
 *   stagingRunId?: string | number | null;
 *   gpgPublicKey?: string;
 *   gpgPublicKeyPath?: string;
 *   minisignPublicKey?: string;
 *   minisignPublicKeyPath?: string;
 * }} options
 */
export function writeStagingManifest(options) {
	const {
		dir,
		version,
		sourceSha,
		signerKind,
		signerId = '',
		stagingRunId = null,
		gpgPublicKey,
		gpgPublicKeyPath,
		minisignPublicKey,
		minisignPublicKeyPath
	} = options;

	parseSemver(version);
	assertAboveBaseline(version);
	if (!GIT_SHA_RE.test(sourceSha)) {
		throw new Error(`Invalid 40-char git source SHA: ${sourceSha}`);
	}
	if (!VALID_SIGNER_KINDS.has(signerKind)) {
		throw new Error(
			`Linux detached signing is mandatory; unsupported signerKind "${signerKind}" (must be gpg or minisign)`
		);
	}
	const normalizedRunId = normalizeStagingRunId(stagingRunId);

	const { artifacts, checksumEntries, sumsText } = inspectTarballs(dir, version);
	const sumsPath = safeResolveInDir(dir, 'SHA256SUMS.linux.txt', 'checksums file');
	if (existsSync(sumsPath)) {
		const existingSums = hashRegularFileInDir(dir, 'SHA256SUMS.linux.txt', 'checksums file');
		if (existingSums.buffer.toString('utf8') !== sumsText) {
			throw new Error('Existing SHA256SUMS.linux.txt does not match exact staged Linux tarballs');
		}
	} else {
		writeFileSync(sumsPath, sumsText, 'utf8');
	}
	const sumsInfo = hashRegularFileInDir(dir, 'SHA256SUMS.linux.txt', 'checksums file');

	const targets = [
		...checksumEntries.map((entry) => ({
			name: entry.name,
			path: entry.path,
			buffer: entry.buffer
		})),
		{
			name: 'SHA256SUMS.linux.txt',
			path: sumsInfo.path,
			buffer: sumsInfo.buffer
		}
	];

	const verified = verifyAllDetachedSignatures({
		dir,
		signerKind,
		expectedSignerId: signerId,
		targets,
		gpgPublicKey,
		gpgPublicKeyPath,
		minisignPublicKey,
		minisignPublicKeyPath
	});

	const manifest = {
		schema: STAGING_SCHEMA,
		version,
		sourceSha,
		stagingRunId: normalizedRunId,
		baselineProtectedVersion: BASELINE_PROTECTED_VERSION,
		aboveProtectedBaseline: true,
		denoArm64Pin: DENO_ARM64_PIN,
		signed: true,
		signerKind,
		signerId: verified.signerId,
		provenance: {
			predicateType: SLSA_PROVENANCE_PREDICATE,
			workflow: RELEASE_WORKFLOW_PATH
		},
		sumsFile: {
			name: 'SHA256SUMS.linux.txt',
			bytes: sumsInfo.bytes,
			sha256: sumsInfo.sha256
		},
		artifacts,
		signatures: verified.signatures
	};

	const manifestPath = safeResolveInDir(dir, 'linux-staging-manifest.json', 'staging manifest');
	if (existsSync(manifestPath) && lstatSync(manifestPath).isSymbolicLink()) {
		throw new Error(`Refusing symbolic link at ${manifestPath}`);
	}
	writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n', 'utf8');
	return manifest;
}

/**
 * Fail-closed verification of a staged Linux release directory:
 * - Rejects symlinks, path traversal, and unexpected extra files in `dir`
 * - Enforces version strictly > 1.3.1, Deno ARM64 pin 2.9.9, valid manifest & source SHA
 * - Requires BOTH pinned `expectedArm64Sha256` and `expectedX64Sha256`
 * - Requires mandatory detached signatures and cryptographically verifies all 5
 *   signatures against the trusted GPG or Minisign public key
 * - Optionally (and unconditionally on promotion) verifies SLSA build provenance
 *
 * @param {{
 *   dir: string;
 *   expectedVersion?: string;
 *   expectedSourceSha?: string;
 *   expectedStagingRunId?: string | number;
 *   expectedSignerId?: string;
 *   expectedArm64Sha256: string;
 *   expectedX64Sha256: string;
 *   gpgPublicKey?: string;
 *   gpgPublicKeyPath?: string;
 *   minisignPublicKey?: string;
 *   minisignPublicKeyPath?: string;
 *   provenance?: {
 *     repo: string;
 *     signerWorkflow?: string;
 *     sourceDigest?: string;
 *     bundlePath?: string;
 *     denySelfHostedRunners?: boolean;
 *     verifier?: (cmd: { filePath: string; fileName: string; args: string[] }) => void;
 *   };
 * }} options
 */
export function verifyStagingDirectory(options) {
	const {
		dir,
		expectedVersion = '',
		expectedSourceSha = '',
		expectedStagingRunId = '',
		expectedSignerId = '',
		expectedArm64Sha256 = '',
		expectedX64Sha256 = '',
		gpgPublicKey,
		gpgPublicKeyPath,
		minisignPublicKey,
		minisignPublicKeyPath,
		provenance
	} = options;

	if (!existsSync(dir) || lstatSync(dir).isSymbolicLink() || !lstatSync(dir).isDirectory()) {
		throw new Error(`Invalid staging directory: ${dir}`);
	}

	const normExpectedArm64 = normalizeExpectedSha256(expectedArm64Sha256, 'Linux ARM64');
	const normExpectedX64 = normalizeExpectedSha256(expectedX64Sha256, 'Linux x64');
	const normExpectedRunId = normalizeStagingRunId(expectedStagingRunId, 'expectedStagingRunId');

	const manifestInfo = hashRegularFileInDir(dir, 'linux-staging-manifest.json', 'staging manifest');
	let manifest;
	try {
		manifest = JSON.parse(manifestInfo.buffer.toString('utf8'));
	} catch (err) {
		throw new Error(
			`Malformed JSON in linux-staging-manifest.json: ${err instanceof Error ? err.message : String(err)}`,
			{ cause: err }
		);
	}
	if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
		throw new Error('Staging manifest must be a JSON object');
	}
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
	assertAboveBaseline(manifest.version);
	if (manifest.aboveProtectedBaseline !== true) {
		throw new Error('Staging manifest must assert aboveProtectedBaseline=true');
	}
	if (manifest.baselineProtectedVersion !== BASELINE_PROTECTED_VERSION) {
		throw new Error(
			`Unexpected baselineProtectedVersion in manifest: ${manifest.baselineProtectedVersion}`
		);
	}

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
	const manifestRunId = normalizeStagingRunId(manifest.stagingRunId, 'manifest.stagingRunId');
	if (normExpectedRunId && manifestRunId !== normExpectedRunId) {
		throw new Error(
			`Staged run ID mismatch: expected ${normExpectedRunId}, got ${manifestRunId ?? 'none'}`
		);
	}

	if (
		typeof manifest.provenance !== 'object' ||
		manifest.provenance === null ||
		manifest.provenance.predicateType !== SLSA_PROVENANCE_PREDICATE ||
		manifest.provenance.workflow !== RELEASE_WORKFLOW_PATH
	) {
		throw new Error('Missing or invalid provenance metadata in staging manifest');
	}

	if (manifest.signed !== true || !VALID_SIGNER_KINDS.has(manifest.signerKind)) {
		throw new Error(
			`Detached Linux signatures are mandatory, but manifest has signed=${manifest.signed} signerKind=${manifest.signerKind}`
		);
	}
	if (typeof manifest.signerId !== 'string' || manifest.signerId.trim().length === 0) {
		throw new Error('Staging manifest missing non-empty signerId');
	}

	const { artifacts, checksumEntries, sumsText } = inspectTarballs(dir, manifest.version);
	for (const arch of /** @type {const} */ (['arm64', 'x64'])) {
		const recorded = manifest.artifacts?.[arch];
		const actual = artifacts[arch];
		if (!recorded || typeof recorded !== 'object') {
			throw new Error(`Staging manifest missing ${arch} artifact record`);
		}
		assertSafeFileName(recorded.versioned, `${arch} versioned artifact`);
		assertSafeFileName(recorded.stable, `${arch} stable artifact`);
		if (
			recorded.versioned !== actual.versioned ||
			recorded.stable !== actual.stable ||
			recorded.bytes !== actual.bytes ||
			recorded.sha256 !== actual.sha256
		) {
			throw new Error(`Staged ${arch} tarball bytes or metadata diverged from manifest`);
		}
	}

	if (artifacts.arm64.sha256 !== normExpectedArm64) {
		throw new Error(
			`Linux ARM64 tarball digest mismatch: expected ${normExpectedArm64}, got ${artifacts.arm64.sha256}`
		);
	}
	if (artifacts.x64.sha256 !== normExpectedX64) {
		throw new Error(
			`Linux x64 tarball digest mismatch: expected ${normExpectedX64}, got ${artifacts.x64.sha256}`
		);
	}

	if (!manifest.sumsFile || manifest.sumsFile.name !== 'SHA256SUMS.linux.txt') {
		throw new Error(`Invalid sumsFile name in staging manifest: ${manifest.sumsFile?.name}`);
	}
	const sumsInfo = hashRegularFileInDir(dir, 'SHA256SUMS.linux.txt', 'checksums file');
	if (sumsInfo.buffer.toString('utf8') !== sumsText) {
		throw new Error('SHA256SUMS.linux.txt does not match exact staged Linux tarballs');
	}
	if (manifest.sumsFile.sha256 !== sumsInfo.sha256 || manifest.sumsFile.bytes !== sumsInfo.bytes) {
		throw new Error('SHA256SUMS.linux.txt digest/size diverged from staging manifest');
	}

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
	/** @type {Map<string, { target: string; signature: string; bytes: number; sha256: string }>} */
	const byTarget = new Map();
	for (const record of manifest.signatures) {
		if (!record || typeof record !== 'object') {
			throw new Error('Malformed signature entry in staging manifest');
		}
		assertSafeFileName(record.target, 'signature target');
		assertSafeFileName(record.signature, 'signature file');
		if (byTarget.has(record.target)) {
			throw new Error(`Duplicate detached signature record for ${record.target}`);
		}
		byTarget.set(record.target, record);
	}

	for (const target of requiredTargets) {
		const record = byTarget.get(target);
		if (!record || record.signature !== `${target}${ext}`) {
			throw new Error(`Missing or mismatched detached signature record for ${target}`);
		}
		const sigInfo = hashRegularFileInDir(dir, record.signature, `detached signature for ${target}`);
		if (sigInfo.bytes !== record.bytes || sigInfo.sha256 !== record.sha256) {
			throw new Error(`Detached signature bytes diverged for ${record.signature}`);
		}
	}

	// Reject any unexpected or smuggled files / subdirectories / symlinks inside dir.
	const allowedFiles = new Set([
		'linux-staging-manifest.json',
		'SHA256SUMS.linux.txt',
		...checksumEntries.map((entry) => entry.name),
		...checksumEntries.map((entry) => `${entry.name}.sha256`),
		...requiredTargets.map((target) => `${target}${ext}`)
	]);
	for (const entryName of readdirSync(dir)) {
		if (!allowedFiles.has(entryName)) {
			throw new Error(`Unexpected file in Linux staging directory: ${entryName}`);
		}
	}

	// Real cryptographic detached signature verification against the trusted public key.
	const targets = [
		...checksumEntries.map((entry) => ({
			name: entry.name,
			path: entry.path,
			buffer: entry.buffer
		})),
		{
			name: 'SHA256SUMS.linux.txt',
			path: sumsInfo.path,
			buffer: sumsInfo.buffer
		}
	];

	const verifiedCrypto = verifyAllDetachedSignatures({
		dir,
		signerKind: manifest.signerKind,
		expectedSignerId: expectedSignerId || manifest.signerId,
		targets,
		gpgPublicKey,
		gpgPublicKeyPath,
		minisignPublicKey,
		minisignPublicKeyPath
	});
	// Also enforce manifest.signerId matches verified key when expectedSignerId was explicitly passed.
	if (expectedSignerId) {
		if (manifest.signerKind === 'gpg') {
			const normManifestId = normalizeGpgSignerId(manifest.signerId);
			if (!verifiedCrypto.signerId.endsWith(normManifestId)) {
				throw new Error(
					`Manifest signerId ${manifest.signerId} does not match verified GPG key ${verifiedCrypto.signerId}`
				);
			}
		} else if (manifest.signerId.toUpperCase() !== verifiedCrypto.signerId.toUpperCase()) {
			throw new Error(
				`Manifest signerId ${manifest.signerId} does not match verified Minisign key ${verifiedCrypto.signerId}`
			);
		}
	}

	// Optional or promotion-enforced SLSA provenance verification over exact staged bytes.
	if (provenance) {
		const provenanceSubjects = [
			...checksumEntries.map((entry) => entry.name),
			'SHA256SUMS.linux.txt',
			...requiredTargets.map((target) => `${target}${ext}`),
			'linux-staging-manifest.json'
		];
		verifyProvenanceAttestations({
			dir,
			fileNames: provenanceSubjects,
			repo: provenance.repo,
			signerWorkflow: provenance.signerWorkflow,
			sourceDigest: provenance.sourceDigest ?? manifest.sourceSha,
			bundlePath: provenance.bundlePath,
			denySelfHostedRunners: provenance.denySelfHostedRunners ?? true,
			verifier: provenance.verifier
		});
	}

	return manifest;
}

/**
 * Verify a two-version upgrade/rollback qualification pair strictly above 1.3.1
 * with mandatory cryptographic detached signatures and pinned digests for both
 * versions.
 *
 * @param {string} firstDir
 * @param {string} secondDir
 * @param {{
 *   firstExpectedArm64Sha256: string;
 *   firstExpectedX64Sha256: string;
 *   secondExpectedArm64Sha256: string;
 *   secondExpectedX64Sha256: string;
 *   gpgPublicKey?: string;
 *   gpgPublicKeyPath?: string;
 *   minisignPublicKey?: string;
 *   minisignPublicKeyPath?: string;
 *   provenance?: {
 *     repo: string;
 *     signerWorkflow?: string;
 *     bundlePath?: string;
 *     denySelfHostedRunners?: boolean;
 *     verifier?: (cmd: { filePath: string; fileName: string; args: string[] }) => void;
 *   };
 * }} options
 */
export function verifyStagingPair(firstDir, secondDir, options) {
	if (!options || typeof options !== 'object') {
		throw new Error(
			'verifyStagingPair requires pinned ARM64/x64 SHA-256 digests and trusted signing public key(s)'
		);
	}
	const first = verifyStagingDirectory({
		dir: firstDir,
		expectedArm64Sha256: options.firstExpectedArm64Sha256,
		expectedX64Sha256: options.firstExpectedX64Sha256,
		gpgPublicKey: options.gpgPublicKey,
		gpgPublicKeyPath: options.gpgPublicKeyPath,
		minisignPublicKey: options.minisignPublicKey,
		minisignPublicKeyPath: options.minisignPublicKeyPath,
		provenance: options.provenance
	});
	const second = verifyStagingDirectory({
		dir: secondDir,
		expectedArm64Sha256: options.secondExpectedArm64Sha256,
		expectedX64Sha256: options.secondExpectedX64Sha256,
		gpgPublicKey: options.gpgPublicKey,
		gpgPublicKeyPath: options.gpgPublicKeyPath,
		minisignPublicKey: options.minisignPublicKey,
		minisignPublicKeyPath: options.minisignPublicKeyPath,
		provenance: options.provenance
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
	const booleanFlags = new Set([
		'write-sums',
		'write-manifest',
		'verify',
		'verify-pair',
		'verify-provenance'
	]);
	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		if (!arg.startsWith('--')) {
			positionals.push(arg);
			continue;
		}
		const name = arg.slice(2);
		if (booleanFlags.has(name)) {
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
		const provenance = flags['verify-provenance']
			? {
					repo: String(flags['provenance-repo'] ?? ''),
					signerWorkflow: flags['provenance-signer-workflow']
						? String(flags['provenance-signer-workflow'])
						: undefined,
					bundlePath: flags['provenance-bundle'] ? String(flags['provenance-bundle']) : undefined
				}
			: undefined;

		if (flags['write-sums']) {
			const dir = positionals[0];
			if (!dir) {
				throw new Error('Usage: verify-linux-staging.mjs --write-sums <dir> --version <ver>');
			}
			const result = writeLinuxSums(dir, String(flags.version ?? ''));
			console.log(
				`linux-staging: wrote SHA256SUMS.linux.txt (arm64=${result.artifacts.arm64.sha256}, x64=${result.artifacts.x64.sha256})`
			);
		} else if (flags['write-manifest']) {
			const dir = positionals[0];
			if (!dir) {
				throw new Error(
					'Usage: verify-linux-staging.mjs --write-manifest <dir> --version <ver> --source-sha <sha> --signer-kind <gpg|minisign> (--gpg-public-key <file> | --minisign-public-key <key-or-file>)'
				);
			}
			const manifest = writeStagingManifest({
				dir,
				version: String(flags.version ?? ''),
				sourceSha: String(flags['source-sha'] ?? ''),
				stagingRunId: flags['staging-run-id'] ? String(flags['staging-run-id']) : null,
				signerKind: String(flags['signer-kind'] ?? ''),
				signerId: String(flags['signer-id'] ?? ''),
				gpgPublicKeyPath: flags['gpg-public-key'] ? String(flags['gpg-public-key']) : undefined,
				minisignPublicKey: flags['minisign-public-key']
					? String(flags['minisign-public-key'])
					: undefined
			});
			console.log(
				`linux-staging: staged v${manifest.version} (signed=${manifest.signed}, signer=${manifest.signerKind}:${manifest.signerId}, runId=${manifest.stagingRunId ?? 'local'}, arm64=${manifest.artifacts.arm64.sha256}, x64=${manifest.artifacts.x64.sha256})`
			);
		} else if (flags.verify) {
			const dir = positionals[0];
			if (!dir) {
				throw new Error(
					'Usage: verify-linux-staging.mjs --verify <dir> --expected-arm64-sha256 <hex> --expected-x64-sha256 <hex> (--gpg-public-key <file> | --minisign-public-key <key-or-file>) [options]'
				);
			}
			const manifest = verifyStagingDirectory({
				dir,
				expectedVersion: String(flags['expected-version'] ?? ''),
				expectedSourceSha: String(flags['expected-source-sha'] ?? ''),
				expectedStagingRunId: String(flags['expected-staging-run-id'] ?? ''),
				expectedSignerId: String(flags['expected-signer-id'] ?? ''),
				expectedArm64Sha256: String(flags['expected-arm64-sha256'] ?? ''),
				expectedX64Sha256: String(flags['expected-x64-sha256'] ?? ''),
				gpgPublicKeyPath: flags['gpg-public-key'] ? String(flags['gpg-public-key']) : undefined,
				minisignPublicKey: flags['minisign-public-key']
					? String(flags['minisign-public-key'])
					: undefined,
				provenance
			});
			console.log(
				`linux-staging: verified v${manifest.version} (signed=${manifest.signed}, signer=${manifest.signerKind}:${manifest.signerId}, runId=${manifest.stagingRunId ?? 'local'}, arm64=${manifest.artifacts.arm64.sha256}, x64=${manifest.artifacts.x64.sha256})`
			);
		} else if (flags['verify-pair']) {
			const [firstDir, secondDir] = positionals;
			if (!firstDir || !secondDir) {
				throw new Error(
					'Usage: verify-linux-staging.mjs --verify-pair <dirA> <dirB> --first-arm64-sha256 <hex> --first-x64-sha256 <hex> --second-arm64-sha256 <hex> --second-x64-sha256 <hex> (--gpg-public-key <file> | --minisign-public-key <key-or-file>)'
				);
			}
			const { first, second } = verifyStagingPair(firstDir, secondDir, {
				firstExpectedArm64Sha256: String(flags['first-arm64-sha256'] ?? ''),
				firstExpectedX64Sha256: String(flags['first-x64-sha256'] ?? ''),
				secondExpectedArm64Sha256: String(flags['second-arm64-sha256'] ?? ''),
				secondExpectedX64Sha256: String(flags['second-x64-sha256'] ?? ''),
				gpgPublicKeyPath: flags['gpg-public-key'] ? String(flags['gpg-public-key']) : undefined,
				minisignPublicKey: flags['minisign-public-key']
					? String(flags['minisign-public-key'])
					: undefined,
				provenance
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
