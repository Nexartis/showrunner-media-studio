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

describe('showrunner-wheel-publish autonomous 1-approval pipeline', () => {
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

	it.each([
		{ deferred: true },
		{ code: 'WHEEL_NOT_READY', informational: true }
	])('waits after HTTP 409 %j and auto-attaches when HLS hits ready', async (pendingReply) => {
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
			channelAttachStatus: 'none',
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

		let hlsReady = false;
		let attachmentReply: unknown = {};
		let addCalls = 0;
		const mockFetch: typeof fetch = async (resource) => {
			const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				addCalls += 1;
				if (!hlsReady) {
					return new Response(
						JSON.stringify({
							success: false,
							...pendingReply,
							error: 'Queued — retry Add to Channel after HLS is ready.'
						}),
						{ status: 409, headers: { 'content-type': 'application/json' } }
					);
				}
				return Response.json(attachmentReply);
			}
			if (url.includes('/wheel/transcode-status')) {
				return new Response(
					JSON.stringify({
						success: true,
						hlsStatus: hlsReady ? 'ready' : 'pending',
						job: { percent: hlsReady ? 100 : 50, stageLabel: 'Transcoding' }
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const deferred = await mgr.attachChannel({
			outDir,
			compId: 'comp-99',
			channelId: 'channel-prod-default',
			channelName: 'The AI Music and Video Channel',
			fetchFn: mockFetch
		});
		expect(deferred.channelAttachStatus).toBe('deferred_pending_hls');
		expect(deferred.phase).toBe('encoding_hls');
		expect(deferred.error).toBeNull();
		expect(addCalls).toBe(1);

		// Flip HLS to ready -> polling automatically triggers add-to-channel!
		hlsReady = true;
		const status = await mgr.getStatus(outDir, 'comp-99', { pollRemoteHls: true, fetchFn: mockFetch });
		expect(addCalls).toBe(2);
		expect(status['comp-99']?.phase).toBe('ready_for_broadcast');
		expect(status['comp-99']?.channelAttachStatus).toBe('failed');
		expect(status['comp-99']?.broadcastDid).toBeUndefined();
		expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();

		const attach = () => mgr.attachChannel({
			outDir, compId: 'comp-99', channelId: 'channel-prod-default', fetchFn: mockFetch
		});
		const broadcastDid = 'did:webvh:prod.ocmeregistry.com:broadcast:auto-live-1';
		const channelId = 'channel-prod-default';
		const broadcast = { id: broadcastDid, broadcastDid, channelId };
		for (const partialReply of [
			{ success: true, deferred: false, data: { playlistId: 'other', channelId, broadcast } },
			{ success: true, deferred: false, data: { playlistId, broadcast } },
			{ success: true, deferred: false, data: { channelId, broadcast } },
			{ success: true, deferred: false, data: { playlistId, channelId, broadcast: { ...broadcast, channelId: 'other' } } },
			{ success: true, deferred: false, data: { playlistId, channelId, broadcast: { ...broadcast, id: 'other' } } },
			{ success: true, deferred: false },
			{ success: true, deferred: false, data: { broadcast: { id: 'opaque-id' } } },
			{ success: true, deferred: false, data: { channelId: 'wrong', broadcast: {
				broadcastDid: 'did:webvh:prod.ocmeregistry.com:broadcast:wrong-channel'
			} } }
		]) {
			attachmentReply = partialReply;
			await expect(attach()).rejects.toMatchObject({ status: 502, code: 'attach_channel_unconfirmed' });
		}
		expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();

		attachmentReply = { success: true, deferred: false, data: { playlistId, channelId, broadcast } };
		const attached = await attach();
		expect(attached).toMatchObject({ phase: 'published_to_broadcaster', channelAttachStatus: 'published', broadcastDid });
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

	it('treats 409 CHANNEL_ATTACHED as published_to_broadcaster when /airings confirms already published, and reconciles interrupted jobs', async () => {
		const outDir = join(workDir, 'out-reconcile');
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		const playlistId = 'did:webvh:test:playlist:already-live';
		let exactReadback = false;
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

		const mockFetch: typeof fetch = async (resource) => {
			const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				return new Response(
					JSON.stringify({ success: false, code: 'CHANNEL_ATTACHED', error: 'Already attached' }),
					{ status: 409, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/airings')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							playlistDid: playlistId,
							summary: { publicationState: exactReadback ? 'aired' : 'published-never-aired' },
							records: exactReadback ? [{
								playlistDid: playlistId,
								channelId: 'channel-prod-default',
								broadcastDid: 'did:webvh:prod.ocmeregistry.com:broadcast:confirmed-from-airing'
							}] : []
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ ok: true }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const reconciled = await mgr.reconcileInterruptedJobs(outDir);
		expect(reconciled).toBe(1);
		const afterReconcile = await mgr.getStatus(outDir, 'comp-11', { pollRemoteHls: false });
		expect(afterReconcile['comp-11']?.phase).toBe('failed');
		expect(afterReconcile['comp-11']?.error).toContain('Interrupted by app restart');

		await expect(mgr.attachChannel({
			outDir, compId: 'comp-10', channelId: 'channel-prod-default', fetchFn: mockFetch
		})).rejects.toThrow('Already attached');
		expect(archiveAndPrunePublishedWheelAsync).not.toHaveBeenCalled();
		exactReadback = true;
		const attached = await mgr.attachChannel({
			outDir,
			compId: 'comp-10',
			channelId: 'channel-prod-default',
			channelName: 'The AI Music and Video Channel',
			fetchFn: mockFetch
		});
		expect(attached.phase).toBe('published_to_broadcaster');
		expect(attached.channelAttachStatus).toBe('published');
		expect(attached.error).toBeNull();
		expect(attached.broadcastDid).toBe('did:webvh:prod.ocmeregistry.com:broadcast:confirmed-from-airing');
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

	it('does not blindly retry POST /add-to-channel on HTTP 502 and includes the response error body', async () => {
		const outDir = join(workDir, 'out-attach-502');
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		const playlistDid = 'did:webvh:prod.ocmeregistry.com:playlist:attach-502-pl';
		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: new Date().toISOString(),
				records: {
					'comp-attach-502': {
						compId: 'comp-attach-502',
						title: 'Attach 502 Wheel',
						planDigest: 'e'.repeat(64),
						masterSha256: 'f'.repeat(64),
						masterPath: join(outDir, 'master.mp4'),
						phase: 'ready_for_broadcast',
						percent: 90,
						hlsStatus: 'ready',
						playlistId: playlistDid,
						playlistDid,
						playlistCreateUnconfirmed: false,
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString()
					}
				}
			})
		);
		let attachCalls = 0;
		const fetchFn: typeof fetch = async (input) => {
			const url = String(input);
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				attachCalls += 1;
				return Response.json(
					{ success: false, error: 'enable the fetch_redirect_error compatibility flag' },
					{ status: 502 }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		};
		const mgr = getShowrunnerWheelPublishManager();
		await expect(
			mgr.attachChannel({
				outDir,
				compId: 'comp-attach-502',
				channelId: 'channel-45b16b46-d3ae-4622-9700-9c54d85189d8',
				channelName: 'The AI Music and Video Channel',
				fetchFn
			})
		).rejects.toThrow(/fetch_redirect_error/);
		expect(attachCalls).toBe(1);
	});

	it('throws 409 showrunner_wheel_record_deleted and does NOT recreate record on mid-attach concurrent delete', async () => {
		const { mkdirSync, readFileSync } = await import('node:fs');
		const outDir = join(workDir, 'out-attach-concurrent-delete');
		mkdirSync(outDir, { recursive: true });
		const playlistDid = 'did:webvh:prod.ocmeregistry.com:playlist:del-race-pl';
		const broadcastDid = 'did:webvh:prod.ocmeregistry.com:broadcast:del-race-bc';
		const statePath = join(outDir, 'broadcast-publish-state.json');
		writeFileSync(
			statePath,
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: new Date().toISOString(),
				records: {
					'comp-del-race': {
						compId: 'comp-del-race',
						title: 'Delete Race Wheel',
						planDigest: 'a'.repeat(64),
						masterSha256: 'b'.repeat(64),
						masterPath: join(outDir, 'master.mp4'),
						phase: 'ready_for_broadcast',
						percent: 90,
						hlsStatus: 'ready',
						hlsPercent: 100,
						playlistId: playlistDid,
						playlistDid,
						playlistCreateUnconfirmed: false,
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: '2026-12-25T10:00:00.000Z',
						updatedAt: '2026-12-25T10:00:00.000Z'
					}
				}
			})
		);

		const fetchFn: typeof fetch = async (input) => {
			const url = String(input);
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				// Simulate concurrent record deletion while add-to-channel is in flight
				writeFileSync(
					statePath,
					JSON.stringify({
						schema: 'aimvs-broadcast-publish-state/v1',
						updatedAt: new Date().toISOString(),
						records: {}
					})
				);
				return Response.json(
					{
						success: true,
						deferred: false,
						data: {
							playlistId: playlistDid,
							channelId: 'channel-prod-default',
							broadcast: {
								id: broadcastDid,
								broadcastDid,
								channelId: 'channel-prod-default'
							}
						}
					},
					{ status: 200 }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		};

		const mgr = getShowrunnerWheelPublishManager();
		await expect(
			mgr.attachChannel({
				outDir,
				compId: 'comp-del-race',
				channelId: 'channel-prod-default',
				channelName: 'The AI Music and Video Channel',
				fetchFn
			})
		).rejects.toMatchObject({
			status: 409,
			code: 'showrunner_wheel_record_deleted',
			broadcastDid
		});

		const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
			records: Record<string, unknown>;
		};
		expect(persisted.records['comp-del-race']).toBeUndefined();
	});

	it('merges attach fields onto latest disk record when hlsStatus/hlsPercent mutate mid-attach and skips HLS polling while attach lock is held', async () => {
		const { mkdirSync, readFileSync } = await import('node:fs');
		const outDir = join(workDir, 'out-attach-hls-merge');
		mkdirSync(outDir, { recursive: true });
		const playlistDid = 'did:webvh:prod.ocmeregistry.com:playlist:hls-merge-pl';
		const broadcastDid = 'did:webvh:prod.ocmeregistry.com:broadcast:hls-merge-bc';
		const statePath = join(outDir, 'broadcast-publish-state.json');
		const initialRecord = {
			compId: 'comp-hls-merge',
			title: 'HLS Merge Wheel',
			planDigest: 'c'.repeat(64),
			masterSha256: 'd'.repeat(64),
			masterPath: join(outDir, 'master.mp4'),
			phase: 'encoding_hls',
			percent: 85,
			hlsStatus: 'encoding',
			hlsPercent: 60,
			playlistId: playlistDid,
			playlistDid,
			playlistCreateUnconfirmed: false,
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			startedAt: '2026-12-25T11:00:00.000Z',
			updatedAt: '2026-12-25T11:00:00.000Z'
		};
		writeFileSync(
			statePath,
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				updatedAt: new Date().toISOString(),
				records: { 'comp-hls-merge': initialRecord }
			})
		);

		const mgr = getShowrunnerWheelPublishManager();
		let transcodeStatusPolledDuringAttach = false;

		const fetchFn: typeof fetch = async (input) => {
			const url = String(input);
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				// While attachChannel holds its lock, verify pollRemoteHls skips this compId
				const prevDisable = process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT;
				delete process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT;
				try {
					await mgr.getStatus(outDir, 'comp-hls-merge', {
						pollRemoteHls: true,
						fetchFn: async (pollInput) => {
							if (String(pollInput).includes('/wheel/transcode-status')) {
								transcodeStatusPolledDuringAttach = true;
							}
							return Response.json({ success: true, hlsStatus: 'ready' });
						}
					});
				} finally {
					if (prevDisable === undefined) delete process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT;
					else process.env.MEDIA_STUDIO_DISABLE_AUTOPILOT = prevDisable;
				}

				// Simulate concurrent HLS progress mutation persisted on disk mid-attach
				writeFileSync(
					statePath,
					JSON.stringify({
						schema: 'aimvs-broadcast-publish-state/v1',
						updatedAt: new Date().toISOString(),
						records: {
							'comp-hls-merge': {
								...initialRecord,
								hlsStatus: 'ready',
								hlsPercent: 100,
								hlsStageLabel: 'Ready',
								updatedAt: '2026-12-25T11:01:00.000Z'
							}
						}
					})
				);

				return Response.json(
					{
						success: true,
						deferred: false,
						data: {
							playlistId: playlistDid,
							channelId: 'channel-prod-default',
							broadcast: {
								id: broadcastDid,
								broadcastDid,
								channelId: 'channel-prod-default'
							}
						}
					},
					{ status: 200 }
				);
			}
			throw new Error(`Unexpected URL: ${url}`);
		};

		const result = await mgr.attachChannel({
			outDir,
			compId: 'comp-hls-merge',
			channelId: 'channel-prod-default',
			channelName: 'The AI Music and Video Channel',
			fetchFn
		});

		expect(transcodeStatusPolledDuringAttach).toBe(false);
		expect(result.phase).toBe('published_to_broadcaster');
		expect(result.broadcastDid).toBe(broadcastDid);
		expect(result.hlsStatus).toBe('ready');
		expect(result.hlsPercent).toBe(100);

		const persisted = JSON.parse(readFileSync(statePath, 'utf8')) as {
			records: Record<string, CompilationBroadcastRecord>;
		};
		expect(persisted.records['comp-hls-merge']?.phase).toBe('published_to_broadcaster');
		expect(persisted.records['comp-hls-merge']?.broadcastDid).toBe(broadcastDid);
		expect(persisted.records['comp-hls-merge']?.hlsStatus).toBe('ready');
		expect(persisted.records['comp-hls-merge']?.hlsPercent).toBe(100);
	});
});
