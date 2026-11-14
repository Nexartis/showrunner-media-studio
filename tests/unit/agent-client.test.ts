// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';
import { readDirectorReply } from '../../src/lib/agent/client';
import { POST } from '../../src/routes/api/agent/chat/+server';

function localEvent(request: Request) {
	return {
		request,
		url: new URL(request.url),
		platform: { env: { MEDIA_STUDIO_RUNTIME: 'local', ENVIRONMENT: 'local' } },
		locals: {
			user: { isAuthenticated: true, id: 'local-sidecar-operator', roles: ['owner'] },
			tenantRef: 'local-musicvideoshow',
			platformServices: { localControlPlane: {} }
		}
	} as never;
}

describe('Director client boundary', () => {
	it.each([400, 401, 409, 500])(
		'rejects HTTP %s even with a success-shaped action',
		async (status) => {
			await expect(
				readDirectorReply(
					Response.json(
						{ ok: true, reply: 'Saved', action: { type: 'save_compilation_draft' } },
						{ status }
					)
				)
			).rejects.toThrow(`director_http_${status}`);
		}
	);
	it('rejects invalid JSON and malformed success envelopes', async () => {
		await expect(readDirectorReply(new Response('<html>offline</html>'))).rejects.toThrow(
			'director_invalid_json'
		);
		for (const body of [
			{ ok: false },
			{ ok: true, reply: 4 },
			{ ok: true, reply: 'Ready', action: {} },
			{ ok: true, reply: 'Ready', picker: { question: 'Choose', options: [{}] } }
		]) {
			await expect(readDirectorReply(Response.json(body))).rejects.toThrow(
				'director_invalid_reply'
			);
		}
	});
	it('rejects false completion claims and drops unissued receipt fields', async () => {
		await expect(
			readDirectorReply(
				Response.json({
					ok: true,
					reply: 'Ready',
					toolCall: { name: 'save', args: {}, status: 'completed' }
				})
			)
		).rejects.toThrow('director_invalid_reply');
		const reply = await readDirectorReply(
			Response.json({
				ok: true,
				reply: 'Ready',
				receiptId: 'unissued',
				layer3: { receiptId: 'unissued' }
			})
		);
		expect(reply).not.toHaveProperty('receiptId');
		expect(reply.layer3).not.toHaveProperty('receiptId');
	});
	it.each([
		'Show capabilities',
		'List saved drafts',
		'Load draft 1',
		'Save draft',
		'Select clip 2',
		'Explain export review holds'
	])('accepts the actual server contract: %s', async (message) => {
		const request = new Request('http://localhost/api/agent/chat', {
			method: 'POST',
			body: JSON.stringify({ message })
		});
		const reply = await readDirectorReply(await POST(localEvent(request)));
		expect(reply.ok).toBe(true);
	});
});
