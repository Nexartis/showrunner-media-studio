// SPDX-License-Identifier: MIT

import { describe, expect, it } from 'vitest';
import {
	createShowFinishingProfile,
	selectFinishingPreset
} from '../../src/lib/finishing/presets.ts';
import { expandBrandingContentTagAliases } from '../../src/lib/server/branding-reviews.ts';
import { classifyContentTemplateAndTags } from '../../src/lib/server/branding-classification.ts';
import { isBrandedTemplateMismatched } from '../../src/lib/server/showrunner-autopilot.ts';

describe('classifyContentTemplateAndTags', () => {
	it('selects bumper and adds bumper tag for clips 30 seconds or less', () => {
		const res = classifyContentTemplateAndTags({
			title: 'Episode 1 Teaser',
			durationSeconds: 30,
			genre: 'episodic'
		});
		expect(res.template).toBe('bumper');
		expect(res.contentTags).toContain('bumper');
		expect(res.reason).toBe('duration_bumper');
	});

	it('does not auto-classify 31s clips as bumper unless tagged', () => {
		const res = classifyContentTemplateAndTags({
			title: 'Short Intro Clip',
			durationSeconds: 31,
			genre: 'music_video'
		});
		expect(res.template).toBe('collection-standard');
		expect(res.contentTags).not.toContain('bumper');

		const tagged = classifyContentTemplateAndTags({
			title: 'Extended Station Bumper',
			durationSeconds: 35,
			existingContentTags: ['bumper']
		});
		expect(tagged.template).toBe('bumper');
		expect(tagged.contentTags).toContain('bumper');
	});

	it('preserves explicit short_film / episodic_short tags and maps to short-episodic', () => {
		const res = classifyContentTemplateAndTags({
			title: 'Midnight Signal',
			durationSeconds: 240,
			genre: 'music_video',
			existingContentTags: ['episodic_short']
		});
		expect(res.template).toBe('short-episodic');
		expect(res.contentTags).toEqual(['episodic_short']);
		expect(res.reason).toBe('existing_tags');
	});

	it('detects episodic series from title/keywords even when genre is music_video', () => {
		const res = classifyContentTemplateAndTags({
			title: 'The Weed Wizards of Antioch Episode One: Rotarrans Tower',
			durationSeconds: 290,
			genre: 'music_video'
		});
		expect(res.template).toBe('short-episodic');
		expect(res.contentTags).toContain('episodic_short');
		expect(res.reason).toBe('episodic_signal');
	});

	it('detects short films from genre or short-film keywords', () => {
		const byGenre = classifyContentTemplateAndTags({
			title: 'Neon Dust',
			durationSeconds: 310,
			genre: 'short_film'
		});
		expect(byGenre.template).toBe('short-episodic');
		expect(byGenre.contentTags).toContain('short_film');

		const byKeyword = classifyContentTemplateAndTags({
			title: 'Glass Horizon',
			durationSeconds: 260,
			genre: 'music_video',
			keywords: ['ai short film', 'sci-fi']
		});
		expect(byKeyword.template).toBe('short-episodic');
		expect(byKeyword.contentTags).toContain('short_film');
	});

	it('defaults standard music videos to collection-standard without false positives', () => {
		const res = classifyContentTemplateAndTags({
			title: 'Beyond Design',
			durationSeconds: 324,
			genre: 'music_video',
			keywords: ['cinematic', 'Epic', 'Sci-Fi'],
			description: 'Cinematic song and music video inspired by the Blade Runner universe.'
		});
		expect(res.template).toBe('collection-standard');
		expect(res.contentTags).toEqual([]);
		expect(res.reason).toBe('default');
	});
});

describe('finishing presets short-episodic alignment', () => {
	it('maps short_film and episodic formats to short-episodic', () => {
		expect(selectFinishingPreset({ format: 'short_film', durationSeconds: 240 })).toBe(
			'short-episodic'
		);
		expect(selectFinishingPreset({ format: 'episodic_short', durationSeconds: 240 })).toBe(
			'short-episodic'
		);
	});

	it('builds dedicated opening and closing slide overlays for short-episodic', () => {
		const profile = createShowFinishingProfile({
			presetId: 'short-episodic',
			durationSeconds: 180
		});
		const ids = profile.overlays.map((o) => o.id);
		expect(ids).toContain('showrunner-short-episodic-opening-slide');
		expect(ids).toContain('showrunner-short-episodic-closing-slide');
	});
});

describe('isBrandedTemplateMismatched', () => {
	it('returns true when brandedPath is null', () => {
		expect(
			isBrandedTemplateMismatched({
				brandedPath: null,
				label: { template: 'collection-standard' },
				contentTags: []
			})
		).toBe(true);
	});

	it('returns true when rendered suffix mismatches desired short-episodic preset', () => {
		expect(
			isBrandedTemplateMismatched({
				brandedPath: '/tmp/_branded/Vacancy-Report__collection-standard.mp4',
				label: { template: 'short-episodic' },
				contentTags: ['episodic_short']
			})
		).toBe(true);
	});

	it('returns false when rendered suffix matches desired short-episodic preset', () => {
		expect(
			isBrandedTemplateMismatched({
				brandedPath: '/tmp/_branded/Vacancy-Report__short-episodic.mp4',
				label: { template: 'short-episodic' },
				contentTags: ['episodic_short']
			})
		).toBe(false);
	});
});

describe('content advisory warning tags', () => {
	it('expands advisory tag aliases for Show Compiler filtering', () => {
		const aliases = expandBrandingContentTagAliases([
			'episodic_short',
			'drug_use',
			'explicit_language',
			'suggestive_nudity',
			'sexually_explicit'
		]);
		expect(aliases).toContain('drug_use');
		expect(aliases).toContain('advisory:drug_use');
		expect(aliases).toContain('bad language');
		expect(aliases).toContain('partial nudity');
		expect(aliases).toContain('sexually explicit');
	});
});
