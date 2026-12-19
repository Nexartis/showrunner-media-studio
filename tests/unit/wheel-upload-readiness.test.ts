// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { wheelBinding } from '../fixtures/wheel-session-binding';
import { getShowrunnerWheelPublishManager, readBroadcastStateFile } from '../../src/lib/server/showrunner-wheel-publish';

vi.mock('node:child_process', async importOriginal => ({
	...await importOriginal<typeof import('node:child_process')>(),
	execFile: (_bin: string, args: string[], _opts: unknown, done: (error: null, result: unknown) => void) =>
		done(null, { stdout: args.includes('format=duration') ? '60' : '' })
}));

const manager = getShowrunnerWheelPublishManager();
const base = 'did:webvh:prod.ocmeregistry.com:';
const owner = base + 'showrunner:fixture';
const site = owner + ':site:fixture';
const email = 'operator@fixture.invalid';
const playlist = base + 'playlist:fixture';
const channelId = 'chosen';
const compId = 'comp-01';
const gateway = 'https://gateway.theric.link';
const bytes = Buffer.from('synthetic wheel bytes');
let dir: string;
let sessionFile: string;
const setSession = (change = {}) => writeFileSync(sessionFile, JSON.stringify({
	schemaVersion: 1, plane: 'prod', email,
	showrunnerBaseUrl: 'https://musicvideoshow.ai', showrunnerDid: owner,
	showrunnerSlug: 'fixture', siteDid: site, siteSlug: 'fixture',
	accessToken: 'fixture', refreshToken: 'fixture', expiresAt: new Date(Date.now() + 3600000).toISOString(),
	...change
}));

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), 'studio-wheel-'));
	sessionFile = join(dir, 'session.json');
	setSession();
	vi.stubEnv('MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH', sessionFile);
	vi.stubEnv('MEDIA_STUDIO_DISABLE_AUTOPILOT', '0');
});

afterEach(() => {
	manager.stopHlsWatcher(dir);
	vi.unstubAllEnvs();
	rmSync(dir, { recursive: true, force: true });
});

function harness(opts: {
	link?: Record<string, unknown>;
	playlistDid?: string;
	switchSession?: { email?: string; siteDid?: string };
	replaceDuringPoll?: boolean;
	broadcastDid?: string;
	conflictingIntent?: boolean;
	uploadRefused?: boolean;
} = {}) {
	const calls: string[] = [];
	const setups: { headers: Headers; body: Record<string, unknown> }[] = [];
	let status: Record<string, unknown> = { success: true, hlsStatus: 'pending' };
	const fetchFn: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		const path = url.pathname;
		calls.push(path);
		if (path === '/api/session-binding') return wheelBinding('fixture', email);
		if (path === '/api/showrunner/playlists') {
			if (opts.switchSession) setSession(opts.switchSession);
			return Response.json({ success: true, data: {
				id: 'row1', status: 'approved', playlistDid: opts.playlistDid ?? playlist
			} });
		}
		if (url.origin === gateway && ['/api/upload/check-duplicate', '/api/upload/init'].includes(path)) {
			setups.push({ headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) });
			if (path.endsWith('/check-duplicate')) return Response.json({ success: true, data: { isDuplicate: false } });
			if (opts.uploadRefused) return Response.json({ success: false, error: 'CREATOR_DID_REQUIRED' }, { status: 409 });
			return Response.json({ success: true, data: { uploadId: 'test', storageKey: 'fixture' } });
		}
		if (path === '/api/upload/chunk') return Response.json({ success: true, data: { etag: 'e' } });
		if (path === '/api/upload/finalize') return Response.json({ success: true, data: { draftId: 'draft' } });
		if (path === '/api/content/draft/publish') return Response.json({ success: true, data: {
			contentDid: base + 'content:fixture', mediaDid: base + 'media:fixture', status: 'active'
		} });
		if (path.endsWith('/wheel/link')) return Response.json(opts.link ?? { success: true, showWheelHlsStatus: 'pending' });
		if (path.endsWith('/transcode-status')) {
			if (opts.replaceDuringPoll) {
				const file = join(dir, 'broadcast-publish-state.json');
				const state = JSON.parse(readFileSync(file, 'utf8'));
				state.records[compId].playlistId = 'new-row';
				state.records[compId].channelAttachStatus = 'none';
				writeFileSync(file, JSON.stringify(state));
			}
			return Response.json(status);
		}
		if (path.endsWith('/airings')) {
			return Response.json({ success: true, data: { playlistDid: playlist, summary: { publicationState: 'not-channel-published' } } });
		}
		if (path.endsWith('/add-to-channel')) {
			if (opts.conflictingIntent) {
				return Response.json({ success: false, code: 'CHANNEL_ATTACHED' }, { status: 409 });
			}
			const body = JSON.parse(String(init?.body));
			const broadcastDid = opts.broadcastDid ?? base + 'broadcast:confirmed';
			return Response.json({ success: true, deferred: false, data: {
				...body, broadcast: { channelId, id: broadcastDid, broadcastDid }
			} });
		}
		throw new Error('Unexpected request ' + path);
	};
	const masterPath = join(dir, 'master.mp4');
	writeFileSync(masterPath, bytes);
	return {
		calls, setups,
		attachments: () => calls.filter(p => p.endsWith('/add-to-channel')),
		async run(publishToBroadcaster = true) {
			await manager.startPublish({ outDir: dir, compId, title: 'Fixture', entries: [],
				channelId, channelName: 'Chosen channel', publishToBroadcaster, fetchFn,
				planDigest: 'a'.repeat(64), masterPath, masterSha256: createHash('sha256').update(bytes).digest('hex')
			});
			await vi.waitFor(() => {
				const record = readBroadcastStateFile(dir)[compId];
				expect(['failed', 'published_to_broadcaster', 'ready_for_broadcast', 'deferred_pending_hls'])
					.toContain(record?.channelAttachStatus === 'deferred_pending_hls' ? record.channelAttachStatus : record?.phase);
			});
			return readBroadcastStateFile(dir)[compId];
		},
		async poll(next: Record<string, unknown>) {
			status = next;
			return (await manager.getStatus(dir, compId, { pollRemoteHls: true, fetchFn }))[compId];
		}
	};
}

describe('wheel upload and channel readiness', () => {
	it('scopes both setup calls, persists local intent and attaches once on a fresh ready response', async () => {
		const h = harness();
		const record = await h.run();
		expect(h.setups).toHaveLength(2);
		for (const { headers, body } of h.setups) {
			expect(headers.get('X-Showrunner-DID')).toBe(owner);
			expect(headers.get('X-Source-Site-DID')).toBe(site);
			expect(headers.get('X-Upload-Surface-Class')).toBe('showreel');
			expect(headers.get('X-Upload-Derived-From')).toBe(playlist);
			expect(body).not.toHaveProperty('creatorDid');
			expect(JSON.stringify(body)).not.toContain(email);
		}
		expect(record).toMatchObject({ phase: 'encoding_hls', channelId, channelAttachStatus: 'deferred_pending_hls' });
		expect(readFileSync(join(dir, 'broadcast-publish-state.json'), 'utf8')).not.toContain(email);
		expect(h.attachments()).toHaveLength(0);
		expect(manager.hasActiveHlsWatcher(dir)).toBe(true);
		await h.poll({ success: true, hlsStatus: 'ready', publicationReadiness: { ready: false } });
		await h.poll({ success: true });
		expect(h.attachments()).toHaveLength(0);
		const ready = { success: true, hlsStatus: 'ready', publicationReadiness: { ready: true } };
		expect(await h.poll(ready)).toMatchObject({ channelAttachStatus: 'published', broadcastDid: base + 'broadcast:confirmed' });
		await h.poll(ready);
		expect(h.attachments()).toHaveLength(1);
	});
	it.each([{ email: 'another@fixture.invalid' }, { siteDid: owner + ':site:other' }])(
		'stops before upload if a same-host session switches %j', async switchSession => {
			const h = harness({ switchSession });
			expect((await h.run()).phase).toBe('failed');
			expect(h.setups).toHaveLength(0);
			expect(h.attachments()).toHaveLength(0);
		}
	);
	it.each([base + 'creator:wrong', 'did:webvh:dev.ocmeregistry.com:playlist:wrong'])(
		'refuses invalid upload lineage %s', async playlistDid => {
			const h = harness({ playlistDid });
			expect((await h.run()).phase).toBe('failed');
			expect(h.setups).toHaveLength(0);
		}
	);
	it('leaves missing creator enrollment to the Registry', async () => {
		const h = harness({ uploadRefused: true });
		expect((await h.run()).phase).toBe('failed');
		expect(h.setups).toHaveLength(2);
		expect(h.calls).not.toContain('/api/upload/chunk');
		expect(h.attachments()).toHaveLength(0);
	});
	it('waits if the linked package is ready but publication is blocked', async () => {
		const h = harness({ link: { success: true, showWheelHlsStatus: 'ready', publicationReadiness: { ready: false } } });
		expect((await h.run()).channelAttachStatus).toBe('deferred_pending_hls');
		expect(h.attachments()).toHaveLength(0);
	});
	it('never forwards a pending selection after a same-tenant account switch', async () => {
		const h = harness();
		await h.run();
		setSession({ email: 'another@fixture.invalid' });
		await h.poll({ success: true, hlsStatus: 'ready' });
		expect(h.attachments()).toHaveLength(0);
	});
	it('keeps a replacement made while a remote readiness poll is pending', async () => {
		const h = harness({ replaceDuringPoll: true });
		await h.run();
		await h.poll({ success: true, hlsStatus: 'ready' });
		expect(h.attachments()).toHaveLength(0);
		expect(readBroadcastStateFile(dir)[compId]?.playlistId).toBe('new-row');
	});
	it('does not delete an unrelated pending remote intent', async () => {
		const h = harness({ conflictingIntent: true });
		await h.run();
		expect((await h.poll({ success: true, hlsStatus: 'ready' })).channelAttachStatus).toBe('failed');
		expect(h.calls.some(path => path.endsWith('/remove-from-channel'))).toBe(false);
	});
	it('does not accept a receipt for a different Registry environment', async () => {
		const h = harness({ broadcastDid: 'did:webvh:dev.ocmeregistry.com:broadcast:wrong' });
		await h.run();
		expect((await h.poll({ success: true, hlsStatus: 'ready' })).channelAttachStatus).toBe('failed');
	});
	it.each(['failed', 'needs_reupload'])('stops at a terminal link result %s', async showWheelHlsStatus => {
		const h = harness({ link: { success: true, showWheelHlsStatus } });
		expect((await h.run()).phase).toBe('failed');
		expect(h.attachments()).toHaveLength(0);
	});
	it('does not attach after terminal encoding failure', async () => {
		const h = harness();
		await h.run();
		expect((await h.poll({ success: true, hlsStatus: 'failed' })).phase).toBe('failed');
		expect(h.attachments()).toHaveLength(0);
	});
	it.each([true, false])('respects publishToBroadcaster=%s on immediate readiness', async attach => {
		const h = harness({ link: { success: true, showWheelHlsStatus: 'ready' } });
		expect((await h.run(attach)).phase).toBe(attach ? 'published_to_broadcaster' : 'ready_for_broadcast');
		expect(h.attachments()).toHaveLength(attach ? 1 : 0);
	});
});
