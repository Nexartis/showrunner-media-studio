// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	downloadManifestSchema,
	transferReceiptSchema,
	type UploadRequest
} from '../../src/lib/server/showrunner-delivery/contracts.ts';
import {
	createDeliveryPort,
	createFakeDeliveryPort,
	DeliveryPortError,
	DELIVERY_ENV_NAMES
} from '../../src/lib/server/showrunner-delivery/port.ts';

async function rejection(promise: Promise<unknown>): Promise<unknown> {
	try {
		await promise;
	} catch (error) {
		return error;
	}
	throw new Error('expected the delivery port to refuse');
}

const uploadRequest: UploadRequest = {
	idempotencyKey: 'upload-key-1',
	draftDid: 'did:webvh:showrunner:draft:one',
	bytes: 4_096,
	sha256: 'a'.repeat(64)
};

describe('delivery port configuration', () => {
	it('refuses every method when required env is missing', async () => {
		const port = createDeliveryPort({ env: {} });

		for (const error of [
			await rejection(port.requestUpload(uploadRequest)),
			await rejection(port.downloadBatch({ idempotencyKey: 'dl', contentDids: ['did:a'] })),
			await rejection(port.poll({ idempotencyKey: 'upload-key-1' })),
			await rejection(port.receipt({ receiptId: 'receipt-1' }))
		]) {
			expect(error).toBeInstanceOf(DeliveryPortError);
			expect((error as DeliveryPortError).code).toBe('showrunner_transfer_unconfigured');
			expect((error as DeliveryPortError).details.missingEnv).toEqual([...DELIVERY_ENV_NAMES]);
		}
	});

	it('names only the missing env and never echoes a token value', async () => {
		const port = createDeliveryPort({
			env: { SHOWRUNNER_SERVICE_TOKEN: 'super-secret-token-value' }
		});
		const error = (await rejection(port.requestUpload(uploadRequest))) as DeliveryPortError;

		expect(error.code).toBe('showrunner_transfer_unconfigured');
		expect(error.details.missingEnv).toEqual(['SHOWRUNNER_BASE_URL']);
		expect(error.message).toContain('SHOWRUNNER_BASE_URL');
		expect(error.message).not.toContain('super-secret-token-value');
		expect(JSON.stringify(error.details)).not.toContain('super-secret-token-value');
	});

	it('accepts an explicit baseUrl override with a service token', () => {
		const port = createDeliveryPort({
			baseUrl: 'https://showrunner.example.test',
			env: { SHOWRUNNER_SERVICE_TOKEN: 'token-value' }
		});

		expect(typeof port.requestUpload).toBe('function');
		expect(typeof port.downloadBatch).toBe('function');
		expect(typeof port.poll).toBe('function');
		expect(typeof port.receipt).toBe('function');
	});
});

describe('fake delivery port', () => {
	it('returns the same upload ticket and receipt for the same idempotency key', async () => {
		const port = createFakeDeliveryPort();

		const first = await port.requestUpload(uploadRequest);
		const second = await port.requestUpload({ ...uploadRequest, bytes: 9_999 });
		const receiptFromKey = await port.receipt({ idempotencyKey: uploadRequest.idempotencyKey });
		const receiptFromId = await port.poll({ receiptId: receiptFromKey.id });

		expect(second).toBe(first);
		expect(receiptFromId).toBe(receiptFromKey);
		expect(first.idempotencyKey).toBe(uploadRequest.idempotencyKey);
		expect(first.draftDid).toBe(uploadRequest.draftDid);
		expect(receiptFromKey.kind).toBe('upload');
		expect(receiptFromKey.status).toBe('done');
		expect(receiptFromKey.artifactSha256).toBe(uploadRequest.sha256);
		expect(receiptFromKey.bytes).toBe(uploadRequest.bytes);
		expect(transferReceiptSchema.safeParse(receiptFromKey).success).toBe(true);
		expect(port.calls.filter((call) => call.method === 'requestUpload')).toHaveLength(2);
	});

	it('returns the same download manifest and receipt for the same idempotency key', async () => {
		const port = createFakeDeliveryPort();
		const request = { idempotencyKey: 'download-key-1', contentDids: ['did:a', 'did:b'] };

		const first = await port.downloadBatch(request);
		const second = await port.downloadBatch(request);
		const receipt = await port.receipt({ idempotencyKey: request.idempotencyKey });

		expect(second).toBe(first);
		expect(first.items.map((item) => item.contentDid)).toEqual(request.contentDids);
		expect(downloadManifestSchema.safeParse(first).success).toBe(true);
		expect(receipt.kind).toBe('download');
		expect(receipt.status).toBe('done');
		expect(receipt.bytes).toBe(first.items.reduce((sum, item) => sum + item.bytes, 0));
		expect(transferReceiptSchema.safeParse(receipt).success).toBe(true);
	});

	it('validates a batch download manifest and rejects malformed items', () => {
		expect(downloadManifestSchema.safeParse({ items: [] }).success).toBe(true);

		const validItem = {
			contentDid: 'did:a',
			url: 'https://fake.showrunner.invalid/downloads/a',
			sha256: 'b'.repeat(64),
			bytes: 1_024,
			ttlSeconds: 3_600
		};
		expect(downloadManifestSchema.safeParse({ items: [validItem] }).success).toBe(true);
		expect(
			downloadManifestSchema.safeParse({ items: [{ ...validItem, sha256: 'not-a-digest' }] }).success
		).toBe(false);
		expect(downloadManifestSchema.safeParse({ items: [{ ...validItem, bytes: -1 }] }).success).toBe(
			false
		);
		expect(
			downloadManifestSchema.safeParse({ items: [{ ...validItem, ttlSeconds: 0 }] }).success
		).toBe(false);
		expect(
			downloadManifestSchema.safeParse({ items: [{ ...validItem, url: 'not-a-url' }] }).success
		).toBe(false);
		expect(downloadManifestSchema.safeParse({}).success).toBe(false);
	});

	it('classifies a receipt lookup for an unknown key', async () => {
		const port = createFakeDeliveryPort();
		const error = (await rejection(port.receipt({ idempotencyKey: 'never-used' }))) as DeliveryPortError;

		expect(error).toBeInstanceOf(DeliveryPortError);
		expect(error.code).toBe('showrunner_transfer_receipt_not_found');
	});

	it('resets its call log and idempotency state', async () => {
		const port = createFakeDeliveryPort();
		await port.requestUpload(uploadRequest);
		port.reset();

		expect(port.calls).toHaveLength(0);
		const error = (await rejection(port.receipt({ idempotencyKey: uploadRequest.idempotencyKey }))) as DeliveryPortError;
		expect(error.code).toBe('showrunner_transfer_receipt_not_found');
	});
});
