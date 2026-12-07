// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { describe, expect, it } from 'vitest';

import {
	downloadBatchRequestSchema,
	downloadManifestSchema,
	receiptLookupSchema,
	transferReceiptSchema,
	uploadRequestSchema,
	uploadTicketSchema
} from '../../src/lib/server/showrunner-delivery/contracts.ts';

const ticket = {
	ticketId: 'ticket-1',
	idempotencyKey: 'upload-key-1',
	targetUrl: 'https://showrunner.example.test/uploads/one',
	draftDid: 'did:webvh:showrunner:draft:one',
	expiresAt: '2030-01-01T00:00:00.000Z'
};

describe('delivery port contracts', () => {
	it('accepts a well-formed upload ticket and rejects a broken target URL', () => {
		expect(uploadTicketSchema.safeParse(ticket).success).toBe(true);
		expect(uploadTicketSchema.safeParse({ ...ticket, targetUrl: 'not-a-url' }).success).toBe(false);
		expect(uploadTicketSchema.safeParse({ ...ticket, ticketId: '' }).success).toBe(false);
	});

	it('accepts a download manifest with a valid SHA-256 and positive TTL', () => {
		const manifest = {
			items: [
				{
					contentDid: 'did:a',
					url: 'https://showrunner.example.test/downloads/a',
					sha256: 'c'.repeat(64),
					bytes: 0,
					ttlSeconds: 60
				}
			]
		};
		expect(downloadManifestSchema.safeParse(manifest).success).toBe(true);
	});

	it('requires either an idempotencyKey or a receiptId for a receipt lookup', () => {
		expect(receiptLookupSchema.safeParse({ idempotencyKey: 'key' }).success).toBe(true);
		expect(receiptLookupSchema.safeParse({ receiptId: 'receipt' }).success).toBe(true);
		expect(receiptLookupSchema.safeParse({}).success).toBe(false);
	});

	it('validates the transfer receipt shape for pending, done, and failed', () => {
		const pending = {
			id: 'receipt-pending',
			kind: 'upload',
			idempotencyKey: 'key',
			status: 'pending',
			at: '2026-01-01T00:00:00.000Z'
		};
		const done = {
			...pending,
			id: 'receipt-done',
			status: 'done',
			artifactSha256: 'd'.repeat(64),
			bytes: 10
		};
		const failed = {
			...pending,
			id: 'receipt-failed',
			kind: 'download',
			status: 'failed',
			errorClass: 'showrunner_transfer_request_failed'
		};

		expect(transferReceiptSchema.safeParse(pending).success).toBe(true);
		expect(transferReceiptSchema.safeParse(done).success).toBe(true);
		expect(transferReceiptSchema.safeParse(failed).success).toBe(true);
		expect(transferReceiptSchema.safeParse({ ...pending, kind: 'other' }).success).toBe(false);
		expect(transferReceiptSchema.safeParse({ ...pending, status: 'unknown' }).success).toBe(false);
		expect(transferReceiptSchema.safeParse({ ...done, artifactSha256: 'xyz' }).success).toBe(false);
	});

	it('requires a non-empty content DID batch', () => {
		expect(
			downloadBatchRequestSchema.safeParse({ idempotencyKey: 'key', contentDids: ['did:a'] }).success
		).toBe(true);
		expect(
			downloadBatchRequestSchema.safeParse({ idempotencyKey: 'key', contentDids: [] }).success
		).toBe(false);
		expect(downloadBatchRequestSchema.safeParse({ idempotencyKey: 'key' }).success).toBe(false);
	});

	it('rejects an upload request with a malformed digest', () => {
		expect(
			uploadRequestSchema.safeParse({ idempotencyKey: 'key', draftDid: 'did:one' }).success
		).toBe(true);
		expect(
			uploadRequestSchema.safeParse({
				idempotencyKey: 'key',
				draftDid: 'did:one',
				sha256: 'short'
			}).success
		).toBe(false);
	});
});
