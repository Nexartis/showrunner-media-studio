// SPDX-License-Identifier: MIT
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

import assetsWorker from '../../workers/assets/index';
import { signAssetCapability } from '../../workers/assets/capability';

const BROKER_TEST_VALUE = 'fixture-asset-worker-broker-material-32b';

function healthRequest(): Request {
	return new Request('https://assets.test/health');
}

async function assetRequest(): Promise<Request> {
	const token = await signAssetCapability(
		{
			v: 2,
			tenantRef: 'musicvideoshow',
			projectId: 'channel-bumper',
			assetId: 'ref-1',
			objectKey: 'reference/musicvideoshow/channel-bumper/ref-1/source.png',
			sha256: 'e'.repeat(64),
			expiresAt: Math.floor(Date.now() / 1000) + 300
		},
		BROKER_TEST_VALUE
	);
	return new Request(`https://assets.test/asset/${encodeURIComponent(token)}`);
}

describe('assets worker health', () => {
	it('reports degraded instead of a false ok when bindings are missing', async () => {
		const response = await assetsWorker.fetch(healthRequest(), {} as never);
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			ok: false,
			status: 'degraded',
			error_class: 'asset_bindings_unavailable',
			missing: ['STUDIO_DB', 'STUDIO_MEDIA', 'ASSET_BROKER_SECRET']
		});
	});

	it('reports asset_broker_unconfigured when stores are bound but the signing secret is absent', async () => {
		const response = await assetsWorker.fetch(healthRequest(), {
			STUDIO_DB: env.STUDIO_DB,
			STUDIO_MEDIA: env.STUDIO_MEDIA
		} as never);
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			ok: false,
			status: 'degraded',
			error_class: 'asset_broker_unconfigured',
			missing: ['ASSET_BROKER_SECRET']
		});
	});

	it('probes the bound D1 and R2 surfaces', async () => {
		const response = await assetsWorker.fetch(healthRequest(), {
			STUDIO_DB: env.STUDIO_DB,
			STUDIO_MEDIA: env.STUDIO_MEDIA,
			ASSET_BROKER_SECRET: BROKER_TEST_VALUE
		} as never);
		expect(response.status).toBe(200);
		expect(await response.json()).toMatchObject({
			ok: true,
			status: 'ok',
			service: 'musicvideoshow-media-studio-assets'
		});
	});

	it('classifies a datastore failure on the asset path instead of leaking a 500', async () => {
		const response = await assetsWorker.fetch(await assetRequest(), {
			ASSET_BROKER_SECRET: BROKER_TEST_VALUE,
			STUDIO_DB: {
				prepare() {
					throw new Error('d1 offline');
				}
			},
			STUDIO_MEDIA: {}
		} as never);
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'asset_datastore_unavailable'
		});
	});

	it('classifies a media-store failure on the asset path instead of leaking a 500', async () => {
		const response = await assetsWorker.fetch(await assetRequest(), {
			ASSET_BROKER_SECRET: BROKER_TEST_VALUE,
			STUDIO_DB: {
				prepare() {
					return {
						bind() {
							return {
								async first() {
									return {
										object_key: 'reference/musicvideoshow/channel-bumper/ref-1/source.png',
										sha256: 'e'.repeat(64),
										media_type: 'image/png'
									};
								}
							};
						}
					};
				}
			},
			STUDIO_MEDIA: {
				async get() {
					throw new Error('r2 offline');
				}
			}
		} as never);
		expect(response.status).toBe(503);
		expect(await response.json()).toMatchObject({
			ok: false,
			error_class: 'asset_media_store_unavailable'
		});
	});
});
