// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import { ricDiskSource } from '../../src/lib/server/ric-disk-source';

const storage = vi.hoisted(() => {
	const attributes = {
		size: 2 ** 33 + 37,
		ino: 8,
		dev: 1,
		mtimeMs: 12,
		ctimeMs: 12,
		isFile: () => true
	};
	const read = vi.fn(async (dest: Uint8Array, offset: number, length: number, position: number) => {
		const bytesRead = Math.min(length, 4);
		for (let n = 0; n < bytesRead; n++) dest[offset + n] = (position + n) % 256;
		return { bytesRead };
	});
	const stat = vi.fn(async () => ({ ...attributes }));
	const close = vi.fn(async () => {});
	return { attributes, read, stat, close };
});

vi.mock('node:fs', () => ({ statSync: () => ({ ...storage.attributes }) }));
vi.mock('node:fs/promises', () => ({ open: async () => storage }));

describe('disk-backed multipart sources', () => {
	it('uses offsets above 8 GiB and fills a slice across short positional reads', async () => {
		const source = ricDiskSource('disk', 'test.mp4', 'video/mp4');
		expect(source.size).toBe(2 ** 33 + 37);
		expect([
			...new Uint8Array(await source.slice(source.size - 6, source.size).arrayBuffer())
		]).toEqual([31, 32, 33, 34, 35, 36]);
		expect(storage.read).toHaveBeenNthCalledWith(1, expect.any(Uint8Array), 0, 6, 2 ** 33 + 31);
		expect(storage.read).toHaveBeenNthCalledWith(2, expect.any(Uint8Array), 4, 2, 2 ** 33 + 35);
		expect(storage.close).toHaveBeenCalledOnce();
		expect(() => source.slice(0, source.size + 1)).toThrow('Invalid upload slice');
	});

	it('rejects replacement, in-place changes and premature EOF', async () => {
		const source = ricDiskSource('disk', 'test.mp4', 'video/mp4');
		storage.stat.mockResolvedValueOnce({ ...storage.attributes, ino: 9 });
		await expect(source.slice(0, 8).arrayBuffer()).rejects.toThrow('changed on disk');
		storage.stat
			.mockResolvedValueOnce(storage.attributes)
			.mockResolvedValueOnce({ ...storage.attributes, ctimeMs: 22 });
		await expect(source.slice(0, 8).arrayBuffer()).rejects.toThrow('changed on disk');
		storage.read.mockResolvedValueOnce({ bytesRead: 0 });
		await expect(source.slice(0, 8).arrayBuffer()).rejects.toThrow('Unexpected end');
	});
});
