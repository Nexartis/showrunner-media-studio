// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { createHash } from 'node:crypto';
import { statSync, existsSync, linkSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	brandedFileIdentity,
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

	function publishedFixture() {
		const compId = 'comp-01';
		const compDir = join(outDir, compId);
		mkdirSync(compDir, { recursive: true });
		const masterPath = join(compDir, 'dj-sets-comp-01-mastered-broadcast.mp4');
		const bytes = Buffer.alloc(4096, 1);
		writeFileSync(masterPath, bytes);
		const sha256 = createHash('sha256').update(bytes).digest('hex');
		const planDigest = 'a'.repeat(64);
		const proof = {
			schema: 'aimvs-dj-sets-delivery/v1', compId, planDigest, master: { sha256, bytes: bytes.length }
		};
		const version = createHash('sha256').update(JSON.stringify(proof)).digest('hex');
		const deliveryDir = join(outDir, 'delivery-versions', compId, version);
		mkdirSync(deliveryDir, { recursive: true });
		const filename = `dj-sets-${compId}-${version.slice(0, 12)}-broadcast.mp4`;
		const hardlinkPath = join(deliveryDir, filename);
		linkSync(masterPath, hardlinkPath);
		const cues = join(deliveryDir, 'cues.json');
		const plan = join(compDir, 'render-plan.json');
		const report = {
			comp: compId, output: masterPath, planDigest, sha256,
			bytes: bytes.length, mtimeMs: statSync(masterPath).mtimeMs
		};
		writeFileSync(cues, JSON.stringify({ ...proof, version, master: { ...proof.master, filename } }));
		writeFileSync(plan, JSON.stringify({ digest: planDigest }));
		writeFileSync(join(compDir, 'compilation.json'), JSON.stringify({ compId, planDigest }));
		writeFileSync(join(outDir, 'mastering-report-broadcast-comp-01.json'), JSON.stringify({ comps: [report] }));
		writeFileSync(join(outDir, 'catalog-v2.json'), JSON.stringify({ items: [] }));
		writeFileSync(join(outDir, 'state-v2.json'), JSON.stringify({ comps: [] }));
		const state = {
			compId, planDigest, masterSha256: sha256, masterPath: hardlinkPath,
			channelAttachStatus: 'published', phase: 'published_to_broadcaster', hlsStatus: 'ready',
			playlistId: 'playlist', playlistDid: 'did:webvh:test:playlist:fixture',
			broadcastDid: 'did:webvh:test:broadcast:fixture'
		};
		const publish = (patch: Partial<typeof state> = {}) => {
			writeFileSync(join(outDir, 'broadcast-publish-state.json'), JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1', records: { [compId]: { ...state, ...patch } }
			}));
		};
		publish();
		return { publish, masterPath, hardlinkPath, cues, plan, compDir };
	}

	it('deletes only the published hardlinks and preserves other masters, manifests and CSV', () => {
		const { masterPath, hardlinkPath, compDir, cues, plan } = publishedFixture();
		const alternate = join(compDir, 'dj-sets-comp-01-v2.mp4');
		const csvPath = join(compDir, 'showrunner-import.csv');
		writeFileSync(alternate, Buffer.alloc(8192, 2));
		writeFileSync(csvPath, 'Order,Title\n1,Track\n');
		const res = prunePublishedWheelArtifacts(outDir, 'comp-01');
		expect(res.freedBytes).toBe(4096);
		expect(existsSync(masterPath)).toBe(false);
		expect(existsSync(hardlinkPath)).toBe(false);
		for (const file of [alternate, csvPath, plan, cues]) expect(existsSync(file)).toBe(true);
	});

	it('requires publication, HLS, Broadcast DID, custody and complete compilation state', () => {
		const { publish, masterPath, compDir } = publishedFixture();
		const opts = { intakeRoot, outDir, autoDeletePublishedWheels: true, localBrandedCacheLimitGb: 0 };
		const preview = () => runDiskHygieneSweep({ ...opts, dryRun: true }).publishedWheelsPruned;
		publish({ broadcastDid: '' });
		expect(preview()).toEqual([]);
		publish({ hlsStatus: 'pending' });
		expect(preview()).toEqual([]);
		publish({ masterSha256: 'b'.repeat(64) });
		expect(preview()).toEqual([]);
		publish();
		expect(preview()).toEqual(['comp-01']);
		expect(runDiskHygieneSweep({ ...opts, protectedPaths: [compDir] }).publishedWheelsPruned).toEqual([]);
		writeFileSync(join(outDir, 'state-v2.json'), '{}');
		expect(runDiskHygieneSweep(opts).publishedWheelsPruned).toEqual([]);
		rmSync(join(outDir, 'state-v2.json'));
		expect(runDiskHygieneSweep(opts).publishedWheelsPruned).toEqual([]);
		expect(existsSync(masterPath)).toBe(true);
	});

	it('evicts only unchanged verified branded copies and preserves originals and active wheels', () => {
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
			brandedIdentity: brandedFileIdentity(statSync(brandedOld)),
			brandedSha256: createHash('sha256').update(Buffer.alloc(2048, 4)).digest('hex'),
			contentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-QmOLD111',
			title: 'Old Track',
			creatorName: 'Artist One',
			verifiedAt: new Date().toISOString()
		});
		recordCloudVerifiedBranded(intakeRoot, {
			sourcePath: brandedProtected,
			brandedPath: brandedProtected,
			brandedIdentity: brandedFileIdentity(statSync(brandedProtected)),
			brandedSha256: createHash('sha256').update(Buffer.alloc(2048, 5)).digest('hex'),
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

		expect(res.rawIntakeRemoved).toBe(0);
		expect(res.brandedCacheEvicted).toBe(1);
		expect(existsSync(rawOld)).toBe(true);
		expect(existsSync(brandedOld)).toBe(false);
		// Protected active wheel clip & unuploaded pending review item are NEVER deleted
		expect(existsSync(brandedProtected)).toBe(true);
		expect(existsSync(unuploadedPending)).toBe(true);

		// Evicted ledger remembers the DID so Auto-Pilot never re-downloads it
		const ledger = readEvictedIntakeLedger(intakeRoot);
		expect(ledger.contentDids.has('did:webvh:prod.ocmeregistry.com:content:upload-QmOLD111')).toBe(true);
	});

	it('keeps unverified same-DID versions and a replacement at a previously uploaded path', () => {
		const original = join(intakeRoot, '_branded_curated_batch1', 'upload-QmOLD111__branded.mp4');
		const copy = join(intakeRoot, '_branded_curated_batch1', 'upload-QmOLD111__second.mp4');
		writeFileSync(original, Buffer.alloc(4096, 2));
		recordCloudVerifiedBranded(intakeRoot, {
			sourcePath: original, brandedPath: original,
			brandedIdentity: brandedFileIdentity(statSync(original)),
			brandedSha256: createHash('sha256').update(Buffer.alloc(4096, 2)).digest('hex'),
			contentDid: 'did:webvh:test:content:upload-QmOLD111', verifiedAt: new Date().toISOString()
		});
		writeFileSync(copy, Buffer.alloc(4096, 1));
		writeFileSync(original, Buffer.alloc(8192, 3));
		writeFileSync(join(outDir, 'catalog-v2.json'), JSON.stringify({ items: [] }));
		writeFileSync(join(outDir, 'state-v2.json'), JSON.stringify({ comps: [] }));
		const result = runDiskHygieneSweep({
			intakeRoot, outDir, autoDeletePublishedWheels: false, localBrandedCacheLimitGb: 0.000001
		});
		expect(result.freedBytes).toBe(0);
		expect(existsSync(original)).toBe(true);
		expect(existsSync(copy)).toBe(true);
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

	it('protects compilation clips referenced via symlink alias and NFD/NFC path variants', () => {
		const cacheDir = join(outDir, 'showrunner-cache');
		mkdirSync(cacheDir, { recursive: true });
		const aliasCache = join(root, 'cache-alias');
		symlinkSync(cacheDir, aliasCache, 'dir');

		const nameNfc = 'Café-clip.mp4'.normalize('NFC');
		const realFile = join(cacheDir, nameNfc);
		writeFileSync(realFile, Buffer.alloc(16_384, 7));
		const oldTime = new Date(Date.now() - 2 * 60 * 60_000);
		utimesSync(realFile, oldTime, oldTime);

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({ items: [{ id: 'clip-1', path: join(aliasCache, nameNfc.normalize('NFD')) }] })
		);
		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify({ comps: [{ id: 'comp-01', items: [{ id: 'clip-1', kind: 'clip' }] }] })
		);

		const res = runDiskHygieneSweep({
			intakeRoot,
			outDir,
			autoDeletePublishedWheels: false,
			localBrandedCacheLimitGb: 0.000001,
			minShowrunnerCacheAgeMs: 0
		});
		expect(res.showrunnerCacheEvicted).toBe(0);
		expect(existsSync(realFile)).toBe(true);
	});
});
