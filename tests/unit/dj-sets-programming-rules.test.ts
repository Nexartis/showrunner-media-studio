// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { planCompilationFit } from '../../src/lib/dj-mix/compilation-fit.ts';
import { describe, expect, it } from 'vitest';
import { auditProgramming, assertProgramming, compileProgram, type ProgrammingInputs, type ProgrammingPlan } from '../../scripts/dj-sets-program.mts';

const source = 'a'.repeat(64);
const derivative = 'b'.repeat(64);
function inputs(): ProgrammingInputs {
	return {
		catalog: { items: [
			{ id: 'snow', kind: 'bumper', name: 'Snowball', path: '/snow.mp4', sha256: source, durationSeconds: 12 },
			{ id: 'intro', kind: 'bumper', name: 'Snowball opener', path: '/intro.mp4', sha256: derivative, durationSeconds: 15 },
			{ id: 'music', kind: 'clip', name: 'Music', path: '/music.mp4', sha256: 'c'.repeat(64), durationSeconds: 60, contentDid: 'did:example:music' }
		] },
		manifest: null, metadata: null
	};
}
function plan(compId: string, id: string, kind: 'clip' | 'bumper', frames: number): ProgrammingPlan {
	return { compId, plan: { fps: 30, segments: [{ id, kind, frameCount: frames, startFrame: 0, durationSeconds: frames / 30 }] } };
}
describe('operator programming audit', () => {
	it('renders the whole saved order with its own runtime regardless of the old target', () => {
		const state = inputs();
		state.catalog.items.push(
			{ id: 'ident', kind: 'bumper', name: 'Premiere ident', path: '/ident.mp4', sha256: 'd'.repeat(64), durationSeconds: 5 }
		);
		state.catalog.programmeMedia = {
			premiereIds: ['ident'], bookends: { 'comp-02': { intro: 'intro', end: 'snow', allowIntroCut: true } }
		};
		state.metadata = { items: { music: { premiere: true } } };
		const comp = { id: 'comp-02', name: 'Winter', clipIds: ['music'] };
		const natural = compileProgram(comp, state);
		expect(natural).toEqual(compileProgram({ ...comp, targetMinutes: 1 }, state));
		expect(natural).toEqual(compileProgram({ ...comp, targetMinutes: 180 }, state));
		expect(natural.targetFrames).toBe(2769);
		expect(natural.totalFrames).toBe(2769);
		expect(natural.generatedSeconds).toBe(0);
		expect(natural.segments.map(({ id, frameCount }) => [id, frameCount])).toEqual([
			['intro', 450], ['pause', 3], ['ident', 150], ['pause', 3], ['music', 1800], ['pause', 3], ['snow', 360]
		]);
		expect(natural.editableItems).toEqual([{ id: 'music', kind: 'clip' }]);
	});

	it('compiles and audits explicitly empty bookends without restoring defaults or adding edge pauses', () => {
		const state = inputs();
		state.catalog.items.push({ id: 'ident', kind: 'bumper', name: 'Premiere ident', path: '/ident',
			sha256: 'd'.repeat(64), durationSeconds: 5 });
		state.catalog.programmeMedia = {
			premiereIds: ['ident'], bookends: { 'comp-02': { intro: 'intro', end: 'snow' } }
		};
		const comp = { id: 'comp-02', name: 'Winter', clipIds: ['music'] };
		const withoutOpening = compileProgram({ ...comp, bookends: { intro: null, end: 'snow' } }, state);
		expect(withoutOpening.segments.map(({ id, startFrame }) => [id, startFrame]))
			.toEqual([['music', 0], ['pause', 1800], ['snow', 1803]]);
		const withoutEnd = compileProgram({ ...comp, bookends: { intro: 'intro', end: null } }, state);
		expect(withoutEnd.segments.map(({ id, startFrame }) => [id, startFrame]))
			.toEqual([['intro', 0], ['pause', 450], ['music', 453]]);
		const draft = { ...comp, bookends: { intro: null, end: null } };
		const bare = compileProgram(draft, state);
		expect(bare.totalFrames).toBe(1800);
		expect(auditProgramming([{ compId: comp.id, plan: null, draft }], state).assets.map(({ id }) => id)).toEqual(['music']);
	});

	it('uses the exact explicit twelve-second opener and refuses any residual clock', () => {
		const request = { targetSeconds: 120, fps: 30, clips: [{ id: 'music', durationSeconds: 95.8 }],
			broadcast: { showId: 'comp-02', items: [{ id: 'music', kind: 'clip' as const }], introSeconds: 12, endSeconds: 12 } };
		const exact = planCompilationFit(request);
		expect(exact.segments[0].frameCount).toBe(360);
		expect(exact.segments.at(-1)?.frameCount).toBe(360);
		expect(exact.totalFrames).toBe(3600);
		try {
			planCompilationFit({ ...request, clips: [{ id: 'music', durationSeconds: 92.8 }] });
			throw new Error('Expected a programme gap');
		} catch (error) {
			expect(error).toMatchObject({ code: 'programming_clock_gap', detail: { missingFrames: 90, fps: 30, targetFrames: 3600 } });
		}
	});
	it('preserves every conflicting wheel when a composite repeats multiple original assets', () => {
		const state = inputs();
		state.provenance = { intro: { sha256: derivative, frameCount: 450, sourceCuts: [
			{ path: '/snow.mp4', sha256: source, sourceStartSeconds: 0, outputFrames: 360 },
			{ path: '/music.mp4', sha256: 'c'.repeat(64), sourceStartSeconds: 0, outputFrames: 90 }
		] } };
		const audit = auditProgramming([plan('comp-01', 'snow', 'bumper', 360), plan('comp-02', 'music', 'clip', 1800), plan('comp-03', 'intro', 'bumper', 450)], state);
		expect(audit.issues.find(({ code }) => code === 'programming_source_repeated')?.compIds).toEqual(['comp-03', 'comp-01', 'comp-02']);
	});
	it('plays explicit station cues in order and preserves their removal', () => {
		const state = inputs();
		state.catalog.items.push(
			{ id: 'p1', kind: 'bumper', name: 'Premiere one', path: '/p1', sha256: 'd'.repeat(64), durationSeconds: 15 },
			{ id: 'p2', kind: 'bumper', name: 'Premiere two', path: '/p2', sha256: 'e'.repeat(64), durationSeconds: 15 },
			{ id: 'p3', kind: 'bumper', name: 'Premiere three', path: '/p3', sha256: 'f'.repeat(64), durationSeconds: 15 }
		);
		state.catalog.programmeMedia = { premiereIds: ['p1', 'p2', 'p3'], bookends: { 'comp-02': { intro: 'intro', end: 'snow' } } };
		const draft = { id: 'comp-02', name: 'Winter', clipIds: ['music'], explicitStationCues: true,
			items: [{ id: 'music', kind: 'clip' }, { id: 'p1', kind: 'bumper', role: 'premiere' }, { id: 'intro', kind: 'bumper', role: 'intro' }] } as const;
		const plan = compileProgram({ ...draft, clipIds: [...draft.clipIds], items: [...draft.items] }, state);
		expect(plan.segments.filter(({ kind }) => kind !== 'pause').map(({ id }) => id)).toEqual(['music', 'p1', 'intro']);
		const edited = compileProgram({ ...draft, clipIds: [...draft.clipIds], items: [{ id: 'music', kind: 'clip' }] }, state);
		expect(edited.segments.map(({ id }) => id)).toEqual(['music']);
	});
	it('finds the hidden Soundroom cut inside a single labelled opener', () => {
		const state = inputs();
		state.provenance = { intro: { sha256: derivative, frameCount: 450, sourceCuts: [
			{ path: '/snow.mp4', sha256: source, sourceStartSeconds: 0, outputFrames: 360 },
			{ path: '/soundroom.mp4', sha256: 'd'.repeat(64), sourceStartSeconds: 1.3, outputFrames: 90 }
		] } };
		const audit = auditProgramming([plan('comp-02', 'intro', 'bumper', 450)], state);
		expect(audit.ok).toBe(true);
		expect(audit.issues).toContainEqual(expect.objectContaining({ code: 'station_composite_forbidden', severity: 'warning' }));
		expect(audit.assets[0].sourceCuts).toHaveLength(2);
	});
	it('finds repeated underlying source across derivatives and wheels', () => {
		const state = inputs();
		state.provenance = { intro: { sha256: derivative, frameCount: 450, reviewedWindow: true, sourceCuts: [
			{ path: '/snow.mp4', sha256: source, sourceStartSeconds: 0, outputFrames: 450 }
		] } };
		const audit = auditProgramming([plan('comp-01', 'snow', 'bumper', 360), plan('comp-02', 'intro', 'bumper', 450)], state);
		expect(audit.issues.find(({ code }) => code === 'programming_source_repeated')?.compIds).toEqual(['comp-02', 'comp-01']);
		expect(auditProgramming([plan('comp-02', 'intro', 'bumper', 300)], state).issues).toContainEqual(
			expect.objectContaining({ code: 'source_window_unreviewed', severity: 'warning' })
		);
		expect(() => assertProgramming([plan('comp-02', 'missing-asset', 'clip', 300)], state)).toThrow('absent from the catalog');
	});
	it('identifies the same music work under different encoded hashes', () => {
		const state = inputs();
		state.catalog.items.push({ ...state.catalog.items[2], id: 'music-two', sha256: 'e'.repeat(64) });
		expect(auditProgramming([plan('comp-01', 'music', 'clip', 1800), plan('comp-02', 'music-two', 'clip', 1800)], state)
			.issues.find(({ code }) => code === 'programming_source_repeated')?.previous?.compId).toBe('comp-01');
	});
	it('requires exact valid derivative evidence and sole approved interval for deliberate cuts', () => {
		const state = inputs();
		state.provenance = { intro: { sha256: derivative, frameCount: 450, reviewedWindow: true, sourceCuts: [
			{ path: '/long.mp4', sha256: source, sourceStartSeconds: 2, outputFrames: 450 }
		] } };
		expect(auditProgramming([plan('comp-02', 'intro', 'bumper', 450)], state).ok).toBe(true);
		state.provenance.intro = { invalid: true };
		expect(auditProgramming([plan('comp-02', 'intro', 'bumper', 450)], state).issues[0].code).toBe('source_provenance_invalid');
		state.provenance.intro = { sha256: 'f'.repeat(64), frameCount: 450, sourceCuts: [] };
		expect(auditProgramming([plan('comp-02', 'intro', 'bumper', 450)], state).issues).toContainEqual(
			expect.objectContaining({ code: 'source_provenance_invalid', severity: 'warning' })
		);
	});
	it('accepts intentional reuse of one bumper and preserves each position in a saved draft', () => {
		const state = inputs();
		const audit = auditProgramming([{ compId: 'comp-02', plan: null, draft: {
			id: 'comp-02', name: 'Winter', targetMinutes: 60, clipIds: ['music'], items: [
				{ id: 'snow', kind: 'bumper' }, { id: 'music', kind: 'clip' }, { id: 'snow', kind: 'bumper' }
			]
		} }], state);
		expect(audit.assets.map(({ startFrame }) => startFrame)).toEqual([null, null, null]);
		expect(audit.ok).toBe(true);
		expect(audit.assets.map(({ id }) => id)).toEqual(['snow', 'music', 'snow']);
		expect(auditProgramming([plan('comp-01', 'snow', 'bumper', 360), plan('comp-02', 'snow', 'bumper', 360)], state).ok).toBe(true);
	});
});
