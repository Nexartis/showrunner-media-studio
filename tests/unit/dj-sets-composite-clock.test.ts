// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { compileProgram, type ProgramItem } from '../../scripts/dj-sets-program.mts';
import { buildRegisteredTrackList, deliveryVersionBasis } from '../../scripts/dj-sets-delivery-package.mjs';
import {
	EXACT_OVERLAP_CLOCK,
	compositeClock,
	matchesMasterClock,
	matchesRenderClock,
	programmeCues,
	readRenderEvidence
} from '../../scripts/dj-sets-runtime.mjs';

const cut = { templateId: 'hard_cut' } as const;
const dissolve = { ...cut, visualEffect: 'dissolve', effectDurationSeconds: 1 } as const;
type Slot = [seconds: number, transition?: ProgramItem['transitionToNext'], kind?: ProgramItem['kind']];

function fixture(slots: Slot[]) {
	const items = slots.map(([durationSeconds, transitionToNext, kind = 'clip'], i) => ({
		id: String(i),
		name: 'Song ' + i,
		path: 'fixture-' + i,
		kind,
		durationSeconds,
		transitionToNext,
		contentDid: 'did:example:song-' + i,
		creatorDid: 'did:example:artist',
		creatorName: 'Fixture artist'
	}));
	const catalog = { items };
	const plan = compileProgram(
		{
			id: 'comp-01',
			name: 'Fixture',
			items,
			clipIds: items.filter((item) => item.kind === 'clip').map((item) => item.id),
			explicitStationCues: true
		},
		{ catalog, manifest: null, metadata: null }
	);
	return { plan, catalog };
}

describe('Show Compiler composite clock', () => {
	it('delivers both full contributors at all ten joins, preserving the saved edit and digest', () => {
		const { plan, catalog } = fixture(Array<Slot>(11).fill([10, dissolve]));
		const before = structuredClone(plan);
		const selection = buildRegisteredTrackList(plan, catalog, {});
		const clock = compositeClock(plan);
		expect(clock.totalFrames).toBe(3000);
		expect(selection.totalFrames).toBe(3000);
		expect(selection.entries).toHaveLength(11);
		expect(selection.timecodedProgramme).toHaveLength(11);
		for (let i = 0; i < 11; i++) {
			const expected = {
				startFrame: 270 * i,
				startSeconds: 9 * i,
				frameCount: 300,
				durationSeconds: 10
			};
			expect(selection.entries[i]).toMatchObject(expected);
			expect(selection.timecodedProgramme[i]).toMatchObject(expected);
			expect(clock.media[i]).toMatchObject({ startFrame: 270 * i, overlapFrames: i ? 30 : 0 });
		}
		expect(plan).toEqual(before);
		expect(plan.totalFrames).toBe(3300);
		expect(plan.segments.at(-1)?.startFrame).toBe(3000);
	});

	it('leaves eleven hard cuts at 3300 frames and reads legacy exact hard-cut evidence', () => {
		const { plan, catalog } = fixture(Array<Slot>(11).fill([10, cut]));
		const selection = buildRegisteredTrackList(plan, catalog, {});
		expect(selection.totalFrames).toBe(3300);
		expect(selection.entries.at(-1)).toMatchObject({ startFrame: 3000, frameCount: 300 });
		expect(matchesRenderClock(plan, { fps: 30, targetFrames: 3300, totalFrames: 3300 })).toBe(true);
		expect(matchesMasterClock(plan, { fps: 30, frames: 3300 })).toBe(true);
	});

	it('ends three five-second clips with two dissolves at frame 390', () => {
		const { plan } = fixture([[5, dissolve], [5, dissolve], [5]]);
		expect(compositeClock(plan)).toMatchObject({ totalFrames: 390, startFrames: [0, 120, 240] });
	});

	it('uses the same target and full bumper intervals for delivery and track handoff', () => {
		const { plan, catalog } = fixture([[5, dissolve], [2, dissolve, 'bumper'], [5]]);
		const selection = buildRegisteredTrackList(plan, catalog, {});
		const proof = deliveryVersionBasis({
			compId: 'comp-01',
			correctionsRevision: 1,
			plan,
			catalog,
			corrections: {},
			master: { sha256: 'a'.repeat(64), bytes: 100 }
		});
		expect(proof.targetFrames).toBe(300);
		expect(proof.targetFrames).toBe(selection.totalFrames);
		expect(proof.planDigest).toBe(plan.digest);
		expect(proof.timecodedProgramme).toEqual(selection.timecodedProgramme);
		expect(proof.timecodedProgramme).toMatchObject([
			{ kind: 'clip', startFrame: 0, frameCount: 150 },
			{ kind: 'bumper', startFrame: 120, frameCount: 60 },
			{ kind: 'clip', startFrame: 150, frameCount: 150 }
		]);
	});

	it('shifts pauses, bumpers and omitted tracks without counting the dissolve as a pause', () => {
		const { plan, catalog } = fixture([
			[10, dissolve],
			[10, { ...cut, pauseSeconds: 0.5 }],
			[2, cut, 'bumper'],
			[10]
		]);
		catalog.items[1].contentDid = '';
		const selection = buildRegisteredTrackList(plan, catalog, {});
		expect(selection.totalFrames).toBe(945);
		expect(selection.timecodedProgramme).toMatchObject([
			{ kind: 'clip', startFrame: 0, frameCount: 300 },
			{ kind: 'clip', startFrame: 270, frameCount: 300 },
			{ kind: 'pause', startFrame: 570, frameCount: 15 },
			{ kind: 'bumper', startFrame: 585, frameCount: 60 },
			{ kind: 'clip', startFrame: 645, frameCount: 300 }
		]);
		expect(selection.omitted).toMatchObject([{ programmeOrder: 2, startFrame: 270 }]);
		expect(selection.entries.at(-1)).toMatchObject({ order: 2, programmeOrder: 3, startFrame: 645 });
		expect(programmeCues(plan)).toMatchObject([
			{ startFrame: 0, pauseAfterSeconds: 0 },
			{ startFrame: 270, pauseAfterSeconds: 0.5 },
			{ startFrame: 585, startSeconds: 19.5 },
			{ startFrame: 645, startSeconds: 21.5 }
		]);
	});

	it('keeps an authored hold and pause once on the composite clock', () => {
		const { plan } = fixture([
			[10, dissolve],
			[10, { ...cut, holdLastFrameSeconds: 1, pauseSeconds: 0.5 }],
			[10]
		]);
		expect(compositeClock(plan)).toMatchObject({
			startFrames: [0, 270, 570, 615],
			totalFrames: 915,
			media: [{ pauseFrames: 0 }, { pauseFrames: 45 }, { pauseFrames: 0 }]
		});
	});

	it('clamps to half of each adjacent clip, rounding down', () => {
		const { plan } = fixture([[0.5, dissolve], [5, dissolve], [0.7]]);
		expect(compositeClock(plan)).toMatchObject({
			startFrames: [0, 8, 148],
			totalFrames: 169,
			media: [{ overlapFrames: 0 }, { overlapFrames: 7 }, { overlapFrames: 10 }]
		});
	});

	it('keeps cue starts ordered across a 15-frame middle clip between two 300-frame clips', () => {
		const { plan, catalog } = fixture([[10, dissolve], [0.5, dissolve], [10]]);
		const clock = compositeClock(plan);
		expect(clock.startFrames).toEqual([0, 293, 301]);
		expect(clock.media.map((entry) => entry.overlapFrames)).toEqual([0, 7, 7]);
		expect(clock.totalFrames).toBe(601);
		expect(buildRegisteredTrackList(plan, catalog, {}).timecodedProgramme).toMatchObject([
			{ startFrame: 0, frameCount: 300 },
			{ startFrame: 293, frameCount: 15 },
			{ startFrame: 301, frameCount: 300 }
		]);
	});

	it('never borrows pause frames from either side of a short bumper', () => {
		const pause = { ...cut, pauseSeconds: 2 };
		const before = fixture([[10, pause], [0.5, dissolve, 'bumper'], [10]]);
		expect(compositeClock(before.plan).startFrames).toEqual([0, 300, 360, 368]);
		const after = fixture([[10, dissolve], [0.5, pause, 'bumper'], [10]]);
		expect(compositeClock(after.plan).startFrames).toEqual([0, 293, 308, 368]);
	});

	it('uses a cut beside a one-frame contributor', () => {
		const { plan } = fixture([[10, dissolve], [1 / 30, dissolve], [10]]);
		expect(compositeClock(plan)).toMatchObject({
			startFrames: [0, 300, 301],
			totalFrames: 601,
			hasVisualXfade: false
		});
	});

	it('rejects unmarked legacy overlap reports even when every recorded total agrees', () => {
		const { plan } = fixture([[5, dissolve], [5]]);
		const render = {
			fps: 30,
			hasVisualXfade: true,
			targetFrames: 270,
			totalFrames: 270,
			targetSeconds: 9,
			pcm: { sampleRate: 48000, samples: 432000 },
			artifact: { audioSamples: 432000 }
		};
		const master = { fps: 30, frames: 270, samples: 432000, audioRate: 48000 };
		expect(matchesRenderClock(plan, render)).toBe(false);
		expect(matchesMasterClock(plan, master)).toBe(false);
		expect(matchesRenderClock(plan, { ...render, clockMeasurement: true })).toBe(false);
		expect(matchesMasterClock(plan, { ...master, clockMeasurement: 'estimated' })).toBe(false);
		expect(matchesRenderClock(plan, { ...render, clockMeasurement: EXACT_OVERLAP_CLOCK })).toBe(true);
		expect(matchesMasterClock(plan, { ...master, clockMeasurement: EXACT_OVERLAP_CLOCK })).toBe(true);
	});

	it('recovers only valid authored gains for a bound legacy rerender without admitting the artifact', () => {
		const { plan } = fixture([
			[10, dissolve],
			[10, { ...cut, pauseSeconds: 0.5 }],
			[2, cut, 'bumper'],
			[10, cut],
			[10, cut],
			[10]
		]);
		const info = { size: 1024, mtimeMs: 100 };
		const evidence = {
			planDigest: plan.digest,
			fps: 30,
			hasVisualXfade: true,
			targetFrames: 1545,
			totalFrames: 1545,
			pcm: { sampleRate: 48000, samples: 2472000 },
			artifact: { bytes: info.size, mtimeMs: info.mtimeMs, audioSamples: 2472000 },
			audioMix: { 0: -24, 270: -3, 300: 8, 600: 2, 615: -1.5, 675: 9, 975: '5', 1275: -25 }
		};
		const prior = readRenderEvidence(plan, evidence, info, plan);
		expect(prior).toEqual({
			plan: null,
			artifact: null,
			audioMix: {},
			editorMix: { planDigest: plan.digest, gainByStartFrame: { 0: -24, 300: 8, 615: -1.5 } }
		});
		const changed = { ...plan, digest: 'd'.repeat(64) };
		expect(readRenderEvidence(changed, evidence, info, plan).editorMix).toBeNull();
		expect(readRenderEvidence(plan, evidence, info, changed).editorMix).toBeNull();
		expect(readRenderEvidence(plan, evidence, { ...info, size: 999 }, plan).editorMix).toBeNull();
		expect(readRenderEvidence(plan, evidence, { ...info, mtimeMs: 101 }, plan).editorMix).toBeNull();
		expect(readRenderEvidence(plan, { ...evidence, audioMix: [3] }, info, plan).editorMix).toBeNull();
		const measured = { ...evidence, audioMix: { 300: 8 }, clockMeasurement: EXACT_OVERLAP_CLOCK };
		expect(readRenderEvidence(plan, measured, info, plan)).toMatchObject({
			plan: { digest: plan.digest },
			artifact: { bytes: 1024, mtimeMs: 100 },
			audioMix: { 300: 8 },
			editorMix: null
		});
	});

	it('refuses the old sequential target, inexact frames, stale samples and contradictory flags', () => {
		const { plan } = fixture(Array<Slot>(11).fill([10, dissolve]));
		const render = {
			fps: 30,
			clockMeasurement: EXACT_OVERLAP_CLOCK,
			hasVisualXfade: true,
			targetFrames: 3000,
			totalFrames: 3000,
			pcm: { sampleRate: 48000, samples: 4800000 },
			artifact: { audioSamples: 4800000 }
		};
		expect(matchesRenderClock(plan, render)).toBe(true);
		for (const change of [
			{ targetFrames: 3300, totalFrames: 3300 },
			{ targetFrames: 3300 },
			{ targetSeconds: 110 },
			{ totalFrames: 3001 },
			{ totalFrames: '3000' },
			{ fps: 24 },
			{ hasVisualXfade: false },
			{ hasVisualXfade: undefined },
			{ pcm: undefined },
			{ pcm: { ...render.pcm, samples: 4799999 } },
			{ artifact: { audioSamples: 4800001 } }
		]) {
			expect(matchesRenderClock(plan, { ...render, ...change })).toBe(false);
		}
		const master = { fps: 30, frames: 3000, audioRate: 48000, samples: 4800000, clockMeasurement: EXACT_OVERLAP_CLOCK };
		expect(matchesMasterClock(plan, master)).toBe(true);
		expect(matchesMasterClock(plan, { ...master, frames: 3300 })).toBe(false);
		expect(matchesMasterClock(plan, { ...master, samples: 4799999 })).toBe(false);
	});

	it('rejects damaged edit intervals instead of falling back to sequential timing', () => {
		const { plan } = fixture([[5, dissolve], [5]]);
		const [first, second] = plan.segments;
		for (const segments of [
			[{ ...first, frameCount: 0 }, second],
			[first, { ...second, startFrame: 120 }],
			[first, { ...second, kind: 'pause' }],
			[{ ...first, transitionOut: { visualEffect: 'dissolve', xfadeFrames: -1 } }, second],
			[{ ...first, transitionOut: { visualEffect: 'none', xfadeFrames: 30 } }, second]
		]) {
			expect(() => compositeClock({ ...plan, segments })).toThrow(/invalid_programme_/);
		}
	});
});
