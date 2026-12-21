// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { classifyContentTemplateAndTags } from './branding-classification';
import {
	brandingStore,
	closeBrandingStore,
	listBrandingReviews,
	projectBrandingReviewList,
	resolveEffectiveBrandingPreset
} from './branding-service';
import { isSoundRoomSource, resolveSoundRoomSourcePath } from './soundroom-cards';
import {
	SOUNDROOM_LOWER_THIRD_MAX_DURATION_SECONDS,
	buildSoundRoomStandardArgs,
	extractSoundRoomAtHandle,
	formatSoundRoomSubline,
	resolveSoundRoomWatermarkPath
} from '../../../scripts/brand-showrunner-video.mjs';
import {
	buildSoundRoomCardArgs,
	resolveSoundRoomCardAssets
} from '../../../scripts/render-soundroom-cards.mjs';

const STATIC_FONT = join(process.cwd(), 'static', 'fonts', 'poppins-500-normal.ttf');

describe('The SoundRoom branding & card generation', () => {
	it('routes upload.thesoundroom.link / ot89 sources exclusively to soundroom-standard while keeping AIMV intact', () => {
		expect(isSoundRoomSource({ sourceHost: 'upload.thesoundroom.link' })).toBe(true);
		expect(isSoundRoomSource({ sourceHost: 'thesoundroom.link' })).toBe(true);
		expect(isSoundRoomSource({ showrunnerSlug: 'ot89' })).toBe(true);
		expect(
			isSoundRoomSource({
				sourcePath: '/intake/upload.thesoundroom.link/2026-12-21/set.mp4'
			})
		).toBe(true);
		expect(isSoundRoomSource({ sourceHost: 'musicvideoshow.ai' })).toBe(false);
		expect(
			isSoundRoomSource({
				sourcePath: '/intake/musicvideoshow.ai/2026-12-21/video.mp4'
			})
		).toBe(false);

		const srClassified = classifyContentTemplateAndTags({
			title: 'Electric Noel',
			fileName: 'electric-noel.mp4',
			sourceHost: 'upload.thesoundroom.link',
			durationSeconds: 3943
		});
		expect(srClassified.template).toBe('soundroom-standard');
		expect(srClassified.reason).toBe('soundroom_source');

		const aimvClassified = classifyContentTemplateAndTags({
			title: 'Holiday Lights',
			fileName: 'holiday-lights.mp4',
			sourceHost: 'musicvideoshow.ai',
			durationSeconds: 210
		});
		expect(aimvClassified.template).toBe('collection-standard');

		expect(
			resolveEffectiveBrandingPreset({
				template: 'collection-standard',
				sourcePath: '/intake/upload.thesoundroom.link/2026-12-21/track.mp4'
			})
		).toBe('soundroom-standard');
		expect(
			resolveEffectiveBrandingPreset({
				template: 'collection-standard',
				sourcePath: '/intake/musicvideoshow.ai/2026-12-21/track.mp4'
			})
		).toBe('collection-standard');
	});

	it('formats short-track subline with ONLY Creator Name and @handle, omitting any missing field', () => {
		expect(extractSoundRoomAtHandle('X: @flyoverbase')).toBe('@flyoverbase');
		expect(extractSoundRoomAtHandle('IG: @ha_eun_chong\nYT: @other')).toBe('@ha_eun_chong');
		expect(extractSoundRoomAtHandle('https://x.com/Inkythecat1')).toBe('@Inkythecat1');
		expect(extractSoundRoomAtHandle('')).toBe('');

		expect(formatSoundRoomSubline('Ha-eun Chong', 'X: @ha_eun_chong')).toBe(
			'Ha-eun Chong · @ha_eun_chong'
		);
		expect(formatSoundRoomSubline('Ha-eun Chong', '')).toBe('Ha-eun Chong');
		expect(formatSoundRoomSubline('', 'X: @ha_eun_chong')).toBe('@ha_eun_chong');
		expect(formatSoundRoomSubline('', '')).toBe('');
	});

	it('applies red Simple Underline lower-third for <=6m tracks and omits all labels for >6m sets', () => {
		expect(SOUNDROOM_LOWER_THIRD_MAX_DURATION_SECONDS).toBe(360);
		const logoPath = resolveSoundRoomWatermarkPath(null);
		expect(logoPath).toBeTruthy();

		// 3m30s (<=6m): watermark + crimson red underline + title above + creator & @handle below
		const shortBuilt = buildSoundRoomStandardArgs({
			source: '/tmp/short.mp4',
			outputFile: '/tmp/short_out.mp4',
			durationSeconds: 210,
			logoPath,
			fontPath: STATIC_FONT,
			encoder: 'software-h264',
			attribution: {
				title: 'Dancing With Shadows',
				creator: 'Ha-eun Chong',
				handles: 'X: @ha_eun_chong'
			}
		});
		const shortFilter = shortBuilt.args[shortBuilt.args.indexOf('-filter_complex') + 1];
		expect(shortBuilt.lowerThirdApplied).toBe(true);
		expect(shortBuilt.overlays).toContain('soundroom-channel-mark');
		expect(shortBuilt.overlays).toContain('soundroom-simple-underline-opening');
		expect(shortBuilt.overlays).toContain('soundroom-simple-underline-closing');
		expect(shortFilter).toContain('color=c=#dc2626');
		expect(shortFilter).toContain('Dancing With Shadows');
		expect(shortFilter).toContain('Ha-eun Chong · @ha_eun_chong');
		expect(shortFilter).not.toContain('X\\:');

		// Exact 6:00 boundary (360s): still gets lower-third
		const boundaryBuilt = buildSoundRoomStandardArgs({
			source: '/tmp/six.mp4',
			outputFile: '/tmp/six_out.mp4',
			durationSeconds: 360,
			logoPath,
			fontPath: STATIC_FONT,
			encoder: 'software-h264',
			attribution: { title: 'Six Minute Track', creator: 'Artist' }
		});
		expect(boundaryBuilt.lowerThirdApplied).toBe(true);

		// Over 6 minutes (361s & 65m): watermark bug ONLY, NO lower-third or red line
		for (const dur of [361, 3943]) {
			const longBuilt = buildSoundRoomStandardArgs({
				source: '/tmp/long.mp4',
				outputFile: '/tmp/long_out.mp4',
				durationSeconds: dur,
				logoPath,
				fontPath: STATIC_FONT,
				encoder: 'software-h264',
				attribution: {
					title: 'Electric Noel',
					creator: 'Inkythecat1',
					handles: 'X: @Inkythecat1'
				}
			});
			const longFilter = longBuilt.args[longBuilt.args.indexOf('-filter_complex') + 1];
			expect(longBuilt.lowerThirdApplied).toBe(false);
			expect(longBuilt.overlays).toEqual(['soundroom-channel-mark']);
			expect(longFilter).not.toContain('drawtext=');
			expect(longFilter).not.toContain('#dc2626');
		}
	});

	it('builds 10s Intro and Outro card FFmpeg plans with bundled SoundRoom assets', () => {
		const assets = resolveSoundRoomCardAssets();
		expect(assets.backgroundVideo).toBeTruthy();
		expect(assets.emblemOverlay).toBeTruthy();

		const intro = buildSoundRoomCardArgs({
			kind: 'intro',
			outputFile: '/tmp/sr-intro.mp4',
			creator: 'Inkythecat1',
			title: 'Electric Noel',
			subtitle: 'Holiday Electronic Set',
			sourceSha256: 'a'.repeat(64),
			encoder: 'software-h264'
		});
		const introFilter = intro.args[intro.args.indexOf('-filter_complex') + 1];
		expect(intro.durationSeconds).toBe(10);
		expect(introFilter).toContain('N O W   F E A T U R I N G');
		expect(introFilter).toContain('Inkythecat1');
		expect(introFilter).toContain('Electric Noel');
		expect(introFilter).toContain('Come on in. Stay awhile.');

		const outro = buildSoundRoomCardArgs({
			kind: 'outro',
			outputFile: '/tmp/sr-outro.mp4',
			creator: 'Inkythecat1',
			title: 'Electric Noel',
			handles: 'X: @Inkythecat1',
			sourceSha256: 'a'.repeat(64),
			encoder: 'software-h264'
		});
		const outroFilter = outro.args[outro.args.indexOf('-filter_complex') + 1];
		expect(outro.durationSeconds).toBe(10);
		expect(outroFilter).toContain('U N T I L   N E X T   T I M E');
		expect(outroFilter).toContain('Thanks for listening.');
		expect(outroFilter).toContain('X\\: @Inkythecat1');
		expect(outroFilter).toContain('Find your next mood.');
	});
});

describe('Brand & Label Showrunner scoping and legacy SoundRoom projection', () => {
	const tempDirs: string[] = [];

	afterEach(() => {
		closeBrandingStore();
		delete process.env.MEDIA_STUDIO_BRANDING_DB_PATH;
		delete process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT;
		delete process.env.MEDIA_STUDIO_INCOMING_ROOT;
		delete process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE;
		delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
	});

	it('tags sourceShowrunner cleanly, upgrades legacy SoundRoom collection-standard rows, and projects activeShowrunner', () => {
		const root = mkdtempSync(join(tmpdir(), 'soundroom-scope-'));
		tempDirs.push(root);
		const srDir = join(root, 'thesoundroom.link', '2026-12-07');
		const aimvDir = join(root, 'musicvideoshow.ai', '2026-12-19');
		mkdirSync(srDir, { recursive: true });
		mkdirSync(aimvDir, { recursive: true });
		const srFile = join(srDir, 'lit-for-christmas.mp4');
		const aimvFile = join(aimvDir, 'holiday-track.mp4');
		writeFileSync(srFile, 'soundroom-video-bytes');
		writeFileSync(aimvFile, 'aimv-video-bytes');

		const sessionPath = join(root, 'showrunner-connection.json');
		writeFileSync(
			sessionPath,
			JSON.stringify({
				schemaVersion: 1,
				plane: 'prod',
				email: 'operator@example.com',
				accessToken: 'tok',
				refreshToken: 'ref',
				showrunnerDid: 'did:example:ot89',
				showrunnerSlug: 'ot89',
				showrunnerName: 'zoeausteen',
				siteDid: 'did:example:site-ot89',
				siteSlug: 'ot89',
				siteLabel: 'upload.thesoundroom.link',
				showrunnerBaseUrl: 'https://upload.thesoundroom.link',
				role: 'admin',
				connectedAt: '2026-12-21T00:00:00.000Z',
				updatedAt: '2026-12-21T00:00:00.000Z'
			})
		);

		process.env.MEDIA_STUDIO_BRANDING_DB_PATH = join(root, 'branding.db');
		process.env.MEDIA_STUDIO_BRANDING_JOBS_ROOT = join(root, 'jobs');
		process.env.MEDIA_STUDIO_INCOMING_ROOT = root;
		process.env.MEDIA_STUDIO_BRANDING_HASH_CACHE = join(root, 'hash-cache.json');
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;

		const srSha = createHash('sha256').update('soundroom-video-bytes').digest('hex');
		brandingStore().upsert({
			sourceSha256: srSha,
			sourcePath: srFile,
			title: 'Lit For Christmas',
			artist: 'Aaron Schubert',
			handle: '',
			template: 'collection-standard',
			decision: 'held',
			researchStatus: 'verified'
		});
		closeBrandingStore();

		const list = listBrandingReviews({ MEDIA_STUDIO_SOURCE_ROOTS_JSON: JSON.stringify([root]) });
		expect(list.activeShowrunner).toMatchObject({
			slug: 'ot89',
			isSoundRoom: true
		});
		const srItem = list.items.find((i) => i.sourceSha256 === srSha);
		const aimvItem = list.items.find((i) => i.fileName === 'holiday-track.mp4');
		expect(srItem?.sourceShowrunner).toBe('soundroom');
		expect(srItem?.label.template).toBe('soundroom-standard');
		expect(aimvItem?.sourceShowrunner).toBe('aimv');

		const projected = projectBrandingReviewList(list);
		expect(projected.activeShowrunner?.isSoundRoom).toBe(true);
		expect(projected.items.find((i) => i.sourceSha256 === srSha)?.sourceShowrunner).toBe(
			'soundroom'
		);

		// Relative UI/SQLite paths must resolve cleanly against intakeRoot while rejecting traversal
		expect(
			resolveSoundRoomSourcePath('thesoundroom.link/2026-12-07/lit-for-christmas.mp4', root)
		).toBe(srFile);
		expect(resolveSoundRoomSourcePath(srFile, root)).toBe(srFile);
		expect(resolveSoundRoomSourcePath('../escape.mp4', root)).toBeNull();
	});
});
