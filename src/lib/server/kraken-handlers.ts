// SPDX-FileCopyrightText: 2026 Nexartis, LLC
// SPDX-License-Identifier: MIT

import type { RequestEvent } from '@sveltejs/kit';
import { stripTrailingSlashes } from '$lib/collaboration/kraken-client';

export interface KrakenHandlersOptions {
	app_id: string;
	krakenUrl: string;
	krakenApiUrl?: string;
	scope?: 'read' | 'write' | 'admin';
	ttlSeconds?: number;
	room?: string;
	getRoom?: (event: RequestEvent) => string | Promise<string>;
	getAppKey?: (event: RequestEvent) => string | null | undefined | Promise<string | null | undefined>;
	getMasterToken?: (
		event: RequestEvent
	) => string | null | undefined | Promise<string | null | undefined>;
}

const TOKEN_CACHE_MAX_ENTRIES = 64;
const TOKEN_CACHE_MIN_REMAINING_MS = 60_000;

function computeDefaultKrakenApiUrl(krakenUrl: string): string {
	try {
		const httpUrl = krakenUrl.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
		return new URL(httpUrl).origin;
	} catch {
		return krakenUrl;
	}
}

function jsonResponse(body: Record<string, unknown>, status: number): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			'Content-Type': 'application/json',
			'Cache-Control': 'no-store, max-age=0'
		}
	});
}

function parseExpiresAtMs(expiresAt: number | string): number {
	let epoch: number;
	if (typeof expiresAt === 'number') {
		epoch = expiresAt;
	} else {
		const trimmed = expiresAt.trim();
		epoch = /^-?\d+(\.\d+)?$/.test(trimmed) ? Number(trimmed) : Date.parse(trimmed);
	}
	if (!Number.isFinite(epoch)) {
		throw new Error(
			`Invalid token expiry from Kraken upstream: unparseable expires_at ${JSON.stringify(expiresAt)}`
		);
	}
	return epoch > 1e11 ? epoch : epoch * 1000;
}

export async function exchangeRoomToken(
	opts: {
		appKey?: string | null;
		masterToken?: string | null;
		krakenApiUrl: string;
		appId: string;
		scope?: string;
		room?: string;
		ttlSeconds?: number;
	},
	fetchFn: typeof fetch = fetch
): Promise<{ token: string; expires_at?: number | string }> {
	const appKey = opts.appKey ?? opts.masterToken;
	const { krakenApiUrl, appId, scope = 'write', room, ttlSeconds = 3600 } = opts;
	if (!appKey) {
		throw new Error('Kraken app key not configured');
	}
	const tokenEndpoint = `${stripTrailingSlashes(krakenApiUrl)}/api/tokens`;
	let response: Response;
	try {
		response = await fetchFn(tokenEndpoint, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${appKey}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({
				app_id: appId,
				scope,
				...(room ? { room } : {}),
				ttl_seconds: ttlSeconds
			})
		});
	} catch (err) {
		let detail = err instanceof Error ? err.message : 'Network error';
		if (appKey) detail = detail.replaceAll(appKey, '[REDACTED]');
		throw new Error(`Failed to connect to Kraken upstream: ${detail}`, { cause: err });
	}

	if (!response.ok) {
		let detail = `Upstream status ${response.status}`;
		try {
			const text = await response.text();
			if (text) {
				try {
					const parsed = JSON.parse(text) as {
						error?: string;
						message?: string;
						detail?: string;
					};
					detail = parsed.error || parsed.message || parsed.detail || text;
				} catch {
					detail = text;
				}
			}
		} catch {
			// Ignore body parse errors
		}
		if (appKey) detail = detail.replaceAll(appKey, '[REDACTED]');
		throw new Error(`Failed to mint room token from Kraken upstream: ${detail}`);
	}

	const data = (await response.json()) as { token: string; expires_at?: number | string };
	return { token: data.token, expires_at: data.expires_at };
}

export function createKrakenHandlers(options: KrakenHandlersOptions) {
	const appId = options.app_id;
	const krakenUrl = options.krakenUrl;
	const krakenApiUrl = options.krakenApiUrl || computeDefaultKrakenApiUrl(krakenUrl);
	const ttlSeconds = options.ttlSeconds ?? 3600;
	const scope = options.scope ?? 'write';
	const fixedRoom = options.room;
	const getRoom = options.getRoom;
	const getAppKey = options.getAppKey ?? options.getMasterToken;

	if (!getAppKey) {
		throw new Error('createKrakenHandlers requires getAppKey');
	}
	if (fixedRoom !== undefined && getRoom !== undefined) {
		throw new Error('createKrakenHandlers accepts a fixed "room" or "getRoom", not both');
	}

	const tokenCache = new Map<string, { token: string; expiresAtMs: number }>();

	const GET = async (event: RequestEvent): Promise<Response> => {
		const now = Date.now();
		let room = fixedRoom;
		if (getRoom) {
			try {
				const resolved = await getRoom(event);
				if (typeof resolved !== 'string' || resolved.trim() === '') {
					return jsonResponse(
						{
							error: 'Resolved room is empty or invalid',
							detail: 'getRoom must return a non-empty string'
						},
						500
					);
				}
				room = resolved;
			} catch (err) {
				return jsonResponse(
					{
						error: 'Failed to resolve room',
						detail: err instanceof Error ? err.message : 'Room resolver failed'
					},
					500
				);
			}
		}

		const cacheKey = `${appId}\u0000${room ?? ''}\u0000${scope}`;
		const cached = tokenCache.get(cacheKey);
		if (cached) {
			if (cached.expiresAtMs - now > TOKEN_CACHE_MIN_REMAINING_MS) {
				tokenCache.delete(cacheKey);
				tokenCache.set(cacheKey, cached);
				return jsonResponse(
					{
						token: cached.token,
						url: krakenUrl,
						expires_at: Math.floor(cached.expiresAtMs / 1000)
					},
					200
				);
			}
			tokenCache.delete(cacheKey);
		}

		let appKey: string | null | undefined;
		try {
			appKey = await getAppKey(event);
		} catch (err) {
			return jsonResponse(
				{
					error: 'Failed to retrieve app key',
					detail: err instanceof Error ? err.message : 'App key getter failed'
				},
				500
			);
		}
		if (!appKey) {
			return jsonResponse({ error: 'Kraken app key not configured' }, 500);
		}

		try {
			const data = await exchangeRoomToken({
				krakenApiUrl,
				appKey,
				appId,
				scope,
				room,
				ttlSeconds
			});
			const expiresAtMs =
				data.expires_at == null ? Date.now() + ttlSeconds * 1000 : parseExpiresAtMs(data.expires_at);
			tokenCache.delete(cacheKey);
			tokenCache.set(cacheKey, { token: data.token, expiresAtMs });
			while (tokenCache.size > TOKEN_CACHE_MAX_ENTRIES) {
				const oldest = tokenCache.keys().next().value;
				if (oldest !== undefined) tokenCache.delete(oldest);
			}
			return jsonResponse(
				{ token: data.token, url: krakenUrl, expires_at: Math.floor(expiresAtMs / 1000) },
				200
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : 'Error exchanging token';
			let errorText = 'Failed to exchange token with Kraken upstream';
			let detail = msg;
			for (const prefix of [
				'Failed to mint room token from Kraken upstream: ',
				'Failed to connect to Kraken upstream: ',
				'Invalid token expiry from Kraken upstream: '
			]) {
				if (msg.startsWith(prefix)) {
					errorText = prefix.slice(0, -2);
					detail = msg.slice(prefix.length);
					break;
				}
			}
			return jsonResponse({ error: errorText, detail }, 502);
		}
	};

	return { GET };
}
