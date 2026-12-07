// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	BROADCAST_TV_PROFILE,
	WEB_RELEASE_PROFILE,
	buildTwoPassLoudnormArgs,
	evaluateLoudnessCompliance
} from '@nexartis/media-engine';
import {
	CLIP_MODELS,
	ROUTING,
	SpendError,
	chooseModel,
	comfySubmit,
	createCastStore,
	createIdempotencyStore,
	createPairStore,
	createSpendLedger,
	falInputFor,
	getClipModel,
	listLiveClipModels,
	planRender,
	pollGeneric,
	routeJob,
	seedanceSubmit,
	submitWithSpendGuard
} from '@nexartis/media-generation';
import {
	TimelineRevisionError,
	assertRevisionMatch,
	beatPositionToSeconds,
	computeSequentialCueTimeline,
	resolveActiveLayerPlacements,
	secondsToBeatPosition,
	snapTimeToBeatGrid
} from '@nexartis/media-timeline';
import {
	SplitSheetError,
	TOTAL_BASIS_POINTS,
	allocateHamiltonBasisPoints
} from '@nexartis/platform-ports';
import {
	MediaRootError,
	assertPathWithinMediaRoots,
	mcpOk,
	mcpRefusal,
	resolveMediaRoots
} from '@nexartis/desktop-shell';
import {
	createClipGenerationStores,
	getClipGenerationCatalogSummary,
	planClipGenerationBatch
} from '../../src/lib/server/clip-generation.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
});

describe('@nexartis/media-engine', () => {
	it('evaluates broadcast (-23 LUFS) and web (-14 LUFS) loudness compliance', () => {
		const passTv = evaluateLoudnessCompliance(
			{ integratedLufs: -23.2, truePeakDbtp: -2.4, lraLu: 6.2 },
			BROADCAST_TV_PROFILE
		);
		expect(passTv.pass).toBe(true);
		expect(passTv.reasons).toHaveLength(0);

		const failTv = evaluateLoudnessCompliance(
			{ integratedLufs: -14.0, truePeakDbtp: -0.5, lraLu: 8.0 },
			BROADCAST_TV_PROFILE
		);
		expect(failTv.pass).toBe(false);
		expect(failTv.reasons.length).toBe(2);

		const passWeb = evaluateLoudnessCompliance(
			{ integratedLufs: -14.1, truePeakDbtp: -1.2, lraLu: 9.0 },
			WEB_RELEASE_PROFILE
		);
		expect(passWeb.pass).toBe(true);
	});

	it('builds pass-1 and pass-2 loudnorm filter args', () => {
		const pass1 = buildTwoPassLoudnormArgs(BROADCAST_TV_PROFILE);
		expect(pass1).toBe('loudnorm=I=-23:TP=-2:LRA=7:print_format=json');

		const pass2 = buildTwoPassLoudnormArgs(BROADCAST_TV_PROFILE, {
			integratedLufs: -21.5,
			truePeakDbtp: -1.3,
			lraLu: 6.5,
			thresholdLufs: -32.1,
			targetOffset: -0.4
		});
		expect(pass2).toContain('measured_I=-21.50');
		expect(pass2).toContain('measured_TP=-1.30');
		expect(pass2).toContain('linear=true');
	});
});

describe('@nexartis/media-generation (absorbed ClipSmith layer)', () => {
	it('exposes 14 models (4 live, 10 planned) and per-model fal end-frame key mapping', () => {
		expect(CLIP_MODELS).toHaveLength(14);
		expect(listLiveClipModels()).toHaveLength(4);
		expect(getClipModel('wan-3')?.status).toBe('live');
		expect(getClipModel('seedance-2-5')?.status).toBe('planned');

		const kling = falInputFor('kling-3-pro', {
			prompt: 'neon city',
			startImage: 'start.png',
			endImage: 'end.png',
			duration: 5
		});
		expect(kling.tail_image_url).toBe('end.png');
		expect(kling.end_image_url).toBeUndefined();

		const veo = falInputFor('veo-3-1-fast', {
			prompt: 'neon city',
			endImage: 'end.png'
		});
		expect(veo.last_frame_url).toBe('end.png');

		const wan = falInputFor('wan-3', {
			prompt: 'neon city',
			endImage: 'end.png',
			resolution: '1080p'
		});
		expect(wan.end_image_url).toBe('end.png');
		expect(wan.resolution).toBe('1080p');
	});

	it('routes intents with onlyLive fallback and validates batch render plans', () => {
		expect(ROUTING.long).toBe('seedance-2-5');
		expect(chooseModel('long', { onlyLive: false })).toBe('seedance-2-5');
		expect(chooseModel('long', { onlyLive: true })).toBe('wan-3');

		const routed = routeJob({ intent: 'long', durationSec: 10, onlyLive: true });
		expect(routed.modelId).toBe('wan-3');
		expect(routed.estimate.usd).toBe(1);

		expect(planRender([])).toMatchObject({ ok: false, class: 'no_shots' });
		expect(planRender([{ prompt: '   ' }])).toMatchObject({
			ok: false,
			class: 'shot_prompt_required'
		});
		const valid = planRender([{ prompt: 'opening ident' }]);
		expect(valid.ok).toBe(true);
		if (valid.ok) {
			expect(valid.shots[0].modelId).toBe('ltx-2-3-pro');
		}
	});

	it('persists Cast locks, First/Last-Frame pairs, spend ceiling, and idempotency atomically', () => {
		const dir = makeTempDir('nexartis-media-gen-');
		const cast = createCastStore(dir);
		const member = cast.save({ name: 'DJ Squircle', refs: ['ref-1.png'], notes: 'Hero look' });
		expect(cast.list()).toHaveLength(1);
		expect(cast.get(member.id)?.name).toBe('DJ Squircle');
		expect(cast.delete(member.id)).toBe(true);
		expect(cast.list()).toHaveLength(0);

		const pairs = createPairStore(dir);
		const pair = pairs.save({ shot: 'bridge-01', startRef: 'a.png', endRef: 'b.png' });
		expect(pairs.list()).toHaveLength(1);
		expect(pairs.get(pair.id)?.shot).toBe('bridge-01');
		expect(pairs.delete(pair.id)).toBe(true);

		const ledger = createSpendLedger(dir, { ceilingUsd: 5 });
		ledger.recordSpend({ modelId: 'wan-3', usd: 4.5 });
		expect(ledger.spentToday()).toBe(4.5);
		expect(() => ledger.assertUnderCeiling(1.0)).toThrow(SpendError);

		const idem = createIdempotencyStore(dir);
		expect(idem.begin('req-1')).toEqual({ hit: false });
		idem.complete('req-1', { jobId: 'job-123' });
		expect(idem.begin('req-1')).toEqual({ hit: true, result: { jobId: 'job-123' } });
		idem.clear('req-1');
		expect(idem.peek('req-1')).toBeUndefined();
	});

	it('supports injectable Comfy X-API-Key, Seedance, pollGeneric, and spend-guarded submit', async () => {
		const dir = makeTempDir('nexartis-adapters-');
		let comfyHeader = '';
		const comfyRes = await comfySubmit(
			{ workflow: 'test' },
			{
				url: 'https://comfy.example',
				apiKey: 'comfy-secret',
				fetchImpl: async (_url, init) => {
					comfyHeader = (init?.headers as Record<string, string>)['X-API-Key'];
					return new Response(JSON.stringify({ prompt_id: 'prompt-99' }), { status: 200 });
				}
			}
		);
		expect(comfyHeader).toBe('comfy-secret');
		expect(comfyRes.providerJobId).toBe('prompt-99');

		const seedanceRes = await seedanceSubmit(
			{ prompt: 'skyline' },
			{
				baseUrl: 'https://seedance.example',
				apiKey: 'sd-key',
				modelId: 'seedance-2-5',
				fetchImpl: async () => new Response(JSON.stringify({ task_id: 'sd-42' }), { status: 200 })
			}
		);
		expect(seedanceRes.providerJobId).toBe('sd-42');

		const polled = await pollGeneric(
			'https://queue.example/status',
			'https://queue.example/result',
			'tok',
			async (url) => {
				if (url.endsWith('/status')) {
					return new Response(JSON.stringify({ status: 'COMPLETED' }), { status: 200 });
				}
				return new Response(JSON.stringify({ video: { url: 'https://cdn.example/out.mp4' } }), {
					status: 200
				});
			}
		);
		expect(polled).toEqual({ status: 'succeeded', outputUrl: 'https://cdn.example/out.mp4' });

		const ledger = createSpendLedger(dir, { ceilingUsd: 2 });
		const guarded = await submitWithSpendGuard({
			modelId: 'wan-3',
			job: { prompt: 'crowd shot', duration: 10 },
			spendLedger: ledger,
			submitter: async () => ({ providerJobId: 'fal-1' })
		});
		expect(guarded.estimatedUsd).toBe(1);
		expect(ledger.spentToday()).toBe(1);
		await expect(
			submitWithSpendGuard({
				modelId: 'veo-3-1-fast',
				job: { prompt: 'too expensive', duration: 5 },
				spendLedger: ledger,
				submitter: async () => ({ providerJobId: 'fal-2' })
			})
		).rejects.toThrow(SpendError);
	});
});

describe('@nexartis/media-timeline', () => {
	it('computes Mode A sequential cue-clock timelines without trimming source cues', () => {
		const tl = computeSequentialCueTimeline([
			{ id: 'c1', kind: 'opening', title: 'Open', durationSeconds: 10 },
			{ id: 'c2', kind: 'music-video', title: 'Track 1', durationSeconds: 180 },
			{ id: 'c3', kind: 'show-signoff', title: 'Out', durationSeconds: 10 }
		]);
		expect(tl.mode).toBe('sequential-cue');
		expect(tl.cues[0].startSeconds).toBe(0);
		expect(tl.cues[0].endSeconds).toBe(10);
		expect(tl.cues[1].startSeconds).toBe(10.1);
		expect(tl.totalDurationSeconds).toBe(200.2);
	});

	it('computes Mode B master-audio beat-grid conversions, snapping, active layers, and revision fencing', () => {
		const clock = { bpm: 120, beatsPerBar: 4, offsetSeconds: 0.5, durationSeconds: 60 };
		const pos = secondsToBeatPosition(2.5, clock); // 2.0s elapsed at 120bpm = 4 beats -> Bar 2 Beat 1
		expect(pos).toMatchObject({ bar: 2, beat: 1, fraction: 0 });
		expect(beatPositionToSeconds({ bar: 2, beat: 1 }, clock)).toBe(2.5);
		expect(snapTimeToBeatGrid(2.62, clock, 1)).toBe(2.5);

		const active = resolveActiveLayerPlacements(5.0, [
			{ id: 'l1', layer: 'video', startSeconds: 0, endSeconds: 10 },
			{ id: 'l2', layer: 'overlay', startSeconds: 4, endSeconds: 6, enabled: false },
			{ id: 'l3', layer: 'text', startSeconds: 4, endSeconds: 6 }
		]);
		expect(active.map((a) => a.id)).toEqual(['l1', 'l3']);

		expect(() => assertRevisionMatch(2, 3, 'comp-01')).toThrow(TimelineRevisionError);
	});
});

describe('@nexartis/platform-ports', () => {
	it('allocates exact Hamilton integer basis points summing to 10,000', () => {
		const rows = allocateHamiltonBasisPoints([
			{ id: 'artist-a', weight: 1 },
			{ id: 'artist-b', weight: 1 },
			{ id: 'artist-c', weight: 1 }
		]);
		expect(rows.map((r) => r.basisPoints)).toEqual([3334, 3333, 3333]);
		expect(rows.reduce((sum, r) => sum + r.basisPoints, 0)).toBe(TOTAL_BASIS_POINTS);

		expect(() => allocateHamiltonBasisPoints([])).toThrow(SplitSheetError);
	});
});

describe('@nexartis/desktop-shell', () => {
	it('confines paths to configured Media Roots and blocks symlink escapes', () => {
		const rootDir = makeTempDir('nexartis-root-');
		const outsideDir = makeTempDir('nexartis-outside-');
		const insideFile = join(rootDir, 'clip.mp4');
		const outsideFile = join(outsideDir, 'secret.mp4');
		const escapeLink = join(rootDir, 'escape.mp4');
		writeFileSync(insideFile, 'ok');
		writeFileSync(outsideFile, 'nope');
		symlinkSync(outsideFile, escapeLink);

		const roots = resolveMediaRoots({ NEXARTIS_MEDIA_ROOTS: rootDir }, rootDir);
		expect(assertPathWithinMediaRoots(insideFile, roots).rootId).toBe('primary');

		expect(() => assertPathWithinMediaRoots(escapeLink, roots)).toThrow(MediaRootError);
		try {
			assertPathWithinMediaRoots(escapeLink, roots);
		} catch (err) {
			expect((err as MediaRootError).code).toBe('media_root_escape_refused');
			expect((err as MediaRootError).httpStatus).toBe(403);
		}

		try {
			assertPathWithinMediaRoots(join(rootDir, 'missing.mp4'), roots);
		} catch (err) {
			expect((err as MediaRootError).code).toBe('media_root_offline');
			expect((err as MediaRootError).httpStatus).toBe(404);
		}

		expect(mcpOk({ count: 3 })).toEqual({ ok: true, data: { count: 3 } });
		expect(mcpRefusal('bad_input', 'Nope')).toEqual({
			ok: false,
			code: 'bad_input',
			message: 'Nope'
		});
	});
});

describe('App 1 clip-generation server wiring', () => {
	it('summarizes catalog, plans shots against spend ceiling, and stores continuity assets', () => {
		const dir = makeTempDir('nexartis-app1-clipgen-');
		mkdirSync(dir, { recursive: true });
		const summary = getClipGenerationCatalogSummary();
		expect(summary.liveCount).toBe(4);
		expect(summary.plannedCount).toBe(10);

		const plan = planClipGenerationBatch(
			{ shots: [{ prompt: 'bumper intro', intent: 'identity', duration: 6 }], onlyLive: true },
			{ dataDir: dir, ceilingUsd: 10 }
		);
		expect(plan.ok).toBe(true);
		if (plan.ok) {
			expect(plan.withinCeiling).toBe(true);
			expect(plan.estimatedUsd).toBeGreaterThan(0);
		}

		const stores = createClipGenerationStores(dir);
		const saved = stores.cast.save({ name: 'Host', refs: ['host.png'] });
		expect(stores.cast.list().map((m) => m.id)).toContain(saved.id);
	});
});
