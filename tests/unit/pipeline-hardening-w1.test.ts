// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
	detectCubiBridgeAvailability,
	discoverAccessibleShowrunners,
	importCubiBridgeSession,
	writeStoredDesktopSession
} from '../../src/lib/server/local-showrunner-session';
import { ShowrunnerAutopilot } from '../../src/lib/server/showrunner-autopilot';

const tempDirs: string[] = [];
const originalAutopilotConfigPath = process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH;

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	}
	if (originalAutopilotConfigPath === undefined) {
		delete process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH;
	} else {
		process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH = originalAutopilotConfigPath;
	}
	vi.restoreAllMocks();
});

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

describe('Showrunner Media Studio Wave 1 hardening', () => {
	it('autopilot defaults enabled=false and autoUploadBranded=false on fresh workspaces', () => {
		const dir = makeTempDir('sms-autopilot-defaults-');
		process.env.MEDIA_STUDIO_AUTOPILOT_CONFIG_PATH = join(dir, 'autopilot.json');
		const engine = new ShowrunnerAutopilot();
		const snap = engine.getSnapshot();
		expect(snap.config.enabled).toBe(false);
		expect(snap.config.autoUploadBranded).toBe(false);
	});

	it('discoverAccessibleShowrunners defaults to opt-in (enabled=false, autoDownload=false), validates siteOrigin, and sends Bearer-only probes', async () => {
		const dir = makeTempDir('sms-discover-');
		const sessionPath = join(dir, 'showrunner-connection.json');
		writeStoredDesktopSession(
			{
				schemaVersion: 1,
				plane: 'prod',
				email: 'op@example.com',
				accessToken: 'fixture-jwt-token-0123456789',
				refreshToken: 'fixture-refresh-do-not-spray',
				showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:primary',
				showrunnerSlug: 'primary',
				showrunnerName: 'Primary Showrunner',
				siteSlug: 'primary',
				siteLabel: 'primary.link',
				showrunnerBaseUrl: 'https://primary.link',
				role: 'admin',
				connectedAt: new Date().toISOString(),
				updatedAt: new Date().toISOString()
			},
			sessionPath
		);

		const seenProbeCookies: Array<string | undefined> = [];
		const seenUrls: string[] = [];
		const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
			const url = typeof input === 'string' ? input : input.toString();
			seenUrls.push(url);
			const headers = init?.headers as Record<string, string> | undefined;
			if (url.includes('/api/showrunners')) {
				return new Response(
					JSON.stringify({ success: true, data: { showrunners: [] } }),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('/api/sites')) {
				return new Response(
					JSON.stringify({
						success: true,
						data: {
							sites: [
								{
									site_did: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv:site:main',
									showrunner_did: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv',
									showrunner_slug: 'aimv',
									site_slug: 'main',
									name: 'AIMV',
									domain: 'musicvideoshow.ai',
									status: 'active'
								},
								{
									site_did: 'did:webvh:prod.ocmeregistry.com:showrunner:ssrf:site:main',
									showrunner_did: 'did:webvh:prod.ocmeregistry.com:showrunner:ssrf',
									showrunner_slug: 'ssrf',
									site_slug: 'main',
									name: 'Metadata',
									domain: '169.254.169.254',
									status: 'active'
								}
							]
						}
					}),
					{ status: 200, headers: { 'content-type': 'application/json' } }
				);
			}
			if (url.includes('musicvideoshow.ai')) {
				seenProbeCookies.push(headers?.cookie);
				return new Response(JSON.stringify({ total: 79 }), {
					status: 200,
					headers: { 'content-type': 'application/json' }
				});
			}
			return new Response(JSON.stringify({ data: { total: 5 } }), {
				status: 200,
				headers: { 'content-type': 'application/json' }
			});
		}) as typeof fetch;

		const res = await discoverAccessibleShowrunners({ sessionPath, fetchFn });
		expect(res.ok).toBe(true);
		expect(seenUrls.some((u) => u.includes('169.254.169.254'))).toBe(false);
		expect(seenProbeCookies).toEqual([undefined]);
		if (res.ok) {
			const aimv = res.discovered.find((s) => s.slug === 'aimv');
			expect(aimv).toMatchObject({
				enabled: false,
				autoDownload: false,
				accessStatus: 'verified'
			});
		}
	});

	it('importCubiBridgeSession enforces symlink/0600/plane/overwrite checks and Sentinel validation', async () => {
		const dir = makeTempDir('sms-bridge-');
		const bridgeDir = join(dir, 'bridge');
		const sessionPath = join(dir, 'showrunner-connection.json');
		mkdirSync(bridgeDir, { recursive: true, mode: 0o700 });

		// World-readable file rejected
		const devFile = join(bridgeDir, 'session-dev.json');
		writeFileSync(devFile, JSON.stringify({ accessToken: 'fixture-dev-jwt-0123456789', plane: 'dev' }), {
			mode: 0o644
		});
		chmodSync(devFile, 0o644);
		expect(detectCubiBridgeAvailability({ bridgeDir })).toEqual({ prod: false, dev: false });

		// Owner-only 0600 dev file detected ONLY on dev plane
		chmodSync(devFile, 0o600);
		expect(detectCubiBridgeAvailability({ bridgeDir })).toEqual({ prod: false, dev: true });

		// Symlink on prod rejected
		const leakTarget = join(dir, 'secret.json');
		writeFileSync(leakTarget, JSON.stringify({ accessToken: 'fixture-sym-jwt-0123456789' }), {
			mode: 0o600
		});
		symlinkSync(leakTarget, join(bridgeDir, 'session.json'));
		expect(detectCubiBridgeAvailability({ bridgeDir })).toEqual({ prod: false, dev: true });

		// Dev import validates with Sentinel and persists with sources: []
		const importFetch = (async (input: string | URL | Request) => {
			const url = typeof input === 'string' ? input : input.toString();
			if (url.includes('/validate')) {
				return new Response(
					JSON.stringify({ valid: true, user: { email: 'operator@nexartis.com' } }),
					{ status: 200 }
				);
			}
			return new Response('{}', { status: 404 });
		}) as typeof fetch;

		const imported = await importCubiBridgeSession({
			plane: 'dev',
			sessionPath,
			bridgeDir,
			fetchFn: importFetch
		});
		expect(imported.ok).toBe(true);
		if (imported.ok) {
			expect(imported.session.email).toBe('operator@nexartis.com');
			expect(imported.session.plane).toBe('dev');
			expect(imported.session.showrunnerBaseUrl).toBeNull();
		}

		// Refuses silent overwrite unless overwrite: true
		const dup = await importCubiBridgeSession({
			plane: 'dev',
			sessionPath,
			bridgeDir,
			fetchFn: importFetch
		});
		expect(dup).toMatchObject({ ok: false, code: 'session_already_exists', status: 409 });
	});
});
