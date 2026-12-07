// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join, extname } from 'node:path';
import type {
	DjMixGenerationBridge,
	DjMixGenerationJob,
	DjMixGenerationQuote,
	DjMixShotRequest
} from './dj-mix-generation';
import { DjMixImportError, type DjMixImportedAsset, type DjMixImportSource } from './dj-mix-import';

// Exact schemas read from each endpoint's llms.txt on 2026-11-20. This is a
// deliberately curated executable subset, not a claim every fal model works.
export const FAL_DJ_MODELS = [
	{
		id: 'fal-ai/kling-video/v3/pro/image-to-video',
		label: 'Kling 3.0 Pro · silent',
		durations: Array.from({ length: 13 }, (_, i) => i + 3),
		resolutions: ['1080p']
	},
	{
		id: 'fal-ai/veo3.1/fast/image-to-video',
		label: 'Veo 3.1 Fast · silent',
		durations: [4, 6, 8],
		resolutions: ['720p']
	},
	{
		id: 'alibaba/wan-3.0/image-to-video',
		label: 'Wan 3.0 · silent',
		durations: Array.from({ length: 29 }, (_, i) => i + 2),
		resolutions: ['480p', '720p', '1080p']
	},
	{
		id: 'fal-ai/ltx-2.3/image-to-video',
		label: 'LTX 2.3 Pro · silent',
		durations: [6, 8, 10],
		resolutions: ['1080p', '1440p', '2160p']
	}
] as const;
type Input = DjMixShotRequest & { projectDigest: string; seed: DjMixImportedAsset };
type Quote = DjMixGenerationQuote & {
	digest: string;
	endpoint: string;
	unit: string;
	unitPrice: number;
	estimated: true;
};
type Journal = {
	id: string;
	projectId: string;
	digest: string;
	endpoint: string;
	status: string;
	reservedEstimateUsd: number;
	requestId?: string;
	statusUrl?: string;
	responseUrl?: string;
	assetId?: string;
	error?: { code: string; message: string };
};
export interface FalDjMixBridgeOptions {
	journalRoot: string;
	apiKey(): Promise<string | undefined>;
	/** Explicit endpoint selection is persisted by the trusted settings owner. */
	enabledEndpoints: readonly string[];
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
	fetch?: typeof fetch;
	now?: () => Date;
}
const digest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
const fail = (code: string, status = 409) =>
	new DjMixImportError(code, code.replaceAll('_', ' '), status);
function object(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}
function requestDigest(input: Input) {
	return digest(
		JSON.stringify([
			input.projectId,
			input.projectDigest,
			input.expectedRevision,
			input.seed.id,
			input.seed.sha256,
			input.modelId,
			input.prompt,
			input.durationSeconds,
			input.resolution,
			input.operationId
		])
	);
}
function queueUrl(value: unknown, kind: 'status' | 'result', requestId: string) {
	if (typeof value !== 'string') throw fail('fal_queue_response_invalid', 502);
	const url = new URL(value);
	if (
		url.origin !== 'https://queue.fal.run' ||
		url.username ||
		url.password ||
		url.hash ||
		url.search ||
		!url.pathname.endsWith(
			`/requests/${encodeURIComponent(requestId)}${kind === 'status' ? '/status' : ''}`
		)
	)
		throw fail('fal_queue_url_refused', 502);
	return url.toString();
}
export function mapFalDjShot(input: Input, image: string): Record<string, unknown> {
	const model = FAL_DJ_MODELS.find((m) => m.id === input.modelId);
	if (
		!model ||
		!(model.durations as readonly number[]).includes(input.durationSeconds) ||
		!(model.resolutions as readonly string[]).includes(input.resolution)
	)
		throw fail('fal_shot_options_unsupported', 400);
	if (!input.prompt.trim() || input.prompt.length > 2500) throw fail('fal_prompt_invalid', 400);
	if (input.modelId === FAL_DJ_MODELS[0].id)
		return {
			start_image_url: image,
			prompt: input.prompt,
			duration: String(input.durationSeconds),
			generate_audio: false,
			enable_safety_checker: true
		};
	if (input.modelId === FAL_DJ_MODELS[1].id)
		return {
			image_url: image,
			prompt: input.prompt,
			duration: `${input.durationSeconds}s`,
			resolution: input.resolution,
			aspect_ratio: '16:9',
			generate_audio: false,
			auto_fix: false
		};
	if (input.modelId === FAL_DJ_MODELS[2].id)
		return {
			start_image_url: image,
			prompt: input.prompt,
			duration: input.durationSeconds,
			resolution: input.resolution,
			aspect_ratio: '16:9',
			audio: false,
			enable_prompt_expansion: false,
			enable_safety_checker: true
		};
	return {
		image_url: image,
		prompt: input.prompt,
		duration: input.durationSeconds,
		resolution: input.resolution,
		aspect_ratio: '16:9',
		fps: 25,
		generate_audio: false,
		enable_safety_checker: true
	};
}
export function createFalDjMixBridge(options: FalDjMixBridgeOptions): DjMixGenerationBridge {
	const fetcher = options.fetch ?? fetch;
	const now = options.now ?? (() => new Date());
	const enabled = FAL_DJ_MODELS.filter((m) => options.enabledEndpoints.includes(m.id));
	const path = (id: string) => join(options.journalRoot, `${id}.json`);
	async function save(id: string, value: unknown) {
		await mkdir(options.journalRoot, { recursive: true, mode: 0o700 });
		const temporary = join(options.journalRoot, `.${randomUUID()}.tmp`);
		const file = await open(temporary, 'wx', 0o600);
		try {
			await file.writeFile(JSON.stringify(value));
			await file.sync();
		} finally {
			await file.close();
		}
		try {
			await rename(temporary, path(id));
			const directory = await open(options.journalRoot, 'r');
			try {
				await directory.sync();
			} finally {
				await directory.close();
			}
		} finally {
			await unlink(temporary).catch(() => {});
		}
	}
	async function load<T>(id: string): Promise<T | undefined> {
		try {
			return JSON.parse(await readFile(path(id), 'utf8'));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
			throw fail('fal_journal_invalid');
		}
	}
	async function lock<T>(id: string, action: () => Promise<T>): Promise<T> {
		await mkdir(options.journalRoot, { recursive: true, mode: 0o700 });
		const lockPath = join(options.journalRoot, `${id}.lock`);
		let file;
		try {
			file = await open(lockPath, 'wx', 0o600);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw fail('fal_operation_busy');
			throw error;
		}
		try {
			return await action();
		} finally {
			await file.close();
			await unlink(lockPath);
		}
	}
	async function key() {
		const value = await options.apiKey();
		if (!value?.trim()) throw fail('fal_key_not_configured', 503);
		return value.trim();
	}
	async function json(response: Response): Promise<Record<string, unknown>> {
		if (!response.body) throw fail('fal_response_invalid', 502);
		const reader = response.body.getReader();
		const chunks: Uint8Array[] = [];
		let size = 0;
		try {
			for (;;) {
				const next = await reader.read();
				if (next.done) break;
				size += next.value.byteLength;
				if (size > 1024 * 1024) {
					await reader.cancel();
					throw fail('fal_response_too_large', 502);
				}
				chunks.push(next.value);
			}
		} finally {
			reader.releaseLock();
		}
		try {
			const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
			if (!object(value)) throw Error();
			return value;
		} catch {
			throw fail('fal_response_invalid', 502);
		}
	}
	async function call(url: string, init: RequestInit = {}): Promise<Response> {
		const response = await fetcher(url, {
			...init,
			headers: { authorization: `Key ${await key()}`, 'content-type': 'application/json' },
			redirect: 'error',
			signal: AbortSignal.timeout(60_000)
		});
		if (!response.ok) {
			// Preserve a useful lock/balance reason while never returning provider URLs,
			// request echoes, credentials, stack traces or arbitrary response bodies.
			if (response.status === 403) {
				const body = await json(response).catch(() => ({}));
				const reason = JSON.stringify(body).toLowerCase();
				throw fail(
					reason.includes('exhausted balance')
						? 'fal_exhausted_balance'
						: reason.includes('budget')
							? 'fal_account_budget_locked'
							: 'fal_account_locked',
					403
				);
			}
			throw fail(
				response.status === 401 ? 'fal_key_authority_refused' : `fal_http_${response.status}`,
				response.status
			);
		}
		return response;
	}
	function check(input: Input) {
		if (!enabled.some((m) => m.id === input.modelId)) throw fail('fal_endpoint_not_enabled', 400);
		mapFalDjShot(input, 'validation');
	}
	async function seedData(input: Input) {
		if (input.seed.kind !== 'image' || input.seed.byteLength > 10 * 1024 * 1024)
			throw fail('fal_seed_invalid', 400);
		const extension = extname(input.seed.filePath).toLowerCase();
		const mime =
			extension === '.png'
				? 'image/png'
				: ['.jpg', '.jpeg'].includes(extension)
					? 'image/jpeg'
					: undefined;
		if (!mime) throw fail('fal_seed_format_unsupported', 400);
		const data = await readFile(input.seed.filePath);
		if (data.byteLength !== input.seed.byteLength || digest(data) !== input.seed.sha256)
			throw fail('fal_seed_changed');
		return `data:${mime};base64,${data.toString('base64')}`;
	}
	function publicJob(job: Journal): DjMixGenerationJob {
		return {
			id: job.id,
			status: job.status,
			...(job.assetId ? { assetId: job.assetId } : {}),
			...(job.error ? { error: job.error } : {})
		};
	}
	async function refresh(job: Journal): Promise<DjMixGenerationJob> {
		if (job.assetId || job.error || !job.requestId || !job.statusUrl || !job.responseUrl)
			return publicJob(job);
		const state = await json(await call(queueUrl(job.statusUrl, 'status', job.requestId)));
		if (state.request_id !== undefined && state.request_id !== job.requestId)
			throw fail('fal_request_identity_mismatch', 502);
		if (state.status === 'IN_QUEUE' || state.status === 'IN_PROGRESS') {
			job.status = state.status === 'IN_QUEUE' ? 'queued' : 'running';
			await save(job.id, job);
			return publicJob(job);
		}
		if (state.status !== 'COMPLETED') throw fail('fal_queue_state_invalid', 502);
		if (state.error) {
			job.status = 'failed';
			job.error = {
				code: 'fal_generation_failed',
				message: 'fal could not complete this shot. Review the request in your fal dashboard.'
			};
			await save(job.id, job);
			return publicJob(job);
		}
		const result = await json(await call(queueUrl(job.responseUrl, 'result', job.requestId)));
		if (!object(result.video) || typeof result.video.url !== 'string')
			throw fail('fal_video_result_invalid', 502);
		const video = result.video;
		const url = new URL(video.url as string);
		if (
			url.protocol !== 'https:' ||
			url.username ||
			url.password ||
			url.port ||
			url.hash ||
			!(
				/(^|\.)fal\.media$/.test(url.hostname) ||
				(url.hostname === 'storage.googleapis.com' && url.pathname.startsWith('/falserverless/'))
			)
		)
			throw fail('fal_output_host_refused', 502);
		const response = await fetcher(url, {
			redirect: 'error',
			signal: AbortSignal.timeout(120_000)
		});
		if (
			!response.ok ||
			!response.body ||
			response.headers.get('content-type')?.split(';')[0] !== 'video/mp4'
		)
			throw fail('fal_output_invalid', 502);
		const max = 256 * 1024 * 1024;
		const declared = Number(response.headers.get('content-length'));
		if (declared > max) throw fail('fal_output_too_large', 502);
		async function* stream() {
			const reader = response.body!.getReader();
			let count = 0;
			try {
				for (;;) {
					const item = await reader.read();
					if (item.done) break;
					count += item.value.byteLength;
					if (count > max) {
						await reader.cancel();
						throw fail('fal_output_too_large', 502);
					}
					yield item.value;
				}
				if (
					(declared > 0 && count !== declared) ||
					(typeof video.file_size === 'number' && count !== video.file_size)
				)
					throw fail('fal_output_size_mismatch', 502);
			} finally {
				reader.releaseLock();
			}
		}
		const asset = await options.importAsset({
			fileName: `fal-${job.requestId}.mp4`,
			chunks: stream(),
			...(declared > 0 ? { advertisedByteLength: declared } : {})
		});
		if (asset.kind !== 'video') throw fail('fal_output_invalid', 502);
		job.assetId = asset.id;
		job.status = 'ready_for_review';
		await save(job.id, job);
		return publicJob(job);
	}
	return {
		async capabilities() {
			const present = Boolean(await options.apiKey());
			return {
				available: present && enabled.length > 0,
				reason: !present
					? 'fal_key_not_configured'
					: !enabled.length
						? 'fal_endpoint_approval_required'
						: 'fal_configured_execution_not_yet_verified',
				models: enabled
			};
		},
		async quote(input) {
			check(input);
			await seedData(input);
			const pricing = await json(
				await call(
					`https://api.fal.ai/v1/models/pricing?endpoint_id=${encodeURIComponent(input.modelId)}`
				)
			);
			const price = Array.isArray(pricing.prices)
				? pricing.prices.find((p) => object(p) && p.endpoint_id === input.modelId)
				: undefined;
			if (
				!object(price) ||
				price.currency !== 'USD' ||
				typeof price.unit_price !== 'number' ||
				!Number.isFinite(price.unit_price) ||
				price.unit_price <= 0 ||
				!['second', 'video_second', 'video second', 'seconds'].includes(
					String(price.unit).toLowerCase()
				)
			)
				throw fail('fal_price_unit_unsupported', 502);
			const estimate = await json(
				await call('https://api.fal.ai/v1/models/pricing/estimate', {
					method: 'POST',
					body: JSON.stringify({
						estimate_type: 'unit_price',
						endpoints: { [input.modelId]: { unit_quantity: input.durationSeconds } }
					})
				})
			);
			if (
				estimate.currency !== 'USD' ||
				typeof estimate.total_cost !== 'number' ||
				!Number.isFinite(estimate.total_cost) ||
				estimate.total_cost <= 0
			)
				throw fail('fal_estimate_invalid', 502);
			const quote: Quote = {
				id: `fal-quote-${randomUUID()}`,
				amountUsd: estimate.total_cost,
				currency: 'USD',
				expiresAt: new Date(now().getTime() + 10 * 60_000).toISOString(),
				digest: requestDigest(input),
				endpoint: input.modelId,
				unit: String(price.unit),
				unitPrice: price.unit_price,
				estimated: true
			};
			await save(quote.id, quote);
			return quote;
		},
		async submit(input) {
			check(input);
			const id = `fal-job-${digest(JSON.stringify([input.projectId, input.operationId]))}`;
			return lock(id, async () => {
				const existing = await load<Journal>(id);
				if (existing) {
					if (existing.digest !== requestDigest(input)) throw fail('fal_operation_conflict');
					return refresh(existing);
				}
				if (!input.quoteId || !/^fal-quote-[a-f0-9-]{36}$/.test(input.quoteId))
					throw fail('fal_quote_required', 400);
				const quote = await load<Quote>(input.quoteId);
				if (
					!quote ||
					quote.digest !== requestDigest(input) ||
					Date.parse(quote.expiresAt) <= now().getTime()
				)
					throw fail('fal_quote_stale');
				const body = JSON.stringify(mapFalDjShot(input, await seedData(input)));
				const job: Journal = {
					id,
					projectId: input.projectId,
					digest: quote.digest,
					endpoint: input.modelId,
					status: 'submission_unknown',
					reservedEstimateUsd: quote.amountUsd
				};
				await save(id, job); // fsync before external mutation. Never retry a paid POST.
				let response: Response;
				try {
					response = await call(`https://queue.fal.run/${input.modelId}`, { method: 'POST', body });
				} catch (error) {
					if (error instanceof DjMixImportError && error.status >= 400 && error.status < 500) {
						job.status = 'rejected';
						job.error = { code: error.code, message: error.message };
						await save(id, job);
					}
					return publicJob(job);
				}
				try {
					const result = await json(response);
					if (
						typeof result.request_id !== 'string' ||
						!/^[a-zA-Z0-9_-]{1,150}$/.test(result.request_id)
					)
						throw fail('fal_request_id_invalid', 502);
					job.requestId = result.request_id;
					job.statusUrl = queueUrl(result.status_url, 'status', job.requestId);
					job.responseUrl = queueUrl(result.response_url, 'result', job.requestId);
					job.status = 'queued';
					await save(id, job);
				} catch {
					return publicJob(job);
				}
				return publicJob(job);
			});
		},
		async get(input) {
			if (!/^fal-job-[a-f0-9]{64}$/.test(input.jobId)) throw fail('fal_job_invalid', 400);
			return lock(input.jobId, async () => {
				const job = await load<Journal>(input.jobId);
				if (!job || job.projectId !== input.projectId) throw fail('fal_job_not_found', 404);
				return refresh(job);
			});
		}
	};
}
