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
			data: { service: string; ownership: string };
		};
		expect(body.data.service).toBe('musicvideoshow-media-studio');
		expect(body.data.ownership).toBe('unclaimed');
		expect(JSON.stringify(body)).not.toContain('MEDIA_STUDIO_SIDECAR_NONCE');
	});
});
