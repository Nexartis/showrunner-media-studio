// SPDX-License-Identifier: MIT
import type {
	CancellationAttempt,
	GenerationSpec,
	MediaGenerationProvider,
	NormalizedProviderError,
	ProviderJobSnapshot,
	ProviderSubmissionOutcome,
	SubmissionContext
} from '../../generation/types';
import {
	SEEDANCE_DATA_PLANE_BASE,
	SEEDANCE_TASKS_PATH,
	mapGenerationSpecToSeedanceRequest,
	parseSeedanceCreateResponse,
	parseSeedanceJobResponse,
	type SeedanceJobResponse
} from './contract';
import { redactSensitiveUrls } from './custody';

const RESPONSE_BODY_LIMIT = 64 * 1024;

export interface SeedanceProviderConfig {
	apiKey: string;
	baseUrl?: string;
	fetch?: typeof fetch;
}

export class SeedanceProviderHttpError extends Error {
	readonly normalized: NormalizedProviderError;

	constructor(error: NormalizedProviderError) {
		super(error.message);
		this.name = 'SeedanceProviderHttpError';
		this.normalized = error;
	}
}

function taskUrl(baseUrl: string, providerJobId?: string): string {
	const root = baseUrl.replace(/\/$/u, '');
	return providerJobId
		? `${root}${SEEDANCE_TASKS_PATH}/${encodeURIComponent(providerJobId)}`
		: `${root}${SEEDANCE_TASKS_PATH}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

async function readBoundedJson(response: Response): Promise<unknown> {
	const text = await response.text();
	if (text.length > RESPONSE_BODY_LIMIT) {
		throw new Error('Provider response body exceeded the parsing ceiling');
	}
	if (!text.trim()) return {};
	return JSON.parse(text) as unknown;
}

function extractErrorFields(body: unknown): { code?: string; message?: string } {
	if (!isRecord(body)) return {};

	const source = isRecord(body.error) ? body.error : body;
	return {
		...(typeof source.code === 'string' ? { code: source.code } : {}),
		...(typeof source.message === 'string' ? { message: source.message } : {})
	};
}

function requestIdFromHeaders(headers: Headers): string | undefined {
	return (
		headers.get('x-request-id') ??
		headers.get('request-id') ??
		headers.get('x-tt-logid') ??
		undefined
	);
}

async function sha256Hex(value: string): Promise<string> {
	const bytes = new TextEncoder().encode(value);
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function normalizeHttpError(response: Response): Promise<NormalizedProviderError> {
	let body: unknown;
	try {
		body = await readBoundedJson(response);
	} catch {
		body = {};
	}

	const fields = extractErrorFields(body);
	const requestId = requestIdFromHeaders(response.headers);
	return {
		httpStatus: response.status,
		...(fields.code ? { code: fields.code } : {}),
		message: redactSensitiveUrls(
			fields.message ?? `Seedance request failed with HTTP ${response.status}`
		),
		...(requestId ? { requestId } : {}),
		retryable: response.status === 429 || response.status >= 500
	};
}

function normalizeUnexpectedError(error: unknown): string {
	return redactSensitiveUrls(
		error instanceof Error ? error.message : 'Unknown provider transport failure'
	);
}

function toProviderSnapshot(response: SeedanceJobResponse): ProviderJobSnapshot {
	return {
		providerJobId: response.id,
		model: response.model,
		status: response.status,
		createdAt: response.created_at,
		updatedAt: response.updated_at,
		...(response.content?.video_url
			? {
					output: {
						videoUrl: response.content.video_url,
						...(response.content.last_frame_url
							? { lastFrameUrl: response.content.last_frame_url }
							: {})
					}
				}
			: {}),
		...(response.error
			? {
					error: {
						code: response.error.code,
						message: redactSensitiveUrls(response.error.message)
					}
				}
			: {}),
		...(response.usage
			? {
					usage: {
						completionTokens: response.usage.completion_tokens,
						totalTokens: response.usage.total_tokens
					}
				}
			: {}),
		media: {
			...(response.duration === undefined ? {} : { durationSeconds: response.duration }),
			...(response.frames === undefined ? {} : { frames: response.frames }),
			...(response.framespersecond === undefined
				? {}
				: { framesPerSecond: response.framespersecond }),
			...(response.resolution ? { resolution: response.resolution } : {}),
			...(response.ratio ? { aspectRatio: response.ratio } : {}),
			...(response.output_format ? { outputContainer: response.output_format } : {}),
			...(response.generate_audio === undefined ? {} : { generatedAudio: response.generate_audio })
		},
		...(response.execution_expires_after === undefined
			? {}
			: { executionExpiresAfterSeconds: response.execution_expires_after })
	};
}

export class SeedanceProvider implements MediaGenerationProvider {
	readonly #apiKey: string;
	readonly #baseUrl: string;
	readonly #fetch: typeof fetch;

	constructor(config: SeedanceProviderConfig) {
		if (!config.apiKey) throw new Error('Seedance API key is required');
		this.#apiKey = config.apiKey;
		this.#baseUrl = config.baseUrl ?? SEEDANCE_DATA_PLANE_BASE;
		this.#fetch = config.fetch ?? fetch;
	}

	#headers(): HeadersInit {
		return {
			authorization: `Bearer ${this.#apiKey}`,
			'content-type': 'application/json'
		};
	}

	async submit(
		spec: GenerationSpec,
		context: SubmissionContext
	): Promise<ProviderSubmissionOutcome> {
		const request = mapGenerationSpecToSeedanceRequest(spec, context);
		const serialized = JSON.stringify(request);
		const requestDigest = await sha256Hex(serialized);

		let response: Response;
		try {
			response = await this.#fetch(taskUrl(this.#baseUrl), {
				method: 'POST',
				headers: this.#headers(),
				body: serialized,
				redirect: 'error'
			});
		} catch (error) {
			return {
				outcome: 'submission_unknown',
				evidence: {
					reason: 'network_failure',
					message: normalizeUnexpectedError(error),
					requestDigest
				}
			};
		}

		if (!response.ok) {
			const error = await normalizeHttpError(response);
			if (response.status >= 500) {
				return {
					outcome: 'submission_unknown',
					evidence: {
						reason: 'server_failure',
						message: error.message,
						requestDigest
					}
				};
			}
			return { outcome: 'rejected', error };
		}

		try {
			const body = await readBoundedJson(response);
			const created = parseSeedanceCreateResponse(body);
			return { outcome: 'accepted', providerJobId: created.id };
		} catch (error) {
			return {
				outcome: 'submission_unknown',
				evidence: {
					reason: 'malformed_success_response',
					message: normalizeUnexpectedError(error),
					requestDigest
				}
			};
		}
	}

	async #inspectResponse(providerJobId: string): Promise<Response> {
		return this.#fetch(taskUrl(this.#baseUrl, providerJobId), {
			method: 'GET',
			headers: this.#headers(),
			redirect: 'error'
		});
	}

	async inspect(providerJobId: string): Promise<ProviderJobSnapshot> {
		let response: Response;
		try {
			response = await this.#inspectResponse(providerJobId);
		} catch (error) {
			throw new SeedanceProviderHttpError({
				message: normalizeUnexpectedError(error),
				retryable: true
			});
		}

		if (!response.ok) {
			throw new SeedanceProviderHttpError(await normalizeHttpError(response));
		}

		try {
			return toProviderSnapshot(parseSeedanceJobResponse(await readBoundedJson(response)));
		} catch (error) {
			throw new SeedanceProviderHttpError({
				httpStatus: response.status,
				code: 'MalformedProviderResponse',
				message: normalizeUnexpectedError(error),
				retryable: false
			});
		}
	}

	async requestCancellation(providerJobId: string): Promise<CancellationAttempt> {
		let before: ProviderJobSnapshot;
		try {
			before = await this.inspect(providerJobId);
		} catch (error) {
			return {
				outcome: 'rejected',
				error:
					error instanceof SeedanceProviderHttpError
						? error.normalized
						: { message: normalizeUnexpectedError(error), retryable: true }
			};
		}

		if (before.status !== 'queued') {
			return before.status === 'succeeded' ||
				before.status === 'failed' ||
				before.status === 'expired'
				? { outcome: 'completed_before_cancellation', snapshot: before }
				: { outcome: 'not_cancellable', reason: 'not_queued', snapshot: before };
		}

		let deletion: Response;
		try {
			deletion = await this.#fetch(taskUrl(this.#baseUrl, providerJobId), {
				method: 'DELETE',
				headers: this.#headers(),
				redirect: 'error'
			});
		} catch (error) {
			return {
				outcome: 'cancellation_unknown',
				message: normalizeUnexpectedError(error),
				previousSnapshot: before
			};
		}

		if (!deletion.ok) {
			return { outcome: 'rejected', error: await normalizeHttpError(deletion) };
		}

		let afterResponse: Response;
		try {
			afterResponse = await this.#inspectResponse(providerJobId);
		} catch (error) {
			return {
				outcome: 'cancellation_unknown',
				message: normalizeUnexpectedError(error),
				previousSnapshot: before
			};
		}

		if (afterResponse.status === 404) {
			return {
				outcome: 'cancellation_unknown',
				message:
					'Provider task disappeared after DELETE; cancellation cannot be distinguished from terminal-record deletion',
				previousSnapshot: before
			};
		}
		if (!afterResponse.ok) {
			return {
				outcome: 'cancellation_unknown',
				message: (await normalizeHttpError(afterResponse)).message,
				previousSnapshot: before
			};
		}

		let after: ProviderJobSnapshot;
		try {
			after = toProviderSnapshot(parseSeedanceJobResponse(await readBoundedJson(afterResponse)));
		} catch (error) {
			return {
				outcome: 'cancellation_unknown',
				message: normalizeUnexpectedError(error),
				previousSnapshot: before
			};
		}

		switch (after.status) {
			case 'cancelled':
				return { outcome: 'confirmed', snapshot: after };
			case 'running':
				return { outcome: 'not_cancellable', reason: 'became_running', snapshot: after };
			case 'succeeded':
			case 'failed':
			case 'expired':
				return { outcome: 'completed_before_cancellation', snapshot: after };
			default:
				return {
					outcome: 'cancellation_unknown',
					message: `Unexpected post-cancellation task state: ${after.status}`,
					previousSnapshot: before
				};
		}
	}
}
