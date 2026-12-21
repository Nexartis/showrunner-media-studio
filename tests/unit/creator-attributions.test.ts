// SPDX-License-Identifier: MIT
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

	it('trusts only curator and DID attributions when trustedOnly is enabled and lets DID replace or clear stale SIGNAL guesses', () => {
		const dir = mkdtempSync(join(tmpdir(), 'creator-attr-did-'));
		tempDirs.push(dir);
		const dbPath = join(dir, 'branding-reviews.db');

		// 1. Stale unverified SIGNAL guess is hidden when trustedOnly=true
		upsertCreatorAttribution(
			{
				displayName: 'Flat-Hat Productions.',
				handle: 'YT: @TheFlatHats-g6c',
				platform: 'YT',
				verificationSource: 'signal',
				overwriteCurator: false
			},
			dbPath
		);
		expect(
			lookupCreatorAttribution({ artist: 'Flat-Hat Productions.' }, dbPath, { trustedOnly: true })
		).toBeNull();

		// 2. Authoritative DID write replaces the wrong SIGNAL handle cleanly
		const didSaved = upsertCreatorAttribution(
			{
				displayName: 'Flat-Hat Productions.',
				creatorDid: 'did:webvh:QmWNzWm7TQiMxyTYcS8Btog2uzTdiwNKE5uNUR7trL8sFV:did.ocmeregistry.com:creator:00000000448767b2',
				handle: 'X: @wormscorner1221',
				platform: 'X',
				verificationSource: 'did',
				overwriteCurator: false
			},
			dbPath
		);
		expect(didSaved?.primaryHandle).toBe('X: @wormscorner1221');
		expect(didSaved?.verificationSource).toBe('did');
		expect(
			lookupCreatorAttribution({ artist: 'Flat-Hat Productions.' }, dbPath, { trustedOnly: true })
				?.primaryHandle
		).toBe('X: @wormscorner1221');

		// 3. Subsequent SIGNAL write cannot overwrite a DID-verified handle
		const signalBlocked = upsertCreatorAttribution(
			{
				displayName: 'Flat-Hat Productions.',
				handle: 'X: @WrongSignalGuess',
				platform: 'X',
				verificationSource: 'signal',
				overwriteCurator: false
			},
			dbPath
		);
		expect(signalBlocked?.primaryHandle).toBe('X: @wormscorner1221');
		expect(signalBlocked?.verificationSource).toBe('did');

		// 4. Empty DID clears stale SIGNAL guesses so the handle stays blank for manual entry / Find Handle
		upsertCreatorAttribution(
			{
				displayName: 'Disco Dave',
				handle: 'X: @_Disco_Dave_',
				platform: 'X',
				verificationSource: 'signal',
				overwriteCurator: false
			},
			dbPath
		);
		const cleared = upsertCreatorAttribution(
			{
				displayName: 'Disco Dave',
				creatorDid: 'did:webvh:QmTgLpc8SxGFGcfBPTSFcagQ9aVTfDEYgaHcrPquWYzo6A:did.ocmeregistry.com:creator:00000000016f29d0',
				handle: '',
				allHandles: [],
				verificationSource: 'did',
				overwriteCurator: false,
				clearUntrustedWhenEmpty: true
			},
			dbPath
		);
		expect(cleared?.primaryHandle).toBe('');
		expect(lookupCreatorAttribution({ artist: 'Disco Dave' }, dbPath, { trustedOnly: true })).toBeNull();
	});
});
