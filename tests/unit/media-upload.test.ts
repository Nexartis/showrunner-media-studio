// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mediaSha256 } from '$lib/intake/media-digest';
import { validMediaSize } from '$lib/server/intake/media-size';
import { custodyRemoteSourceMedia } from '$lib/server/intake/source-media-node';
import { classifiedFilesystemRefusal, desktopRequestBody } from '$lib/server/local-request-guard';

vi.mock('node:fs', async (importOriginal) => ({
	...(await importOriginal<typeof import('node:fs')>()),
	statfsSync: () => ({ bavail: 32n, bsize: 1024n ** 3n })
}));

const GiB = 1024 ** 3;
const roots: string[] = [];
afterEach(() => {
	for (const directory of roots.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('media upload size and integrity', () => {
	it('computes the same custody digest across chunks without whole-file reads', async () => {
		const data = Buffer.alloc(256 * 1024 + 3, 0x3a);
		const file = new Blob([data]);
		const readAll = vi.spyOn(file, 'arrayBuffer').mockRejectedValue(new Error('whole file read'));
		expect(await mediaSha256(file)).toEqual(createHash('sha256').update(data).digest('hex'));
		expect(readAll).not.toHaveBeenCalled();
	});

	it('refuses an incomplete stream before authorizing the upload', async () => {
		const file = new Blob(['partial']);
		vi.spyOn(file, 'size', 'get').mockReturnValue(8 * GiB);
		await expect(mediaSha256(file)).rejects.toThrow('source_media_length_mismatch');
	});

	it('admits exact long-form byte lengths while honoring explicit caps', () => {
		for (const bytes of [256 * 1024 ** 2 + 1, 512 * 1024 ** 2 + 1, 2 * GiB + 1, 16 * GiB + 1]) {
			expect(validMediaSize(bytes)).toBe(true);
			expect(validMediaSize(bytes, bytes)).toBe(true);
			expect(validMediaSize(bytes, bytes - 1)).toBe(false);
		}
		for (const invalid of [0, -1, 2.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])
			expect(validMediaSize(invalid)).toBe(false);
	});

	it.each([
		[16 * GiB + 1, undefined, 'source_media_length_mismatch'],
		[undefined, 2, 'source_media_size_invalid'],
		[2, undefined, 'source_media_length_mismatch']
	] as const)(
		'validates declared length %s and explicit limit %s during custody',
		async (advertisedByteLength, maxBytes, refusal) => {
			const artifactRoot = mkdtempSync(join(tmpdir(), 'media-intake-'));
			roots.push(artifactRoot);
			async function* chunks() {
				yield Buffer.from('abc');
			}
			await expect(
				custodyRemoteSourceMedia({
					chunks: chunks(),
					advertisedByteLength,
					maxBytes,
					artifactRoot,
					sourceFileName: 'large.mp4',
					ffmpegPath: 'unused',
					ffprobePath: 'unused',
					timeoutMs: 1_000
				})
			).rejects.toThrow(refusal);
			expect(readdirSync(join(artifactRoot, 'sources', 'sha256', '.tmp'))).toEqual([]);
		}
	);

	it('rejects a known storage shortfall before reading the source', async () => {
		const artifactRoot = mkdtempSync(join(tmpdir(), 'media-capacity-'));
		roots.push(artifactRoot);
		const read = vi.fn();
		async function* chunks() {
			read();
			yield Buffer.from('abc');
		}
		await expect(
			custodyRemoteSourceMedia({
				chunks: chunks(),
				advertisedByteLength: 32 * GiB + 1,
				artifactRoot,
				sourceFileName: 'large.mp4',
				ffmpegPath: 'unused',
				ffprobePath: 'unused',
				timeoutMs: 1_000
			})
		).rejects.toMatchObject({ code: 'ENOSPC' });
		expect(read).not.toHaveBeenCalled();
		expect(classifiedFilesystemRefusal({ code: 'ENOSPC' })).toMatchObject({ status: 507 });
	});
});

describe('desktop raw upload boundaries', () => {
	function request(path: string, type: string, length?: number) {
		return new Request('http://127.0.0.1' + path, {
			method: 'POST',
			headers: {
				'content-type': type,
				...(length === undefined ? {} : { 'content-length': String(length) })
			},
			body: '12345'
		});
	}
	it.each([
		'/api/local/intake/source/stream',
		'/api/local/dj-mix/import',
		'/api/local/dj-mix/assets',
		'/api/local/dj-mix/audio-assets'
	])('passes only raw requests to %s without a whole-file budget', (path) => {
		for (const size of [undefined, 2 * GiB + 1]) {
			const raw = request(path, 'application/octet-stream', size);
			expect(desktopRequestBody(raw, path)).toBe(raw);
		}
		const other = request(path + '/nested', 'application/octet-stream', 2 * GiB + 1);
		expect(desktopRequestBody(other, path + '/nested')).toMatchObject({ status: 413 });
	});

	it('counts both declared and chunked JSON on mixed-use routes', async () => {
		const path = '/api/local/dj-mix/import';
		const json = 'application/json; charset=utf-8';
		expect(desktopRequestBody(request(path, json, 5), path, 4)).toMatchObject({ status: 413 });
		await expect(desktopRequestBody(request(path, json), path, 4).text()).rejects.toMatchObject({
			status: 413
		});
		expect(await desktopRequestBody(request(path, json), path, 5).text()).toBe('12345');
	});
});
