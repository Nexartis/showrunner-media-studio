// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import {
	createHash,
	generateKeyPairSync,
	randomBytes,
	sign as cryptoSign,
	type KeyObject
} from 'node:crypto';
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	unlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
	BASELINE_PROTECTED_VERSION,
	DENO_ARM64_PIN,
	SLSA_PROVENANCE_PREDICATE,
	VALID_SIGNER_KINDS,
	assertSafeFileName,
	compareSemver,
	verifyStagingDirectory,
	verifyStagingPair,
	writeLinuxSums,
	writeStagingManifest
} from '../../scripts/verify-linux-staging.mjs';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';
const RUN_ID_A = '9001001';
const RUN_ID_B = '9001002';

type GpgFixture = {
	gnupgHome: string;
	fingerprint: string;
	publicKeyArmored: string;
	publicKeyPath: string;
	secretKeyArmored: string;
	secretKeyPath: string;
};

type MinisignFixture = {
	keyId: Buffer;
	keyIdHex: string;
	publicKeyLine: string;
	publicKeyPath: string;
	privateKey: KeyObject;
};

let cryptoFixturesRoot: string;
let trustedGpg: GpgFixture;
let attackerGpg: GpgFixture;
let trustedMinisign: MinisignFixture;
let attackerMinisign: MinisignFixture;
let root: string;

function sha256(bytes: Buffer | string): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function createGpgKeypair(parentDir: string, label: string): GpgFixture {
	const dir = mkdtempSync(join(parentDir, `g-`));
	chmodSync(dir, 0o700);
	const gnupgHome = join(dir, 'h');
	mkdirSync(gnupgHome, { mode: 0o700 });
	const env = { ...process.env, GNUPGHOME: gnupgHome, LC_ALL: 'C' };

	const gen = spawnSync(
		'gpg',
		[
			'--batch',
			'--passphrase',
			'',
			'--quick-generate-key',
			`${label} <${label}@example.invalid>`,
			'ed25519',
			'sign',
			'1d'
		],
		{ env, encoding: 'utf8' }
	);
	if (gen.status !== 0) {
		throw new Error(`Failed to generate test GPG key (${label}): ${gen.stderr}`);
	}

	const list = spawnSync('gpg', ['--batch', '--with-colons', '--list-keys'], {
		env,
		encoding: 'utf8'
	});
	const fprLine = (list.stdout ?? '').split(/\r?\n/).find((l) => l.startsWith('fpr:'));
	const fingerprint = fprLine?.split(':')[9]?.toUpperCase() ?? '';
	if (!/^[0-9A-F]{40}$/.test(fingerprint)) {
		throw new Error(`Failed to read generated GPG fingerprint for ${label}`);
	}

	const pub = spawnSync('gpg', ['--batch', '--armor', '--export', fingerprint], {
		env,
		encoding: 'utf8'
	});
	const sec = spawnSync('gpg', ['--batch', '--armor', '--export-secret-keys', fingerprint], {
		env,
		encoding: 'utf8'
	});
	const publicKeyPath = join(dir, `${label}.pub.asc`);
	const secretKeyPath = join(dir, `${label}.sec.asc`);
	writeFileSync(publicKeyPath, pub.stdout, { mode: 0o600 });
	writeFileSync(secretKeyPath, sec.stdout, { mode: 0o600 });

	return {
		gnupgHome,
		fingerprint,
		publicKeyArmored: pub.stdout,
		publicKeyPath,
		secretKeyArmored: sec.stdout,
		secretKeyPath
	};
}

function signFileWithGpg(fixture: GpgFixture, filePath: string): string {
	const sigPath = `${filePath}.asc`;
	const res = spawnSync(
		'gpg',
		[
			'--batch',
			'--yes',
			'--armor',
			'--detach-sign',
			'--local-user',
			fixture.fingerprint,
			'--output',
			sigPath,
			filePath
		],
		{ env: { ...process.env, GNUPGHOME: fixture.gnupgHome, LC_ALL: 'C' }, encoding: 'utf8' }
	);
	if (res.status !== 0) {
		throw new Error(`Failed to GPG-sign ${filePath}: ${res.stderr}`);
	}
	return sigPath;
}

function createMinisignKeypair(parentDir: string, label: string): MinisignFixture {
	const { publicKey, privateKey } = generateKeyPairSync('ed25519');
	const spkiDer = publicKey.export({ format: 'der', type: 'spki' });
	const rawPubKey = spkiDer.subarray(spkiDer.length - 32);
	const keyId = randomBytes(8);
	const keyIdHex = keyId.toString('hex').toUpperCase();
	const pubBlob = Buffer.concat([Buffer.from('Ed', 'ascii'), keyId, rawPubKey]);
	const publicKeyLine = pubBlob.toString('base64');
	const publicKeyPath = join(parentDir, `${label}-minisign.pub`);
	writeFileSync(
		publicKeyPath,
		`untrusted comment: minisign public key ${keyIdHex}\n${publicKeyLine}\n`,
		{ mode: 0o600 }
	);
	return { keyId, keyIdHex, publicKeyLine, publicKeyPath, privateKey };
}

function signFileWithMinisign(
	fixture: MinisignFixture,
	filePath: string,
	mode: 'ED' | 'Ed' = 'ED'
): string {
	const bytes = readFileSync(filePath);
	const payload = mode === 'ED' ? createHash('blake2b512').update(bytes).digest() : bytes;
	const sigBytes = cryptoSign(null, payload, fixture.privateKey);
	const sigBlock = Buffer.concat([Buffer.from(mode, 'ascii'), fixture.keyId, sigBytes]);
	const trustedCommentBody = `timestamp:1798794000\tfile:${filePath.split('/').pop()}\tprehashed`;
	const globalSig = cryptoSign(
		null,
		Buffer.concat([sigBytes, Buffer.from(trustedCommentBody, 'utf8')]),
		fixture.privateKey
	);
	const sigText =
		[
			`untrusted comment: signature from minisign key ${fixture.keyIdHex}`,
			sigBlock.toString('base64'),
			`trusted comment: ${trustedCommentBody}`,
			globalSig.toString('base64')
		].join('\n') + '\n';
	const sigPath = `${filePath}.minisig`;
	writeFileSync(sigPath, sigText, 'utf8');
	return sigPath;
}

function seedUnsignedTarballs(dir: string, version: string, payloadTag: string) {
	mkdirSync(dir, { recursive: true });
	const digests: Record<'arm64' | 'x64', string> = { arm64: '', x64: '' };
	for (const arch of ['arm64', 'x64'] as const) {
		const bytes = Buffer.from(`synthetic-linux-${arch}-${version}-${payloadTag}\n`);
		const digest = sha256(bytes);
		digests[arch] = digest;
		for (const name of [
			`showrunner-media-studio-${version}-linux-${arch}.tar.gz`,
			`showrunner-media-studio-linux-${arch}.tar.gz`
		]) {
			writeFileSync(join(dir, name), bytes);
			writeFileSync(join(dir, `${name}.sha256`), `${digest}  ${name}\n`);
		}
	}
	writeLinuxSums(dir, version);
	return digests;
}

function targetList(version: string) {
	return [
		`showrunner-media-studio-${version}-linux-arm64.tar.gz`,
		'showrunner-media-studio-linux-arm64.tar.gz',
		`showrunner-media-studio-${version}-linux-x64.tar.gz`,
		'showrunner-media-studio-linux-x64.tar.gz',
		'SHA256SUMS.linux.txt'
	];
}

function seedSignedGpgBundle(
	dir: string,
	version: string,
	payloadTag: string,
	signer: GpgFixture = trustedGpg
) {
	const digests = seedUnsignedTarballs(dir, version, payloadTag);
	for (const target of targetList(version)) {
		signFileWithGpg(signer, join(dir, target));
	}
	return digests;
}

function seedSignedMinisignBundle(
	dir: string,
	version: string,
	payloadTag: string,
	signer: MinisignFixture = trustedMinisign,
	mode: 'ED' | 'Ed' = 'ED'
) {
	const digests = seedUnsignedTarballs(dir, version, payloadTag);
	for (const target of targetList(version)) {
		signFileWithMinisign(signer, join(dir, target), mode);
	}
	return digests;
}

beforeAll(() => {
	// Keep ephemeral GNUPGHOME paths well under macOS's 104-byte Unix socket limit.
	const keyTmpBase = process.platform === 'darwin' ? '/tmp' : tmpdir();
	cryptoFixturesRoot = mkdtempSync(join(keyTmpBase, 'lsk-'));
	trustedGpg = createGpgKeypair(cryptoFixturesRoot, 'trusted-signer');
	attackerGpg = createGpgKeypair(cryptoFixturesRoot, 'attacker-signer');
	trustedMinisign = createMinisignKeypair(cryptoFixturesRoot, 'trusted');
	attackerMinisign = createMinisignKeypair(cryptoFixturesRoot, 'attacker');
}, 30_000);

afterAll(() => {
	rmSync(cryptoFixturesRoot, { recursive: true, force: true });
});

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'linux-staging-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe('Detached Linux signing, provenance staging, and immutable promotion contract', () => {
	it('enforces mandatory signing, digest pinning, and zero-rebuild immutable promotion in release.yml', () => {
		const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
		const verifySection = workflow.split('  verify:')[1]?.split('  source-zip:')[0] ?? '';
		const sourceSection = workflow.split('  source-zip:')[1]?.split('  linux-bundle:')[0] ?? '';
		const linuxSection =
			workflow.split('  linux-bundle:')[1]?.split('  stage-linux-release:')[0] ?? '';
		const stagingSection =
			workflow.split('  stage-linux-release:')[1]?.split('  macos-dmg:')[0] ?? '';
		const macosSection = workflow.split('  macos-dmg:')[1]?.split('  windows-bundle:')[0] ?? '';
		const windowsSection =
			workflow.split('  windows-bundle:')[1]?.split('  publish-release:')[0] ?? '';
		const publishSection = workflow.split('  publish-release:')[1] ?? '';

		// No optional signing bypass or unsigned fallback anywhere in workflow.
		expect(workflow).not.toContain('require_linux_signing');
		expect(workflow).not.toContain('SIGNER_KIND="none"');
		expect(VALID_SIGNER_KINDS.has('none')).toBe(false);

		// Required promotion inputs and Deno ARM64 pin.
		expect(workflow).toMatch(/arch: arm64\s+deno: v2\.9\.9\s/);
		expect(workflow).toContain('staging_run_id:');
		expect(workflow).toContain('expected_linux_arm64_sha256:');
		expect(workflow).toContain('expected_linux_x64_sha256:');

		// Verify job separates stage vs promote mode and rejects partial promotion inputs or <=1.3.1.
		expect(verifySection).toContain('mode: ${{ steps.plan.outputs.mode }}');
		expect(verifySection).toContain('BASELINE_PROTECTED_VERSION');
		expect(verifySection).toContain('mode=promote');
		expect(verifySection).toContain('mode=stage');

		// Every build/staging job is gated on mode == 'stage' so promotion NEVER rebuilds.
		for (const section of [
			sourceSection,
			linuxSection,
			stagingSection,
			macosSection,
			windowsSection
		]) {
			expect(section).toContain("needs.verify.outputs.mode == 'stage'");
		}

		// Staging runs with read-only contents + attestation write, never contents: write.
		expect(stagingSection).toContain('needs: [verify, linux-bundle]');
		expect(stagingSection).toContain('contents: read');
		expect(stagingSection).not.toContain('contents: write');
		expect(stagingSection).toContain('id-token: write');
		expect(stagingSection).toContain('attestations: write');
		expect(stagingSection).toContain(
			'uses: actions/attest-build-provenance@4d101475d8b20a2381f78447822ac1eab6504dd8'
		);
		expect(stagingSection).toContain("subject-path: 'staged-linux/*'");
		expect(stagingSection).toContain('name: staged-linux-release');

		// Promotion runs ONLY on workflow_dispatch in promote mode, never on tag push, never depending on build jobs.
		expect(publishSection).toContain('needs: [verify]');
		expect(publishSection).toContain("needs.verify.outputs.mode == 'promote'");
		expect(publishSection).toContain("github.event_name == 'workflow_dispatch'");
		expect(publishSection).not.toContain("startsWith(github.ref, 'refs/tags/v')");
		expect(publishSection).not.toContain('stage-linux-release');
		expect(publishSection).toContain('actions: read');

		// Promotion downloads immutable artifacts by pinned staging_run_id and never touches private signing keys.
		expect(publishSection).toContain('run-id: ${{ inputs.staging_run_id }}');
		expect(publishSection).toContain('name: staged-linux-release');
		expect(publishSection).not.toContain('LINUX_GPG_PRIVATE_KEY');
		expect(publishSection).not.toContain('LINUX_MINISIGN_SECRET_KEY');

		// Promotion enforces cryptographic signature verification, pinned digests, staging run ID, and SLSA provenance.
		expect(publishSection).toContain('node scripts/verify-linux-staging.mjs');
		expect(publishSection).toContain('--expected-staging-run-id "${STAGING_RUN_ID}"');
		expect(publishSection).toContain('--expected-arm64-sha256 "${EXPECTED_ARM64_SHA256}"');
		expect(publishSection).toContain('--expected-x64-sha256 "${EXPECTED_X64_SHA256}"');
		expect(publishSection).toContain('--verify-provenance');
		expect(publishSection).toContain('--provenance-repo "${GITHUB_REPOSITORY}"');

		// SC2016 backticks-inside-single-quotes echo is removed.
		expect(publishSection).not.toContain("echo '**macOS** · Open `");
	});

	it('orders semantic versions strictly above 1.3.1 and rejects malformed or traversal versions', () => {
		expect(compareSemver('1.3.2', BASELINE_PROTECTED_VERSION)).toBeGreaterThan(0);
		expect(compareSemver('1.3.3', '1.3.2')).toBeGreaterThan(0);
		expect(compareSemver('1.3.2-rc.1', '1.3.1')).toBeGreaterThan(0);
		expect(compareSemver('1.3.2', '1.3.2-rc.1')).toBeGreaterThan(0);
		expect(compareSemver('1.3.1', BASELINE_PROTECTED_VERSION)).toBe(0);
		expect(compareSemver('1.3.0', BASELINE_PROTECTED_VERSION)).toBeLessThan(0);
		expect(() => compareSemver('1.3.2-..', '1.3.1')).toThrow(/Invalid semantic version/);
		expect(() => assertSafeFileName('../evil.asc')).toThrow(/path traversal rejected/);
		expect(() => assertSafeFileName('sub/evil.asc')).toThrow(/path traversal rejected/);
	});

	it('stages and cryptographically verifies GPG-signed bundles and rejects every fail-closed negative case', () => {
		// Protected baseline 1.3.1 fails closed unconditionally.
		const baselineDir = join(root, 'v131');
		seedSignedGpgBundle(baselineDir, '1.3.1', 'base', trustedGpg);
		expect(() =>
			writeStagingManifest({
				dir: baselineDir,
				version: '1.3.1',
				sourceSha: SHA_A,
				signerKind: 'gpg',
				signerId: trustedGpg.fingerprint,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/strictly greater than protected baseline 1\.3\.1/);

		// Unsigned / 'none' signer fails closed unconditionally.
		const unsignedDir = join(root, 'unsigned');
		seedUnsignedTarballs(unsignedDir, '1.3.2', 'unsigned');
		expect(() =>
			writeStagingManifest({
				dir: unsignedDir,
				version: '1.3.2',
				sourceSha: SHA_A,
				signerKind: 'none'
			})
		).toThrow(/mandatory/);

		// Valid GPG-signed 1.3.2 bundle passes with pinned digests, stagingRunId, and provenance check.
		const signedDir = join(root, 'v132-gpg');
		const digests = seedSignedGpgBundle(signedDir, '1.3.2', 'gpg-ok', trustedGpg);
		const manifest = writeStagingManifest({
			dir: signedDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			stagingRunId: RUN_ID_A,
			signerKind: 'gpg',
			signerId: trustedGpg.fingerprint,
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		expect(manifest.signed).toBe(true);
		expect(manifest.denoArm64Pin).toBe(DENO_ARM64_PIN);
		expect(manifest.signerId).toBe(trustedGpg.fingerprint);
		expect(manifest.stagingRunId).toBe(RUN_ID_A);
		expect(manifest.provenance.predicateType).toBe(SLSA_PROVENANCE_PREDICATE);
		expect(manifest.signatures).toHaveLength(5);

		const attestedSubjects: string[] = [];
		const verified = verifyStagingDirectory({
			dir: signedDir,
			expectedVersion: '1.3.2',
			expectedSourceSha: SHA_A,
			expectedStagingRunId: RUN_ID_A,
			expectedSignerId: trustedGpg.fingerprint,
			expectedArm64Sha256: digests.arm64,
			expectedX64Sha256: digests.x64,
			gpgPublicKeyPath: trustedGpg.publicKeyPath,
			provenance: {
				repo: 'Nexartis/showrunner-media-studio',
				verifier: ({ fileName, args }) => {
					expect(args).toContain('--deny-self-hosted-runners');
					expect(args).toContain('--source-digest');
					expect(args).toContain(SHA_A);
					attestedSubjects.push(fileName);
				}
			}
		});
		expect(verified.version).toBe('1.3.2');
		expect(attestedSubjects).toHaveLength(11);
		expect(attestedSubjects).toContain('linux-staging-manifest.json');
		expect(attestedSubjects).toContain('showrunner-media-studio-linux-arm64.tar.gz.asc');

		// CLI --verify passes with real GPG public key and pinned digests.
		const cliOk = spawnSync(
			process.execPath,
			[
				'scripts/verify-linux-staging.mjs',
				'--verify',
				signedDir,
				'--expected-version',
				'1.3.2',
				'--expected-source-sha',
				SHA_A,
				'--expected-staging-run-id',
				RUN_ID_A,
				'--expected-arm64-sha256',
				digests.arm64,
				'--expected-x64-sha256',
				digests.x64,
				'--gpg-public-key',
				trustedGpg.publicKeyPath
			],
			{ encoding: 'utf8' }
		);
		expect(cliOk.status).toBe(0);
		expect(cliOk.stdout).toContain(
			`verified v1.3.2 (signed=true, signer=gpg:${trustedGpg.fingerprint}`
		);

		// Missing / unpinned expected digests FAIL CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: '',
				expectedX64Sha256: digests.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Missing required pinned Linux ARM64 SHA-256/);
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: '',
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Missing required pinned Linux x64 SHA-256/);

		// Pinned digest mismatch FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: '0'.repeat(64),
				expectedX64Sha256: digests.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/ARM64 tarball digest mismatch/);

		// Staging run ID mismatch FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedStagingRunId: '9999999',
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Staged run ID mismatch/);

		// Missing trusted GPG public key FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64
			})
		).toThrow(/Missing trusted GPG public key/);

		// Passing a secret key as trusted public key FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				gpgPublicKeyPath: trustedGpg.secretKeyPath
			})
		).toThrow(/Refusing secret key material/);

		// Wrong trusted key (verifying trusted-signed bundle against attacker pubkey) FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				gpgPublicKey: attackerGpg.publicKeyArmored
			})
		).toThrow(/Cryptographic GPG signature verification failed/);

		// Weak 8-hex GPG key ID FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedSignerId: trustedGpg.fingerprint.slice(-8),
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/require at least a 16-hex key ID/);

		// Provenance verification failure FAILS CLOSED.
		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored,
				provenance: {
					repo: 'Nexartis/showrunner-media-studio',
					verifier: () => {
						throw new Error('SLSA attestation missing');
					}
				}
			})
		).toThrow(/SLSA attestation missing/);
	}, 30_000);

	it('rejects tampered archives, tampered/forged/missing signatures, and untrusted attacker-signed bundles', () => {
		// 1. Missing detached signature FAILS CLOSED.
		const missingSigDir = join(root, 'missing-sig');
		const dMissing = seedSignedGpgBundle(missingSigDir, '1.3.2', 'miss', trustedGpg);
		writeStagingManifest({
			dir: missingSigDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		unlinkSync(join(missingSigDir, 'SHA256SUMS.linux.txt.asc'));
		expect(() =>
			verifyStagingDirectory({
				dir: missingSigDir,
				expectedArm64Sha256: dMissing.arm64,
				expectedX64Sha256: dMissing.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Missing required file/);

		// 2. Empty signature file FAILS CLOSED.
		const emptySigDir = join(root, 'empty-sig');
		const dEmpty = seedSignedGpgBundle(emptySigDir, '1.3.2', 'empty', trustedGpg);
		writeStagingManifest({
			dir: emptySigDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		writeFileSync(join(emptySigDir, 'SHA256SUMS.linux.txt.asc'), '');
		expect(() =>
			verifyStagingDirectory({
				dir: emptySigDir,
				expectedArm64Sha256: dEmpty.arm64,
				expectedX64Sha256: dEmpty.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Expected non-empty regular file/);

		// 3. Tampered signature with recomputed manifest hash (synthetic forgery) FAILS CLOSED cryptographically.
		const forgedSigDir = join(root, 'forged-sig');
		const dForged = seedSignedGpgBundle(forgedSigDir, '1.3.2', 'forged', trustedGpg);
		const manifest = writeStagingManifest({
			dir: forgedSigDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		const sigPath = join(forgedSigDir, 'SHA256SUMS.linux.txt.asc');
		const origSig = readFileSync(sigPath, 'utf8');
		const lines = origSig.split('\n');
		// Flip characters inside the base64 signature payload while keeping valid PGP header/footer.
		const bodyIdx = lines.findIndex((l) => l.trim() === '') + 1;
		lines[bodyIdx] = lines[bodyIdx].replace(/[A-Za-z0-9]/, (ch) => (ch === 'A' ? 'B' : 'A'));
		const mutatedSig = lines.join('\n');
		writeFileSync(sigPath, mutatedSig, 'utf8');
		// Update manifest signature hash so ONLY cryptographic verification can catch the tamper!
		const updatedManifest = {
			...manifest,
			signatures: manifest.signatures.map((s) =>
				s.target === 'SHA256SUMS.linux.txt'
					? { ...s, bytes: Buffer.byteLength(mutatedSig), sha256: sha256(mutatedSig) }
					: s
			)
		};
		writeFileSync(
			join(forgedSigDir, 'linux-staging-manifest.json'),
			JSON.stringify(updatedManifest, null, 2) + '\n'
		);
		expect(() =>
			verifyStagingDirectory({
				dir: forgedSigDir,
				expectedArm64Sha256: dForged.arm64,
				expectedX64Sha256: dForged.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Cryptographic GPG signature verification failed/);

		// 4. Tampered archive bytes (even if sidecars and manifest were NOT updated) FAILS CLOSED.
		const tamperedArchiveDir = join(root, 'tampered-archive');
		const dTampered = seedSignedGpgBundle(tamperedArchiveDir, '1.3.2', 'tamp', trustedGpg);
		writeStagingManifest({
			dir: tamperedArchiveDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		writeFileSync(
			join(tamperedArchiveDir, 'showrunner-media-studio-linux-arm64.tar.gz'),
			Buffer.from('tampered-payload\n')
		);
		expect(() =>
			verifyStagingDirectory({
				dir: tamperedArchiveDir,
				expectedArm64Sha256: dTampered.arm64,
				expectedX64Sha256: dTampered.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Byte mismatch/);

		// 5. Complete attacker-signed bundle (valid GPG signatures by attacker key + matching manifest) FAILS CLOSED against trusted key.
		const attackerDir = join(root, 'attacker-signed');
		const dAttacker = seedSignedGpgBundle(attackerDir, '1.3.2', 'evil', attackerGpg);
		writeStagingManifest({
			dir: attackerDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: attackerGpg.publicKeyArmored
		});
		expect(() =>
			verifyStagingDirectory({
				dir: attackerDir,
				expectedArm64Sha256: dAttacker.arm64,
				expectedX64Sha256: dAttacker.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Cryptographic GPG signature verification failed/);
	}, 30_000);

	it('cryptographically verifies Minisign (ED prehashed & Ed legacy) signatures and rejects tampering or wrong keys', () => {
		for (const mode of ['ED', 'Ed'] as const) {
			const dir = join(root, `minisign-${mode}`);
			const digests = seedSignedMinisignBundle(dir, '1.3.3', `ms-${mode}`, trustedMinisign, mode);
			const manifest = writeStagingManifest({
				dir,
				version: '1.3.3',
				sourceSha: SHA_B,
				stagingRunId: RUN_ID_B,
				signerKind: 'minisign',
				minisignPublicKey: trustedMinisign.publicKeyLine
			});
			expect(manifest.signerId).toBe(`minisign:${trustedMinisign.keyIdHex}`);

			const verified = verifyStagingDirectory({
				dir,
				expectedVersion: '1.3.3',
				expectedSourceSha: SHA_B,
				expectedStagingRunId: RUN_ID_B,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				minisignPublicKeyPath: trustedMinisign.publicKeyPath
			});
			expect(verified.version).toBe('1.3.3');
		}

		// Tampering trusted comment without updating global signature FAILS CLOSED (even if manifest hash updated).
		const dirComment = join(root, 'minisign-tampered-comment');
		const digests = seedSignedMinisignBundle(dirComment, '1.3.3', 'ms-comment', trustedMinisign);
		const manifest = writeStagingManifest({
			dir: dirComment,
			version: '1.3.3',
			sourceSha: SHA_B,
			signerKind: 'minisign',
			minisignPublicKey: trustedMinisign.publicKeyLine
		});
		const sigFile = join(dirComment, 'SHA256SUMS.linux.txt.minisig');
		const tamperedText = readFileSync(sigFile, 'utf8').replace(
			'\ntrusted comment: ',
			'\ntrusted comment: tampered-'
		);
		writeFileSync(sigFile, tamperedText, 'utf8');
		const patchedManifest = {
			...manifest,
			signatures: manifest.signatures.map((s) =>
				s.target === 'SHA256SUMS.linux.txt'
					? { ...s, bytes: Buffer.byteLength(tamperedText), sha256: sha256(tamperedText) }
					: s
			)
		};
		writeFileSync(
			join(dirComment, 'linux-staging-manifest.json'),
			JSON.stringify(patchedManifest, null, 2) + '\n'
		);
		expect(() =>
			verifyStagingDirectory({
				dir: dirComment,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64,
				minisignPublicKey: trustedMinisign.publicKeyLine
			})
		).toThrow(/trusted-comment verification failed/);

		// Untrusted Minisign key FAILS CLOSED.
		const dirWrongKey = join(root, 'minisign-wrong-key');
		const dWrong = seedSignedMinisignBundle(dirWrongKey, '1.3.3', 'ms-wrong', attackerMinisign);
		writeStagingManifest({
			dir: dirWrongKey,
			version: '1.3.3',
			sourceSha: SHA_B,
			signerKind: 'minisign',
			minisignPublicKey: attackerMinisign.publicKeyLine
		});
		expect(() =>
			verifyStagingDirectory({
				dir: dirWrongKey,
				expectedArm64Sha256: dWrong.arm64,
				expectedX64Sha256: dWrong.x64,
				minisignPublicKey: trustedMinisign.publicKeyLine
			})
		).toThrow(/Minisign signer ID mismatch|Minisign key ID mismatch/);
	});

	it('rejects path traversal, symlinks, manifest tampering, and unexpected smuggled files', () => {
		// 1. Path traversal in manifest signature entry.
		const dirTraversal = join(root, 'traversal');
		const dTrav = seedSignedGpgBundle(dirTraversal, '1.3.2', 'trav', trustedGpg);
		const manifest = writeStagingManifest({
			dir: dirTraversal,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		const evilManifest = {
			...manifest,
			signatures: manifest.signatures.map((s, idx) =>
				idx === 0 ? { ...s, signature: '../outside.asc' } : s
			)
		};
		writeFileSync(
			join(dirTraversal, 'linux-staging-manifest.json'),
			JSON.stringify(evilManifest, null, 2) + '\n'
		);
		expect(() =>
			verifyStagingDirectory({
				dir: dirTraversal,
				expectedArm64Sha256: dTrav.arm64,
				expectedX64Sha256: dTrav.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/path traversal rejected/);

		// 2. Missing provenance metadata in manifest FAILS CLOSED.
		const dirNoProv = join(root, 'no-prov');
		const dNoProv = seedSignedGpgBundle(dirNoProv, '1.3.2', 'noprov', trustedGpg);
		const mNoProv = writeStagingManifest({
			dir: dirNoProv,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		const strippedManifest = { ...mNoProv } as Record<string, unknown>;
		delete strippedManifest.provenance;
		writeFileSync(
			join(dirNoProv, 'linux-staging-manifest.json'),
			JSON.stringify(strippedManifest, null, 2) + '\n'
		);
		expect(() =>
			verifyStagingDirectory({
				dir: dirNoProv,
				expectedArm64Sha256: dNoProv.arm64,
				expectedX64Sha256: dNoProv.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Missing or invalid provenance metadata/);

		// 3. Symlink inside staging directory FAILS CLOSED.
		const dirSymlink = join(root, 'symlink');
		const dSym = seedSignedGpgBundle(dirSymlink, '1.3.2', 'sym', trustedGpg);
		writeStagingManifest({
			dir: dirSymlink,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		const outsideSig = join(root, 'outside.asc');
		writeFileSync(outsideSig, readFileSync(join(dirSymlink, 'SHA256SUMS.linux.txt.asc')));
		unlinkSync(join(dirSymlink, 'SHA256SUMS.linux.txt.asc'));
		symlinkSync(outsideSig, join(dirSymlink, 'SHA256SUMS.linux.txt.asc'));
		expect(() =>
			verifyStagingDirectory({
				dir: dirSymlink,
				expectedArm64Sha256: dSym.arm64,
				expectedX64Sha256: dSym.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Refusing symbolic link/);

		// 4. Unexpected / smuggled extra file in staging directory FAILS CLOSED.
		const dirSmuggle = join(root, 'smuggle');
		const dSmug = seedSignedGpgBundle(dirSmuggle, '1.3.2', 'smug', trustedGpg);
		writeStagingManifest({
			dir: dirSmuggle,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		writeFileSync(join(dirSmuggle, 'smuggled-unsigned.dmg'), 'evil');
		expect(() =>
			verifyStagingDirectory({
				dir: dirSmuggle,
				expectedArm64Sha256: dSmug.arm64,
				expectedX64Sha256: dSmug.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/Unexpected file in Linux staging directory: smuggled-unsigned\.dmg/);
	}, 30_000);

	it('qualifies a strictly increasing signed pair >1.3.1 with pinned digests and refuses reuse or non-increasing order', () => {
		const dirA = join(root, 'pair-a');
		const dirB = join(root, 'pair-b');
		const dirReuse = join(root, 'pair-reuse');

		const dA = seedSignedGpgBundle(dirA, '1.3.2', 'release-a', trustedGpg);
		writeStagingManifest({
			dir: dirA,
			version: '1.3.2',
			sourceSha: SHA_A,
			stagingRunId: RUN_ID_A,
			signerKind: 'gpg',
			signerId: trustedGpg.fingerprint,
			gpgPublicKey: trustedGpg.publicKeyArmored
		});

		const dB = seedSignedMinisignBundle(dirB, '1.3.3', 'release-b', trustedMinisign);
		writeStagingManifest({
			dir: dirB,
			version: '1.3.3',
			sourceSha: SHA_B,
			stagingRunId: RUN_ID_B,
			signerKind: 'minisign',
			minisignPublicKey: trustedMinisign.publicKeyLine
		});

		const pair = verifyStagingPair(dirA, dirB, {
			firstExpectedArm64Sha256: dA.arm64,
			firstExpectedX64Sha256: dA.x64,
			secondExpectedArm64Sha256: dB.arm64,
			secondExpectedX64Sha256: dB.x64,
			gpgPublicKey: trustedGpg.publicKeyArmored,
			minisignPublicKey: trustedMinisign.publicKeyLine
		});
		expect(pair.first.version).toBe('1.3.2');
		expect(pair.second.version).toBe('1.3.3');

		// CLI --verify-pair passes with pinned digests and both trusted public keys.
		const cliOk = spawnSync(
			process.execPath,
			[
				'scripts/verify-linux-staging.mjs',
				'--verify-pair',
				dirA,
				dirB,
				'--first-arm64-sha256',
				dA.arm64,
				'--first-x64-sha256',
				dA.x64,
				'--second-arm64-sha256',
				dB.arm64,
				'--second-x64-sha256',
				dB.x64,
				'--gpg-public-key',
				trustedGpg.publicKeyPath,
				'--minisign-public-key',
				trustedMinisign.publicKeyPath
			],
			{ encoding: 'utf8' }
		);
		expect(cliOk.status).toBe(0);
		expect(cliOk.stdout).toContain('verified increasing pair v1.3.2 -> v1.3.3 above 1.3.1');

		// Reversed order FAILS CLOSED.
		expect(() =>
			verifyStagingPair(dirB, dirA, {
				firstExpectedArm64Sha256: dB.arm64,
				firstExpectedX64Sha256: dB.x64,
				secondExpectedArm64Sha256: dA.arm64,
				secondExpectedX64Sha256: dA.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored,
				minisignPublicKey: trustedMinisign.publicKeyLine
			})
		).toThrow(/strictly greater than first staged version/);

		// Reusing identical ARM64 archive bytes across versions FAILS CLOSED.
		const dReuse = seedUnsignedTarballs(dirReuse, '1.3.3', 'release-reuse');
		const reusedBytes = readFileSync(join(dirA, 'showrunner-media-studio-linux-arm64.tar.gz'));
		const reusedDigest = sha256(reusedBytes);
		for (const name of [
			'showrunner-media-studio-1.3.3-linux-arm64.tar.gz',
			'showrunner-media-studio-linux-arm64.tar.gz'
		]) {
			writeFileSync(join(dirReuse, name), reusedBytes);
			writeFileSync(join(dirReuse, `${name}.sha256`), `${reusedDigest}  ${name}\n`);
		}
		writeLinuxSums(dirReuse, '1.3.3');
		for (const target of targetList('1.3.3')) {
			signFileWithGpg(trustedGpg, join(dirReuse, target));
		}
		writeStagingManifest({
			dir: dirReuse,
			version: '1.3.3',
			sourceSha: SHA_B,
			signerKind: 'gpg',
			gpgPublicKey: trustedGpg.publicKeyArmored
		});
		expect(() =>
			verifyStagingPair(dirA, dirReuse, {
				firstExpectedArm64Sha256: dA.arm64,
				firstExpectedX64Sha256: dA.x64,
				secondExpectedArm64Sha256: reusedDigest,
				secondExpectedX64Sha256: dReuse.x64,
				gpgPublicKey: trustedGpg.publicKeyArmored
			})
		).toThrow(/identical Linux ARM64 archive bytes/);
	}, 30_000);
});
