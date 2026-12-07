// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { extractSocialHandles } from '@nexartis/signal-core';
import {
	listCreatorAttributions,
	lookupCreatorAttribution,
	normalizeAttributionHandle,
	rankSocialHandles,
	upsertCreatorAttribution
} from '$lib/server/creator-attributions';

const tempDirs: string[] = [];

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('creator attributions & multi-platform handle extraction', () => {
	it('extracts X, YouTube watch-page ownerProfileUrl, Instagram, TikTok, and Suno handles in broadcast priority order', () => {
		const sample = `
			Check out https://suno.com/@synthcreator and https://instagram.com/synth_ig
			Embedded player JSON: "ownerProfileUrl":"http://www.youtube.com/@Zara96ai"
			Sidebar recommended video should be ignored: "canonicalBaseUrl":"/@UnrelatedSidebarChannel"
			Official X profile: https://x.com/ILCHUKAI
		`;
		const handles = extractSocialHandles(sample);
		expect(handles.map((h) => h.handle)).toEqual([
			'X: @ILCHUKAI',
			'YT: @Zara96ai',
			'IG: @synth_ig',
			'Suno: @synthcreator'
		]);
	});

	it('never attributes Showrunner or platform-own social accounts to individual creators', () => {
		const footerNoise = `
			Follow the show at https://x.com/aimusicvideo and https://instagram.com/musicvideoshow
			Also https://youtube.com/@ocmeco and X: @nexartis
			Actual creator: https://x.com/djsquircle
		`;
		expect(extractSocialHandles(footerNoise)).toEqual([
			{ handle: 'X: @djsquircle', platform: 'X' }
		]);
	});

	it('normalizes pasted profile URLs, labeled handles, and bare handles', () => {
		expect(normalizeAttributionHandle('https://www.youtube.com/@Zara96ai')).toEqual({
			handle: 'YT: @Zara96ai',
			platform: 'YT'
		});
		expect(normalizeAttributionHandle('twitter: @BinaryBeatsAI')).toEqual({
			handle: 'X: @BinaryBeatsAI',
			platform: 'X'
		});
		expect(normalizeAttributionHandle('@ZenithApex', 'X')).toEqual({
			handle: 'X: @ZenithApex',
			platform: 'X'
		});
		expect(
			rankSocialHandles([
				{ handle: 'Suno: @demo', platform: 'Suno' },
				{ handle: 'YT: @demoYT', platform: 'YT' },
				{ handle: 'X: @demoX', platform: 'X' }
			]).map((h) => h.platform)
		).toEqual(['X', 'YT', 'Suno']);
	});

	it('persists creator attributions by DID, email, and artist name without letting SIGNAL overwrite curator edits', () => {
		const dir = mkdtempSync(join(tmpdir(), 'creator-attr-'));
		tempDirs.push(dir);
		const dbPath = join(dir, 'branding-reviews.db');

		const saved = upsertCreatorAttribution(
			{
				displayName: 'daniel ilchuk',
				creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:1234',
				creatorEmail: 'daniel@example.com',
				handle: 'X: @ILCHUKAI',
				platform: 'X',
				verificationSource: 'curator'
			},
			dbPath
		);
		expect(saved?.primaryHandle).toBe('X: @ILCHUKAI');

		// Lower-tier SIGNAL write must not clobber curator-verified handle
		const attempted = upsertCreatorAttribution(
			{
				displayName: 'Daniel Ilchuk',
				handle: 'YT: @WrongChannel',
				platform: 'YT',
				verificationSource: 'signal',
				overwriteCurator: false
			},
			dbPath
		);
		expect(attempted?.primaryHandle).toBe('X: @ILCHUKAI');

		expect(
			lookupCreatorAttribution({ creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:1234' }, dbPath)
				?.primaryHandle
		).toBe('X: @ILCHUKAI');
		expect(
			lookupCreatorAttribution({ creatorEmail: 'DANIEL@example.com' }, dbPath)?.primaryHandle
		).toBe('X: @ILCHUKAI');
		expect(lookupCreatorAttribution({ artist: 'DANIEL ILCHUK' }, dbPath)?.primaryHandle).toBe(
			'X: @ILCHUKAI'
		);
	});

	it('starts a fresh branding-reviews.db with 0 seeded attribution rows', () => {
		const dir = mkdtempSync(join(tmpdir(), 'creator-attr-fresh-'));
		tempDirs.push(dir);
		const dbPath = join(dir, 'branding-reviews.db');

		expect(listCreatorAttributions(dbPath)).toEqual([]);
		expect(lookupCreatorAttribution({ artist: 'Saints of the Sage' }, dbPath)).toBeNull();
		expect(lookupCreatorAttribution({ artist: 'Binary Beats' }, dbPath)).toBeNull();
	});
});
