// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	absorbDesktopSetCookieRotation,
	clearStoredDesktopSession,
	pollDesktopSentinelLogin,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	selectDesktopShowrunner,
	startDesktopSentinelLogin,
	toPublicDesktopSession,
	validateDesktopShowrunnerUrl,
	writeStoredDesktopSession
} from '../../src/lib/server/local-showrunner-session';
import { fetchLiveShowrunnerCommand } from '../../src/lib/server/showrunner-live';

const tempDirs: string[] = [];

function makeSessionPath(): string {
	const dir = mkdtempSync(join(tmpdir(), 'showrunner-session-test-'));
	tempDirs.push(dir);
	return join(dir, 'showrunner-connection.json');
}

function jsonRes(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop()!;
		rmSync(dir, { recursive: true, force: true });
	}
	vi.unstubAllGlobals();
});

describe('Desktop multi-Showrunner Sentinel session', () => {
	it('validates https Showrunner URLs and rejects credentials or bad schemes', () => {
		expect(validateDesktopShowrunnerUrl('musicvideoshow.ai')).toMatchObject({
			ok: true,
			origin: 'https://musicvideoshow.ai',
			host: 'musicvideoshow.ai'
		});
		expect(validateDesktopShowrunnerUrl('http://127.0.0.1:5173')).toMatchObject({
			ok: true,
			origin: 'http://127.0.0.1:5173'
		});
		expect(validateDesktopShowrunnerUrl('http://example.com').ok).toBe(false);
		expect(validateDesktopShowrunnerUrl('https://user:pass@example.com').ok).toBe(false);
	});

	it('completes passwordless Sentinel start -> poll -> claim -> select and never exposes tokens publicly', async () => {
		const sessionPath = makeSessionPath();
		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url.includes('/api/auth/login') || url.includes('/login')) {
				return jsonRes({
					code: 0,
					success: true,
					transactionId: 'tx-123',
					clientToken: 'ct-456'
				});
			}
			if (url.includes('/status') || url.includes('/poll')) {
				return jsonRes({ code: 0, success: true, status: 'completed' });
			}
			if (url.includes('/claim')) {
				return jsonRes({
					code: 0,
					success: true,
					access_token: 'fixture-access-jwt',
					refresh_token: 'fixture-refresh-jwt'
				});
			}
			if (url.endsWith('/api/sites')) {
				return jsonRes({
					success: true,
					data: {
						sites: [
							{
								site_did: 'did:webvh:site:alpha',
								showrunner_did: 'did:webvh:showrunner:alpha',
								showrunner_slug: 'alpha-show',
								site_slug: 'prod',
								name: 'Alpha Show',
								domain: 'alpha.example.com',
								status: 'active'
							}
						],
						total: 1
					}
				});
			}
			if (url.endsWith('/api/showrunners')) {
				return jsonRes({
					success: true,
					data: {
						showrunners: [
							{
								did: 'did:webvh:showrunner:alpha',
								slug: 'alpha-show',
								name: 'Alpha Music Show',
								status: 'active'
							}
						],
						total: 1
					}
				});
			}
			if (url === 'https://alpha.example.com/api/session-binding') {
				return jsonRes({
					ok: true,
					schemaVersion: 'showrunner-session-binding/1',
					authenticated: true,
					actorId: 'actor-1',
					sub: 'sub-1',
					email: 'producer@alpha.example.com',
					did: 'did:webvh:showrunner:alpha',
					siteDid: 'did:webvh:site:alpha',
					role: 'producer',
					membershipStatus: 'active',
					ownerFallback: false,
					resolvedAt: '2026-12-02T00:00:00.000Z',
					source: 'sentinel-validate'
				});
			}
			if (url.startsWith('https://alpha.example.com/api/showrunner/content/list')) {
				return jsonRes({
					success: true,
					data: [
						{
							did: 'did:webvh:content:track-1',
							title: 'Midnight Pulse',
							creatorName: 'Nova',
							durationSeconds: 180,
							genre: 'music_video'
						}
					]
				});
			}
			if (url.startsWith('https://alpha.example.com/api/showrunner/assignments')) {
				return jsonRes({ success: true, data: [] });
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}) as unknown as typeof fetch;

		const started = await startDesktopSentinelLogin({
			email: 'producer@alpha.example.com',
			plane: 'prod',
			fetchFn: fetchMock
		});
		expect(started.ok).toBe(true);
		if (!started.ok) return;

		const polled = await pollDesktopSentinelLogin({
			pendingId: started.pendingId,
			sessionPath,
			fetchFn: fetchMock
		});
		expect(polled.ok).toBe(true);
		if (!polled.ok) return;
		expect(polled.status).toBe('completed');
		expect(polled.showrunners?.length).toBe(1);

		const stored = readStoredDesktopSession(sessionPath);
		expect(stored?.accessToken).toBe('fixture-access-jwt');
		expect(statSync(sessionPath).mode & 0o777).toBe(0o600);

		const pub = toPublicDesktopSession(stored);
		expect(JSON.stringify(pub)).not.toContain('fixture-access-jwt');
		expect(JSON.stringify(pub)).not.toContain('fixture-refresh-jwt');

		const selected = await selectDesktopShowrunner({
			showrunnerBaseUrl: 'https://alpha.example.com',
			showrunnerDid: 'did:webvh:showrunner:alpha',
			showrunnerName: 'Alpha Music Show',
			sessionPath,
			fetchFn: fetchMock
		});
		expect(selected.ok).toBe(true);
		if (!selected.ok) return;
		expect(selected.session.connected).toBe(true);
		expect(selected.session.showrunnerName).toBe('Alpha Music Show');

		// Live command reads directly using the saved desktop Showrunner session
		const live = await fetchLiveShowrunnerCommand({
			mode: 'local',
			sessionPath,
			fetchFn: fetchMock
		});
		expect(live.source).toBe('live');
		expect(live.items[0].title).toBe('Midnight Pulse');

		expect(clearStoredDesktopSession(sessionPath)).toBe(true);
		expect(readStoredDesktopSession(sessionPath)).toBeNull();
	});

	it('rotates and persists tokens on refresh', async () => {
		const sessionPath = makeSessionPath();
		const started = await startDesktopSentinelLogin({
			email: 'laura@musicvideoshow.ai',
			plane: 'prod',
			fetchFn: vi.fn(async () =>
				jsonRes({ code: 0, success: true, transactionId: 'tx-r', clientToken: 'ct-r' })
			) as unknown as typeof fetch
		});
		expect(started.ok).toBe(true);
		if (!started.ok) return;

		await pollDesktopSentinelLogin({
			pendingId: started.pendingId,
			sessionPath,
			fetchFn: vi.fn(async (input: RequestInfo | URL) => {
				const url = String(input);
				if (url.includes('/status') || url.includes('/poll')) {
					return jsonRes({ code: 0, success: true, status: 'completed' });
				}
				if (url.includes('/claim')) {
					return jsonRes({
						code: 0,
						success: true,
						access_token: 'old-access',
						refresh_token: 'old-refresh'
					});
				}
				return jsonRes({ success: false }, 404);
			}) as unknown as typeof fetch
		});

		const refreshed = await refreshDesktopShowrunnerTokens({
			sessionPath,
			fetchFn: vi.fn(async () =>
				jsonRes({
					code: 0,
					success: true,
					access_token: 'new-access',
					refresh_token: 'new-refresh'
				})
			) as unknown as typeof fetch
		});
		expect(refreshed.ok).toBe(true);
		if (!refreshed.ok) return;
		expect(readStoredDesktopSession(sessionPath)?.accessToken).toBe('new-access');
		expect(readStoredDesktopSession(sessionPath)?.refreshToken).toBe('new-refresh');
	});

	it('absorbs rotated access_token and refresh_token Set-Cookie headers during long downloads', () => {
		const sessionPath = makeSessionPath();
		const initial = {
			schemaVersion: 1 as const,
			plane: 'prod' as const,
			email: 'laura@musicvideoshow.ai',
			accessToken: 'a-1',
			refreshToken: 'r-1',
			showrunnerDid: null,
			showrunnerSlug: 'musicvideoshow.ai',
			showrunnerName: 'AIMVS',
			siteSlug: null,
			siteLabel: null,
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			role: 'producer',
			connectedAt: '2026-12-02T00:00:00.000Z',
			updatedAt: '2026-12-02T00:00:00.000Z'
		};
		writeStoredDesktopSession(initial, sessionPath);

		const headers = new Headers();
		headers.append('set-cookie', 'access_token=a-2; Path=/; HttpOnly; Secure; SameSite=Lax');
		headers.append('set-cookie', 'refresh_token=r-2; Path=/; HttpOnly; Secure; SameSite=Lax');
		const response = new Response('ok', { status: 200, headers });

		const updated = absorbDesktopSetCookieRotation(response, initial, sessionPath);
		expect(updated.accessToken).toBe('a-2');
		expect(updated.refreshToken).toBe('r-2');
		expect(readStoredDesktopSession(sessionPath)?.refreshToken).toBe('r-2');
	});

	it('persists canonical siteDid and derived siteSlug from /api/session-binding on custom-URL connect', async () => {
		const sessionPath = makeSessionPath();
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'producer@mythosengine.link',
				accessToken: 'fixture-access-jwt',
				refreshToken: 'fixture-refresh-jwt',
				showrunnerDid: null,
				showrunnerSlug: null,
				showrunnerName: null,
				siteDid: null,
				siteSlug: null,
				siteLabel: null,
				showrunnerBaseUrl: null,
				role: null,
				connectedAt: '2026-12-07T00:00:00.000Z',
				updatedAt: '2026-12-07T00:00:00.000Z'
			},
			sessionPath
		);

		const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
			const url = String(input);
			if (url === 'https://mythosengine.link/api/session-binding') {
				return jsonRes({
					ok: true,
					schemaVersion: 'showrunner-session-binding/1',
					authenticated: true,
					actorId: 'actor-w1b7',
					sub: 'actor-w1b7',
					email: 'producer@mythosengine.link',
					did: 'did:webvh:prod.ocmeregistry.com:showrunner:w1b7',
					siteDid: 'did:webvh:prod.ocmeregistry.com:showrunner:w1b7:site:w1b7',
					role: 'admin',
					membershipStatus: 'active',
					ownerFallback: true,
					resolvedAt: '2026-12-07T11:45:00.000Z',
					source: 'sentinel-validate'
				});
			}
			throw new Error(`Unexpected fetch: ${url}`);
		}) as unknown as typeof fetch;

		const selected = await selectDesktopShowrunner({
			showrunnerBaseUrl: 'https://mythosengine.link',
			sessionPath,
			fetchFn: fetchMock
		});
		expect(selected.ok).toBe(true);
		if (!selected.ok) return;

		expect(selected.session.showrunnerDid).toBe('did:webvh:prod.ocmeregistry.com:showrunner:w1b7');
		expect(selected.session.siteDid).toBe(
			'did:webvh:prod.ocmeregistry.com:showrunner:w1b7:site:w1b7'
		);
		expect(selected.session.siteSlug).toBe('w1b7');

		const stored = readStoredDesktopSession(sessionPath);
		expect(stored?.siteDid).toBe('did:webvh:prod.ocmeregistry.com:showrunner:w1b7:site:w1b7');
		expect(stored?.siteSlug).toBe('w1b7');

		const pub = toPublicDesktopSession(stored);
		expect(pub.siteDid).toBe('did:webvh:prod.ocmeregistry.com:showrunner:w1b7:site:w1b7');
		expect(pub.siteSlug).toBe('w1b7');
	});
});
