// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	prunePublishedWheelArtifacts,
	readEvictedIntakeLedger,
	recordCloudVerifiedBranded,
	runDiskHygieneSweep
} from '../../src/lib/server/disk-hygiene';

describe('disk-hygiene automated post-publish and cache-cap management', () => {
	let root = '';
	let intakeRoot = '';
	let outDir = '';

	beforeEach(() => {
		root = mkdtempSync(join(tmpdir(), 'disk-hygiene-test-'));
		intakeRoot = join(root, 'intake');
		outDir = join(root, 'artifacts', 'dj-sets-drafts-v2');
		mkdirSync(join(intakeRoot, 'musicvideoshow.ai'), { recursive: true });
		mkdirSync(join(intakeRoot, '_branded_curated_batch1'), { recursive: true });
		mkdirSync(outDir, { recursive: true });
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		rmSync(root, { recursive: true, force: true });
	});

	it('deletes both hardlinks of a published wheel MP4 while keeping JSON/CSV manifests', () => {
		const compDir = join(outDir, 'comp-01');
		const deliveryDir = join(outDir, 'delivery-versions', 'comp-01', 'rev1');
		mkdirSync(compDir, { recursive: true });
		mkdirSync(deliveryDir, { recursive: true });

		const masterPath = join(compDir, 'dj-sets-comp-01-mastered-broadcast.mp4');
		const hardlinkPath = join(deliveryDir, 'dj-sets-comp-01-rev1-broadcast.mp4');
		const preMasterPath = join(compDir, 'dj-sets-comp-01-v2.mp4');
		const csvPath = join(deliveryDir, 'showrunner-import.csv');
		const planPath = join(compDir, 'render-plan.json');

		writeFileSync(masterPath, Buffer.alloc(4096, 1));
		linkSync(masterPath, hardlinkPath);
		writeFileSync(preMasterPath, Buffer.alloc(8192, 2));
		writeFileSync(csvPath, 'Order,Title\n1,Track\n');
		writeFileSync(planPath, '{"ok":true}\n');

		const res = prunePublishedWheelArtifacts(outDir, 'comp-01');
		expect(res.freedBytes).toBe(4096 + 8192);
		expect(existsSync(masterPath)).toBe(false);
		expect(existsSync(hardlinkPath)).toBe(false);
		expect(existsSync(preMasterPath)).toBe(false);
		// Manifests & CSVs stay intact
		expect(existsSync(csvPath)).toBe(true);
		expect(existsSync(planPath)).toBe(true);
	});

	it('sweep only considers a published HLS-ready wheel with a Broadcast DID', () => {
		const compDir = join(outDir, 'comp-01');
		mkdirSync(compDir, { recursive: true });
		const masterPath = join(compDir, 'dj-sets-comp-01-mastered-broadcast.mp4');
		writeFileSync(masterPath, Buffer.alloc(8, 1));
		writeFileSync(join(outDir, 'catalog-v2.json'), JSON.stringify({ items: [] }));
		writeFileSync(join(outDir, 'state-v2.json'), JSON.stringify({ comps: [] }));
		const statePath = join(outDir, 'broadcast-publish-state.json');
		const state = {
			phase: 'published_to_broadcaster',
			channelAttachStatus: 'published',
			hlsStatus: 'ready'
		};
		const sweep = (record: typeof state & { broadcastDid?: string }) => {
			writeFileSync(statePath, JSON.stringify({ records: { 'comp-01': record } }));
			return runDiskHygieneSweep({
				intakeRoot, outDir, autoDeletePublishedWheels: true, localBrandedCacheLimitGb: 0, dryRun: true
			}).publishedWheelsPruned;
		};
		const broadcastDid = 'did:webvh:prod.ocmeregistry.com:broadcast:fixture';
		expect(sweep(state)).toEqual([]);
		expect(sweep({ ...state, broadcastDid, hlsStatus: 'pending' })).toEqual([]);
		expect(sweep({ ...state, broadcastDid })).toEqual(['comp-01']);
		const opts = { intakeRoot, outDir, autoDeletePublishedWheels: true, localBrandedCacheLimitGb: 0 };
		expect(runDiskHygieneSweep({ ...opts, protectedPaths: [compDir] }).publishedWheelsPruned).toEqual([]);
		writeFileSync(join(outDir, 'state-v2.json'), '{}');
		expect(runDiskHygieneSweep(opts).publishedWheelsPruned).toEqual([]);
		rmSync(join(outDir, 'state-v2.json'));
		expect(runDiskHygieneSweep(opts).publishedWheelsPruned).toEqual([]);
		expect(existsSync(masterPath)).toBe(true);
		expect(existsSync(masterPath)).toBe(true);
	});

	it('evicts cloud-verified branded & raw intake oldest-first while protecting active unpublished wheels', () => {
		const rawOld = join(intakeRoot, 'musicvideoshow.ai', 'upload-QmOLD111.mp4');
		const brandedOld = join(intakeRoot, '_branded_curated_batch1', 'upload-QmOLD111__branded.mp4');
		const brandedProtected = join(intakeRoot, '_branded_curated_batch1', 'upload-QmACTIVE222__branded.mp4');
		const unuploadedPending = join(intakeRoot, 'musicvideoshow.ai', 'upload-QmPENDING333.mp4');

		writeFileSync(rawOld, Buffer.alloc(2048, 3));
		writeFileSync(brandedOld, Buffer.alloc(2048, 4));
		writeFileSync(brandedProtected, Buffer.alloc(2048, 5));
		writeFileSync(unuploadedPending, Buffer.alloc(2048, 6));
		const oldTime = new Date(Date.now() - 86_400_000 * 5);
		utimesSync(rawOld, oldTime, oldTime);
		utimesSync(brandedOld, oldTime, oldTime);

		recordCloudVerifiedBranded(intakeRoot, {
			sourcePath: rawOld,
			brandedPath: brandedOld,
			contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-QmOLD111',
			title: 'Old Track',
			creatorName: 'Artist One',
			verifiedAt: new Date().toISOString()
		});
		recordCloudVerifiedBranded(intakeRoot, {
			sourcePath: brandedProtected,
			brandedPath: brandedProtected,
			contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-QmACTIVE222',
			title: 'Active Track',
			creatorName: 'Artist Two',
			verifiedAt: new Date().toISOString()
		});

		// Protect brandedProtected inside unpublished comp-05
		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({ items: [{ id: 'clip-active', path: brandedProtected }] })
		);
		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify({ comps: [{ id: 'comp-05', items: [{ id: 'clip-active' }] }] })
		);

		// Tiny cap (0.000001 GB ~= 1 KB) forces eviction of everything eligible
		const res = runDiskHygieneSweep({
			intakeRoot,
			outDir,
			autoDeletePublishedWheels: true,
			localBrandedCacheLimitGb: 0.000001
		});

		expect(res.rawIntakeRemoved).toBe(1);
		expect(res.brandedCacheEvicted).toBe(1);
		expect(existsSync(rawOld)).toBe(false);
		expect(existsSync(brandedOld)).toBe(false);
		// Protected active wheel clip & unuploaded pending review item are NEVER deleted
		expect(existsSync(brandedProtected)).toBe(true);
		expect(existsSync(unuploadedPending)).toBe(true);

		// Evicted ledger remembers the DID so Auto-Pilot never re-downloads it
		const ledger = readEvictedIntakeLedger(intakeRoot);
		expect(ledger.contentDids.has('did:webvh:prod.ocmeregistry.com:content:upload-QmOLD111')).toBe(true);
	});

	it('protects descendants without capturing a similarly named sibling and honors disabled mode', () => {
		const cache = join(outDir, 'showrunner-cache');
		const active = join(cache, 'batch-1');
		const sibling = join(cache, 'batch-10');
		mkdirSync(join(active, 'partial'), { recursive: true });
		mkdirSync(sibling, { recursive: true });
		const writing = join(active, 'partial', 'render.mp4');
		const stale = join(sibling, 'clip.mp4');
		for (const file of [writing, stale]) writeFileSync(file, Buffer.alloc(16_384));
		writeFileSync(join(outDir, 'catalog-v2.json'), JSON.stringify({ items: [] }));
		writeFileSync(join(outDir, 'state-v2.json'), JSON.stringify({ comps: [] }));
		const opts = {
			intakeRoot,
			outDir,
			autoDeletePublishedWheels: false,
			localBrandedCacheLimitGb: 0.000001,
			minShowrunnerCacheAgeMs: 0,
			protectedPaths: [active]
		};
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '1');
		expect(runDiskHygieneSweep(opts)).toMatchObject({ dryRun: true, showrunnerCacheEvicted: 1 });
		expect(existsSync(stale)).toBe(true);
		expect(existsSync(writing)).toBe(true);
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');
		expect(runDiskHygieneSweep(opts)).toMatchObject({ dryRun: false, showrunnerCacheEvicted: 1 });
		expect(existsSync(stale)).toBe(false);
		expect(existsSync(writing)).toBe(true);
	});

	it('protects freshly hydrated showrunner-cache clips from mid-hydration LRU eviction while evicting stale unreferenced ones', () => {
		const cacheDir = join(outDir, 'showrunner-cache');
		mkdirSync(cacheDir, { recursive: true });
		writeFileSync(join(outDir, 'catalog-v2.json'), JSON.stringify({ items: [] }));
		writeFileSync(join(outDir, 'state-v2.json'), JSON.stringify({ comps: [] }));

		const freshHydrated = join(cacheDir, 'abc123-hydrated.mp4');
		const staleCached = join(cacheDir, 'old999-cached.mp4');
		writeFileSync(freshHydrated, Buffer.alloc(16_384, 1));
		writeFileSync(staleCached, Buffer.alloc(16_384, 2));
		const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
		utimesSync(staleCached, twoHoursAgo, twoHoursAgo);

		const res = runDiskHygieneSweep({
			intakeRoot,
			outDir,
			autoDeletePublishedWheels: false,
			localBrandedCacheLimitGb: 0.000001
		});
		expect(res.showrunnerCacheEvicted).toBe(1);
		expect(existsSync(staleCached)).toBe(false);
		expect(existsSync(freshHydrated)).toBe(true);
	});
});
