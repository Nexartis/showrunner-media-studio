// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import { djMixDraftSchema, type DjMixDraft } from '../../src/lib/dj-mix/contracts.ts';
import { compileDjMixProductionContext } from '../../src/lib/dj-mix/production-context.ts';
import {
	createDjMixProduction,
	productionVideoClipSchema,
	type DjMixProduction
} from '../../src/lib/dj-mix/production.ts';
import {
	compileDjMixTransitionReview,
	type DjMixTransitionItem
} from '../../src/lib/dj-mix/transition-review.ts';

function fixture(): DjMixDraft {
	const production = createDjMixProduction('a'.repeat(64));
	production.program.prerollSeconds = 2;
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Transition review',
		artist: 'QA',
		audio: {
			normalize: false,
			sources: [
				{
					id: 'recording',
					filePath: '/private/recording.wav',
					sha256: 'a'.repeat(64),
					byteLength: 100,
					durationSeconds: 20,
					sampleRate: 48000,
					channels: 2,
					bitDepth: 24,
					codec: 'pcm_s24le',
					startOffsetSeconds: 0
				}
			]
		},
		tracks: [
			{
				id: 'first-track',
				index: 1,
				startSeconds: 0,
				endSeconds: 20,
				title: 'Performed title',
				artist: 'QA'
			}
		],
		visual: {
			regions: [
				{
					id: 'outgoing',
					startSeconds: 0,
					endSeconds: 10,
					kind: 'video',
					filePath: '/private/outgoing.mp4',
					sha256: 'b'.repeat(64),
					byteLength: 100,
					sourceDurationSeconds: 10,
					loop: false,
					card: 'none'
				},
				{
					id: 'incoming',
					startSeconds: 10,
					endSeconds: 20,
					kind: 'video',
					filePath: '/private/incoming.mp4',
					sha256: 'c'.repeat(64),
					byteLength: 100,
					sourceDurationSeconds: 10,
					loop: false,
					card: 'none'
				}
			]
		},
		production,
		branding: {},
		output: { fps: 30 }
	});
}

function recordingJoin(draft: DjMixDraft): DjMixTransitionItem {
	const item = compileDjMixTransitionReview(draft).items.find(
		(entry) => entry.to?.id === 'incoming'
	);
	if (!item) throw new Error('fixture join missing');
	return item;
}

function decide(
	draft: DjMixDraft,
	treatment: NonNullable<DjMixProduction['annotations'][number]['transitionIntent']>['treatment'],
	review: 'candidate' | 'confirmed' = 'confirmed'
): DjMixDraft {
	const item = recordingJoin(draft);
	draft.production!.annotations.push({
		id: 'transition-choice',
		kind: 'transition',
		clock: 'program',
		startSeconds: item.programSeconds,
		text: 'Carry the story across the musical boundary.',
		review,
		transitionIntent: { binding: item.binding, treatment }
	});
	return djMixDraftSchema.parse(draft);
}

describe('DJ mix transition review', () => {
	it('binds exact program frames through preroll and keeps legacy drafts readable without mutation', () => {
		const draft = fixture();
		const before = JSON.stringify(draft);
		const item = recordingJoin(draft);
		expect(item).toMatchObject({
			programFrame: 360,
			programSeconds: 12,
			recordingSeconds: 10,
			chapter: { id: 'first-track', title: 'Performed title' },
			scheduled: { type: 'cut', startFrame: 360, endFrame: 360 },
			decision: null,
			reviewNeeded: true
		});
		expect(recordingJoin(draft).binding).toBe(item.binding);
		expect(JSON.stringify(draft)).toBe(before);

		const legacy = structuredClone(draft);
		delete legacy.production;
		const parsedLegacy = djMixDraftSchema.parse(legacy);
		expect(recordingJoin(parsedLegacy)).toMatchObject({
			programFrame: 300,
			programSeconds: 10,
			recordingSeconds: 10,
			decision: null
		});
		expect(compileDjMixTransitionReview(parsedLegacy).encodedPictureVerified).toBe(false);
		expect(recordingJoin(parsedLegacy).binding).not.toBe(item.binding);
	});

	it('requires a confirmed explicit cut decision and keeps a requested dissolve pending on an actual cut', () => {
		const draft = fixture();
		const candidate = decide(structuredClone(draft), 'cut', 'candidate');
		expect(recordingJoin(candidate)).toMatchObject({
			abruptnessDocumented: false,
			reviewNeeded: true,
			treatmentMismatch: false
		});
		const intendedCut = decide(structuredClone(draft), 'match-cut');
		expect(recordingJoin(intendedCut)).toMatchObject({
			decision: { review: 'confirmed', treatment: 'match-cut' },
			abruptnessDocumented: true,
			reviewNeeded: false,
			treatmentMismatch: false
		});
		const requestedDissolve = decide(structuredClone(draft), 'dissolve');
		expect(recordingJoin(requestedDissolve)).toMatchObject({
			scheduled: { type: 'cut' },
			decision: { treatment: 'dissolve' },
			abruptnessDocumented: false,
			treatmentMismatch: true,
			reviewNeeded: true
		});
	});

	it('invalidates a saved decision when its source bytes, frame interval or source in-point changes', () => {
		const approved = decide(fixture(), 'cut');
		const binding = recordingJoin(approved).binding;
		for (const change of ['bytes', 'timing', 'source-in'] as const) {
			const changed = structuredClone(approved);
			const incoming = changed.visual!.regions![1];
			if (change === 'bytes') incoming.sha256 = 'd'.repeat(64);
			if (change === 'timing') incoming.endSeconds = 19;
			if (change === 'source-in') incoming.inSeconds = 0.1;
			const review = compileDjMixTransitionReview(changed);
			const item = review.items.find((entry) => entry.to?.id === 'incoming');
			expect(item?.binding).not.toBe(binding);
			expect(item).toMatchObject({
				decision: null,
				abruptnessDocumented: false,
				reviewNeeded: true
			});
			expect(review.staleIntentIds).toContain('transition-choice');
		}
	});

	it('distinguishes a scheduled overlapping layer blend from an isolated fade edge', () => {
		const draft = fixture();
		draft.production!.program.prerollSeconds = 0;
		delete draft.visual;
		draft.production!.videoLayers = [
			{
				id: 'story-picture',
				name: 'Story picture',
				enabled: true,
				clips: [
					productionVideoClipSchema.parse({
						id: 'outgoing',
						clock: 'program',
						kind: 'video',
						startSeconds: 0,
						endSeconds: 12,
						filePath: '/private/outgoing.mp4',
						sha256: 'b'.repeat(64),
						byteLength: 100,
						sourceDurationSeconds: 12,
						fit: 'cover'
					}),
					productionVideoClipSchema.parse({
						id: 'incoming',
						clock: 'program',
						kind: 'video',
						startSeconds: 10,
						endSeconds: 20,
						filePath: '/private/incoming.mp4',
						sha256: 'c'.repeat(64),
						byteLength: 100,
						sourceDurationSeconds: 10,
						fadeInSeconds: 1,
						fit: 'cover'
					})
				]
			}
		];
		const overlapping = decide(draft, 'dissolve');
		expect(recordingJoin(overlapping)).toMatchObject({
			scheduled: { type: 'layer-blend', startFrame: 300, endFrame: 330 },
			treatmentMismatch: false,
			reviewNeeded: false
		});

		const edge = structuredClone(overlapping);
		edge.production!.annotations = [];
		edge.production!.videoLayers[0].clips[0].endSeconds = 10;
		const edgeChoice = decide(edge, 'dissolve');
		expect(recordingJoin(edgeChoice)).toMatchObject({
			scheduled: { type: 'edge-fade', startFrame: 300, endFrame: 330 },
			treatmentMismatch: true,
			reviewNeeded: true
		});
	});

	it('returns musical targets only from confirmed recording grids and preserves their source clock', () => {
		const draft = fixture();
		draft.musicalTiming = {
			sourceSha256: 'a'.repeat(64),
			segments: [
				{
					id: 'candidate-grid',
					review: 'candidate',
					beatsPerBar: 4,
					phraseBars: 8,
					anchors: [
						{ timeSeconds: 0, beatPosition: 0 },
						{ timeSeconds: 20, beatPosition: 40 }
					]
				}
			],
			markers: []
		};
		expect(recordingJoin(draft).confirmedRhythm).toEqual({ beat: null, bar: null, phrase: null });
		draft.musicalTiming.segments[0].review = 'confirmed';
		const rhythm = recordingJoin(draft).confirmedRhythm;
		expect(rhythm?.beat).toMatchObject({
			segmentId: 'candidate-grid',
			kind: 'beat',
			timeSeconds: 10,
			targetFrame: 300
		});
		expect(rhythm?.bar).toMatchObject({ segmentId: 'candidate-grid', kind: 'bar' });
		expect(rhythm?.phrase).toMatchObject({ segmentId: 'candidate-grid', kind: 'phrase' });
		expect(recordingJoin(draft).programFrame).toBe(360);
	});

	it('pages the same stable transition bindings through production context and rejects invalid pages', () => {
		const draft = fixture();
		const all = compileDjMixTransitionReview(draft);
		expect(all.totalJoins).toBe(2);
		const context = compileDjMixProductionContext(draft, {
			includeTransitionReview: true,
			transitionOffset: 1,
			transitionLimit: 1
		});
		expect(context.transitionReview).toMatchObject({
			offset: 1,
			limit: 1,
			totalJoins: 2,
			nextOffset: null,
			items: [{ binding: all.items[1].binding }]
		});
		for (const options of [{ offset: -1 }, { offset: 0.5 }, { limit: 0 }, { limit: 257 }]) {
			expect(() => compileDjMixTransitionReview(draft, options)).toThrow(
				'transition_review_page_invalid'
			);
		}
	});

	it('rejects transition intent attached to a recording-clock note or a range', () => {
		const draft = decide(fixture(), 'cut');
		draft.production!.annotations[0].clock = 'recording';
		expect(djMixDraftSchema.safeParse(draft).success).toBe(false);
		draft.production!.annotations[0].clock = 'program';
		draft.production!.annotations[0].endSeconds = 13;
		expect(djMixDraftSchema.safeParse(draft).success).toBe(false);
	});
});
