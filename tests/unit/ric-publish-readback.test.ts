// SPDX-License-Identifier: MIT
import { describe, expect, it, vi } from 'vitest';
import { UploadPipeline } from '../../src/lib/server/ric-upload-pipeline';

const did = 'did:webvh:prod.ocmeregistry.com:content:upload-abc123';
const media = 'did:webvh:prod.ocmeregistry.com:media:video-123';
const active = { did, status: 'active', isOwner: true, mediaIds: [media] };
function fixture(response: () => Response) {
	const phases: string[] = [];
	const fetchFn = vi.fn<typeof fetch>(async () => response());
	const pipeline = new UploadPipeline({
		gatewayUrl: 'https://gateway.example.invalid',
		accessToken: 'fixture',
		fetchFn,
		onPipelineProgress: event => phases.push(event.phase)
	});
	return { fetchFn, pipeline, phases };
}

describe('canonical publication readback', () => {
	it.each([
		['unavailable', () => Response.json({ success: false }, { status: 503 })],
		['lost response', () => { throw new Error('unavailable'); }],
		['refused', () => Response.json({ success: false, data: active })],
		['absent', () => new Response(null, { status: 204 })],
		['unscoped', () => Response.json({ success: true, data: { status: 'active', mediaIds: [media] } })],
		['mismatched', () => Response.json({ success: true, data: { ...active, did: did + '-other' } })],
		['inactive', () => Response.json({ success: true, data: { ...active, status: 'inactive' } })],
		['deactivated', () => Response.json({ success: true, data: { ...active, deactivated: true } })],
		['no media', () => Response.json({ success: true, data: { ...active, mediaIds: [] } })],
		['not media', () => Response.json({ success: true, data: { ...active, mediaIds: [did] } })],
		['not owner', () => Response.json({ success: true, data: { ...active, isOwner: false } })]
	] as const)('never completes a %s lookup', async (_, response) => {
		const { pipeline, fetchFn, phases } = fixture(response);
		await expect(pipeline.publish(did, {})).rejects.toThrow();
		expect(phases).toEqual(['publishing']);
		expect(fetchFn).toHaveBeenCalledTimes(1);
		expect(fetchFn.mock.calls[0][1]?.method ?? 'GET').toBe('GET');
	});

	it.each([active, { ...active, mediaIds: null, mediaFiles: [{ did: media }] }])(
		'accepts a matching owned active record with media', async data => {
			const { pipeline, fetchFn, phases } = fixture(() =>
				Response.json({ success: true, data: { ...data, splitSheetId: 'sheet-1' } })
			);
			await expect(pipeline.publish(did, {})).resolves.toEqual({
				status: 'active', contentDid: did, mediaDid: media, splitSheetDid: 'sheet-1'
			});
			expect(phases).toEqual(['publishing', 'complete']);
			expect(fetchFn).toHaveBeenCalledTimes(1);
		}
	);
});
