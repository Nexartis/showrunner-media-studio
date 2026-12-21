// SPDX-License-Identifier: MIT
import { statfsSync } from 'node:fs';

// Uploads are streamed. Only a caller's explicit policy and exact byte accounting
// constrain the source size. Check actual free space before staging known lengths.
export function validMediaSize(bytes: number, limit?: number): boolean {
	return Number.isSafeInteger(bytes) && bytes > 0 && (limit === undefined || bytes <= limit);
}

export function assertMediaSpace(directory: string, bytes?: number): void {
	if (bytes === undefined) return;
	const { bavail, bsize } = statfsSync(directory, { bigint: true });
	if (BigInt(bytes) > bavail * bsize) {
		throw Object.assign(new Error('Insufficient media storage space.'), { code: 'ENOSPC' });
	}
}
