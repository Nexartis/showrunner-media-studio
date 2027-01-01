// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as atomicFile from '../../src/lib/server/atomic-file';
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
const broadcasterDid = base + 'broadcaster:destination';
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
	role?: string | null;
	binding?: () => Promise<Response>;
	picker?: () => Response;
	onAdd?: (body: Record<string, string>) => Response | Promise<Response>;
} = {}) {
	const calls: string[] = [];
	const setups: { headers: Headers; body: Record<string, unknown> }[] = [];
	let status: Record<string, unknown> = { success: true, hlsStatus: 'pending' };
	const fetchFn: typeof fetch = async (input, init) => {
		const url = new URL(String(input));
		const path = url.pathname;
		calls.push(path);
		if (path === '/api/session-binding') return opts.binding?.() ?? wheelBinding('fixture', email, opts.role);
		if (path === '/api/showrunner/channels') return opts.picker?.() ?? Response.json({
			success: true, source: 'registry',
			channels: [{ id: channelId, name: 'Chosen channel', status: 'active', broadcasterDID: broadcasterDid }]
		});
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
			if (opts.onAdd) return opts.onAdd(body);
			const broadcastDid = opts.broadcastDid ?? base + 'broadcast:confirmed';
			return Response.json({ success: true, deferred: false, data: {
				...body, broadcasterDid, broadcast: { channelId, id: broadcastDid, broadcastDid }
			} });
		}
		throw new Error('Unexpected request ' + path);
	};
	const masterPath = join(dir, 'master.mp4');
	writeFileSync(masterPath, bytes);
	return {
		calls, setups,
		attach(generation = readBroadcastStateFile(dir, true)[compId].attachmentGeneration, target = channelId,
			verifyCurrent: () => Promise<boolean> = async () => true, inputsUnchanged = () => true) {
			return manager.attachChannel({
				outDir: dir, compId, channelId: target, broadcasterDid, generation, verifyCurrent, inputsUnchanged, fetchFn
			});
		},
		attachments: () => calls.filter(p => p.endsWith('/add-to-channel')),
		async run(publishToBroadcaster: boolean | null = true) {
			// A ready record can be visible while the upload still owns the attachment lock.
			const finished = Promise.withResolvers<void>();
			const unsubscribe = manager.onUploadFinished(finished.resolve);
			try {
				await manager.startPublish({ outDir: dir, compId, title: 'Fixture', entries: [],
					channelId, channelName: 'Chosen channel', publishToBroadcaster: publishToBroadcaster ?? undefined, fetchFn,
					planDigest: 'a'.repeat(64), masterPath, masterSha256: createHash('sha256').update(bytes).digest('hex')
				});
				await finished.promise;
				const record = readBroadcastStateFile(dir)[compId];
				expect(['failed', 'published_to_broadcaster', 'ready_for_broadcast', 'encoding_hls'])
					.toContain(record?.phase);
				return record;
			} finally {
				unsubscribe();
			}
		},
		async poll(next: Record<string, unknown>) {
			status = next;
			return (await manager.getStatus(dir, compId, { pollRemoteHls: true, fetchFn }))[compId];
		}
	};
}

describe('wheel upload and channel readiness', () => {
	it('preserves the upload preference but requires a separate confirmation after fresh HLS readiness', async () => {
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
		expect(record).toMatchObject({ phase: 'encoding_hls', channelId, channelAttachStatus: 'none' });
		expect(readFileSync(join(dir, 'broadcast-publish-state.json'), 'utf8')).not.toContain(email);
		expect(h.attachments()).toHaveLength(0);
		expect(manager.hasActiveHlsWatcher(dir)).toBe(true);
		await h.poll({ success: true, hlsStatus: 'ready', publicationReadiness: { ready: false } });
		await h.poll({ success: true });
		expect(h.attachments()).toHaveLength(0);
		const ready = { success: true, hlsStatus: 'ready', publicationReadiness: { ready: true } };
		await expect(h.attach()).rejects.toMatchObject({ status: 409 });
		expect(await h.poll(ready)).toMatchObject({ channelAttachStatus: 'none', completedAt: null });
		expect(h.attachments()).toHaveLength(0);
		expect(await h.attach()).toMatchObject({ channelAttachStatus: 'published', broadcastDid: base + 'broadcast:confirmed' });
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
		expect((await h.run()).phase).toBe('encoding_hls');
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
		await h.poll({ success: true, hlsStatus: 'ready' });
		await expect(h.attach()).rejects.toMatchObject({ code: 'attach_channel_unconfirmed' });
		expect(readBroadcastStateFile(dir, true)[compId].channelAttachStatus).toBe('failed');
		expect(h.calls.some(path => path.endsWith('/remove-from-channel'))).toBe(false);
	});
	it('does not accept a receipt for a different Registry environment', async () => {
		const h = harness({ broadcastDid: 'did:webvh:dev.ocmeregistry.com:broadcast:wrong' });
		await h.run();
		await h.poll({ success: true, hlsStatus: 'ready' });
		await expect(h.attach()).rejects.toMatchObject({ code: 'attach_channel_unconfirmed' });
		expect(readBroadcastStateFile(dir, true)[compId].channelAttachStatus).toBe('failed');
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

	const link = { success: true, showWheelHlsStatus: 'ready' };
	const broadcastDid = base + 'broadcast:confirmed';
	const broadcast = { id: broadcastDid, broadcastDid, channelId };
	const receipt = { success: true, deferred: false, data: { playlistId: playlist, channelId, broadcasterDid, broadcast } };
	const state = () => readBroadcastStateFile(dir, true)[compId];

	it.each(['attachmentScope', 'attachmentActor', 'attachmentGeneration'] as const)(
		'holds an already-ready playlist missing %s across re-sync and restart', async field => {
			const h = harness({ link });
			const legacy = await h.run(false);
			delete legacy[field];
			writeFileSync(join(dir, 'broadcast-publish-state.json'), JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1', records: { [compId]: legacy }
			}));
			await manager.reconcileInterruptedJobs(dir);
			await expect(h.run()).rejects.toMatchObject({ status: 409 });
			await expect(h.attach()).rejects.toThrow();
			await manager.recordExternalFailure(dir, compId, 'retry refused', { planDigest: 'changed' });
			expect(state()).toEqual(legacy);
			expect(h.calls.filter(path => path.endsWith('/playlists'))).toHaveLength(1);
			expect(h.attachments()).toHaveLength(0);
		}
	);

	it.each(['actorId', 'sub', 'siteDid', 'plane', 'email', 'domain'] as const)(
		'refuses a same-URL re-sync under a changed %s without rebinding the saved playlist', async field => {
			let changed = false;
			const newSource = {
				showrunnerDid: owner.replace('prod.', 'did.'), siteDid: site.replace('prod.', 'did.')
			};
			const updates = {
				actorId: { actorId: 'other' }, sub: { sub: 'other' },
				siteDid: { siteDid: owner + ':site:other' }, plane: {},
				email: { email: 'other@fixture.invalid' }, domain: { did: newSource.showrunnerDid, siteDid: newSource.siteDid }
			};
			const h = harness({ link, binding: async () => Response.json({
				...await wheelBinding('fixture', email).json(), ...(changed ? updates[field] : {})
			}) });
			const original = await h.run();
			changed = true;
			if (field === 'plane') setSession({ plane: 'dev' });
			else if (field === 'domain') setSession(newSource);
			else if (field === 'email' || field === 'siteDid') setSession(updates[field]);
			await expect(h.run()).rejects.toMatchObject({ status: 409 });
			await expect(h.attach()).rejects.toThrow();
			await manager.recordExternalFailure(dir, compId, 'retry refused', { planDigest: 'changed' });
			expect(state()).toEqual(original);
			expect(h.calls.filter(path => path.endsWith('/playlists'))).toHaveLength(1);
			expect(h.attachments()).toHaveLength(0);
		}
	);

	it('allows the original actor and source to resume with a new confirmation', async () => {
		const h = harness({ link });
		const original = await h.run();
		const resumed = await h.run();
		expect(resumed).toMatchObject({
			playlistId: original.playlistId, attachmentScope: original.attachmentScope,
			attachmentActor: original.attachmentActor
		});
		expect(resumed.attachmentGeneration).not.toBe(original.attachmentGeneration);
		expect(h.calls.filter(path => path.endsWith('/playlists'))).toHaveLength(1);
		await expect(h.attach(original.attachmentGeneration)).rejects.toMatchObject({ status: 409 });
		expect(await h.attach()).toMatchObject({ channelAttachStatus: 'published' });
		expect(h.attachments()).toHaveLength(1);
	});

	it('refuses a same-revision file replacement during the final asynchronous master check', async () => {
		const h = harness({ link });
		const original = await h.run();
		let replaced = false;
		const unchanged = vi.fn(() => !replaced);
		await expect(h.attach(original.attachmentGeneration, channelId, async () => {
			if (state().channelAttachStatus === 'failed') replaced = true;
			return true;
		}, unchanged)).rejects.toMatchObject({ status: 409 });
		expect(unchanged).toHaveBeenCalledTimes(2);
		expect(state()).toMatchObject({ channelAttachStatus: 'failed', completedAt: null });
		expect(h.attachments()).toHaveLength(0);
	});

	it('rechecks the saved compilation after the dispatch marker and hold are durable', async () => {
		const h = harness({ link });
		const original = await h.run();
		const verify = vi.fn(async () => state().channelAttachStatus === 'none');
		await expect(h.attach(original.attachmentGeneration, channelId, verify)).rejects.toMatchObject({ status: 409 });
		expect(verify).toHaveBeenCalledTimes(2);
		expect(state()).toMatchObject({ channelAttachStatus: 'failed', completedAt: null });
		await expect(h.attach()).rejects.toThrow();
		expect(h.attachments()).toHaveLength(0);
	});

	it.each([true, false, null])('never auto-attaches at immediate readiness with flag %s', async flag => {
		const h = harness({ link });
		expect(await h.run(flag)).toMatchObject({
			phase: 'ready_for_broadcast', channelId: flag ? channelId : null, completedAt: null
		});
		expect(h.attachments()).toHaveLength(0);
	});

	it.each([401, 408, 409, 429, 500, 502, 503, 504, 'timeout', 'dropped', 'invalid JSON'])(
		'holds one dispatch through %s, restart, new login, re-sync and a second target', async fault => {
			let beforeReply;
			const h = harness({ link, onAdd: () => {
				beforeReply = state();
				if (fault === 'dropped') throw new TypeError('network');
				if (fault === 'timeout') throw new DOMException('timeout', 'TimeoutError');
				if (typeof fault === 'string') return new Response('{');
				return Response.json({ success: false, error: 'private upstream detail' }, { status: fault });
			} });
			const original = await h.run();
			await expect(h.attach()).rejects.toMatchObject({ code: 'attach_channel_unconfirmed' });
			expect(beforeReply).toMatchObject({
				attachmentOwner: broadcasterDid, attachmentGeneration: original.attachmentGeneration, channelId,
				channelAttachRetryable: false, channelAttachStatus: 'failed', completedAt: null
			});
			expect(h.calls.at(-1)).toMatch(/add-to-channel$/u);
			setSession();
			await manager.reconcileInterruptedJobs(dir);
			await manager.recordExternalFailure(dir, compId, 'new plan', { planDigest: 'other' });
			await h.poll({ success: true, hlsStatus: 'ready' });
			await expect(h.attach()).rejects.toThrow();
			await expect(h.attach(original.attachmentGeneration, 'other')).rejects.toThrow();
			await expect(h.run()).rejects.toThrow();
			expect(state()).toEqual(beforeReply);
			expect(h.attachments()).toHaveLength(1);
			expect(h.calls.some(p => /airings|remove-from-channel|refresh/u.test(p))).toBe(false);
		}
	);

	it('refuses early attachment while a ready write finishes, then holds an invalid receipt', async () => {
		const ready = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const write = atomicFile.writeJsonAtomic;
		const spy = vi.spyOn(atomicFile, 'writeJsonAtomic').mockImplementation(async (...args) => {
			await write(...args);
			if (args[0] === join(dir, 'broadcast-publish-state.json') && state().phase === 'ready_for_broadcast') {
				ready.resolve();
				await release.promise;
			}
		});
		const h = harness({ link, onAdd: () => Response.json({
			...receipt, data: { ...receipt.data, broadcast: { id: 'opaque-id' } }
		}) });
		const publishing = h.run();
		try {
			await Promise.race([ready.promise, publishing]);
			expect(state().phase).toBe('ready_for_broadcast');
			await expect(h.attach()).rejects.toMatchObject({ status: 409, message: expect.stringContaining('busy') });
			expect(h.attachments()).toHaveLength(0);
		} finally {
			release.resolve();
			spy.mockRestore();
			await publishing;
		}
		await expect(h.attach()).rejects.toMatchObject({ status: 502, code: 'attach_channel_unconfirmed' });
		expect(h.attachments()).toHaveLength(1);
		expect(state()).toMatchObject({ channelAttachStatus: 'failed', channelAttachRetryable: false });
		expect(state().broadcastDid).toBeUndefined();
	});

	it.each([
		{ playlistId: 'other' }, { channelId: 'other' }, { broadcasterDid: base + 'broadcaster:other' },
		{ playlistId: undefined }, { channelId: undefined }, { broadcasterDid: undefined },
		{ broadcast: { ...broadcast, channelId: 'other' } }, { broadcast: { ...broadcast, id: 'other' } },
		{ broadcast: undefined }, { broadcast: { id: 'opaque-id' } }
	])('holds a conflicting or incomplete receipt %j', async change => {
		const h = harness({ link, onAdd: () => Response.json({ ...receipt, data: { ...receipt.data, ...change } }) });
		await h.run();
		await expect(h.attach()).rejects.toMatchObject({ status: 502 });
		expect(state().broadcastDid).toBeUndefined();
		expect(h.attachments()).toHaveLength(1);
	});

	it.each([
		{ deferred: true }, { code: 'WHEEL_NOT_READY', informational: true }, { code: 'CHANNEL_ATTACHED' }
	])('does not replay an ambiguous 409 %j', async reply => {
		const h = harness({ link, onAdd: () => Response.json({ success: false, ...reply }, { status: 409 }) });
		await h.run();
		await expect(h.attach()).rejects.toMatchObject({ status: 409 });
		await h.poll({ success: true, hlsStatus: 'ready' });
		expect(state().broadcastDid).toBeUndefined();
		expect(h.attachments()).toHaveLength(1);
		expect(h.calls.at(-1)).toMatch(/add-to-channel$/u);
	});

	it('permits a fresh confirmation of the same target after a proven pre-dispatch refusal', async () => {
		let attempts = 0;
		const h = harness({ link, onAdd: () => ++attempts === 1
			? Response.json({ success: false, preDispatch: true, requestId: 'fixture' }, { status: 502 })
			: Response.json(receipt) });
		const first = await h.run();
		await expect(h.attach()).rejects.toMatchObject({ code: 'attach_channel_pre_dispatch' });
		const retry = state();
		expect(retry.attachmentGeneration).not.toBe(first.attachmentGeneration);
		await expect(h.attach(first.attachmentGeneration)).rejects.toThrow();
		await expect(h.attach(retry.attachmentGeneration, 'sibling')).rejects.toThrow();
		expect(h.attachments()).toHaveLength(1);
		expect(await h.attach()).toMatchObject({ broadcastDid, channelAttachStatus: 'published' });
		await expect(h.run()).rejects.toThrow();
		expect(state().broadcastDid).toBe(broadcastDid);
		expect(h.attachments()).toHaveLength(2);
	});

	it('blocks a replay from an older state file after a dropped response', async () => {
		const h = harness({ link, onAdd: () => { throw new TypeError('network'); } });
		const prior = await h.run();
		await expect(h.attach()).rejects.toThrow('unconfirmed');
		writeFileSync(join(dir, 'broadcast-publish-state.json'), JSON.stringify({
			schema: 'aimvs-broadcast-publish-state/v1', records: { [compId]: prior }
		}));
		await expect(h.attach()).rejects.toThrow('unconfirmed');
		await expect(h.run()).rejects.toThrow('existing channel operation');
		expect(h.attachments()).toHaveLength(1);
	});

	it('refuses a second tab during preflight and a stale revision before dispatch', async () => {
		const h = harness({ link });
		const rec = await h.run();
		const first = h.attach(rec.attachmentGeneration, channelId, async () => false);
		await expect(h.attach()).rejects.toThrow('busy');
		await expect(h.attach(rec.attachmentGeneration, 'sibling')).rejects.toThrow('busy');
		await expect(first).rejects.toThrow('changed');
		expect(h.attachments()).toHaveLength(0);
		expect(state()).toEqual(rec);
	});

	it('rejects a fallback channel and suppresses a 401 without refresh or dispatch', async () => {
		const opts = { link, picker: () => Response.json({ success: true, source: 'fallback', channels: [
			{ id: channelId, name: 'Chosen channel', status: 'active', broadcasterDID: broadcasterDid }
		] }) };
		const h = harness(opts);
		await h.run();
		await expect(h.attach()).rejects.toThrow('owner');
		opts.picker = () => Response.json({ success: false }, { status: 401 });
		await expect(h.attach()).rejects.toThrow('owner');
		expect(h.attachments()).toHaveLength(0);
		expect(h.calls.at(-1)).toBe('/api/showrunner/channels');
	});

	it('refuses revoked access and changed destination ownership', async () => {
		const opts = { link, role: 'admin', picker: undefined as (() => Response) | undefined };
		const h = harness(opts);
		await h.run();
		opts.role = 'member';
		await expect(h.attach()).rejects.toThrow('membership');
		opts.role = 'admin';
		opts.picker = () => Response.json({ success: true, source: 'registry', channels: [
			{ id: channelId, status: 'active', broadcasterDID: base + 'broadcaster:other' }
		] });
		await expect(h.attach()).rejects.toThrow('owner');
		expect(h.attachments()).toHaveLength(0);
	});

	it.each(['delete', 'replace', 'change'])('does not overwrite a concurrent %s during Add', async action => {
		const h = harness({ link, onAdd: async () => {
			await h.poll({ success: true, hlsStatus: 'ready' });
			const changed = action === 'replace' ? { ...state(), playlistId: 'replacement' } : { ...state(), hlsPercent: 80 };
			writeFileSync(join(dir, 'broadcast-publish-state.json'), JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1', records: action === 'delete' ? {} : { [compId]: changed }
			}));
			return Response.json(receipt);
		} });
		await h.run();
		await expect(h.attach()).rejects.toMatchObject({ status: 409, broadcastDid,
			code: action === 'delete' ? 'showrunner_wheel_record_deleted' : 'showrunner_wheel_record_replaced' });
		if (action === 'delete') expect(state()).toBeUndefined();
		else if (action === 'replace') expect(state()?.playlistId).toBe('replacement');
		else expect(state()?.hlsPercent).toBe(80);
		expect(h.calls.at(-1)).toMatch(/add-to-channel$/u);
	});
});
