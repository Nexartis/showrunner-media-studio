// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it } from 'vitest';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import {
	createDjMixProduction,
	productionPosition,
	productionOpacity,
	productionDuckDb
} from '../../src/lib/dj-mix/production.ts';
import { compileDjMixRenderPlan } from '../../src/lib/dj-mix/render-plan.ts';
import { productionCaptionsAss } from '../../mcp/dj-mix-production-graph.ts';
import { compileDjMixDeliverables } from '../../src/lib/dj-mix/deliverables.ts';

function draft() {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Production proof',
		artist: 'QA',
		branding: {},
		output: {},
		audio: {
			normalize: false,
			sources: [
				{
					id: 'source-1',
					filePath: '/audio/recording.wav',
					sha256: 'a'.repeat(64),
					byteLength: 1000,
					durationSeconds: 60,
					sampleRate: 44100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 60,
				title: 'One',
				artist: 'QA',
				splits: []
			}
		]
	});
}
it('adds program padding without moving recording chapters, source custody, or legacy drafts', () => {
	const legacy = draft(),
		before = compileDjMixRenderPlan(legacy);
	expect(before).not.toHaveProperty('production');
	expect(before).not.toHaveProperty('clock');
	const p = createDjMixProduction('a'.repeat(64));
	p.program = { prerollSeconds: 8, postrollSeconds: 12 };
	const next = djMixDraftSchema.parse({ ...legacy, production: p }),
		plan = compileDjMixRenderPlan(next);
	expect(next.audio).toEqual(legacy.audio);
	expect(next.tracks).toEqual(legacy.tracks);
	expect(plan.durationSeconds).toBe(80);
	expect(plan.chapters[0].startSeconds).toBe(8);
	expect(plan.audio.normalize).toBe(false);
	const bundle = compileDjMixDeliverables(next);
	expect(bundle.tracklist.tracks[0].startSeconds).toBe(0);
	expect(bundle.tracklist.tracks[0].programStartSeconds).toBe(8);
	expect(bundle.youtubeDescription).toContain('00:08');
	expect(
		djMixDraftSchema.safeParse({ ...legacy, production: { ...p, sourceSha256: 'b'.repeat(64) } })
			.success
	).toBe(false);
});
it('rejects out-of-clock ranges, duplicate ids, unsorted motion, and source overreads', () => {
	const base = draft(),
		p = createDjMixProduction('a'.repeat(64));
	const clip = {
		id: 'visual',
		clock: 'recording',
		startSeconds: 0,
		endSeconds: 10,
		kind: 'video',
		filePath: '/audio/video.mp4',
		sha256: 'b'.repeat(64),
		byteLength: 100,
		sourceDurationSeconds: 5
	};
	expect(
		djMixDraftSchema.safeParse({
			...base,
			production: { ...p, videoLayers: [{ id: 'layer', name: 'Video', clips: [clip] }] }
		}).success
	).toBe(false);
	for (const text of [
		{ id: 'text', startSeconds: 59, endSeconds: 61, text: 'outside' },
		{
			id: 'text',
			startSeconds: 0,
			endSeconds: 10,
			text: 'motion',
			keyframes: [
				{ timeSeconds: 5, x: 0, y: 0 },
				{ timeSeconds: 4, x: 1, y: 1 }
			]
		}
	])
		expect(
			djMixDraftSchema.safeParse({ ...base, production: { ...p, textOverlays: [text] } }).success
		).toBe(false);
	expect(
		djMixDraftSchema.safeParse({
			...base,
			production: {
				...p,
				textOverlays: [
					{ id: 'same', startSeconds: 0, endSeconds: 1, text: 'a' },
					{ id: 'same', startSeconds: 2, endSeconds: 3, text: 'b' }
				]
			}
		}).success
	).toBe(false);
});
it('shares linear motion, alpha and strongest explicit duck semantics', () => {
	const clip = {
		startSeconds: 2,
		endSeconds: 6,
		x: 0.5,
		y: 0.5,
		keyframes: [
			{ timeSeconds: 0, x: 0, y: 0 },
			{ timeSeconds: 4, x: 1, y: 1 }
		],
		fadeInSeconds: 1,
		fadeOutSeconds: 1,
		opacity: 0.8
	};
	expect(productionPosition(clip, 4)).toEqual({ x: 0.5, y: 0.5 });
	expect(productionOpacity(clip, 2.5)).toBe(0.4);
	expect(productionOpacity(clip, 6)).toBe(0);
	const p = createDjMixProduction('a'.repeat(64));
	p.program.prerollSeconds = 8;
	p.audioLayers = [
		{
			id: 'l',
			name: 'Callout',
			enabled: true,
			clips: [
				{
					...clip,
					id: 'callout',
					clock: 'recording',
					filePath: '/audio/callout.wav',
					sha256: 'b'.repeat(64),
					byteLength: 10,
					sourceDurationSeconds: 10,
					inSeconds: 0,
					gainDb: -3,
					duckRecordingDb: -12,
					duckAttackSeconds: 1,
					duckReleaseSeconds: 1
				}
			]
		}
	];
	expect(productionDuckDb(p, 9.5)).toBe(-6);
	expect(productionDuckDb(p, 11)).toBe(-12);
	expect(productionDuckDb(p, 15)).toBe(0);
});
it('requires saved-source lyric binding and joint timing/translation confirmation before burn-in', () => {
	const p = createDjMixProduction('a'.repeat(64));
	p.lyrics = [
		{
			id: 'line',
			trackId: 'track-1',
			sourceVersionId: 'master-v1',
			sourceSha256: 'c'.repeat(64),
			snapshotSha256: 'd'.repeat(64),
			startSeconds: 1,
			endSeconds: 3,
			sourceLanguage: 'es',
			sourceText: 'Hola {mundo}',
			translationLanguage: 'en',
			translatedText: 'Hello world',
			review: 'candidate'
		}
	];
	expect(djMixDraftSchema.safeParse({ ...draft(), production: p }).success).toBe(false);
	expect(p.lyricsEnabled).toBe(true);
	p.lyricsEnabled = false;
	expect(productionCaptionsAss(p, 1920, 1080)).not.toContain('Dialogue:');
	expect(p.lyrics[0].review).toBe('candidate');
	expect(djMixDraftSchema.safeParse({ ...draft(), production: p }).success).toBe(false);
	p.lyricsEnabled = true;
	expect(() => productionCaptionsAss(p, 1920, 1080)).toThrow('lyrics_review_required');
	p.lyrics[0].review = 'confirmed';
	const ass = productionCaptionsAss(p, 1920, 1080);
	expect(ass).toContain('Hola \\{mundo\\}\\NHello world');
	expect(ass).toContain('0:00:01.00');
});
