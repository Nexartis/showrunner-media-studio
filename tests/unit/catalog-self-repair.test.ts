// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
	clearCatalogRepairCaches,
	inspectCatalogHealth,
	isCanonicalScidDid,
	isLegacyProdDid,
	preferScidDid,
	repairCanonicalDids
} from '$lib/server/catalog-self-repair';

const BASE58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function makeScid(seed: string): string {
	const digest = createHash('sha256').update(seed).digest();
	const bytes = new Uint8Array(34);
	bytes[0] = 0x12;
	bytes[1] = 0x20;
	bytes.set(digest, 2);
	let value = 0n;
	for (const b of bytes) value = (value << 8n) + BigInt(b);
	let out = '';
	while (value > 0n) {
		out = BASE58[Number(value % 58n)] + out;
		value /= 58n;
	}
	return out;
}

function makeJwt(expOffsetSeconds = 3600): string {
	const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
	const payload = Buffer.from(
		JSON.stringify({ sub: 'operator', exp: Math.floor(Date.now() / 1000) + expOffsetSeconds })
	).toString('base64url');
	return `${header}.${payload}.sig`;
}

const tempDirs: string[] = [];
const prevSessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
const prevBaseUrl = process.env.SHOWRUNNER_BASE_URL;

afterEach(() => {
	clearCatalogRepairCaches();
	while (tempDirs.length) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
	if (prevSessionPath === undefined) delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
	else process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = prevSessionPath;
	if (prevBaseUrl === undefined) delete process.env.SHOWRUNNER_BASE_URL;
	else process.env.SHOWRUNNER_BASE_URL = prevBaseUrl;
});

function writeSession(dir: string, origin = 'https://showrunner.example'): string {
	const path = join(dir, 'showrunner-connection.json');
	writeFileSync(
		path,
		JSON.stringify({
			schemaVersion: 1,
			plane: 'prod',
			email: 'laura@musicvideoshow.ai',
			accessToken: makeJwt(3600),
			refreshToken: 'refresh-tok',
			showrunnerBaseUrl: origin,
			showrunnerName: 'AI Music Video Show',
			showrunnerSlug: 'aimv'
		})
	);
	process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = path;
	return path;
}

describe('catalog-self-repair', () => {
	it('classifies legacy prod vs canonical SCID-first DIDs and prefers equivalent SCID-first DIDs', () => {
		const scid = makeScid('content-1');
		const legacy = 'did:webvh:prod.ocmeregistry.com:content:0000000000000001';
		const canonical = `did:webvh:${scid}:did.ocmeregistry.com:content:0000000000000001`;
		const other = `did:webvh:${makeScid('content-2')}:did.ocmeregistry.com:content:0000000000000002`;

		expect(isLegacyProdDid(legacy)).toBe(true);
		expect(isCanonicalScidDid(legacy)).toBe(false);
		expect(isLegacyProdDid(canonical)).toBe(false);
		expect(isCanonicalScidDid(canonical)).toBe(true);
		expect(preferScidDid(legacy, canonical)).toBe(canonical);
		expect(preferScidDid(canonical, legacy)).toBe(canonical);
		expect(preferScidDid(legacy, other, true)).toBe(legacy);
	});

	it('upgrades legacy DIDs from assignments, content/list, and public gallery, backfills content-bound creators, and deduplicates index', async () => {
		const root = mkdtempSync(join(tmpdir(), 'aimvs-did-repair-'));
		tempDirs.push(root);
		const outDir = join(root, 'out');
		mkdirSync(join(outDir, 'showrunner-cache'), { recursive: true });
		writeSession(root);

		const scidA = makeScid('c-a');
		const scidAMedia = makeScid('m-a');
		const scidAMediaPending = makeScid('m-a-pending');
		const scidACreator = makeScid('cr-a');
		const scidB = makeScid('c-b');
		const scidAlgoCreator = makeScid('cr-algo');

		const legacyA = 'did:webvh:prod.ocmeregistry.com:content:00000000aaa';
		const legacyAMedia = 'did:webvh:prod.ocmeregistry.com:media:old-aaa';
		const legacyACreator = 'did:webvh:prod.ocmeregistry.com:creator:00000000cr1';
		const legacyB = 'did:webvh:prod.ocmeregistry.com:content:00000000bbb';
		const legacyAlgoCreator = 'did:webvh:prod.ocmeregistry.com:creator:000000001460c113';
		const canonA = `did:webvh:${scidA}:did.ocmeregistry.com:content:00000000aaa`;
		const canonAMedia = `did:webvh:${scidAMedia}:did.ocmeregistry.com:media:new-aaa`;
		const canonAMediaPending = `did:webvh:${scidAMediaPending}:did.ocmeregistry.com:media:pending-aaa`;
		const canonACreator = `did:webvh:${scidACreator}:did.ocmeregistry.com:creator:00000000cr1`;
		const canonB = `did:webvh:${scidB}:did.ocmeregistry.com:content:00000000bbb`;
		const canonAlgoCreator = `did:webvh:${scidAlgoCreator}:did.ocmeregistry.com:creator:000000001460c113`;

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'aimvs-dj-sets-catalog/v2',
				items: [
					{
						id: 'clip-a',
						kind: 'clip',
						title: 'Winter Song',
						path: join(outDir, 'missing-a.mp4'),
						contentDid: legacyA,
						mediaDid: legacyAMedia,
						creatorDid: legacyACreator,
						creatorName: 'Cody'
					},
					{
						id: 'clip-b',
						kind: 'clip',
						title: 'Christmas Lights Are Glowing Bright',
						path: join(outDir, 'missing-b.mp4'),
						contentDid: legacyB,
						creatorDid: '',
						creatorName: 'AlgoReels'
					},
					{
						id: 'clip-ambiguous',
						kind: 'clip',
						title: 'Mystery Track',
						path: join(outDir, 'missing-c.mp4'),
						contentDid: `did:webvh:${makeScid('c-c')}:did.ocmeregistry.com:content:00000000ccc`,
						creatorDid: '',
						creatorName: 'Shared Name'
					},
					{
						id: 'clip-bumper',
						kind: 'bumper',
						title: 'Station ID',
						path: join(outDir, 'missing-bump.mp4'),
						contentDid: `did:webvh:${makeScid('c-bump')}:did.ocmeregistry.com:content:00000000bump`,
						creatorDid: ''
					}
				]
			})
		);

		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify({
				schema: 'aimvs-dj-sets-state/v2',
				revision: 1,
				comps: [{ id: 'comp-24', items: [{ id: 'clip-a' }, { id: 'clip-b' }] }]
			})
		);

		writeFileSync(
			join(outDir, 'showrunner-cache', 'library-index.json'),
			JSON.stringify({
				origin: 'https://showrunner.example',
				items: [
					{ key: 'legacy-a', contentDid: legacyA, mediaDid: legacyAMedia, title: 'Winter Song' },
					{
						key: 'canon-a',
						contentDid: canonA,
						mediaDid: canonAMedia,
						title: 'Winter Song',
						expectedSha256: 'a'.repeat(64)
					},
					{
						key: 'algo-ref',
						contentDid: `did:webvh:${makeScid('algo-1')}:did.ocmeregistry.com:content:algo-1`,
						creatorName: 'AlgoReels',
						creatorDid: legacyAlgoCreator
					},
					{
						key: 'ambig-1',
						contentDid: `did:webvh:${makeScid('amb-1')}:did.ocmeregistry.com:content:amb-1`,
						creatorName: 'Shared Name',
						creatorDid: `did:webvh:${makeScid('cr-s1')}:did.ocmeregistry.com:creator:shared-1`
					},
					{
						key: 'ambig-2',
						contentDid: `did:webvh:${makeScid('amb-2')}:did.ocmeregistry.com:content:amb-2`,
						creatorName: 'Shared Name',
						creatorDid: `did:webvh:${makeScid('cr-s2')}:did.ocmeregistry.com:creator:shared-2`
					}
				]
			})
		);

		const beforeHealth = inspectCatalogHealth(outDir);
		expect(beforeHealth.legacyContentDids).toBe(2);
		expect(beforeHealth.legacyMediaDids).toBe(1);
		expect(beforeHealth.activeCompLegacyDids).toBe(2);
		expect(beforeHealth.activeCompCloudBackedMissing).toBe(2);
		expect(beforeHealth.missingCreatorDids).toBe(2); // bumper excluded

		const fakeFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
			if (url.includes('/api/showrunner/assignments')) {
				return Response.json({
					data: [
						{ contentDid: canonA, brandedMediaDid: canonAMediaPending, status: 'pending' },
						{ contentDid: canonA, brandedMediaDid: canonAMedia, status: 'branded_approved' }
					]
				});
			}
			if (url.includes('/api/showrunner/content/list')) {
				return Response.json({
					data: [
						{ did: canonA, creatorDid: canonACreator, creatorName: 'Cody' },
						{ did: canonB, creatorDid: canonAlgoCreator, creatorName: 'AlgoReels' },
						{
							did: `did:webvh:${makeScid('algo-1')}:did.ocmeregistry.com:content:algo-1`,
							creatorDid: canonAlgoCreator,
							creatorName: 'AlgoReels'
						}
					]
				});
			}
			if (url.includes('/api/public/branded?q=Christmas')) {
				return Response.json({
					success: true,
					items: [{ contentDid: canonB, title: 'Christmas Lights Are Glowing Bright' }]
				});
			}
			return new Response('not found', { status: 404 });
		};

		const result = await repairCanonicalDids({ outDir, fetchFn: fakeFetch, force: true });
		expect(result.ok).toBe(true);
		expect(result.remoteChecked).toBe(true);
		expect(result.contentDidsUpgraded).toBe(2);
		expect(result.mediaDidsUpgraded).toBe(1);
		expect(result.creatorDidsUpgraded).toBe(1);
		expect(result.creatorDidsBackfilled).toBe(1);
		expect(result.libraryIndexDeduplicated).toBe(1);
		expect(result.after.activeCompLegacyDids).toBe(0);
		expect(result.after.totalLegacyDids).toBe(0);

		const savedCatalog = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: Array<Record<string, string>>;
		};
		const clipA = savedCatalog.items.find((i) => i.id === 'clip-a')!;
		expect(clipA.contentDid).toBe(canonA);
		expect(clipA.mediaDid).toBe(canonAMedia); // branded_approved beat pending
		expect(clipA.creatorDid).toBe(canonACreator);

		const clipB = savedCatalog.items.find((i) => i.id === 'clip-b')!;
		expect(clipB.contentDid).toBe(canonB);
		expect(clipB.creatorDid).toBe(canonAlgoCreator); // matching content, upgraded to SCID-first

		const clipAmbig = savedCatalog.items.find((i) => i.id === 'clip-ambiguous')!;
		expect(clipAmbig.creatorDid).toBe(''); // ambiguous artist must NOT be guessed

		const savedIndex = JSON.parse(
			readFileSync(join(outDir, 'showrunner-cache', 'library-index.json'), 'utf8')
		) as { items: Array<Record<string, string>> };
		const aRows = savedIndex.items.filter((i) => i.contentDid === canonA);
		expect(aRows).toHaveLength(1);
		expect(aRows[0]!.key).toBe('canon-a'); // kept the richer originally-canonical row

		// Second forced run writes nothing when already clean
		const catalogMtimeBefore = statSync(join(outDir, 'catalog-v2.json')).mtimeMs;
		const indexMtimeBefore = statSync(join(outDir, 'showrunner-cache', 'library-index.json')).mtimeMs;
		const second = await repairCanonicalDids({ outDir, fetchFn: fakeFetch, force: true });
		expect(second.catalogUpgraded).toBe(0);
		expect(second.libraryIndexUpgraded).toBe(0);
		expect(second.libraryIndexDeduplicated).toBe(0);
		expect(statSync(join(outDir, 'catalog-v2.json')).mtimeMs).toBe(catalogMtimeBefore);
		expect(statSync(join(outDir, 'showrunner-cache', 'library-index.json')).mtimeMs).toBe(
			indexMtimeBefore
		);
	});

	it('does not infer identity from artist names, conflicting owners or another DID environment', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'studio-identity-'));
		tempDirs.push(outDir);
		const cache = join(outDir, 'showrunner-cache');
		mkdirSync(cache);
		const catalog = join(outDir, 'catalog-v2.json');
		const index = join(cache, 'library-index.json');
		const content = (id: string) => `did:webvh:prod.ocmeregistry.com:content:${id}`;
		const owner = (id: string) => `did:webvh:prod.ocmeregistry.com:creator:${id}`;
		const unresolved = ['name-only', 'contradictory', 'wrong-plane', 'wrong-type'];
		const items = unresolved.map((id) => ({
			id, kind: 'clip', contentDid: content(id), creatorDid: '', creatorName: 'Same Display'
		}));
		writeFileSync(catalog, JSON.stringify({ items }));
		writeFileSync(index, JSON.stringify({ items: [
			{ key: 'known', contentDid: content('known'), creatorDid: owner('a'), creatorName: 'Same Display' },
			{ key: 'unresolved', contentDid: content('name-only'), creatorDid: '', creatorName: 'Same Display' },
			{ key: 'c1', contentDid: content('contradictory'), creatorDid: owner('a') },
			{ key: 'c2', contentDid: content('contradictory'), creatorDid: owner('b') },
			{ key: 'dev', contentDid: content('wrong-plane'), creatorDid: 'did:webvh:dev.ocmeregistry.com:creator:dev' },
			{ key: 'type', contentDid: content('wrong-type'), creatorDid: content('invalid-owner') }
		] }));
		for (let run = 0; run < 2; run += 1) {
			await repairCanonicalDids({ outDir, localOnly: true, force: true });
		}
		const after = JSON.parse(readFileSync(catalog, 'utf8')) as { items: typeof items };
		expect(after.items.map((item) => item.creatorDid)).toEqual(['', '', '', '']);
		const updatedIndex = JSON.parse(readFileSync(index, 'utf8')) as {
			items: Array<{ key: string; creatorDid: string }>;
		};
		expect(updatedIndex.items.find((item) => item.key === 'unresolved')?.creatorDid).toBe('');
		expect(updatedIndex.items.map((item) => item.key)).toEqual(
			expect.arrayContaining(['c1', 'c2'])
		);
	});

	it('upgrades a legacy unbranded CID via an unambiguous canonical branded (title, artist) match but skips ambiguous ones', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'studio-branded-fallback-'));
		tempDirs.push(outDir);
		const cache = join(outDir, 'showrunner-cache');
		mkdirSync(cache);
		const legacySweet = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacySweetTea';
		const canonSweet =
			'did:webvh:QmaYjdEwoZPt5QDxQDYDWLneb4xYYbxGZw3SBrHRHxz2on:did.ocmeregistry.com:content:upload-QmPX6Xw16zaJJzVziEzD9SdPbMNMg1QCyMaCCyfLmeUbNU';
		const canonSweetMedia =
			'did:webvh:QmdTmbnLZhDT1kxtHWcobAD3TWDx651F3R8kmW9UhGgQwG:did.ocmeregistry.com:media:upload-QmXDDahbxXGQBw9iMBLjLr5WH4o6nU4Jjde2Z89fq6i12U';
		const canonSweetCreator =
			'did:webvh:QmXeZwrJ8GyCubDZFv9pxcNMGE4s2u7CAgPu2p5hYdTFpj:did.ocmeregistry.com:creator:000000002e1fd6c3';
		const legacyAmbig = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacyAmbig';
		const canonAmbig1 = `did:webvh:${makeScid('ambig-content-1')}:did.ocmeregistry.com:content:upload-QmAmbig1`;
		const canonAmbig2 = `did:webvh:${makeScid('ambig-content-2')}:did.ocmeregistry.com:content:upload-QmAmbig2`;

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				items: [
					{
						id: 'drive-sweet',
						kind: 'clip',
						title: 'Sweet Tea And Eggnog',
						artist: 'Hillbilly Hellfire',
						contentDid: legacySweet,
						mediaDid: '',
						creatorDid: ''
					},
					{
						id: 'drive-ambig',
						kind: 'clip',
						title: 'Duplicate Song',
						artist: 'Same Artist',
						contentDid: legacyAmbig,
						mediaDid: '',
						creatorDid: ''
					}
				]
			})
		);
		writeFileSync(
			join(cache, 'library-index.json'),
			JSON.stringify({
				items: [
					{
						key: 'sweet-branded',
						title: 'Sweet Tea And Eggnog (Branded)',
						creatorName: 'Hillbilly Hellfire',
						contentDid: canonSweet,
						mediaDid: canonSweetMedia,
						creatorDid: canonSweetCreator
					},
					{
						key: 'ambig-1',
						title: 'Duplicate Song (Branded)',
						creatorName: 'Same Artist',
						contentDid: canonAmbig1
					},
					{
						key: 'ambig-2',
						title: 'Duplicate Song (Branded)',
						creatorName: 'Same Artist',
						contentDid: canonAmbig2
					}
				]
			})
		);

		const res = await repairCanonicalDids({ outDir, localOnly: true, force: true });
		expect(res.ok).toBe(true);
		expect(res.creatorDidsBackfilled).toBe(1);
		expect(res.creatorDidsUpgraded).toBe(0);
		const saved = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: Array<Record<string, string>>;
		};
		const sweet = saved.items.find((i) => i.id === 'drive-sweet')!;
		expect(sweet.contentDid).toBe(canonSweet);
		expect(sweet.mediaDid).toBe(canonSweetMedia);
		expect(sweet.creatorDid).toBe(canonSweetCreator);

		const ambig = saved.items.find((i) => i.id === 'drive-ambig')!;
		expect(ambig.contentDid).toBe(legacyAmbig);
	});

	it('rejects non-prod, wrong-entity-type, bumper-creator, and non-equivalent creator DIDs in branded title/artist fallback', async () => {
		const outDir = mkdtempSync(join(tmpdir(), 'studio-branded-fallback-isolation-'));
		tempDirs.push(outDir);
		const cache = join(outDir, 'showrunner-cache');
		mkdirSync(cache);

		const legacyDevTarget = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacyDevTarget';
		const legacyLocalTarget = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacyLocalTarget';
		const legacyWrongEntity = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacyWrongEntity';
		const legacyBumper = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacyBumper';
		const legacyOtherCreator = 'did:webvh:prod.ocmeregistry.com:content:upload-QmLegacyOtherCreator';
		const existingLegacyCreator = 'did:webvh:prod.ocmeregistry.com:creator:original-owner';

		const devScidContent = `did:webvh:${makeScid('dev-content')}:dev.ocmeregistry.com:content:upload-QmDev`;
		const localScidContent = `did:webvh:${makeScid('local-content')}:local-did.ocmeregistry.com:content:upload-QmLocal`;
		const wrongEntityContent = `did:webvh:${makeScid('wrong-entity')}:did.ocmeregistry.com:media:upload-QmNotContent`;
		const prodBumperContent = `did:webvh:${makeScid('prod-bumper-content')}:did.ocmeregistry.com:content:upload-QmBumper`;
		const prodBumperCreator = `did:webvh:${makeScid('prod-bumper-creator')}:did.ocmeregistry.com:creator:bumper-creator`;
		const prodOtherContent = `did:webvh:${makeScid('prod-other-content')}:did.ocmeregistry.com:content:upload-QmOther`;
		const prodOtherWrongMedia = `did:webvh:${makeScid('prod-other-wrong-media')}:did.ocmeregistry.com:content:upload-QmNotMedia`;
		const prodOtherCreator = `did:webvh:${makeScid('prod-other-creator')}:did.ocmeregistry.com:creator:different-owner`;

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify({
				items: [
					{
						id: 'prod-vs-dev',
						kind: 'clip',
						title: 'Dev Plane Song',
						artist: 'Dev Artist',
						contentDid: legacyDevTarget,
						mediaDid: '',
						creatorDid: ''
					},
					{
						id: 'prod-vs-local',
						kind: 'clip',
						title: 'Local Plane Song',
						artist: 'Local Artist',
						contentDid: legacyLocalTarget,
						mediaDid: '',
						creatorDid: ''
					},
					{
						id: 'wrong-entity',
						kind: 'clip',
						title: 'Wrong Entity Song',
						artist: 'Entity Artist',
						contentDid: legacyWrongEntity,
						mediaDid: '',
						creatorDid: ''
					},
					{
						id: 'bumper-item',
						kind: 'bumper',
						title: 'Station Bumper One',
						artist: 'Station Host',
						contentDid: legacyBumper,
						mediaDid: '',
						creatorDid: ''
					},
					{
						id: 'preserve-creator',
						kind: 'clip',
						title: 'Existing Owner Track',
						artist: 'Owner Band',
						contentDid: legacyOtherCreator,
						mediaDid: '',
						creatorDid: existingLegacyCreator
					}
				]
			})
		);
		writeFileSync(
			join(cache, 'library-index.json'),
			JSON.stringify({
				items: [
					{
						key: 'dev-row',
						title: 'Dev Plane Song (Branded)',
						creatorName: 'Dev Artist',
						contentDid: devScidContent
					},
					{
						key: 'local-row',
						title: 'Local Plane Song (Branded)',
						creatorName: 'Local Artist',
						contentDid: localScidContent
					},
					{
						key: 'wrong-entity-row',
						title: 'Wrong Entity Song (Branded)',
						creatorName: 'Entity Artist',
						contentDid: wrongEntityContent
					},
					{
						key: 'bumper-row',
						title: 'Station Bumper One (Branded)',
						creatorName: 'Station Host',
						contentDid: prodBumperContent,
						creatorDid: prodBumperCreator
					},
					{
						key: 'other-owner-row',
						title: 'Existing Owner Track (Branded)',
						creatorName: 'Owner Band',
						contentDid: prodOtherContent,
						mediaDid: prodOtherWrongMedia,
						creatorDid: prodOtherCreator
					}
				]
			})
		);

		const res = await repairCanonicalDids({ outDir, localOnly: true, force: true });
		expect(res.ok).toBe(true);
		const saved = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: Array<Record<string, string>>;
		};
		expect(saved.items.find((i) => i.id === 'prod-vs-dev')?.contentDid).toBe(legacyDevTarget);
		expect(saved.items.find((i) => i.id === 'prod-vs-local')?.contentDid).toBe(legacyLocalTarget);
		expect(saved.items.find((i) => i.id === 'wrong-entity')?.contentDid).toBe(legacyWrongEntity);
		expect(saved.items.find((i) => i.id === 'bumper-item')).toMatchObject({
			contentDid: prodBumperContent,
			creatorDid: ''
		});
		expect(saved.items.find((i) => i.id === 'preserve-creator')).toMatchObject({
			contentDid: prodOtherContent,
			mediaDid: '',
			creatorDid: existingLegacyCreator
		});
	});
});
