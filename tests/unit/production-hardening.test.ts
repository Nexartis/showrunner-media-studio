// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { auditProgramming, compileProgram, type Program, type ProgramMedia } from '../../scripts/dj-sets-program.mts';
import {
	analyzeMediaIntelligence,
	CONTEXTUAL_INTELLIGENCE_SCHEMA,
	intelligenceCachePath,
	readCachedMediaIntelligence
} from '../../src/lib/server/analysis/contextual-intelligence';
import { fetchUnifiedMultiSourceCatalog } from '../../src/lib/server/multi-source-catalog';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine';
import { ShowrunnerAutopilot } from '../../src/lib/server/showrunner-autopilot';
import { fetchLiveShowrunnerCommand } from '../../src/lib/server/showrunner-live';
import {
	getShowrunnerWheelPublishManager,
	invalidateBroadcastStateCache
} from '../../src/lib/server/showrunner-wheel-publish';
import {
	getShowrunnerDownloadManager,
	ShowrunnerDownloadManager
} from '../../src/lib/server/showrunner-downloads';
import { sanitizeSmbUrl } from '../../src/lib/server/storage-locations';
import {
	invalidateWorkingStorageCache,
	workingStorageAvailable,
	workingStorageAvailableCached
} from '../../src/lib/server/working-storage';

function makeTinyMp4(targetPath: string, color = 'black'): string {
	execFileSync(
		'ffmpeg',
		[
			'-y',
			'-f',
			'lavfi',
			'-i',
			`color=c=${color}:s=320x180:d=1`,
			'-f',
			'lavfi',
			'-i',
			'anullsrc=r=48000:cl=stereo',
			'-t',
			'1',
			'-c:v',
			'libx264',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-movflags',
			'+faststart',
			targetPath
		],
		{ stdio: 'pipe' }
	);
	return createHash('sha256').update(readFileSync(targetPath)).digest('hex');
}

describe('Production hardening & latency optimizations', () => {
	let workDir: string;

	beforeEach(() => {
		workDir = mkdtempSync(join(tmpdir(), 'aimvs-hardening-'));
		invalidateBroadcastStateCache();
		invalidateWorkingStorageCache();
	});

	afterEach(() => {
		vi.unstubAllEnvs();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		invalidateBroadcastStateCache();
		invalidateWorkingStorageCache();
		rmSync(workDir, { recursive: true, force: true });
	});

	it('annotates offline drive items in /catalog and safely prunes only unreferenced drive-* entries', async () => {
		const outDir = join(workDir, 'compiler-out');
		mkdirSync(outDir, { recursive: true });
		const liveMp4 = join(outDir, 'live-video.mp4');
		writeFileSync(liveMp4, Buffer.from('fake-mp4-bytes'));

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-catalog/v2',
					items: [
						{
							id: 'local-live-1',
							kind: 'clip',
							title: 'Live Track',
							name: 'Live Track',
							path: liveMp4,
							durationSeconds: 180
						},
						{
							id: 'sr-cloud-1',
							kind: 'clip',
							title: 'Cloud Hydratable Track',
							name: 'Cloud Hydratable Track',
							path: join(outDir, 'missing-local-but-cloud.mp4'),
							cloudKey: 'did:webvh:Qmfake:did.ocmeregistry.com:content:cloud1',
							contentDid: 'did:webvh:Qmfake:did.ocmeregistry.com:content:cloud1',
							durationSeconds: 200
						},
						{
							id: 'drive-dead-unreferenced',
							kind: 'clip',
							title: 'Unmounted Drive Ghost',
							name: 'Unmounted Drive Ghost',
							path: '/Volumes/OfflineBackupDrive999/ghost.mp4',
							durationSeconds: 150
						},
						{
							id: 'drive-dead-referenced',
							kind: 'clip',
							title: 'Referenced Offline Clip',
							name: 'Referenced Offline Clip',
							path: '/Volumes/OfflineBackupDrive999/referenced.mp4',
							durationSeconds: 150
						}
					]
				},
				null,
				2
			)
		);
		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-state/v1',
					revision: 1,
					updatedAt: new Date().toISOString(),
					comps: [
						{
							id: 'comp-01',
							name: 'Wheel 1',
							title: 'Wheel 1',
							clipIds: ['local-live-1', 'drive-dead-referenced'],
							items: [
								{ id: 'local-live-1', kind: 'clip' },
								{ id: 'drive-dead-referenced', kind: 'clip' }
							]
						}
					]
				},
				null,
				2
			)
		);

		const engine = createShowCompilerEngine({
			out: outDir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		const catRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/catalog'),
			'catalog'
		);
		expect(catRes.status).toBe(200);
		const catBody = (await catRes.json()) as {
			items: Array<{
				id: string;
				playable?: boolean;
				availability?: string;
				offlineVolume?: string | null;
			}>;
			offlineCount?: number;
			offlineVolumes?: string[];
		};
		expect(catBody.offlineCount).toBe(2);
		expect(catBody.offlineVolumes).toContain('OfflineBackupDrive999');

		const byId = new Map(catBody.items.map((i) => [i.id, i]));
		expect(byId.get('local-live-1')).toMatchObject({ playable: true, availability: 'local' });
		expect(byId.get('sr-cloud-1')).toMatchObject({ playable: true, availability: 'cloud' });
		expect(byId.get('drive-dead-unreferenced')).toMatchObject({
			playable: false,
			availability: 'offline_drive',
			offlineVolume: 'OfflineBackupDrive999'
		});

		const pruneRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/catalog/prune-offline', {
				method: 'POST'
			}),
			'catalog/prune-offline'
		);
		expect(pruneRes.status).toBe(200);
		const pruneBody = (await pruneRes.json()) as {
			ok: boolean;
			prunedCount: number;
			skippedReferencedCount: number;
			remainingCount: number;
		};
		expect(pruneBody).toMatchObject({
			ok: true,
			prunedCount: 1,
			skippedReferencedCount: 1,
			remainingCount: 3
		});

		const persisted = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: Array<{ id: string }>;
		};
		const remainingIds = persisted.items.map((i) => i.id);
		expect(remainingIds).not.toContain('drive-dead-unreferenced');
		expect(remainingIds).toContain('drive-dead-referenced');
		expect(remainingIds).toContain('local-live-1');
		expect(remainingIds).toContain('sr-cloud-1');
	});

	it('admits an unbranded station bumper cleanly without writing a sidecar and removes branded local-* duplicates', async () => {
		const outDir = join(workDir, 'compiler-assets');
		mkdirSync(outDir, { recursive: true });
		vi.stubEnv('MEDIA_STUDIO_MEDIA_ROOTS', workDir);
		const rawMp4 = join(workDir, 'HolidaySpecial_Opening_Bumper.mp4');
		const sha256 = makeTinyMp4(rawMp4);

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-catalog/v2',
					items: [
						{
							id: 'local-branded-dup',
							kind: 'bumper',
							title: 'HolidaySpecial Opening Bumper (Branded)',
							name: 'HolidaySpecial Opening Bumper (Branded)',
							path: join(workDir, 'branded-copy.mp4'),
							originalSha256: sha256,
							durationSeconds: 1
						}
					]
				},
				null,
				2
			)
		);

		const engine = createShowCompilerEngine({
			out: outDir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		const admitRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: rawMp4,
					title: 'HolidaySpecial Opening Bumper',
					sourceSha256: sha256
				})
			}),
			'station-assets/admit'
		);
		expect(admitRes.status).toBe(200);
		const body = (await admitRes.json()) as {
			ok: boolean;
			item: { id: string; kind: string; path: string; sha256: string; title: string };
			removedBrandedDuplicates: number;
		};
		expect(body.ok).toBe(true);
		expect(body.item.id).toBe(`station-${sha256.slice(0, 16)}`);
		expect(body.item.kind).toBe('bumper');
		expect(body.item.sha256).toBe(sha256);
		expect(body.removedBrandedDuplicates).toBe(1);
		expect(existsSync(body.item.path)).toBe(true);
		// Must NOT write a JSON sidecar beside the unbranded asset
		expect(existsSync(body.item.path.replace(/\.mp4$/u, '.json'))).toBe(false);

		const persisted = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: Array<{ id: string }>;
		};
		expect(persisted.items.map((i) => i.id)).toEqual([`station-${sha256.slice(0, 16)}`]);
	});

	it('enforces media-root containment and video extension allowlist on /station-assets/admit and sanitizes SMB URLs', async () => {
		const outDir = join(workDir, 'compiler-boundary');
		const forbiddenDir = join(workDir, '.ssh');
		mkdirSync(outDir, { recursive: true });
		mkdirSync(forbiddenDir, { recursive: true });
		const forbiddenMp4 = join(forbiddenDir, 'outside.mp4');
		const forbiddenSha = makeTinyMp4(forbiddenMp4);
		const badExtFile = join(outDir, 'not-a-video.txt');
		writeFileSync(badExtFile, 'secret text');
		const badExtSha = createHash('sha256').update('secret text').digest('hex');

		const engine = createShowCompilerEngine({
			out: outDir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		// A path inside a forbidden credential segment or outside media roots (like /etc/hosts) must be rejected
		const outsideRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: forbiddenMp4,
					title: 'Outside Escape Attempt',
					sourceSha256: forbiddenSha
				})
			}),
			'station-assets/admit'
		);
		expect(outsideRes.status).toBe(403);
		expect((await outsideRes.json()) as { error: string }).toMatchObject({
			error: 'station_asset_outside_media_roots'
		});

		const etcRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: '/etc/hosts',
					title: 'Host Escape Attempt',
					sourceSha256: 'a'.repeat(64)
				})
			}),
			'station-assets/admit'
		);
		expect(etcRes.status).toBe(403);
		expect((await etcRes.json()) as { error: string }).toMatchObject({
			error: 'station_asset_outside_media_roots'
		});

		const badExtRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: badExtFile,
					title: 'Text File Attempt',
					sourceSha256: badExtSha
				})
			}),
			'station-assets/admit'
		);
		expect(badExtRes.status).toBe(422);
		expect((await badExtRes.json()) as { error: string }).toMatchObject({
			error: 'station_asset_unsupported_type'
		});

		expect(sanitizeSmbUrl('smb://user:secret@nas.local/Share')).toBe('smb://user@nas.local/Share');
		expect(sanitizeSmbUrl('smb://nas.local/Share\r\ninjected')).toBeNull();
		expect(sanitizeSmbUrl('smb://nas.local/Share\u0000null')).toBeNull();
	});

	it('reconciles 502 / unconfirmed channel attach via read-only /airings and supports non-blocking status polls', async () => {
		const outDir = join(workDir, 'broadcast-reconcile');
		mkdirSync(outDir, { recursive: true });
		const sessionPath = join(workDir, 'desktop-session.json');
		vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', sessionPath);
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');

		writeFileSync(
			sessionPath,
			JSON.stringify({
				schemaVersion: 1,
				plane: 'prod',
				email: 'operator@nexartis.com',
				accessToken: 'jwt-valid-token',
				refreshToken: 'refresh-token',
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				showrunnerName: 'Music Video Show',
				showrunnerSlug: 'musicvideoshow',
				showrunnerDid: 'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:showrunner:aimvs',
				siteDid: 'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:site:aimvs',
				connectedAt: new Date().toISOString()
			})
		);

		const playlistDid =
			'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:playlist:holiday-w1';
		const broadcastDid =
			'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:broadcast:holiday-w1-live';
		const channelId = 'channel-aimvs-1';

		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify(
				{
					schema: 'aimvs-broadcast-publish-state/v1',
					updatedAt: new Date().toISOString(),
					records: {
						'comp-67': {
							compId: 'comp-67',
							title: 'Holiday Special W1',
							planDigest: 'digest-w1',
							masterSha256: 'a'.repeat(64),
							masterPath: join(outDir, 'comp-67.mp4'),
							phase: 'ready_for_broadcast',
							percent: 100,
							message: 'HLS ready',
							error: null,
							playlistId: playlistDid,
							playlistDid,
							wheelContentDid: 'did:webvh:Qmwh:did.ocmeregistry.com:content:w1',
							wheelMediaDid: null,
							wheelStorageKey: 'wheels/w1.mp4',
							hlsStatus: 'ready',
							hlsPercent: 100,
							hlsStageLabel: 'Complete',
							hlsEtaLabel: null,
							channelId,
							channelName: 'The AI Music and Video Channel',
							channelAttachStatus: 'failed',
							showrunnerBaseUrl: 'https://musicvideoshow.ai',
							startedAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
							completedAt: new Date().toISOString()
						}
					}
				},
				null,
				2
			)
		);

		let airingsCalls = 0;
		const mockFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				return new Response(
					JSON.stringify({
						success: false,
						code: 'broadcast_receipt_unconfirmed',
						error: 'Upstream 502 while verifying broadcast receipt'
					}),
					{ status: 502, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/airings')) {
				airingsCalls += 1;
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							playlistDid,
							summary: { publicationState: 'published' },
							records: [{ playlistDid, channelId, broadcastDid }]
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ success: false }), { status: 404 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const reconciled = await mgr.attachChannel({
			outDir,
			compId: 'comp-67',
			channelId,
			channelName: 'The AI Music and Video Channel',
			fetchFn: mockFetch
		});

		expect(airingsCalls).toBe(1);
		expect(reconciled.phase).toBe('published_to_broadcaster');
		expect(reconciled.channelAttachStatus).toBe('published');
		expect(reconciled.broadcastDid).toBe(broadcastDid);
		expect(reconciled.error).toBeNull();
	});

	it('pauses queued downloads when foregroundDeferred is set and resumes when cleared', () => {
		const intakeDir = join(workDir, 'intake');
		mkdirSync(intakeDir, { recursive: true });
		const mgr = new ShowrunnerDownloadManager({
			intakeRoot: intakeDir,
			autoResumeOnStartup: false
		});
		expect(mgr.isForegroundDeferred()).toBe(false);
		mgr.setForegroundDeferred(true);
		expect(mgr.isForegroundDeferred()).toBe(true);
		mgr.setForegroundDeferred(false);
		expect(mgr.isForegroundDeferred()).toBe(false);
	});

	it('caches positive workingStorageAvailableCached results when no custom working storage is pinned', async () => {
		vi.stubEnv('MEDIA_STUDIO_WORKING_STORAGE', '');
		expect(await workingStorageAvailable()).toBe(true);
		expect(await workingStorageAvailableCached(6_000)).toBe(true);
	});

	it('confirms healed playlistDid in 200 OK add-to-channel replies and reconciles retryable attach failures in background', async () => {
		const outDir = join(workDir, 'broadcast-healed-did');
		mkdirSync(outDir, { recursive: true });
		const sessionPath = join(workDir, 'desktop-session.json');
		vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', sessionPath);
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');

		writeFileSync(
			sessionPath,
			JSON.stringify({
				schemaVersion: 1,
				plane: 'prod',
				email: 'operator@nexartis.com',
				accessToken: 'jwt-valid-token',
				refreshToken: 'refresh-token',
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				showrunnerName: 'Music Video Show',
				showrunnerSlug: 'musicvideoshow',
				showrunnerDid:
					'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:showrunner:aimvs',
				siteDid:
					'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:site:aimvs',
				connectedAt: new Date().toISOString()
			})
		);

		const playlistDid =
			'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:playlist:healed-1';
		const broadcastDid =
			'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:broadcast:healed-live-1';
		const channelId = 'channel-aimvs-1';

		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify(
				{
					schema: 'aimvs-broadcast-publish-state/v1',
					updatedAt: new Date().toISOString(),
					records: {
						'comp-70': {
							compId: 'comp-70',
							title: 'Healed Playlist DID Test',
							planDigest: 'digest-70',
							masterSha256: 'b'.repeat(64),
							masterPath: join(outDir, 'comp-70.mp4'),
							phase: 'ready_for_broadcast',
							percent: 100,
							message: 'HLS ready',
							error: null,
							playlistId: 'legacy-uuid-playlist-70',
							playlistDid,
							wheelContentDid:
								'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:content:w70',
							wheelMediaDid: null,
							wheelStorageKey: 'wheels/w70.mp4',
							hlsStatus: 'ready',
							hlsPercent: 100,
							hlsStageLabel: 'Complete',
							hlsEtaLabel: null,
							channelId,
							channelName: 'The AI Music and Video Channel',
							channelAttachStatus: 'none',
							showrunnerBaseUrl: 'https://musicvideoshow.ai',
							startedAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
							completedAt: new Date().toISOString()
						},
						'comp-71': {
							compId: 'comp-71',
							title: 'Background Reconcile Test',
							planDigest: 'digest-71',
							masterSha256: 'c'.repeat(64),
							masterPath: join(outDir, 'comp-71.mp4'),
							phase: 'ready_for_broadcast',
							percent: 100,
							message: 'HLS ready, attach failed',
							error: 'Reconcile pending receipt',
							playlistId: playlistDid,
							playlistDid,
							wheelContentDid:
								'did:webvh:QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1:did.ocmeregistry.com:content:w71',
							wheelMediaDid: null,
							wheelStorageKey: 'wheels/w71.mp4',
							hlsStatus: 'ready',
							hlsPercent: 100,
							hlsStageLabel: 'Complete',
							hlsEtaLabel: null,
							channelId,
							channelName: 'The AI Music and Video Channel',
							channelAttachStatus: 'failed',
							channelAttachRetryable: true,
							channelAttachRetryMode: 'reconcile_only',
							channelAttachAttempts: 1,
							channelAttachNextRetryAt: new Date(Date.now() - 1_000).toISOString(),
							showrunnerBaseUrl: 'https://musicvideoshow.ai',
							startedAt: new Date().toISOString(),
							updatedAt: new Date().toISOString(),
							completedAt: new Date().toISOString()
						}
					}
				},
				null,
				2
			)
		);

		let addPostCalls = 0;
		const mockFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				addPostCalls += 1;
				return new Response(
					JSON.stringify({
						success: true,
						deferred: false,
						data: {
							playlistId: playlistDid, // Healed DID instead of legacy UUID!
							channelId,
							broadcast: { id: broadcastDid, broadcastDid, channelId }
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/airings')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							playlistDid,
							summary: { publicationState: 'published' },
							records: [{ playlistDid, channelId, broadcastDid }]
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ success: false }), { status: 404 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const attached = await mgr.attachChannel({
			outDir,
			compId: 'comp-70',
			channelId,
			channelName: 'The AI Music and Video Channel',
			fetchFn: mockFetch
		});
		expect(attached.phase).toBe('published_to_broadcaster');
		expect(attached.channelAttachStatus).toBe('published');
		expect(attached.broadcastDid).toBe(broadcastDid);
		expect(addPostCalls).toBe(1);

		// Background poll reconciles comp-71 via read-only /airings WITHOUT posting add-to-channel!
		const status = await mgr.getStatus(outDir, 'comp-71', {
			pollRemoteHls: true,
			fetchFn: mockFetch
		});
		expect(addPostCalls).toBe(1);
		expect(status['comp-71']?.phase).toBe('published_to_broadcaster');
		expect(status['comp-71']?.channelAttachStatus).toBe('published');
		expect(status['comp-71']?.broadcastDid).toBe(broadcastDid);
	});

	it('enforces media containment on /station-assets/admit and rejects out-of-boundary, symlink-escape, forbidden, and relative paths', async () => {
		const outDir = join(workDir, 'compiler-boundary');
		mkdirSync(outDir, { recursive: true });
		const engine = createShowCompilerEngine({
			out: outDir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		const repoFile = join(process.cwd(), 'package.json');
		const repoSha = createHash('sha256').update(readFileSync(repoFile)).digest('hex');

		// 1. Out-of-boundary existing file in repo root
		const resOutside = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: repoFile,
					title: 'Repo Escape',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resOutside.status).toBe(403);
		const outsideBody = await resOutside.json();
		expect(outsideBody).toEqual({
			ok: false,
			error: 'station_asset_outside_media_roots',
			message: 'Source file is outside the configured media boundary.'
		});

		// 2. Non-existent file outside boundary must return IDENTICAL 403 payload (zero existence oracle)
		const resOutsideMissing = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: '/etc/nonexistent-aimvs-boundary-probe.mp4',
					title: 'Missing Outside',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resOutsideMissing.status).toBe(403);
		expect(await resOutsideMissing.json()).toEqual(outsideBody);

		// 3. Symlink inside allowed tmpdir pointing outside media roots
		const escapeLink = join(workDir, 'escape-link.mp4');
		symlinkSync(repoFile, escapeLink);
		const resSymlink = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: escapeLink,
					title: 'Symlink Escape',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resSymlink.status).toBe(403);
		expect(await resSymlink.json()).toEqual(outsideBody);

		// 3b. Non-existent file beneath a symlinked directory escaping outside roots must return 403 (not 404)
		const escapeDir = join(workDir, 'escape-dir');
		symlinkSync(process.cwd(), escapeDir);
		const resSymlinkDirMissing = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: join(escapeDir, 'does-not-exist-in-repo.mp4'),
					title: 'Symlink Dir Missing',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resSymlinkDirMissing.status).toBe(403);
		expect(await resSymlinkDirMissing.json()).toEqual(outsideBody);

		// 4. Forbidden filename (.env) inside allowed tmpdir — both missing and existing must return 403 (no oracle)
		const envFile = join(workDir, '.env');
		const resMissingEnv = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: envFile,
					title: 'Missing Env File',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resMissingEnv.status).toBe(403);
		expect(await resMissingEnv.json()).toEqual(outsideBody);

		writeFileSync(envFile, 'SECRET=1\n');
		const envSha = createHash('sha256').update(readFileSync(envFile)).digest('hex');
		const resEnv = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: envFile,
					title: 'Env File',
					sourceSha256: envSha
				})
			}),
			'station-assets/admit'
		);
		expect(resEnv.status).toBe(403);
		expect(await resEnv.json()).toEqual(outsideBody);

		// 4b. Legitimate non-existent video file inside allowed root still returns 404
		const resInsideMissing = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: join(workDir, 'legitimate-missing-video.mp4'),
					title: 'Missing Inside',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resInsideMissing.status).toBe(404);
		expect(await resInsideMissing.json()).toEqual({
			ok: false,
			error: 'station_asset_source_missing'
		});

		// 5. Relative path
		const resRelative = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: './package.json',
					title: 'Relative Escape',
					sourceSha256: repoSha
				})
			}),
			'station-assets/admit'
		);
		expect(resRelative.status).toBe(403);
		expect(existsSync(join(outDir, 'showrunner-assets'))).toBe(false);
	});

	it('migrates compilation items, clipIds, bookends, premiereChoices, and programmeMedia when removing branded local-* duplicates so auditProgramming stays clean', async () => {
		const outDir = join(workDir, 'compiler-migrate');
		mkdirSync(outDir, { recursive: true });
		const rawMp4 = join(workDir, 'Station_Ident_Bumper.mp4');
		const sha256 = makeTinyMp4(rawMp4, 'black');
		const keepClipMp4 = join(workDir, 'Keep_Music_Video.mp4');
		const keepClipSha = makeTinyMp4(keepClipMp4, 'blue');
		const endCapMp4 = join(workDir, 'End_Cap.mp4');
		const endCapSha = makeTinyMp4(endCapMp4, 'red');
		const dupId = 'local-branded-dup-ref';
		const stationId = `station-${sha256.slice(0, 16)}`;

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-catalog/v2',
					programmeMedia: {
						bookends: {
							'comp-01': { intro: dupId, end: 'station-endcap' }
						},
						premiereIds: [dupId]
					},
					items: [
						{
							id: dupId,
							kind: 'clip',
							title: 'Station Ident (Branded)',
							name: 'Station Ident (Branded)',
							path: join(workDir, 'branded-ident.mp4'),
							originalSha256: sha256,
							sha256,
							durationSeconds: 1
						},
						{
							id: 'local-keep-clip',
							kind: 'clip',
							title: 'Keep Music Video',
							name: 'Keep Music Video',
							path: keepClipMp4,
							sha256: keepClipSha,
							durationSeconds: 1
						},
						{
							id: 'station-endcap',
							kind: 'bumper',
							title: 'End Cap',
							name: 'End Cap',
							path: endCapMp4,
							sha256: endCapSha,
							durationSeconds: 1
						}
					]
				},
				null,
				2
			)
		);

		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-state/v1',
					revision: 3,
					updatedAt: new Date().toISOString(),
					comps: [
						{
							id: 'comp-01',
							name: 'Wheel 1',
							title: 'Wheel 1',
							clipIds: [dupId, 'local-keep-clip'],
							items: [
								{ id: dupId, kind: 'clip' },
								{ id: 'local-keep-clip', kind: 'clip' },
								{ id: dupId, kind: 'bumper', role: 'premiere' }
							],
							bookends: { intro: dupId, end: 'station-endcap' },
							premiereChoices: {
								[dupId]: dupId,
								'local-keep-clip': dupId
							}
						},
						{
							id: 'comp-02',
							name: 'Wheel 2',
							title: 'Wheel 2',
							clipIds: [dupId, 'local-keep-clip'],
							bookends: { intro: null, end: dupId }
						}
					]
				},
				null,
				2
			)
		);

		const engine = createShowCompilerEngine({
			out: outDir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});

		const admitRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: rawMp4,
					title: 'Station Ident Bumper',
					sourceSha256: sha256
				})
			}),
			'station-assets/admit'
		);
		expect(admitRes.status).toBe(200);
		const body = (await admitRes.json()) as {
			ok: boolean;
			removedBrandedDuplicates: number;
			migratedCompilationReferences: number;
		};
		expect(body.ok).toBe(true);
		expect(body.removedBrandedDuplicates).toBe(1);
		expect(body.migratedCompilationReferences).toBeGreaterThanOrEqual(6);

		const catalog = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: ProgramMedia[];
			programmeMedia?: {
				bookends: Record<string, { intro: string; end: string }>;
				premiereIds: string[];
			};
		};
		const state = JSON.parse(readFileSync(join(outDir, 'state-v2.json'), 'utf8')) as {
			revision: number;
			comps: Program[];
		};

		expect(catalog.items.some((it) => it.id === dupId)).toBe(false);
		expect(catalog.items.some((it) => it.id === stationId)).toBe(true);
		expect(catalog.programmeMedia?.bookends['comp-01']?.intro).toBe(stationId);
		expect(catalog.programmeMedia?.premiereIds).toEqual([stationId]);

		expect(state.revision).toBe(4);
		const comp1 = state.comps.find((c) => c.id === 'comp-01')!;
		expect(comp1.clipIds).toEqual(['local-keep-clip']);
		expect(comp1.items).toEqual([
			{ id: stationId, kind: 'bumper' },
			{ id: 'local-keep-clip', kind: 'clip' },
			{ id: stationId, kind: 'bumper', role: 'premiere' }
		]);
		expect(comp1.bookends).toEqual({ intro: stationId, end: 'station-endcap' });
		expect(comp1.premiereChoices).toEqual({ 'local-keep-clip': stationId });

		const comp2 = state.comps.find((c) => c.id === 'comp-02')!;
		expect(comp2.clipIds).toEqual(['local-keep-clip']);
		expect(comp2.items).toEqual([
			{ id: stationId, kind: 'bumper' },
			{ id: 'local-keep-clip', kind: 'clip' }
		]);
		expect(comp2.bookends).toEqual({ intro: null, end: stationId });

		const inputs = { catalog, manifest: null, metadata: null };
		const plans = state.comps.map((comp) => ({
			compId: comp.id,
			plan: compileProgram(comp, inputs),
			draft: comp
		}));
		const audit = auditProgramming(plans, inputs);
		expect(audit.ok).toBe(true);
		expect(audit.issues.filter((i) => i.code === 'source_missing')).toEqual([]);
	});

	it('preserves referenced local-* duplicates on implicit rotateBumpers compilations (with or without items) so compileProgram never empties or fails', async () => {
		const outDir = join(workDir, 'compiler-rotate-preserve');
		mkdirSync(outDir, { recursive: true });
		const rawMp4 = join(workDir, 'Rotate_Source.mp4');
		const sha256 = makeTinyMp4(rawMp4, 'green');
		const dupId = 'local-rotate-dup';
		const stationId = `station-${sha256.slice(0, 16)}`;

		writeFileSync(
			join(outDir, 'catalog-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-catalog/v2',
					items: [
						{
							id: dupId,
							kind: 'clip',
							title: 'Rotate Source (Branded)',
							name: 'Rotate Source (Branded)',
							path: rawMp4,
							originalSha256: sha256,
							sha256,
							durationSeconds: 1
						}
					]
				},
				null,
				2
			)
		);
		writeFileSync(
			join(outDir, 'state-v2.json'),
			JSON.stringify(
				{
					schema: 'aimvs-dj-sets-state/v1',
					revision: 1,
					updatedAt: new Date().toISOString(),
					comps: [
						{
							id: 'comp-01',
							name: 'Rotate With Items',
							title: 'Rotate With Items',
							rotateBumpers: true,
							clipIds: [dupId],
							items: [{ id: dupId, kind: 'clip' }]
						},
						{
							id: 'comp-02',
							name: 'Rotate ClipIds Only',
							title: 'Rotate ClipIds Only',
							rotateBumpers: true,
							clipIds: [dupId]
						}
					]
				},
				null,
				2
			)
		);

		const engine = createShowCompilerEngine({
			out: outDir,
			repoRoot: process.cwd(),
			baseApiPath: '/api/local/show-compiler'
		});
		const admitRes = await engine.handle(
			new Request('http://127.0.0.1/api/local/show-compiler/station-assets/admit', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					sourcePath: rawMp4,
					title: 'Rotate Source Bumper',
					sourceSha256: sha256
				})
			}),
			'station-assets/admit'
		);
		expect(admitRes.status).toBe(200);
		const body = (await admitRes.json()) as {
			ok: boolean;
			removedBrandedDuplicates: number;
			preservedReferencedDuplicates: number;
		};
		expect(body).toMatchObject({
			ok: true,
			removedBrandedDuplicates: 0,
			preservedReferencedDuplicates: 1
		});

		const catalog = JSON.parse(readFileSync(join(outDir, 'catalog-v2.json'), 'utf8')) as {
			items: ProgramMedia[];
		};
		const state = JSON.parse(readFileSync(join(outDir, 'state-v2.json'), 'utf8')) as {
			comps: Program[];
		};
		expect(catalog.items.some((it) => it.id === dupId)).toBe(true);
		expect(catalog.items.some((it) => it.id === stationId)).toBe(true);

		const inputs = { catalog, manifest: null, metadata: null };
		const plans = state.comps.map((comp) => ({
			compId: comp.id,
			plan: compileProgram(comp, inputs),
			draft: comp
		}));
		const audit = auditProgramming(plans, inputs);
		expect(audit.ok).toBe(true);
		expect(audit.issues.filter((i) => i.code === 'source_missing')).toEqual([]);
	});

	it('marks unmatched live submissions as unknown when assignment pagination fails and excludes them from automatic intake', async () => {
		const sessionPath = join(workDir, 'showrunner-session.json');
		const intakeDir = join(workDir, 'intake');
		const configPath = join(workDir, 'autopilot.json');
		mkdirSync(intakeDir, { recursive: true });
		vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', sessionPath);
		vi.stubEnv('MEDIA_STUDIO_INTAKE_ROOT', intakeDir);
		vi.stubEnv('MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH', configPath);
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');

		const validScid = 'QmPyQ8DprxXxuxZHXTEQRh8kdPayx2gMmH86E8EidKQao1';
		const matchedDid = `did:webvh:${validScid}:did.ocmeregistry.com:content:matched-1`;
		const unmatchedDid = `did:webvh:${validScid}:did.ocmeregistry.com:content:unmatched-2`;

		writeFileSync(
			sessionPath,
			JSON.stringify({
				schemaVersion: 1,
				plane: 'prod',
				email: 'operator@musicvideoshow.ai',
				accessToken: 'jwt-valid-token',
				refreshToken: 'refresh-token',
				expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				showrunnerName: 'Music Video Show',
				showrunnerSlug: 'musicvideoshow',
				showrunnerDid: `did:webvh:${validScid}:did.ocmeregistry.com:showrunner:aimvs`,
				siteDid: `did:webvh:${validScid}:did.ocmeregistry.com:site:aimvs`,
				sources: [
					{
						id: 'primary-showrunner',
						type: 'showrunner',
						name: 'Music Video Show',
						baseUrl: 'https://musicvideoshow.ai',
						enabled: true,
						autoDownload: true
					}
				],
				connectedAt: new Date().toISOString()
			})
		);

		// Page 0 of /assignments returns a full 200-row page (triggering page 1 fetch),
		// and page 1 fails with HTTP 500 so assignment coverage is incomplete.
		const fullAssignmentPage0 = [
			{ contentDid: matchedDid, status: 'branded_approved', assignedTo: 'curator@musicvideoshow.ai' },
			...Array.from({ length: 199 }, (_, idx) => ({
				contentDid: `did:webvh:${validScid}:did.ocmeregistry.com:content:filler-${idx}`,
				status: 'archived'
			}))
		];

		const mockFetch: typeof fetch = async (input) => {
			const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
			if (url.includes('/api/showrunner/content/list')) {
				return Response.json({
					success: true,
					data: [
						{
							did: matchedDid,
							title: 'Already Approved Track',
							creatorName: 'Artist One',
							createdAt: new Date().toISOString()
						},
						{
							did: unmatchedDid,
							title: 'Archived On Page Two',
							creatorName: 'Artist Two',
							createdAt: new Date().toISOString()
						}
					]
				});
			}
			if (url.includes('/api/showrunner/assignments?limit=200&offset=')) {
				return new Response('upstream timeout', { status: 500 });
			}
			if (url.includes('/api/showrunner/assignments?limit=200')) {
				return Response.json({ success: true, data: fullAssignmentPage0 });
			}
			return new Response('not found', { status: 404 });
		};

		const live = await fetchLiveShowrunnerCommand({
			mode: 'local',
			baseUrl: 'https://musicvideoshow.ai',
			sessionPath,
			fetchFn: mockFetch
		});
		expect(live.source).toBe('live');
		expect(live.partialPagination).toBe(true);
		expect(live.assignmentsIncomplete).toBe(true);

		const byDid = new Map(live.items.map((item) => [item.contentDid, item]));
		expect(byDid.get(matchedDid)).toMatchObject({
			status: 'approved',
			assignmentStatus: 'branded_approved'
		});
		expect(byDid.get(matchedDid)?.assignmentsIncomplete).toBeUndefined();
		expect(byDid.get(unmatchedDid)).toMatchObject({
			status: 'unknown',
			assignmentStatus: 'unknown',
			assignmentsIncomplete: true
		});

		const unified = await fetchUnifiedMultiSourceCatalog({
			sessionPath,
			fetchFn: mockFetch,
			bypassCache: true
		});
		expect(unified.source).toBe('live');
		expect(unified.partialPagination).toBe(true);
		expect(unified.assignmentsIncomplete).toBe(true);
		expect(unified.sourcesSummary[0]).toMatchObject({
			partialPagination: true,
			assignmentsIncomplete: true
		});
		const unifiedUnmatched = unified.items.find((i) => i.contentDid === unmatchedDid);
		expect(unifiedUnmatched).toMatchObject({
			status: 'unknown',
			assignmentStatus: 'unknown',
			assignmentsIncomplete: true
		});

		// Verify Auto-Pilot excludes incomplete-assignment rows from automatic intake downloads
		vi.stubGlobal('fetch', mockFetch);
		const dlMgr = getShowrunnerDownloadManager();
		const enqueueSpy = vi.spyOn(dlMgr, 'enqueue').mockReturnValue({
			ok: true,
			added: 0,
			skipped: 0,
			snapshot: dlMgr.getSnapshot()
		});
		const autopilot = new ShowrunnerAutopilot();
		autopilot.updateConfig({
			enabled: true,
			autoDownload: true,
			autoAnalyzeQc: false,
			autoDeepCatalog: false,
			autoKnowledgeGraphSync: false,
			autoResearch: false,
			autoBrand: false,
			autoUploadBranded: false
		});
		await autopilot.pollNow('manual');
		expect(enqueueSpy).not.toHaveBeenCalled();
	});

	it('refreshes the in-memory contextual intelligence cache immediately on v1->v2 upgrade and forced reanalysis', async () => {
		const artifactRoot = join(workDir, 'intel-artifacts');
		const sha = 'd'.repeat(64);
		const cacheFile = intelligenceCachePath(artifactRoot, sha);
		mkdirSync(join(artifactRoot, 'analysis', 'intelligence'), { recursive: true });

		// Seed a v1 record on disk and warm the memory cache via readCachedMediaIntelligence
		const v1Record = {
			schema: CONTEXTUAL_INTELLIGENCE_SCHEMA,
			sha256: sha,
			analyzedAt: '2026-12-01T00:00:00.000Z',
			durationSeconds: 120,
			integratedLufs: -18.5,
			truePeakDbtp: -1.5,
			loudnessRangeLu: 6.2,
			bpm: 118,
			bpmConfidence: 0.7,
			energy: 0.65,
			energyBand: 'mid',
			introRmsDb: -22,
			bodyRmsDb: -16,
			tailRmsDb: -24,
			tailDecayDb: 8,
			headSilenceSeconds: 0.2,
			tailSilenceSeconds: 0.5,
			headBlackSeconds: 0.1,
			tailBlackSeconds: 0.4,
			blackSegmentCount: 1,
			openingCadence: 'clean_start',
			endingCadence: 'soft_fade',
			recommendedExitTemplate: 'natural_tail',
			moods: ['chill'],
			themes: [],
			seasons: [],
			visualAnalysisVersion: 1,
			sceneCutCount: null,
			cutsPerMinute: null,
			averageLuminance: null,
			averageSaturation: null,
			averageMotionDelta: null,
			visualPacing: null,
			visualTone: null,
			colorSaturation: null,
			dominantPalette: null,
			speechVsMusicHint: 'balanced_vocal'
		};
		writeFileSync(cacheFile, JSON.stringify(v1Record, null, 2));

		const warmed = await readCachedMediaIntelligence(artifactRoot, sha);
		expect(warmed?.visualAnalysisVersion).toBe(1);

		const makeFfmpegMocks = (lufs: number) => ({
			runText: async (args: readonly string[]) => {
				const joined = args.join(' ');
				if (joined.includes('signalstats')) {
					return {
						stdout: [
							'lavfi.signalstats.YAVG=140',
							'lavfi.signalstats.UAVG=120',
							'lavfi.signalstats.VAVG=140',
							'lavfi.signalstats.SATAVG=55',
							'lavfi.signalstats.YDIF=28'
						].join('\n'),
						stderr: ''
					};
				}
				if (joined.includes('loudnorm')) {
					return {
						stdout: '',
						stderr: JSON.stringify({
							input_i: String(lufs),
							input_tp: '-1.2',
							input_lra: '7.4'
						})
					};
				}
				return { stdout: '', stderr: '' };
			},
			runBuffer: async () => Buffer.alloc(8000 * 4)
		});

		// 1. Upgrade v1 -> v2 (deepVisual: true)
		const upgraded = await analyzeMediaIntelligence({
			filePath: join(workDir, 'fake.mp4'),
			sha256: sha,
			durationSeconds: 120,
			artifactRoot,
			deepVisual: true,
			...makeFfmpegMocks(-14.2)
		});
		expect(upgraded.visualAnalysisVersion).toBe(2);
		expect(upgraded.integratedLufs).toBe(-14.2);

		// Immediately readable from memory cache without waiting for eviction or restart
		const cachedAfterUpgrade = await readCachedMediaIntelligence(artifactRoot, sha);
		expect(cachedAfterUpgrade?.visualAnalysisVersion).toBe(2);
		expect(cachedAfterUpgrade?.integratedLufs).toBe(-14.2);
		expect(cachedAfterUpgrade?.visualTone).toBeTruthy();

		// 2. Forced reanalysis updates memory cache immediately
		const forced = await analyzeMediaIntelligence({
			filePath: join(workDir, 'fake.mp4'),
			sha256: sha,
			durationSeconds: 120,
			artifactRoot,
			force: true,
			deepVisual: true,
			...makeFfmpegMocks(-11.8)
		});
		expect(forced.integratedLufs).toBe(-11.8);
		const cachedAfterForce = await readCachedMediaIntelligence(artifactRoot, sha);
		expect(cachedAfterForce?.integratedLufs).toBe(-11.8);
		expect(cachedAfterForce?.analyzedAt).toBe(forced.analyzedAt);
	});
});
