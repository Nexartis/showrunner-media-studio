// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import {
	analyzeNightLineup,
	analyzeShow,
	computeAutoSeparatedCueIndex,
	type AnalyticsCatalogCue,
	type AnalyticsCompInput
} from '../../src/lib/show-compiler/analytics';
import { auditProgramming, isProgrammingBlocker } from '../../scripts/dj-sets-program.mts';
import {
	assessDeliveryPackage,
	buildRegisteredTrackList
} from '../../scripts/dj-sets-delivery-package.mjs';

function sampleCatalog(): AnalyticsCatalogCue[] {
	return [
		{
			id: 'clip-1',
			title: 'Neon Horizon',
			artist: 'Saints of the Sage',
			kind: 'clip',
			durationSeconds: 210,
			sha256: 'a'.repeat(64),
			contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-1',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:1',
			isPremiere: true,
			neverAired: true,
			bpm: 126,
			energy: 0.78,
			energyBand: 'high',
			integratedLufs: -14.0,
			genre: 'Synthwave',
			moods: ['energetic'],
			themes: ['sci_fi']
		},
		{
			id: 'clip-2',
			title: 'Echoes of Steel',
			artist: 'Saints of the Sage',
			kind: 'clip',
			durationSeconds: 195,
			sha256: 'b'.repeat(64),
			neverAired: true,
			airingCount: 0,
			daysSinceLastAired: null,
			bpm: 82,
			energy: 0.3,
			energyBand: 'chill',
			integratedLufs: -21.5,
			genre: 'Ambient',
			moods: ['chill'],
			themes: ['sci_fi']
		},
		{
			id: 'clip-3',
			title: 'Midnight Drift',
			artist: 'Luna Vega',
			kind: 'clip',
			durationSeconds: 220,
			sha256: 'c'.repeat(64),
			contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-3',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:3',
			airingCount: 2,
			daysSinceLastAired: 45,
			neverAired: false,
			bpm: 118,
			energy: 0.65,
			energyBand: 'upbeat',
			integratedLufs: -13.8,
			genre: 'Synthwave',
			moods: ['uplifting'],
			themes: ['retro']
		},
		{
			id: 'bump-1',
			title: 'Station Ident',
			kind: 'bumper',
			durationSeconds: 12,
			sha256: 'd'.repeat(64)
		}
	];
}

describe('Programming Intelligence & Compilation Analytics Service', () => {
	it('keeps missing history and unverified zero counts out of rotation metrics', () => {
		const report = analyzeShow({
			comp: { id: 'offline', title: 'Offline', targetMinutes: 2,
				items: [{ id: 'missing', kind: 'clip' }, { id: 'unknown', kind: 'clip' }] },
			catalogById: new Map([['unknown', { id: 'unknown', kind: 'clip', durationSeconds: 60, airingCount: 0, neverAired: false }]])
		});
		expect(report.freshness).toMatchObject({
			unknownCount: 2, premiereCount: 0, unplayedCount: 0,
			recentRepeatCount: 0, restedCount: 0, freshRatio: null
		});
	});

	it('keeps incomplete and contradictory history unknown even for editorial premieres', () => {
		const cases = [
			{ airingCount: 0, neverAired: false, daysSinceLastAired: null },
			{ neverAired: true, daysSinceLastAired: null },
			{ airingCount: 0, neverAired: true },
			{ airingCount: 0, neverAired: true, daysSinceLastAired: 1 },
			{ airingCount: 0, neverAired: true, daysSinceLastAired: null, lastAiredAt: '2026-12-01T00:00:00Z' },
			{ airingCount: 1, neverAired: true, daysSinceLastAired: 1 },
			{ airingCount: 1, daysSinceLastAired: 2 },
			{ airingCount: 1, neverAired: false, daysSinceLastAired: null },
			{ airingCount: 2, neverAired: false, daysSinceLastAired: -1 },
			{ airingCount: 2, neverAired: false, daysSinceLastAired: 30, lastAiredAt: 'invalid' },
			{ airingCount: 2, neverAired: false, daysSinceLastAired: 30, lastAiredAt: '2999-01-01T00:00:00Z' },
			{ airingCount: 1.5, neverAired: false, daysSinceLastAired: 7 }
		];
		const catalog = cases.map((history, index): AnalyticsCatalogCue => ({
			id: String(index), kind: 'clip', durationSeconds: 60, isPremiere: true, ...history
		}));
		const report = analyzeShow({
			comp: { id: 'draft', title: 'Draft', items: catalog.map(({ id, kind }) => ({ id, kind })) },
			catalogById: new Map(catalog.map((item) => [item.id, item]))
		});
		expect(report.freshness).toMatchObject({
			premiereCount: cases.length, unknownCount: cases.length, unplayedCount: 0,
			restedCount: 0, recentRepeatCount: 0, freshRatio: null
		});
	});

	it('counts each clip once in rotation and computes freshness only among known clips', () => {
		const catalog: AnalyticsCatalogCue[] = [
			{ id: 'unknown', kind: 'clip', durationSeconds: 60, tags: ['premiere'] },
			{ id: 'first', kind: 'clip', durationSeconds: 60, isPremiere: true,
				airingCount: 0, neverAired: true, daysSinceLastAired: null },
			{ id: 'repeat', kind: 'clip', durationSeconds: 60, tags: ['world_premiere'],
				airingCount: 3, neverAired: false, daysSinceLastAired: 2 },
			{ id: 'rested', kind: 'clip', durationSeconds: 60,
				airingCount: 1, neverAired: false, daysSinceLastAired: 30, lastAiredAt: '2025-01-01T00:00:00Z' }
		];
		const night = analyzeNightLineup({
			comps: [{ id: 'mix', title: 'Mix', items: catalog.map(({ id, kind }) => ({ id, kind })) }],
			catalog
		});
		expect(night.totals).toMatchObject({ totalPremieres: 3, totalUnplayed: 1 });
		expect(night.shows[0].freshness).toMatchObject({
			premiereCount: 3, unknownCount: 1, unplayedCount: 1,
			restedCount: 1, recentRepeatCount: 1, freshRatio: 0.333
		});
	});

	it('computes live energy/BPM/loudness/freshness/diversity analytics strictly as non-blocking advisories', () => {
		const catalog = sampleCatalog();
		const comp: AnalyticsCompInput = {
			id: 'comp-01',
			title: 'Friday Features',
			targetMinutes: 10,
			items: [
				{ id: 'bump-1', kind: 'bumper', role: 'intro' },
				{ id: 'clip-1', kind: 'clip' },
				{ id: 'clip-2', kind: 'clip' },
				{ id: 'clip-3', kind: 'clip' }
			]
		};

		const report = analyzeShow({
			comp,
			catalogById: new Map(catalog.map((c) => [c.id, c]))
		});

		expect(report.advisoryOnly).toBe(true);
		expect(report.runtime.clipCount).toBe(3);
		expect(report.runtime.bumperCount).toBe(1);
		expect(report.freshness.premiereCount).toBe(1);
		expect(report.freshness.unknownCount).toBe(1);
		expect(report.freshness.freshRatio).toBe(0.5);
		expect(report.freshness.unplayedCount).toBe(1);
		expect(report.freshness.restedCount).toBe(1);
		expect(report.diversity.uniqueArtists).toBe(2);
		expect(report.diversity.backToBackArtistCount).toBe(1);
		expect(report.pacing.bpmJumpCount).toBe(1);
		expect(report.pacing.energyCliffCount).toBe(1);
		expect(report.loudness.outlierCount).toBe(0); // spread 7.7 LU across 3 clips, avg -16.4, max delta 5.1 LU
		expect(report.attribution.registeredTrackCount).toBe(2);
		expect(report.attribution.unregisteredTrackCount).toBe(1);
		expect(report.insights.every((n) => n.severity === 'insight' || n.severity === 'advisory')).toBe(
			true
		);
		expect(report.openAdvisoryCount).toBeGreaterThan(0);

		// Curator keeps the back-to-back artist double-feature → open advisory count drops cleanly!
		const repeatInsight = report.insights.find((n) => n.code === 'back_to_back_artist');
		expect(repeatInsight).toBeDefined();
		const keptReport = analyzeShow({
			comp: {
				...comp,
				advisoryDispositions: {
					[repeatInsight!.id]: {
						decision: 'kept',
						reason: 'Intentional artist spotlight double-feature',
						decidedAt: '2026-12-05T18:00:00.000Z'
					}
				}
			},
			catalogById: new Map(catalog.map((c) => [c.id, c]))
		});
		expect(keptReport.keptAdvisoryCount).toBe(1);
		expect(keptReport.openAdvisoryCount).toBe(report.openAdvisoryCount - 1);
	});

	it('detects cross-show overlaps across the night lineup without blocking', () => {
		const catalog = sampleCatalog();
		const night = analyzeNightLineup({
			comps: [
				{
					id: 'comp-01',
					title: 'Show One',
					items: [
						{ id: 'clip-1', kind: 'clip' },
						{ id: 'clip-3', kind: 'clip' }
					]
				},
				{
					id: 'comp-02',
					title: 'Show Two',
					items: [
						{ id: 'clip-3', kind: 'clip' },
						{ id: 'clip-2', kind: 'clip' }
					]
				}
			],
			catalog
		});

		expect(night.advisoryOnly).toBe(true);
		expect(night.totals.showCount).toBe(2);
		expect(night.totals.scheduledUniqueClips).toBe(3);
		expect(night.totals.crossShowOverlapCount).toBe(1);
		expect(night.crossShowOverlaps[0]?.itemId).toBe('clip-3');
		expect(night.crossShowOverlaps[0]?.compIds).toEqual(['comp-01', 'comp-02']);
	});

	it('auto-separates back-to-back artist cues to the nearest non-clashing slot', () => {
		const catalog = sampleCatalog();
		const items: Array<{ id: string; kind: 'clip' | 'bumper' }> = [
			{ id: 'clip-1', kind: 'clip' }, // Saints of the Sage
			{ id: 'clip-2', kind: 'clip' }, // Saints of the Sage (back-to-back!)
			{ id: 'clip-3', kind: 'clip' } // Luna Vega
		];
		const dest = computeAutoSeparatedCueIndex(
			items,
			new Map(catalog.map((c) => [c.id, c])),
			1
		);
		expect(dest).toBe(2); // moves after Luna Vega
	});

	it('treats editorial/provenance findings in auditProgramming as non-blocking advisories while keeping physical source_missing as a blocker', () => {
		const catalog = {
			items: [
				{
					id: 'clip-no-hash',
					name: 'Local Video Without SHA',
					path: '/tmp/local.mp4',
					kind: 'clip',
					durationSeconds: 180
				}
			]
		};
		const auditOk = auditProgramming(
			[
				{
					compId: 'comp-01',
					plan: {
						fps: 30,
						segments: [
							{ id: 'clip-no-hash', kind: 'clip', startFrame: 0, frameCount: 5400, durationSeconds: 180 }
						]
					}
				}
			],
			{ catalog } as never
		);
		expect(auditOk.ok).toBe(true);
		expect(auditOk.issues.some((i) => i.code === 'source_digest_missing')).toBe(true);
		expect(auditOk.issues.filter(isProgrammingBlocker)).toHaveLength(0);

		const auditMissing = auditProgramming(
			[
				{
					compId: 'comp-01',
					plan: {
						fps: 30,
						segments: [
							{ id: 'does-not-exist', kind: 'clip', startFrame: 0, frameCount: 900, durationSeconds: 30 }
						]
					}
				}
			],
			{ catalog } as never
		);
		expect(auditMissing.ok).toBe(false);
		expect(auditMissing.issues.filter(isProgrammingBlocker)[0]?.code).toBe('source_missing');
	});

	it('allows local delivery & track-list export even when tracks lack OCME DIDs or programmeMedia', () => {
		const plan = {
			title: 'Curator Custom Set',
			fps: 30,
			premiereClipIds: [],
			segments: [
				{ id: 'clip-local', kind: 'clip', startFrame: 0, frameCount: 5400 },
				{ id: 'clip-reg', kind: 'clip', startFrame: 5400, frameCount: 5400 }
			]
		};
		const catalog = {
			items: [
				{ id: 'clip-local', name: 'Local Unregistered Track', kind: 'clip', durationSeconds: 180 },
				{
					id: 'clip-reg',
					name: 'Registered Track',
					kind: 'clip',
					durationSeconds: 180,
					contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-reg',
					creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:reg',
					creatorName: 'Registered Artist'
				}
			]
		};

		const readiness = assessDeliveryPackage(plan, catalog, {});
		expect(readiness.ok).toBe(true);
		expect(readiness.issues.length).toBeGreaterThan(0);

		const trackList = buildRegisteredTrackList(plan, catalog, {});
		expect(trackList.entries).toHaveLength(1);
		expect(trackList.omitted).toHaveLength(1);
		expect(trackList.advisories.length).toBeGreaterThan(0);
	});
});
