// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import {
	downloadBatchRequestSchema,
	downloadManifestSchema,
	receiptLookupSchema,
	submitRequestSchema,
	transferReceiptSchema,
	uploadRequestSchema,
	uploadTicketSchema,
	type DeliveryPort,
	type DeliveryPortMethod,
	type DownloadBatchRequest,
	type DownloadManifest,
	type ReceiptLookup,
	type SubmitRequest,
	type TransferReceipt,
	type UploadRequest,
	type UploadTicket
} from './contracts.ts';

/**
 * The environment NAMES required for a real Showrunner transfer. The module
 * only ever reads these names from the supplied env object; it never logs,
 * serialises, or echoes a token value.
 */
export const DELIVERY_ENV_NAMES = ['SHOWRUNNER_BASE_URL', 'SHOWRUNNER_SERVICE_TOKEN'] as const;
export type DeliveryEnvName = (typeof DELIVERY_ENV_NAMES)[number];

/** Endpoint paths of the Showrunner delivery client contract. */
export const DELIVERY_ROUTES = {
	uploads: '/api/showrunner-delivery/uploads',
	downloads: '/api/showrunner-delivery/downloads',
	submit: '/api/showrunner-delivery/submit',
	receipts: '/api/showrunner-delivery/receipts'
} as const;

export type DeliveryPortErrorCode =
	| 'showrunner_transfer_unconfigured'
	| 'showrunner_transfer_invalid_configuration'
	| 'showrunner_transfer_transport_unavailable'
	| 'showrunner_transfer_invalid_request'
	| 'showrunner_transfer_invalid_response'
	| 'showrunner_transfer_request_failed'
	| 'showrunner_transfer_receipt_not_found';

export interface DeliveryPortErrorDetails {
	readonly missingEnv?: readonly DeliveryEnvName[];
	readonly status?: number;
	readonly method?: string;
	readonly receiptId?: string;
	readonly remoteCode?: string;
}

export class DeliveryPortError extends Error {
	readonly code: DeliveryPortErrorCode;
	readonly details: DeliveryPortErrorDetails;

	constructor(
		code: DeliveryPortErrorCode,
		message: string,
		details: DeliveryPortErrorDetails = {}
	) {
		super(message);
		this.name = 'DeliveryPortError';
		this.code = code;
		this.details = details;
	}
}

export interface DeliveryPortOptions {
	baseUrl?: string;
	env: Record<string, string | undefined>;
	fetchImpl?: typeof fetch;
}

type DeliveryFetch = typeof fetch;

function requireEnv(env: Record<string, string | undefined>, name: DeliveryEnvName): boolean {
	const value = env[name];
	return typeof value === 'string' && value.trim().length > 0;
}

function normalizeBaseUrl(baseUrl: string): string {
	try {
		const parsed = new URL(baseUrl);
		if (
			!['http:', 'https:'].includes(parsed.protocol) ||
			!parsed.host ||
			parsed.username ||
			parsed.password
		) {
			throw new Error('invalid HTTP origin');
		}
		return baseUrl.replace(/\/+$/u, '');
	} catch {
		throw new DeliveryPortError(
			'showrunner_transfer_invalid_configuration',
			'SHOWRUNNER_BASE_URL must be an absolute URL'
		);
	}
}

function unconfiguredPort(missingEnv: readonly DeliveryEnvName[]): DeliveryPort {
	const refuse = (): never => {
		throw new DeliveryPortError(
			'showrunner_transfer_unconfigured',
			`Showrunner delivery is not configured. Provision ${missingEnv.join(', ')}.`,
			{ missingEnv }
		);
	};
	return {
		requestUpload: async () => refuse(),
		downloadBatch: async () => refuse(),
		submit: async () => refuse(),
		poll: async () => refuse(),
		receipt: async () => refuse()
	};
}

function requestUrl(baseUrl: string, path: string): string {
	return new URL(`${baseUrl}${path}`).toString();
}

/**
 * Build the delivery port.
 *
 * - Missing base URL (option or `SHOWRUNNER_BASE_URL`) or missing
 *   `SHOWRUNNER_SERVICE_TOKEN` => EVERY method refuses
 *   `showrunner_transfer_unconfigured`. There is no silent stub success.
 * - Configured => the live HTTP port. No request is issued until a method is
 *   called, and the token is only placed in the Authorization header.
 */
export function createDeliveryPort(options: DeliveryPortOptions): DeliveryPort {
	const missingEnv: DeliveryEnvName[] = [];
	const optionBaseUrl = options.baseUrl?.trim();
	if (!optionBaseUrl && !requireEnv(options.env, 'SHOWRUNNER_BASE_URL')) {
		missingEnv.push('SHOWRUNNER_BASE_URL');
	}
	if (!requireEnv(options.env, 'SHOWRUNNER_SERVICE_TOKEN')) {
		missingEnv.push('SHOWRUNNER_SERVICE_TOKEN');
	}
	if (missingEnv.length > 0) {
		return unconfiguredPort(missingEnv);
	}

	const baseUrl = normalizeBaseUrl(
		optionBaseUrl && optionBaseUrl.length > 0
			? optionBaseUrl
			: (options.env.SHOWRUNNER_BASE_URL as string).trim()
	);
	const serviceToken = (options.env.SHOWRUNNER_SERVICE_TOKEN as string).trim();
	const fetchImpl: DeliveryFetch | undefined =
		options.fetchImpl ??
		(typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined);

	const requiredFetch = (): DeliveryFetch => {
		if (!fetchImpl) {
			throw new DeliveryPortError(
				'showrunner_transfer_transport_unavailable',
				'No fetch implementation is available for the Showrunner delivery port'
			);
		}
		return fetchImpl;
	};

	const authHeaders = (): Record<string, string> => ({
		accept: 'application/json',
		authorization: `Bearer ${serviceToken}`
	});

	const readJson = async (method: DeliveryPortMethod, response: Response): Promise<unknown> => {
		if (!response.ok) {
			let remoteCode: string | undefined;
			try {
				const body = (await response.json()) as { code?: unknown; error?: unknown };
				const candidate = typeof body.code === 'string' ? body.code : body.error;
				if (typeof candidate === 'string' && /^[a-z0-9_]+$/u.test(candidate))
					remoteCode = candidate;
			} catch {
				// A non-JSON refusal still retains its HTTP classification.
			}
			throw new DeliveryPortError(
				'showrunner_transfer_request_failed',
				`Showrunner delivery ${method} failed with HTTP ${response.status}`,
				{ status: response.status, method, ...(remoteCode ? { remoteCode } : {}) }
			);
		}
		try {
			return (await response.json()) as unknown;
		} catch {
			throw new DeliveryPortError(
				'showrunner_transfer_invalid_response',
				`Showrunner delivery ${method} returned a non-JSON response`,
				{ status: response.status, method }
			);
		}
	};

	const receiptPath = (lookup: ReceiptLookup): string => {
		if (lookup.receiptId) {
			return `${DELIVERY_ROUTES.receipts}/${encodeURIComponent(lookup.receiptId)}`;
		}
		return `${DELIVERY_ROUTES.receipts}?idempotencyKey=${encodeURIComponent(
			lookup.idempotencyKey as string
		)}`;
	};

	const readReceipt = async (
		method: DeliveryPortMethod,
		lookupInput: ReceiptLookup
	): Promise<TransferReceipt> => {
		const lookup = receiptLookupSchema.safeParse(lookupInput);
		if (!lookup.success) {
			throw new DeliveryPortError(
				'showrunner_transfer_invalid_request',
				`Showrunner delivery ${method} requires an idempotencyKey or receiptId`,
				{ method }
			);
		}
		const response = await requiredFetch()(requestUrl(baseUrl, receiptPath(lookup.data)), {
			method: 'GET',
			headers: authHeaders()
		});
		const parsed = transferReceiptSchema.safeParse(await readJson(method, response));
		if (
			!parsed.success ||
			(lookup.data.idempotencyKey !== undefined &&
				parsed.data.idempotencyKey !== lookup.data.idempotencyKey) ||
			(lookup.data.receiptId !== undefined && parsed.data.id !== lookup.data.receiptId)
		) {
			throw new DeliveryPortError(
				'showrunner_transfer_invalid_response',
				`Showrunner delivery ${method} returned a receipt for a different request or an invalid receipt`,
				{ status: response.status, method }
			);
		}
		return parsed.data;
	};

	return {
		async requestUpload(input: UploadRequest): Promise<UploadTicket> {
			const request = uploadRequestSchema.safeParse(input);
			if (!request.success) {
				throw new DeliveryPortError(
					'showrunner_transfer_invalid_request',
					'Showrunner delivery requestUpload received an invalid request',
					{ method: 'requestUpload' }
				);
			}
			const response = await requiredFetch()(requestUrl(baseUrl, DELIVERY_ROUTES.uploads), {
				method: 'POST',
				headers: {
					...authHeaders(),
					'content-type': 'application/json',
					'idempotency-key': request.data.idempotencyKey
				},
				body: JSON.stringify(request.data)
			});
			const parsed = uploadTicketSchema.safeParse(await readJson('requestUpload', response));
			if (
				!parsed.success ||
				parsed.data.idempotencyKey !== request.data.idempotencyKey ||
				parsed.data.draftDid !== request.data.draftDid
			) {
				throw new DeliveryPortError(
					'showrunner_transfer_invalid_response',
					'Showrunner delivery requestUpload returned a ticket for a different request or an invalid upload ticket',
					{ status: response.status, method: 'requestUpload' }
				);
			}
			return parsed.data;
		},

		async downloadBatch(input: DownloadBatchRequest): Promise<DownloadManifest> {
			const request = downloadBatchRequestSchema.safeParse(input);
			if (!request.success) {
				throw new DeliveryPortError(
					'showrunner_transfer_invalid_request',
					'Showrunner delivery downloadBatch received an invalid request',
					{ method: 'downloadBatch' }
				);
			}
			const response = await requiredFetch()(requestUrl(baseUrl, DELIVERY_ROUTES.downloads), {
				method: 'POST',
				headers: {
					...authHeaders(),
					'content-type': 'application/json',
					'idempotency-key': request.data.idempotencyKey
				},
				body: JSON.stringify(request.data)
			});
			const parsed = downloadManifestSchema.safeParse(await readJson('downloadBatch', response));
			if (!parsed.success) {
				throw new DeliveryPortError(
					'showrunner_transfer_invalid_response',
					'Showrunner delivery downloadBatch returned an invalid manifest',
					{ status: response.status, method: 'downloadBatch' }
				);
			}
			return parsed.data;
		},

		async submit(input: SubmitRequest): Promise<TransferReceipt> {
			const request = submitRequestSchema.safeParse(input);
			if (!request.success) {
				throw new DeliveryPortError(
					'showrunner_transfer_invalid_request',
					'Showrunner delivery submit received an invalid request',
					{ method: 'submit' }
				);
			}
			const response = await requiredFetch()(requestUrl(baseUrl, DELIVERY_ROUTES.submit), {
				method: 'POST',
				headers: {
					...authHeaders(),
					'content-type': 'application/json',
					'idempotency-key': request.data.idempotencyKey
				},
				body: JSON.stringify(request.data)
			});
			const parsed = transferReceiptSchema.safeParse(await readJson('submit', response));
			if (!parsed.success || parsed.data.idempotencyKey !== request.data.idempotencyKey) {
				throw new DeliveryPortError(
					'showrunner_transfer_invalid_response',
					'Showrunner delivery submit returned a receipt for a different request or an invalid receipt',
					{ status: response.status, method: 'submit' }
				);
			}
			return parsed.data;
		},

		poll(input: ReceiptLookup): Promise<TransferReceipt> {
			return readReceipt('poll', input);
		},

		receipt(input: ReceiptLookup): Promise<TransferReceipt> {
			return readReceipt('receipt', input);
		}
	};
}

/** Deterministic fake time so the fake port never depends on the wall clock. */
export const FAKE_DELIVERY_AT = '2026-01-01T00:00:00.000Z';
export const FAKE_TICKET_EXPIRES_AT = '2030-01-01T00:00:00.000Z';
export const FAKE_MANIFEST_TTL_SECONDS = 3_600;

export interface FakeDeliveryCall {
	method: DeliveryPortMethod;
	idempotencyKey?: string;
	receiptId?: string;
	at: string;
}

export interface FakeDeliveryPort extends DeliveryPort {
	readonly calls: FakeDeliveryCall[];
	reset(): void;
}

const FAKE_SHA_SEEDS = [
	0x811c9dc5, 0x01000193, 0x9e3779b1, 0x85ebca6b, 0xc2b2ae35, 0x27d4eb2f, 0x165667b1, 0xd3a2646c
] as const;

function fnv1a(input: string, seed: number): number {
	let hash = seed >>> 0;
	for (let index = 0; index < input.length; index += 1) {
		hash ^= input.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash >>> 0;
}

/** A stable, non-cryptographic 64-hex digest; only ever used by the fake port. */
function fakeSha256(input: string): string {
	return FAKE_SHA_SEEDS.map((seed) => fnv1a(input, seed).toString(16).padStart(8, '0')).join('');
}

function fakeBytes(input: string): number {
	return 1_024 + (input.length % 4_096);
}

/**
 * In-memory delivery port for tests. Same idempotency key => same ticket,
 * manifest, and receipt (returned by identity). Every invocation is recorded.
 */
export function createFakeDeliveryPort(): FakeDeliveryPort {
	const uploads = new Map<string, UploadTicket>();
	const downloads = new Map<string, DownloadManifest>();
	const receiptsByKey = new Map<string, TransferReceipt>();
	const receiptsById = new Map<string, TransferReceipt>();
	const calls: FakeDeliveryCall[] = [];

	const rememberReceipt = (receipt: TransferReceipt): TransferReceipt => {
		receiptsByKey.set(receipt.idempotencyKey, receipt);
		receiptsById.set(receipt.id, receipt);
		return receipt;
	};

	const findReceipt = (lookup: ReceiptLookup, method: DeliveryPortMethod): TransferReceipt => {
		const found = lookup.receiptId
			? receiptsById.get(lookup.receiptId)
			: lookup.idempotencyKey
				? receiptsByKey.get(lookup.idempotencyKey)
				: undefined;
		if (!found) {
			throw new DeliveryPortError(
				'showrunner_transfer_receipt_not_found',
				`Fake delivery port has no receipt for this ${method} lookup`,
				{ method, ...(lookup.receiptId ? { receiptId: lookup.receiptId } : {}) }
			);
		}
		return found;
	};

	return {
		calls,

		reset(): void {
			uploads.clear();
			downloads.clear();
			receiptsByKey.clear();
			receiptsById.clear();
			calls.length = 0;
		},

		async requestUpload(input: UploadRequest): Promise<UploadTicket> {
			const key = input.idempotencyKey;
			calls.push({ method: 'requestUpload', idempotencyKey: key, at: FAKE_DELIVERY_AT });
			const existing = uploads.get(key);
			if (existing) return existing;
			const ticket: UploadTicket = {
				ticketId: `fake-upload-ticket:${key}`,
				idempotencyKey: key,
				targetUrl: `https://fake.showrunner.invalid/uploads/${encodeURIComponent(key)}`,
				draftDid: input.draftDid,
				expiresAt: FAKE_TICKET_EXPIRES_AT
			};
			uploads.set(key, ticket);
			rememberReceipt({
				id: `fake-upload-receipt:${key}`,
				kind: 'upload',
				idempotencyKey: key,
				status: 'done',
				artifactSha256: input.sha256 ?? fakeSha256(`upload:${key}`),
				bytes: input.bytes ?? fakeBytes(key),
				at: FAKE_DELIVERY_AT
			});
			return ticket;
		},

		async downloadBatch(input: DownloadBatchRequest): Promise<DownloadManifest> {
			const key = input.idempotencyKey;
			calls.push({ method: 'downloadBatch', idempotencyKey: key, at: FAKE_DELIVERY_AT });
			const existing = downloads.get(key);
			if (existing) return existing;
			const manifest: DownloadManifest = {
				items: input.contentDids.map((contentDid) => ({
					contentDid,
					url: `https://fake.showrunner.invalid/downloads/${encodeURIComponent(contentDid)}`,
					sha256: fakeSha256(`content:${contentDid}`),
					bytes: fakeBytes(contentDid),
					ttlSeconds: FAKE_MANIFEST_TTL_SECONDS
				}))
			};
			downloads.set(key, manifest);
			rememberReceipt({
				id: `fake-download-receipt:${key}`,
				kind: 'download',
				idempotencyKey: key,
				status: 'done',
				artifactSha256: fakeSha256(`download:${key}`),
				bytes: manifest.items.reduce((sum, item) => sum + item.bytes, 0),
				at: FAKE_DELIVERY_AT
			});
			return manifest;
		},

		async submit(input: SubmitRequest): Promise<TransferReceipt> {
			calls.push({ method: 'submit', idempotencyKey: input.idempotencyKey, at: FAKE_DELIVERY_AT });
			const existing = findReceipt(input, 'submit');
			if (existing.submission?.status === 'submitted') return existing;
			const submitted: TransferReceipt = {
				...existing,
				status: 'done',
				stage: 'submitted',
				submission: {
					status: 'submitted',
					broadcastDid: `did:fake:broadcast:${encodeURIComponent(input.playlistId)}`,
					channelId: input.channelId ?? 'channel-fake',
					at: FAKE_DELIVERY_AT
				}
			};
			return rememberReceipt(submitted);
		},

		async poll(input: ReceiptLookup): Promise<TransferReceipt> {
			calls.push({
				method: 'poll',
				...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
				...(input.receiptId ? { receiptId: input.receiptId } : {}),
				at: FAKE_DELIVERY_AT
			});
			return findReceipt(input, 'poll');
		},

		async receipt(input: ReceiptLookup): Promise<TransferReceipt> {
			calls.push({
				method: 'receipt',
				...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
				...(input.receiptId ? { receiptId: input.receiptId } : {}),
				at: FAKE_DELIVERY_AT
			});
			return findReceipt(input, 'receipt');
		}
	};
}
