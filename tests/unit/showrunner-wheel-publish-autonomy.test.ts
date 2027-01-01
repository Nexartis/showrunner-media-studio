// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { wheelBinding } from '../fixtures/wheel-session-binding';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { archiveAndPrunePublishedWheelAsync } from '../../src/lib/server/disk-hygiene';
import { buildRegisteredTrackList } from '../../scripts/dj-sets-delivery-package.mjs';

vi.mock('../../src/lib/server/disk-hygiene', () => ({
	archiveAndPrunePublishedWheelAsync: vi.fn().mockResolvedValue({}),
	readDiskHygienePolicy: () => ({ autoDeletePublishedWheels: true })
}));
import {
	fetchBroadcastChannels,
	getShowrunnerWheelPublishManager,
	type CompilationBroadcastRecord
} from '../../src/lib/server/showrunner-wheel-publish';

describe('showrunner-wheel-publish upload and explicit channel confirmation', () => {
	let workDir = '';
	let prevSessionPath: string | undefined;

	beforeEach(() => {
		vi.mocked(archiveAndPrunePublishedWheelAsync).mockClear();
		workDir = mkdtempSync(join(tmpdir(), 'wheel-publish-autonomy-'));
		prevSessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		const sessionFile = join(workDir, 'showrunner-connection.json');
		writeFileSync(
			sessionFile,
			JSON.stringify({
				schemaVersion: 1,
				plane: 'prod',
				email: 'laura@musicvideoshow.ai',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv',
				showrunnerSlug: 'aimv',
				siteDid: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv:site:aimv',
				siteSlug: 'aimv',
				accessToken: 'fixture-access-token',
				refreshToken: 'fixture-refresh-token',
				expiresAt: new Date(Date.now() + 3600_000).toISOString()
			})
		);
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionFile;
	});

	afterEach(() => {
		if (prevSessionPath === undefined) delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		else process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = prevSessionPath;
		rmSync(workDir, { recursive: true, force: true });
	});

	it('sorts defaultChannelId and prod broadcaster channels ahead of dev channels', async () => {
		const mockFetch: typeof fetch = async () =>
			new Response(
				JSON.stringify({
					success: true,
					defaultChannelId: 'channel-prod-default',
					channels: [
						{
							id: 'channel-dev-first',
							name: 'The AI Music and Video Channel',
							broadcasterDID: 'did:webvh:dev.ocmeregistry.com:broadcaster:musicvideochannel',
							status: 'active'
						},
						{
							id: 'channel-prod-default',
							name: 'The AI Music and Video Channel',
							broadcasterDID: 'did:webvh:prod.ocmeregistry.com:broadcaster:musicvideochannel',
							status: 'active'
						}
					]
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);

		const result = await fetchBroadcastChannels(mockFetch);
		expect(result.ok).toBe(true);
		expect(result.defaultChannelId).toBe('channel-prod-default');
		expect(result.channels[0]?.id).toBe('channel-prod-default');
	});

	it('keeps a legacy encoding selection on hold when HLS hits ready', async () => {
		const outDir = join(workDir, 'out');
		const playlistId = 'did:webvh:test:playlist:auto1';
		const seedRecord: CompilationBroadcastRecord = {
			compId: 'comp-99',
			title: 'Friday Features | Autonomy Test',
			planDigest: 'a'.repeat(64),
			masterSha256: 'b'.repeat(64),
			masterPath: join(workDir, 'master.mp4'),
			phase: 'encoding_hls',
			percent: 92,
			message: 'HLS encoding in progress',
			error: null,
			playlistId,
			playlistDid: playlistId,
			wheelContentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-test',
			wheelMediaDid: 'did:webvh:prod.ocmeregistry.com:media:upload-test',
			wheelStorageKey: 'creators/test/master.mp4',
			hlsStatus: 'pending',
			hlsPercent: 40,
			hlsStageLabel: 'Transcoding',
			hlsEtaLabel: '2m',
			channelId: 'channel-prod-default',
			channelName: 'The AI Music and Video Channel',
			channelAttachStatus: 'deferred_pending_hls',
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			startedAt: new Date().toISOString(),
			updatedAt: new Date().toISOString(),
			completedAt: null
		};
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: new Date().toISOString(),
				records: { 'comp-99': seedRecord }
			})
		);

		const mockFetch = vi.fn<typeof fetch>(async () => Response.json({ success: true, hlsStatus: 'ready' }));
		const mgr = getShowrunnerWheelPublishManager();
		const status = await mgr.getStatus(outDir, 'comp-99', { pollRemoteHls: true, fetchFn: mockFetch });
		expect(mockFetch).toHaveBeenCalledOnce();
		expect(mockFetch.mock.calls[0][0]).toMatch(/transcode-status$/u);
		expect(status['comp-99']).toMatchObject({
			phase: 'ready_for_broadcast', channelAttachStatus: 'failed', channelAttachRetryable: false
		});
		expect(status['comp-99']?.broadcastDid).toBeUndefined();
		expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();
	});

	it('does not reconcile, poll, attach or prune on disabled startup', async () => {
		const outDir = join(workDir, 'disabled');
		const { mkdirSync, readFileSync } = await import('node:fs');
		mkdirSync(outDir);
		const file = join(outDir, 'broadcast-publish-state.json');
		const original = JSON.stringify({
			schema: 'aimvs-broadcast-publish-state/v1',
			records: {
				'comp-01': { compId: 'comp-01', phase: 'encoding_hls', playlistId: 'playlist' },
				'comp-02': { compId: 'comp-02', phase: 'registering_playlist' }
			}
		});
		writeFileSync(file, original);
		const fetchFn = vi.fn();
		const manager = getShowrunnerWheelPublishManager();
		vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '1');
		vi.useFakeTimers();
		try {
			expect(await manager.reconcileInterruptedJobs(outDir)).toBe(0);
			manager.ensureHlsWatcher(outDir, fetchFn);
			await vi.advanceTimersByTimeAsync(60_000);
			const records = await manager.getStatus(outDir, undefined, { pollRemoteHls: true, fetchFn });
			expect(records['comp-01'].phase).toBe('encoding_hls');
			expect(fetchFn).not.toHaveBeenCalled();
			expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();
			expect(readFileSync(file, 'utf8')).toBe(original);
		} finally {
			vi.useRealTimers();
			vi.unstubAllEnvs();
		}
	});

	it.each([
		[16, true, false],
		[8, true, true],
		[16, false, true]
	] as const)('retains legacy registration evidence at %i percent, complete pair %s', async (percent, pair, hold) => {
		const playlistDid = 'did:webvh:prod.ocmeregistry.com:playlist:playlist-1';
		const record = {
			compId: 'comp-test', phase: 'registering_playlist', percent, playlistId: 'uuid-1',
			playlistDid: pair ? playlistDid : null, showrunnerBaseUrl: 'https://musicvideoshow.ai'
		};
		writeFileSync(join(workDir, 'broadcast-publish-state.json'), JSON.stringify({
			schema: 'aimvs-broadcast-publish-state/v1', updatedAt: new Date().toISOString(),
			records: { 'comp-test': record }
		}));
		const manager = getShowrunnerWheelPublishManager();
		expect(await manager.reconcileInterruptedJobs(workDir)).toBe(1);
		const saved = manager.getPersistedRecords(workDir)['comp-test'];
		expect(saved.playlistId).toBe(record.playlistId);
		expect(saved.playlistDid).toBe(record.playlistDid);
		expect(Boolean(saved.playlistCreateUnconfirmed)).toBe(hold);
		expect(await manager.reconcileInterruptedJobs(workDir)).toBe(0);
	});

	it('keeps legacy intent separate from interrupted uploads on restart', async () => {
		const outDir = join(workDir, 'out-reconcile');
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		const playlistId = 'did:webvh:test:playlist:already-live';
		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: new Date().toISOString(),
				records: {
					'comp-10': {
						compId: 'comp-10',
						title: 'Friday Features | Already Live',
						planDigest: 'c'.repeat(64),
						masterSha256: 'd'.repeat(64),
						masterPath: join(workDir, 'master10.mp4'),
						phase: 'encoding_hls',
						percent: 92,
						message: 'Encoding',
						error: null,
						playlistId,
						playlistDid: playlistId,
						wheelContentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-10',
						wheelMediaDid: null,
						wheelStorageKey: 'creators/test/master10.mp4',
						hlsStatus: 'ready',
						hlsPercent: 100,
						hlsStageLabel: 'Complete',
						hlsEtaLabel: null,
						channelId: 'channel-prod-default',
						channelName: 'The AI Music and Video Channel',
						channelAttachStatus: 'deferred_pending_hls',
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						completedAt: null
					},
					'comp-11': {
						compId: 'comp-11',
						title: 'Interrupted Upload',
						planDigest: 'e'.repeat(64),
						masterSha256: 'f'.repeat(64),
						masterPath: join(workDir, 'master11.mp4'),
						phase: 'uploading_wheel',
						percent: 45,
						message: 'Uploading…',
						error: null,
						playlistId: null,
						playlistDid: null,
						wheelContentDid: null,
						wheelMediaDid: null,
						wheelStorageKey: null,
						hlsStatus: null,
						hlsPercent: null,
						hlsStageLabel: null,
						hlsEtaLabel: null,
						channelId: null,
						channelName: null,
						channelAttachStatus: 'none',
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						completedAt: null
					}
				}
			})
		);

		const mockFetch = vi.fn<typeof fetch>();
		const mgr = getShowrunnerWheelPublishManager();
		const reconciled = await mgr.reconcileInterruptedJobs(outDir);
		expect(reconciled).toBe(1);
		const afterReconcile = await mgr.getStatus(outDir, 'comp-11', { pollRemoteHls: false });
		expect(afterReconcile['comp-11']?.phase).toBe('failed');
		expect(afterReconcile['comp-11']?.error).toContain('Interrupted by app restart');

		await expect(mgr.attachChannel({
			outDir, compId: 'comp-10', channelId: 'channel-prod-default', fetchFn: mockFetch
		})).rejects.toMatchObject({ code: 'attach_channel_unconfirmed' });
		expect(mockFetch).not.toHaveBeenCalled();
		expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();
		expect(mgr.getPersistedRecords(outDir)['comp-10'].broadcastDid).toBeUndefined();
	});

	it('retains explicit frozen lineage in the compiler track selection', () => {
		const lineage = {
			splitSheetDid: 'did:webvh:prod.ocmeregistry.com:splitsheet:fixture',
			splitAllocationVersionId: 'allocation-2',
			compiledContentHash: 'a'.repeat(64),
			compiledMediaHash: 'b'.repeat(64)
		};
		const { entries } = buildRegisteredTrackList({
			fps: 30, premiereClipIds: [],
			segments: [{ id: 'track', kind: 'clip', startFrame: 0, frameCount: 30 }]
		}, { items: [{
			id: 'track', title: 'Track', creatorName: 'Fixture Artist',
			contentDid: 'did:webvh:prod.ocmeregistry.com:content:fixture',
			creatorDid: 'did:webvh:prod.ocmeregistry.com:creator:fixture',
			...lineage
		}] }, {});
		expect(entries).toHaveLength(1);
		expect(entries[0]).toMatchObject({ ...lineage, splitSheetId: lineage.splitSheetDid });
	});

	it.each(['member', 'showrunner', 'broadcaster', null])('does not request approval with a %s binding', async (role) => {
		const masterPath = join(workDir, 'master.mp4');
		writeFileSync(masterPath, Buffer.alloc(1));
		const requests: string[] = [];
		await expect(getShowrunnerWheelPublishManager().startPublish({
			outDir: workDir, compId: 'role-check', title: 'Approval check',
			planDigest: 'a'.repeat(64), masterSha256: 'b'.repeat(64), masterPath, entries: [],
			fetchFn: async (input) => {
				requests.push(String(input));
				return wheelBinding('aimv', 'laura@musicvideoshow.ai', role);
			}
		})).rejects.toMatchObject({ status: 403, code: 'showrunner_playlist_admin_required' });
		expect(requests.length).toBeGreaterThan(0);
		expect(requests.every((url) => url.endsWith('/api/session-binding'))).toBe(true);
		expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();
	});

	it('blocks a foreign binding and preserves a pending playlist without uploading or posting again', async () => {
		const masterPath = join(workDir, 'pending.mp4');
		writeFileSync(masterPath, Buffer.alloc(1));
		let wrongSite = true;
		let posts = 0;
		const fetchFn: typeof fetch = async (input, init) => {
			if (String(input).endsWith('/api/session-binding')) {
				return wheelBinding(wrongSite ? 'other' : 'aimv', 'laura@musicvideoshow.ai');
			}
			expect(init?.method).toBe('POST');
			expect(String(input)).toBe('https://musicvideoshow.ai/api/showrunner/playlists');
			posts++;
			return Response.json({ success: true, data: { id: 'pending-id', status: 'pending' } });
		};
		const request = {
			outDir: workDir, compId: 'pending-id-check', title: 'Pending approval',
			planDigest: 'a'.repeat(64), masterSha256: 'b'.repeat(64), masterPath, entries: [], fetchFn
		};
		const mgr = getShowrunnerWheelPublishManager();
		await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
		expect(posts).toBe(0);
		wrongSite = false;
		await mgr.startPublish(request);
		await vi.waitFor(async () => {
			const current = await mgr.getStatus(workDir, request.compId, { pollRemoteHls: false });
			expect(current[request.compId]).toMatchObject({
				phase: 'failed', playlistId: 'pending-id', playlistDid: null
			});
		});
		await expect(mgr.startPublish(request)).rejects.toMatchObject({
			status: 409, code: 'showrunner_playlist_registration_required'
		});
		expect(posts).toBe(1);
	});

	it('propagates optional originAttribution per broadcastSchedule entry to POST /api/showrunner/playlists', async () => {
		const outDir = join(workDir, 'out-origin-schedule');
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		const masterPath = join(workDir, 'master-origin.mp4');
		writeFileSync(masterPath, Buffer.from('mock-master-bytes'));

		const captured: { body?: { broadcastSchedule?: Array<Record<string, unknown>> } } = {};
		const mockFetch: typeof fetch = async (resource, init) => {
			const url =
				typeof resource === 'string'
					? resource
					: resource instanceof URL
						? resource.href
						: resource.url;
			if (url.endsWith('/api/session-binding')) return wheelBinding('aimv', 'laura@musicvideoshow.ai');
			if (url.endsWith('/api/showrunner/playlists')) {
				captured.body = JSON.parse(String(init?.body)) as {
					broadcastSchedule?: Array<Record<string, unknown>>;
				};
				return new Response(JSON.stringify({ success: false, error: 'stop_after_stage_1' }), {
					status: 422,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		};

		const originAttribution = {
			originSource: 'nasa_av',
			originAgencyOrAuthor: 'NASA',
			originTitle: 'Apollo 11 Reel',
			originUrl: 'https://images.nasa.gov/details/apollo-11',
			originYear: 1969,
			licenseCode: 'US-GOV-PD' as const,
			licenseUrl: 'https://www.usa.gov/government-copyright',
			archiveIdentifier: 'NARA-255-APOLLO-11'
		};

		const mgr = getShowrunnerWheelPublishManager();
		await mgr.startPublish({
			outDir,
			compId: 'comp-origin-1',
			title: 'Archival Reel',
			planDigest: 'a'.repeat(64),
			masterPath,
			masterSha256: 'b'.repeat(64),
			entries: [
				{
					order: 1,
					title: 'Apollo 11 Reel',
					creatorName: 'NASA',
					contentDid: 'did:webvh:prod.ocmeregistry.com:content:apollo-1',
					durationSeconds: 30,
					splitSheetId: 'did:webvh:prod.ocmeregistry.com:splitsheet:apollo-split',
					splitAllocationVersionId: 'compiled-allocation-2',
					compiledContentHash: 'a'.repeat(64),
					compiledMediaHash: 'b'.repeat(64),
					originAttribution
				},
				{
					order: 2,
					title: 'Creator Track',
					creatorName: 'Artist',
					contentDid: 'did:webvh:prod.ocmeregistry.com:content:track-2',
					durationSeconds: 45
				}
			],
			publishToBroadcaster: false,
			fetchFn: mockFetch
		});

		await vi.waitFor(async () => {
			const status = await mgr.getStatus(outDir, 'comp-origin-1', { pollRemoteHls: false });
			expect(status['comp-origin-1']?.phase).toBe('failed');
		});
		expect(captured.body?.broadcastSchedule).toHaveLength(2);
		expect(captured.body?.broadcastSchedule?.[0]?.originAttribution).toEqual({
			...originAttribution,
			custodianRole: 'archivist_custodian'
		});
		expect(captured.body?.broadcastSchedule?.[0]).toMatchObject({
			splitSheetId: 'did:webvh:prod.ocmeregistry.com:splitsheet:apollo-split',
			splitAllocationVersionId: 'compiled-allocation-2',
			compiledContentHash: 'a'.repeat(64),
			compiledMediaHash: 'b'.repeat(64)
		});
		expect(captured.body?.broadcastSchedule?.[1]).not.toHaveProperty('originAttribution');
		expect(captured.body?.broadcastSchedule?.[1]).not.toHaveProperty('splitSheetId');

		await expect(
			mgr.startPublish({
				outDir,
				compId: 'comp-origin-invalid',
				title: 'Invalid License Reel',
				planDigest: 'c'.repeat(64),
				masterPath,
				masterSha256: 'd'.repeat(64),
				entries: [
					{
						order: 1,
						title: 'Blocked',
						creatorName: 'Unknown',
						contentDid: 'did:webvh:prod.ocmeregistry.com:content:bad-1',
						durationSeconds: 30,
						originAttribution: {
							...originAttribution,
							licenseCode: 'CC-BY-NC-4.0' as 'US-GOV-PD'
						}
					}
				],
				publishToBroadcaster: false,
				fetchFn: mockFetch
			})
		).rejects.toThrow(/Invalid originAttribution/);
	});

	it('clears playlistCreateUnconfirmed and surfaces SvelteKit 403 { message } without success field', async () => {
		const outDir = join(workDir, 'out-403-message');
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		const masterPath = join(workDir, 'master-403.mp4');
		writeFileSync(masterPath, Buffer.alloc(1));
		let posts = 0;
		const fetchFn: typeof fetch = async (input) => {
			if (String(input).endsWith('/api/session-binding')) {
				return wheelBinding('aimv', 'laura@musicvideoshow.ai');
			}
			posts += 1;
			return Response.json(
				{ message: 'Playlist content must be shared with this site first' },
				{ status: 403 }
			);
		};
		const mgr = getShowrunnerWheelPublishManager();
		await mgr.startPublish({
			outDir,
			compId: 'comp-403-msg',
			title: 'Unshared Clip Wheel',
			planDigest: 'a'.repeat(64),
			masterSha256: 'b'.repeat(64),
			masterPath,
			entries: [],
			fetchFn
		});
		await vi.waitFor(async () => {
			const rec = (await mgr.getStatus(outDir, 'comp-403-msg', { pollRemoteHls: false }))['comp-403-msg'];
			expect(rec?.phase).toBe('failed');
			expect(rec?.playlistCreateUnconfirmed).toBe(false);
			expect(rec?.error).toContain('Playlist content must be shared with this site first');
		});
		expect(posts).toBe(1);
	});
});
