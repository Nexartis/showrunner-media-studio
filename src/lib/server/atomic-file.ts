// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.
//
// Shared atomic file & timeout helpers used across server modules.

import { randomUUID } from 'node:crypto';
import { constants, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { copyFile, link, mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

// Some SMB volumes cannot link files. Both paths must preserve no-overwrite semantics.
export async function linkOrCopyExclusive(source: string, destination: string): Promise<void> {
	try {
		await link(source, destination);
	} catch (error) {
		const code = (error as NodeJS.ErrnoException).code;
		if (code !== 'EXDEV' && code !== 'ENOTSUP' && code !== 'EOPNOTSUPP') throw error;
		await copyFile(source, destination, constants.COPYFILE_EXCL);
	}
}

export function writeJsonAtomicSync(targetPath: string, data: unknown, mode?: number): void {
	mkdirSync(dirname(targetPath), { recursive: true });
	const tmp = `${targetPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try {
		writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, mode ? { mode } : undefined);
		renameSync(tmp, targetPath);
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
	await mkdir(dirname(targetPath), { recursive: true });
	const tmp = `${targetPath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
	try {
		await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, mode ? { mode } : undefined);
		await rename(tmp, targetPath);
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
