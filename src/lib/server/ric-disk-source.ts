// SPDX-License-Identifier: MIT
import { statSync } from 'node:fs';
import { open } from 'node:fs/promises';

/** Use the filesystem's full size and positional reads. Some Node 22 builds truncate
 * openAsBlob().size to 32 bits, silently uploading only the beginning of a wheel. */
export function ricDiskSource(path: string, name: string, type: string, expectedSha256?: string) {
	const initial = statSync(path);
	if (!initial.isFile() || !Number.isSafeInteger(initial.size))
		throw new Error('Invalid upload source');
	return {
		name,
		type,
		size: initial.size,
		expectedSha256,
		slice(start: number, end: number) {
			if (
				!Number.isSafeInteger(start) ||
				!Number.isSafeInteger(end) ||
				start < 0 ||
				start > end ||
				end > initial.size
			)
				throw new RangeError('Invalid upload slice');
			return {
				async arrayBuffer() {
					const file = await open(path, 'r');
					try {
						const check = async () => {
							const st = await file.stat();
							if (
								st.dev !== initial.dev ||
								st.ino !== initial.ino ||
								st.size !== initial.size ||
								st.mtimeMs !== initial.mtimeMs ||
								st.ctimeMs !== initial.ctimeMs
							) {
								throw new Error('Upload source changed on disk');
							}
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
