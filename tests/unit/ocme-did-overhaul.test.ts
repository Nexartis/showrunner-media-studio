// SPDX-License-Identifier: MIT
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
	areWebvhDidsEquivalent,
	canonicalizeDidForEquivalence,
	canonicalizeDidForJoin,
	deriveFallbackMediaDid,
	deriveFallbackSiteDid,
	deriveParentShowrunnerDidFromSiteDid,
	didLookupCandidates,
	didMatchesPlane,
	encodeContentDidForFileName,
	extractContentDidFromEncodedFileName,
	isCanonicalBroadcasterDid,
	isCanonicalContentDid,
	isCanonicalCreatorDid,
	isScidSegment,
	isShowrunnerSiteDid,
	parseOcmeWebvhDid
} from '../../src/lib/did/ocme-did.ts';
import {
	buildVideoDidBindingRecord,
	toVideoDidDocument,
	verifyVideoDidBindingRecord
} from '../../src/lib/did/video-did-binding.ts';
import { loadDidDoc } from '../../src/lib/did/did-doc-loader.ts';
import { extractContentDidFromFileName } from '../../src/lib/server/disk-hygiene.ts';
import {
	directoryEntryFromSites,
	mergeShowrunnerDirectory,
	type DirectorySiteRow
} from '../../src/lib/server/showrunner-directory.ts';
import { selectionMatchesBinding } from '../../src/lib/server/showrunner-selection.ts';
import { mapLiveCommand } from '../../src/lib/server/showrunner-live.ts';
import {
	lookupCreatorAttribution,
	upsertCreatorAttribution
} from '../../src/lib/server/creator-attributions.ts';
import {
	BROADCAST_HISTORY_SCHEMA,
	buildBroadcastDiscoveryReport,
	type BroadcastHistorySnapshot
} from '../../src/lib/server/showrunner-broadcast-history.ts';
import {
	isCanonicalShowrunnerHost,
	resolveCompanionChannelOrigin
} from '../../src/lib/showrunner/canonical-hosts.ts';
import { isCanonicalShowrunnerOrigin } from '../../src/lib/server/showrunner-pairing-client.ts';
import { PLANE_ORIGINS } from '../../src/lib/server/studio-env.ts';
import { RicHttpError, UploadPipeline } from '../../src/lib/server/ric-upload-pipeline.ts';
import { fetchBroadcastChannels } from '../../src/lib/server/showrunner-wheel-publish.ts';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session.ts';

// Real production sha2-256 multihash SCIDs observed on live OCME Registry (2026-12-15)
const SCID_AIMV = 'QmaXnBGtHZWQmHeEUe3E3fCZevNvMTs3o34YanRR7cGPe9';
const SCID_MVC = 'QmW5qYCu9siW8qkY2ymq82KG6Y3ccMxeAEdPcbtPJ3fAHN';
const SCID_CONTENT = 'QmVJAxunvmwQDETPN5gnDowTQgifnYPu1yZGBNu45T892U';
const SCID_CREATOR = 'QmW85fpyWsyoaJGwnWdzBhxdYv6wnnjN2a3HKMur1h81Rv';

describe('OCME did:webvh v1.0 & Wave-2 Equivalence Core', () => {
	it('validates base58btc sha2-256 multihash SCID segments strictly and case-sensitively', () => {
		expect(isScidSegment(SCID_AIMV)).toBe(true);
		expect(isScidSegment(`z${SCID_AIMV}`)).toBe(true);
		expect(isScidSegment(SCID_MVC)).toBe(true);
		// Lowercasing a base58btc SCID corrupts the multihash bytes and must be rejected
		expect(isScidSegment(SCID_AIMV.toLowerCase())).toBe(false);
		expect(isScidSegment('not-a-scid')).toBe(false);
		expect(isScidSegment('Qm0OIlInvalidChars1111111111111111111111111111')).toBe(false);
	});

	it('parses both legacy bare and SCID-first standard + site DIDs while rejecting apex domains', () => {
		const scidSite = `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv:site:aimv`;
		const parsedSite = parseOcmeWebvhDid(scidSite);
		expect(parsedSite).toEqual({
			raw: scidSite,
			scid: SCID_AIMV,
			domain: 'did.ocmeregistry.com',
			entityType: 'showrunner',
			entityId: 'aimv',
			siteSlug: 'aimv',
			isSiteDid: true,
			isScidFirst: true
		});
		expect(isShowrunnerSiteDid(scidSite)).toBe(true);
		expect(isShowrunnerSiteDid('did:webvh:prod.ocmeregistry.com:showrunner:aimv:site:aimv')).toBe(
			true
		);

		const scidContent = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:upload-abc123`;
		expect(isCanonicalContentDid(scidContent)).toBe(true);
		expect(isCanonicalContentDid('did:webvh:prod.ocmeregistry.com:content:upload-abc123')).toBe(
			true
		);
		expect(isCanonicalContentDid('content:provisional-uuid')).toBe(false);
		// Apex ocmeregistry.com and www.ocmeregistry.com are refused
		expect(isCanonicalContentDid('did:webvh:ocmeregistry.com:content:upload-abc123')).toBe(false);
		expect(isCanonicalContentDid('did:webvh:www.ocmeregistry.com:content:upload-abc123')).toBe(
			false
		);
		expect(isCanonicalContentDid('did:webvh:badscid:did.ocmeregistry.com:content:upload-abc')).toBe(
			false
		);

		expect(
			isCanonicalBroadcasterDid(
				`did:webvh:${SCID_MVC}:did.ocmeregistry.com:broadcaster:musicvideochannel`
			)
		).toBe(true);
		expect(isCanonicalCreatorDid(`did:webvh:${SCID_CREATOR}:did.ocmeregistry.com:creator:nova`)).toBe(
			true
		);
		expect(isCanonicalCreatorDid('did:ocme:external:legacy-artist-1')).toBe(true);
	});

	it('enforces Wave-2 prod<->did equivalence and strict dev environment isolation', () => {
		const scidProd = `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv`;
		const bareDid = 'did:webvh:did.ocmeregistry.com:showrunner:aimv';
		const legacyProd = 'did:webvh:prod.ocmeregistry.com:showrunner:aimv';
		const devDid = 'did:webvh:dev.ocmeregistry.com:showrunner:aimv';
		const scidDev = `did:webvh:${SCID_AIMV}:dev.ocmeregistry.com:showrunner:aimv`;

		expect(canonicalizeDidForJoin(scidProd)).toBe(bareDid);
		expect(canonicalizeDidForJoin(legacyProd)).toBe(legacyProd);
		expect(canonicalizeDidForEquivalence(scidProd)).toBe(bareDid);
		expect(canonicalizeDidForEquivalence(legacyProd)).toBe(bareDid);
		expect(canonicalizeDidForEquivalence(devDid)).toBe(devDid);
		expect(canonicalizeDidForEquivalence(scidDev)).toBe(devDid);

		expect(areWebvhDidsEquivalent(scidProd, legacyProd)).toBe(true);
		expect(areWebvhDidsEquivalent(scidProd, bareDid)).toBe(true);
		expect(areWebvhDidsEquivalent(legacyProd, bareDid)).toBe(true);
		// Cross-environment MUST fail closed
		expect(areWebvhDidsEquivalent(scidProd, devDid)).toBe(false);
		expect(areWebvhDidsEquivalent(legacyProd, scidDev)).toBe(false);
		expect(areWebvhDidsEquivalent(scidProd, 'not-a-did')).toBe(false);

		// Plane matching
		expect(didMatchesPlane(scidProd, 'prod')).toBe(true);
		expect(didMatchesPlane(legacyProd, 'prod')).toBe(true);
		expect(didMatchesPlane(devDid, 'prod')).toBe(false);
		expect(didMatchesPlane(devDid, 'dev')).toBe(true);
		expect(didMatchesPlane(scidDev, 'dev')).toBe(true);
		expect(didMatchesPlane(scidProd, 'dev')).toBe(false);
	});

	it('never grafts content or parent SCIDs onto synthesized fallback media or site DIDs', () => {
		const scidContent = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:track-42`;
		expect(deriveFallbackMediaDid(scidContent)).toBe(
			'did:webvh:did.ocmeregistry.com:media:track-42'
		);

		const scidShowrunner = `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv`;
		expect(deriveFallbackSiteDid(scidShowrunner, 'aimv')).toBe(
			'did:webvh:did.ocmeregistry.com:showrunner:aimv:site:aimv'
		);

		const scidSite = `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv:site:aimv`;
		expect(deriveParentShowrunnerDidFromSiteDid(scidSite)).toBe(scidShowrunner);
		expect(deriveParentShowrunnerDidFromSiteDid(scidSite, { stripScid: true })).toBe(
			'did:webvh:did.ocmeregistry.com:showrunner:aimv'
		);
	});

	it('round-trips full SCID-first content DIDs through downloaded filenames without truncation', () => {
		const scidContent = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:upload-9f8e7d6c5b4a3210`;
		const encoded = encodeContentDidForFileName(scidContent);
		expect(encoded.length).toBeGreaterThan(96);
		expect(encoded).toContain('upload-9f8e7d6c5b4a3210');

		const fileName = `${encoded}__Neon Horizon (Official Video).mp4`;
		expect(extractContentDidFromEncodedFileName(fileName)).toBe(scidContent);
		expect(extractContentDidFromFileName(`/tmp/intake/${fileName}`)).toBe(scidContent);

		// Legacy prod filename still extracts cleanly
		const legacyFile = 'did_webvh_prod.ocmeregistry.com_content_upload-ABC123__Track.mp4';
		expect(extractContentDidFromFileName(`/tmp/${legacyFile}`)).toBe(
			'did:webvh:prod.ocmeregistry.com:content:upload-ABC123'
		);
		// Bare upload-* fallback defaults to canonical did.ocmeregistry.com (Wave-2 equivalent to prod)
		const bareUpload = extractContentDidFromFileName('/tmp/upload-XYZ987__Track.mp4');
		expect(bareUpload).toBe('did:webvh:did.ocmeregistry.com:content:upload-XYZ987');
		expect(
			areWebvhDidsEquivalent(bareUpload, 'did:webvh:prod.ocmeregistry.com:content:upload-XYZ987')
		).toBe(true);
	});

	it('generates comprehensive lookup candidates for prod/did/SCID rows', () => {
		const scidCreator = `did:webvh:${SCID_CREATOR}:did.ocmeregistry.com:creator:artist-9`;
		const candidates = didLookupCandidates(scidCreator);
		expect(candidates).toContain(scidCreator);
		expect(candidates).toContain('did:webvh:did.ocmeregistry.com:creator:artist-9');
		expect(candidates).toContain('did:webvh:prod.ocmeregistry.com:creator:artist-9');
	});
});

describe('Video DID Binding (10,000-bps + PQ-H hybrid proofs + Wave-2 equivalence)', () => {
	const sha = 'b'.repeat(64);
	const scidContent = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:clip-10k`;
	const legacyContent = 'did:webvh:prod.ocmeregistry.com:content:clip-10k';
	const scidCreator = `did:webvh:${SCID_CREATOR}:did.ocmeregistry.com:creator:artist-1`;
	const legacyCreator = 'did:webvh:prod.ocmeregistry.com:creator:artist-1';

	it('builds and verifies 10,000-bps split bindings and accepts Wave-2 equivalent expected DIDs', async () => {
		const record = await buildVideoDidBindingRecord({
			draftDid: 'dj-sets:10k-bps:r1',
			sha256: sha,
			contentDid: scidContent,
			creatorDid: scidCreator,
			title: 'Basis Points Track',
			artist: 'Artist One',
			durationSeconds: 185,
			revision: 1,
			boundAt: '2026-12-15T12:00:00.000Z',
			shareScale: 10_000,
			provenance: {
				pipeline: 'dj-sets',
				source: 'render',
				generatedBy: 'media-studio',
				generatedAt: '2026-12-15T12:00:00.000Z'
			},
			allocations: [
				{
					creatorDid: scidCreator,
					creatorName: 'Artist One',
					roles: ['primary'],
					integerShare: 6_667,
					percent: 66.67
				},
				{
					creatorDid: 'did:webvh:did.ocmeregistry.com:creator:artist-2',
					creatorName: 'Artist Two',
					roles: ['featured'],
					integerShare: 3_333,
					percent: 33.33
				}
			]
		});

		expect(record.binding.splits.shareScale).toBe(10_000);
		expect(record.binding.splits.totalIntegerShares).toBe(10_000);

		// Equivalent legacy prod DIDs pass verification
		const refusals = await verifyVideoDidBindingRecord(record, {
			contentDid: legacyContent,
			creatorDid: legacyCreator,
			sha256: sha,
			requireBound: true
		});
		expect(refusals).toEqual([]);

		// Cross-env dev DID MUST refuse
		const crossEnvRefusals = await verifyVideoDidBindingRecord(record, {
			contentDid: 'did:webvh:dev.ocmeregistry.com:content:clip-10k'
		});
		expect(crossEnvRefusals.map((r) => r.code)).toContain('did_doc_identity_mismatch');

		// Lane PQ-H 2-element hybrid proof array loads cleanly via loadDidDoc
		const docWithPqhProofs = {
			...toVideoDidDocument(record),
			proof: [
				{ type: 'DataIntegrityProof', cryptosuite: 'eddsa-jcs-2022', proofValue: 'zEd25519Sig' },
				{
					type: 'DataIntegrityProof',
					cryptosuite: 'ocme-mldsa65-jcs-2026',
					proofValue: 'zMlDsa65Sig'
				}
			]
		};
		const loaded = await loadDidDoc({
			fixture: docWithPqhProofs,
			contentId: legacyContent,
			sha256: sha
		});
		expect(loaded.contentDid).toBe(scidContent);
		expect(loaded.creatorDid).toBe(scidCreator);
	});
});

describe('Showrunner Studio Wave-2 Integration Equivalence', () => {
	it('merges legacy prod gateway names with SCID-first did.ocmeregistry.com site rows without duplicating', () => {
		const legacySrDid = 'did:webvh:prod.ocmeregistry.com:showrunner:aimv';
		const scidSrDid = `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv`;
		const scidSiteDid = `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv:site:aimv`;
		const legacySiteDid = 'did:webvh:prod.ocmeregistry.com:showrunner:aimv:site:aimv';

		const sites: DirectorySiteRow[] = [
			{
				siteDid: scidSiteDid,
				showrunnerDid: scidSrDid,
				showrunnerSlug: 'aimv',
				siteSlug: 'aimv',
				name: 'AI Music Video Show',
				characterBadgeName: null,
				characterBadgeLabel: null,
				domain: 'www.musicvideoshow.ai',
				status: 'active'
			},
			{
				siteDid: legacySiteDid,
				showrunnerDid: legacySrDid,
				showrunnerSlug: 'aimv',
				siteSlug: 'aimv',
				name: 'AI Music Video Show',
				characterBadgeName: null,
				characterBadgeLabel: null,
				domain: 'www.musicvideoshow.ai',
				status: 'active'
			}
		];

		const merged = mergeShowrunnerDirectory(sites, [
			{
				did: legacySrDid,
				slug: 'aimv',
				name: 'AI Music Video Show',
				description: 'Flagship channel showrunner',
				logoUrl: null
			}
		]);
		expect(merged.showrunners).toHaveLength(1);
		expect(merged.showrunners[0]!.sites).toHaveLength(1);
		expect(directoryEntryFromSites(sites, legacySrDid)?.slug).toBe('aimv');
		expect(directoryEntryFromSites(sites, scidSrDid)?.slug).toBe('aimv');

		expect(
			selectionMatchesBinding(
				{ did: legacySrDid, slug: 'aimv' },
				{ authenticated: true, did: scidSrDid, siteDid: scidSiteDid },
				legacySiteDid
			)
		).toBe(true);
		expect(
			selectionMatchesBinding(
				{ did: legacySrDid, slug: 'aimv' },
				{
					authenticated: true,
					did: `did:webvh:${SCID_AIMV}:dev.ocmeregistry.com:showrunner:aimv`,
					siteDid: `did:webvh:${SCID_AIMV}:dev.ocmeregistry.com:showrunner:aimv:site:aimv`
				},
				legacySiteDid
			)
		).toBe(false);
	});

	it('joins SCID-first live contents with legacy prod assignments and derives SCID-safe fallback mediaDid', () => {
		const scidContent = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:vid-77`;
		const legacyContent = 'did:webvh:prod.ocmeregistry.com:content:vid-77';
		const items = mapLiveCommand(
			[{ did: scidContent, title: 'Neon Pulse', creatorName: 'Nova' }],
			[{ contentDid: legacyContent, status: 'branded_approved' }]
		);
		expect(items).toHaveLength(1);
		expect(items[0]!.status).toBe('approved');
		expect(items[0]!.mediaDid).toBe('did:webvh:did.ocmeregistry.com:media:vid-77');
	});

	it('resolves SQLite creator attributions across prod<->did and SCID-first DIDs while isolating dev', () => {
		const dir = mkdtempSync(join(tmpdir(), 'ocme-did-attr-'));
		const dbPath = join(dir, 'branding.db');
		try {
			const legacyCreator = 'did:webvh:prod.ocmeregistry.com:creator:nova-01';
			const scidCreator = `did:webvh:${SCID_CREATOR}:did.ocmeregistry.com:creator:nova-01`;
			const devCreator = 'did:webvh:dev.ocmeregistry.com:creator:nova-01';

			upsertCreatorAttribution(
				{
					displayName: 'Nova Sound',
					creatorDid: legacyCreator,
					handle: '@novasound',
					platform: 'X',
					verificationSource: 'curator'
				},
				dbPath
			);

			const foundFromScid = lookupCreatorAttribution({ creatorDid: scidCreator }, dbPath);
			expect(foundFromScid?.primaryHandle).toBe('X: @novasound');

			const notFoundFromDev = lookupCreatorAttribution({ creatorDid: devCreator }, dbPath);
			expect(notFoundFromDev).toBeNull();
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('merges broadcast history stats across legacy prod and SCID-first did.ocmeregistry.com without duplicating', () => {
		const scidContent = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:track-99`;
		const legacyContent = 'did:webvh:prod.ocmeregistry.com:content:track-99';

		const snapshot: BroadcastHistorySnapshot = {
			schema: BROADCAST_HISTORY_SCHEMA,
			fetchedAt: '2026-12-15T12:00:00.000Z',
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			source: 'live',
			warnings: [],
			totals: {
				episodes: 1,
				publishedEpisodes: 1,
				uniqueTrackedContentDids: 1,
				totalVerifiedAirings: 5,
				favorites: 1
			},
			favorites: [scidContent],
			episodes: [],
			byContentDid: {
				[scidContent]: {
					contentDid: scidContent,
					title: 'Midnight Signal',
					creatorName: 'Nova',
					airingCount: 5,
					playlistAppearances: 2,
					firstAiredAt: '2026-11-01T00:00:00.000Z',
					lastAiredAt: '2026-12-10T00:00:00.000Z',
					daysSinceLastAired: 5,
					neverAired: false,
					isFavorite: true,
					episodeIds: ['ep-1'],
					episodeTitles: ['Friday Night'],
					seasonalTags: []
				}
			}
		};

		const report = buildBroadcastDiscoveryReport(snapshot, [
			{
				id: 'local-1',
				contentDid: legacyContent,
				title: 'Midnight Signal',
				creatorName: 'Nova',
				kind: 'clip'
			}
		]);

		expect(report.totals.localWithHistory).toBe(1);
		expect(report.greatestHits).toHaveLength(1);
		expect(report.greatestHits[0]!.inLocalCatalog).toBe(true);
		expect(report.greatestHits[0]!.airingCount).toBe(5);
		expect(report.favorites).toHaveLength(1);
	});
});

describe('Wave 2 — 10-Channel Fleet Hosts & Gateway #531 Upload Preflight', () => {
	it('recognizes all 10-channel Showrunner fleet hosts and Topology Pattern B upload.<apex> origins uniformly', () => {
		for (const origin of [
			'https://musicvideoshow.ai',
			'https://surfingvideos.link',
			'https://redrocksrule.link',
			'https://popfilms.link',
			'https://mythosengine.link',
			'https://boutscout.link',
			'https://upload.thesoundroom.link',
			'https://spacetimeengine.link',
			'https://captainbrak.link',
			'https://futureshow.link',
			'https://showrunner.link',
			'https://upload.livewellchannel.com',
			'https://upload.eacc.tv',
			'https://upload.eacctv.com'
		]) {
			expect(isCanonicalShowrunnerHost(origin)).toBe(true);
			expect(isCanonicalShowrunnerOrigin(origin)).toBe(true);
		}
		expect(PLANE_ORIGINS.prod.has('https://futureshow.link')).toBe(true);
		expect(PLANE_ORIGINS.prod.has('https://upload.thesoundroom.link')).toBe(true);
		expect(PLANE_ORIGINS.prod.has('https://showrunner.link')).toBe(true);
		expect(isCanonicalShowrunnerHost('https://evil.example.com')).toBe(false);
		expect(isCanonicalShowrunnerHost('https://upload.evil.example.com')).toBe(false);
		expect(resolveCompanionChannelOrigin('https://futureshow.link')).toBe('https://eacc.tv');
		expect(resolveCompanionChannelOrigin('https://upload.thesoundroom.link')).toBe(
			'https://thesoundroom.link'
		);
	});

	it('surfaces Gateway #531 HTTP 409 CREATOR_DID_REQUIRED with enrollUrl as non-retryable auth error', async () => {
		const progressErrors: Array<{ type: string; isRetryable: boolean; message: string }> = [];
		const fetchMock: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input.toString();
			if (url.endsWith('/api/upload/check-duplicate')) {
				return new Response(JSON.stringify({ success: true, data: { isDuplicate: false } }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			if (url.endsWith('/api/upload/init')) {
				return new Response(
					JSON.stringify({
						success: false,
						error: 'CREATOR_DID_REQUIRED',
						message:
							'A Creator DID is required before uploading media. Please initialize your creator identity first.',
						enrollUrl: 'https://ocmeco.org/auth/identity-init',
						requestId: 'req-preflight-409'
					}),
					{ status: 409, headers: { 'content-type': 'application/json' } }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		};

		const pipeline = new UploadPipeline({
			gatewayUrl: 'https://gateway.theric.link',
			accessToken: 'jwt-test',
			fetchFn: fetchMock,
			onPipelineProgress: (ev) => {
				if (ev.phase === 'error' && ev.error) {
					progressErrors.push({
						type: ev.error.type,
						isRetryable: ev.error.isRetryable,
						message: ev.error.message
					});
				}
			}
		});

		const file = new File([new Uint8Array([1, 2, 3, 4])], 'sample.mp4', { type: 'video/mp4' });
		const handle = pipeline.start(file, {
			title: 'Sample Track',
			filename: 'sample.mp4',
			mimeType: 'video/mp4',
			fileSize: file.size
		});
		let caught: unknown;
		try {
			await handle.complete;
		} catch (err) {
			caught = err;
		}
		expect(caught).toBeInstanceOf(RicHttpError);
		const httpErr = caught as RicHttpError;
		expect(httpErr.statusCode).toBe(409);
		expect(httpErr.code).toBe('CREATOR_DID_REQUIRED');
		expect(httpErr.enrollUrl).toBe('https://ocmeco.org/auth/identity-init');
		expect(httpErr.message).toContain('https://ocmeco.org/auth/identity-init');
		expect(progressErrors).toHaveLength(1);
		expect(progressErrors[0]!.type).toBe('auth');
		expect(progressErrors[0]!.isRetryable).toBe(false);
	});

	it('short-circuits duplicate upload cleanly when Gateway returns a SCID-first did.ocmeregistry.com contentDid', async () => {
		const existingScidDid = `did:webvh:${SCID_CONTENT}:did.ocmeregistry.com:content:upload-dup-1`;
		const fetchMock: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input.toString();
			if (url.endsWith('/api/upload/check-duplicate')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							isDuplicate: true,
							isPartialUpload: false,
							existingContentDid: existingScidDid,
							existingFiles: ['uploads/existing.mp4']
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		};

		const pipeline = new UploadPipeline({
			gatewayUrl: 'https://gateway.theric.link',
			accessToken: 'jwt-test',
			fetchFn: fetchMock
		});

		const file = new File([new Uint8Array([9, 8, 7, 6])], 'dup.mp4', { type: 'video/mp4' });
		const result = await pipeline.start(file, {
			title: 'Dup Track',
			filename: 'dup.mp4',
			mimeType: 'video/mp4',
			fileSize: file.size
		}).complete;
		expect(result.contentDid).toBe(existingScidDid);
		expect(result.storageKey).toBe('uploads/existing.mp4');
	});

	it('ranks SCID-first did.ocmeregistry.com prod channels in numerical channelNumber order ahead of dev channels', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'ocme-channels-sort-'));
		const sessionPath = join(dir, 'showrunner-connection.json');
		const prevSessionEnv = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
		try {
			const futureExp = Math.floor(Date.now() / 1000) + 3600;
			const fakeJwt = `eyJhbGciOiJub25lIn0.${Buffer.from(JSON.stringify({ exp: futureExp })).toString('base64url')}.sig`;
			writeStoredDesktopSession(
				{
					schemaVersion: 1,
					plane: 'prod',
					email: 'operator@musicvideoshow.ai',
					accessToken: fakeJwt,
					refreshToken: 'refresh-tok',
					showrunnerDid: `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv`,
					showrunnerSlug: 'aimv',
					showrunnerName: 'AIMVS',
					siteDid: `did:webvh:${SCID_AIMV}:did.ocmeregistry.com:showrunner:aimv:site:aimv`,
					siteSlug: 'aimv',
					siteLabel: 'musicvideoshow.ai',
					showrunnerBaseUrl: 'https://musicvideoshow.ai',
					role: 'owner',
					connectedAt: '2026-12-15T00:00:00.000Z',
					updatedAt: '2026-12-15T00:00:00.000Z'
				},
				sessionPath
			);

			const mockFetch: typeof fetch = async () =>
				new Response(
					JSON.stringify({
						success: true,
						defaultChannelId: 'ch-1',
						channels: [
							{
								id: 'ch-dev',
								name: 'Dev Sandbox',
								broadcasterDID: 'did:webvh:dev.ocmeregistry.com:broadcaster:dev',
								status: 'active',
								channelNumber: 1
							},
							{
								id: 'ch-10',
								name: 'Channel 10',
								broadcasterDID: `did:webvh:${SCID_MVC}:did.ocmeregistry.com:broadcaster:eacctv-com`,
								status: 'active',
								channelNumber: 10
							},
							{
								id: 'ch-3',
								name: 'The Live Well Channel',
								broadcasterDID: `did:webvh:${SCID_CREATOR}:did.ocmeregistry.com:broadcaster:livewellchannel-com`,
								status: 'active',
								channelNumber: 3
							},
							{
								id: 'ch-1',
								name: 'The AI Music and Video Channel',
								broadcasterDID: `did:webvh:${SCID_MVC}:did.ocmeregistry.com:broadcaster:musicvideochannel`,
								status: 'active',
								channelNumber: 1
							}
						]
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);

			const res = await fetchBroadcastChannels(mockFetch);
			expect(res.ok).toBe(true);
			expect(res.channels.map((c) => c.id)).toEqual(['ch-1', 'ch-3', 'ch-10', 'ch-dev']);
		} finally {
			if (prevSessionEnv === undefined) {
				delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
			} else {
				process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = prevSessionEnv;
			}
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
