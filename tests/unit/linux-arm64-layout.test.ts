// SPDX-License-Identifier: MIT
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const guard = 'scripts/verify-linux-arm64.mjs';
const launcher = 'Showrunner-MediaStudio';
let bundle: string;

// The writable segment has a small file image and an additional zero-filled
// page in memory. A final read-only mapping must leave the entire page intact.
function image(lastOffset = 0x8000) {
	const data = Buffer.alloc(lastOffset + 4096);
	data.set([0x7f, 69, 76, 70, 2, 1, 1]);
	data.writeUInt16LE(3, 16);
	data.writeUInt16LE(183, 18);
	data.writeUInt32LE(1, 20);
	data.writeBigUInt64LE(64n, 32);
	data.writeUInt16LE(64, 52);
	data.writeUInt16LE(56, 54);
	data.writeUInt16LE(3, 56);
	for (const [index, offset, memory, flags] of [
		[0, 0, 4096, 5],
		[1, 0x4000, 0x2000, 6],
		[2, lastOffset, 4096, 4]
	]) {
		const pos = 64 + index * 56;
		data.writeUInt32LE(1, pos);
		data.writeUInt32LE(flags, pos + 4);
		data.writeBigUInt64LE(BigInt(offset), pos + 8);
		data.writeBigUInt64LE(BigInt(offset + 0x10000), pos + 16);
		data.writeBigUInt64LE(4096n, pos + 32);
		data.writeBigUInt64LE(BigInt(memory), pos + 40);
		data.writeBigUInt64LE(4096n, pos + 48);
	}
	return data;
}

function check(mode = '--portable', ...extra: string[]) {
	return spawnSync(process.execPath, [guard, mode, bundle, ...extra], {
		encoding: 'utf8',
		env: { ...process.env, PATH: bundle }
	});
}

beforeEach(() => {
	bundle = mkdtempSync(join(tmpdir(), 'arm64 layout '));
	writeFileSync(join(bundle, launcher), image());
});

afterEach(() => rmSync(bundle, { recursive: true, force: true }));

describe('Linux ARM64 desktop load layout', () => {
	it('pins the Linux ARM64 release compiler and verifies the extracted package', () => {
		const workflow = readFileSync('.github/workflows/release.yml', 'utf8').split(
			'  linux-bundle:'
		)[1];
		expect(workflow).toMatch(/arch: arm64\s+deno: v2\.9\.9\s/);
		expect(workflow).toContain('deno-version: ${{ matrix.deno }}');
		expect(workflow).toContain(
			'node scripts/verify-linux-arm64.mjs --portable "${BUNDLE_DIR}/bin" "${BUNDLE_DIR}/StudioRuntime"'
		);
	});

	it.skipIf(process.platform !== 'linux')(
		'rejects compiler drift before building and keeps the plan read-only',
		() => {
			function stub(name: string, body: string) {
				writeFileSync(join(bundle, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
			}
			stub('uname', 'if [ "$1" = -m ]; then echo aarch64; else echo Linux; fi');
			stub('deno', 'echo "deno $TEST_DENO (stable, release, aarch64-unknown-linux-gnu)"');
			// Stop at the first build command so this test never generates assets.
			stub('node', 'if [ "$1" = -p ]; then echo 1.0.0; else exit 42; fi');
			function build(version: string, ...args: string[]) {
				return spawnSync('bash', ['desktop/package/build-linux.sh', ...args], {
					encoding: 'utf8',
					env: { PATH: `${bundle}:/usr/bin:/bin`, TEST_DENO: version }
				});
			}
			expect(build('2.9.10', '--plan').status).toBe(0);
			for (const version of ['2.9.10', '2.9.9-rc.1', '']) {
				const result = build(version);
				expect(result.status).toBe(3);
				expect(result.stderr).toContain('ms_linux_deno_version');
				expect(result.stdout).not.toContain('== Step 1');
			}
			expect(build('2.9.9').status).toBe(42);
		}
	);

	it('checks both files at both supported package page sizes', () => {
		writeFileSync(join(bundle, launcher + '.so'), image());
		const result = check();
		expect(result.status).toBe(0);
		expect(result.stdout.match(/4096, 16384/g)).toHaveLength(2);
	});

	function stageRuntime() {
		const runtime = join(bundle, 'StudioRuntime');
		mkdirSync(join(runtime, 'native'), { recursive: true });
		writeFileSync(join(bundle, launcher + '.so'), image());
		writeFileSync(join(runtime, 'node'), image(), { mode: 0o755 });
		writeFileSync(join(runtime, 'native', 'addon.node'), image());
		writeFileSync(join(runtime, 'native', 'libexample.so.1'), image());
		writeFileSync(join(runtime, 'native', 'helper'), image());
		writeFileSync(join(runtime, 'code.js'), 'throw new Error("do not execute")');
		return runtime;
	}

	it('checks staged Node, addons, versioned libraries and unnamed ELF helpers', () => {
		const result = check('--portable', stageRuntime());
		expect(result.status).toBe(0);
		expect(result.stdout).toContain('Runtime load layouts passed: 4 ELF files');
	});

	it.each(['node', 'native/addon.node', 'native/libexample.so.1', 'native/helper'])(
		'rejects a page collision in staged %s even when the shell passes',
		(name) => {
			const runtime = stageRuntime();
			writeFileSync(join(runtime, name), image(0x6000));
			expect(check().status).toBe(0);
			const result = check('--portable', runtime);
			expect(result.status).toBe(3);
			expect(result.stderr).toContain('conflicting load segments on 16384-byte pages');
		}
	);

	it('refuses missing Node or malformed native files', () => {
		const runtime = stageRuntime();
		for (const name of ['native/addon.node', 'native/libexample.so.1', 'node']) {
			writeFileSync(join(runtime, name), 'not a binary');
			expect(check('--portable', runtime).status).toBe(3);
			writeFileSync(join(runtime, name), image());
		}
		rmSync(join(runtime, 'node'));
		expect(check('--portable', runtime).status).toBe(3);
	});

	it.skipIf(process.platform !== 'linux')('refuses a linked runtime subtree', () => {
		const runtime = stageRuntime();
		symlinkSync(bundle, join(runtime, 'link'));
		expect(check('--portable', runtime).status).toBe(3);
	});

	it.skipIf(process.platform !== 'linux')(
		'applies the host page size to the staged runtime',
		() => {
			const runtime = stageRuntime();
			writeFileSync(join(runtime, 'native/addon.node'), image(0x6000));
			for (const [size, status] of [
				[4096, 0],
				[16384, 3]
			]) {
				writeFileSync(join(bundle, 'getconf'), '#!/bin/sh\necho ' + size + '\n', { mode: 0o755 });
				expect(check('--host', runtime).status).toBe(status);
				expect(check('--portable', runtime).status).toBe(3);
			}
		}
	);

	it.each([launcher, launcher + '.so'])('rejects shared pages in %s before staging', (file) => {
		writeFileSync(join(bundle, launcher + '.so'), image());
		writeFileSync(join(bundle, file), image(0x6000));
		const result = check();
		expect(result.status).toBe(3);
		expect(result.stderr).toContain('conflicting load segments on 16384-byte pages');
	});

	it('includes zero-filled memory when the on-disk ranges occupy separate pages', () => {
		const file = image(0xa000);
		// The file-backed page ends at 0x15000. Only zero-filled storage
		// extends onto the 16 KiB page shared with the final load at 0x1a000.
		file.writeBigUInt64LE(0x6000n, 64 + 56 + 40);
		writeFileSync(join(bundle, launcher + '.so'), file);
		expect(check().stderr).toContain('conflicting load segments on 16384-byte pages');
	});

	it('checks virtual addresses against file offsets even without overlap', () => {
		const file = image();
		file.writeBigUInt64LE(0x19000n, 64 + 2 * 56 + 16);
		writeFileSync(join(bundle, launcher + '.so'), file);
		expect(check().stderr).toContain('offset disagree on 16384-byte pages');
	});

	it('rejects missing, truncated and wrong-architecture binaries', () => {
		expect(check().status).toBe(3);
		const file = image();
		writeFileSync(join(bundle, launcher + '.so'), file.subarray(0, 128));
		expect(check().stderr).toContain('program header table');
		file.writeUInt16LE(62, 18);
		writeFileSync(join(bundle, launcher + '.so'), file);
		expect(check().stderr).toContain('AArch64');
	});

	it.skipIf(process.platform !== 'linux')(
		'uses the actual host page size only for a local source install',
		() => {
			writeFileSync(join(bundle, launcher + '.so'), image(0x6000));
			const getconf = join(bundle, 'getconf');
			for (const [size, expected] of [
				[4096, 0],
				[16384, 3],
				[0, 3]
			]) {
				writeFileSync(getconf, '#!/bin/sh\necho ' + size + '\n', { mode: 0o755 });
				expect(check('--host').status).toBe(expected);
				expect(check().status).toBe(3);
			}
		}
	);

	it('checks the bundle before creating an archive or disturbing the active installation', () => {
		const build = readFileSync('desktop/package/build-linux.sh', 'utf8');
		const installer = readFileSync('scripts/desktop-installer.mjs', 'utf8');
		const portable = build.indexOf('verify-linux-arm64.mjs" --portable');
		const host = installer.indexOf("verify-linux-arm64.mjs'), '--host'");
		expect(portable).toBeGreaterThan(build.indexOf('deno task build:linux:arm64'));
		expect(portable).toBeGreaterThan(build.indexOf('stage-portable-node.mjs'));
		expect(build).toContain('--portable "${STAGE}/bin" "${STAGE}/StudioRuntime"');
		const staged = installer.lastIndexOf('verify-linux-arm64.mjs');
		expect(staged).toBeGreaterThan(installer.indexOf('stage-portable-node.mjs'));
		expect(staged).toBeLessThan(installer.indexOf('await stopOwnedLinuxProcesses('));
		expect(portable).toBeLessThan(build.indexOf('DIGEST="$(sha256sum'));
		expect(host).toBeGreaterThan(installer.indexOf('const compiledOut ='));
		expect(host).toBeLessThan(installer.lastIndexOf('updateLinuxEnvSiteUrl(configDir, siteUrl)'));
		expect(host).toBeLessThan(installer.indexOf('await stopOwnedLinuxProcesses('));
	});
});
