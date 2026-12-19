// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	symlinkSync,
	utimesSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	findBrandedPath,
	indexBrandedPaths,
	inventoryFileSha256,
	rememberDownloadHash,
	sha256FileSync,
	computeContextFlags,
	resolveDisplayDimensions,
	scanIncomingVideos
} from '../../src/lib/server/branding-inventory';
import {
	buildCollectionStandardArgs,
	resolveWatermarkLogoPath
} from '../../scripts/brand-showrunner-video.mjs';

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
	delete process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE;
	delete process.env.MEDIA_STUDIO_LABEL_MANIFEST;
});

describe('branding inventory', () => {
	it('reuses a completed download via its canonical path and checks file changes', async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), 'inventory-cache-')));
		roots.push(root);
		const cache = join(root, 'hashes.json');
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = cache;
		const source = join(root, 'source.mp4');
		const alias = join(root, 'legacy.mp4');
		writeFileSync(source, 'first');
		symlinkSync(source, alias);
		const digest = createHash('sha256').update('first').digest('hex');
		rememberDownloadHash(alias, 4, digest);
		rememberDownloadHash(alias, 5, 'invalid');
		expect(existsSync(cache)).toBe(false);
		rememberDownloadHash(alias, 5, digest);
		expect(JSON.parse(readFileSync(cache, 'utf8'))[source].sha256).toBe(digest);
		expect(await inventoryFileSha256(source)).toBe(digest);
		writeFileSync(source, 'other');
		utimesSync(source, 123456789, 123456789);
		expect(await inventoryFileSha256(source)).toBe(sha256FileSync(source));
		expect(JSON.parse(readFileSync(cache, 'utf8'))[source].sha256).not.toBe(digest);
	});

	it('keeps inventory hints separate from full verification and recovers a corrupt cache', async () => {
		const root = realpathSync(mkdtempSync(join(tmpdir(), 'inventory-cache-')));
		roots.push(root);
		const cache = join(root, 'hashes.json');
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = cache;
		const source = join(root, 'source.mp4');
		writeFileSync(source, 'bytes');
		rememberDownloadHash(source, 5, 'a'.repeat(64));
		expect(await inventoryFileSha256(source)).toBe('a'.repeat(64));
		expect(sha256FileSync(source)).not.toBe('a'.repeat(64));
		writeFileSync(cache, 'malformed');
		expect(await inventoryFileSha256(source)).toBe(sha256FileSync(source));
		await expect(inventoryFileSha256(join(root, 'missing'))).rejects.toThrow();
	});
	it('indexes the newest valid output, respecting label priority and ignoring incomplete renders', () => {
		const root = mkdtempSync(join(tmpdir(), 'brand-lookup-'));
		roots.push(root);
		for (const dir of ['_branded_01', '_branded_02', '_branded_03']) mkdirSync(join(root, dir));
		writeFileSync(join(root, '_branded_03', 'Clip__bumper.mp4'), '');
		writeFileSync(join(root, '_branded_02', 'Clip__music-video.mp4'), '2');
		writeFileSync(join(root, '_branded_02', 'Clip__bumper.mp4'), '2');
		writeFileSync(join(root, '_branded_01', 'Clip__short-episodic.mp4'), '1');
		const index = indexBrandedPaths(root);
		expect(findBrandedPath(root, 'Clip.mov', index)).toBe(
			join(root, '_branded_02', 'Clip__bumper.mp4')
		);
		expect(findBrandedPath(root, 'Another.mp4', index)).toBeNull();
	});
	it('loads the label manifest, normalizes handles and finds the branded copy', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-inventory-'));
		roots.push(root);
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'hashes.json');
		const source = join(root, 'Artist - Work.mp4');
		writeFileSync(source, 'not a real video');
		writeFileSync(
			join(root, '_label-manifest.json'),
			JSON.stringify([
				{
					source,
					title: 'Work',
					creator: 'Artist',
					handles: '@artist',
					platform: 'X',
					template: 'aimvs-music-video-v1'
				}
			])
		);
		mkdirSync(join(root, '_branded_test'));
		writeFileSync(join(root, '_branded_test', 'Artist - Work__music-video.mp4'), 'branded');
		const result = scanIncomingVideos(root);
		expect(result.manifestPath).toBe(join(root, '_label-manifest.json'));
		expect(result.items).toHaveLength(1);
		expect(result.items[0]).toMatchObject({
			fileName: 'Artist - Work.mp4',
			brandedPath: join(root, '_branded_test', 'Artist - Work__music-video.mp4'),
			label: {
				title: 'Work',
				artist: 'Artist',
				handle: 'X: @artist',
				platform: 'X',
				template: 'aimvs-music-video-v1'
			}
		});
		expect(result.items[0].sourceSha256).toMatch(/^[a-f0-9]{64}$/);
		expect(result.items[0].probeError).toBeTruthy();
	});

	it('marks a zero-byte source and test filenames instead of hiding them', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-inventory-'));
		roots.push(root);
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'hashes.json');
		writeFileSync(join(root, 'Temp_Dev_Test.mp4'), '');
		const result = scanIncomingVideos(root);
		expect(result.items).toHaveLength(1);
		expect(result.items[0].isTest).toBe(true);
		expect(result.items[0].byteLength).toBe(0);
		expect(result.items[0].probeError).toBe('zero_byte_source');
	});

	it('uses neutral Unknown Creator fallback and omits watermark logo unless explicitly provided', () => {
		const root = mkdtempSync(join(tmpdir(), 'branding-neutral-'));
		roots.push(root);
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'hashes.json');
		const source = join(root, 'StandaloneVideo.mp4');
		writeFileSync(source, 'not a real video');
		const result = scanIncomingVideos(root);
		expect(result.items).toHaveLength(1);
		expect(result.items[0].label.artist).toBe('Unknown Creator');

		// Never silently default to AIMVS watermark logo assets
		expect(resolveWatermarkLogoPath(undefined, {})).toBeNull();
		expect(resolveWatermarkLogoPath(join(root, 'does-not-exist.png'), {})).toBeNull();

		const customLogo = join(root, 'custom-logo.png');
		writeFileSync(customLogo, 'png-bytes');
		expect(resolveWatermarkLogoPath(customLogo, {})).toBe(customLogo);
		expect(resolveWatermarkLogoPath(undefined, { SHOWRUNNER_WATERMARK_LOGO_PATH: customLogo })).toBe(customLogo);

		const builtNoLogo = buildCollectionStandardArgs({
			source,
			outputFile: join(root, 'out.mp4'),
			durationSeconds: 60,
			logoPath: null,
			fontPath: '/tmp/font.ttf',
			encoder: 'software-h264',
			attribution: { title: 'Test', creator: 'Unknown Creator', platform: 'X', handles: '' }
		});
		expect(builtNoLogo.overlays).not.toContain('aimvs-channel-mark');
		expect(builtNoLogo.args.filter((a: string) => a === '-i')).toHaveLength(1);
	});

	it('respects Display Matrix / rotate metadata so rotated 16:9 MOV videos are not tagged Vertical or Below 720p', () => {
		// QuickTime / iPhone landscape video stored as 1080x1920 with Display Matrix rotation: 90
		const rotatedMov = resolveDisplayDimensions({
			width: 1080,
			height: 1920,
			side_data_list: [{ rotation: 90 }]
		});
		expect(rotatedMov).toEqual({ width: 1920, height: 1080 });
		expect(
			computeContextFlags({
				title: 'prfct$ns - [seven]',
				durationSeconds: 238,
				width: rotatedMov.width,
				height: rotatedMov.height,
				audioCodec: 'aac',
				probeError: null
			})
		).toEqual([]);

		// Legacy stream tag rotation (-90 / 270) also swaps width & height
		expect(resolveDisplayDimensions({ width: 1080, height: 1920, tags: { rotate: '-90' } })).toEqual({
			width: 1920,
			height: 1080
		});
		expect(resolveDisplayDimensions({ width: 1920, height: 1080, side_data_list: [{ rotation: 180 }] })).toEqual({
			width: 1920,
			height: 1080
		});

		// Genuine vertical 1080p / 720p video is Vertical only (not Below 720p)
		expect(
			computeContextFlags({
				title: 'Vertical HD',
				durationSeconds: 180,
				width: 1080,
				height: 1920,
				audioCodec: 'aac',
				probeError: null
			})
		).toEqual(['vertical_aspect']);
		expect(
			computeContextFlags({
				title: 'Vertical 720p',
				durationSeconds: 180,
				width: 720,
				height: 1280,
				audioCodec: 'aac',
				probeError: null
			})
		).toEqual(['vertical_aspect']);

		// True SD video still flags below_720p
		expect(
			computeContextFlags({
				title: 'SD Clip',
				durationSeconds: 180,
				width: 640,
				height: 480,
				audioCodec: 'aac',
				probeError: null
			})
		).toEqual(['below_720p']);
	});
});
