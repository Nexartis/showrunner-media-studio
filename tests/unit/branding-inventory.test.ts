// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { scanIncomingVideos } from '../../src/lib/server/branding-inventory';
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
});
