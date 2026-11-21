// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import type { ControlPlaneStore } from './local-sqlite/contracts.ts';
import { createDjMixDraftService } from './dj-mix-drafts.ts';
import { DjMixImportError, type DjMixImportedAsset } from './dj-mix-import.ts';

export interface DjMixGenerationModel {
	id: string;
	label: string;
	durations: readonly number[];
	resolutions: readonly string[];
}
export interface DjMixShotRequest {
	projectId: string;
	expectedRevision: number;
	seedAssetId: string;
	modelId: string;
	prompt: string;
	durationSeconds: number;
	resolution: string;
	operationId: string;
	quoteId?: string;
}
export interface DjMixGenerationQuote {
	id: string;
	amountUsd: number;
	currency: 'USD';
	expiresAt: string;
}
export interface DjMixGenerationJob {
	id: string;
	status: string;
	assetId?: string;
	error?: { code: string; message: string };
}
/**
 * Server-only adapter. A real implementation MUST map the authenticated actor /
 * local project to cloud authority, admit hash-bound seed custody, reserve the
 * quoted budget and persist one request identity through provider submission,
 * cancellation and unknown-outcome recovery. Local routes never call provider
 * APIs or accept browser keys. Returned assetIds refer to locally ingested bin
 * assets; temporary provider URLs are not a playable/custodied candidate.
 */
export interface DjMixGenerationBridge {
	capabilities(): Promise<{
		available: boolean;
		reason?: string;
		models: readonly DjMixGenerationModel[];
	}>;
	quote(
		input: DjMixShotRequest & { projectDigest: string; seed: DjMixImportedAsset }
	): Promise<DjMixGenerationQuote>;
	submit(
		input: DjMixShotRequest & { projectDigest: string; seed: DjMixImportedAsset }
	): Promise<DjMixGenerationJob>;
	get(input: { projectId: string; jobId: string }): Promise<DjMixGenerationJob>;
}

export function createDjMixGenerationService(options: {
	store: ControlPlaneStore;
	tenantRef: string;
	sourceRoots: readonly string[];
	verifyAsset(id: string): Promise<DjMixImportedAsset>;
	bridge?: DjMixGenerationBridge;
}) {
	const drafts = createDjMixDraftService(options.store, options.tenantRef, options.sourceRoots);
	const unavailable = () =>
		new DjMixImportError(
			'generation_bridge_unbound',
			'Generation is unavailable: an authenticated cloud admission and local media return adapter is not configured. Import an existing video instead.',
			503
		);
	async function capabilities() {
		if (!options.bridge)
			return { available: false, reason: 'generation_bridge_unbound', models: [] };
		const value = await options.bridge.capabilities();
		return {
			available: value.available,
			reason: value.reason,
			models: value.models.map((model) => ({
				id: model.id,
				label: model.label,
				durations: [...model.durations],
				resolutions: [...model.resolutions]
			}))
		};
	}
	async function checked(input: DjMixShotRequest) {
		if (!options.bridge) throw unavailable();
		if (
			!input ||
			typeof input.prompt !== 'string' ||
			!input.prompt.trim() ||
			input.prompt.length > 10000 ||
			!Number.isSafeInteger(input.expectedRevision) ||
			input.expectedRevision < 1 ||
			typeof input.operationId !== 'string' ||
			!input.operationId.trim() ||
			input.operationId.length > 200
		)
			throw new DjMixImportError(
				'dj_mix_generation_request_invalid',
				'Prompt, exact saved revision and stable operation id are required.'
			);
		const saved = drafts.get(input.projectId);
		if (saved.record.revision !== input.expectedRevision)
			throw new DjMixImportError(
				'expected_project_revision_mismatch',
				'Project changed. Reload before requesting generation.',
				409
			);
		const selected = saved.draft.production?.designContext?.generationRoute;
		const route = selected?.provider ?? 'unselected';
		if (route !== 'unselected' && route !== 'fal')
			throw new DjMixImportError(
				'generation_route_mismatch',
				'This endpoint uses the configured fal lane. Use the explicitly selected provider bridge instead.',
				409
			);
		if (selected?.modelId && selected.modelId !== input.modelId)
			throw new DjMixImportError(
				'generation_model_mismatch',
				'The requested model differs from the saved design selection.',
				409
			);
		const capability = await capabilities();
		if (!capability.available)
			throw new DjMixImportError(
				'generation_bridge_unavailable',
				capability.reason ?? 'Generation adapter unavailable.',
				503
			);
		const model = capability.models.find((candidate) => candidate.id === input.modelId);
		if (
			!model ||
			!model.durations.includes(input.durationSeconds) ||
			!model.resolutions.includes(input.resolution)
		)
			throw new DjMixImportError(
				'dj_mix_generation_options_unsupported',
				'The selected model does not support those output settings.'
			);
		const seed = await options.verifyAsset(input.seedAssetId);
		if (seed.kind !== 'image')
			throw new DjMixImportError(
				'dj_mix_generation_seed_invalid',
				'Choose an admitted image seed.'
			);
		return { ...input, prompt: input.prompt.trim(), seed, projectDigest: saved.record.sha256 };
	}
	async function publicJob(job: DjMixGenerationJob) {
		if (!job.id?.trim() || !job.status?.trim())
			throw new DjMixImportError(
				'dj_mix_generation_result_invalid',
				'Generation adapter returned no durable job identity or state.',
				502
			);
		return {
			id: job.id,
			status: job.status,
			...(job.assetId ? { asset: await options.verifyAsset(job.assetId) } : {}),
			...(job.error ? { error: { code: job.error.code, message: job.error.message } } : {})
		};
	}
	return {
		capabilities,
		async quote(input: DjMixShotRequest) {
			const request = await checked(input);
			const quote = await options.bridge!.quote(request);
			if (
				!quote.id ||
				!Number.isFinite(quote.amountUsd) ||
				quote.amountUsd < 0 ||
				quote.currency !== 'USD' ||
				!Number.isFinite(Date.parse(quote.expiresAt))
			)
				throw new DjMixImportError(
					'dj_mix_generation_quote_invalid',
					'Generation adapter returned an invalid quote.',
					502
				);
			return {
				id: quote.id,
				amountUsd: quote.amountUsd,
				currency: quote.currency,
				expiresAt: quote.expiresAt
			};
		},
		async submit(input: DjMixShotRequest) {
			const request = await checked(input);
			if (!input.quoteId?.trim())
				throw new DjMixImportError(
					'dj_mix_generation_quote_required',
					'Quote this exact shot before submitting.'
				);
			return publicJob(await options.bridge!.submit(request));
		},
		async get(input: { projectId: string; jobId: string }) {
			if (!options.bridge) throw unavailable();
			drafts.get(input.projectId);
			if (!input.jobId?.trim() || input.jobId.length > 200)
				throw new DjMixImportError('dj_mix_generation_job_invalid', 'A job id is required.');
			return publicJob(await options.bridge.get(input));
		}
	};
}
