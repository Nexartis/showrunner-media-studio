// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { z } from 'zod';

/**
 * Delivery-port contracts for the Showrunner asset transfer (split-sheet
 * masters out, catalogue content in). These schemas are the only wire shape
 * shared by the live port and the fake port; neither port may invent fields
 * outside them.
 */

export const SHA256_HEX_PATTERN = /^[0-9a-fA-F]{64}$/u;

export const sha256HexSchema = z
	.string()
	.regex(SHA256_HEX_PATTERN, 'Expected a 64-character hexadecimal SHA-256 digest');

export const uploadTicketSchema = z.object({
	ticketId: z.string().min(1),
	idempotencyKey: z.string().min(1),
	targetUrl: z.url(),
	draftDid: z.string().min(1),
	expiresAt: z.iso.datetime({ offset: true })
});
export type UploadTicket = z.infer<typeof uploadTicketSchema>;

export const downloadManifestItemSchema = z.object({
	contentDid: z.string().min(1),
	url: z.url(),
	sha256: sha256HexSchema,
	bytes: z.number().int().nonnegative(),
	ttlSeconds: z.number().int().positive()
});
export type DownloadManifestItem = z.infer<typeof downloadManifestItemSchema>;

export const downloadManifestSchema = z.object({
	items: z.array(downloadManifestItemSchema)
});
export type DownloadManifest = z.infer<typeof downloadManifestSchema>;

export const transferReceiptSchema = z.object({
	id: z.string().min(1),
	kind: z.enum(['upload', 'download']),
	idempotencyKey: z.string().min(1),
	status: z.enum(['pending', 'done', 'failed']),
	artifactSha256: sha256HexSchema.optional(),
	bytes: z.number().int().nonnegative().optional(),
	at: z.iso.datetime({ offset: true }),
	errorClass: z.string().min(1).optional()
});
export type TransferReceipt = z.infer<typeof transferReceiptSchema>;

export const uploadRequestSchema = z.object({
	idempotencyKey: z.string().min(1),
	draftDid: z.string().min(1),
	filename: z.string().min(1).optional(),
	contentType: z.string().min(1).optional(),
	bytes: z.number().int().nonnegative().optional(),
	sha256: sha256HexSchema.optional()
});
export type UploadRequest = z.infer<typeof uploadRequestSchema>;

export const downloadBatchRequestSchema = z.object({
	idempotencyKey: z.string().min(1),
	contentDids: z.array(z.string().min(1)).min(1)
});
export type DownloadBatchRequest = z.infer<typeof downloadBatchRequestSchema>;

export const receiptLookupSchema = z
	.object({
		idempotencyKey: z.string().min(1).optional(),
		receiptId: z.string().min(1).optional()
	})
	.refine(
		(lookup) => Boolean(lookup.idempotencyKey ?? lookup.receiptId),
		'A receipt lookup requires an idempotencyKey or a receiptId'
	);
export type ReceiptLookup = z.infer<typeof receiptLookupSchema>;

/**
 * The single seam every Showrunner transfer lane depends on. `poll` and
 * `receipt` are deliberately distinct verbs: `poll` is the retry-safe status
 * read, `receipt` is the durable idempotency lookup.
 */
export interface DeliveryPort {
	requestUpload(input: UploadRequest): Promise<UploadTicket>;
	downloadBatch(input: DownloadBatchRequest): Promise<DownloadManifest>;
	poll(input: ReceiptLookup): Promise<TransferReceipt>;
	receipt(input: ReceiptLookup): Promise<TransferReceipt>;
}

export const DELIVERY_PORT_METHODS = [
	'requestUpload',
	'downloadBatch',
	'poll',
	'receipt'
] as const;
export type DeliveryPortMethod = (typeof DELIVERY_PORT_METHODS)[number];
