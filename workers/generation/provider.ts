// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./worker-configuration.d.ts" />
import { createHash } from 'node:crypto';

import type {
	CancellationAttempt,
	GenerationSpec,
	MediaGenerationProvider,
	ProviderJobSnapshot,
	ProviderSubmissionOutcome,
	SubmissionContext
} from '../../src/lib/server/generation/types';
import {
	assertCustodyByteCount,
	CustodyValidationError,
	redactSensitiveUrls,
	validateResolvedProviderAddresses,
	validateCustodyResponseHeaders,
	validateProviderOutputUrl,
	type ProviderOutputUrlPolicy
} from '../../src/lib/server/providers/seedance/custody';
import { SeedanceProvider } from '../../src/lib/server/providers/seedance/provider';
import {
	GenerationWorkerError,
	toSafeProviderObservation,
	type CustodyMarker,
	type ProviderOriginEvidence,
	type ProviderPollResult
} from './contracts';

export interface GenerationProviderPort {
	readonly mode: 'fixture' | 'live';
	submit(spec: GenerationSpec, context: SubmissionContext): Promise<ProviderSubmissionOutcome>;
	requestCancellation(providerJobId: string): Promise<CancellationAttempt>;
	inspectAndCustody(input: {
		providerJobId: string;
		jobId: string;
		pollNumber: number;
		bucket: R2Bucket;
	}): Promise<ProviderPollResult>;
}

export type ProviderAddressResolver = (hostname: string) => Promise<readonly string[]>;

export interface GenerationProviderEnv {
	PROVIDER_MODE: string;
	MAX_DAILY_SPEND_USD: string;
	SEEDANCE_API_BASE_URL: string;
	SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS: string;
	STUDIO_MEDIA: R2Bucket;
	[key: string]: unknown;
}

export function assertProviderAdmission(
	env: GenerationProviderEnv,
	approvedMaxUsd: number
): 'fixture' | 'live' {
	if (!(approvedMaxUsd > 0) || !Number.isFinite(approvedMaxUsd)) {
		throw new GenerationWorkerError(
			'approved_spend_invalid',
			'Generation approval must include a positive finite spend ceiling',
			false
		);
	}
	if (env.PROVIDER_MODE === 'fixture') return 'fixture';
	if (env.PROVIDER_MODE !== 'live') {
		throw new GenerationWorkerError('queue_message_invalid', 'Provider mode is invalid', false);
	}
	const environmentCeiling = Number(env.MAX_DAILY_SPEND_USD);
	if (!(environmentCeiling > 0)) {
		throw new GenerationWorkerError(
			'live_spend_ceiling_zero',
			'Live provider execution requires a positive spend ceiling',
			false
		);
	}
	if (approvedMaxUsd > environmentCeiling) {
		throw new GenerationWorkerError(
			'approved_spend_invalid',
			'Generation approval exceeds the environment spend ceiling',
			false
		);
	}
	if (!safeSecret(env, 'SEEDANCE_API_KEY')) {
		throw new GenerationWorkerError(
			'live_provider_secret_missing',
			'Live provider execution requires the Seedance API secret',
			false
		);
	}
	if (!(Number(env.SEEDANCE_USD_PER_MILLION_COMPLETION_TOKENS) > 0)) {
		throw new GenerationWorkerError(
			'approved_spend_invalid',
			'Live provider execution requires configured immutable usage pricing',
			false
		);
	}
	return 'live';
}

function safeSecret(env: GenerationProviderEnv, key: string): string | undefined {
	const value = Reflect.get(env, key);
	return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export async function resolveProviderOutputAddresses(
	hostname: string,
	fetcher: typeof fetch = fetch
): Promise<readonly string[]> {
	const query = async (type: 'A' | 'AAAA'): Promise<string[]> => {
		const url = new URL('https://cloudflare-dns.com/dns-query');
		url.searchParams.set('name', hostname);
		url.searchParams.set('type', type);
		const response = await fetcher(url, {
			headers: { accept: 'application/dns-json' },
			redirect: 'error'
		});
		if (!response.ok) {
			throw new GenerationWorkerError(
				'provider_dns_resolution_failed',
				`Output-host DNS resolution failed with HTTP ${response.status}`,
				true
			);
		}
		const text = await response.text();
		if (text.length > 64 * 1024) {
			throw new GenerationWorkerError(
				'provider_dns_resolution_failed',
				'Output-host DNS response exceeded the parsing ceiling',
				false
			);
		}
		let body: unknown;
		try {
			body = JSON.parse(text) as unknown;
		} catch {
			throw new GenerationWorkerError(
				'provider_dns_resolution_failed',
				'Output-host DNS response was malformed',
				true
			);
		}
		if (!isRecord(body) || !Array.isArray(body.Answer)) return [];
		return body.Answer.flatMap((answer) => {
			if (!isRecord(answer) || typeof answer.data !== 'string') return [];
			return answer.type === 1 || answer.type === 28 ? [answer.data] : [];
		});
	};
	const addresses = (await Promise.all([query('A'), query('AAAA')])).flat();
	validateResolvedProviderAddresses(addresses);
	return addresses;
}

function objectKeys(
	jobId: string,
	providerJobId: string
): { objectKey: string; markerKey: string } {
	const base = `generation/${encodeURIComponent(jobId)}/${encodeURIComponent(providerJobId)}`;
	return { objectKey: `${base}/output.mp4`, markerKey: `${base}/output.custody.json` };
}

const MAX_ORIGIN_SIGNAL_LENGTH = 1_024;

function originSignal(headers: Headers, name: string): string | undefined {
	const value = headers.get(name)?.trim();
	if (!value) return undefined;
	if (value.length > MAX_ORIGIN_SIGNAL_LENGTH || /[\r\n]/u.test(value)) {
		throw new GenerationWorkerError(
			'provider_output_disallowed',
			`Provider origin header ${name} was invalid`,
			false
		);
	}
	return value;
}

export function extractProviderOriginEvidence(input: {
	headers: Headers;
	providerModel: string;
	outputHost: string;
	observedAt: string;
}): ProviderOriginEvidence | undefined {
	const etag = originSignal(input.headers, 'etag');
	const contentDigest = originSignal(input.headers, 'content-digest');
	const digest = originSignal(input.headers, 'digest');
	const lastModified = originSignal(input.headers, 'last-modified');
	const responseHeaders: ProviderOriginEvidence['responseHeaders'] = {
		...(etag ? { etag } : {}),
		...(contentDigest ? { contentDigest } : {}),
		...(digest ? { digest } : {}),
		...(lastModified ? { lastModified } : {})
	};
	if (Object.keys(responseHeaders).length === 0) return undefined;
	return {
		schema: 'media-studio-provider-origin-evidence/v1',
		evidenceKind: 'unsigned-http-origin-signals',
		signedC2paClaim: false,
		providerModel: input.providerModel,
		outputHost: input.outputHost,
		observedAt: input.observedAt,
		responseHeaders
	};
}

async function storeBytes(input: {
	bucket: R2Bucket;
	jobId: string;
	providerJobId: string;
	body: ReadableStream;
	contentType: 'video/mp4' | 'video/quicktime';
	expectedBytes: number;
	policy: ProviderOutputUrlPolicy;
	originEvidence?: ProviderOriginEvidence;
}): Promise<CustodyMarker> {
	let receivedBytes = 0;
	const digest = createHash('sha256');
	const bounded = input.body.pipeThrough(
		new TransformStream<Uint8Array, Uint8Array>({
			transform(chunk, controller) {
				receivedBytes += chunk.byteLength;
				assertCustodyByteCount(receivedBytes, input.policy);
				digest.update(chunk);
				controller.enqueue(chunk);
			}
		})
	);
	const fixedLength = new FixedLengthStream(input.expectedBytes);
	const { objectKey, markerKey } = objectKeys(input.jobId, input.providerJobId);
	const [stored] = await Promise.all([
		input.bucket.put(objectKey, fixedLength.readable, {
			httpMetadata: { contentType: input.contentType },
			customMetadata: { jobId: input.jobId, providerJobId: input.providerJobId }
		}),
		bounded.pipeTo(fixedLength.writable)
	]);
	assertCustodyByteCount(receivedBytes, input.policy);
	if (receivedBytes !== input.expectedBytes) {
		throw new CustodyValidationError('Provider output byte count did not match content length');
	}
	const marker: CustodyMarker = {
		schema: 'media-studio-output-custody/v1',
		jobId: input.jobId,
		providerJobId: input.providerJobId,
		objectKey,
		markerKey,
		sha256: digest.digest('hex'),
		byteLength: receivedBytes,
		contentType: input.contentType,
		r2Version: stored.version,
		r2Etag: stored.etag,
		storedAt: new Date().toISOString(),
		...(input.originEvidence ? { originEvidence: input.originEvidence } : {})
	};
	await input.bucket.put(markerKey, JSON.stringify(marker), {
		httpMetadata: { contentType: 'application/json' },
		customMetadata: { jobId: input.jobId, schema: marker.schema }
	});
	return marker;
}

export class FixtureGenerationProvider implements GenerationProviderPort {
	readonly mode = 'fixture' as const;

	async submit(): Promise<ProviderSubmissionOutcome> {
		return { outcome: 'accepted', providerJobId: 'fixture-provider-job' };
	}

	async requestCancellation(providerJobId: string): Promise<CancellationAttempt> {
		return {
			outcome: 'confirmed',
			snapshot: {
				providerJobId,
				model: 'fixture-video-v1',
				status: 'cancelled',
				createdAt: 1,
				updatedAt: 2
			}
		};
	}

	async inspectAndCustody(input: {
		providerJobId: string;
		jobId: string;
		pollNumber: number;
		bucket: R2Bucket;
	}): Promise<ProviderPollResult> {
		const status =
			input.pollNumber === 0 ? 'queued' : input.pollNumber === 1 ? 'running' : 'succeeded';
		const snapshot: ProviderJobSnapshot = {
			providerJobId: input.providerJobId,
			model: 'fixture-video-v1',
			status,
			createdAt: 1,
			updatedAt: input.pollNumber + 1,
			media: { durationSeconds: 5, outputContainer: 'mp4' }
		};
		if (status !== 'succeeded') return { observation: toSafeProviderObservation(snapshot) };
		const bytes = new TextEncoder().encode(`fixture:${input.jobId}:${input.providerJobId}`);
		const custody = await storeBytes({
			bucket: input.bucket,
			jobId: input.jobId,
			providerJobId: input.providerJobId,
			body: new Blob([bytes], { type: 'video/mp4' }).stream(),
			contentType: 'video/mp4',
			expectedBytes: bytes.byteLength,
			policy: { maxBytes: 1024 }
		});
		return { observation: toSafeProviderObservation(snapshot), custody };
	}
}

export class LiveGenerationProvider implements GenerationProviderPort {
	readonly mode = 'live' as const;

	constructor(
		private readonly provider: MediaGenerationProvider,
		private readonly fetcher: typeof fetch,
		private readonly policy: ProviderOutputUrlPolicy,
		private readonly resolveAddresses: ProviderAddressResolver = resolveProviderOutputAddresses
	) {}

	submit(spec: GenerationSpec, context: SubmissionContext): Promise<ProviderSubmissionOutcome> {
		return this.provider.submit(spec, context);
	}

	requestCancellation(providerJobId: string): Promise<CancellationAttempt> {
		return this.provider.requestCancellation(providerJobId);
	}

	async inspectAndCustody(input: {
		providerJobId: string;
		jobId: string;
		pollNumber: number;
		bucket: R2Bucket;
	}): Promise<ProviderPollResult> {
		const snapshot = await this.provider.inspect(input.providerJobId);
		if (snapshot.status !== 'succeeded') {
			return { observation: toSafeProviderObservation(snapshot) };
		}
		if (!snapshot.output?.videoUrl) {
			throw new GenerationWorkerError(
				'provider_output_missing',
				'Provider output was missing',
				false
			);
		}
		try {
			const url = validateProviderOutputUrl(snapshot.output.videoUrl, this.policy);
			validateResolvedProviderAddresses(await this.resolveAddresses(url.hostname));
			const response = await this.fetcher(url, { redirect: 'error' });
			if (!response.ok || !response.body) {
				throw new GenerationWorkerError(
					'custody_write_failed',
					`Provider output fetch failed with HTTP ${response.status}`,
					response.status >= 500
				);
			}
			const headers = validateCustodyResponseHeaders(response.headers, this.policy);
			if (headers.declaredBytes === undefined) {
				throw new CustodyValidationError(
					'Provider output requires content length for bounded streaming custody'
				);
			}
			const originEvidence = extractProviderOriginEvidence({
				headers: response.headers,
				providerModel: snapshot.model,
				outputHost: url.hostname,
				observedAt: new Date().toISOString()
			});
			const custody = await storeBytes({
				bucket: input.bucket,
				jobId: input.jobId,
				providerJobId: input.providerJobId,
				body: response.body,
				contentType: headers.contentType,
				expectedBytes: headers.declaredBytes,
				policy: this.policy,
				...(originEvidence ? { originEvidence } : {})
			});
			return { observation: toSafeProviderObservation(snapshot), custody };
		} catch (error) {
			if (error instanceof GenerationWorkerError) throw error;
			if (error instanceof CustodyValidationError) {
				const tooLarge = error.message.includes('byte ceiling');
				throw new GenerationWorkerError(
					tooLarge ? 'provider_output_too_large' : 'provider_output_disallowed',
					error.message,
					false
				);
			}
			const detail =
				error instanceof Error ? redactSensitiveUrls(error.message) : 'unknown failure';
			throw new GenerationWorkerError(
				'custody_write_failed',
				`R2 custody write failed: ${detail}`,
				true
			);
		}
	}
}

export function createGenerationProvider(
	env: GenerationProviderEnv,
	fetcher: typeof fetch = fetch
): GenerationProviderPort {
	if (env.PROVIDER_MODE === 'fixture') return new FixtureGenerationProvider();
	const apiKey = safeSecret(env, 'SEEDANCE_API_KEY');
	if (!apiKey) {
		throw new GenerationWorkerError(
			'live_provider_secret_missing',
			'Live provider execution requires the Seedance API secret',
			false
		);
	}
	const suffixes = safeSecret(env, 'SEEDANCE_OUTPUT_HOST_SUFFIXES')
		?.split(',')
		.map((value) => value.trim())
		.filter(Boolean);
	if (!suffixes?.length) {
		throw new GenerationWorkerError(
			'provider_output_disallowed',
			'Live custody requires an output-host allowlist',
			false
		);
	}
	return new LiveGenerationProvider(
		new SeedanceProvider({ apiKey, baseUrl: env.SEEDANCE_API_BASE_URL, fetch: fetcher }),
		fetcher,
		{ allowedHostSuffixes: suffixes }
	);
}
