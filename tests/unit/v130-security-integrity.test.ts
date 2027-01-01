// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { execFileSync } from 'node:child_process';
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('$app/env/private', () => ({}));

import { createShowCompilerEngine, getOrCreateShowCompilerEngine } from '../../src/lib/server/show-compiler/engine';
import {
	getShowrunnerWheelPublishManager,
	readBroadcastStateFile,
	type CompilationBroadcastRecord
} from '../../src/lib/server/showrunner-wheel-publish';
import { writeStoredDesktopSession } from '../../src/lib/server/local-showrunner-session';
import {
	exportStudioProfileBundle,
	importStudioProfileBundle
} from '../../src/lib/server/studio-profile-bundle';
import { getShowrunnerAutopilot } from '../../src/lib/server/showrunner-autopilot';
import {
	GET as profileBundleGet,
	POST as profileBundlePost
} from '../../src/routes/api/local/studio/profile-bundle/+server';
import { POST as signalPublishPost } from '../../src/routes/api/local/signal/issues/[number]/publish/+server';
import { GET as signalMediaGet } from '../../src/routes/api/local/signal/media/[id]/+server';
import {
	isDisallowedRedirectHost,
	ShowrunnerDownloadManager
} from '../../src/lib/server/showrunner-downloads';
import {
	clearLinuxHwProbeCache,
	probeLinuxHardwareAccelerationAsync,
	probeLinuxHardwareAccelerationSync
} from '../../src/lib/server/linux-hw-probe';
import { resolveVaapiLockPath } from '../../src/lib/server/local-sqlite/node-media';
import { classifyFfmpegError } from '../../src/lib/server/resilience';
import { catalogKeyframesDir } from '../../src/lib/server/catalog-intelligence/store';
import '../../src/lib/server/publishing-artwork';
import '../../src/lib/server/local-sqlite/node-store';

const tempDirs: string[] = [];
const savedEnv = { ...process.env };

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

function restoreEnv(): void {
	for (const key of Object.keys(process.env)) {
		if (!(key in savedEnv)) delete process.env[key];
	}
	Object.assign(process.env, savedEnv);
}

function makeControlPlaneEvent(
	urlStr: string,
	options: {
		method?: string;
		headers?: Record<string, string>;
		body?: BodyInit | null;
		authenticated?: boolean;
		runtime?: string;
		params?: Record<string, string>;
	} = {}
) {
	const url = new URL(urlStr);
	const headers = new Headers({ host: url.host, ...(options.headers ?? {}) });
	const request = new Request(url, {
		method: options.method ?? 'GET',
		headers,
		...(options.body !== undefined ? { body: options.body } : {})
	});
	return {
		url,
		request,
		params: options.params ?? {},
		platform: { env: { MEDIA_STUDIO_RUNTIME: options.runtime ?? 'local' } },
		locals:
			options.authenticated === false
				? { user: null, tenantRef: undefined, platformServices: {} }
				: {
						user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['operator'] },
						tenantRef: 'local-musicvideoshow',
						platformServices: { localControlPlane: {} }
					}
	};
}

function makeTinyMp4(destPath: string, durationSec = 2): void {
	execFileSync(
		process.env.MEDIA_STUDIO_FFMPEG_PATH?.trim() || 'ffmpeg',
		[
			'-nostdin',
			'-hide_banner',
			'-loglevel',
			'error',
			'-f',
			'lavfi',
			'-i',
			`color=c=black:s=160x90:d=${durationSec}:r=24`,
			'-f',
			'lavfi',
			'-i',
			`sine=frequency=440:sample_rate=48000:duration=${durationSec}`,
			'-c:v',
			'libx264',
			'-preset',
			'ultrafast',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-shortest',
			'-y',
			destPath
		],
		{ timeout: 15_000 }
	);
}

afterEach(() => {
	restoreEnv();
	clearLinuxHwProbeCache();
	for (const dir of tempDirs.splice(0)) {
		rmSync(dir, { recursive: true, force: true });
	}
});

describe('1. ShowrunnerWheelPublishManager race fencing (persistRecordIfUnchanged)', () => {
	function setupPublishFixture() {
		const root = makeTempDir('v130-wheel-race-');
		const outDir = join(root, 'out');
		mkdirSync(outDir, { recursive: true });
		const sessionPath = join(root, 'showrunner-connection.json');
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
		process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT = '0';
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'operator@musicvideoshow.ai',
				showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:main',
				showrunnerSlug: 'main',
				showrunnerName: 'Main Showrunner',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				siteSlug: 'main',
				siteLabel: 'Main',
				role: 'admin',
				accessToken: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"exp":4102444800}').toString('base64url')}.`,
				refreshToken: 'refresh-tok',
				connectedAt: '2026-12-25T00:00:00.000Z',
				updatedAt: '2026-12-25T00:00:00.000Z'
			},
			sessionPath
		);
		return { root, outDir };
	}

	function writeState(outDir: string, records: Record<string, CompilationBroadcastRecord>) {
		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify(
				{
					schema: 'aimvs-broadcast-publish-state/v1',
					updatedAt: new Date().toISOString(),
					records
				},
				null,
				2
			)
		);
	}

	function baseRecord(overrides: Partial<CompilationBroadcastRecord> = {}): CompilationBroadcastRecord {
		return {
			compId: 'comp-01',
			title: 'Night One',
			planDigest: 'digest-old',
			masterSha256: 'a'.repeat(64),
			masterPath: '/tmp/old.mp4',
			phase: 'ready_for_broadcast',
			percent: 95,
			message: 'Pending recovery',
			error: 'upstream 504',
			playlistId: 'pl-old',
			playlistDid: 'did:webvh:prod.ocmeregistry.com:playlist:old',
			wheelContentDid: 'did:webvh:prod.ocmeregistry.com:content:old',
			wheelMediaDid: null,
			wheelStorageKey: null,
			hlsStatus: 'ready',
			hlsPercent: 100,
			hlsStageLabel: null,
			hlsEtaLabel: null,
			channelId: 'ch-01',
			channelName: 'CH01',
			channelAttachStatus: 'failed',
			channelAttachRetryable: true,
			channelAttachRetryMode: 'reconcile_only',
			channelAttachAttempts: 1,
			channelAttachNextRetryAt: '2020-01-01T00:00:00.000Z',
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			startedAt: '2026-12-25T00:00:00.000Z',
			updatedAt: '2026-12-25T00:00:00.000Z',
			completedAt: null,
			...overrides
		};
	}

	it('ignores legacy recovery flags and preserves replacements across HLS reads', async () => {
		const { outDir } = setupPublishFixture();
		const oldRec = baseRecord();
		const replacementRec = baseRecord({
			title: 'Night One Replacement',
			planDigest: 'digest-new',
			playlistId: 'pl-new',
			playlistDid: 'did:webvh:prod.ocmeregistry.com:playlist:new',
			masterSha256: 'b'.repeat(64),
			phase: 'encoding_hls',
			hlsStatus: 'pending',
			channelAttachStatus: 'deferred_pending_hls',
			channelAttachRetryable: false,
			channelAttachRetryMode: null,
			startedAt: '2026-12-25T01:00:00.000Z',
			updatedAt: '2026-12-25T01:00:00.000Z'
		});

		const mgr = getShowrunnerWheelPublishManager();
		const fetchFn = vi.fn<typeof fetch>();
		for (const mode of ['post', 'reconcile_only'] as const) {
			const prior = { ...oldRec, channelAttachRetryMode: mode };
			writeState(outDir, { 'comp-01': prior });
			await mgr.getStatus(outDir, 'comp-01', { pollRemoteHls: true, fetchFn });
			expect(fetchFn).not.toHaveBeenCalled();
			expect(readBroadcastStateFile(outDir, true)['comp-01']).toEqual(prior);
		}

		const encodingOld = baseRecord({
			phase: 'encoding_hls',
			hlsStatus: 'pending',
			channelAttachStatus: 'none',
			channelAttachRetryable: false,
			channelAttachRetryMode: null,
			error: null
		});
		writeState(outDir, { 'comp-01': encodingOld });
		const statusHls = await mgr.getStatus(outDir, 'comp-01', {
			pollRemoteHls: true,
			fetchFn: (async (input: RequestInfo | URL) => {
				const u = String(input);
				if (u.includes('/transcode-status')) {
					writeState(outDir, { 'comp-01': replacementRec });
					return new Response(
						JSON.stringify({
							success: true,
							hlsStatus: 'ready',
							job: { status: 'completed', percent: 100 }
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response('unexpected', { status: 404 });
			}) as typeof fetch
		});
		expect(statusHls['comp-01']?.playlistId).toBe('pl-new');
		expect(readBroadcastStateFile(outDir, true)['comp-01']?.playlistId).toBe('pl-new');
	});

	it('refuses edits and render reservations in a second engine until confirmation returns', async () => {
		const { outDir } = setupPublishFixture();
		const options = { out: outDir, repoRoot: process.cwd(), fetchFn: vi.fn<typeof fetch>() };
		const engine = createShowCompilerEngine(options);
		const second = createShowCompilerEngine(options);
		writeFileSync(join(outDir, 'state-v2.json'), JSON.stringify({ revision: 0, comps: [] }));
		const edit = () => second.handle(new Request('http://127.0.0.1/state', {
			method: 'PUT', body: JSON.stringify({ revision: 0, comps: [] })
		}), '/state');
		const render = () => second.handle(new Request('http://127.0.0.1/render', {
			method: 'POST', body: JSON.stringify({ compId: 'comp-01', revision: 0 })
		}), '/render');
		const results: Response[] = [];
		const manager = getShowrunnerWheelPublishManager();
		const attach = vi.spyOn(manager, 'attachChannel').mockImplementation(async params => {
			await params.verifyCurrent!(baseRecord());
			results.push(await edit(), await render());
			throw Object.assign(new Error('stale compilation'), { status: 409 });
		});
		try {
			const response = await engine.handle(new Request('http://127.0.0.1/broadcast/attach-channel', {
				method: 'POST', body: JSON.stringify({
					compId: 'comp-01', channelId: 'chosen', confirmAttachment: true,
					generation: 'generation', revision: 0, broadcasterDid: 'owner'
				})
			}), '/broadcast/attach-channel');
			expect(response.status, await response.text()).toBe(409);
			expect(results).toHaveLength(2);
			for (const result of results) {
				expect(result.status).toBe(409);
				expect(await result.json()).toMatchObject({ error: 'channel_attachment_in_progress' });
			}
			expect((await edit()).status).toBe(200);
			expect(options.fetchFn).not.toHaveBeenCalled();
		} finally {
			attach.mockRestore();
		}
	});

	it('refuses old and incomplete channel confirmation requests before remote access', async () => {
		const { outDir } = setupPublishFixture();
		const fetchFn = vi.fn<typeof fetch>();
		const engine = createShowCompilerEngine({ out: outDir, repoRoot: process.cwd(), fetchFn });
		const request = {
			compId: 'comp-01', channelId: 'chosen', confirmAttachment: true,
			generation: 'generation', revision: 3, broadcasterDid: 'owner'
		};
		for (const key of Object.keys(request)) {
			const response = await engine.handle(new Request('http://127.0.0.1/broadcast/attach-channel', {
				method: 'POST', body: JSON.stringify({ ...request, [key]: undefined })
			}), '/broadcast/attach-channel');
			expect(response.status).toBe(400);
		}
		expect(fetchFn).not.toHaveBeenCalled();
	});
});

describe('2. Show Compiler offline pruning, legacy manifest cue preservation, path containment & locked writes', () => {
	it('protects programmeMedia bookends/premiereIds, comp.premiereChoices, and legacy manifest cues during /catalog/prune-offline', async () => {
		const root = makeTempDir('v130-prune-');
		const out = join(root, 'out');
		mkdirSync(out, { recursive: true });
		const catalog = {
			schema: 'aimvs-dj-sets-catalog/v2',
			programmeMedia: {
				bookends: { 'comp-01': { intro: 'drive-intro', end: 'drive-end' } },
				premiereIds: ['drive-premiere-global']
			},
			items: [
				{ id: 'drive-intro', path: '/Volumes/OfflineDrive/intro.mp4', kind: 'bumper', durationSeconds: 5 },
				{ id: 'drive-end', path: '/Volumes/OfflineDrive/end.mp4', kind: 'bumper', durationSeconds: 5 },
				{ id: 'drive-premiere-global', path: '/Volumes/OfflineDrive/prem-global.mp4', kind: 'bumper', durationSeconds: 5 },
				{ id: 'drive-prem-key', path: '/Volumes/OfflineDrive/prem-key.mp4', kind: 'clip', durationSeconds: 60 },
				{ id: 'drive-prem-val', path: '/Volumes/OfflineDrive/prem-val.mp4', kind: 'bumper', durationSeconds: 5 },
				{ id: 'drive-legacy-bumper', path: '/Volumes/OfflineDrive/legacy-bumper.mp4', kind: 'bumper', durationSeconds: 10 },
				{ id: 'drive-clip-1', path: '/Volumes/OfflineDrive/clip1.mp4', kind: 'clip', durationSeconds: 60 },
				{ id: 'drive-orphan', path: '/Volumes/OfflineDrive/orphan.mp4', kind: 'clip', durationSeconds: 60 }
			]
		};
		const state = {
			schema: 'aimvs-dj-sets-state/v2',
			revision: 1,
			comps: [
				{
					id: 'comp-01',
					name: 'Legacy Comp',
					clipIds: ['drive-clip-1'],
					premiereChoices: { 'drive-prem-key': 'drive-prem-val' }
				}
			]
		};
		const manifest = {
			comps: [
				{
					index: 1,
					segments: [
						{ id: 'drive-clip-1', kind: 'clip', frameCount: 1800 },
						{ id: 'drive-legacy-bumper', kind: 'bumper', frameCount: 300 }
					]
				}
			]
		};
		writeFileSync(join(out, 'catalog-v2.json'), JSON.stringify(catalog, null, 2));
		writeFileSync(join(out, 'state-v2.json'), JSON.stringify(state, null, 2));
		writeFileSync(join(out, 'manifest-v2.json'), JSON.stringify(manifest, null, 2));

		const engine = createShowCompilerEngine({ out, repoRoot: process.cwd() });
		const res = await engine.handle(
			new Request('http://127.0.0.1/catalog/prune-offline', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({})
			}),
			'/catalog/prune-offline'
		);
		expect(res.status).toBe(200);
		const resNullBody = await engine.handle(
			new Request('http://127.0.0.1/catalog/prune-offline', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: 'null'
			}),
			'/catalog/prune-offline'
		);
		expect(resNullBody.status).toBe(400);
		const body = (await res.json()) as {
			prunedIds: string[];
			skippedReferencedIds: string[];
		};
		expect(body.prunedIds).toEqual(['drive-orphan']);
		expect(new Set(body.skippedReferencedIds)).toEqual(
			new Set([
				'drive-intro',
				'drive-end',
				'drive-premiere-global',
				'drive-prem-key',
				'drive-prem-val',
				'drive-legacy-bumper',
				'drive-clip-1'
			])
		);
	});

	it('preserves legacy manifest-v2.json bumpers and rewrites bumper-only duplicate local-* cues during /station-assets/admit', async () => {
		const root = makeTempDir('v130-legacy-admit-');
		const out = join(root, 'out');
		mkdirSync(out, { recursive: true });
		const sourceMp4 = join(out, 'station-bumper.mp4');
		makeTinyMp4(sourceMp4, 2);
		const crypto = await import('node:crypto');
		const sourceSha256 = crypto.createHash('sha256').update(readFileSync(sourceMp4)).digest('hex');
		const dupLocalId = `local-${sourceSha256.slice(0, 16)}`;

		const catalog = {
			schema: 'aimvs-dj-sets-catalog/v2',
			programmeMedia: {
				bookends: { 'comp-01': { intro: 'bookend-intro', end: 'bookend-end' } },
				premiereIds: []
			},
			items: [
				{ id: 'bookend-intro', path: join(out, 'intro.mp4'), kind: 'bumper', durationSeconds: 5 },
				{ id: 'bookend-end', path: join(out, 'end.mp4'), kind: 'bumper', durationSeconds: 5 },
				{ id: 'clip-1', path: join(out, 'c1.mp4'), kind: 'clip', durationSeconds: 60 },
				{ id: 'clip-2', path: join(out, 'c2.mp4'), kind: 'clip', durationSeconds: 60 },
				{ id: 'other-bumper', path: join(out, 'ob.mp4'), kind: 'bumper', durationSeconds: 8 },
				{ id: dupLocalId, path: sourceMp4, sha256: sourceSha256, kind: 'bumper', durationSeconds: 2 }
			]
		};
		const state = {
			schema: 'aimvs-dj-sets-state/v2',
			revision: 3,
			comps: [
				{
					id: 'comp-01',
					name: 'Legacy Show',
					// Notice: no `items` array, and `dupLocalId` is NOT in `clipIds` (it only appears as a bumper in manifest-v2.json!)
					clipIds: ['clip-1', 'clip-2']
				}
			]
		};
		const manifest = {
			comps: [
				{
					index: 1,
					segments: [
						{ id: 'bookend-intro', kind: 'bumper', frameCount: 150 },
						{ id: 'clip-1', kind: 'clip', frameCount: 1800 },
						{ id: dupLocalId, kind: 'bumper', frameCount: 60 },
						{ id: 'other-bumper', kind: 'bumper', frameCount: 240 },
						{ id: 'clip-2', kind: 'clip', frameCount: 1800 },
						{ id: 'bookend-end', kind: 'bumper', frameCount: 150 }
					]
				}
			]
		};
		writeFileSync(join(out, 'catalog-v2.json'), JSON.stringify(catalog, null, 2));
		writeFileSync(join(out, 'state-v2.json'), JSON.stringify(state, null, 2));
		writeFileSync(join(out, 'manifest-v2.json'), JSON.stringify(manifest, null, 2));

		const engine = createShowCompilerEngine({ out, repoRoot: process.cwd() });
		const res = await engine.handle(
			new Request('http://127.0.0.1/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: sourceMp4,
					sourceSha256,
					title: 'Station Ident'
				})
			}),
			'/station-assets/admit',
			{ MEDIA_STUDIO_ARTIFACT_ROOT: root }
		);
		expect(res.status).toBe(200);
		const body = (await res.json()) as {
			ok: boolean;
			item: { id: string };
			removedBrandedDuplicates: number;
			migratedCompilationReferences: number;
		};
		expect(body.ok).toBe(true);
		expect(body.removedBrandedDuplicates).toBe(1);
		expect(body.migratedCompilationReferences).toBe(1);

		const updatedState = JSON.parse(readFileSync(join(out, 'state-v2.json'), 'utf8'));
		expect(updatedState.comps[0].items).toEqual([
			{ id: 'clip-1', kind: 'clip' },
			{ id: body.item.id, kind: 'bumper' },
			{ id: 'other-bumper', kind: 'bumper' },
			{ id: 'clip-2', kind: 'clip' }
		]);
		expect(updatedState.comps[0].clipIds).toEqual(['clip-1', 'clip-2']);
	});

	it('blocks symlink/cache-guard bypasses on /files/, /contact-sheet, and restored offline /media?path= entries', async () => {
		const root = makeTempDir('v130-contain-');
		const out = join(root, 'out');
		const outside = makeTempDir('v130-outside-');
		// Point artifact root & source roots strictly to `root`, NOT `outside` or tmpdir escape via forbidden file
		mkdirSync(join(out, 'showrunner-cache'), { recursive: true });
		writeFileSync(join(out, 'showrunner-cache', 'cached.mp4'), 'secret-cache');
		writeFileSync(join(out, '.env'), 'SECRET=1');
		symlinkSync(join(out, 'showrunner-cache', 'cached.mp4'), join(out, 'cache-link.mp4'));

		// Contact-sheet symlink pointing to forbidden file
		const artifactRoot = join(root, 'artifacts');
		process.env.MEDIA_STUDIO_ARTIFACT_ROOT = artifactRoot;
		const keyframesRoot = catalogKeyframesDir(artifactRoot);
		mkdirSync(keyframesRoot, { recursive: true });
		const keyHash = '1'.repeat(64);
		writeFileSync(join(outside, '.env'), 'OUTSIDE_SECRET=1');
		symlinkSync(join(outside, '.env'), join(keyframesRoot, `${keyHash}.jpg`));

		// Catalog item initially offline, then restored as a symlink to a forbidden `.env`
		const offlineLink = join(out, 'restored-clip.mp4');
		writeFileSync(
			join(out, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'aimvs-dj-sets-catalog/v2',
				items: [{ id: 'clip-offline', path: offlineLink, kind: 'clip', durationSeconds: 10 }]
			})
		);
		writeFileSync(join(out, 'state-v2.json'), JSON.stringify({ schema: 'aimvs-dj-sets-state/v2', revision: 0, comps: [] }));

		const engine = createShowCompilerEngine({ out, repoRoot: process.cwd() });

		// 1. /files/ symlink into showrunner-cache & forbidden .env shape
		const resCacheLink = await engine.handle(new Request('http://127.0.0.1/files/cache-link.mp4'), '/files/cache-link.mp4');
		expect(resCacheLink.status).toBe(403);
		const resEnv = await engine.handle(new Request('http://127.0.0.1/files/.env'), '/files/.env');
		expect(resEnv.status).toBe(403);

		// 2. /contact-sheet symlink escaping keyframesRoot / forbidden shape
		const resSheet = await engine.handle(
			new Request(`http://127.0.0.1/contact-sheet?key=${keyHash}`),
			'/contact-sheet'
		);
		expect(resSheet.status).toBe(404);

		// 3. /media?path= prime catalogPaths() while offline, then restore as symlink to forbidden `.env`
		const resOffline = await engine.handle(
			new Request(`http://127.0.0.1/media?path=${encodeURIComponent(offlineLink)}`),
			'/media'
		);
		expect(resOffline.status).toBe(404);

		symlinkSync(join(outside, '.env'), offlineLink);
		const resRestoredEscape = await engine.handle(
			new Request(`http://127.0.0.1/media?path=${encodeURIComponent(offlineLink)}`),
			'/media'
		);
		expect(resRestoredEscape.status).toBe(403);
	});

	it('serializes concurrent /quick-tag catalog mutations without lost updates', async () => {
		const root = makeTempDir('v130-quicktag-');
		const out = join(root, 'out');
		mkdirSync(out, { recursive: true });
		writeFileSync(
			join(out, 'catalog-v2.json'),
			JSON.stringify({
				schema: 'aimvs-dj-sets-catalog/v2',
				items: [
					{ id: 'item-a', path: join(out, 'a.mp4'), kind: 'clip', durationSeconds: 10, tags: ['branded'] },
					{ id: 'item-b', path: join(out, 'b.mp4'), kind: 'clip', durationSeconds: 10, tags: ['branded'] }
				]
			})
		);
		writeFileSync(join(out, 'state-v2.json'), JSON.stringify({ schema: 'aimvs-dj-sets-state/v2', revision: 0, comps: [] }));

		const engine = createShowCompilerEngine({ out, repoRoot: process.cwd() });
		const [resA, resB] = await Promise.all([
			engine.handle(
				new Request('http://127.0.0.1/quick-tag', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ itemId: 'item-a', tags: ['short_film'] })
				}),
				'/quick-tag'
			),
			engine.handle(
				new Request('http://127.0.0.1/quick-tag', {
					method: 'POST',
					headers: { 'content-type': 'application/json' },
					body: JSON.stringify({ itemId: 'item-b', tags: ['bumper'] })
				}),
				'/quick-tag'
			)
		]);
		expect(resA.status).toBe(200);
		expect(resB.status).toBe(200);
		const persisted = JSON.parse(readFileSync(join(out, 'catalog-v2.json'), 'utf8'));
		expect(persisted.items.find((i: { id: string }) => i.id === 'item-a').tags).toContain('short_film');
		expect(persisted.items.find((i: { id: string }) => i.id === 'item-b').tags).toContain('bumper');
	});
});

describe('3. Studio profile-bundle auth, 413 bound, autopilot disarm, and cache invalidation', () => {
	it('enforces requireLocalControlPlane on GET & POST and returns 413 on oversize POST bodies', async () => {
		const resGetUnauth = await profileBundleGet(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/studio/profile-bundle', {
				authenticated: false
			}) as Parameters<typeof profileBundleGet>[0]
		);
		expect(resGetUnauth.status).toBe(401);

		const resPostUnauth = await profileBundlePost(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/studio/profile-bundle', {
				method: 'POST',
				authenticated: false,
				body: JSON.stringify({ action: 'export' })
			}) as Parameters<typeof profileBundlePost>[0]
		);
		expect(resPostUnauth.status).toBe(401);

		const resTooLarge = await profileBundlePost(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/studio/profile-bundle', {
				method: 'POST',
				headers: {
					'content-type': 'application/json',
					'content-length': String(33 * 1024 * 1024)
				},
				body: '{}'
			}) as Parameters<typeof profileBundlePost>[0]
		);
		expect(resTooLarge.status).toBe(413);
	});

	it('forces autopilot enabled=false and autoUploadBranded=false on import and invalidates Show Compiler caches', async () => {
		const root = makeTempDir('v130-bundle-disarm-');
		const intake = join(root, 'intake');
		const artifacts = join(root, 'artifacts');
		const compilerOut = join(artifacts, 'dj-sets-drafts-v2');
		mkdirSync(intake, { recursive: true });
		mkdirSync(compilerOut, { recursive: true });
		const runtimeEnv = {
			...process.env,
			MEDIA_STUDIO_DESKTOP_INTAKE_ROOT: intake,
			MEDIA_STUDIO_ARTIFACT_ROOT: artifacts,
			DJ_SETS_OUT: compilerOut,
			MEDIA_STUDIO_STORAGE_CONFIG_PATH: join(root, 'storage.json'),
			MEDIA_STUDIO_BRANDING_DB_PATH: join(root, 'branding.db'),
			MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH: join(root, 'session.json'),
			MEDIA_STUDIO_AGENT_OS_DIR: join(root, 'agent-os'),
			SIGNAL_DB_PATH: join(root, 'signal.sqlite'),
			MEDIA_STUDIO_DISABLE_AUTOPILOT: '1'
		};
		Object.assign(process.env, runtimeEnv);

		writeFileSync(
			join(compilerOut, 'catalog-v2.json'),
			JSON.stringify({ schema: 'aimvs-dj-sets-catalog/v2', items: [] })
		);
		writeFileSync(
			join(compilerOut, 'state-v2.json'),
			JSON.stringify({
				schema: 'aimvs-dj-sets-state/v2',
				revision: 1,
				comps: [{ id: 'comp-01', title: 'Initial Show', clipIds: [] }]
			})
		);

		const engine = getOrCreateShowCompilerEngine({ out: compilerOut, repoRoot: process.cwd() });
		const before = await engine.handle(new Request('http://127.0.0.1/state'), '/state');
		expect(before.status).toBe(200);

		const exported = exportStudioProfileBundle({ runtimeEnv });
		// Mutate payload to attempt arming autopilot and replace comp title, then recompute checksum
		exported.payload.autopilot = {
			...(exported.payload.autopilot ?? {
				enabled: true,
				intervalMinutes: 5,
				lookbackDays: 7,
				autoDownload: true,
				autoAnalyzeQc: true,
				autoDeepCatalog: true,
				autoKnowledgeGraphSync: true,
				autoResearch: true,
				autoBrand: true,
				autoUploadBranded: true,
				autoDeletePublishedWheels: true,
				localBrandedCacheLimitGb: 80,
				defaultPreset: 'collection-standard'
			}),
			enabled: true,
			autoUploadBranded: true
		};
		exported.payload.showCompiler.state = {
			schema: 'aimvs-dj-sets-state/v2',
			revision: 1,
			comps: [{ id: 'comp-01', title: 'Restored Show', clipIds: [] }]
		};
		const crypto = await import('node:crypto');
		exported.sha256 = crypto
			.createHash('sha256')
			.update(JSON.stringify(exported.payload))
			.digest('hex');

		// Restore replaces the saved lineup while retaining revision 1. The final
		// synchronous guard must observe it even after asynchronous master checks.
		const identities: boolean[] = [];
		const attach = vi.spyOn(getShowrunnerWheelPublishManager(), 'attachChannel').mockImplementation(async params => {
			identities.push(params.inputsUnchanged!());
			const report = importStudioProfileBundle(exported, { mode: 'replace', runtimeEnv });
			if (!report.ok) throw new Error('Profile restore failed');
			identities.push(params.inputsUnchanged!());
			throw Object.assign(new Error('lineup changed'), { status: 409 });
		});
		try {
			const response = await engine.handle(new Request('http://127.0.0.1/broadcast/attach-channel', {
				method: 'POST', body: JSON.stringify({
					compId: 'comp-01', channelId: 'chosen', confirmAttachment: true,
					generation: 'generation', revision: 1, broadcasterDid: 'owner'
				})
			}), '/broadcast/attach-channel');
			expect(response.status, await response.text()).toBe(409);
			expect(identities).toEqual([true, false]);
		} finally {
			attach.mockRestore();
		}
		const snap = getShowrunnerAutopilot().getSnapshot();
		expect(snap.config.enabled).toBe(false);
		expect(snap.config.autoUploadBranded).toBe(false);

		const after = await engine.handle(new Request('http://127.0.0.1/state'), '/state');
		const afterJson = (await after.json()) as { comps: Array<{ title: string }> };
		expect(afterJson.comps[0]?.title).toBe('Restored Show');
	});
});

describe('4. SIGNAL open_bundle confinement & media MIME/CSP hardening', () => {
	it('refuses symlink escapes and .app bundles in open_bundle', async () => {
		const root = makeTempDir('v130-signal-pub-');
		const outside = makeTempDir('v130-signal-out-');
		process.env.SIGNAL_WORKSPACE_ROOT = root;
		process.env.SIGNAL_DB_PATH = join(root, 'signal.sqlite');
		const pubsDir = join(root, 'publications');
		mkdirSync(pubsDir, { recursive: true });
		const outsideFile = join(outside, 'secret.txt');
		writeFileSync(outsideFile, 'nope');
		const escapeLink = join(pubsDir, 'escape-link');
		symlinkSync(outsideFile, escapeLink);
		const fakeApp = join(pubsDir, 'Evil.app');
		mkdirSync(fakeApp, { recursive: true });

		const resEscape = await signalPublishPost(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/signal/issues/1/publish', {
				method: 'POST',
				params: { number: '1' },
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'open_bundle', path: escapeLink })
			}) as Parameters<typeof signalPublishPost>[0]
		);
		expect(resEscape.status).toBe(400);

		const resApp = await signalPublishPost(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/signal/issues/1/publish', {
				method: 'POST',
				params: { number: '1' },
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ action: 'open_bundle', path: fakeApp })
			}) as Parameters<typeof signalPublishPost>[0]
		);
		expect(resApp.status).toBe(400);
	});

	it('serves allowlisted media inline with CSP/nosniff and forces attachment + octet-stream for SVG/HTML', async () => {
		const root = makeTempDir('v130-signal-media-');
		process.env.SIGNAL_WORKSPACE_ROOT = root;
		process.env.SIGNAL_DB_PATH = join(root, 'signal.sqlite');
		const { getEmbeddedSignalRuntime } = await import('../../src/lib/server/signal-runtime');
		const runtime = await getEmbeddedSignalRuntime();
		const mediaDir = join(runtime.workspaceRoot, 'media-test');
		mkdirSync(mediaDir, { recursive: true });
		const pngPath = join(mediaDir, 'safe.png');
		const svgPath = join(mediaDir, 'xss.svg');
		writeFileSync(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
		writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

		const { createOrFindTopic } = await import('@nexartis/signal-core');
		const topicRes = await createOrFindTopic(runtime.db, {
			subject: 'Test Signal Topic',
			topicKind: 'creator'
		});
		const topicId = topicRes.topic.id;
		await runtime.db
			.prepare(
				`INSERT OR REPLACE INTO research_media (id, topic_id, kind, source_url, storage_path, content_sha256, mime, byte_size, created_at)
				 VALUES (?, ?, 'image', 'https://example.com/a', ?, ?, ?, 4, datetime('now'))`
			)
			.bind('media-safe-png', topicId, 'media-test/safe.png', 'a'.repeat(64), 'image/png')
			.run();
		await runtime.db
			.prepare(
				`INSERT OR REPLACE INTO research_media (id, topic_id, kind, source_url, storage_path, content_sha256, mime, byte_size, created_at)
				 VALUES (?, ?, 'image', 'https://example.com/b', ?, ?, ?, 68, datetime('now'))`
			)
			.bind('media-xss-svg', topicId, 'media-test/xss.svg', 'b'.repeat(64), 'image/svg+xml')
			.run();

		const resPng = await signalMediaGet(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/signal/media/media-safe-png', {
				params: { id: 'media-safe-png' }
			}) as Parameters<typeof signalMediaGet>[0]
		);
		expect(resPng.status).toBe(200);
		expect(resPng.headers.get('content-type')).toBe('image/png');
		expect(resPng.headers.get('content-disposition')).toBeNull();
		expect(resPng.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
		expect(resPng.headers.get('x-content-type-options')).toBe('nosniff');

		const resSvg = await signalMediaGet(
			makeControlPlaneEvent('http://127.0.0.1:5191/api/local/signal/media/media-xss-svg', {
				params: { id: 'media-xss-svg' }
			}) as Parameters<typeof signalMediaGet>[0]
		);
		expect(resSvg.status).toBe(200);
		expect(resSvg.headers.get('content-type')).toBe('application/octet-stream');
		expect(resSvg.headers.get('content-disposition')).toBe('attachment');
		expect(resSvg.headers.get('content-security-policy')).toBe("default-src 'none'; sandbox");
		expect(resSvg.headers.get('x-content-type-options')).toBe('nosniff');
	});
});

describe('5. Downloads redirect hardening & Autopilot non-blocking getSnapshot', () => {
	it('blocks trailing-dot, *.localhost, ::, 0000::1, ::ffff:*, IPv6 zone IDs, and IPv4-compatible IPv6 redirect hosts', () => {
		expect(isDisallowedRedirectHost('localhost.')).toBe(true);
		expect(isDisallowedRedirectHost('sub.localhost')).toBe(true);
		expect(isDisallowedRedirectHost('sub.localhost.')).toBe(true);
		expect(isDisallowedRedirectHost('::')).toBe(true);
		expect(isDisallowedRedirectHost('[::]')).toBe(true);
		expect(isDisallowedRedirectHost('0000::1')).toBe(true);
		expect(isDisallowedRedirectHost('0:0:0:0:0:0:0:1')).toBe(true);
		expect(isDisallowedRedirectHost('::ffff:127.0.0.1')).toBe(true);
		expect(isDisallowedRedirectHost('::ffff:7f00:1')).toBe(true);
		expect(isDisallowedRedirectHost('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
		expect(isDisallowedRedirectHost('fe80::1%eth0')).toBe(true);
		expect(isDisallowedRedirectHost('::1%lo0')).toBe(true);
		expect(isDisallowedRedirectHost('::7f00:1')).toBe(true);
		expect(isDisallowedRedirectHost('::127.0.0.1')).toBe(true);
		expect(isDisallowedRedirectHost('::0.0.0.0')).toBe(true);
		expect(isDisallowedRedirectHost('::a00:1')).toBe(true);
		expect(isDisallowedRedirectHost('0:0:0:0:0:0:7f00:1')).toBe(true);
		expect(isDisallowedRedirectHost('0:0:0:0:0:0:127.0.0.1')).toBe(true);
		expect(isDisallowedRedirectHost('cdn.example.com')).toBe(false);
		expect(isDisallowedRedirectHost('pub-1234.r2.dev')).toBe(false);
	});

	it('blocks https -> http cross-origin redirect downgrades and cancels 3xx response bodies', async () => {
		const root = makeTempDir('v130-dl-downgrade-');
		const intakeRoot = join(root, 'intake');
		mkdirSync(intakeRoot, { recursive: true });
		const sessionPath = join(root, 'session.json');
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'op@musicvideoshow.ai',
				showrunnerDid: 'did:webvh:Qmaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:ocmeregistry.com:showrunner:main',
				showrunnerSlug: 'main',
				showrunnerName: 'Main',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				siteSlug: 'main',
				siteLabel: 'Main',
				role: 'admin',
				accessToken: `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from('{"exp":4102444800}').toString('base64url')}.`,
				refreshToken: 'ref',
				connectedAt: '2026-12-25T00:00:00.000Z',
				updatedAt: '2026-12-25T00:00:00.000Z'
			},
			sessionPath
		);

		let cancelCalled = false;
		const fetchFn = (async () => {
			const stream = new ReadableStream({
				cancel() {
					cancelCalled = true;
				}
			});
			return new Response(stream, {
				status: 302,
				headers: { location: 'http://cdn.example.com/downgraded.mp4' }
			});
		}) as unknown as typeof fetch;

		const mgr = new ShowrunnerDownloadManager({
			intakeRoot,
			sessionPath,
			fetchFn,
			maxAttempts: 1
		});
		const enqueued = mgr.enqueue([
			{
				contentDid: 'did:webvh:Qmbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:ocmeregistry.com:content:vid1',
				title: 'Downgrade Test',
				creatorName: 'Artist',
				sourceBaseUrl: 'https://musicvideoshow.ai'
			}
		]);
		expect(enqueued.ok).toBe(true);
		const jobId = enqueued.snapshot.jobs[0]!.id;

		await vi.waitFor(() => {
			const snap = mgr.getSnapshot();
			const cur = snap.jobs.find((j) => j.id === jobId);
			expect(cur?.status).toBe('failed');
			expect(cur?.errorCode).toBe('unsafe_download_redirect');
		});
		expect(cancelCalled).toBe(true);
	});

	it('getSnapshot returns immediately with default health summary without calling computeHealthSummary synchronously', () => {
		const pilot = getShowrunnerAutopilot() as unknown as {
			lastHealth: unknown;
			computeHealthSummary: () => unknown;
			getSnapshot: () => { health: { downloads: { active: number }; intake: { total: number } } | null };
		};
		const prevHealth = pilot.lastHealth;
		const spy = vi.spyOn(pilot, 'computeHealthSummary');
		try {
			pilot.lastHealth = null;
			process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT = '1';
			const snap = pilot.getSnapshot();
			expect(spy).not.toHaveBeenCalled();
			expect(snap.health).not.toBeNull();
			expect(snap.health?.downloads).toEqual({ active: 0, queued: 0, failed: 0 });
			expect(snap.health?.intake).toEqual({ total: 0, unbranded: 0, missingHandle: 0 });
		} finally {
			spy.mockRestore();
			pilot.lastHealth = prevHealth;
		}
	});
});

describe('6. Linux HW probe, VAAPI lock path, FFmpeg error classification, Sharp cache, PRAGMA foreign_keys & wordmark fallback', () => {
	it('verifies Linux hardware acceleration with R/W device access + 1-frame null-mux probe and never false-positives', async () => {
		const dir = makeTempDir('v130-hwprobe-');
		const unreadableDev = join(dir, 'renderD128');
		writeFileSync(unreadableDev, '');
		chmodSync(unreadableDev, 0o000);

		const fakeFailingFfmpeg = join(dir, 'ffmpeg-fail.sh');
		writeFileSync(fakeFailingFfmpeg, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

		const writableDev = join(dir, 'renderD129');
		writeFileSync(writableDev, '', { mode: 0o600 });

		// Unreadable device must return software
		clearLinuxHwProbeCache();
		expect(
			probeLinuxHardwareAccelerationSync({
				ffmpegPath: fakeFailingFfmpeg,
				encodersOutput: ' V..... h264_vaapi  VAAPI H.264\n V..... h264_nvenc  NVENC H.264\n',
				vaapiDevice: unreadableDev,
				nvidiaDevice: unreadableDev
			})
		).toBe('software');

		// Writable device but failing 1-frame ffmpeg null-mux probe must return software (Asahi/Mesa safety)
		clearLinuxHwProbeCache();
		expect(
			await probeLinuxHardwareAccelerationAsync({
				ffmpegPath: fakeFailingFfmpeg,
				encodersOutput: ' V..... h264_vaapi  VAAPI H.264\n',
				vaapiDevice: writableDev,
				nvidiaDevice: unreadableDev
			})
		).toBe('software');

		// Writable device + passing 1-frame ffmpeg null-mux probe reports vaapi
		const fakePassingFfmpeg = join(dir, 'ffmpeg-ok.sh');
		writeFileSync(fakePassingFfmpeg, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
		clearLinuxHwProbeCache();
		expect(
			probeLinuxHardwareAccelerationSync({
				ffmpegPath: fakePassingFfmpeg,
				encodersOutput: ' V..... h264_vaapi  VAAPI H.264\n',
				vaapiDevice: writableDev,
				nvidiaDevice: unreadableDev
			})
		).toBe('vaapi');
	});

	it('places VAAPI encode lock under XDG_RUNTIME_DIR or MEDIA_STUDIO_LOCAL_STATE_ROOT and never /tmp', () => {
		const dir = makeTempDir('v130-vaapi-lock-');
		const xdg = join(dir, 'xdg-run');
		const stateRoot = join(dir, 'state-root');

		const fromXdg = resolveVaapiLockPath({ XDG_RUNTIME_DIR: xdg, MEDIA_STUDIO_LOCAL_STATE_ROOT: stateRoot });
		expect(fromXdg).toBe(join(xdg, 'showrunner-media-studio-vaapi-encode.lock'));
		expect(existsSync(xdg)).toBe(true);

		const fromState = resolveVaapiLockPath({ MEDIA_STUDIO_LOCAL_STATE_ROOT: stateRoot });
		expect(fromState).toBe(join(stateRoot, 'showrunner-media-studio-vaapi-encode.lock'));
		expect(existsSync(stateRoot)).toBe(true);
		expect(resolve(fromState).startsWith('/tmp/showrunner-media-studio-vaapi-encode.lock')).toBe(false);
	});

	it('classifies Linux VAAPI/NVENC hardware failures as transient in resilience.ts', () => {
		for (const msg of [
			'Cannot open the hardware device /dev/dri/renderD128',
			'No VA display found for device /dev/dri/renderD128',
			'Failed to initialise VAAPI connection: -1 (unknown libva error)',
			'Cannot load libcuda.so.1',
			'Error while opening encoder h264_nvenc: nvenc initialization failed'
		]) {
			const info = classifyFfmpegError(msg, 1);
			expect(info.disposition).toBe('transient');
			expect(info.code).toBe('encoder_hardware_failed');
		}
	});

	it('bounds sharp cache memory & items', () => {
		const cache = sharp.cache();
		expect(cache.memory.max).toBeLessThanOrEqual(64);
		expect(cache.items.max).toBeLessThanOrEqual(50);
	});

	it('resolves wordmark fallback under build/client/assets/soundroom/wordmark.png and enforces PRAGMA foreign_keys = ON', async () => {
		const root = makeTempDir('v130-wordmark-');
		const runtimeRoot = join(root, 'runtime');
		const builtWordmark = join(runtimeRoot, 'build', 'client', 'assets', 'soundroom', 'wordmark.png');
		mkdirSync(join(runtimeRoot, 'build', 'client', 'assets', 'soundroom'), { recursive: true });
		writeFileSync(builtWordmark, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));

		const { SOUNDROOM_SHOWRUNNER_HOST } = await import('../../src/lib/showrunner/canonical-hosts');
		const sessionPath = join(root, 'session.json');
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'op@soundroom.ai',
				showrunnerDid: 'did:webvh:Qmaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:ocmeregistry.com:showrunner:soundroom',
				siteDid: 'did:webvh:Qmbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb:ocmeregistry.com:site:soundroom',
				showrunnerSlug: 'soundroom',
				showrunnerName: 'Soundroom',
				showrunnerBaseUrl: `https://${SOUNDROOM_SHOWRUNNER_HOST}`,
				siteSlug: 'soundroom',
				siteLabel: 'Soundroom',
				role: 'admin',
				accessToken: 'tok',
				refreshToken: 'ref',
				connectedAt: '2026-12-25T00:00:00.000Z',
				updatedAt: '2026-12-25T00:00:00.000Z'
			},
			sessionPath
		);
		const dbPath = join(root, 'branding-reviews.db');
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
		process.env.MEDIA_STUDIO_RUNTIME_ROOT = runtimeRoot;
		process.env.MEDIA_STUDIO_DESKTOP_INTAKE_ROOT = join(root, 'intake');
		process.env.MEDIA_STUDIO_BRANDING_DB_PATH = dbPath;
		delete process.env.SHOWRUNNER_WATERMARK_LOGO_PATH;

		const {
			isCasDatabaseForeignKeysEnabled,
			resolveWordmarkLogoPath
		} = await import('../../src/lib/server/branding-service');
		const {
			isAttributionDatabaseForeignKeysEnabled,
			upsertCreatorAttribution,
			listCreatorAttributions
		} = await import('../../src/lib/server/creator-attributions');

		// Exercises real branding-service wordmark resolution: falls back to build/client when static/ is absent
		expect(resolveWordmarkLogoPath(process.env)).toBe(builtWordmark);

		// Verify PRAGMA foreign_keys = ON on real DB handles opened by both branding-service & creator-attributions
		expect(isCasDatabaseForeignKeysEnabled()).toBe(true);
		upsertCreatorAttribution({ displayName: 'Test Creator', handle: 'X: @testcreator' }, dbPath);
		expect(listCreatorAttributions(dbPath)).toHaveLength(1);
		expect(isAttributionDatabaseForeignKeysEnabled(dbPath)).toEqual({
			readOnly: true,
			readWrite: true
		});
	});
});
