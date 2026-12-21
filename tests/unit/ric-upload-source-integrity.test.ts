// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { lstat, mkdtemp, open, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ricDiskSource } from '../../src/lib/server/ric-disk-source';
import { UploadPipeline } from '../../src/lib/server/ric-upload-pipeline';

const bytes = Uint8Array.from([1, 2, 3, 4, 5, 6]);
const filename = 'fixture.mp4';
const mimeType = 'video/mp4';
const metadata = { title: 'Fixture', filename, mimeType, fileSize: bytes.length };
const expectedSha256 = createHash('sha256').update(bytes).digest('hex');

function pipeline(fetchFn: typeof fetch): UploadPipeline {
	return new UploadPipeline({
		gatewayUrl: 'https://gateway.example.invalid',
		accessToken: 'fixture',
		fetchFn,
		dupCheckRetries: 0
	});
}

describe('verified wheel upload source', () => {
	it('reads a real sparse-file marker beyond 8 GiB', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ric-large-offset-'));
		try {
			const path = join(dir, filename);
			const markerOffset = 2 ** 33 + 13;
			const file = await open(path, 'w');
			try {
				await file.write(bytes, 0, bytes.length, markerOffset);
			} finally {
				await file.close();
			}
			const source = ricDiskSource(path, filename, mimeType);
			expect(source.size).toBe(markerOffset + bytes.length);
			expect(new Uint8Array(await source.slice(markerOffset, source.size).arrayBuffer())).toEqual(
				bytes
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('rejects symlink paths and symlink-swap TOCTOU on disk fail-closed', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ric-symlink-'));
		try {
			const targetPath = join(dir, 'target.mp4');
			const decoyPath = join(dir, 'decoy.mp4');
			const linkPath = join(dir, 'link.mp4');
			await writeFile(targetPath, bytes);
			await writeFile(decoyPath, Uint8Array.from([9, 8, 7, 6, 5, 4]));
			await symlink(targetPath, linkPath);

			expect(() => ricDiskSource(linkPath, filename, mimeType)).toThrow(
				'symbolic links are not allowed'
			);

			const source = ricDiskSource(targetPath, filename, mimeType);
			await unlink(targetPath);
			await symlink(decoyPath, targetPath);
			await expect(source.slice(0, bytes.length).arrayBuffer()).rejects.toThrow(
				'symbolic link rejected'
			);
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('rejects expectedStat drift and atomic file replacement on disk fail-closed', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ric-stat-drift-'));
		try {
			const filePath = join(dir, filename);
			const replacementPath = join(dir, 'replacement.mp4');
			await writeFile(filePath, bytes);
			const measured = await lstat(filePath);
			const expectedStat = {
				dev: measured.dev,
				ino: measured.ino,
				size: measured.size,
				mtimeMs: measured.mtimeMs,
				ctimeMs: measured.ctimeMs
			};

			expect(() =>
				ricDiskSource(filePath, filename, mimeType, expectedSha256, {
					...expectedStat,
					ino: expectedStat.ino + 1
				})
			).toThrow('changed on disk');
			expect(() =>
				ricDiskSource(filePath, filename, mimeType, expectedSha256, {
					...expectedStat,
					size: expectedStat.size + 1
				})
			).toThrow('changed on disk');
			expect(() =>
				ricDiskSource(filePath, filename, mimeType, expectedSha256, {
					...expectedStat,
					mtimeMs: expectedStat.mtimeMs + 1000
				})
			).toThrow('changed on disk');

			const source = ricDiskSource(filePath, filename, mimeType, expectedSha256, expectedStat);
			expect(new Uint8Array(await source.slice(0, bytes.length).arrayBuffer())).toEqual(bytes);

			await writeFile(replacementPath, Uint8Array.from([6, 5, 4, 3, 2, 1]));
			await rename(replacementPath, filePath);
			await expect(source.slice(0, bytes.length).arrayBuffer()).rejects.toThrow('changed on disk');
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('sends only the verified SHA to the Gateway and refuses a changed master before preflight', async () => {
		const dir = await mkdtemp(join(tmpdir(), 'ric-master-sha-'));
		try {
			const path = join(dir, filename);
			await writeFile(path, bytes);
			const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
				expect(init?.body).toEqual(expect.any(String));
				const body = JSON.parse(String(init?.body));
				if (String(input).endsWith('/check-duplicate')) {
					expect(body.fileHash).toBe(expectedSha256);
					return Response.json({ success: true, data: { isDuplicate: false } });
				}
				if (String(input).endsWith('/init')) {
					expect(body.fileHash).toBe(expectedSha256);
					return Response.json({
						success: true,
						data: { uploadId: 'existing', storageKey: 'fixture' }
					});
				}
				expect(String(input)).toMatch(/\/finalize$/);
				expect(body.metadata.fileHash).toBe(expectedSha256);
				return Response.json({ success: true, data: { draftId: 'fixture' } });
			});
			const valid = ricDiskSource(path, filename, mimeType, expectedSha256);
			await expect(pipeline(fetchFn).start(valid, metadata).complete).resolves.toMatchObject({
				fileHash: expectedSha256
			});
			expect(fetchFn).toHaveBeenCalledTimes(3);

			fetchFn.mockClear();
			await writeFile(path, Uint8Array.from([1, 2, 3, 4, 5, 7]));
			const changed = ricDiskSource(path, filename, mimeType, expectedSha256);
			await expect(pipeline(fetchFn).start(changed, metadata).complete).rejects.toThrow(
				'verified master'
			);
			expect(fetchFn).not.toHaveBeenCalled();
		} finally {
			await rm(dir, { recursive: true, force: true });
		}
	});

	it('rejects a short hash read before preflight', async () => {
		const fetchFn = vi.fn<typeof fetch>();
		const source = {
			name: filename,
			type: mimeType,
			size: bytes.length,
			expectedSha256,
			slice: () => ({ arrayBuffer: async () => bytes.slice(0, 5).buffer })
		};
		await expect(pipeline(fetchFn).start(source, metadata).complete).rejects.toThrow(
			'Short read while hashing'
		);
		expect(fetchFn).not.toHaveBeenCalled();
	});

	it('refuses to send or finalize a short multipart slice after verification', async () => {
		const requests: string[] = [];
		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const path = new URL(String(input)).pathname;
			requests.push(path);
			if (path.endsWith('/check-duplicate')) {
				return Response.json({ success: true, data: { isDuplicate: false } });
			}
			expect(path).toBe('/api/upload/init');
			return Response.json({
				success: true,
				data: { uploadId: 'fixture-upload', storageKey: 'fixture' }
			});
		});
		let reads = 0;
		const source = {
			name: filename,
			type: mimeType,
			size: bytes.length,
			expectedSha256,
			slice: () => ({ arrayBuffer: async () => (++reads === 1 ? bytes : bytes.slice(0, 5)).buffer })
		};
		await expect(pipeline(fetchFn).start(source, metadata).complete).rejects.toThrow(
			'Short read while uploading'
		);
		expect(requests).toEqual(['/api/upload/check-duplicate', '/api/upload/init']);
	});
});
