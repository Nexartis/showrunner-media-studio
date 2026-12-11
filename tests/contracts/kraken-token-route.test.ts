// SPDX-License-Identifier: MIT
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GET } from '../../src/routes/api/kraken/token/+server';

function event(env: Record<string, unknown>, actorId = 'local-sidecar-operator') {
	const url = new URL('http://127.0.0.1/api/kraken/token?project=channel-bumper-001');
	return {
		url,
		request: new Request(url),
		platform: { env },
		locals: {
			user: { isAuthenticated: true, id: actorId, roles: ['showrunner'] },
			tenantRef: 'aimvc'
		}
	} as unknown as Parameters<typeof GET>[0];
}

afterEach(() => vi.unstubAllGlobals());

describe('Kraken token route configuration', () => {
	it('uses the configured Kraken API URL and returns the exact scoped room', async () => {
		const upstream = vi.fn(async (...requestArgs: [RequestInfo | URL, RequestInit?]) => {
			void requestArgs;
			return Response.json({ token: 'room-token', expires_at: 1_800_000_000 });
		});
		vi.stubGlobal('fetch', upstream);

		const response = await GET(
			event({
				KRAKEN_TOKEN: 'krk_fixture_secret',
				KRAKEN_URL: 'wss://kraken-sync.test',
				KRAKEN_API_URL: 'https://kraken-control.test/root/',
				KRAKEN_APP_ID: 'musicvideoshow-media-studio'
			})
		);

		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			token: 'room-token',
			url: 'wss://kraken-sync.test',
			roomId: 'media-studio:project:aimvc:channel-bumper-001'
		});
		expect(upstream).toHaveBeenCalledOnce();
		expect(upstream.mock.calls[0]?.[0]).toBe('https://kraken-control.test/root/api/tokens');
	});

	it('fails loudly when KRAKEN_TOKEN is absent', async () => {
		const response = await GET(
			event({
				KRAKEN_URL: 'wss://kraken-sync.test',
				KRAKEN_API_URL: 'https://kraken-control.test',
				KRAKEN_APP_ID: 'musicvideoshow-media-studio'
			})
		);

		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'kraken_unconfigured',
			message: 'Kraken collaboration credentials are not configured'
		});
	});

	it('does not issue a room token to a nonmember who guesses an existing project ID', async () => {
		const db = {
			prepare(sql: string) {
				return {
					bind() {
						return {
							first: async () =>
								sql.includes('studio_project_members') ? null : { project_id: 'channel-bumper-001' }
						};
					}
				};
			}
		};
		const upstream = vi.fn();
		vi.stubGlobal('fetch', upstream);
		const response = await GET(
			event(
				{
					STUDIO_DB: db,
					KRAKEN_TOKEN: 'krk_fixture_secret',
					KRAKEN_URL: 'wss://kraken-sync.test',
					KRAKEN_API_URL: 'https://kraken-control.test',
					KRAKEN_APP_ID: 'musicvideoshow-media-studio'
				},
				'not-a-member'
			)
		);
		expect(response.status).toBe(404);
		expect(await response.json()).toMatchObject({ error_class: 'studio_project_not_found' });
		expect(upstream).not.toHaveBeenCalled();
	});
});
