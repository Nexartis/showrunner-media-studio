// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared atomic file & timeout helpers used across server modules.

import { randomUUID } from 'node:crypto';
import {
	closeSync,
	constants,
	fsyncSync,
	lstatSync,
	mkdirSync,
	openSync,
	realpathSync,
	renameSync,
	rmSync,
	writeFileSync
} from 'node:fs';
import { copyFile, link, lstat, mkdir, open, realpath, rename, rm } from 'node:fs/promises';
import { dirname } from 'node:path';

// Some SMB volumes cannot link files. Both paths must preserve no-overwrite semantics.
export async function linkOrCopyExclusive(source: string, destination: string): Promise<void> {
	try {
		await link(source, destination);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== 'EXDEV' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP' && code !== 'EPERM')
			throw error;
		try {
			await copyFile(source, destination, constants.COPYFILE_EXCL);
		} catch (copyError) {
			if ((copyError as NodeJS.ErrnoException).code !== 'EEXIST') {
				await rm(destination, { force: true }).catch(() => {});
			}
			throw copyError;
		}
	}
}

function ignoreUnsupportedFsync(err: unknown): void {
	const code = (err as NodeJS.ErrnoException | null)?.code;
	if (code !== 'EINVAL' && code !== 'ENOTSUP' && code !== 'EROFS') throw err;
}

function resolveLeafSymlinkSync(targetPath: string): string {
	try {
		if (lstatSync(targetPath, { throwIfNoEntry: false })?.isSymbolicLink()) {
			return realpathSync(targetPath);
		}
	} catch {
		// Fall back to original path if symlink target cannot be resolved yet.
	}
	return targetPath;
}

async function resolveLeafSymlink(targetPath: string): Promise<string> {
	try {
		if ((await lstat(targetPath)).isSymbolicLink()) {
			return await realpath(targetPath);
		}
	} catch {
		// Fall back to original path if missing or symlink target cannot be resolved yet.
	}
	return targetPath;
}

export function writeJsonAtomicSync(targetPath: string, data: unknown, mode?: number): void {
	const destPath = resolveLeafSymlinkSync(targetPath);
	mkdirSync(dirname(destPath), { recursive: true });
	const tmp = `${destPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	const payload = `${JSON.stringify(data, null, 2)}\n`;
	try {
		const fd = openSync(tmp, 'w', mode);
		try {
			writeFileSync(fd, payload);
			try {
				fsyncSync(fd);
			} catch (err) {
				ignoreUnsupportedFsync(err);
			}
		} finally {
			closeSync(fd);
		}
		renameSync(tmp, destPath);
	} catch (err) {
		try {
			rmSync(tmp, { force: true });
		} catch {
			// Best-effort cleanup
		}
		throw err;
	}
}

export async function writeJsonAtomic(
	targetPath: string,
	data: unknown,
	mode?: number
): Promise<void> {
	const destPath = await resolveLeafSymlink(targetPath);
	await mkdir(dirname(destPath), { recursive: true });
	const tmp = `${destPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	const payload = `${JSON.stringify(data, null, 2)}\n`;
	try {
		const handle = await open(tmp, 'w', mode);
		try {
			await handle.writeFile(payload);
			await handle.sync().catch(ignoreUnsupportedFsync);
		} finally {
			await handle.close();
		}
		await rename(tmp, destPath);
	} catch (err) {
		await rm(tmp, { force: true }).catch(() => {});
		throw err;
	}
}

export async function withTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
	let timer: ReturnType<typeof setTimeout> | undefined;
	try {
		return await Promise.race([
			promise,
			new Promise<T>((resolvePromise) => {
				timer = setTimeout(() => resolvePromise(fallback), ms);
			})
		]);
	} finally {
		if (timer) clearTimeout(timer);
	}
}
