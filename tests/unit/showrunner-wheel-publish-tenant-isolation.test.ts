// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { wheelBinding } from '../fixtures/wheel-session-binding';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	SHOWRUNNER_SESSION_MISMATCH_CODE,
	getShowrunnerWheelPublishManager,
	readBroadcastStateFile,
	type CompilationBroadcastRecord
} from '../../src/lib/server/showrunner-wheel-publish';

function writeSession(
	sessionFile: string,
	opts: {
		baseUrl: string | null;
		slug?: string;
		did?: string;
		email?: string;
		accessToken?: string;
	}
): void {
	const slug = opts.slug ?? 'tenant';
	writeFileSync(
		sessionFile,
		JSON.stringify({
			schemaVersion: 1,
			plane: 'prod',
			email: opts.email ?? `operator@${slug}.test`,
			showrunnerBaseUrl: opts.baseUrl,
			showrunnerDid: opts.did ?? `did:webvh:prod.ocmeregistry.com:showrunner:${slug}`,
			showrunnerSlug: slug,
			siteSlug: slug,
			siteDid: `did:webvh:prod.ocmeregistry.com:showrunner:${slug}:site:${slug}`,
			accessToken: opts.accessToken ?? `fixture-access-token-${slug}`,
			refreshToken: `fixture-refresh-token-${slug}`,
			expiresAt: new Date(Date.now() + 3600_000).toISOString()
		})
	);
}

function makeRecord(
	workDir: string,
	overrides: Partial<CompilationBroadcastRecord>
): CompilationBroadcastRecord {
	const now = new Date().toISOString();
	return {
		compId: 'comp-01',
		title: 'Friday Features | Tenant Isolation Test',
		planDigest: 'a'.repeat(64),
		masterSha256: 'b'.repeat(64),
		masterPath: join(workDir, 'master.mp4'),
		phase: 'encoding_hls',
		percent: 92,
		message: 'HLS encoding in progress',
		error: null,
		playlistId: 'did:webvh:test:playlist:tenant-a-1',
		playlistDid: 'did:webvh:test:playlist:tenant-a-1',
		wheelContentDid: 'did:webvh:prod.ocmeregistry.com:content:upload-test',
		wheelMediaDid: 'did:webvh:prod.ocmeregistry.com:media:upload-test',
		wheelStorageKey: 'creators/test/master.mp4',
		hlsStatus: 'pending',
		hlsPercent: 40,
		hlsStageLabel: 'Transcoding',
		hlsEtaLabel: '2m',
		channelId: 'channel-tenant-a',
		channelName: 'Tenant A Channel',
		channelAttachStatus: 'deferred_pending_hls',
		showrunnerBaseUrl: 'https://musicvideoshow.ai',
		startedAt: now,
		updatedAt: now,
		completedAt: null,
		...overrides
	};
}

function seedStateFile(outDir: string, records: Record<string, CompilationBroadcastRecord>): void {
	mkdirSync(outDir, { recursive: true });
	writeFileSync(
		join(outDir, 'broadcast-publish-state.json'),
		JSON.stringify({
			schema: 'aimvs-broadcast-publish-state/v1',
			updatedAt: new Date().toISOString(),
			records
		})
	);
}

describe('showrunner-wheel-publish cross-tenant session isolation (R1-P0-5)', () => {
	let workDir = '';
	let sessionFile = '';
	let prevSessionPath: string | undefined;
	const watchedDirs: string[] = [];

	beforeEach(() => {
		workDir = mkdtempSync(join(tmpdir(), 'wheel-publish-tenant-'));
		sessionFile = join(workDir, 'showrunner-connection.json');
		prevSessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionFile;
	});

	afterEach(() => {
		vi.useRealTimers();
		const mgr = getShowrunnerWheelPublishManager();
		for (const dir of watchedDirs.splice(0)) {
			mgr.stopHlsWatcher(dir);
		}
		if (prevSessionPath === undefined) delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		else process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = prevSessionPath;
		rmSync(workDir, { recursive: true, force: true });
	});

	it('skips remote HLS polling in getStatus() and returns showrunner_session_mismatch when active session tenant differs', async () => {
		const outDir = join(workDir, 'out-hls-mismatch');
		seedStateFile(outDir, {
			'comp-01': makeRecord(workDir, {
				compId: 'comp-01',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				playlistId: 'did:webvh:test:playlist:aimv-1'
			})
		});
		writeSession(sessionFile, {
			baseUrl: 'https://mythosengine.link',
			slug: 'mythos'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			const url =
				typeof resource === 'string'
					? resource
					: resource instanceof URL
						? resource.href
						: resource.url;
			calls.push(url);
			return new Response(JSON.stringify({ success: true, hlsStatus: 'ready' }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const status = await mgr.getStatus(outDir, 'comp-01', {
			pollRemoteHls: true,
			fetchFn: mockFetch
		});

		expect(calls).toEqual([]);
		expect(status['comp-01']?.error).toContain(SHOWRUNNER_SESSION_MISMATCH_CODE);
		expect(status['comp-01']?.error).toContain('https://musicvideoshow.ai');
		expect(status['comp-01']?.error).toContain('https://mythosengine.link');
		// Persisted Tenant A record remains intact on disk for when operator switches back
		const persisted = readBroadcastStateFile(outDir)['comp-01'];
		expect(persisted?.phase).toBe('encoding_hls');
		expect(persisted?.channelAttachStatus).toBe('deferred_pending_hls');
		expect(persisted?.error).toBeNull();
	});

	it('fails closed in getStatus() when persisted record has null showrunnerBaseUrl', async () => {
		const outDir = join(workDir, 'out-null-tenant');
		seedStateFile(outDir, {
			'comp-02': makeRecord(workDir, {
				compId: 'comp-02',
				showrunnerBaseUrl: null,
				playlistId: 'did:webvh:test:playlist:unpinned'
			})
		});
		writeSession(sessionFile, {
			baseUrl: 'https://mythosengine.link',
			slug: 'mythos'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			calls.push(String(resource));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const status = await mgr.getStatus(outDir, 'comp-02', {
			pollRemoteHls: true,
			fetchFn: mockFetch
		});

		expect(calls).toEqual([]);
		expect(status['comp-02']?.error).toContain(SHOWRUNNER_SESSION_MISMATCH_CODE);
	});

	it('polls matching tenant records while skipping mismatched tenant records in a mixed outDir', async () => {
		const outDir = join(workDir, 'out-mixed');
		seedStateFile(outDir, {
			'comp-01': makeRecord(workDir, {
				compId: 'comp-01',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				playlistId: 'did:webvh:test:playlist:aimv-mixed'
			}),
			'comp-02': makeRecord(workDir, {
				compId: 'comp-02',
				showrunnerBaseUrl: 'https://mythosengine.link/',
				playlistId: 'did:webvh:test:playlist:mythos-mixed',
				channelAttachStatus: 'none'
			})
		});
		writeSession(sessionFile, {
			baseUrl: 'https://mythosengine.link',
			slug: 'mythos'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			const url =
				typeof resource === 'string'
					? resource
					: resource instanceof URL
						? resource.href
						: resource.url;
			calls.push(url);
			return new Response(
				JSON.stringify({
					success: true,
					hlsStatus: 'ready',
					job: { percent: 100, stageLabel: 'Complete' }
				}),
				{ status: 200, headers: { 'content-type': 'application/json' } }
			);
		};

		const mgr = getShowrunnerWheelPublishManager();
		const status = await mgr.getStatus(outDir, undefined, {
			pollRemoteHls: true,
			fetchFn: mockFetch
		});

		expect(calls).toHaveLength(1);
		expect(calls[0]).toContain('https://mythosengine.link/api/showrunner/playlists/');
		expect(calls[0]).toContain('mythos-mixed');
		expect(status['comp-01']?.error).toContain(SHOWRUNNER_SESSION_MISMATCH_CODE);
		expect(status['comp-02']?.phase).toBe('ready_for_broadcast');
		expect(status['comp-02']?.hlsStatus).toBe('ready');
		expect(status['comp-02']?.error).toBeNull();
	});

	it('stops ensureHlsWatcher cleanly without issuing requests when pending records belong to another tenant', async () => {
		vi.useFakeTimers();
		const outDir = join(workDir, 'out-watcher-mismatch');
		watchedDirs.push(outDir);
		seedStateFile(outDir, {
			'comp-03': makeRecord(workDir, {
				compId: 'comp-03',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				playlistId: 'did:webvh:test:playlist:watcher-aimv'
			})
		});
		writeSession(sessionFile, {
			baseUrl: 'https://mythosengine.link',
			slug: 'mythos'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			calls.push(String(resource));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		mgr.ensureHlsWatcher(outDir, mockFetch);
		expect(mgr.hasActiveHlsWatcher(outDir)).toBe(true);

		await vi.advanceTimersByTimeAsync(30_000);

		expect(calls).toEqual([]);
		expect(mgr.hasActiveHlsWatcher(outDir)).toBe(false);
	});

	it('fails closed in attachChannel() with showrunner_session_mismatch and never calls add-to-channel', async () => {
		const outDir = join(workDir, 'out-attach-mismatch');
		seedStateFile(outDir, {
			'comp-04': makeRecord(workDir, {
				compId: 'comp-04',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				playlistId: 'did:webvh:test:playlist:attach-aimv',
				hlsStatus: 'ready',
				channelAttachStatus: 'deferred_pending_hls'
			})
		});
		writeSession(sessionFile, {
			baseUrl: 'https://mythosengine.link',
			slug: 'mythos'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			calls.push(String(resource));
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		await expect(
			mgr.attachChannel({
				outDir,
				compId: 'comp-04',
				channelId: 'channel-mythos-default',
				channelName: 'Mythos Channel',
				fetchFn: mockFetch
			})
		).rejects.toThrow(SHOWRUNNER_SESSION_MISMATCH_CODE);

		expect(calls).toEqual([]);
		// Persisted record for Tenant A must remain untouched
		const persisted = readBroadcastStateFile(outDir)['comp-04'];
		expect(persisted?.channelAttachStatus).toBe('deferred_pending_hls');
		expect(persisted?.channelId).toBe('channel-tenant-a');
	});

	it('fails closed mid-pipeline when desktop session swaps Showrunner tenant before refreshSession', async () => {
		const outDir = join(workDir, 'out-mid-pipeline-swap');
		mkdirSync(outDir, { recursive: true });
		const masterPath = join(workDir, 'dummy-master.mp4');
		writeFileSync(masterPath, Buffer.alloc(1024, 0x42));

		writeSession(sessionFile, {
			baseUrl: 'https://musicvideoshow.ai',
			slug: 'aimv'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			const url =
				typeof resource === 'string'
					? resource
					: resource instanceof URL
						? resource.href
						: resource.url;
			if (url.endsWith('/api/session-binding')) return wheelBinding('aimv', 'operator@aimv.test');
			calls.push(url);
			if (url === 'https://musicvideoshow.ai/api/showrunner/playlists') {
				// Simulate operator switching active Showrunner tenant mid-publish!
				writeSession(sessionFile, {
					baseUrl: 'https://mythosengine.link',
					slug: 'mythos'
				});
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							id: 'did:webvh:prod.ocmeregistry.com:playlist:swap-test',
							playlistDid: 'did:webvh:prod.ocmeregistry.com:playlist:swap-test'
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			return new Response(JSON.stringify({ success: true }), { status: 200 });
		};

		const mgr = getShowrunnerWheelPublishManager();
		const started = await mgr.startPublish({
			outDir,
			compId: 'comp-05',
			title: 'Mid-Upload Tenant Swap Test',
			planDigest: 'c'.repeat(64),
			masterPath,
			masterSha256: 'd'.repeat(64),
			entries: [
				{
					order: 1,
					title: 'Track 1',
					creatorName: 'Creator',
					contentDid: 'did:webvh:prod.ocmeregistry.com:content:track-1',
					durationSeconds: 180
				}
			],
			fetchFn: mockFetch
		});
		expect(started.showrunnerBaseUrl).toBe('https://musicvideoshow.ai');

		// getStatus can see the in-memory phase before the atomic write finishes.
		// Wait for the durable result before afterEach removes this directory.
		await vi.waitFor(
			() => expect(readBroadcastStateFile(outDir)['comp-05']?.phase).toBe('failed'),
			{ timeout: 10_000, interval: 50 }
		);
		const latest = (await mgr.getStatus(outDir, 'comp-05', { pollRemoteHls: false }))['comp-05'];

		expect(latest?.phase).toBe('failed');
		expect(latest?.error).toContain(SHOWRUNNER_SESSION_MISMATCH_CODE);
		// Must NOT have called RIC Gateway upload or the swapped tenant
		expect(calls).toEqual(['https://musicvideoshow.ai/api/showrunner/playlists']);
	});

	it.each([
		{ playlistCreateUnconfirmed: true },
		{ playlistId: 'pending-row' },
		{ playlistDid: 'did:webvh:test:playlist:partial' },
		{ unconfirmedPlaylistDid: 'did:webvh:test:playlist:unconfirmed' },
		{ percent: 8, error: 'Playlist create requires Registry playlistDid' }
	])('preserves unresolved create evidence across session switches %j', async (evidence) => {
		const prior = makeRecord(workDir, {
			phase: 'failed', percent: 0, playlistId: null, playlistDid: null,
			channelAttachStatus: 'none', hlsStatus: null, ...evidence
		});
		seedStateFile(workDir, { [prior.compId]: prior });
		writeFileSync(prior.masterPath, '');
		const path = join(workDir, 'broadcast-publish-state.json');
		const original = readFileSync(path, 'utf8');
		const mgr = getShowrunnerWheelPublishManager();
		const writes = vi.fn(() => Response.json({ success: false }, { status: 400 }));
		for (const [slug, baseUrl] of [
			['other', 'https://musicvideoshow.ai'],
			['mythos', 'https://mythosengine.link'],
			['aimv', 'https://musicvideoshow.ai']
		] as const) {
			writeSession(sessionFile, { slug, baseUrl });
			await expect(mgr.startPublish({
				outDir: workDir, compId: prior.compId, title: prior.title, masterPath: prior.masterPath,
				planDigest: prior.planDigest, masterSha256: prior.masterSha256, entries: [],
				fetchFn: async (resource) => String(resource).endsWith('/api/session-binding')
					? wheelBinding(slug, `operator@${slug}.test`)
					: writes()
			})).rejects.toMatchObject({ status: 409, code: 'showrunner_playlist_registration_required' });
			await mgr.recordExternalFailure(workDir, prior.compId, 'automatic retry refused');
			expect(readFileSync(path, 'utf8')).toBe(original);
			expect(writes).not.toHaveBeenCalled();
		}
	});

	it.each(['same', 'legacy', 'tenant', 'plan', 'master', 'playlist', 'conflict'])(
		'keeps destination history only on an exact wheel resume (%s)',
		async (scenario) => {
			const channel = {
				channelId: 'one', channelName: 'One', status: 'published' as const,
				broadcastDid: 'did:webvh:test:broadcast:one', updatedAt: new Date().toISOString(), error: null
			};
			const failed = {
				channelId: 'two', channelName: 'Two', status: 'failed' as const,
				updatedAt: channel.updatedAt, error: 'Missing receipt'
			};
			const prior = makeRecord(workDir, {
				channelId: channel.channelId, channelName: channel.channelName,
				broadcastDid: channel.broadcastDid, updatedAt: channel.updatedAt,
				phase: 'published_to_broadcaster', hlsStatus: 'ready', channelAttachStatus: 'published',
				destinations: scenario === 'legacy' ? undefined : [failed, channel],
				...(scenario === 'playlist' ? { playlistId: null, playlistDid: null } : {}),
				...(scenario === 'conflict' ? { playlistDid: 'did:webvh:test:playlist:other' } : {}),
				...(scenario === 'tenant' ? { showrunnerBaseUrl: 'https://other.invalid' } : {})
			});
			seedStateFile(workDir, { [prior.compId]: prior });
			writeSession(sessionFile, { baseUrl: 'https://musicvideoshow.ai', slug: 'aimv' });
			// Fail before probing or uploading and inspect the durable resume record.
			writeFileSync(prior.masterPath, '');
			await getShowrunnerWheelPublishManager().startPublish({
				outDir: workDir, compId: prior.compId, title: prior.title, masterPath: prior.masterPath,
				planDigest: scenario === 'plan' ? 'c'.repeat(64) : prior.planDigest,
				masterSha256: scenario === 'master' ? 'd'.repeat(64) : prior.masterSha256,
				entries: [], publishToBroadcaster: false,
				fetchFn: async (resource) => String(resource).endsWith('/api/session-binding')
					? wheelBinding('aimv', 'operator@aimv.test')
					: Response.json({ success: false, error: 'stop' }, { status: 400 })
			});
			const read = () => readBroadcastStateFile(workDir)[prior.compId];
			await vi.waitFor(() => expect(read()?.phase).toBe('failed'));
			const expected = scenario === 'same' ? [failed, channel] : scenario === 'legacy' ? [channel] : undefined;
			expect(read().destinations).toEqual(expected);
			expect(read().channelAttachStatus).toBe('none');
		}
	);

	it.each(['pending', 'ready'])('settles a resumed attachment without repeating a POST (%s)', async (hlsStatus) => {
		const confirmed = {
			channelId: 'one', channelName: 'One', status: 'published' as const,
			broadcastDid: 'did:webvh:test:broadcast:one', updatedAt: new Date().toISOString()
		};
		const prior = makeRecord(workDir, {
			phase: 'attaching_channel', channelAttachStatus: 'none', hlsStatus,
			channelId: confirmed.channelId, destinations: [confirmed]
		});
		seedStateFile(workDir, { [prior.compId]: prior });
		writeSession(sessionFile, { baseUrl: 'https://musicvideoshow.ai', slug: 'aimv' });
		const fetchFn = vi.fn(async () => Response.json({}, { status: 400 }));
		await getShowrunnerWheelPublishManager().attachChannel({
			outDir: workDir, compId: prior.compId, channelId: confirmed.channelId, fetchFn
		});
		expect(fetchFn).not.toHaveBeenCalled();
		expect(readBroadcastStateFile(workDir)[prior.compId]).toMatchObject({
			phase: hlsStatus === 'ready' ? 'published_to_broadcaster' : 'encoding_hls',
			channelAttachStatus: 'published', broadcastDid: confirmed.broadcastDid,
			hlsStatus, destinations: [confirmed]
		});
	});

	it('records the failed destination when a deferred wheel cannot finish HLS', async () => {
		const prior = makeRecord(workDir, {});
		seedStateFile(workDir, { [prior.compId]: prior });
		writeSession(sessionFile, { baseUrl: 'https://musicvideoshow.ai', slug: 'aimv' });
		await getShowrunnerWheelPublishManager().getStatus(workDir, prior.compId, {
			pollRemoteHls: true,
			fetchFn: async () => Response.json({ success: true, hlsStatus: 'needs_reupload' })
		});
		const failed = readBroadcastStateFile(workDir)[prior.compId];
		expect(failed.channelAttachStatus).toBe('failed');
		expect(failed.destinations).toMatchObject([
			{ channelId: prior.channelId, status: 'failed', error: failed.error }
		]);
	});

	it('does not reuse prior tenant playlistId or channelId in startPublish() when connected to a different tenant', async () => {
		const outDir = join(workDir, 'out-no-cross-tenant-reuse');
		const masterPath = join(workDir, 'dummy-master-2.mp4');
		writeFileSync(masterPath, Buffer.alloc(512, 0x24));

		seedStateFile(outDir, {
			'comp-06': makeRecord(workDir, {
				compId: 'comp-06',
				title: 'Shared Compilation Title',
				planDigest: 'e'.repeat(64),
				masterSha256: 'f'.repeat(64),
				playlistId: 'did:webvh:test:playlist:tenant-a-old',
				playlistDid: 'did:webvh:test:playlist:tenant-a-old',
				channelId: 'channel-tenant-a',
				channelName: 'Tenant A Channel',
				showrunnerBaseUrl: 'https://musicvideoshow.ai',
				phase: 'published_to_broadcaster'
			})
		});

		writeSession(sessionFile, {
			baseUrl: 'https://mythosengine.link',
			slug: 'mythos'
		});

		const calls: string[] = [];
		const mockFetch: typeof fetch = async (resource) => {
			const url =
				typeof resource === 'string'
					? resource
					: resource instanceof URL
						? resource.href
						: resource.url;
			if (url.endsWith('/api/session-binding')) return wheelBinding('mythos', 'operator@mythos.test');
			calls.push(url);
			// Fail Stage 1 cleanly so pipeline finishes immediately after verifying tenant isolation
			return new Response(JSON.stringify({ success: false, error: 'stop_after_stage_1' }), {
				status: 400,
				headers: { 'content-type': 'application/json' }
			});
		};

		const mgr = getShowrunnerWheelPublishManager();
		const started = await mgr.startPublish({
			outDir,
			compId: 'comp-06',
			title: 'Shared Compilation Title',
			planDigest: 'e'.repeat(64),
			masterPath,
			masterSha256: 'f'.repeat(64),
			entries: [],
			fetchFn: mockFetch
		});

		expect(started.showrunnerBaseUrl).toBe('https://mythosengine.link');
		expect(started.playlistId).toBeNull();
		expect(started.playlistDid).toBeNull();
		expect(started.channelId).toBeNull();
		expect(started.channelName).toBeNull();

		// getStatus can see the in-memory phase before the atomic write finishes.
		// Wait for the durable result before afterEach removes this directory.
		await vi.waitFor(
			() => expect(readBroadcastStateFile(outDir)['comp-06']?.phase).toBe('failed'),
			{ timeout: 5_000, interval: 25 }
		);

		expect(calls).toEqual(['https://mythosengine.link/api/showrunner/playlists']);
	});
});
