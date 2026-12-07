// SPDX-License-Identifier: LicenseRef-Nexartis-Proprietary
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, mkdir, rename, open, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { signAssetCapability } from '../../../workers/assets/capability.ts';
import type {
	CloudGenerationSubmission,
	ReferenceRightsAttestation
} from './generation/cloud-admission.ts';
import {
	DjMixImportError,
	type DjMixImportedAsset,
	type DjMixImportSource
} from './dj-mix-import.ts';
import type {
	DjMixGenerationBridge,
	DjMixGenerationModel,
	DjMixShotRequest
} from './dj-mix-generation.ts';

type Request = DjMixShotRequest & { projectDigest: string; seed: DjMixImportedAsset };
type CloudJob = {
	id: string;
	projectId: string;
	tenantRef: string;
	status: string;
	revisionSnapshotSha256: string;
	failureClass?: string;
	output?: {
		objectKey: string;
		markerKey: string;
		sha256: string;
		byteLength: number;
		contentType: string;
	};
};
type Rights = Omit<ReferenceRightsAttestation, 'assetId' | 'projectId' | 'sha256'>;
type Quote = {
	id: string;
	amountUsd: number;
	currency: 'USD';
	expiresAt: string;
	requestDigest: string;
};
type Journal = {
	id: string;
	localProjectId: string;
	cloudProjectId: string;
	requestDigest: string;
	revisionSnapshotSha256: string;
	state: string;
	cloudJobId?: string;
	assetId?: string;
	submission?: CloudGenerationSubmission;
};

export interface AuthenticatedCloudDjMixBridgeOptions {
	cloudOrigin: string;
	cloudTenantRef: string;
	/** Explicit trusted local-project to cloud-project mapping, never client input. */
	projects: Readonly<Record<string, string>>;
	journalRoot: string;
	/** Sentinel session or supported machine authorization supplied only by server. */
	authHeaders(): Promise<HeadersInit> | HeadersInit;
	/** This adapter targets the existing Seedance cloud worker, not Runway/fal. */
	model: DjMixGenerationModel;
	/** Approved maximum reserved per shot; not a fabricated provider invoice. */
	maxShotUsd: number;
	pricingVersion: string;
	rightsForSeed(seed: DjMixImportedAsset): Promise<Rights | undefined> | Rights | undefined;
	assetBrokerOrigin: string;
	assetBrokerSecret: string;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
	fetch?: typeof fetch;
	now?: () => Date;
}

function digest(value: unknown): string {
	return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function origin(value: string): string {
	const parsed = new URL(value);
	if (
		parsed.protocol !== 'https:' ||
		parsed.username ||
		parsed.password ||
		parsed.pathname !== '/' ||
		parsed.search ||
		parsed.hash
	)
		throw new DjMixImportError(
			'generation_bridge_configuration_invalid',
			'Generation bridge requires an explicit HTTPS origin.',
			503
		);
	return parsed.origin;
}
function failure(code: string, status = 502) {
	return new DjMixImportError(
		code,
		'Cloud generation request could not complete. Check server admission, identity and adapter configuration.',
		status
	);
}

/**
 * Concrete authenticated HTTP adapter for the EXISTING cloud admission endpoints.
 * No provider API key or signed delivery capability is returned to the browser.
 * This does not lift cloud spend/authority/rights gates and never auto-resubmits
 * an ambiguous request. Journals record operations, not a second project model.
 */
export function createAuthenticatedCloudDjMixBridge(
	options: AuthenticatedCloudDjMixBridgeOptions
): DjMixGenerationBridge {
	const cloud = origin(options.cloudOrigin),
		broker = origin(options.assetBrokerOrigin);
	if (
		!options.cloudTenantRef.trim() ||
		options.assetBrokerSecret.length < 32 ||
		!(options.maxShotUsd > 0) ||
		!Number.isFinite(options.maxShotUsd) ||
		!options.pricingVersion.trim()
	)
		throw failure('generation_bridge_configuration_invalid', 503);
	const fetcher = options.fetch ?? fetch;
	const now = options.now ?? (() => new Date());
	const root = join(
		options.journalRoot,
		createHash('sha256').update(options.cloudTenantRef).digest('hex')
	);
	const jobPath = (id: string) => join(root, `${id}.json`);
	const requestDigest = (request: Request) =>
		digest({
			...request,
			seed: { id: request.seed.id, sha256: request.seed.sha256 },
			quoteId: undefined,
			pricingVersion: options.pricingVersion,
			maxShotUsd: options.maxShotUsd
		});
	const jobId = (request: Request) =>
		`bridge-${digest({ projectId: request.projectId, operationId: request.operationId })}`;
	async function persist(path: string, value: unknown) {
		await mkdir(root, { recursive: true, mode: 0o700 });
		const temp = `${path}.${randomUUID()}.part`;
		try {
			await writeFile(temp, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
			const file = await open(temp, 'r');
			try {
				await file.sync();
			} finally {
				await file.close();
			}
			await rename(temp, path);
			const directory = await open(root, 'r');
			try {
				await directory.sync();
			} finally {
				await directory.close();
			}
		} finally {
			await unlink(temp).catch(() => {});
		}
	}
	async function read<T>(path: string): Promise<T | undefined> {
		try {
			return JSON.parse(await readFile(path, 'utf8'));
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
			throw failure('generation_bridge_journal_invalid', 409);
		}
	}
	async function api(path: string, init: RequestInit = {}): Promise<Record<string, unknown>> {
		const headers = new Headers(await options.authHeaders());
		for (const [name, value] of new Headers(init.headers)) headers.set(name, value);
		headers.set('origin', cloud);
		let response: Response;
		try {
			response = await fetcher(new URL(path, cloud), {
				...init,
				headers,
				redirect: 'manual',
				signal: AbortSignal.timeout(60_000)
			});
		} catch {
			throw failure('generation_cloud_transport_unknown');
		}
		if (response.status >= 300 && response.status < 400)
			throw failure('generation_cloud_redirect_refused');
		if (!response.ok)
			throw failure(
				response.status === 401 || response.status === 403
					? 'generation_cloud_authority_refused'
					: 'generation_cloud_request_refused',
				response.status
			);
		const length = Number(response.headers.get('content-length'));
		if (length > 2 * 1024 * 1024) throw failure('generation_cloud_response_invalid');
		const text = await response.text();
		if (text.length > 2 * 1024 * 1024) throw failure('generation_cloud_response_invalid');
		let envelope: Record<string, unknown> & { ok?: boolean; data?: Record<string, unknown>; asset?: unknown };
		try {
			envelope = JSON.parse(text);
		} catch {
			throw failure('generation_cloud_response_invalid');
		}
		if (envelope.ok !== true) throw failure('generation_cloud_request_refused');
		return envelope.data ?? envelope;
	}
	function cloudProject(local: string) {
		const target = options.projects[local];
		if (!target || !/^[a-z0-9](?:[a-z0-9_-]{0,126}[a-z0-9])?$/u.test(target))
			throw failure('generation_cloud_project_unmapped', 409);
		return target;
	}
	async function snapshot(job: Journal, observed?: CloudJob) {
		let current = observed;
		if (!current && job.cloudJobId)
			current = (await api(`/api/generations/${encodeURIComponent(job.cloudJobId)}`))
				.job as CloudJob;
		if (!current && job.state === 'submission_unknown') {
			const listed = await api(
				`/api/generations?projectId=${encodeURIComponent(job.cloudProjectId)}`
			);
			const matches = ((listed.jobs as CloudJob[]) ?? []).filter(
				(item) => item.revisionSnapshotSha256 === job.revisionSnapshotSha256
			);
			if (matches.length > 1) throw failure('generation_cloud_reconciliation_ambiguous', 409);
			current = matches[0];
		}
		if (!current) return { id: job.id, status: job.state };
		if (
			current.projectId !== job.cloudProjectId ||
			current.tenantRef !== options.cloudTenantRef ||
			current.revisionSnapshotSha256 !== job.revisionSnapshotSha256
		)
			throw failure('generation_cloud_job_identity_conflict', 409);
		job.cloudJobId = current.id;
		job.state = current.status;
		if (
			current.output &&
			!job.assetId &&
			['ready_for_review', 'approved', 'rejected'].includes(current.status)
		) {
			const output = current.output;
			if (
				!/^[a-f0-9]{64}$/u.test(output.sha256) ||
				!Number.isSafeInteger(output.byteLength) ||
				output.byteLength <= 0 ||
				output.contentType !== 'video/mp4'
			)
				throw failure('generation_cloud_output_invalid');
			const capability = await signAssetCapability(
				{
					v: 1,
					jobId: current.id,
					tenantRef: options.cloudTenantRef,
					objectKey: output.objectKey,
					markerKey: output.markerKey,
					sha256: output.sha256,
					expiresAt: Math.floor(now().getTime() / 1000) + 300
				},
				options.assetBrokerSecret
			);
			let response: Response;
			try {
				response = await fetcher(`${broker}/asset/${encodeURIComponent(capability)}`, {
					redirect: 'manual',
					signal: AbortSignal.timeout(120_000)
				});
			} catch {
				throw failure('generation_cloud_output_delivery_failed');
			}
			if (
				!response.ok ||
				!response.body ||
				response.headers.get('x-media-sha256') !== output.sha256
			)
				throw failure('generation_cloud_output_delivery_failed');
			async function* pieces() {
				const reader = response.body!.getReader();
				let received = 0;
				try {
					for (;;) {
						const { done, value } = await reader.read();
						if (done) break;
						received += value.byteLength;
						if (received > output.byteLength)
							throw failure('generation_cloud_output_integrity_failed');
						yield value;
					}
					if (received !== output.byteLength)
						throw failure('generation_cloud_output_integrity_failed');
				} finally {
					await reader.cancel().catch(() => {});
					reader.releaseLock();
				}
			}
			const asset = await options.importAsset({
				fileName: `${current.id}.mp4`,
				chunks: pieces(),
				advertisedByteLength: output.byteLength
			});
			if (asset.sha256 !== output.sha256 || asset.byteLength !== output.byteLength)
				throw failure('generation_cloud_output_integrity_failed');
			job.assetId = asset.id;
		}
		await persist(jobPath(job.id), job);
		return {
			id: job.id,
			status: job.state,
			...(job.assetId ? { assetId: job.assetId } : {}),
			...(current.failureClass
				? {
						error: {
							code: current.failureClass,
							message: 'Cloud generation reported a classified failure.'
						}
					}
				: {})
		};
	}
	return {
		async capabilities() {
			const first = Object.values(options.projects)[0];
			if (!first)
				return { available: false, reason: 'generation_cloud_project_unmapped', models: [] };
			const state = await api(`/api/generations?projectId=${encodeURIComponent(first)}`);
			return state.mode === 'live' && state.realSpendLocked === false
				? { available: true, models: [options.model] }
				: { available: false, reason: 'generation_cloud_admission_locked', models: [] };
		},
		async quote(request) {
			if (
				request.modelId !== options.model.id ||
				!options.model.durations.includes(request.durationSeconds) ||
				!options.model.resolutions.includes(request.resolution)
			)
				throw failure('generation_bridge_model_unsupported', 400);
			cloudProject(request.projectId);
			const id = `quote-${requestDigest(request)}`;
			const path = jobPath(id);
			const previous = await read<Quote>(path);
			if (previous) return previous;
			const quote: Quote = {
				id,
				amountUsd: options.maxShotUsd,
				currency: 'USD',
				expiresAt: new Date(now().getTime() + 15 * 60_000).toISOString(),
				requestDigest: requestDigest(request)
			};
			await persist(path, quote);
			return quote;
		},
		async submit(request) {
			const projectId = cloudProject(request.projectId),
				id = jobId(request),
				path = jobPath(id),
				key = requestDigest(request);
			const existing = await read<Journal>(path);
			if (existing) {
				if (existing.requestDigest !== key)
					throw failure('generation_bridge_idempotency_conflict', 409);
				return snapshot(existing);
			}
			if (!/^quote-[a-f0-9]{64}$/u.test(request.quoteId ?? ''))
				throw failure('generation_bridge_quote_required', 400);
			const quote = await read<Quote>(jobPath(request.quoteId!));
			if (!quote || quote.requestDigest !== key || Date.parse(quote.expiresAt) <= now().getTime())
				throw failure('generation_bridge_quote_expired', 409);
			await mkdir(root, { recursive: true, mode: 0o700 });
			let lock;
			try {
				lock = await open(`${path}.lock`, 'wx', 0o600);
			} catch {
				throw failure('generation_bridge_operation_busy', 409);
			}
			try {
				const race = await read<Journal>(path);
				if (race) {
					if (race.requestDigest !== key)
						throw failure('generation_bridge_idempotency_conflict', 409);
					return snapshot(race);
				}
				const rights = await options.rightsForSeed(request.seed);
				if (
					!rights ||
					!['owned', 'licensed'].includes(rights.ownership) ||
					rights.territory !== 'worldwide' ||
					!rights.providerDisclosureAllowed ||
					!rights.trademarkCleared ||
					!rights.likenessCleared ||
					!rights.voiceCleared
				)
					throw failure('generation_bridge_reference_rights_missing', 409);
				const bytes = await readFile(request.seed.filePath);
				if (bytes.length > 20 * 1024 * 1024 || digestBytes(bytes) !== request.seed.sha256)
					throw failure('generation_bridge_seed_integrity_failed', 409);
				const extension = request.seed.filePath.toLowerCase().endsWith('.png') ? 'png' : 'jpeg';
				if (extension === 'jpeg' && !/\.jpe?g$/u.test(request.seed.filePath.toLowerCase()))
					throw failure('generation_bridge_seed_format_unsupported', 400);
				const form = new FormData();
				form.set(
					'file',
					new File([bytes], `seed.${extension === 'png' ? 'png' : 'jpg'}`, {
						type: `image/${extension}`
					})
				);
				const admitted = (
					await api(`/api/projects/${encodeURIComponent(projectId)}/references`, {
						method: 'POST',
						body: form
					})
				).asset as { assetId: string; sha256: string };
				if (!admitted?.assetId || !/^[a-f0-9]{64}$/u.test(admitted.sha256))
					throw failure('generation_cloud_seed_admission_invalid');
				const reference = {
					kind: 'image' as const,
					projectId,
					assetId: admitted.assetId,
					sha256: admitted.sha256
				};
				const revisionSnapshotSha256 = digest({
					localProjectDigest: request.projectDigest,
					operationId: request.operationId,
					seed: reference
				});
				const submission: CloudGenerationSubmission = {
					mode: 'live',
					projectId,
					briefRevision: request.expectedRevision,
					revisionSnapshotSha256,
					spec: {
						kind: 'keyframe-to-video',
						prompt: request.prompt,
						openingFrame: reference,
						output: {
							raster:
								request.resolution === '1080p'
									? 'full-hd-1080'
									: request.resolution === '720p'
										? 'hd-720'
										: 'sd-480',
							aspectRatio: '16:9',
							duration: request.durationSeconds,
							container: 'mp4',
							generateAudio: false,
							watermark: false,
							returnLastFrame: true
						}
					},
					referenceRights: [{ ...rights, ...reference }],
					referencesRightsComplete: true,
					spendApproval: { approved: true, amountUsd: quote.amountUsd, currency: 'USD' }
				};
				const journal: Journal = {
					id,
					localProjectId: request.projectId,
					cloudProjectId: projectId,
					requestDigest: key,
					revisionSnapshotSha256,
					state: 'submission_unknown',
					submission
				};
				// Persist BEFORE the external admission effect. After any uncertain response
				// the only automatic action is list/inspect reconciliation, never POST again.
				await persist(path, journal);
				try {
					const result = await api('/api/generations', {
						method: 'POST',
						headers: { 'content-type': 'application/json' },
						body: JSON.stringify(submission)
					});
					return await snapshot(journal, result.job as CloudJob);
				} catch (error) {
					if (
						error instanceof DjMixImportError &&
						error.code === 'generation_cloud_request_refused'
					) {
						journal.state = 'refused';
						await persist(path, journal);
					}
					throw error;
				}
			} finally {
				await lock.close();
				await unlink(`${path}.lock`).catch(() => {});
			}
		},
		async get(input) {
			if (!/^bridge-[a-f0-9]{64}$/u.test(input.jobId))
				throw failure('generation_bridge_job_invalid', 400);
			const job = await read<Journal>(jobPath(input.jobId));
			if (
				!job ||
				job.localProjectId !== input.projectId ||
				job.cloudProjectId !== cloudProject(input.projectId)
			)
				throw failure('generation_bridge_job_not_found', 404);
			return snapshot(job);
		}
	};
}
function digestBytes(bytes: Uint8Array) {
	return createHash('sha256').update(bytes).digest('hex');
}

/** Explicit server configuration; absence remains unavailable, partial setup refuses. */
export function configuredCloudDjMixBridge(input: {
	runtime: Record<string, unknown>;
	artifactRoot: string;
	localTenantRef: string;
	importAsset(source: DjMixImportSource): Promise<DjMixImportedAsset>;
}): DjMixGenerationBridge | undefined {
	const required = [
		'MEDIA_STUDIO_GENERATION_CLOUD_ORIGIN',
		'MEDIA_STUDIO_GENERATION_CLOUD_TENANT_REF',
		'MEDIA_STUDIO_GENERATION_CLOUD_PROJECTS_JSON',
		'MEDIA_STUDIO_GENERATION_SENTINEL_COOKIE',
		'MEDIA_STUDIO_GENERATION_MODEL_JSON',
		'MEDIA_STUDIO_GENERATION_MAX_SHOT_USD',
		'MEDIA_STUDIO_GENERATION_PRICING_VERSION',
		'MEDIA_STUDIO_GENERATION_REFERENCE_RIGHTS_JSON',
		'MEDIA_STUDIO_GENERATION_ASSET_BROKER_ORIGIN',
		'ASSET_BROKER_SECRET'
	] as const;
	if (!input.runtime.MEDIA_STUDIO_GENERATION_CLOUD_ORIGIN) return undefined;
	if (
		required.some(
			(name) => typeof input.runtime[name] !== 'string' || !String(input.runtime[name]).trim()
		)
	)
		throw failure('generation_bridge_configuration_incomplete', 503);
	const text = (key: (typeof required)[number]) => String(input.runtime[key]);
	let projects: Record<string, string>, model: DjMixGenerationModel, rights: Record<string, Rights>;
	try {
		projects = JSON.parse(text('MEDIA_STUDIO_GENERATION_CLOUD_PROJECTS_JSON'));
		model = JSON.parse(text('MEDIA_STUDIO_GENERATION_MODEL_JSON'));
		rights = JSON.parse(text('MEDIA_STUDIO_GENERATION_REFERENCE_RIGHTS_JSON'));
	} catch {
		throw failure('generation_bridge_configuration_invalid', 503);
	}
	if (
		!projects ||
		typeof projects !== 'object' ||
		Array.isArray(projects) ||
		!rights ||
		typeof rights !== 'object' ||
		Array.isArray(rights) ||
		!model ||
		!/^seedance[-\w.]*$/iu.test(model.id) ||
		typeof model.label !== 'string' ||
		!Array.isArray(model.durations) ||
		!model.durations.length ||
		model.durations.some((duration) => !Number.isFinite(duration) || duration <= 0) ||
		!Array.isArray(model.resolutions) ||
		!model.resolutions.length ||
		model.resolutions.some((resolution) => !['480p', '720p', '1080p'].includes(resolution))
	)
		throw failure('generation_bridge_configuration_invalid', 503);
	return createAuthenticatedCloudDjMixBridge({
		cloudOrigin: text('MEDIA_STUDIO_GENERATION_CLOUD_ORIGIN'),
		cloudTenantRef: text('MEDIA_STUDIO_GENERATION_CLOUD_TENANT_REF'),
		projects,
		journalRoot: join(input.artifactRoot, 'generation-bridge', digest(input.localTenantRef)),
		authHeaders: () => ({ cookie: text('MEDIA_STUDIO_GENERATION_SENTINEL_COOKIE') }),
		model,
		maxShotUsd: Number(text('MEDIA_STUDIO_GENERATION_MAX_SHOT_USD')),
		pricingVersion: text('MEDIA_STUDIO_GENERATION_PRICING_VERSION'),
		rightsForSeed: (seed) => rights[seed.id],
		assetBrokerOrigin: text('MEDIA_STUDIO_GENERATION_ASSET_BROKER_ORIGIN'),
		assetBrokerSecret: text('ASSET_BROKER_SECRET'),
		importAsset: input.importAsset
	});
}
