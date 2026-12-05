// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
	fetchBroadcastChannels,
	getShowrunnerWheelPublishManager,
	type CompilationBroadcastRecord
} from '../../src/lib/server/showrunner-wheel-publish';

describe('showrunner-wheel-publish autonomous 1-approval pipeline', () => {
	let workDir = '';
	let prevSessionPath: string | undefined;

	beforeEach(() => {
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
				siteSlug: 'aimv',
				accessToken: 'test-access-token',
				refreshToken: 'test-refresh-token',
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

	it('treats 409 deferred:true as deferred_pending_hls and auto-attaches when HLS hits ready', async () => {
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
		let addCalls = 0;
		const mockFetch: typeof fetch = async (resource) => {
			const url = typeof resource === 'string' ? resource : resource instanceof URL ? resource.href : resource.url;
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				addCalls += 1;
				if (!hlsReady) {
					return new Response(
						JSON.stringify({
							success: false,
							deferred: true,
							error: 'Queued — retry Add to Channel after HLS is ready.'
						}),
						{ status: 409, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(
					JSON.stringify({
						success: true,
						deferred: false,
						data: {
							broadcast: {
								broadcastDid: 'did:webvh:prod.ocmeregistry.com:broadcast:auto-live-1'
							}
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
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
		expect(status['comp-99']?.phase).toBe('published_to_broadcaster');
		expect(status['comp-99']?.channelAttachStatus).toBe('published');
		expect(status['comp-99']?.message).toContain('did:webvh:prod.ocmeregistry.com:broadcast:auto-live-1');
	});
});
