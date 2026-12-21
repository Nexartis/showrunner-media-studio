// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ricDiskSource } from '../../src/lib/server/ric-disk-source';

const storage = vi.hoisted(() => {
	const constants = {
		O_RDONLY: 0,
		O_NOFOLLOW: 0x20000
	};
	const attributes = {
		size: 2 ** 33 + 37,
		ino: 8,
		dev: 1,
		mtimeMs: 12,
		ctimeMs: 12,
		isFile: () => true,
		isSymbolicLink: () => false
	};
	const lstatSync = vi.fn(() => ({ ...attributes }));
	const read = vi.fn(async (dest: Uint8Array, offset: number, length: number, position: number) => {
		const bytesRead = Math.min(length, 4);
		for (let n = 0; n < bytesRead; n++) dest[offset + n] = (position + n) % 256;
		return { bytesRead };
	});
	const stat = vi.fn(async () => ({ ...attributes }));
	const close = vi.fn(async () => {});
	const open = vi.fn(async () => ({ read, stat, close }));
	return { constants, attributes, lstatSync, read, stat, close, open };
});

vi.mock('node:fs', () => ({
	constants: storage.constants,
	lstatSync: storage.lstatSync
}));
vi.mock('node:fs/promises', () => ({ open: storage.open }));

describe('disk-backed multipart sources', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		storage.lstatSync.mockImplementation(() => ({ ...storage.attributes }));
		storage.stat.mockImplementation(async () => ({ ...storage.attributes }));
		storage.open.mockImplementation(async () => ({
			read: storage.read,
			stat: storage.stat,
			close: storage.close
		}));
	});

	it('uses offsets above 8 GiB, opens with O_NOFOLLOW, and fills a slice across short positional reads', async () => {
		const source = ricDiskSource('disk', 'test.mp4', 'video/mp4');
		expect(source.size).toBe(2 ** 33 + 37);
		expect([
			...new Uint8Array(await source.slice(source.size - 6, source.size).arrayBuffer())
		]).toEqual([31, 32, 33, 34, 35, 36]);
		expect(storage.open).toHaveBeenCalledWith(
			'disk',
			storage.constants.O_RDONLY | storage.constants.O_NOFOLLOW
		);
		expect(storage.read).toHaveBeenNthCalledWith(1, expect.any(Uint8Array), 0, 6, 2 ** 33 + 31);
		expect(storage.read).toHaveBeenNthCalledWith(2, expect.any(Uint8Array), 4, 2, 2 ** 33 + 35);
		expect(storage.close).toHaveBeenCalledOnce();
		expect(() => source.slice(0, source.size + 1)).toThrow('Invalid upload slice');
	});

	it('rejects symlinks and non-regular files fail-closed', async () => {
		storage.lstatSync.mockReturnValueOnce({
			...storage.attributes,
			isFile: () => false,
			isSymbolicLink: () => true
		});
		expect(() => ricDiskSource('link.mp4', 'link.mp4', 'video/mp4')).toThrow(
			'symbolic links are not allowed'
		);

		storage.lstatSync.mockReturnValueOnce({
			...storage.attributes,
			isFile: () => false,
			isSymbolicLink: () => false
		});
		expect(() => ricDiskSource('fifo.mp4', 'fifo.mp4', 'video/mp4')).toThrow(
			'Invalid upload source'
		);

		const source = ricDiskSource('disk', 'test.mp4', 'video/mp4');
		storage.open.mockRejectedValueOnce(Object.assign(new Error('ELOOP'), { code: 'ELOOP' }));
		await expect(source.slice(0, 8).arrayBuffer()).rejects.toThrow('symbolic link rejected');

		storage.stat.mockResolvedValueOnce({ ...storage.attributes, isFile: () => false });
		await expect(source.slice(0, 8).arrayBuffer()).rejects.toThrow('no longer a regular file');
	});

	it('rejects expectedStat drift, replacement, in-place changes and premature EOF', async () => {
		const expected = {
			dev: storage.attributes.dev,
			ino: storage.attributes.ino,
			size: storage.attributes.size,
			mtimeMs: storage.attributes.mtimeMs,
			ctimeMs: storage.attributes.ctimeMs
		};
		expect(() =>
			ricDiskSource('disk', 'test.mp4', 'video/mp4', undefined, { ...expected, ino: 99 })
		).toThrow('changed on disk');
		expect(() =>
			ricDiskSource('disk', 'test.mp4', 'video/mp4', undefined, { ...expected, size: 123 })
		).toThrow('changed on disk');
		expect(() =>
			ricDiskSource('disk', 'test.mp4', 'video/mp4', undefined, { ...expected, mtimeMs: 999 })
		).toThrow('changed on disk');

		const source = ricDiskSource('disk', 'test.mp4', 'video/mp4', undefined, expected);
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
