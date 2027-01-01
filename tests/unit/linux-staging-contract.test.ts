// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	BASELINE_PROTECTED_VERSION,
	DENO_ARM64_PIN,
	compareSemver,
	verifyStagingDirectory,
	verifyStagingPair,
	writeLinuxSums,
	writeStagingManifest
} from '../../scripts/verify-linux-staging.mjs';

const SHA_A = '1111111111111111111111111111111111111111';
const SHA_B = '2222222222222222222222222222222222222222';
let root: string;

function sha256(bytes: Buffer | string): string {
	return createHash('sha256').update(bytes).digest('hex');
}

function seedLinuxBundle(
	dir: string,
	version: string,
	payloadTag: string,
	signerKind: 'none' | 'gpg' | 'minisign' = 'none'
) {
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
	if (signerKind !== 'none') {
		const ext = signerKind === 'gpg' ? '.asc' : '.minisig';
		for (const target of [
			`showrunner-media-studio-${version}-linux-arm64.tar.gz`,
			'showrunner-media-studio-linux-arm64.tar.gz',
			`showrunner-media-studio-${version}-linux-x64.tar.gz`,
			'showrunner-media-studio-linux-x64.tar.gz',
			'SHA256SUMS.linux.txt'
		]) {
			writeFileSync(join(dir, `${target}${ext}`), `detached-${signerKind}-sig-for-${target}\n`);
		}
	}
	return digests;
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), 'linux-staging-'));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe('Detached Linux signing and provenance staging contract', () => {
	it('separates Linux signing and provenance staging from public release publication while keeping Deno 2.9.9 pinned', () => {
		const workflow = readFileSync('.github/workflows/release.yml', 'utf8');
		const stagingSection =
			workflow.split('  stage-linux-release:')[1]?.split('  macos-dmg:')[0] ?? '';
		const publishSection = workflow.split('  publish-release:')[1] ?? '';

		expect(workflow).toMatch(/arch: arm64\s+deno: v2\.9\.9\s/);
		expect(workflow).toContain('require_linux_signing:');
		expect(workflow).toContain('expected_linux_arm64_sha256:');
		expect(workflow).toContain('expected_linux_x64_sha256:');

		// Staging runs with read-only repo contents plus attestation write, never contents: write.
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

		// Publication requires staged Linux verification and consumes staged-linux-release directly.
		expect(publishSection).toContain('stage-linux-release');
		expect(publishSection).toContain("needs.stage-linux-release.result == 'success'");
		expect(publishSection).toContain('name: staged-linux-release');
		expect(publishSection).toContain('node scripts/verify-linux-staging.mjs');
	});

	it('orders semantic versions cleanly above the protected 1.3.1 baseline', () => {
		expect(compareSemver('1.3.2', BASELINE_PROTECTED_VERSION)).toBeGreaterThan(0);
		expect(compareSemver('1.3.3', '1.3.2')).toBeGreaterThan(0);
		expect(compareSemver('1.3.2-rc.1', '1.3.1')).toBeGreaterThan(0);
		expect(compareSemver('1.3.2', '1.3.2-rc.1')).toBeGreaterThan(0);
		expect(compareSemver('1.3.1', BASELINE_PROTECTED_VERSION)).toBe(0);
		expect(compareSemver('1.3.0', BASELINE_PROTECTED_VERSION)).toBeLessThan(0);
	});

	it('stages and verifies exact signed bytes and fails closed on baseline or missing signatures', () => {
		const unsignedBaseline = join(root, 'v131');
		seedLinuxBundle(unsignedBaseline, '1.3.1', 'base', 'none');

		// Unsigned staging succeeds without --require-signed / --require-above-baseline
		const unsignedManifest = writeStagingManifest({
			dir: unsignedBaseline,
			version: '1.3.1',
			sourceSha: SHA_A
		});
		expect(unsignedManifest.signed).toBe(false);
		expect(unsignedManifest.denoArm64Pin).toBe(DENO_ARM64_PIN);
		expect(unsignedManifest.aboveProtectedBaseline).toBe(false);
		expect(verifyStagingDirectory({ dir: unsignedBaseline }).version).toBe('1.3.1');

		// Requiring signed or >1.3.1 fails closed on 1.3.1 / unsigned bundles
		expect(() =>
			writeStagingManifest({
				dir: unsignedBaseline,
				version: '1.3.1',
				sourceSha: SHA_A,
				requireAboveBaseline: true
			})
		).toThrow(/strictly greater than protected baseline 1\.3\.1/);
		expect(() => verifyStagingDirectory({ dir: unsignedBaseline, requireSigned: true })).toThrow(
			/unsigned/
		);

		// Signed 1.3.2 passes with exact expected digests and rejects tampered bytes or mismatched digests
		const signedDir = join(root, 'v132');
		const digests = seedLinuxBundle(signedDir, '1.3.2', 'signed-a', 'gpg');
		const manifest = writeStagingManifest({
			dir: signedDir,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			signerId: '0xDEADBEEF',
			requireSigned: true,
			requireAboveBaseline: true
		});
		expect(manifest.signed).toBe(true);
		expect(manifest.signatures).toHaveLength(5);

		expect(
			verifyStagingDirectory({
				dir: signedDir,
				requireSigned: true,
				requireAboveBaseline: true,
				expectedVersion: '1.3.2',
				expectedSourceSha: SHA_A,
				expectedArm64Sha256: digests.arm64,
				expectedX64Sha256: digests.x64
			}).version
		).toBe('1.3.2');

		expect(() =>
			verifyStagingDirectory({
				dir: signedDir,
				expectedArm64Sha256: '0'.repeat(64)
			})
		).toThrow(/ARM64 tarball digest mismatch/);

		// Tampering a detached signature fails verification
		writeFileSync(join(signedDir, 'SHA256SUMS.linux.txt.asc'), 'tampered\n');
		expect(() => verifyStagingDirectory({ dir: signedDir, requireSigned: true })).toThrow(
			/Detached signature bytes diverged/
		);
	});

	it('qualifies two signed strictly increasing versions >1.3.1 and refuses reuse or non-increasing pairs', () => {
		const dirA = join(root, 'pair-a');
		const dirB = join(root, 'pair-b');
		const dirReuse = join(root, 'pair-reuse');

		seedLinuxBundle(dirA, '1.3.2', 'release-a', 'gpg');
		writeStagingManifest({
			dir: dirA,
			version: '1.3.2',
			sourceSha: SHA_A,
			signerKind: 'gpg',
			signerId: '0xABCDEF',
			requireSigned: true,
			requireAboveBaseline: true
		});

		seedLinuxBundle(dirB, '1.3.3', 'release-b', 'minisign');
		writeStagingManifest({
			dir: dirB,
			version: '1.3.3',
			sourceSha: SHA_B,
			signerKind: 'minisign',
			signerId: 'minisign',
			requireSigned: true,
			requireAboveBaseline: true
		});

		const pair = verifyStagingPair(dirA, dirB, { requireSigned: true });
		expect(pair.first.version).toBe('1.3.2');
		expect(pair.second.version).toBe('1.3.3');

		// CLI invocation also passes
		const cliOk = spawnSync(
			process.execPath,
			['scripts/verify-linux-staging.mjs', '--verify-pair', dirA, dirB, '--require-signed'],
			{ encoding: 'utf8' }
		);
		expect(cliOk.status).toBe(0);
		expect(cliOk.stdout).toContain('verified increasing pair v1.3.2 -> v1.3.3 above 1.3.1');

		// Reversed order fails
		expect(() => verifyStagingPair(dirB, dirA, { requireSigned: true })).toThrow(
			/strictly greater than first staged version/
		);

		// Reusing identical archive bytes across versions fails
		seedLinuxBundle(dirReuse, '1.3.3', 'release-reuse', 'gpg');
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
		writeFileSync(join(dirReuse, 'SHA256SUMS.linux.txt.asc'), 'detached-gpg-sig-reused\n');
		writeStagingManifest({
			dir: dirReuse,
			version: '1.3.3',
			sourceSha: SHA_B,
			signerKind: 'gpg',
			signerId: '0xABCDEF',
			requireSigned: true,
			requireAboveBaseline: true
		});
		expect(() => verifyStagingPair(dirA, dirReuse, { requireSigned: true })).toThrow(
			/identical Linux ARM64 archive bytes/
		);
	});
});
