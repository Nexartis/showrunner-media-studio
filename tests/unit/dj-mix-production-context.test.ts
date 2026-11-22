// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { expect, it } from 'vitest';
import { djMixDraftSchema } from '../../src/lib/dj-mix/contracts.ts';
import {
	createDjMixProduction,
	createProductionDesignContext
} from '../../src/lib/dj-mix/production.ts';
import { compileDjMixProductionContext } from '../../src/lib/dj-mix/production-context.ts';
function fixture() {
	const p = createDjMixProduction('a'.repeat(64));
	p.designContext = createProductionDesignContext();
	p.designContext.tone = 'Light and playful';
	p.designContext.characters = [{ name: 'DJ Squircle', description: 'Recurring host' }];
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Design',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'source',
					filePath: '/private/recording.wav',
					sha256: 'a'.repeat(64),
					byteLength: 100,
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
				id: 'one',
				index: 1,
				startSeconds: 0,
				endSeconds: 30,
				title: 'Performed title',
				artist: 'QA'
			},
			{ id: 'two', index: 2, startSeconds: 30, endSeconds: 60, title: 'Second', artist: 'QA' }
		],
		branding: {},
		output: {},
		production: p
	});
}
it('retains recording context, candidate review and motif-led planning without inventing seed choice or approval', () => {
	const draft = fixture(),
		before = JSON.stringify(draft);
	draft.production!.program.prerollSeconds = 8;
	const c = compileDjMixProductionContext(draft, { chapterLimit: 1 });
	expect(c.pagination).toMatchObject({ totalChapters: 2, hasMore: true, returnedChapters: 1 });
	expect(c.clock.recordingZeroProgramSeconds).toBe(8);
	expect(c.chapters[0].startSeconds).toBe(0);
	expect(c.chapters[0].programStartSeconds).toBe(8);
	expect(c.approvedForGeneration).toBe(false);
	expect(c.designBrief.lyricApproach).toBe('motif-led');
	expect(c.issues.map((i) => i.code)).toContain('reference_selection_pending');
	expect(c.designContext?.generationRoute.provider).toBe('unselected');
	expect(before).not.toContain('approvedForGeneration');
	const frozen = JSON.stringify(draft);
	compileDjMixProductionContext(draft);
	expect(JSON.stringify(draft)).toBe(frozen);
});
it('redacts private paths/credential patterns explicitly and preserves source data rather than rewriting it', () => {
	const d = fixture();
	d.production!.designContext!.universe =
		'Private reference /Users/example/Desktop/My Secret Film/private-shot.png stays local';
	d.production!.designContext!.tone = ['api', 'key'].join('_') + '=fixture-placeholder';
	const original = d.production!.designContext!.universe;
	const c = compileDjMixProductionContext(d);
	expect(JSON.stringify(c)).not.toContain('/Users/example');
	expect(JSON.stringify(c)).not.toContain('private-shot.png');
	expect(JSON.stringify(c)).not.toContain('Secret Film');
	expect(JSON.stringify(c)).not.toContain('fixture-placeholder');
	expect(c.redactions.map((r) => r.reason)).toEqual(
		expect.arrayContaining(['private_path', 'credential_pattern'])
	);
	expect(d.production!.designContext!.universe).toBe(original);
});
it('validates chapter references and exact reference-asset hashes independently of availability', () => {
	const d = fixture();
	d.production!.designContext!.chapterIntentions = [
		{ trackId: 'missing', intention: 'Do not invent a chapter', review: 'candidate' }
	];
	expect(djMixDraftSchema.safeParse(d).success).toBe(false);
	d.production!.designContext!.chapterIntentions = [];
	d.production!.designContext!.references = [
		{
			assetId: 'asset-' + 'b'.repeat(64),
			sha256: 'c'.repeat(64),
			role: 'style',
			note: '',
			selected: false
		}
	];
	expect(djMixDraftSchema.safeParse(d).success).toBe(false);
});

it('pages scoped annotation lineage after global truncation without changing clock boundaries', () => {
	const draft = fixture();
	draft.production!.program.prerollSeconds = 8;
	draft.production!.annotations = [
		...Array.from({ length: 260 }, (_, index) => ({
			id: 'early-' + index,
			kind: 'note' as const,
			clock: 'recording' as const,
			startSeconds: 5,
			text: 'Early source lineage',
			review: 'candidate' as const
		})),
		{
			id: 'late',
			kind: 'note',
			clock: 'recording',
			startSeconds: 35,
			text: 'Late source lineage',
			review: 'candidate'
		},
		{
			id: 'programme-early',
			kind: 'note',
			clock: 'program',
			startSeconds: 35,
			text: 'Programme earlier chapter',
			review: 'candidate'
		},
		{
			id: 'boundary',
			kind: 'note',
			clock: 'recording',
			startSeconds: 30,
			text: 'Point on shared cut',
			review: 'candidate'
		},
		{
			id: 'crossing',
			kind: 'note',
			clock: 'recording',
			startSeconds: 29,
			endSeconds: 31,
			text: 'Crosses the cut',
			review: 'candidate'
		}
	];
	const before = JSON.stringify(draft);
	const project = compileDjMixProductionContext(draft);
	expect(project.annotations).toMatchObject({
		scope: 'project',
		total: 264,
		matchingScope: 264,
		offset: 0,
		limit: 256,
		hasMore: true,
		nextOffset: 256,
		truncated: true
	});
	expect(project.annotations.items).toHaveLength(256);
	expect(project.annotations.items.some((note) => note.id === 'late')).toBe(false);
	const page = compileDjMixProductionContext(draft, { annotationOffset: 256, annotationLimit: 4 });
	expect(page.annotations.items.map((note) => note.id)).toEqual([
		'early-256',
		'early-257',
		'early-258',
		'early-259'
	]);
	expect(page.annotations.nextOffset).toBe(260);
	const tail = compileDjMixProductionContext(draft, { annotationOffset: 260 });
	expect(tail.annotations.items.map((note) => note.id)).toEqual([
		'late',
		'programme-early',
		'boundary',
		'crossing'
	]);
	expect(tail.annotations).toMatchObject({ hasMore: false, nextOffset: null });
	const late = compileDjMixProductionContext(draft, {
		chapterOffset: 1,
		chapterLimit: 1,
		annotationScope: 'chapters'
	});
	expect(late.annotations).toMatchObject({ matchingScope: 3, truncated: false });
	expect(late.annotations.items.map((note) => note.id)).toEqual(['late', 'boundary', 'crossing']);
	expect(late.chapters[0].programStartSeconds).toBe(38);
	const scoped = compileDjMixProductionContext(draft, {
		chapterOffset: 1,
		chapterLimit: 1,
		annotationScope: 'chapters',
		annotationOffset: 1,
		annotationLimit: 1
	});
	expect(scoped.annotations.items.map((note) => note.id)).toEqual(['boundary']);
	expect(scoped.annotations.nextOffset).toBe(2);
	const early = compileDjMixProductionContext(draft, {
		chapterLimit: 1,
		annotationScope: 'chapters'
	});
	expect(early.annotations.matchingScope).toBe(262);
	const empty = compileDjMixProductionContext(draft, {
		chapterOffset: 2,
		annotationScope: 'chapters'
	});
	expect(empty.annotations).toMatchObject({
		matchingScope: 0,
		items: [],
		hasMore: false,
		truncated: false
	});
	for (const annotationOffset of [-1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])
		expect(() => compileDjMixProductionContext(draft, { annotationOffset })).toThrow(
			/annotation_page_invalid/
		);
	for (const annotationLimit of [0, 257, 0.5, Number.NaN])
		expect(() => compileDjMixProductionContext(draft, { annotationLimit })).toThrow(
			/annotation_page_invalid/
		);
	expect(() =>
		compileDjMixProductionContext(draft, { annotationScope: 'invalid' as never })
	).toThrow(/annotation_scope_invalid/);
	expect(JSON.stringify(draft)).toBe(before);
	expect(project.motionCoverage.review.contentMotionVerified).toBe(false);
});
