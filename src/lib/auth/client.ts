import {
	SentinelClient,
	decodeTokenLocally,
	isTokenExpired,
	validateToken,
	SentinelError,
	ErrorCode,
	SentinelCode,
	type SentinelConfig,
	type SentinelResponse,
	type DecodedToken,
	type UserLocals
} from '@nexartis/sentinel-sdk/core';

export {
	SentinelClient,
	decodeTokenLocally,
	isTokenExpired,
	validateToken,
	SentinelError,
	ErrorCode,
	SentinelCode
};
export type { SentinelConfig, SentinelResponse, DecodedToken, UserLocals };

function envString(value: unknown): string | undefined {
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function apiUrl(env?: App.Env): string {
	const raw = envString(env?.SENTINEL_API_URL) ?? envString(env?.VITE_SENTINEL_API_URL);
	if (!raw)
		throw new Error('SENTINEL_API_URL must be configured; auth never uses an implicit authority.');
	const normalized = raw.replace(/\/+$/, '');
	return normalized.endsWith('/api') ? normalized : `${normalized}/api`;
}

export function getSentinelConfig(platform?: { env?: App.Env }): SentinelConfig {
	const baseUrl = envString(platform?.env?.VITE_BASE_URL) ?? envString(platform?.env?.BASE_URL);
	if (!baseUrl)
		throw new Error('VITE_BASE_URL must be configured; auth never infers a deployment URL.');
	return { apiUrl: apiUrl(platform?.env), baseUrl };
}

export function createSentinelFromPlatform(
	platform?: { env?: App.Env },
	fetchFn: typeof fetch = fetch
): SentinelClient {
	const boundFetch: typeof fetch = (input, init) => fetchFn(input, init);
	return new SentinelClient(getSentinelConfig(platform), boundFetch);
}
