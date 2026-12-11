// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import { createCipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
	completeShowrunnerPairing,
	isCanonicalShowrunnerOrigin,
	isTrustedShowrunnerOrigin,
	readPairedShowrunnerOrigins
} from '../../src/lib/server/showrunner-pairing-client';

function encryptTestPayload(payload: Record<string, unknown>, keyBuf: Buffer) {
	const iv = randomBytes(12);
	const cipher = createCipheriv('aes-256-gcm', keyBuf, iv);
	const enc = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
	const tag = cipher.getAuthTag();
	return {
		ciphertextB64: Buffer.concat([enc, tag]).toString('base64'),
		ivB64: iv.toString('base64'),
		ephemeralKey: keyBuf.toString('base64url')
	};
}

describe('Showrunner Media Studio 1-click AEAD pairing client', () => {
	const pairCode = `pair_${'a'.repeat(48)}`;

	it('redeems, decrypts, persists session, and binds canonical Showrunner origin', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'showrunner-pair-test-'));
		const sessionPath = join(dir, 'showrunner-connection.json');
		const originsPath = join(dir, 'trusted-origins.json');
		try {
			const key = randomBytes(32);
			const nowMs = 1_800_000_000_000;
			const { ciphertextB64, ivB64, ephemeralKey } = encryptTestPayload(
				{
					accessToken: 'fixture-jwt-abc',
					refreshToken: 'fixture-refresh',
					siteOrigin: 'https://musicvideoshow.ai',
					creatorEmail: 'operator@musicvideoshow.ai',
					issuedAt: nowMs - 5_000
				},
				key
			);

			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = typeof input === 'string' ? input : input.toString();
				if (url === 'https://musicvideoshow.ai/api/studio/pair/exchange') {
					return new Response(
						JSON.stringify({
							ok: true,
							siteOrigin: 'https://musicvideoshow.ai',
							ciphertextB64,
							ivB64
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				if (url === 'https://musicvideoshow.ai/api/session-binding') {
					return new Response(
						JSON.stringify({
							ok: true,
							schemaVersion: 'showrunner-session-binding/1',
							authenticated: true,
							actorId: 'actor-1',
							sub: 'sub-1',
							email: 'operator@musicvideoshow.ai',
							did: 'did:webvh:ocmeregistry.com:showrunner:aimvs',
							siteDid: 'did:webvh:ocmeregistry.com:site:aimvs',
							role: 'showrunner',
							membershipStatus: 'active',
							ownerFallback: false,
							resolvedAt: new Date(nowMs).toISOString(),
							source: 'sentinel-validate'
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response('not found', { status: 404 });
			});

			const res = await completeShowrunnerPairing({
				siteUrl: 'https://musicvideoshow.ai/',
				pairCode,
				ephemeralKey,
				sessionPath,
				trustedOriginsPath: originsPath,
				fetchFn: fetchMock as unknown as typeof fetch,
				nowMs
			});

			expect(res.ok).toBe(true);
			if (res.ok) {
				expect(res.siteOrigin).toBe('https://musicvideoshow.ai');
				expect(res.session.connected).toBe(true);
				expect(res.session.showrunnerBaseUrl).toBe('https://musicvideoshow.ai');
				expect(res.session.role).toBe('showrunner');
			}
			const stored = JSON.parse(readFileSync(sessionPath, 'utf8')) as { accessToken: string };
			expect(stored.accessToken).toBe('fixture-jwt-abc');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('rejects untrusted custom origin unless allowCustomOrigin=true, then persists trust', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'showrunner-pair-custom-'));
		const sessionPath = join(dir, 'showrunner-connection.json');
		const originsPath = join(dir, 'trusted-origins.json');
		try {
			const key = randomBytes(32);
			const nowMs = 1_800_000_000_000;
			const { ciphertextB64, ivB64, ephemeralKey } = encryptTestPayload(
				{
					accessToken: 'custom-jwt-123',
					refreshToken: null,
					siteOrigin: 'https://indieshowrunner.example.com',
					creatorEmail: 'host@indieshowrunner.example.com',
					issuedAt: nowMs
				},
				key
			);

			expect(isCanonicalShowrunnerOrigin('https://indieshowrunner.example.com')).toBe(false);

			const denied = await completeShowrunnerPairing({
				siteUrl: 'https://indieshowrunner.example.com',
				pairCode,
				ephemeralKey,
				allowCustomOrigin: false,
				sessionPath,
				trustedOriginsPath: originsPath,
				nowMs
			});
			expect(denied.ok).toBe(false);
			if (!denied.ok) expect(denied.code).toBe('untrusted_custom_origin');

			const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
				const url = typeof input === 'string' ? input : input.toString();
				if (url === 'https://indieshowrunner.example.com/api/studio/pair/exchange') {
					return new Response(
						JSON.stringify({
							ok: true,
							siteOrigin: 'https://indieshowrunner.example.com',
							ciphertextB64,
							ivB64
						}),
						{ status: 200, headers: { 'content-type': 'application/json' } }
					);
				}
				return new Response(JSON.stringify({ items: [] }), { status: 200 });
			});

			const allowed = await completeShowrunnerPairing({
				siteUrl: 'https://indieshowrunner.example.com',
				pairCode,
				ephemeralKey,
				allowCustomOrigin: true,
				sessionPath,
				trustedOriginsPath: originsPath,
				fetchFn: fetchMock as unknown as typeof fetch,
				nowMs
			});
			expect(allowed.ok).toBe(true);
			expect(readPairedShowrunnerOrigins(originsPath)).toContain(
				'https://indieshowrunner.example.com'
			);
			expect(isTrustedShowrunnerOrigin('https://indieshowrunner.example.com', originsPath)).toBe(true);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});

	it('fails closed on tampered ciphertext, mismatched siteOrigin, expired timestamp, or SSRF URL', async () => {
		const dir = mkdtempSync(join(tmpdir(), 'showrunner-pair-fail-'));
		const sessionPath = join(dir, 'showrunner-connection.json');
		const originsPath = join(dir, 'trusted-origins.json');
		try {
			const key = randomBytes(32);
			const nowMs = 1_800_000_000_000;
			const { ciphertextB64, ivB64, ephemeralKey } = encryptTestPayload(
				{
					accessToken: 'jwt',
					refreshToken: null,
					siteOrigin: 'https://evil.example.com',
					creatorEmail: 'a@b.com',
					issuedAt: nowMs - 10 * 60_000
				},
				key
			);

			const ssrf = await completeShowrunnerPairing({
				siteUrl: 'http://169.254.169.254',
				pairCode,
				ephemeralKey,
				allowCustomOrigin: true
			});
			expect(ssrf.ok).toBe(false);

			const originMismatch = await completeShowrunnerPairing({
				siteUrl: 'https://musicvideoshow.ai',
				pairCode,
				ephemeralKey,
				sessionPath,
				trustedOriginsPath: originsPath,
				nowMs,
				fetchFn: (async () =>
					new Response(
						JSON.stringify({
							ok: true,
							siteOrigin: 'https://musicvideoshow.ai',
							ciphertextB64,
							ivB64
						}),
						{ status: 200 }
					)) as unknown as typeof fetch
			});
			expect(originMismatch.ok).toBe(false);
			if (!originMismatch.ok) expect(originMismatch.code).toBe('pairing_payload_origin_mismatch');

			const wrongKey = randomBytes(32).toString('base64url');
			const badTag = await completeShowrunnerPairing({
				siteUrl: 'https://musicvideoshow.ai',
				pairCode,
				ephemeralKey: wrongKey,
				sessionPath,
				trustedOriginsPath: originsPath,
				nowMs,
				fetchFn: (async () =>
					new Response(
						JSON.stringify({
							ok: true,
							siteOrigin: 'https://musicvideoshow.ai',
							ciphertextB64,
							ivB64
						}),
						{ status: 200 }
					)) as unknown as typeof fetch
			});
			expect(badTag.ok).toBe(false);
			if (!badTag.ok) expect(badTag.code).toBe('pairing_decrypt_failed');

			const expiredBundle = encryptTestPayload(
				{
					accessToken: 'jwt',
					refreshToken: null,
					siteOrigin: 'https://musicvideoshow.ai',
					creatorEmail: 'a@b.com',
					issuedAt: nowMs - 10 * 60_000
				},
				key
			);
			const expired = await completeShowrunnerPairing({
				siteUrl: 'https://musicvideoshow.ai',
				pairCode,
				ephemeralKey: expiredBundle.ephemeralKey,
				sessionPath,
				trustedOriginsPath: originsPath,
				nowMs,
				fetchFn: (async () =>
					new Response(
						JSON.stringify({
							ok: true,
							siteOrigin: 'https://musicvideoshow.ai',
							ciphertextB64: expiredBundle.ciphertextB64,
							ivB64: expiredBundle.ivB64
						}),
						{ status: 200 }
					)) as unknown as typeof fetch
			});
			expect(expired.ok).toBe(false);
			if (!expired.ok) expect(expired.code).toBe('pairing_payload_expired');
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	});
});
