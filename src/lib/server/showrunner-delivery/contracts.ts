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
	expiresAt: z.iso.datetime({ offset: true }),
	/**
	 * Capability token for the byte PUT. The upload target is unguessable on
	 * its own; the token binds the PUT to the ticket so a leaked URL is inert.
	 */
	uploadToken: z.string().min(1).optional(),
	/**
	 * How to move the bytes. `multipart` chunks the file into `partSize` bytes
	 * and PUTs `?part=N` with `x-part-sha256`; `single` is one PUT. Large
	 * masters (a 30-min show is ~650 MB) exceed a Worker request body and MUST
	 * use multipart.
	 */
	uploadPlan: z
		.object({
			strategy: z.enum(['single', 'multipart']),
			partSize: z.number().int().nonnegative(),
			partCount: z.number().int().positive()
		})
		.optional()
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

/**
 * The delivery pipeline stage. `ticketed` → `uploaded` → `encode_queued` →
 * `encoding` → `encode_ready` → `submitted`. `status` stays the coarse retry
 * signal (`pending` while in flight, `done` terminal, `failed` terminal error);
 * `stage` names the exact hop so the finalize UI never guesses.
 */
export const deliveryStageSchema = z.enum([
	'ticketed',
	'uploaded',
	'encode_queued',
	'encoding',
	'encode_ready',
	'submitted',
	'failed'
]);
export type DeliveryStage = z.infer<typeof deliveryStageSchema>;

export const transferReceiptSchema = z.object({
	id: z.string().min(1),
	kind: z.enum(['upload', 'download']),
	idempotencyKey: z.string().min(1),
	status: z.enum(['pending', 'done', 'failed']),
	artifactSha256: sha256HexSchema.optional(),
	bytes: z.number().int().nonnegative().optional(),
	at: z.iso.datetime({ offset: true }),
	errorClass: z.string().min(1).optional(),
	/** Exact pipeline hop, when the Showrunner reports one. */
	stage: deliveryStageSchema.optional(),
	/** Encoder job detail, once the wheel has been queued for transcode. */
	encode: z
		.object({
			jobId: z.string().min(1),
			status: z.string().min(1),
			percent: z.number().nullable().optional(),
			stage: z.string().nullable().optional(),
			errorClass: z.string().min(1).optional()
		})
		.optional(),
	/** Split-sheet finalize evidence persisted by the Showrunner. */
	splitSheet: z
		.object({
			finalized: z.boolean(),
			status: z.string().min(1).optional(),
			signature: z.string().min(1).optional()
		})
		.optional(),
	/** Broadcaster submission detail, once the channel publish landed. */
	submission: z
		.object({
			status: z.enum(['not_requested', 'submitted', 'failed']),
			broadcastDid: z.string().min(1).optional(),
			channelId: z.string().min(1).optional(),
			at: z.iso.datetime({ offset: true }).optional(),
			errorClass: z.string().min(1).optional()
		})
		.optional()
});
export type TransferReceipt = z.infer<typeof transferReceiptSchema>;

export const uploadRequestSchema = z.object({
	idempotencyKey: z.string().min(1),
	draftDid: z.string().min(1),
	filename: z.string().min(1).optional(),
	contentType: z.string().min(1).optional(),
	bytes: z.number().int().nonnegative().optional(),
	sha256: sha256HexSchema.optional(),
	/**
	 * Showrunner show playlist the finished compilation becomes the wheel of.
	 * Required for the encode hop; without it the upload is stored and the
	 * receipt stays at `uploaded` naming the missing playlist.
	 */
	playlistId: z.string().min(1).optional(),
	/**
	 * The finalized split sheet that travels with the master. The Showrunner
	 * persists it as the delivery's split-sheet evidence and returns it on the
	 * receipt; it is never re-derived there (one canonical contract).
	 */
	splitSheet: z.unknown().optional(),
	/** Canonical split allocation signature (`ocme-video-did-binding/v1`). */
	splitSheetSignature: z.string().min(1).optional()
});
export type UploadRequest = z.infer<typeof uploadRequestSchema>;

export const submitRequestSchema = z.object({
	idempotencyKey: z.string().min(1),
	playlistId: z.string().min(1),
	channelId: z.string().min(1).optional()
});
export type SubmitRequest = z.infer<typeof submitRequestSchema>;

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
	/** Submit the encoded show wheel to the broadcaster's channel. */
	submit(input: SubmitRequest): Promise<TransferReceipt>;
	poll(input: ReceiptLookup): Promise<TransferReceipt>;
	receipt(input: ReceiptLookup): Promise<TransferReceipt>;
}

export const DELIVERY_PORT_METHODS = [
	'requestUpload',
	'downloadBatch',
	'submit',
	'poll',
	'receipt'
] as const;
export type DeliveryPortMethod = (typeof DELIVERY_PORT_METHODS)[number];
