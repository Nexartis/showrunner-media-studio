// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StoredDesktopShowrunnerSession } from '../../src/lib/server/local-showrunner-session';
import { broadcastHistoryCachePath, buildBroadcastDiscoveryReport, getBroadcastHistory, readCachedBroadcastHistory, resolveDefaultChannelOrigin } from '../../src/lib/server/showrunner-broadcast-history';

describe('resolveDefaultChannelOrigin', () => {
	it('maps Channel 1 musicvideoshow.ai hosts to musicvideochannel.ai', () => {
		expect(resolveDefaultChannelOrigin('https://musicvideoshow.ai')).toBe(
			'https://musicvideochannel.ai'
		);
		expect(resolveDefaultChannelOrigin('https://dev.musicvideoshow.ai')).toBe(
			'https://dev.musicvideochannel.ai'
		);
	});

	it('maps Channel 2 Action! Dirt, Surf, Snow showrunners to dirtsurfsnow.com', () => {
		for (const origin of [
			'https://surfingvideos.link',
			'https://redrocksrule.link',
			'https://popfilms.link',
			'https://mythosengine.link',
			'https://boutscout.link'
		]) {
			expect(resolveDefaultChannelOrigin(origin)).toBe('https://dirtsurfsnow.com');
		}
	});

	it('maps CH 04–CH 09 showrunners and Topology Pattern B upload.<apex> hosts to their companion broadcasters', () => {
		expect(resolveDefaultChannelOrigin('https://upload.thesoundroom.link')).toBe(
			'https://thesoundroom.link'
		);
		expect(resolveDefaultChannelOrigin('https://spacetimeengine.link')).toBe(
			'https://solunaria.link'
		);
		expect(resolveDefaultChannelOrigin('https://captainbrak.link')).toBe(
			'https://desertshack.link'
		);
		expect(resolveDefaultChannelOrigin('https://futureshow.link')).toBe('https://eacc.tv');
		expect(resolveDefaultChannelOrigin('https://showrunner.link')).toBe(
			'https://broadcastcubi.link'
		);
		expect(resolveDefaultChannelOrigin('https://upload.eacc.tv')).toBe('https://eacc.tv');
		expect(resolveDefaultChannelOrigin('https://upload.livewellchannel.com')).toBe(
			'https://livewellchannel.com'
		);
	});

	it('returns empty string for unknown or invalid hosts', () => {
		expect(resolveDefaultChannelOrigin('https://other-showrunner.example')).toBe('');
		expect(resolveDefaultChannelOrigin('')).toBe('');
		expect(resolveDefaultChannelOrigin('not-a-url')).toBe('');
	});
});

const renew = vi.hoisted(() => vi.fn());
vi.mock('../../src/lib/server/local-showrunner-session', () => ({
	readStoredDesktopSession: () => null,
	ensureFreshDesktopSession: async ({ session }: { session: StoredDesktopShowrunnerSession }) => ({
		ok: true, session
	}),
	absorbDesktopSetCookieRotation: (_: Response, session: StoredDesktopShowrunnerSession) => session,
	refreshDesktopShowrunnerTokens: renew,
	buildDesktopAuthHeaders: () => ({})
}));

const session: StoredDesktopShowrunnerSession = {
	schemaVersion: 1, plane: 'prod', email: 'operator@example.test', accessToken: '', refreshToken: '',
	showrunnerDid: 'did:example:show', showrunnerSlug: 'show', showrunnerName: 'Show',
	siteDid: 'did:example:site', siteSlug: 'site', siteLabel: 'site',
	showrunnerBaseUrl: 'https://show.example.test', role: 'producer',
	connectedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z'
};
const playlistUrl = 'https://show.example.test/api/showrunner/playlists?includeAll=true';
const inventory = { success: true, data: Array.from({ length: 40 }, (_, index) => ({
	id: 'playlist-' + index, playlistDid: 'did:example:playlist-' + index,
	status: 'approved', updatedAt: session.updatedAt,
	broadcastSchedule: [{ contentDid: 'did:example:clip', title: 'Winter' }]
})) };
const folders: string[] = [];
function fixture() {
	const outDir = mkdtempSync(join(tmpdir(), 'inventory-'));
	folders.push(outDir);
	const fetchImpl = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(inventory));
	return { outDir, session, forceRefresh: true, fetchImpl };
}
afterEach(() => {
	for (const path of folders.splice(0)) rmSync(path, { recursive: true, force: true });
	renew.mockReset();
});

describe('bounded playlist refresh', () => {
	it('coalesces concurrent refreshes without per-playlist reads or invented evidence', async () => {
		const options = fixture();
		const results = await Promise.all(Array.from({ length: 12 }, () => getBroadcastHistory(options)));
		expect(options.fetchImpl.mock.calls.map(([url]) => url)).toEqual([playlistUrl]);
		for (const snapshot of results) {
			expect(snapshot.source).toBe('live');
			expect(snapshot.episodes).toHaveLength(40);
			expect(snapshot.episodes.every(e => e.airingCount === null && e.neverAired === null)).toBe(true);
			expect(snapshot.totals.totalVerifiedAirings).toBeNull();
			expect(snapshot.byContentDid['did:example:clip']).toMatchObject({
				airingCount: null, lastAiredAt: null, neverAired: null, playlistAppearances: 40
			});
			expect(buildBroadcastDiscoveryReport(snapshot, [{ id: 'clip', contentDid: 'did:example:clip' }]))
				.toMatchObject({ unplayedGems: [], restedClassics: [], greatestHits: [], totals: { localWithHistory: 0 } });
		}
		expect((await getBroadcastHistory({ ...options, forceRefresh: false })).source).toBe('cache');
		expect(options.fetchImpl).toHaveBeenCalledTimes(1);
	});

	it.each([401, 403, 429, 500, 503])('stops at HTTP %i without optional calls', async status => {
		const options = fixture();
		renew.mockResolvedValue({ ok: false });
		options.fetchImpl.mockImplementation(async () => new Response(null, { status }));
		const snapshot = await getBroadcastHistory({ ...options, channelOrigin: 'https://channel.example.test' });
		expect(snapshot.source).toBe('offline');
		expect(options.fetchImpl).toHaveBeenCalledTimes(1);
		expect(renew).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
		expect(buildBroadcastDiscoveryReport(snapshot, [{ id: 'unknown' }]).unplayedGems).toEqual([]);
		expect(snapshot.totals.totalVerifiedAirings).toBeNull();
	});

	it('limits a login refresh to one second request, even after a second 401', async () => {
		const options = fixture();
		renew.mockResolvedValue({ ok: true, session });
		options.fetchImpl.mockImplementation(async () => new Response(null, { status: 401 }));
		expect((await getBroadcastHistory(options)).source).toBe('offline');
		expect(options.fetchImpl).toHaveBeenCalledTimes(2);
		expect(renew).toHaveBeenCalledTimes(1);
	});

	it('keeps unknown history after malformed or unavailable inventory and accepts an empty list', async () => {
		const options = fixture();
		options.fetchImpl.mockResolvedValueOnce(Response.json({ data: [null] }))
			.mockResolvedValueOnce(Response.json({ success: false, data: [] }))
			.mockRejectedValueOnce(new Error('offline'))
			.mockResolvedValueOnce(Response.json({ success: true, data: [] }));
		for (const source of ['offline', 'offline', 'offline', 'live']) {
			expect((await getBroadcastHistory(options)).source).toBe(source);
		}
		expect(options.fetchImpl).toHaveBeenCalledTimes(4);
	});

	it('isolates scope, ignores old caches and limits fallback to matching sessions', async () => {
		const options = fixture();
		const snapshot = await getBroadcastHistory(options);
		const cached = () => readCachedBroadcastHistory(options.outDir, session);
		expect(await cached()).toEqual(snapshot);
		for (const changed of [{ role: 'viewer' }, { email: 'other@example.test' },
			{ siteDid: 'other' }, { showrunnerDid: 'other' }, { connectedAt: 'later' }, { siteDid: null }]) {
			expect(await readCachedBroadcastHistory(options.outDir, { ...session, ...changed })).toBeNull();
		}
		expect(await readCachedBroadcastHistory(options.outDir, session, 'https://channel.example.test')).toBeNull();
		expect(await readCachedBroadcastHistory(options.outDir, null)).toBeNull();
		options.fetchImpl.mockResolvedValueOnce(new Response(null, { status: 503 }))
			.mockResolvedValueOnce(new Response(null, { status: 401 }))
			.mockResolvedValueOnce(new Response(null, { status: 403 }));
		expect((await getBroadcastHistory(options)).source).toBe('cache');
		renew.mockResolvedValue({ ok: true, session: { ...session, siteDid: 'changed' } });
		expect((await getBroadcastHistory(options)).source).toBe('offline');
		expect((await getBroadcastHistory(options)).source).toBe('offline');
		writeFileSync(broadcastHistoryCachePath(options.outDir), JSON.stringify({ ...snapshot, inventoryScope: undefined }));
		expect(await cached()).toBeNull();
	});

	it('does not share inflight results across operators, sites or session revisions', async () => {
		const options = fixture();
		await Promise.all([{}, { updatedAt: 'later' }, { email: 'other@example.test' },
			{ siteDid: 'other' }, { plane: 'dev' as const }].map(change =>
			getBroadcastHistory({ ...options, session: { ...session, ...change } })));
		expect(options.fetchImpl).toHaveBeenCalledTimes(5);
	});

	it('accepts a frozen lineup as placement only, even if supplied with weekly slots', async () => {
		const options = fixture();
		options.fetchImpl.mockResolvedValueOnce(Response.json({ data: [] }))
			.mockResolvedValueOnce(Response.json({
				broadcasts: [{ id: 'show', items: [null, { frozenLineup: [{ contentDid: 'did:example:clip' }] }] }],
				slots: [{ broadcastId: 'show' }]
			}));
		const state = await getBroadcastHistory({ ...options, channelOrigin: 'https://channel.example.test' });
		expect(state.episodes[0]).toMatchObject({ neverAired: null, airingCount: null });
		expect(options.fetchImpl).toHaveBeenCalledTimes(2);
	});
});

describe('inventory access changes', () => {
	it('skips every read for a missing or incomplete session', async () => {
		const options = fixture();
		for (const invalid of [null, { ...session, siteDid: null }, { ...session, role: null }]) {
			expect((await getBroadcastHistory({ ...options, session: invalid })).source).toBe('offline');
		}
		expect(options.fetchImpl).not.toHaveBeenCalled();
	});

	it.each([401, 403])('invalidates the disk cache on %i until a successful inventory', async status => {
		const options = fixture();
		expect((await getBroadcastHistory(options)).source).toBe('live');
		renew.mockResolvedValue({ ok: false });
		options.fetchImpl.mockResolvedValueOnce(new Response(null, { status }))
			.mockResolvedValueOnce(new Response(null, { status: 503 }));
		expect((await getBroadcastHistory(options)).source).toBe('offline');
		expect(await readCachedBroadcastHistory(options.outDir, session)).toBeNull();
		expect((await getBroadcastHistory({ ...options, forceRefresh: false })).source).toBe('offline');
		expect((await getBroadcastHistory(options)).source).toBe('live');
		expect(await readCachedBroadcastHistory(options.outDir, session)).not.toBeNull();
	});
});

it('never serves the old playlist after a 401 and unsuccessful renewed request', async () => {
	const options = fixture();
	await getBroadcastHistory(options);
	renew.mockResolvedValue({ ok: true, session });
	options.fetchImpl.mockResolvedValueOnce(new Response(null, { status: 401 }))
		.mockResolvedValueOnce(new Response(null, { status: 503 }));
	expect((await getBroadcastHistory(options)).source).toBe('offline');
	expect(await readCachedBroadcastHistory(options.outDir, session)).toBeNull();
	options.fetchImpl.mockResolvedValueOnce(Response.json({ success: true, data: [] }));
	expect((await getBroadcastHistory(options)).episodes).toEqual([]);
	expect((await readCachedBroadcastHistory(options.outDir, session))?.episodes).toEqual([]);
});

it('keeps a newer denial in force while an older renewed request finishes the channel', async () => {
	const options = { ...fixture(), channelOrigin: 'https://channel.example.test' };
	const channel = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<void>();
	renew.mockResolvedValue({ ok: true, session: { ...session, updatedAt: 'renewed' } });
	options.fetchImpl.mockResolvedValueOnce(new Response(null, { status: 401 }))
		.mockResolvedValueOnce(Response.json(inventory))
		.mockImplementationOnce(() => {
			started.resolve();
			return channel.promise;
		})
		.mockResolvedValueOnce(new Response(null, { status: 403 }));
	const old = getBroadcastHistory(options);
	await started.promise;
	const newer = await getBroadcastHistory({ ...options, session: { ...session, updatedAt: 'renewed' } });
	expect(newer.source).toBe('offline');
	channel.resolve(Response.json({ broadcasts: [] }));
	expect((await old).source).toBe('offline');
	expect(await readCachedBroadcastHistory(options.outDir, session, options.channelOrigin)).toBeNull();
});

it('replaces removed playlists even if the optional channel is unavailable', async () => {
	const options = { ...fixture(), channelOrigin: 'https://channel.example.test' };
	options.fetchImpl.mockResolvedValueOnce(Response.json(inventory))
		.mockResolvedValueOnce(Response.json({ broadcasts: [] }))
		.mockResolvedValueOnce(Response.json({ data: [] }))
		.mockResolvedValueOnce(new Response(null, { status: 503 }));
	expect((await getBroadcastHistory(options)).episodes).toHaveLength(40);
	const empty = await getBroadcastHistory(options);
	expect(empty.warnings).toHaveLength(1);
	expect(empty.episodes).toEqual([]);
	expect((await readCachedBroadcastHistory(options.outDir, session, options.channelOrigin))?.episodes).toEqual([]);
});

it('cannot fall back to a removed playlist after a newer revision commits', async () => {
	const options = fixture();
	await getBroadcastHistory(options);
	const delayed = Promise.withResolvers<Response>();
	const started = Promise.withResolvers<void>();
	options.fetchImpl.mockImplementationOnce(() => {
		started.resolve();
		return delayed.promise;
	}).mockResolvedValueOnce(Response.json({ data: [] }));
	const old = getBroadcastHistory(options);
	await started.promise;
	const newer = await getBroadcastHistory({ ...options, session: { ...session, updatedAt: 'renewed' } });
	expect(newer.episodes).toEqual([]);
	delayed.resolve(new Response(null, { status: 503 }));
	expect((await old).source).toBe('offline');
	expect((await readCachedBroadcastHistory(options.outDir, session))?.episodes).toEqual([]);
});

describe('concurrent refreshes with a warm inventory', () => {
	it.each([401, 403, 429, 503])('shares a fast HTTP %i failure before disk reads can fan out', async status => {
		const options = { ...fixture(), channelOrigin: 'https://channel.example.test' };
		options.fetchImpl.mockResolvedValueOnce(Response.json(inventory))
			.mockResolvedValueOnce(Response.json({ broadcasts: [] }));
		expect((await getBroadcastHistory(options)).episodes).toHaveLength(40);

		renew.mockResolvedValue({ ok: false });
		options.fetchImpl.mockClear().mockImplementation(async () => new Response(null, { status }));
		const results = await Promise.all(Array.from({ length: 12 }, () => getBroadcastHistory(options)));
		expect(options.fetchImpl.mock.calls.map(([url]) => url)).toEqual([playlistUrl]);
		expect(renew).toHaveBeenCalledTimes(status === 401 ? 1 : 0);
		const denied = status === 401 || status === 403;
		for (const result of results) {
			expect(result.source).toBe(denied ? 'offline' : 'cache');
			expect(result.episodes).toHaveLength(denied ? 0 : 40);
			expect(result.totals.totalVerifiedAirings).toBeNull();
		}

		options.fetchImpl.mockResolvedValueOnce(Response.json({ data: [] }))
			.mockResolvedValueOnce(Response.json({ broadcasts: [] }));
		expect((await getBroadcastHistory(options)).episodes).toEqual([]);
		expect(options.fetchImpl.mock.calls.map(([url]) => url)).toEqual([
			playlistUrl, playlistUrl, 'https://channel.example.test/api/broadcasts'
		]);
	});

	it('keeps cache eligibility per caller during a forced request', async () => {
		const options = fixture();
		await getBroadcastHistory(options);
		const response = Promise.withResolvers<Response>();
		const started = Promise.withResolvers<void>();
		options.fetchImpl.mockClear().mockImplementation(() => {
			started.resolve();
			return response.promise;
		});
		const normal = { ...options, forceRefresh: false };
		const hit = getBroadcastHistory(normal);
		const force = getBroadcastHistory(options);
		await started.promise;
		expect((await hit).source).toBe('cache');
		expect((await getBroadcastHistory(normal)).episodes).toHaveLength(40);
		const expired = getBroadcastHistory({ ...normal, ttlMs: 0 });
		const repeat = getBroadcastHistory(options);
		response.resolve(Response.json({ data: [] }));
		for (const result of await Promise.all([force, expired, repeat])) {
			expect(result.source).toBe('live');
			expect(result.episodes).toEqual([]);
		}
		expect(options.fetchImpl.mock.calls.map(([url]) => url)).toEqual([playlistUrl]);
	});
});
