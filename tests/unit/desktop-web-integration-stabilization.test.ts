// SPDX-License-Identifier: MIT
// Copyright (c) 2026 Nexartis, LLC. All rights reserved.

import { wheelBinding } from '../fixtures/wheel-session-binding';
import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
	areWebvhDidsEquivalent,
	decodeBase58Btc,
	didEquivalenceKey,
	didLookupCandidates,
	isResolvableOcmeDid,
	isShowrunnerSiteDid,
	parseOcmeWebvhDid
} from '../../src/lib/did/ocme-did';
import {
	buildDesktopAuthHeaders,
	buildDesktopCookieHeader,
	clearDesktopSessionNeedsReconnect,
	discoverAccessibleShowrunners,
	hydrateLegacyDesktopSessionDid,
	markDesktopSessionNeedsReconnect,
	readStoredDesktopSession,
	refreshDesktopShowrunnerTokens,
	resolveOriginPlane,
	selectDesktopShowrunner,
	toPublicDesktopSession,
	upsertDesktopContentSource,
	writeStoredDesktopSession,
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
			if (url.endsWith('/api/session-binding')) {
				return wheelBinding('aimv', makeSession().email, 'admin', `${VALID_SCID}:did.ocmeregistry.com`);
			}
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
		expect(rec?.playlistId).toBe('persisted-pending-uuid-1');
		expect(rec?.error).toContain('Playlist create requires Registry playlistDid');
		expect(rec?.error).toContain('pqh_rejected');
		expect(rec?.error).toContain('req-abc');
	});

	describe('playlist creation retry safety', () => {
		const registryError = 'Playlist create requires Registry playlistDid';

		function fixture(respond: (attempt: number) => Response) {
			const session = makeSession();
			writeFileSync(sessionPath, JSON.stringify(session));
			const masterPath = join(workDir, 'master.mp4');
			writeFileSync(masterPath, Buffer.alloc(1));
			const post = vi.fn(respond);
			const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
				if (String(input).endsWith('/api/session-binding')) {
					return wheelBinding('aimv', session.email, 'admin', `${VALID_SCID}:did.ocmeregistry.com`);
				}
				if (String(input).endsWith('/api/showrunner/playlists') && init?.method === 'POST') {
					return post(post.mock.calls.length + 1);
				}
				if (String(input).endsWith('/auth/refresh')) {
					return Response.json({ code: 0, success: true, access_token: makeJwt(7200) });
				}
				throw new Error('Unexpected request');
			});
			const request = {
				outDir: workDir, compId: 'comp-retry', title: 'Retry check',
				planDigest: 'a'.repeat(64), masterSha256: 'b'.repeat(64), masterPath, entries: [], fetchFn
			};
			const mgr = getShowrunnerWheelPublishManager();
			const state = () => readBroadcastStateFile(workDir)[request.compId];
			const run = async () => {
				await mgr.startPublish(request);
				await vi.waitFor(() => expect(state()?.phase).toBe('failed'), { timeout: 2000 });
			};
			return { request, mgr, run, state, post, fetchFn };
		}

		it.each([401, 429, 500, 502, 503, 504])('honors retryable false before retry or refresh on %i', async (status) => {
			const { run, post, fetchFn } = fixture(() => Response.json(
				{ success: false, error: 'refused', retryable: false },
				{ status, headers: { 'Retry-After': '0' } }
			));
			await run();
			expect(post).toHaveBeenCalledTimes(1);
			expect(fetchFn).toHaveBeenCalledTimes(2); // binding and one POST
		});

		it('stops on the bare legacy Registry error and preserves its ID-less receipt on restart', async () => {
			const { run, post, mgr, request, state } = fixture(() => Response.json(
				{ success: false, error: registryError },
				{ status: 502, headers: { 'Retry-After': '0' } }
			));
			await run();
			const failed = state();
			expect(failed).toMatchObject({ error: registryError, playlistId: null, playlistDid: null });
			expect(post).toHaveBeenCalledTimes(1);
			await expect(mgr.startPublish(request)).rejects.toMatchObject({
				status: 409, code: 'showrunner_playlist_registration_required'
			});
			expect(state()).toEqual(failed);
			expect(post).toHaveBeenCalledTimes(1);
		});

		it.each([
			['generic 503', () => new Response(null, { status: 503 })],
			['truncated JSON', () => new Response('{"success":false,"data":{', { status: 503 })],
			['unconfirmed 200', () => Response.json({ success: true })],
			['lost response', () => { throw new Error('connection closed'); }],
			['catch-all database error', () => Response.json({
				success: false, retryable: true, code: 'D1_TRANSIENT_UNAVAILABLE'
			}, { status: 503 })],
			['unknown retry hint', () => Response.json({ success: false, retryable: true }, { status: 502 })]
		] as const)('holds an ambiguous create across restarts for %s', async (_, respond) => {
			const { run, post, mgr, request, state } = fixture(respond);
			await run();
			const failed = state();
			expect(failed.playlistCreateUnconfirmed).toBe(true);
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			await mgr.recordExternalFailure(workDir, request.compId, 'automatic retry refused');
			expect(state()).toEqual(failed);
			expect(post).toHaveBeenCalledTimes(1);
		});

		it('refreshes only once after a confirmed authentication refusal', async () => {
			const { run, post, fetchFn, state } = fixture(() => Response.json(
				{ success: false, error: 'Authentication required' }, { status: 401 }
			));
			await run();
			expect(post).toHaveBeenCalledTimes(2);
			expect(fetchFn.mock.calls.filter(([url]) => String(url).endsWith('/auth/refresh'))).toHaveLength(1);
			expect(state().playlistCreateUnconfirmed).toBe(false);
		});

		it.each(['pending_approval', 'rejected', 'approved'])('never resumes a failed %s create from identifiers alone', async (status) => {
			const playlistDid = 'did:webvh:prod.ocmeregistry.com:playlist:unconfirmed';
			const { run, post, request, mgr, state } = fixture(() => Response.json({
				success: false, code: 'REGISTRY_UNAVAILABLE', retryable: true, error: registryError,
				data: { id: 'pending-row', playlistDid, status }, requestId: 'req-pending'
			}, { status: 503 }));
			await run();
			const failed = state();
			expect(failed).toMatchObject({
				playlistId: 'pending-row', playlistDid: null, unconfirmedPlaylistDid: playlistDid,
				playlistCreateUnconfirmed: true
			});
			await expect(mgr.startPublish(request)).rejects.toMatchObject({
				status: 409, code: 'showrunner_playlist_registration_required'
			});
			await expect(mgr.attachChannel({ ...request, channelId: 'example-channel' })).rejects.toThrow('Register');
			expect(state()).toEqual(failed);
			expect(post).toHaveBeenCalledTimes(1);
		});

		it('holds an ID-only success until Registry confirms the playlist', async () => {
			const { run, post, request, mgr, state } = fixture(() => Response.json({
				success: true, data: { id: 'saved-row', status: 'approved' }
			}));
			await run();
			expect(state()).toMatchObject({ playlistId: 'saved-row', playlistDid: null, playlistCreateUnconfirmed: true });
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			expect(post).toHaveBeenCalledTimes(1);
		});

		it('never overwrites interrupted state JSON with a fresh create', async () => {
			const { mgr, request, post } = fixture(() => Response.json({}));
			const path = join(workDir, 'broadcast-publish-state.json');
			const partial = '{"records":{"comp-retry":';
			writeFileSync(path, partial);
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			expect(readFileSync(path, 'utf8')).toBe(partial);
			expect(post).not.toHaveBeenCalled();
		});

		it('holds an ambiguous create across edits until the original playlist is reconciled', async () => {
			const { run, post, mgr, request, state } = fixture(() => new Response(null, { status: 503 }));
			await run();
			const failed = state();
			expect(failed.playlistCreateUnconfirmed).toBe(true);
			for (const edit of [
				{ masterSha256: 'c'.repeat(64) }, { title: 'Renamed' }, { planDigest: 'd'.repeat(64) }
			]) {
				await expect(mgr.startPublish({ ...request, ...edit })).rejects.toMatchObject({
					status: 409, code: 'showrunner_playlist_registration_required'
				});
				await mgr.recordExternalFailure(workDir, request.compId, 'automatic retry refused', {
					planDigest: edit.planDigest ?? request.planDigest,
					title: edit.title ?? request.title
				});
				expect(state()).toEqual(failed);
			}
			expect(post).toHaveBeenCalledTimes(1);

			// Simulate a confirmed reconciliation. Stop before probing the master.
			const playlistDid = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:playlist:reconciled`;
			writeFileSync(join(workDir, 'broadcast-publish-state.json'), JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				records: { [request.compId]: {
					...failed, playlistCreateUnconfirmed: false, playlistId: 'saved-row', playlistDid
				} }
			}));
			writeFileSync(request.masterPath, '');
			await mgr.startPublish(request);
			await vi.waitFor(() => expect(state()).toMatchObject({
				phase: 'failed', playlistId: 'saved-row', playlistDid, percent: 20
			}));
			expect(post).toHaveBeenCalledTimes(1);
		});

		it('keeps an explicit non-retryable 503 receipt, including request and warning details', async () => {
			const { run, post, mgr, request, state } = fixture(() => Response.json({
				success: false, error: registryError, retryable: false, requestId: 'req-failed',
				registrationWarning: { reason: 'registry-error', message: 'saved pending approval' }
			}, { status: 503 }));
			await run();
			expect(state().error).toContain('registry-error: saved pending approval');
			expect(state().error).toContain('requestId=req-failed');
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			expect(post).toHaveBeenCalledTimes(1);
		});

		it('protects older bare failure receipts without a create marker', async () => {
			const { run, post, state, request, mgr } = fixture(() => Response.json(
				{ success: false, error: registryError }, { status: 502 }
			));
			await run();
			const prior = state();
			delete prior.playlistCreateUnconfirmed;
			writeFileSync(join(workDir, 'broadcast-publish-state.json'), JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1', records: { [request.compId]: prior }
			}));
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			expect(state()).toEqual(prior);
			expect(post).toHaveBeenCalledTimes(1);
		});

		it('persists the hold before dispatch and keeps it through interrupted-job reconciliation', async () => {
			let atDispatch: ReturnType<typeof readBroadcastStateFile> = {};
			const { run, post, request, mgr, state } = fixture(() => {
				atDispatch = readBroadcastStateFile(workDir);
				throw new Error('connection closed');
			});
			await run();
			expect(atDispatch[request.compId].playlistCreateUnconfirmed).toBe(true);
			writeFileSync(join(workDir, 'broadcast-publish-state.json'), JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1', records: atDispatch
			}));
			expect(await mgr.reconcileInterruptedJobs(workDir)).toBe(1);
			expect(state().error).toContain('Check Showrunner');
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			expect(post).toHaveBeenCalledTimes(1);
		});

		it.each([
			{ data: { id: 'saved-id' } }, { playlist: { id: 'saved-id' } }, { id: 'saved-id' },
			{ playlistDid: 'did:webvh:prod.ocmeregistry.com:playlist:saved' },
			{ registrationDeferred: true }, { data: { status: 'pending_approval' } }
		])('gives saved evidence priority over a retry hint %j', async (receipt) => {
			const { run, post, state, request, mgr } = fixture(() => Response.json({
				success: false, error: registryError, code: 'REGISTRY_UNAVAILABLE', retryable: true,
				...receipt
			}, { status: 503 }));
			await run();
			if ('playlistDid' in receipt) expect(state().unconfirmedPlaylistDid).toBe(receipt.playlistDid);
			else if (receipt.playlist || receipt.id || receipt.data?.id) {
				expect(state().playlistId).toBe('saved-id');
			}
			await expect(mgr.startPublish(request)).rejects.toMatchObject({ status: 409 });
			expect(post).toHaveBeenCalledTimes(1);
		});

		it.each([
			[503, 'REGISTRY_UNAVAILABLE'],
			[502, 'PLAYLIST_REGISTRATION_FAILED'],
			[409, 'PLAYLIST_REGISTRATION_CONFLICT']
		] as const)('retries typed pre-insert Registry failure %i %s', async (status, code) => {
			const { run, post, state } = fixture(attempt => attempt === 1
				? Response.json(
					{ success: false, error: registryError, code, retryable: true },
					{ status, headers: { 'Retry-After': '0' } }
				)
				: Response.json({ success: false, error: 'fixture stop' }, { status: 422 }));
			await run();
			expect(post).toHaveBeenCalledTimes(2);
			expect(state().error).toBe('fixture stop');
			expect(state().playlistCreateUnconfirmed).toBe(false);
		});

		it('limits safe retries to three attempts and retains the last receipt', async () => {
			const { run, post, state } = fixture(attempt => Response.json({
				success: false, code: 'REGISTRY_UNAVAILABLE', retryable: true, error: registryError,
				registrationDeferred: false, requestId: 'req-' + attempt,
				registrationWarning: { reason: 'no-binding' }
			}, { status: 503, headers: { 'Retry-After': '0' } }));
			await run();
			expect(post).toHaveBeenCalledTimes(3);
			expect(state().error).toContain('requestId=req-3');
			expect(state().playlistCreateUnconfirmed).toBe(false);
		});
	});

	it('scopes needsReconnect by plane, preserves it across non-token writes, and clears on new credentials', async () => {
		const email = 'plane-test@musicvideoshow.ai';
		clearDesktopSessionNeedsReconnect(email);
		const prod = makeSession({ email, plane: 'prod' });
		const dev = makeSession({ email, plane: 'dev', showrunnerBaseUrl: 'https://dev.musicvideoshow.ai' });
		writeStoredDesktopSession(prod, sessionPath);

		markDesktopSessionNeedsReconnect(email, 'prod');
		expect(toPublicDesktopSession(prod).needsReconnect).toBe(true);
		expect(toPublicDesktopSession(dev).needsReconnect).toBe(false);

		// Non-token update must NOT wipe needsReconnect
		writeStoredDesktopSession({ ...prod, siteLabel: 'updated-label' }, sessionPath);
		expect(toPublicDesktopSession(prod).needsReconnect).toBe(true);

		// Rotating accessToken MUST clear needsReconnect
		writeStoredDesktopSession({ ...prod, accessToken: makeJwt(7200) }, sessionPath);
		expect(toPublicDesktopSession(prod).needsReconnect).toBe(false);

		// Expired JWT with empty refreshToken immediately reports needsReconnect and marks on refresh
		const noRefresh = makeSession({ email, plane: 'prod', accessToken: makeJwt(-120), refreshToken: '' });
		writeStoredDesktopSession(noRefresh, sessionPath);
		expect(toPublicDesktopSession(noRefresh).needsReconnect).toBe(true);
		const refRes = await refreshDesktopShowrunnerTokens({ session: noRefresh, sessionPath });
		expect(refRes.ok).toBe(false);
		clearDesktopSessionNeedsReconnect(email);
	});

	it('returns 401 showrunner_auth_required on binding 401 without fallback and blocks cross-plane sources', async () => {
		const email = 'select401@musicvideoshow.ai';
		clearDesktopSessionNeedsReconnect(email);
		const sess = makeSession({ email, plane: 'prod', refreshToken: '' });
		writeStoredDesktopSession(sess, sessionPath);

		const seen: string[] = [];
		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			seen.push(String(input));
			return new Response(JSON.stringify({ ok: false, error: 'unauthorized' }), { status: 401 });
		});
		const sel = await selectDesktopShowrunner({
			showrunnerBaseUrl: 'https://musicvideoshow.ai',
			sessionPath,
			fetchFn
		});
		expect(sel.ok).toBe(false);
		if (!sel.ok) {
			expect(sel.status).toBe(401);
			expect(sel.code).toBe('showrunner_auth_required');
		}
		expect(seen.some((u) => u.includes('/content/list'))).toBe(false);

		const cross = upsertDesktopContentSource({
			type: 'showrunner',
			baseUrl: 'https://dev.musicvideoshow.ai',
			name: 'Dev leak',
			sessionPath
		});
		expect(cross.ok).toBe(false);
		if (!cross.ok) expect(cross.code).toBe('source_plane_mismatch');
		clearDesktopSessionNeedsReconnect(email);
	});

	it('fails fast when Gateway async finalize reports succeeded without draftId/contentDid', async () => {
		let polls = 0;
		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/check-duplicate')) {
				return Response.json({ success: true, data: { isDuplicate: false, existingFiles: [] } });
			}
			if (url.endsWith('/init')) {
				return Response.json({ success: true, data: { uploadId: 'existing', storageKey: 'creators/a/b/c.mp4' } });
			}
			if (url.endsWith('/finalize')) {
				return Response.json(
					{ success: true, data: { status: 'processing', finalizeJobId: 'job-empty', pollPath: '/api/upload/finalize/status?jobId=job-empty' } },
					{ status: 202 }
				);
			}
			polls += 1;
			return Response.json({ success: true, data: { status: 'succeeded', finalizeJobId: 'job-empty' } });
		});
		const pipeline = new UploadPipeline({
			gatewayUrl: 'https://gateway.theric.link',
			accessToken: 'tok',
			fetchFn,
			finalizePollIntervalMs: 5,
			finalizePollTimeoutMs: 2_000
		});
		const file = new File([new Uint8Array([1, 2])], 'c.mp4', { type: 'video/mp4' });
		await expect(
			pipeline.start(file, { title: 'C', filename: 'c.mp4', mimeType: 'video/mp4', fileSize: 2 }).complete
		).rejects.toMatchObject({ code: 'ASYNC_FINALIZE_EMPTY_RESULT' });
		expect(polls).toBe(1);
	});

	it('marks encoding_hls failed when job.status is failed and does not overwrite failed auto-attach', async () => {
		const email = 'hls-fail@musicvideoshow.ai';
		clearDesktopSessionNeedsReconnect(email);
		writeFileSync(sessionPath, JSON.stringify(makeSession({ email })));
		const outDir = join(workDir, 'hls-out');
		const mgr = getShowrunnerWheelPublishManager();
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		const statePath = join(outDir, 'broadcast-publish-state.json');
		writeFileSync(
			statePath,
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				records: {
					'comp-71': {
						compId: 'comp-71',
						title: 'Failed Encode',
						planDigest: 'a'.repeat(64),
						masterSha256: 'b'.repeat(64),
						masterPath: '/tmp/x.mp4',
						phase: 'encoding_hls',
						percent: 92,
						message: 'Encoding…',
						error: null,
						playlistId: 'did:webvh:did.ocmeregistry.com:playlist:p71',
						playlistDid: 'did:webvh:did.ocmeregistry.com:playlist:p71',
						wheelContentDid: null,
						wheelMediaDid: null,
						wheelStorageKey: null,
						hlsStatus: 'pending',
						hlsPercent: 40,
						hlsStageLabel: 'Transcoding',
						hlsEtaLabel: null,
						channelId: 'ch-1',
						channelName: 'AIMVC',
						channelAttachStatus: 'deferred_pending_hls',
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						completedAt: null
					},
					'comp-72': {
						compId: 'comp-72',
						title: 'Attach Fail',
						planDigest: 'c'.repeat(64),
						masterSha256: 'd'.repeat(64),
						masterPath: '/tmp/y.mp4',
						phase: 'encoding_hls',
						percent: 92,
						message: 'Encoding…',
						error: null,
						playlistId: 'did:webvh:did.ocmeregistry.com:playlist:p72',
						playlistDid: 'did:webvh:did.ocmeregistry.com:playlist:p72',
						wheelContentDid: null,
						wheelMediaDid: null,
						wheelStorageKey: null,
						hlsStatus: 'pending',
						hlsPercent: 90,
						hlsStageLabel: 'Uploading',
						hlsEtaLabel: null,
						channelId: 'ch-2',
						channelName: 'CH2',
						channelAttachStatus: 'deferred_pending_hls',
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						completedAt: null
					}
				}
			})
		);

		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes('p71') && url.includes('transcode-status')) {
				return Response.json({
					success: true,
					hlsStatus: 'pending',
					job: { status: 'failed', errorMessage: 'ffmpeg exited 137' }
				});
			}
			if (url.includes('p72') && url.includes('transcode-status')) {
				return Response.json({ success: true, hlsStatus: 'ready', job: { status: 'ready', percent: 100 } });
			}
			if (url.endsWith('/api/showrunner/playlists/add-to-channel')) {
				return Response.json({ success: false, code: 'CHANNEL_FORBIDDEN', error: 'Not allowed on ch-2' }, { status: 403 });
			}
			return new Response('unexpected', { status: 404 });
		});

		const status = await mgr.getStatus(outDir, undefined, { pollRemoteHls: true, fetchFn });
		expect(status['comp-71']?.phase).toBe('failed');
		expect(status['comp-71']?.error).toContain('ffmpeg exited 137');
		expect(status['comp-72']?.channelAttachStatus).toBe('failed');
		expect(status['comp-72']?.phase).toBe('ready_for_broadcast');
		expect(status['comp-72']?.error).toContain('Not allowed on ch-2');
		// Confirm persisted state did not revert to deferred_pending_hls
		expect(readBroadcastStateFile(outDir)['comp-72']?.channelAttachStatus).toBe('failed');
	});

	it('treats 409 CHANNEL_ATTACHED as published for aired target channel only, not other channels', async () => {
		const email = 'aired409@musicvideoshow.ai';
		clearDesktopSessionNeedsReconnect(email);
		writeFileSync(sessionPath, JSON.stringify(makeSession({ email })));
		const outDir = join(workDir, 'aired-out');
		const { mkdirSync } = await import('node:fs');
		mkdirSync(outDir, { recursive: true });
		writeFileSync(
			join(outDir, 'broadcast-publish-state.json'),
			JSON.stringify({
				schema: 'aimvs-broadcast-publish-state/v1',
				records: {
					'comp-73': {
						compId: 'comp-73',
						title: 'Aired Wheel',
						planDigest: 'e'.repeat(64),
						masterSha256: 'f'.repeat(64),
						masterPath: '/tmp/z.mp4',
						phase: 'ready_for_broadcast',
						percent: 100,
						message: 'Ready',
						error: null,
						playlistId: 'did:webvh:did.ocmeregistry.com:playlist:p73',
						playlistDid: 'did:webvh:did.ocmeregistry.com:playlist:p73',
						wheelContentDid: null,
						wheelMediaDid: null,
						wheelStorageKey: null,
						hlsStatus: 'ready',
						hlsPercent: 100,
						hlsStageLabel: 'Complete',
						hlsEtaLabel: null,
						channelId: 'ch-1',
						channelName: 'AIMVC',
						channelAttachStatus: 'none',
						showrunnerBaseUrl: 'https://musicvideoshow.ai',
						startedAt: new Date().toISOString(),
						updatedAt: new Date().toISOString(),
						completedAt: null
					}
				}
			})
		);

		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.endsWith('/add-to-channel')) {
				return Response.json({ success: false, code: 'CHANNEL_ATTACHED', error: 'Already attached' }, { status: 409 });
			}
			if (url.includes('/airings')) {
				return Response.json({
					success: true,
					data: {
						playlistDid: 'did:webvh:did.ocmeregistry.com:playlist:p73',
						summary: { publicationState: 'aired' },
						records: [{
							playlistDid: 'did:webvh:did.ocmeregistry.com:playlist:p73',
							channelId: 'ch-1',
							broadcastDid: 'did:webvh:did.ocmeregistry.com:broadcast:b73'
						}]
					}
				});
			}
			return new Response('unexpected', { status: 404 });
		});

		const mgr = getShowrunnerWheelPublishManager();
		await expect(
			mgr.attachChannel({ outDir, compId: 'comp-73', channelId: 'ch-2', channelName: 'CH2', fetchFn })
		).rejects.toThrow('Already attached');

		const ok = await mgr.attachChannel({ outDir, compId: 'comp-73', channelId: 'ch-1', channelName: 'AIMVC', fetchFn });
		expect(ok.phase).toBe('published_to_broadcaster');
		expect(ok.channelAttachStatus).toBe('published');
	});

	it('normalizes split-sheet/play-record entity aliases, fixes all-1 base58btc decode, and requires dotted domains', () => {
		expect(
			areWebvhDidsEquivalent(
				`did:webvh:${VALID_SCID}:did.ocmeregistry.com:splitsheet:ss-1`,
				'did:webvh:prod.ocmeregistry.com:split-sheet:ss-1'
			)
		).toBe(true);
		expect(didEquivalenceKey('did:webvh:did.ocmeregistry.com:play-record:pr-1')).toBe(
			'did:webvh:did.ocmeregistry.com:playrecord:pr-1'
		);
		expect(Array.from(decodeBase58Btc('111') ?? [])).toEqual([0, 0, 0]);
		expect(isShowrunnerSiteDid('did:webvh:local:showrunner:aimv:site:aimv')).toBe(false);
		expect(isResolvableOcmeDid('did:webvh:local:content:abc')).toBe(false);
	});

	it('extracts frozenLineup from bc.items[i].frozenLineup without double-counting known playlists', async () => {
		const { getBroadcastHistory } = await import('../../src/lib/server/showrunner-broadcast-history');
		const email = 'hist-frozen@musicvideoshow.ai';
		clearDesktopSessionNeedsReconnect(email);
		writeFileSync(sessionPath, JSON.stringify(makeSession({ email })));
		const outDir = join(workDir, 'hist-out');
		const plDid = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:playlist:pl-1`;
		const trackDid = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:trk-1`;
		const bcDid = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:broadcast:bc-1`;
		const fetchImpl = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes('/api/showrunner/playlists') && !url.includes('/airings')) {
				return Response.json({
					success: true,
					data: [{ id: plDid, playlistDid: plDid, title: 'Show 1', broadcastSchedule: [{ contentDid: trackDid, order: 1, title: 'Track 1', creatorName: 'Artist', durationSeconds: 180 }] }]
				});
			}
			if (url.includes('/airings')) {
				return Response.json({ success: true, data: { records: [] } });
			}
			if (url.includes('/favorites')) {
				return Response.json({ success: true, data: [] });
			}
			if (url.endsWith('/api/broadcasts')) {
				return Response.json({
					success: true,
					data: [
						{
							id: bcDid,
							name: 'Show 1',
							items: [
								{
									playlistId: plDid,
									frozenLineup: [
										{ position: 1, contentDid: trackDid, title: 'Track 1', creatorName: 'Artist', durationSeconds: 180 }
									]
								}
							]
						}
					]
				});
			}
			if (url.endsWith('/api/broadcasts/schedule/weekly')) {
				return Response.json({ success: true, slots: [] });
			}
			return new Response('not found', { status: 404 });
		});

		const snap = await getBroadcastHistory({ outDir, forceRefresh: true, fetchImpl });
		expect(snap.byContentDid[trackDid]).toBeDefined();
		expect(snap.byContentDid[trackDid]?.playlistAppearances).toBe(1);
	});

	it('Wave 5D: buildDesktopAuthHeaders opt-in includeCookie sends access_token only; fetchOcmeSourceItems sends it', async () => {
		const { fetchOcmeSourceItems } = await import('../../src/lib/server/multi-source-catalog');
		const session = makeSession({ accessToken: 'fixture-tok-ocme', refreshToken: 'fixture-refresh-never' });
		const withCookie = buildDesktopAuthHeaders(session, { includeCookie: true });
		expect(withCookie).toEqual({
			accept: 'application/json',
			authorization: 'Bearer fixture-tok-ocme',
			cookie: 'access_token=fixture-tok-ocme'
		});
		expect(withCookie.cookie).not.toContain('refresh_token');

		let seenCookie: string | null = null;
		let seenAuth: string | null = null;
		const fetchFn = vi.fn<typeof fetch>(async (_input, init) => {
			const h = new Headers(init?.headers);
			seenCookie = h.get('cookie');
			seenAuth = h.get('authorization');
			return Response.json({ success: true, data: { content: [], hasMore: false, total: 0 } });
		});
		const res = await fetchOcmeSourceItems(
			{
				id: 'ocmeco',
				type: 'ocmeco',
				name: 'OCME Registry',
				baseUrl: 'https://ocmeco.org',
				slug: 'ocmeco',
				showrunnerDid: null,
				enabled: true,
				autoDownload: false,
				tags: ['aimv'],
				accessStatus: 'verified',
				lastCheckedAt: null,
				itemCount: 0
			},
			session,
			{ sessionPath, fetchFn, maxPages: 1 }
		);
		expect(res.ok).toBe(true);
		expect(seenAuth).toBe('Bearer fixture-tok-ocme');
		expect(seenCookie).toBe('access_token=fixture-tok-ocme');
	});

	it('Wave 5D: fetchLiveShowrunnerCommand degrades gracefully when /assignments returns 403 without burning refresh token, and fails closed on 401 or content 403', async () => {
		const { fetchLiveShowrunnerCommand } = await import('../../src/lib/server/showrunner-live');
		writeStoredDesktopSession(makeSession({ email: 'w5d-live@musicvideoshow.ai' }), sessionPath);

		let refreshCalls = 0;
		const contentDid = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:upload-1`;
		const fetchDegraded = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes('/refresh')) {
				refreshCalls += 1;
				return new Response('should not refresh', { status: 500 });
			}
			if (url.includes('/api/showrunner/content/list')) {
				return Response.json({
					success: true,
					data: [{ did: contentDid, title: 'Fresh Video', creatorName: 'Artist', createdAt: '2026-12-17T00:00:00Z' }]
				});
			}
			if (url.includes('/api/showrunner/assignments')) {
				return Response.json({ success: false, error: 'Team access required' }, { status: 403 });
			}
			return new Response('not found', { status: 404 });
		});
		const degraded = await fetchLiveShowrunnerCommand({
			mode: 'local',
			baseUrl: 'https://musicvideoshow.ai',
			sessionPath,
			fetchFn: fetchDegraded
		});
		expect(degraded.source).toBe('live');
		expect(degraded.assignmentsUnavailable).toBe(true);
		expect(degraded.items).toHaveLength(1);
		expect(degraded.items[0]?.contentDid).toBe(contentDid);
		expect(refreshCalls).toBe(0);

		// content/list 200 + assignments 401 must still fail closed with showrunner_auth_required
		const fetchAssign401 = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes('/refresh')) return new Response('unauthorized', { status: 401 });
			if (url.includes('/api/showrunner/content/list')) return Response.json({ success: true, data: [] });
			if (url.includes('/api/showrunner/assignments')) return new Response('unauthorized', { status: 401 });
			return new Response('not found', { status: 404 });
		});
		const fail401 = await fetchLiveShowrunnerCommand({
			mode: 'local',
			baseUrl: 'https://musicvideoshow.ai',
			sessionPath,
			fetchFn: fetchAssign401
		});
		expect(fail401.source).toBe('preview');
		expect(fail401.code).toBe('showrunner_auth_required');

		// content/list 403 + assignments 200 must still fail closed
		const fetchContent403 = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes('/refresh')) return new Response('unauthorized', { status: 401 });
			if (url.includes('/api/showrunner/content/list')) return new Response('forbidden', { status: 403 });
			if (url.includes('/api/showrunner/assignments')) return Response.json({ success: true, data: [] });
			return new Response('not found', { status: 404 });
		});
		const fail403 = await fetchLiveShowrunnerCommand({
			mode: 'local',
			baseUrl: 'https://musicvideoshow.ai',
			sessionPath,
			fetchFn: fetchContent403
		});
		expect(fail403.source).toBe('preview');
		expect(fail403.code).toBe('showrunner_auth_required');
	});

	it('Wave 5D: discoverAccessibleShowrunners sends cookie to ocmeco, upgrades moved Pattern B origin in place, disables forbidden non-primary, and ignores single third-party 401 when another source verifies', async () => {
		const email = 'w5d-disc@musicvideoshow.ai';
		clearDesktopSessionNeedsReconnect(email, 'prod');
		writeStoredDesktopSession(
			makeSession({
				email,
				accessToken: makeJwt(3600),
				sources: [
					{
						id: 'showrunner:ot89',
						type: 'showrunner',
						name: 'zoeausteen (thesoundroom.link)',
						baseUrl: 'https://thesoundroom.link',
						slug: 'ot89',
						showrunnerDid: 'did:webvh:prod.ocmeregistry.com:showrunner:ot89',
						enabled: true,
						autoDownload: true,
						tags: [],
						accessStatus: 'verified',
						lastCheckedAt: null,
						itemCount: 1
					}
				]
			}),
			sessionPath
		);

		let ocmeCookie: string | null = null;
		let srCookie: string | null = null;
		const newOt89Did = `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:ot89`;
		const fetchFn = vi.fn<typeof fetch>(async (input, init) => {
			const url = String(input);
			const h = new Headers(init?.headers);
			if (url.includes('/api/showrunners')) {
				return Response.json({ success: true, data: { showrunners: [] } });
			}
			if (url.includes('/api/sites')) {
				return Response.json({
					success: true,
					data: {
						sites: [
							{
								site_did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv:site:aimv`,
								showrunner_did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:aimv`,
								showrunner_slug: 'aimv',
								site_slug: 'aimv',
								name: 'AIMV',
								domain: 'musicvideoshow.ai',
								status: 'active'
							},
							{
								site_did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:ot89:site:ot89`,
								showrunner_did: newOt89Did,
								showrunner_slug: 'ot89',
								site_slug: 'ot89',
								name: 'zoeausteen',
								domain: 'upload.thesoundroom.link',
								status: 'active'
							},
							{
								site_did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:x401:site:x401`,
								showrunner_did: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:showrunner:x401`,
								showrunner_slug: 'x401',
								site_slug: 'x401',
								name: 'foreign',
								domain: 'foreign.example.com',
								status: 'active'
							}
						]
					}
				});
			}
			if (url.startsWith('https://ocmeco.org/api/content/all')) {
				ocmeCookie = h.get('cookie');
				return Response.json({ success: true, data: { total: 42 } });
			}
			if (url.startsWith('https://musicvideoshow.ai/api/showrunner/content/list')) {
				srCookie = h.get('cookie');
				return Response.json({ success: true, total: 10, data: [] });
			}
			if (url.startsWith('https://upload.thesoundroom.link/api/showrunner/content/list')) {
				return Response.json({ success: false, error: 'Team membership required' }, { status: 403 });
			}
			if (url.startsWith('https://foreign.example.com/api/showrunner/content/list')) {
				return new Response('unauthorized', { status: 401 });
			}
			return new Response('not found', { status: 404 });
		});

		const res = await discoverAccessibleShowrunners({ sessionPath, fetchFn });
		expect(res.ok).toBe(true);
		expect(ocmeCookie).toMatch(/^access_token=/);
		expect(ocmeCookie).not.toContain('refresh_token');
		expect(srCookie).toBeNull();
		if (res.ok) {
			expect(res.session.needsReconnect).toBe(false);
			const ot89Entries = res.session.sources.filter((s) => s.slug === 'ot89' || s.baseUrl.includes('thesoundroom.link'));
			expect(ot89Entries).toHaveLength(1);
			expect(ot89Entries[0]).toMatchObject({
				id: 'showrunner:ot89',
				baseUrl: 'https://upload.thesoundroom.link',
				showrunnerDid: newOt89Did,
				enabled: false,
				accessStatus: 'forbidden'
			});
			const ocme = res.session.sources.find((s) => s.id === 'ocmeco');
			expect(ocme?.accessStatus).toBe('verified');
			expect(ocme?.itemCount).toBe(42);
		}
	});

	it('Wave 5D: download manager does not refresh on 403 and supports clearFinished onlyErrorCodes', async () => {
		const { ShowrunnerDownloadManager } = await import('../../src/lib/server/showrunner-downloads');
		const intakeRoot = join(workDir, 'intake');
		writeStoredDesktopSession(makeSession({ email: 'w5d-dl@musicvideoshow.ai' }), sessionPath);

		let refreshCalls = 0;
		const fetchFn = vi.fn<typeof fetch>(async (input) => {
			const url = String(input);
			if (url.includes('/refresh')) {
				refreshCalls += 1;
				return new Response('no refresh', { status: 500 });
			}
			return new Response('forbidden', { status: 403 });
		});

		const manager = new ShowrunnerDownloadManager({
			intakeRoot,
			sessionPath,
			fetchFn,
			autoResumeOnStartup: false,
			maxAttempts: 1,
			retryBaseDelayMs: 25
		});
		const enq = manager.enqueue([
			{
				contentDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:c-grant`,
				title: 'Ungranted',
				sourceType: 'ocmeco',
				sourceBaseUrl: 'https://ocmeco.org',
				sourceName: 'OCME'
			}
		]);
		expect(enq.ok).toBe(true);
		for (let i = 0; i < 40; i += 1) {
			const snap = manager.getSnapshot();
			if (snap.summary.activeCount === 0 && snap.summary.queuedCount === 0) break;
			await new Promise((r) => setTimeout(r, 25));
		}
		expect(refreshCalls).toBe(0);
		expect(manager.getSnapshot().jobs[0]?.errorCode).toBe('ocmeco_showrunner_grant_required');

		// Seed a second journal entry (http_404) & verify targeted clearFinished preserves it
		const journalPath = join(intakeRoot, 'downloads-journal.json');
		const fsMod = await import('node:fs');
		const journal = JSON.parse(fsMod.readFileSync(journalPath, 'utf8'));
		journal.jobs.push({
			...journal.jobs[0],
			id: 'dl-404-keep',
			contentDid: `did:webvh:${VALID_SCID}:did.ocmeregistry.com:content:c-404`,
			title: 'Missing',
			errorCode: 'http_404'
		});
		fsMod.writeFileSync(journalPath, JSON.stringify(journal));
		const manager2 = new ShowrunnerDownloadManager({
			intakeRoot,
			sessionPath,
			fetchFn,
			autoResumeOnStartup: false
		});
		const cleared = manager2.clearFinished({ onlyErrorCodes: ['ocmeco_showrunner_grant_required'] });
		expect(cleared.jobs.map((j) => j.id)).toEqual(['dl-404-keep']);
	});

	it('Wave 5E: hasBrandableVideoStream skips probed audio-only PCM/WAV files while allowing video streams', async () => {
		const { hasBrandableVideoStream } = await import('../../src/lib/server/showrunner-autopilot');
		expect(hasBrandableVideoStream({ width: 1920, height: 1080, codec: 'h264', audioCodec: 'aac' })).toBe(true);
		expect(hasBrandableVideoStream({ width: null, height: null, codec: 'hevc', audioCodec: 'aac' })).toBe(true);
		expect(hasBrandableVideoStream({ width: null, height: null, codec: null, audioCodec: 'pcm_s16le' })).toBe(false);
		expect(hasBrandableVideoStream({ width: null, height: null, codec: null, audioCodec: null })).toBe(false);
		expect(hasBrandableVideoStream({})).toBe(true);
	});
});
