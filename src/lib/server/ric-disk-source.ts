// SPDX-License-Identifier: MIT
import { constants, lstatSync } from 'node:fs';
import { open, type FileHandle } from 'node:fs/promises';

export interface RicDiskSourceExpectedStat {
	readonly dev: number;
	readonly ino: number;
	readonly size: number;
	readonly mtimeMs: number;
	readonly ctimeMs: number;
}

const OPEN_READ_NOFOLLOW_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

function assertRegularFileStat(st: {
	isFile(): boolean;
	isSymbolicLink?: () => boolean;
	size: number;
}): void {
	if (typeof st.isSymbolicLink === 'function' && st.isSymbolicLink()) {
		throw new Error('Invalid upload source: symbolic links are not allowed');
	}
	if (!st.isFile() || !Number.isSafeInteger(st.size)) {
		throw new Error('Invalid upload source');
	}
}

function assertExpectedStatMatches(
	actual: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number },
	expected: RicDiskSourceExpectedStat
): void {
	if (
		actual.dev !== expected.dev ||
		actual.ino !== expected.ino ||
		actual.size !== expected.size ||
		actual.mtimeMs !== expected.mtimeMs ||
		actual.ctimeMs !== expected.ctimeMs
	) {
		throw new Error('Upload source changed on disk');
	}
}

/** Use the filesystem's full size and positional reads. Some Node 22 builds truncate
 * openAsBlob().size to 32 bits, silently uploading only the beginning of a wheel. */
export function ricDiskSource(
	path: string,
	name: string,
	type: string,
	expectedSha256?: string,
	expectedStat?: RicDiskSourceExpectedStat
) {
	const initial = lstatSync(path);
	assertRegularFileStat(initial);
	const expected: RicDiskSourceExpectedStat = expectedStat
		? {
				dev: expectedStat.dev,
				ino: expectedStat.ino,
				size: expectedStat.size,
				mtimeMs: expectedStat.mtimeMs,
				ctimeMs: expectedStat.ctimeMs
			}
		: {
				dev: initial.dev,
				ino: initial.ino,
				size: initial.size,
				mtimeMs: initial.mtimeMs,
				ctimeMs: initial.ctimeMs
			};
	assertExpectedStatMatches(initial, expected);

	return {
		name,
		type,
		size: expected.size,
		expectedSha256,
		slice(start: number, end: number) {
			if (
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(end) ||
				start < 0 ||
				start > end ||
				end > expected.size
			)
				throw new RangeError('Invalid upload slice');
			return {
				async arrayBuffer() {
					let file: FileHandle;
					try {
						file = await open(path, OPEN_READ_NOFOLLOW_FLAGS);
					} catch (error) {
						const code = (error as NodeJS.ErrnoException | undefined)?.code;
						if (code === 'ELOOP' || code === 'EMLINK' || code === 'EFTYPE') {
							throw new Error('Upload source changed on disk: symbolic link rejected', {
								cause: error
							});
						}
						throw error;
					}
					try {
						const check = async () => {
							const st = await file.stat();
							if (
								!st.isFile() ||
								(typeof st.isSymbolicLink === 'function' && st.isSymbolicLink())
							) {
								throw new Error('Upload source is no longer a regular file');
							}
							assertExpectedStatMatches(st, expected);
						};
						await check();
						const bytes = new Uint8Array(end - start);
						let offset = 0;
						while (offset < bytes.length) {
							const { bytesRead } = await file.read(
								bytes,
								offset,
								bytes.length - offset,
								start + offset
							);
							if (!bytesRead) throw new Error('Unexpected end of upload source');
							offset += bytesRead;
						}
						await check();
						return bytes.buffer;
					} finally {
						await file.close();
					}
				}
			};
		}
	};
}
