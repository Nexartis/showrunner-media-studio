// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { didLookupCandidates, parseOcmeWebvhDid } from '../../src/lib/did/ocme-did';
import {
	buildDesktopAuthHeaders,
	buildDesktopCookieHeader,
	hydrateLegacyDesktopSessionDid,
	readStoredDesktopSession,
	resolveOriginPlane,
	type StoredDesktopShowrunnerSession
} from '../../src/lib/server/local-showrunner-session';
import { completeShowrunnerPairing } from '../../src/lib/server/showrunner-pairing-client';
import { RicHttpError, UploadPipeline } from '../../src/lib/server/ric-upload-pipeline';
import {
	fetchBroadcastChannels,
	getShowrunnerWheelPublishManager,
	readBroadcastStateFile
} from '../../src/lib/server/showrunner-wheel-publish';
import { PLANE_ORIGINS } from '../../src/lib/server/studio-env';

const VALID_SCID = 'QmaXnBGtHZWQmHeEUe3E3fCZevNvMTs3o34YanRR7cGPe9';

function makeJwt(expOffsetSeconds: number): string {
	const header = Buffer.from(JSON.stringify({ alg: 'EdDSA', typ: 'JWT' })).toString('base64url');
	const payload = Buffer.from(
		JSON.stringify({
			sub: 'user-1',
			exp: Math.floor(Date.now() / 1000) + expOffsetSeconds,
			iat: Math.floor(Date.now() / 1000) - 60,
			iss: 'nexartis',
			aud: 'nexartis'
		})
	).toString('base64url');
	return `${header}.${payload}.sig`;
}

function makeSession(
	overrides: Partial<StoredDesktopShowrunnerSession> = {}
): StoredDesktopShowrunnerSession {
	const now = new Date().toISOString();
	return {
		schemaVersion: 1,
		plane: 'prod',
		email: 'laura@musicvideoshow.ai',
		accessToken: makeJwt(3600),
		refreshToken: 'fixture-single-use-refresh-1',
		showrunnerDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv`,
		showrunnerSlug: 'aimv',
		showrunnerName: 'AI Music Video Show',
		siteDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv:site:aimv`,
		siteSlug: 'aimv',
		siteLabel: 'musicvideoshow.ai',
		showrunnerBaseUrl: 'https://musicvideoshow.ai',
		role: 'admin',
		connectedAt: now,
		updatedAt: now,
		...overrides
	};
}

describe('desktop-to-web integration stabilization (2026-12-16)', () => {
	let workDir = '';
	let sessionPath = '';
	let prevSessionPath: string | undefined;

	beforeEach(() => {
		workDir = mkdtempSync(join(tmpdir(), 'studio-integ-'));
		sessionPath = join(workDir, 'showrunner-connection.json');
		prevSessionPath = process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = sessionPath;
	});

	afterEach(() => {
		if (prevSessionPath === undefined) delete process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH;
		else process.env.MEDIA_STUDIO_SHOWRUNNER_SESSION_PATH = prevSessionPath;
		rmSync(workDir, { recursive: true, force: true });
		vi.restoreAllMocks();
	});

	it('sends Bearer-only headers without cookies (core-cubi-showrunner-v2#96 CSRF) and never leaks refresh_token in cookie helper', () => {
		const session = makeSession({ accessToken: 'tok-abc', refreshToken: 'ref-secret' });
		const headers = buildDesktopAuthHeaders(session);
		expect(headers).toEqual({
			accept: 'application/json',
			authorization: 'Bearer tok-abc'
		});
		expect('cookie' in headers).toBe(false);

		const cookieHeader = buildDesktopCookieHeader(session);
		expect(cookieHeader).toBe('access_token=tok-abc');
		expect(cookieHeader).not.toContain('refresh_token');
		expect(cookieHeader).not.toContain('ref-secret');
	});

	it('resolves origin planes consistently across dev/sandbox/prod hosts', () => {
		expect(resolveOriginPlane('https://dev.musicvideoshow.ai')).toBe('dev');
		expect(resolveOriginPlane('https://foo-dev.showrunner.link')).toBe('dev');
		expect(resolveOriginPlane('https://tenant.dev.showrunner.link')).toBe('dev');
		expect(resolveOriginPlane('https://preview.cubicubes.ai')).toBe('dev');
		expect(resolveOriginPlane('http://127.0.0.1:5173')).toBe('dev');
		expect(resolveOriginPlane('http://[::1]:5173')).toBe('dev');
		expect(resolveOriginPlane('https://mydev.com')).toBe('prod');
		expect(resolveOriginPlane('https://musicvideoshow.ai')).toBe('prod');
		expect(resolveOriginPlane('https://upload.thesoundroom.link')).toBe('prod');
	});

	it('includes Topology Pattern B upload.<apex> origins in PLANE_ORIGINS.prod', () => {
		expect(PLANE_ORIGINS.prod.has('https://upload.livewellchannel.com')).toBe(true);
		expect(PLANE_ORIGINS.prod.has('https://upload.ensenadabeach.link')).toBe(true);
		expect(PLANE_ORIGINS.prod.has('https://upload.eacctv.com')).toBe(true);
		expect(PLANE_ORIGINS.prod.has('https://upload.thesoundroom.link')).toBe(true);
	});

	it('emits SCID-first swapped-domain prod lookup candidates and allows underscored site slugs', () => {
		const did = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:abc123`;
		const candidates = didLookupCandidates(did);
		expect(candidates).toContain(`did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:abc123`);
		expect(candidates).toContain(`did:webvh:${VALID_SCID}:prod.ocmeregistry.com:content:abc123`);
		expect(candidates).toContain('did:webvh:did.ocmeregistry.com:content:abc123');
		expect(candidates).toContain('did:webvh:prod.ocmeregistry.com:content:abc123');

		const parsed = parseOcmeWebvhDid(
			`did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:my_sr:site:main_site`
		);
		expect(parsed?.isSiteDid).toBe(true);
		expect(parsed?.entityId).toBe('my_sr');
		expect(parsed?.siteSlug).toBe('main_site');
	});

	it('does not leak prior account refreshToken or sources when pairing a different email', async () => {
		const existing = makeSession({
			email: 'alice@musicvideoshow.ai',
			refreshToken: 'fixture-alice-refresh',
			sources: [
				{
					id: 'showrunner:aimv',
					type: 'showrunner',
					name: 'Alice Private',
					baseUrl: 'https://musicvideoshow.ai',
					slug: 'aimv',
					showrunnerDid: 'did:webvh:did.ocmeregistry.com:showrunner:aimv',
					enabled: true,
					autoDownload: true
				}
			]
		});
		writeFileSync(sessionPath, JSON.stringify(existing));

		const key = randomBytes(32);
		const iv = randomBytes(12);
		const cipher = createCipheriv('aes-256-gcm', key, iv);
		const plaintext = JSON.stringify({
			accessToken: makeJwt(3600),
			refreshToken: null,
			siteOrigin: 'https://showrunner.link',
			creatorEmail: 'bob@showrunner.link',
			issuedAt: Date.now()
		});
		const combined = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final(), cipher.getAuthTag()]);
		const pairCode = `pair_${'a'.repeat(48)}`;

		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/api/studio/pair/exchange')) {
				return Response.json({
					ok: true,
					siteOrigin: 'https://showrunner.link',
					ciphertextB64: combined.toString('base64'),
					ivB64: iv.toString('base64')
				});
			}
			if (url.endsWith('/api/session-binding')) {
				return Response.json({
					ok: true,
					schemaVersion: 'showrunner-session-binding/1',
					authenticated: true,
					actorId: 'bob-1',
					sub: 'bob-1',
					email: 'bob@showrunner.link',
					did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:flag`,
					siteDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:flag:site:main`,
					role: 'admin',
					membershipStatus: 'active',
					ownerFallback: false,
					resolvedAt: '2026-12-16T23:00:00.000Z',
					source: 'sentinel-validate'
				});
			}
			return new Response('not found', { status: 404 });
		});

		const result = await completeShowrunnerPairing({
			siteUrl: 'https://showrunner.link',
			pairCode,
			ephemeralKey: key.toString('base64url'),
			sessionPath,
			fetchFn
		});
		expect(result.ok).toBe(true);
		const persisted = readStoredDesktopSession(sessionPath);
		expect(persisted?.email).toBe('bob@showrunner.link');
		expect(persisted?.refreshToken).toBe('');
		expect(persisted?.sources).toBeUndefined();
	});

	it('hydrates legacy siteDid + primary source DID without clobbering tokens rotated during probe', async () => {
		const initial = makeSession({
			accessToken: 'old-access',
			refreshToken: 'old-refresh',
			showrunnerDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv`,
			siteDid: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv:site:aimv',
			sources: [
				{
					id: 'showrunner:aimv',
					type: 'showrunner',
					name: 'AIMVS',
					baseUrl: 'https://musicvideoshow.ai',
					slug: 'aimv',
					showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:aimv',
					enabled: true,
					autoDownload: true
				}
			]
		});
		writeFileSync(sessionPath, JSON.stringify(initial));

		const fetchFn = vi.fn<typeof fetch>(async () => {
			// Simulate concurrent token rotation while /api/session-binding is in flight
			writeFileSync(
				sessionPath,
				JSON.stringify({ ...initial, accessToken: 'rotated-access', refreshToken: 'rotated-refresh' })
			);
			return Response.json({
				ok: true,
				schemaVersion: 'showrunner-session-binding/1',
				authenticated: true,
				actorId: 'u-1',
				sub: 'u-1',
				email: initial.email,
				did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv`,
				siteDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv:site:aimv`,
				role: 'admin',
				membershipStatus: 'active',
				ownerFallback: false,
				resolvedAt: '2026-12-16T23:00:00.000Z',
				source: 'sentinel-validate'
			});
		});

		const upgraded = await hydrateLegacyDesktopSessionDid({ session: initial, sessionPath, fetchFn });
		expect(upgraded?.siteDid).toBe(
			`did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv:site:aimv`
		);
		expect(upgraded?.sources?.[0]?.showrunnerDid).toBe(
			`did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv`
		);
		expect(upgraded?.accessToken).toBe('rotated-access');
		expect(upgraded?.refreshToken).toBe('rotated-refresh');
	});

	it('polls Gateway P09 (#543) HTTP 202 finalizeJobId/pollPath and emits finalizing heartbeats', async () => {
		let statusPolls = 0;
		const phases: string[] = [];
		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/api/upload/check-duplicate')) {
				return Response.json({ success: true, data: { isDuplicate: false, existingFiles: [] } });
			}
			if (url.endsWith('/api/upload/init')) {
				return Response.json({
					success: true,
					data: { uploadId: 'existing', storageKey: 'creators/abc/hash/wheel.mp4' }
				});
			}
			if (url.endsWith('/api/upload/finalize')) {
				return Response.json(
					{
						success: true,
						data: {
							status: 'processing',
							finalizeJobId: 'job-p09-123',
							pollPath: '/api/upload/finalize/status?jobId=job-p09-123'
						}
					},
					{ status: 202 }
				);
			}
			if (url.endsWith('/api/upload/finalize/status?jobId=job-p09-123')) {
				statusPolls += 1;
				if (statusPolls === 1) {
					return Response.json({
						success: true,
						data: { status: 'processing', finalizeJobId: 'job-p09-123' }
					});
				}
				return Response.json({
					success: true,
					data: {
						status: 'succeeded',
						finalizeJobId: 'job-p09-123',
						result: {
							draftId: 'content:draft-p09-123',
							contentDid: 'content:draft-p09-123',
							storageKey: 'creators/abc/hash/wheel.mp4'
						}
					}
				});
			}
			return new Response('unexpected', { status: 404 });
		});

		const pipeline = new UploadPipeline({
			gatewayUrl: 'https://gateway.theric.link',
			accessToken: 'tok',
			fetchFn,
			finalizePollIntervalMs: 10,
			finalizePollTimeoutMs: 5_000,
			onPipelineProgress: (evt) => phases.push(evt.phase)
		});
		const file = new File([new Uint8Array([1, 2, 3, 4])], 'wheel.mp4', { type: 'video/mp4' });
		const res = await pipeline.start(file, {
			title: 'Wheel',
			filename: 'wheel.mp4',
			mimeType: 'video/mp4',
			fileSize: 4
		}).complete;

		expect(res.contentDid).toBe('content:draft-p09-123');
		expect(res.storageKey).toBe('creators/abc/hash/wheel.mp4');
		expect(statusPolls).toBe(2);
		expect(phases.filter((p) => p === 'finalizing').length).toBeGreaterThanOrEqual(2);
	});

	it('fails fast with exact message on async finalize failure and rejects cross-origin pollPath', async () => {
		const makePipeline = (fetchFn: typeof fetch) =>
			new UploadPipeline({
				gatewayUrl: 'https://gateway.theric.link',
				accessToken: 'tok',
				fetchFn,
				finalizePollIntervalMs: 10,
				finalizePollTimeoutMs: 5_000
			});
		const file = new File([new Uint8Array([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' });
		const meta = { title: 'Clip', filename: 'clip.mp4', mimeType: 'video/mp4', fileSize: 3 };

		let polls = 0;
		const failFetch = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/check-duplicate')) {
				return Response.json({ success: true, data: { isDuplicate: false, existingFiles: [] } });
			}
			if (url.endsWith('/init')) {
				return Response.json({ success: true, data: { uploadId: 'existing', storageKey: 'creators/x/y/clip.mp4' } });
			}
			if (url.endsWith('/finalize')) {
				return Response.json(
					{ success: true, data: { status: 'processing', finalizeJobId: 'job-bad', pollPath: '/api/upload/finalize/status?jobId=job-bad' } },
					{ status: 202 }
				);
			}
			polls += 1;
			return Response.json({
				success: true,
				data: { status: 'failed', finalizeJobId: 'job-bad', error: 'SHA-256 checksum mismatch' }
			});
		});

		await expect(makePipeline(failFetch).start(file, meta).complete).rejects.toThrow(
			'RIC Gateway async finalize failed: SHA-256 checksum mismatch'
		);
		expect(polls).toBe(1);

		const ssrfFetch = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/check-duplicate')) {
				return Response.json({ success: true, data: { isDuplicate: false, existingFiles: [] } });
			}
			if (url.endsWith('/init')) {
				return Response.json({ success: true, data: { uploadId: 'existing', storageKey: 'creators/x/y/clip.mp4' } });
			}
			return Response.json(
				{ success: true, data: { status: 'processing', pollPath: 'https://evil.example/steal' } },
				{ status: 202 }
			);
		});

		await expect(makePipeline(ssrfFetch).start(file, meta).complete).rejects.toMatchObject({
			code: 'ASYNC_FINALIZE_INVALID_POLL_URL'
		});
		expect(ssrfFetch.mock.calls.some((c) => String(c[0]).includes('evil.example'))).toBe(false);
	});

	it('does not retry Gateway /api/upload/chunk 403 ownership errors and rejects retired replacement-stage mode', async () => {
		let chunkCalls = 0;
		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/check-duplicate')) {
				return Response.json({ success: true, data: { isDuplicate: false, existingFiles: [] } });
			}
			if (url.endsWith('/init')) {
				return Response.json({
					success: true,
					data: { uploadId: 'up-1', storageKey: 'creators/other/hash/clip.mp4', chunkSize: 1024 }
				});
			}
			if (url.includes('/api/upload/chunk')) {
				chunkCalls += 1;
				return Response.json(
					{ success: false, error: 'Storage key does not belong to this creator' },
					{ status: 403 }
				);
			}
			return new Response('unexpected', { status: 404 });
		});

		const pipeline = new UploadPipeline({
			gatewayUrl: 'https://gateway.theric.link',
			accessToken: 'tok',
			fetchFn,
			maxRetries: 3,
			baseRetryDelayMs: 5
		});
		const file = new File([new Uint8Array([9, 8, 7])], 'clip.mp4', { type: 'video/mp4' });
		const err = await pipeline
			.start(file, { title: 'Clip', filename: 'clip.mp4', mimeType: 'video/mp4', fileSize: 3 })
			.complete.catch((e) => e);
		expect(err).toBeInstanceOf(RicHttpError);
		expect((err as RicHttpError).statusCode).toBe(403);
		expect(chunkCalls).toBe(1);

		await expect(
			pipeline.start(file, {
				title: 'Clip',
				filename: 'clip.mp4',
				mimeType: 'video/mp4',
				fileSize: 3,
				finalizeMode: 'replacement-stage' as 'draft'
			}).complete
		).rejects.toMatchObject({ code: 'RETIRED_FINALIZE_MODE' });
	});

	it('returns 401 needsReconnect from fetchBroadcastChannels when refresh fails and retries P18 503', async () => {
		writeFileSync(sessionPath, JSON.stringify(makeSession({ accessToken: makeJwt(-600) })));
		const expiredFetch = vi.fn<typeof fetch>(async () =>
			Response.json({ code: 401, success: false, message: 'refresh expired' }, { status: 401 })
		);
		const expired = await fetchBroadcastChannels(expiredFetch);
		expect(expired.ok).toBe(false);
		expect(expired.status).toBe(401);
		expect(expired.needsReconnect).toBe(true);
		expect(expiredFetch.mock.calls.some((c) => String(c[0]).includes('/api/showrunner/channels'))).toBe(
			false
		);

		writeFileSync(sessionPath, JSON.stringify(makeSession()));
		let attempts = 0;
		const retryFetch = vi.fn<typeof fetch>(async () => {
			attempts += 1;
			if (attempts === 1) {
				return Response.json(
					{ success: false, code: 'D1_TRANSIENT_UNAVAILABLE', retryable: true },
					{ status: 503, headers: { 'Retry-After': '0' } }
				);
			}
			return Response.json({
				success: true,
				channels: [
					{
						id: 'ch-1',
						name: 'AIMVC',
						broadcasterDID: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:broadcaster:mvc`,
						status: 'active',
						channelNumber: 1
					}
				],
				defaultChannelId: 'ch-1'
			});
		});
		const ok = await fetchBroadcastChannels(retryFetch);
		expect(ok.ok).toBe(true);
		expect(ok.channels).toHaveLength(1);
		expect(attempts).toBe(2);
	});

	it('does not duplicate POST /api/showrunner/playlists when server already persisted data.id on failure', async () => {
		writeFileSync(sessionPath, JSON.stringify(makeSession()));
		const outDir = join(workDir, 'out');
		const masterPath = join(workDir, 'master.mp4');
		writeFileSync(masterPath, Buffer.alloc(16, 1));

		let postCalls = 0;
		const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			if (url.endsWith('/api/showrunner/playlists') && init?.method === 'POST') {
				postCalls += 1;
				expect(new Headers(init.headers).has('cookie')).toBe(false);
				expect(new Headers(init.headers).get('authorization')).toMatch(/^Bearer /);
				return Response.json(
					{
						success: false,
						error: 'Playlist create requires Registry playlistDid',
						data: { id: 'persisted-pending-uuid-1' },
						registrationWarning: { reason: 'pqh_rejected', message: 'proof array unsupported' },
						requestId: 'req-abc'
					},
					{ status: 502 }
				);
			}
			return new Response('unexpected', { status: 404 });
		});

		const mgr = getShowrunnerWheelPublishManager();
		await mgr.startPublish({
			outDir,
			compId: 'comp-91',
			title: 'Tuesday Test',
			planDigest: 'a'.repeat(64),
			masterPath,
			masterSha256: 'b'.repeat(64),
			entries: [
				{
					order: 1,
					title: 'Track 1',
					creatorName: 'Artist',
					contentDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:t1`,
					durationSeconds: 180
				}
			],
			fetchFn
		});

		for (let i = 0; i < 40; i += 1) {
			const rec = readBroadcastStateFile(outDir)['comp-91'];
			if (rec?.phase === 'failed') break;
			await new Promise((r) => setTimeout(r, 25));
		}
		const rec = readBroadcastStateFile(outDir)['comp-91'];
		expect(rec?.phase).toBe('failed');
		expect(postCalls).toBe(1);
		expect(rec?.error).toContain('Playlist create requires Registry playlistDid');
		expect(rec?.error).toContain('pqh_rejected');
		expect(rec?.error).toContain('req-abc');
	});
});
