// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { compositeClock } from '../../scripts/dj-sets-runtime.mjs';
import {
	deliveryChannelStatus,
	effectiveCatalogItem,
	humanCueRoleLabel,
	hydrateCompilationRecord,
	loadWorkingCrates,
	masterReviewStatus,
	matchesCatalogSearch,
	missingMetadataFields,
	programmeMediaSegments,
	programmeRuntimeSeconds,
	programmeRuler,
	programmeSeek,
	stageLocalDelivery,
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

	it('seeks into the dissolved programme while preserving authored edit positions', () => {
		const plan: CompilationPlan = {
			title: 'Synthetic programme',
			fps: 30,
			totalFrames: 3300,
			digest: 'clock',
			segments: Array.from({ length: 11 }, (_, i) => ({
				kind: 'clip', id: String(i), startFrame: i * 300, frameCount: 300,
				transitionOut: i < 10 ? { visualEffect: 'fade', xfadeFrames: 30 } : undefined
			}))
		};
		expect(programmeRuntimeSeconds(plan)).toBe(100);
		expect(programmeMediaSegments(plan).map((s) => s.startFrame))
			.toEqual(Array.from({ length: 11 }, (_, i) => i * 270));
		expect(plan.segments.at(-1)?.startFrame).toBe(3000);
		const ruler = programmeRuler(plan.segments, programmeMediaSegments(plan), 30, 100);
		expect(ruler.map((r) => r.span)).toEqual([...Array(10).fill(9), 10]);
		expect(programmeSeek(ruler, 90)).toEqual({ index: 10, offset: 0 });
		expect(programmeSeek(ruler, 95)).toEqual({ index: 10, offset: 5 });
	});

	it('bounds seeks inside a pause and discards a stale chapter mapping', () => {
		const items = [{ id: 'A', durationSeconds: 10 }, { id: 'B', durationSeconds: 10 }];
		const segments = items.map(({ id }, i) => ({ kind: 'clip', id, startFrame: i * 330, frameCount: 300 }));
		const ruler = programmeRuler(items, segments, 30, 21);
		expect(programmeSeek(ruler, 10.5)).toEqual({ index: 0, offset: 10 });
		expect(programmeSeek(ruler, 11)).toEqual({ index: 1, offset: 0 });
		const raw = programmeRuler([...items].reverse(), segments, 30, 21);
		expect(programmeSeek(raw, 10.5)).toEqual({ index: 1, offset: 0.5 });
	});

	it('keeps the operator view available when the requested slot differs from the draft', () => {
		const draft: CompilationPlan = {
			title: 'Draft', fps: 30, totalFrames: 600, targetFrames: 108000, digest: 'draft',
			segments: [
				{ kind: 'clip', id: 'A', startFrame: 0, frameCount: 300 },
				{ kind: 'clip', id: 'B', startFrame: 300, frameCount: 300 }
			]
		};
		expect(programmeMediaSegments(draft).map((s) => s.startFrame)).toEqual([0, 300]);
		expect(programmeRuntimeSeconds(draft)).toBe(20);
		expect(() => compositeClock(draft)).toThrow('invalid_programme_length');
		// A stale reported duration must not stretch the preview beyond the edit.
		draft.totalFrames = 185 * 30;
		expect(programmeRuntimeSeconds(draft)).toBe(20);
		expect(() => compositeClock(draft)).toThrow('invalid_programme_length');
		draft.segments[0].transitionOut = { visualEffect: 'fade', xfadeFrames: 30 };
		expect(programmeMediaSegments(draft).map((s) => s.startFrame)).toEqual([0, 270]);
		expect(programmeRuntimeSeconds(draft)).toBe(19);
		draft.segments[1].startFrame = -1;
		expect(programmeMediaSegments(draft)).toEqual([]);
		expect(programmeRuntimeSeconds(draft)).toBeNull();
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

describe('Master and Deliver publishing', () => {
	const channel = { id: 'alpha', name: 'Test channel', broadcasterDID: 'test', status: 'active' };
	it('opts out of automatic branded sync for a local copy', async () => {
		const post = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true }));
		vi.stubGlobal('fetch', post);
		try {
			const request = { compId: 'comp-01', revision: 4, expectedDigest: 'a'.repeat(64) };
			await stageLocalDelivery(request);
			expect(post).toHaveBeenCalledOnce();
			const [url, options] = post.mock.calls[0];
			expect(url).toMatch(/\/delivery-package$/u);
			expect(JSON.parse(String(options?.body))).toEqual({ ...request, syncBrandedLibrary: false });
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it('never selects a missing or stale destination on behalf of the operator', () => {
		expect(deliveryChannelStatus(null, [], 'alpha').channel).toBeNull();
		expect(deliveryChannelStatus(null, [channel], '').channel).toBeNull();
		expect(deliveryChannelStatus(null, [channel], 'beta').channel).toBeNull();
		expect(deliveryChannelStatus(null, [channel], 'alpha').channel).toBe(channel);
	});

	it.each(['failed', 'none'] as const)('keeps a ready wheel with %s attachment out of live status', (status) => {
		const pending = { phase: 'ready_for_broadcast', channelAttachStatus: status, channelId: null } as const;
		expect(deliveryChannelStatus(pending, [channel], 'alpha')).toMatchObject({
			isLive: false,
			needsAttachment: true
		});
	});

	it('requires confirmation for a published receipt', () => {
		const rec = { phase: 'published_to_broadcaster', channelAttachStatus: 'published', channelId: 'alpha' } as const;
		expect(deliveryChannelStatus(rec, [], '').isLive).toBe(true);
		expect(deliveryChannelStatus({ ...rec, channelAttachStatus: 'failed' }, [], '').isLive).toBe(false);
		expect(deliveryChannelStatus({ ...rec, channelId: null }, [], '').isLive).toBe(false);
	});
});
