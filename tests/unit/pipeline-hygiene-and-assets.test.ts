// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import {
	isAlreadyBrandedSubmission,
	isDirectMusicVideoShowSource,
	passesSourceTagEligibility
} from '../../src/lib/server/multi-source-catalog';
import {
	brandedMediaKind,
	classifyShowrunnerAssetType
} from '../../src/lib/server/showrunner-branded';

describe('intake source & tag eligibility + already-branded guards', () => {
	it('allows direct musicvideoshow.ai uploads without extra tags', () => {
		expect(isDirectMusicVideoShowSource('https://musicvideoshow.ai')).toBe(true);
		expect(isDirectMusicVideoShowSource('https://dropasignal.link')).toBe(false);
		expect(
			passesSourceTagEligibility({
				sourceType: 'showrunner',
				sourceBaseUrl: 'https://musicvideoshow.ai',
				originApp: 'musicvideoshow-ai',
				title: 'Neon Nights',
				description: 'Official upload',
				tags: []
			})
		).toBe(true);

		// Uploaded via ocmeco.org portal targeting the AIMVS (musicvideoshow.ai) Showrunner -> ALLOWED
		expect(
			passesSourceTagEligibility({
				sourceType: 'showrunner',
				sourceBaseUrl: 'https://musicvideoshow.ai',
				originApp: 'ocmeco-org',
				title: 'Coming Home',
				description: 'Submitted to AIMVS via OCME portal',
				tags: ['Music', 'Soul']
			})
		).toBe(true);
	});

	it('exempts any primary connected Showrunner and unrestricted Showrunners, and enforces explicit filter tags', () => {
		// Primary connected non-AIMVS Showrunner -> ALLOWED even if explicit filterTags are passed
		expect(
			passesSourceTagEligibility(
				{
					sourceType: 'showrunner',
					sourceBaseUrl: 'https://myshow.tv',
					title: 'Indie Premiere',
					description: 'Direct upload to myshow.tv',
					tags: []
				},
				['ocme', 'aimv'],
				{ primaryShowrunnerBaseUrl: 'https://myshow.tv' }
			)
		).toBe(true);

		// Configured Showrunner with empty/no tag filter -> ALLOWED
		expect(
			passesSourceTagEligibility(
				{
					sourceType: 'showrunner',
					sourceBaseUrl: 'https://dropasignal.link',
					title: 'Random Acoustic Live',
					description: 'Just uploaded to dropasignal',
					tags: ['acoustic']
				},
				[]
			)
		).toBe(true);

		// Untagged video on tag-restricted secondary Showrunner -> BLOCKED
		expect(
			passesSourceTagEligibility(
				{
					sourceType: 'showrunner',
					sourceBaseUrl: 'https://dropasignal.link',
					title: 'Random Acoustic Live',
					description: 'Just uploaded to dropasignal',
					tags: ['acoustic']
				},
				['ocme', 'aimv']
			)
		).toBe(false);

		// Tagged `aimv` on tag-restricted secondary Showrunner -> ALLOWED
		expect(
			passesSourceTagEligibility(
				{
					sourceType: 'showrunner',
					sourceBaseUrl: 'https://thesoundroom.link',
					title: 'Electric Sky',
					description: 'Submitting for #aimv',
					tags: ['aimv']
				},
				['ocme', 'aimv']
			)
		).toBe(true);

		// Untagged ocmeco-org upload when tag-filtered -> BLOCKED (no includeAllOriginUploads bypass!)
		expect(
			passesSourceTagEligibility(
				{
					sourceType: 'ocmeco',
					sourceBaseUrl: 'https://ocmeco.org',
					originApp: 'ocmeco-org',
					title: 'Unrelated Demo',
					description: 'No show tags here',
					tags: []
				},
				['ocme', 'aimv']
			)
		).toBe(false);

		// Tagged `ocme` on tag-filtered ocmeco.org -> ALLOWED
		expect(
			passesSourceTagEligibility(
				{
					sourceType: 'ocmeco',
					sourceBaseUrl: 'https://ocmeco.org',
					originApp: 'ocmeco-org',
					title: 'Future Sound',
					description: 'For the OCME broadcast',
					tags: ['ocme']
				},
				['ocme', 'aimv']
			)
		).toBe(true);
	});

	it('blocks already-branded variants, branded_approved, branded_pending_approval, and (Branded) titles', () => {
		expect(isAlreadyBrandedSubmission({ title: 'Digital Fire (Branded)', status: 'draft' })).toBe(true);
		expect(isAlreadyBrandedSubmission({ title: 'Clean Title', surfaceClass: 'branded_variant' })).toBe(true);
		expect(isAlreadyBrandedSubmission({ title: 'Clean Title', derivedFrom: 'did:webvh:orig' })).toBe(true);
		expect(isAlreadyBrandedSubmission({ title: 'Clean Title', brandedMediaDid: 'did:ric:abc' })).toBe(true);
		expect(isAlreadyBrandedSubmission({ title: 'Clean Title', assignmentStatus: 'branded_approved' })).toBe(true);
		expect(isAlreadyBrandedSubmission({ title: 'Clean Title', assignmentStatus: 'branded_pending_approval' })).toBe(true);
		expect(
			isAlreadyBrandedSubmission({
				title: 'Brand New Submission',
				surfaceClass: 'personal_upload',
				assignmentStatus: 'assigned',
				status: 'pending_review'
			})
		).toBe(false);
	});
});

describe('Showrunner Branded Library asset taxonomy & bumper classification', () => {
	it('classifies bumpers, premiere drops, intros, sign-offs, and short <45s assets accurately even when genre is music_video', () => {
		expect(brandedMediaKind('music_video', 'Cybermetal Mondays Bumper (Branded)', 8)).toBe('bumper');
		expect(classifyShowrunnerAssetType('music_video', 'Cybermetal Mondays Bumper (Branded)', 8)).toBe('bumper');

		expect(brandedMediaKind('bumper', 'AIMVS Bumper World Premiere 1 (Branded)', 15)).toBe('bumper');
		expect(classifyShowrunnerAssetType('bumper', 'AIMVS Bumper World Premiere 1 (Branded)', 15)).toBe('premiere_drop');

		expect(brandedMediaKind('music_video', 'STOOPID ChannelIntro V1 (Branded)', 26)).toBe('bumper');
		expect(classifyShowrunnerAssetType('music_video', 'STOOPID ChannelIntro V1 (Branded)', 26)).toBe('opening');

		expect(brandedMediaKind('music_video', 'Show End Cap 2026 (Branded)', 12)).toBe('bumper');
		expect(classifyShowrunnerAssetType('music_video', 'Show End Cap 2026 (Branded)', 12)).toBe('signoff');

		expect(brandedMediaKind('music_video', 'Glam Rocker (World Premiere Drop)', 13)).toBe('bumper');
		expect(classifyShowrunnerAssetType('music_video', 'Glam Rocker (World Premiere Drop)', 13)).toBe('premiere_drop');

		// Regular full-length music video stays `clip` / `music_video`
		expect(brandedMediaKind('music_video', 'Begin Again (Branded)', 238)).toBe('clip');
		expect(classifyShowrunnerAssetType('music_video', 'Begin Again (Branded)', 238)).toBe('music_video');
	});
});
