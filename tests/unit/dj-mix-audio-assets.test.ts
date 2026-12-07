// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it } from 'vitest';
import {
	mkdtempSync,
	writeFileSync,
	readFileSync,
	rmSync,
	chmodSync,
	symlinkSync,
	mkdirSync
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDjMixAudioAssetService } from '../../src/lib/server/dj-mix-audio-assets.ts';
function wav() {
	const bytes = Buffer.alloc(44 + 1600);
	bytes.write('RIFF');
	bytes.writeUInt32LE(bytes.length - 8, 4);
	bytes.write('WAVEfmt ', 8);
	bytes.writeUInt32LE(16, 16);
	bytes.writeUInt16LE(1, 20);
	bytes.writeUInt16LE(1, 22);
	bytes.writeUInt32LE(8000, 24);
	bytes.writeUInt32LE(16000, 28);
	bytes.writeUInt16LE(2, 32);
	bytes.writeUInt16LE(16, 34);
	bytes.write('data', 36);
	bytes.writeUInt32LE(1600, 40);
	return bytes;
}
it('admits reusable audio by path/upload with stable identity, tenant isolation and immutable-byte verification', async () => {
	const root = mkdtempSync(join(tmpdir(), 'audio-asset-'));
	const original = join(root, 'callout.wav');
	writeFileSync(original, wav());
	const options = {
		tenantRef: 'tenant-one',
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [root],
		ffmpegPath: process.env.MEDIA_STUDIO_FFMPEG_PATH,
		ffprobePath: process.env.MEDIA_STUDIO_FFPROBE_PATH
	};
	const service = createDjMixAudioAssetService(options);
	try {
		const asset = await service.importAsset({ sourcePath: original });
		expect(asset.kind).toBe('audio');
		expect(asset.sourceDurationSeconds).toBeCloseTo(0.1);
		expect(readFileSync(asset.filePath)).toEqual(wav());
		expect((await service.importAsset({ sourcePath: original })).id).toBe(asset.id);
		async function* chunks() {
			yield wav().subarray(0, 20);
			yield wav().subarray(20);
		}
		expect(
			(
				await service.importAsset({
					fileName: 'uploaded.wav',
					chunks: chunks(),
					advertisedByteLength: wav().length
				})
			).id
		).toBe(asset.id);
		expect(
			await createDjMixAudioAssetService({ ...options, tenantRef: 'tenant-two' }).listAssets()
		).toEqual([]);
		chmodSync(asset.filePath, 0o600);
		writeFileSync(asset.filePath, Buffer.from('changed'));
		await expect(service.listAssets()).rejects.toMatchObject({
			code: 'dj_mix_audio_asset_changed'
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
it('refuses escape/symlink paths, size overflow, interrupted upload and unsupported media', async () => {
	const root = mkdtempSync(join(tmpdir(), 'audio-asset-boundary-'));
	const allowed = join(root, 'allowed');
	mkdirSync(allowed);
	const outside = join(root, 'outside.wav');
	writeFileSync(outside, wav());
	symlinkSync(outside, join(allowed, 'link.wav'));
	const service = createDjMixAudioAssetService({
		tenantRef: 'test',
		artifactRoot: join(root, 'artifacts'),
		sourceRoots: [allowed],
		maxBytes: 2000
	});
	try {
		await expect(service.importAsset({ sourcePath: outside })).rejects.toMatchObject({
			code: 'source_media_outside_configured_roots'
		});
		await expect(service.importAsset({ sourcePath: join(allowed, 'link.wav') })).rejects.toThrow();
		async function* chunks() {
			yield wav();
		}
		await expect(
			service.importAsset({ fileName: 'call.wav', chunks: chunks(), advertisedByteLength: 10 })
		).rejects.toMatchObject({ code: 'dj_mix_import_size_invalid' });
		async function* oversized() {
			yield Buffer.alloc(2001);
		}
		await expect(
			service.importAsset({ fileName: 'call.wav', chunks: oversized() })
		).rejects.toMatchObject({ code: 'dj_mix_import_size_invalid' });
		await expect(service.importAsset({ sourcePath: join(root, 'bad.mp4') })).rejects.toMatchObject({
			code: 'dj_mix_audio_asset_type_unsupported'
		});
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
