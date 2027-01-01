// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

// A desktop shell can compile successfully on a 4 KiB builder yet fail to load
// on a 16 KiB machine. Inspect the generated files without executing them.
import { execFileSync } from 'node:child_process';
import { closeSync, lstatSync, openSync, readFileSync, readdirSync, readSync } from 'node:fs';
import { join, relative } from 'node:path';

const launcher = 'Showrunner-MediaStudio';

/** Read PT_LOAD entries from the little-endian ELF64 program header table.
 * @param {Buffer} elf
 */
function loadSegments(elf) {
	if (
		elf.length < 64 ||
		elf.readUInt32BE(0) !== 0x7f454c46 ||
		elf[4] !== 2 ||
		elf[5] !== 1 ||
		elf[6] !== 1 ||
		![2, 3].includes(elf.readUInt16LE(16)) ||
		elf.readUInt16LE(18) !== 183 ||
		elf.readUInt32LE(20) !== 1 ||
		elf.readUInt16LE(52) !== 64
	) {
		throw new Error('expected an AArch64 ELF64 executable or shared object');
	}
	const start = elf.readBigUInt64LE(32);
	const size = elf.readUInt16LE(54);
	const count = elf.readUInt16LE(56);
	if (
		start < 64n ||
		size !== 56 ||
		count === 0xffff ||
		start + BigInt(count * size) > BigInt(elf.length)
	) {
		throw new Error('invalid ELF program header table');
	}
	const segments = [];
	for (let i = 0; i < count; i++) {
		const pos = Number(start) + i * size;
		if (elf.readUInt32LE(pos) !== 1) continue;
		const flags = elf.readUInt32LE(pos + 4) & 7;
		const offset = elf.readBigUInt64LE(pos + 8);
		const address = elf.readBigUInt64LE(pos + 16);
		const bytes = elf.readBigUInt64LE(pos + 32);
		const memory = elf.readBigUInt64LE(pos + 40);
		if (bytes > memory || offset + bytes > BigInt(elf.length) || address + memory > 1n << 64n) {
			throw new Error('invalid ELF load segment');
		}
		// Include zero-initialized storage. The last writable page may extend
		// well past the on-disk end of a segment.
		if (memory) segments.push({ address, last: address + memory - 1n, offset, flags });
	}
	if (!segments.some((s) => s.flags & 1) || !segments.some((s) => s.flags & 2)) {
		throw new Error('missing executable or writable load segment');
	}
	return segments;
}

/** @param {ReturnType<typeof loadSegments>} segments @param {bigint} page */
function checkPages(segments, page) {
	for (const [index, current] of segments.entries()) {
		const delta = current.address - current.offset;
		if (delta % page !== 0n) {
			throw new Error('load address and file offset disagree on ' + page + '-byte pages');
		}
		for (const previous of segments.slice(0, index)) {
			if (
				previous.last / page < current.address / page ||
				current.last / page < previous.address / page
			)
				continue;
			if (previous.flags !== current.flags || previous.address - previous.offset !== delta) {
				throw new Error('conflicting load segments on ' + page + '-byte pages');
			}
		}
	}
}

/** @param {string} path @param {bigint[]} pages */
function checkFile(path, pages) {
	const segments = loadSegments(readFileSync(path));
	for (const page of pages) checkPages(segments, page);
}

/** @param {string} path */
function isElf(path) {
	const bytes = Buffer.alloc(4);
	const fd = openSync(path, 'r');
	try {
		return readSync(fd, bytes, 0, 4, 0) === 4 && bytes.readUInt32BE() === 0x7f454c46;
	} finally {
		closeSync(fd);
	}
}

// Runtime assembly dereferences links. Check the exact staged Node, native addons
// and versioned libraries without starting them, including ELF files without suffixes.
/** @param {string} runtime @param {bigint[]} pages */
function checkRuntime(runtime, pages) {
	if (!lstatSync(runtime).isDirectory()) throw new Error('expected a staged runtime directory');
	const node = join(runtime, 'node');
	const binary = lstatSync(node);
	if (!binary.isFile() || !(binary.mode & 0o111)) {
		throw new Error('missing executable runtime node');
	}
	let checked = 0;
	/** @param {string} folder */
	function visit(folder) {
		for (const item of readdirSync(folder, { withFileTypes: true })) {
			const path = join(folder, item.name);
			if (item.isDirectory()) {
				visit(path);
				continue;
			}
			if (!item.isFile()) throw new Error('unexpected runtime link or special file');
			if (path !== node && !/\.(?:node$|so(?:\.|$))/.test(item.name) && !isElf(path)) continue;
			try {
				checkFile(path, pages);
			} catch (error) {
				throw new Error(
					relative(runtime, path) + ': ' + (error instanceof Error ? error.message : String(error)),
					{ cause: error }
				);
			}
			checked++;
		}
	}
	visit(runtime);
	console.log('Runtime load layouts passed: ' + checked + ' ELF files');
}

try {
	const [, , mode, directory, runtime] = process.argv;
	if (process.argv.length > 5 || runtime === '') throw new Error('invalid runtime directory');
	if (!directory || !['--portable', '--host'].includes(mode)) {
		throw new Error('expected --portable or --host and a compiled desktop bundle directory');
	}
	const pages =
		mode === '--portable'
			? [4096n, 16384n]
			: [BigInt(execFileSync('getconf', ['PAGESIZE'], { encoding: 'utf8' }).trim())];
	if (pages.some((page) => ![4096n, 16384n, 65536n].includes(page))) {
		throw new Error('unknown Linux ARM64 page size');
	}
	for (const name of [launcher, launcher + '.so']) {
		checkFile(join(directory, name), pages);
		console.log(name + ' load layout passed for page sizes ' + pages.join(', '));
	}
	if (runtime !== undefined) checkRuntime(runtime, pages);
} catch (error) {
	console.error('ms_linux_arm64_layout:', error instanceof Error ? error.message : String(error));
	process.exitCode = 3;
}
