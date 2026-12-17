// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';
import { GET } from './+server';

describe('health endpoint', () => {
	it('identifies the service without disclosing ownership material', async () => {
		const response = await GET({
			request: new Request('http://127.0.0.1:5176/api/health'),
			locals: { requestId: 'request-1' },
			platform: undefined
		} as never);
		const body = (await response.json()) as {
			data: { service: string; ownership: string; sourceSha: string | null };
		};
		expect(body.data.service).toBe('musicvideoshow-media-studio');
		expect(body.data.ownership).toBe('unclaimed');
		expect(body.data.sourceSha).toBeNull();
		expect(JSON.stringify(body)).not.toContain('MEDIA_STUDIO_SIDECAR_NONCE');
	});

	it('binds an exact source commit from the deployment version tag', async () => {
		const sourceSha = 'a'.repeat(40);
		const response = await GET({
			request: new Request('https://studio-dev.musicvideoshow.ai/api/health'),
			locals: { requestId: 'request-2' },
			platform: {
				env: {
					CF_VERSION_METADATA: {
						id: 'deployment-id',
						tag: sourceSha,
						timestamp: '2026-09-13T00:00:00Z'
					}
				}
			}
		} as never);
		const body = (await response.json()) as {
			data: { version: string; sourceSha: string | null; sourceStatus: string };
		};
		expect(body.data).toMatchObject({
			version: 'deployment-id',
			sourceSha,
			sourceStatus: 'verified'
		});
	});

	it('uses the configured local source instead of Miniflare development metadata', async () => {
		const sourceSha = 'e'.repeat(40);
		const response = await GET({
			request: new Request('http://127.0.0.1:5176/api/health'),
			locals: { requestId: 'local-source' },
			platform: {
				env: {
					MEDIA_STUDIO_RUNTIME: 'local',
					MEDIA_STUDIO_SOURCE_SHA: sourceSha,
					CF_VERSION_METADATA: { id: 'random-development-version' }
				}
			}
		} as never);
		const body = await response.json();
		expect(body.data).toMatchObject({ version: 'local', sourceSha, sourceStatus: 'verified' });
	});

	it('fails source verification when a stale configured SHA conflicts with the deployment tag', async () => {
		const response = await GET({
			request: new Request('https://studio-dev.musicvideoshow.ai/api/health'),
			locals: { requestId: 'request-3' },
			platform: {
				env: {
					MEDIA_STUDIO_SOURCE_SHA: 'b'.repeat(40),
					CF_VERSION_METADATA: {
						id: 'deployment-id',
						tag: 'c'.repeat(40),
						timestamp: '2026-09-13T00:00:00Z'
					}
				}
			}
		} as never);
		const body = (await response.json()) as {
			data: { sourceSha: string | null; sourceStatus: string };
		};
		expect(body.data).toMatchObject({ sourceSha: null, sourceStatus: 'mismatch' });
	});

	it('does not fall back to a configured SHA when Cloudflare metadata has no valid tag', async () => {
		const response = await GET({
			request: new Request('https://studio-dev.musicvideoshow.ai/api/health'),
			locals: { requestId: 'request-4' },
			platform: {
				env: {
					MEDIA_STUDIO_SOURCE_SHA: 'd'.repeat(40),
					CF_VERSION_METADATA: {
						id: 'untagged-deployment',
						tag: 'not-a-source-sha',
						timestamp: '2026-09-13T00:00:00Z'
					}
				}
			}
		} as never);
		const body = (await response.json()) as {
			data: { sourceSha: string | null; sourceStatus: string };
		};
		expect(body.data).toMatchObject({ sourceSha: null, sourceStatus: 'unavailable' });
	});
});
