// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it } from 'vitest';
import {
	effectiveCatalogItem,
	humanCueRoleLabel,
	hydrateCompilationRecord,
	loadWorkingCrates,
	masterReviewStatus,
	matchesCatalogSearch,
	missingMetadataFields,
	programmeMediaSegments,
	synthesizedTags,
	type CatalogItem,
	type CompilationPlan,
	type CompilationRecord
} from '../../src/lib/show-compiler/client';

function makeItem(overrides: Partial<CatalogItem> = {}): CatalogItem {
	return {
		id: 'clip-1',
		name: 'raw-filename.mp4',
		title: 'Midnight Drive',
		kind: 'clip',
		path: '/tmp/clip-1.mp4',
		durationSeconds: 215,
		height: 1080,
		videoCodec: 'h264',
		hasAudio: true,
		genre: 'Synthwave',
		sha256: 'd'.repeat(64),
		...overrides
	};
}

describe('show-compiler client helpers', () => {
	beforeEach(() => {
		const store = new Map<string, string>();
		Object.defineProperty(globalThis, 'localStorage', {
			configurable: true,
			value: {
				getItem: (k: string) => store.get(k) ?? null,
				setItem: (k: string, v: string) => {
					store.set(k, v);
				},
				removeItem: (k: string) => {
					store.delete(k);
				}
			}
		});
	});

	it.each([false, true])(
		'requires a matching render and current master for sign-off (approved=%s)',
		(approved) => {
			const master = { integratedLufs: -14, truePeakDbtp: -1, profileCurrent: true, bound: true };
			expect(
				masterReviewStatus({ matchesRender: false, broadcastMaster: master }, approved)
			).toEqual({ current: false, label: 'Draft' });
			for (const broadcastMaster of [null, { ...master, profileCurrent: false }]) {
				expect(masterReviewStatus({ matchesRender: true, broadcastMaster }, approved)).toEqual({
					current: false,
					label: 'Needs master'
				});
			}
			expect(
				masterReviewStatus({ matchesRender: true, broadcastMaster: master }, approved)
			).toEqual({ current: true, label: approved ? 'Dual QC approved' : 'Ready for sign-off' });
		}
	);

	it('hydrates legacy compilation bookends and premiereChoices without stripping them', () => {
		const legacy: CompilationRecord = {
			id: 'comp-01',
			name: 'Show 1',
			title: 'Episode 1',
			clipIds: ['clip-a', 'clip-b'],
			bookends: { intro: 'bump-intro', end: 'bump-end' },
			premiereChoices: { 'clip-b': 'bump-prem' }
		};
		const hydrated = hydrateCompilationRecord(legacy);
		expect(hydrated.items).toEqual([
			{ id: 'bump-intro', kind: 'bumper', role: 'intro' },
			{ id: 'clip-a', kind: 'clip' },
			{ id: 'bump-prem', kind: 'bumper', role: 'premiere' },
			{ id: 'clip-b', kind: 'clip' },
			{ id: 'bump-end', kind: 'bumper', role: 'end' }
		]);
	});

	it('loads both legacy standalone Map-entries working crates and desktop Record format', () => {
		localStorage.setItem(
			'dj-sets-working-crates',
			JSON.stringify([
				['comp-01', [{ id: 'clip-1' }, 'clip-2']],
				['comp-02', [{ key: 'cloud-9' }]]
			])
		);
		expect(loadWorkingCrates()).toEqual({
			'comp-01': ['clip-1', 'clip-2'],
			'comp-02': ['cloud-9']
		});

		localStorage.setItem(
			'dj-sets-working-crates',
			JSON.stringify({ 'comp-03': ['clip-7'] })
		);
		expect(loadWorkingCrates()).toEqual({ 'comp-03': ['clip-7'] });
	});

	it('overlays matching corrections onto catalog items and evaluates metadata gaps & search', () => {
		const item = makeItem();
		expect(missingMetadataFields(item)).toEqual(['creator', 'creator DID', 'content DID']);

		const correction = {
			sha256: item.sha256,
			creatorName: 'Cody M. Brooks',
			creatorDid: 'did:webvh:creator-1',
			contentDid: 'did:ric:content-1',
			genre: 'Holiday Rock',
			tags: ['Christmas']
		};
		const eff = effectiveCatalogItem(item, correction);
		expect(eff.creatorName).toBe('Cody M. Brooks');
		expect(eff.genre).toBe('Holiday Rock');
		expect(missingMetadataFields(item, correction)).toEqual([]);
		expect(synthesizedTags(eff)).toContain('1080p');
		expect(synthesizedTags(eff)).toContain('Christmas');
		expect(matchesCatalogSearch(item, 'cody holiday 1080p', correction)).toBe(true);

		// Mismatched SHA correction must NOT apply
		expect(
			effectiveCatalogItem(item, { ...correction, sha256: 'e'.repeat(64) }).creatorName
		).toBeUndefined();
	});

	it('filters programme media segments cleanly and maps human cue role labels', () => {
		const plan: CompilationPlan = {
			title: 'Show 1',
			fps: 30,
			totalFrames: 900,
			digest: 'abc',
			segments: [
				{ kind: 'bumper', id: 'b-1', role: 'intro', startFrame: 0, frameCount: 150 },
				{ kind: 'transition', id: 'xfade', startFrame: 150, frameCount: 30 },
				{ kind: 'clip', id: 'c-1', startFrame: 180, frameCount: 720 }
			]
		};
		expect(programmeMediaSegments(plan).map((s) => s.id)).toEqual(['b-1', 'c-1']);
		expect(humanCueRoleLabel('intro')).toBe('Opening');
		expect(humanCueRoleLabel('premiere')).toBe('World Premiere ident');
		expect(humanCueRoleLabel('end')).toBe('Show sign-off');
	});
});
