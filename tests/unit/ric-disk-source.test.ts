// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import { ricDiskSource } from '../../src/lib/server/ric-disk-source';
import { UploadPipeline } from '../../src/lib/server/ric-upload-pipeline';

const storage = vi.hoisted(() => {
	const attributes = { size: 2 ** 33 + 37, ino: 8, dev: 1, mtimeMs: 12, isFile: () => true };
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

describe('desktop multipart upload sources', () => {
	it('uses full offsets beyond 8 GiB even with short reads', async () => {
		const f = ricDiskSource('disk', 'test.mp4', 'video/mp4');
		expect(f.size).toBe(2 ** 33 + 37);
		expect([...new Uint8Array(await f.slice(f.size - 6, f.size).arrayBuffer())]).toEqual([
			31, 32, 33, 34, 35, 36
		]);
		expect(storage.read.mock.calls[0][3]).toBe(2 ** 33 + 31);
		expect(storage.close).toHaveBeenCalledOnce();
		expect(() => f.slice(0, f.size + 1)).toThrow('Invalid upload slice');
	});

	it('fails if a file changes or becomes unreadable', async () => {
		const f = ricDiskSource('disk', 'test.mp4', 'video/mp4');
		storage.stat.mockResolvedValueOnce({ ...storage.attributes, mtimeMs: 22 });
		await expect(f.slice(0, 8).arrayBuffer()).rejects.toThrow('changed on disk');
		storage.read.mockResolvedValueOnce({ bytesRead: 0 });
		await expect(f.slice(0, 8).arrayBuffer()).rejects.toThrow('Unexpected end');
	});

	it('refuses a digest mismatch before making gateway requests', async () => {
		const fetchFn = vi.fn();
		const pipeline = new UploadPipeline({
			gatewayUrl: 'https://example.invalid',
			accessToken: 'test',
			fetchFn
		});
		const source = { ...ricDiskSource('disk', 'test.mp4', 'video/mp4', '0'.repeat(64)), size: 8 };
		const job = pipeline.start(source, {
			title: 'Test',
			filename: source.name,
			fileSize: 8,
			mimeType: source.type
		});
		await expect(job.complete).rejects.toThrow('verified master');
		expect(fetchFn).not.toHaveBeenCalled();
	});
});
