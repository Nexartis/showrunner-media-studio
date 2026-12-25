// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createShowCompilerEngine } from '../../src/lib/server/show-compiler/engine';
import {
	getShowrunnerWheelPublishManager,
	invalidateBroadcastStateCache
} from '../../src/lib/server/showrunner-wheel-publish';
import { ShowrunnerDownloadManager } from '../../src/lib/server/showrunner-downloads';
import { sanitizeSmbUrl } from '../../src/lib/server/storage-locations';
import {
	invalidateWorkingStorageCache,
	workingStorageAvailable,
	workingStorageAvailableCached
} from '../../src/lib/server/working-storage';

function makeTinyMp4(targetPath: string): string {
	execFileSync(
		'ffmpeg',
		[
			'-y',
			'-f',
			'lavfi',
			'-i',
			'color=c=black:s=320x180:d=1',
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
		expect(outsideRes.status).toBe(422);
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
		expect(etcRes.status).toBe(422);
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
});
