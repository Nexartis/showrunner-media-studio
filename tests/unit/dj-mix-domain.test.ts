// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import { djMixDraftSchema, type DjMixDraft } from '../../src/lib/dj-mix/contracts.ts';
import {
	DjMixSplitSheetError,
	computeDjMixSplitSheet,
	type DjMixSplitSheetEntry
} from '../../src/lib/dj-mix/split-sheet.ts';
import { brandingLinesForTrack, compileDjMixBranding } from '../../src/lib/dj-mix/branding.ts';

function makeDraft(): DjMixDraft {
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Midnight Transmission',
		artist: 'DJ Nova',
		genre: 'deep house',
		recordedAt: '2026-10-01',
		audio: {
			sources: [
				{
					id: 'source-1',
					filePath: '/audio/midnight-part-1.wav',
					sha256: 'a'.repeat(64),
					byteLength: 70_560_000,
					durationSeconds: 400,
					sampleRate: 44_100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 0
				},
				{
					id: 'source-2',
					filePath: '/audio/midnight-part-2.wav',
					sha256: 'b'.repeat(64),
					byteLength: 70_560_000,
					durationSeconds: 400,
					sampleRate: 44_100,
					channels: 2,
					bitDepth: 16,
					codec: 'pcm_s16le',
					startOffsetSeconds: 400
				}
			]
		},
		tracks: [
			{
				id: 'track-1',
				index: 1,
				startSeconds: 0,
				endSeconds: 600,
				title: 'First Light',
				artist: 'Alice',
				label: 'Nightside',
				bpm: 124,
				key: '8A',
				splits: [
					{
						creatorName: 'Alice',
						creatorDid: 'did:key:alice',
						role: 'artist',
						sharePercent: 50
					},
					{ creatorName: 'Bob', role: 'producer', sharePercent: 50 }
				]
			},
			{
				id: 'track-2',
				index: 2,
				startSeconds: 600,
				endSeconds: 750,
				title: 'Second Wind',
				artist: 'Alice',
				label: '',
				splits: [
					{
						creatorName: 'Alice',
						creatorDid: 'did:key:alice',
						role: 'vocalist',
						sharePercent: 100
					}
				]
			},
			{
				id: 'track-3',
				index: 3,
				startSeconds: 750,
				endSeconds: 800,
				title: 'Last Call',
				artist: 'Alice',
				label: '',
				splits: [{ creatorName: 'Alice', role: 'artist', sharePercent: 100 }]
			}
		],
		branding: {
			labelName: 'Nightside Records',
			catalogNumber: 'AIMVS-0007',
			creditsLine: 'Mixed live in one take.',
			watermark: false,
			explicit: true
		},
		output: {}
	});
}

interface SplitFixture {
	creatorName: string;
	creatorDid?: string;
	role?: DjMixDraft['tracks'][number]['splits'][number]['role'];
	sharePercent: number;
}

function makeSplitDraft(options: {
	durationSeconds: number;
	trackEndSeconds?: number;
	splits: SplitFixture[];
}): DjMixDraft {
	const { durationSeconds, splits, trackEndSeconds = durationSeconds } = options;
	return djMixDraftSchema.parse({
		schemaVersion: 1,
		state: 'draft',
		title: 'Split Fixture',
		artist: 'DJ Fixture',
		recordedAt: '2026-11-20',
		audio: {
			sources: [
				{
					id: 'source-1',
					filePath: '/audio/fixture.wav',
					sha256: 'c'.repeat(64),
					byteLength: 4800,
					durationSeconds,
					sampleRate: 44_100,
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
				endSeconds: trackEndSeconds,
				title: 'Fixture Track',
				artist: 'Fixture Artist',
				splits: splits.map((split) => ({
					creatorName: split.creatorName,
					...(split.creatorDid === undefined ? {} : { creatorDid: split.creatorDid }),
					role: split.role ?? 'artist',
					sharePercent: split.sharePercent
				}))
			}
		],
		branding: {},
		output: {}
	});
}

function findEntry(
	entries: DjMixSplitSheetEntry[],
	creatorName: string,
	creatorDid?: string
): DjMixSplitSheetEntry {
	const entry = entries.find(
		(candidate) => candidate.creatorName === creatorName && candidate.creatorDid === creatorDid
	);
	if (!entry) {
		throw new Error(`Missing split entry for ${creatorName} (${String(creatorDid)})`);
	}
	return entry;
}

describe('computeDjMixSplitSheet', () => {
	it('weights creator shares by track duration', () => {
		const sheet = computeDjMixSplitSheet(makeDraft());

		expect(sheet.durationSeconds).toBe(800);
		expect(sheet.showrunnerFeePercent).toBe(0);

		const alice = findEntry(sheet.entries, 'Alice', 'did:key:alice');
		expect(alice.sharePercent).toBe(56.25);
		expect(alice.weightedSeconds).toBe(450);

		const bob = findEntry(sheet.entries, 'Bob');
		expect(bob.sharePercent).toBe(37.5);
		expect(bob.weightedSeconds).toBe(300);

		const aliceWithoutDid = findEntry(sheet.entries, 'Alice', undefined);
		expect(aliceWithoutDid.sharePercent).toBe(6.25);
		expect(aliceWithoutDid.weightedSeconds).toBe(50);

		expect(sheet.entries.map((entry) => entry.sharePercent)).toEqual([56.25, 37.5, 6.25]);
		expect(sheet.totalPercent).toBe(100);
		expect(sheet.balanced).toBe(true);
		expect(sheet.warnings).toEqual([]);
	});

	it('matches a 50% share on 600s plus a 100% share on 200s', () => {
		const draft = structuredClone(makeDraft());
		draft.tracks = draft.tracks.slice(0, 2);
		draft.tracks[1] = { ...draft.tracks[1], endSeconds: 800 };

		const sheet = computeDjMixSplitSheet(draft);

		expect(sheet.durationSeconds).toBe(800);
		const alice = findEntry(sheet.entries, 'Alice', 'did:key:alice');
		const bob = findEntry(sheet.entries, 'Bob');
		expect(alice.sharePercent).toBe(62.5);
		expect(alice.weightedSeconds).toBe(500);
		expect(bob.sharePercent).toBe(37.5);
		expect(sheet.totalPercent).toBe(100);
		expect(sheet.balanced).toBe(true);
	});

	it('merges creators by name and did, merging roles and track indexes', () => {
		const sheet = computeDjMixSplitSheet(makeDraft());
		const alice = findEntry(sheet.entries, 'Alice', 'did:key:alice');

		expect(alice.roles).toEqual(['artist', 'vocalist']);
		expect(alice.trackIndexes).toEqual([1, 2]);

		const aliceWithoutDid = findEntry(sheet.entries, 'Alice', undefined);
		expect(aliceWithoutDid.trackIndexes).toEqual([3]);
		expect(aliceWithoutDid.roles).toEqual(['artist']);
	});

	it('sorts merged track indexes ascending', () => {
		const draft = structuredClone(makeDraft());
		draft.tracks.reverse();
		const trackThree = draft.tracks.find((track) => track.index === 3);
		if (!trackThree) throw new Error('Missing track 3 fixture');
		trackThree.splits = [
			{ creatorName: 'Alice', creatorDid: 'did:key:alice', role: 'engineer', sharePercent: 100 }
		];

		const sheet = computeDjMixSplitSheet(draft);
		const alice = findEntry(sheet.entries, 'Alice', 'did:key:alice');

		expect(alice.trackIndexes).toEqual([1, 2, 3]);
	});

	it('throws when a track has no splits', () => {
		const draft = structuredClone(makeDraft());
		draft.tracks[0].splits = [];

		expect(() => computeDjMixSplitSheet(draft)).toThrowError(DjMixSplitSheetError);
		try {
			computeDjMixSplitSheet(draft);
		} catch (error) {
			expect(error).toBeInstanceOf(DjMixSplitSheetError);
			const splitError = error as DjMixSplitSheetError;
			expect(splitError.code).toBe('dj_mix_split_missing');
			expect(splitError.message).toContain('Track 1');
		}
	});

	it('throws when track splits do not total 100', () => {
		const draft = structuredClone(makeDraft());
		draft.tracks[0].splits[0].sharePercent = 60;

		try {
			computeDjMixSplitSheet(draft);
			throw new Error('Expected computeDjMixSplitSheet to throw');
		} catch (error) {
			expect(error).toBeInstanceOf(DjMixSplitSheetError);
			const splitError = error as DjMixSplitSheetError;
			expect(splitError.code).toBe('dj_mix_split_share_invalid');
			expect(splitError.message).toContain('Track 1');
		}
	});

	it('rejects an invalid showrunner fee', () => {
		expect(() => computeDjMixSplitSheet(makeDraft(), { showrunnerFeePercent: -1 })).toThrowError(
			'dj_mix_split_fee_invalid'
		);
		expect(() => computeDjMixSplitSheet(makeDraft(), { showrunnerFeePercent: 101 })).toThrowError(
			'dj_mix_split_fee_invalid'
		);
		expect(() =>
			computeDjMixSplitSheet(makeDraft(), { showrunnerFeePercent: Number.NaN })
		).toThrowError('dj_mix_split_fee_invalid');
	});

	it('scales creators for a showrunner fee and appends the showrunner entry', () => {
		const sheet = computeDjMixSplitSheet(makeDraft(), { showrunnerFeePercent: 10 });

		expect(sheet.showrunnerFeePercent).toBe(10);
		const alice = findEntry(sheet.entries, 'Alice', 'did:key:alice');
		const bob = findEntry(sheet.entries, 'Bob');
		const aliceWithoutDid = findEntry(sheet.entries, 'Alice', undefined);
		const showrunner = findEntry(sheet.entries, 'Showrunner');

		expect(alice.sharePercent).toBe(50.625);
		expect(alice.weightedSeconds).toBe(450);
		expect(bob.sharePercent).toBe(33.75);
		expect(bob.weightedSeconds).toBe(300);
		expect(aliceWithoutDid.sharePercent).toBe(5.625);
		expect(showrunner).toMatchObject({
			roles: ['other'],
			sharePercent: 10,
			weightedSeconds: 80,
			trackIndexes: []
		});
		expect(sheet.totalPercent).toBe(100);
		expect(sheet.balanced).toBe(true);
		expect(sheet.warnings.some((warning) => warning.startsWith('showrunner_fee_included'))).toBe(
			true
		);
	});

	it('allocates a 50/50 split to exactly 100.0000 with real-seconds weights', () => {
		const sheet = computeDjMixSplitSheet(
			makeSplitDraft({
				durationSeconds: 600,
				splits: [
					{ creatorName: 'A', sharePercent: 50 },
					{ creatorName: 'B', sharePercent: 50 }
				]
			})
		);

		expect(sheet.totalPercent).toBe(100);
		expect(sheet.balanced).toBe(true);
		expect(sheet.entries.map((entry) => entry.sharePercent)).toEqual([50, 50]);
		expect(sheet.entries.map((entry) => entry.weightedSeconds)).toEqual([300, 300]);
	});

	it('allocates a 33.33/33.33/33.34 split to exactly 100.0000', () => {
		const sheet = computeDjMixSplitSheet(
			makeSplitDraft({
				durationSeconds: 300,
				splits: [
					{ creatorName: 'A', sharePercent: 33.33 },
					{ creatorName: 'B', sharePercent: 33.33 },
					{ creatorName: 'C', sharePercent: 33.34 }
				]
			})
		);

		expect(sheet.totalPercent).toBe(100);
		expect(sheet.entries.map((entry) => entry.sharePercent)).toEqual([33.34, 33.33, 33.33]);
		expect(sheet.entries.map((entry) => entry.weightedSeconds)).toEqual([100.02, 99.99, 99.99]);
	});

	it('uses largest-remainder rounding so a repeating third does not leave 99.9999', () => {
		const third = 100 / 3;
		const sheet = computeDjMixSplitSheet(
			makeSplitDraft({
				durationSeconds: 300,
				splits: [
					{ creatorName: 'A', sharePercent: third },
					{ creatorName: 'B', sharePercent: third },
					{ creatorName: 'C', sharePercent: third }
				]
			})
		);

		expect(sheet.totalPercent).toBe(100);
		const shares = sheet.entries
			.map((entry) => entry.sharePercent)
			.sort((left, right) => right - left);
		expect(shares).toEqual([33.3334, 33.3333, 33.3333]);
	});

	it('allocates a 10% showrunner fee with three creators to exactly 100.0000 and reports fee seconds as real covered seconds', () => {
		const sheet = computeDjMixSplitSheet(
			makeSplitDraft({
				durationSeconds: 600,
				splits: [
					{ creatorName: 'A', sharePercent: 50 },
					{ creatorName: 'B', sharePercent: 30 },
					{ creatorName: 'C', sharePercent: 20 }
				]
			}),
			{ showrunnerFeePercent: 10 }
		);

		expect(sheet.totalPercent).toBe(100);
		expect(findEntry(sheet.entries, 'A').sharePercent).toBe(45);
		expect(findEntry(sheet.entries, 'B').sharePercent).toBe(27);
		expect(findEntry(sheet.entries, 'C').sharePercent).toBe(18);
		expect(findEntry(sheet.entries, 'A').weightedSeconds).toBe(300);
		expect(findEntry(sheet.entries, 'B').weightedSeconds).toBe(180);
		expect(findEntry(sheet.entries, 'C').weightedSeconds).toBe(120);

		const showrunner = findEntry(sheet.entries, 'Showrunner');
		expect(showrunner.sharePercent).toBe(10);
		expect(showrunner.weightedSeconds).toBe(60);
		expect(showrunner.trackIndexes).toEqual([]);
	});

	it('allocates a 0.1 second track to exactly 100.0000', () => {
		const sheet = computeDjMixSplitSheet(
			makeSplitDraft({
				durationSeconds: 0.1,
				splits: [
					{ creatorName: 'A', sharePercent: 50 },
					{ creatorName: 'B', sharePercent: 50 }
				]
			})
		);

		expect(sheet.durationSeconds).toBe(0.1);
		expect(sheet.totalPercent).toBe(100);
		expect(sheet.entries.map((entry) => entry.weightedSeconds)).toEqual([0.05, 0.05]);
	});

	it('refuses to return a sheet when the mix is only partly attributed', () => {
		const draft = makeSplitDraft({
			durationSeconds: 800,
			trackEndSeconds: 600,
			splits: [
				{ creatorName: 'A', sharePercent: 50 },
				{ creatorName: 'B', sharePercent: 50 }
			]
		});

		try {
			computeDjMixSplitSheet(draft);
			throw new Error('Expected computeDjMixSplitSheet to throw');
		} catch (error) {
			expect(error).toBeInstanceOf(DjMixSplitSheetError);
			const splitError = error as DjMixSplitSheetError;
			expect(splitError.code).toBe('dj_mix_split_total_unbalanced');
			expect(splitError.message).toContain('dj_mix_split_total_unbalanced');
		}
	});
});

describe('compileDjMixBranding', () => {
	it('builds compact track lines and omits missing BPM and key', () => {
		const draft = makeDraft();

		expect(brandingLinesForTrack(draft.tracks[0])).toEqual([
			'Alice',
			'First Light',
			'Nightside · 124 · 8A'
		]);
		expect(brandingLinesForTrack(draft.tracks[1])).toEqual(['Alice', 'Second Wind']);
	});

	it('builds a sanitized file stem with the catalog number', () => {
		const plan = compileDjMixBranding(makeDraft());

		expect(plan.schema).toBe('aimvs-dj-mix-branding/v1');
		expect(plan.fileStem).toBe('dj-nova-midnight-transmission-aimvs-0007');
	});

	it('builds a deterministic comment with a numbered tracklist and explicit marker', () => {
		const plan = compileDjMixBranding(makeDraft());

		expect(plan.metadata.comment).toContain('Nightside Records · AIMVS-0007');
		expect(plan.metadata.comment).toContain('The AI Music Video Show');
		expect(plan.metadata.comment).toContain('Human DJs Meet AI VJs');
		expect(plan.metadata.comment).toContain('Mixed live in one take.');
		expect(plan.metadata.comment).toContain('Explicit');
		expect(plan.metadata.comment).toContain('01. Alice — First Light');
		expect(plan.metadata.comment).toContain('02. Alice — Second Wind');
		expect(plan.metadata.comment).toContain('03. Alice — Last Call');
		expect(plan.metadata.comment.split('\n').filter((line) => /^\d{2}\. /.test(line))).toHaveLength(
			3
		);
		expect(plan.metadata.explicit).toBe(true);
		expect(plan.metadata.album).toBe('Nightside Records');
		expect(plan.metadata.recordedAt).toBe('2026-10-01');
	});

	it('omits the watermark when branding disables it', () => {
		const plan = compileDjMixBranding(makeDraft());
		expect(plan.watermark).toBeNull();
	});

	it('trims the watermark separator when the tagline is empty', () => {
		const draft = structuredClone(makeDraft());
		draft.branding.watermark = true;
		draft.branding.stationTagline = '';

		const plan = compileDjMixBranding(draft);

		expect(plan.watermark).toEqual({
			text: 'The AI Music Video Show',
			position: 'top-right',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81'
		});
	});

	it('maps every track to a card and lists credits without duplicates', () => {
		const plan = compileDjMixBranding(makeDraft());

		expect(plan.trackCards.map((card) => card.trackIndex)).toEqual([1, 2, 3]);
		expect(plan.trackCards[0]).toMatchObject({
			startSeconds: 0,
			endSeconds: 600,
			style: 'panel',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81'
		});
		expect(plan.lowerThird).toEqual({
			style: 'panel',
			anchor: 'bottom-left',
			primaryColor: '#0f172a',
			accentColor: '#ff6b81'
		});
		expect(plan.credits).toContain('Mixed live in one take.');
		expect(plan.credits).toContain('Nightside Records · AIMVS-0007');
		expect(plan.credits).toContain('Alice — First Light');
		expect(new Set(plan.credits).size).toBe(plan.credits.length);
	});
});

describe('djMixDraftSchema', () => {
	it('accepts the helper draft', () => {
		expect(djMixDraftSchema.safeParse(makeDraft()).success).toBe(true);
	});

	it('rejects overlapping tracks', () => {
		const draft = structuredClone(makeDraft());
		draft.tracks[1].startSeconds = 599;

		const result = djMixDraftSchema.safeParse(draft);

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(result.error.issues.some((issue) => issue.message.includes('must not overlap'))).toBe(
				true
			);
		}
	});

	it('rejects non-contiguous source offsets', () => {
		const draft = structuredClone(makeDraft());
		draft.audio.sources[1].startOffsetSeconds = 500;

		const result = djMixDraftSchema.safeParse(draft);

		expect(result.success).toBe(false);
		if (!result.success) {
			expect(
				result.error.issues.some((issue) => issue.message.includes('must be contiguous'))
			).toBe(true);
		}
	});
});
