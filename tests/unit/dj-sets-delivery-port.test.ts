// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import type {
	DownloadManifest,
	TransferReceipt,
	UploadTicket
} from '../../src/lib/server/showrunner-delivery/contracts.ts';
import {
	createDeliveryPort,
	createFakeDeliveryPort,
	DELIVERY_ENV_NAMES,
	DELIVERY_ROUTES,
	DeliveryPortError
} from '../../src/lib/server/showrunner-delivery/port.ts';

const BASE = 'https://showrunner.example.test';
const TOKEN = 'super-secret-token-value';
const TOKEN_ENV = { SHOWRUNNER_SERVICE_TOKEN: TOKEN };

const uploadRequest = {
	idempotencyKey: 'upload-key-1',
	draftDid: 'did:webvh:showrunner:draft:one',
	bytes: 4_096,
	sha256: 'a'.repeat(64)
};

const uploadTicket: UploadTicket = {
	ticketId: 'ticket-1',
	idempotencyKey: uploadRequest.idempotencyKey,
	targetUrl: `${BASE}/uploads/upload-key-1`,
	draftDid: uploadRequest.draftDid,
	expiresAt: '2030-01-01T00:00:00.000Z'
};

const receipt: TransferReceipt = {
	id: 'receipt-1',
	kind: 'upload',
	idempotencyKey: uploadRequest.idempotencyKey,
	status: 'done',
	artifactSha256: uploadRequest.sha256,
	bytes: uploadRequest.bytes,
	at: '2026-11-26T12:00:00.000Z'
};

const downloadManifest: DownloadManifest = {
	items: [
		{
			contentDid: 'did:webvh:dev.ocmeregistry.com:content:one',
			url: `${BASE}/downloads/one`,
			sha256: 'b'.repeat(64),
			bytes: 2_048,
			ttlSeconds: 3_600
		}
	]
};

interface RecordedCall {
	url: string;
	init: RequestInit;
}

function recordingFetch(
	handler: (url: string, init: RequestInit) => Response | Promise<Response>
): { impl: typeof fetch; calls: RecordedCall[] } {
	const calls: RecordedCall[] = [];
	const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
		const url =
			typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
		const recorded = init ?? {};
		calls.push({ url, init: recorded });
		return handler(url, recorded);
	}) as typeof fetch;
	return { impl, calls };
}

function jsonResponse(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: { 'content-type': 'application/json' }
	});
}

async function rejection(promise: Promise<unknown>): Promise<DeliveryPortError> {
	try {
		await promise;
	} catch (error) {
		expect(error).toBeInstanceOf(DeliveryPortError);
		return error as DeliveryPortError;
	}
	throw new Error('expected the delivery port to refuse');
}

describe('DJ Sets delivery port — unconfigured refusals', () => {
	it('refuses every method with both env names when nothing is provisioned', async () => {
		const port = createDeliveryPort({ env: {} });
		for (const error of [
			await rejection(port.requestUpload(uploadRequest)),
			await rejection(port.downloadBatch({ idempotencyKey: 'dl', contentDids: ['did:a'] })),
			await rejection(port.poll({ idempotencyKey: 'upload-key-1' })),
			await rejection(port.receipt({ receiptId: 'receipt-1' }))
		]) {
			expect(error.code).toBe('showrunner_transfer_unconfigured');
			expect(error.details.missingEnv).toEqual([...DELIVERY_ENV_NAMES]);
		}
	});

	it('names only the token when the base URL is provisioned via env', async () => {
		const port = createDeliveryPort({ env: { SHOWRUNNER_BASE_URL: BASE } });
		const error = await rejection(port.requestUpload(uploadRequest));
		expect(error.code).toBe('showrunner_transfer_unconfigured');
		expect(error.details.missingEnv).toEqual(['SHOWRUNNER_SERVICE_TOKEN']);
	});

	it('treats a blank token as missing and never echoes it', async () => {
		const port = createDeliveryPort({
			baseUrl: BASE,
			env: { SHOWRUNNER_SERVICE_TOKEN: '   ' }
		});
		const error = await rejection(port.requestUpload(uploadRequest));
		expect(error.code).toBe('showrunner_transfer_unconfigured');
		expect(error.details.missingEnv).toEqual(['SHOWRUNNER_SERVICE_TOKEN']);
		expect(error.message).not.toContain('   ');
	});

	it('refuses a base URL that is not an absolute URL', () => {
		try {
			createDeliveryPort({ baseUrl: 'not-a-url', env: TOKEN_ENV });
			throw new Error('expected an invalid base URL to refuse');
		} catch (error) {
			expect(error).toBeInstanceOf(DeliveryPortError);
			expect((error as DeliveryPortError).code).toBe('showrunner_transfer_invalid_configuration');
		}
	});
});

describe('DJ Sets delivery port — transport wiring (fake fetch)', () => {
	it('posts the upload request with the bearer token and idempotency key', async () => {
		const { impl, calls } = recordingFetch(() => jsonResponse(uploadTicket));
		const port = createDeliveryPort({ baseUrl: BASE, env: TOKEN_ENV, fetchImpl: impl });

		const result = await port.requestUpload(uploadRequest);

		expect(result).toEqual(uploadTicket);
		expect(calls).toHaveLength(1);
		expect(calls[0].url).toBe(`${BASE}${DELIVERY_ROUTES.uploads}`);
		expect(calls[0].init.method).toBe('POST');
		const headers = new Headers(calls[0].init.headers);
		expect(headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
		expect(headers.get('idempotency-key')).toBe(uploadRequest.idempotencyKey);
		expect(JSON.parse(String(calls[0].init.body))).toMatchObject({
			idempotencyKey: uploadRequest.idempotencyKey,
			draftDid: uploadRequest.draftDid
		});
	});

	it('rejects valid-shaped transport responses for another delivery identity', async () => {
		const portFor = (body: unknown) =>
			createDeliveryPort({
				baseUrl: BASE,
				env: TOKEN_ENV,
				fetchImpl: recordingFetch(() => jsonResponse(body)).impl
			});
		expect(
			(
				await rejection(
					portFor({ ...uploadTicket, idempotencyKey: 'other' }).requestUpload(uploadRequest)
				)
			).code
		).toBe('showrunner_transfer_invalid_response');
		expect(
			(
				await rejection(
					portFor({ ...uploadTicket, draftDid: 'other' }).requestUpload(uploadRequest)
				)
			).code
		).toBe('showrunner_transfer_invalid_response');
		expect((await rejection(portFor(receipt).poll({ idempotencyKey: 'other' }))).code).toBe(
			'showrunner_transfer_invalid_response'
		);
		expect((await rejection(portFor(receipt).receipt({ receiptId: 'other' }))).code).toBe(
			'showrunner_transfer_invalid_response'
		);
		expect(
			(await rejection(portFor(receipt).submit({ idempotencyKey: 'other', playlistId: 'p' }))).code
		).toBe('showrunner_transfer_invalid_response');
	});

	it('posts the batch download request and parses the manifest', async () => {
		const { impl, calls } = recordingFetch(() => jsonResponse(downloadManifest));
		const port = createDeliveryPort({ baseUrl: BASE, env: TOKEN_ENV, fetchImpl: impl });
		const request = {
			idempotencyKey: 'download-key-1',
			contentDids: downloadManifest.items.map((item) => item.contentDid)
		};

		const result = await port.downloadBatch(request);

		expect(result).toEqual(downloadManifest);
		expect(calls[0].url).toBe(`${BASE}${DELIVERY_ROUTES.downloads}`);
		const headers = new Headers(calls[0].init.headers);
		expect(headers.get('idempotency-key')).toBe(request.idempotencyKey);
	});

	it('looks a receipt up by idempotency key and by receipt id', async () => {
		const { impl, calls } = recordingFetch(() => jsonResponse(receipt));
		const port = createDeliveryPort({ baseUrl: BASE, env: TOKEN_ENV, fetchImpl: impl });

		expect(await port.receipt({ idempotencyKey: uploadRequest.idempotencyKey })).toEqual(receipt);
		expect(await port.poll({ receiptId: receipt.id })).toEqual(receipt);

		expect(calls[0].url).toBe(
			`${BASE}${DELIVERY_ROUTES.receipts}?idempotencyKey=${encodeURIComponent(
				uploadRequest.idempotencyKey
			)}`
		);
		expect(calls[1].url).toBe(`${BASE}${DELIVERY_ROUTES.receipts}/${receipt.id}`);
		expect(calls.every((call) => call.init.method === 'GET')).toBe(true);
	});

	it('classifies an HTTP failure without leaking the token', async () => {
		const { impl } = recordingFetch(() => jsonResponse({ error: 'nope' }, 503));
		const port = createDeliveryPort({ baseUrl: BASE, env: TOKEN_ENV, fetchImpl: impl });

		const error = await rejection(port.requestUpload(uploadRequest));
		expect(error.code).toBe('showrunner_transfer_request_failed');
		expect(error.details).toMatchObject({ status: 503, method: 'requestUpload' });
		expect(error.message).not.toContain(TOKEN);
		expect(JSON.stringify(error.details)).not.toContain(TOKEN);
	});

	it('classifies a non-JSON success and an invalid ticket as invalid responses', async () => {
		const textPort = createDeliveryPort({
			baseUrl: BASE,
			env: TOKEN_ENV,
			fetchImpl: recordingFetch(() => new Response('not json', { status: 200 })).impl
		});
		expect((await rejection(textPort.requestUpload(uploadRequest))).code).toBe(
			'showrunner_transfer_invalid_response'
		);

		const shapePort = createDeliveryPort({
			baseUrl: BASE,
			env: TOKEN_ENV,
			fetchImpl: recordingFetch(() => jsonResponse({ ticketId: 'only' })).impl
		});
		expect((await rejection(shapePort.requestUpload(uploadRequest))).code).toBe(
			'showrunner_transfer_invalid_response'
		);
	});

	it('refuses a receipt lookup with neither key nor id before any network call', async () => {
		const { impl, calls } = recordingFetch(() => jsonResponse(receipt));
		const port = createDeliveryPort({ baseUrl: BASE, env: TOKEN_ENV, fetchImpl: impl });

		const error = await rejection(port.receipt({}));
		expect(error.code).toBe('showrunner_transfer_invalid_request');
		expect(calls).toHaveLength(0);
	});
});

describe('DJ Sets delivery port — idempotent receipts (fake transport)', () => {
	it('returns the same upload ticket and receipt for a repeated idempotency key', async () => {
		const port = createFakeDeliveryPort();

		const first = await port.requestUpload(uploadRequest);
		const second = await port.requestUpload({ ...uploadRequest, bytes: 9_999 });
		const byKey = await port.receipt({ idempotencyKey: uploadRequest.idempotencyKey });
		const byId = await port.poll({ receiptId: byKey.id });

		expect(second).toBe(first);
		expect(byId).toBe(byKey);
		expect(first.idempotencyKey).toBe(uploadRequest.idempotencyKey);
		expect(byKey.kind).toBe('upload');
		expect(byKey.status).toBe('done');
		expect(byKey.artifactSha256).toBe(uploadRequest.sha256);
		expect(port.calls.filter((call) => call.method === 'requestUpload')).toHaveLength(2);
	});

	it('returns the same download manifest and receipt for a repeated idempotency key', async () => {
		const port = createFakeDeliveryPort();
		const request = { idempotencyKey: 'download-key-1', contentDids: ['did:a', 'did:b'] };

		const first = await port.downloadBatch(request);
		const second = await port.downloadBatch(request);
		const receipt = await port.receipt({ idempotencyKey: request.idempotencyKey });

		expect(second).toBe(first);
		expect(receipt.kind).toBe('download');
		expect(receipt.status).toBe('done');
		expect(receipt.bytes).toBe(first.items.reduce((sum, item) => sum + item.bytes, 0));
	});

	it('keeps different idempotency keys independent', async () => {
		const port = createFakeDeliveryPort();
		const one = await port.requestUpload(uploadRequest);
		const two = await port.requestUpload({ ...uploadRequest, idempotencyKey: 'upload-key-2' });

		expect(two.ticketId).not.toBe(one.ticketId);
		expect((await port.receipt({ idempotencyKey: one.idempotencyKey })).id).not.toBe(
			(await port.receipt({ idempotencyKey: two.idempotencyKey })).id
		);
	});

	it('classifies a receipt for an unused key and clears state on reset', async () => {
		const port = createFakeDeliveryPort();
		await port.requestUpload(uploadRequest);

		const missing = await rejection(port.receipt({ idempotencyKey: 'never-used' }));
		expect(missing.code).toBe('showrunner_transfer_receipt_not_found');

		port.reset();
		expect(port.calls).toHaveLength(0);
		const afterReset = await rejection(
			port.receipt({ idempotencyKey: uploadRequest.idempotencyKey })
		);
		expect(afterReset.code).toBe('showrunner_transfer_receipt_not_found');
	});
});
